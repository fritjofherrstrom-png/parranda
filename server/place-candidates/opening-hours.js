const DAY_INDEX = Object.freeze({ Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 });
const DAY_TOKEN = /^(Su|Mo|Tu|We|Th|Fr|Sa)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_ISO = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/;
const MAX_OPENING_HOURS_LENGTH = 512;
const { normalizeSourceWebsite } = require('../lib/source-website');
const { isFeastDay } = require('../../shared/feast-days.mjs');

function normalizeOpeningHoursSource(value) {
  const url = normalizeSourceWebsite(value?.url);
  const observed = typeof value?.observed_at === 'string' ? value.observed_at : '';
  if (!url || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(observed) || !Number.isFinite(Date.parse(observed))) return null;
  return { url, observed_at: new Date(observed).toISOString() };
}

function selectedDaySourceMetadata(value) {
  const source = normalizeOpeningHoursSource({ url: value.source_url, observed_at: value.observed_at });
  if (!source || typeof value.date !== 'string' || !ISO_DATE.test(value.date) || !isValidIsoDate(value.date) ||
      typeof value.timezone !== 'string' || value.timezone.length > 80) return {};
  try { new Intl.DateTimeFormat('en', { timeZone: value.timezone }); } catch { return {}; }
  return { date: value.date, timezone: value.timezone, source_url: source.url, observed_at: source.observed_at };
}

function normalizeOpeningHours(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > MAX_OPENING_HOURS_LENGTH) return null;
  return normalized;
}

// A complete weekly closure is independent of timezone and requested date.
// An omitted weekday or unsupported expression cannot establish this fact.
function isAlwaysClosedOpeningHours(value) {
  const hours = normalizeOpeningHours(value);
  if (!hours) return false;
  if (/^(?:closed|off)$/i.test(hours)) return true;
  const { schedule, exceptions } = parseOpeningHours(hours) || {};
  return Boolean(schedule && !exceptions.length && schedule.every(day => day.seen && day.intervals.length === 0));
}

/**
 * Conservatively answer whether a source-backed place is available at any
 * point in a local wall-clock window. Unsupported OSM syntax stays unknown and
 * therefore never excludes a candidate.
 */
function evaluateOpeningHoursForWindow(value, { weekday, date = null, startMinute = 0, endMinute = 1440 } = {}) {
  const openingHours = normalizeOpeningHours(value);
  if (!openingHours) return unknown("opening_hours_unavailable");
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    return unknown("opening_hours_local_day_unavailable");
  }
  if (
    !Number.isFinite(startMinute) ||
    !Number.isFinite(endMinute) ||
    startMinute < 0 ||
    endMinute > 1440 ||
    endMinute <= startMinute
  ) {
    return unknown("opening_hours_query_window_invalid");
  }

  if (openingHours === "24/7") {
    return available();
  }

  const intervals = intervalsOnDay(openingHours, { weekday, date });
  if (!intervals) return unknown("opening_hours_unresolved");
  const overlaps = intervals.some(
    ([start, end]) => Math.max(start, startMinute) < Math.min(end, endMinute),
  );
  return overlaps ? available() : closed();
}

/**
 * Convert a supported source-owned weekly schedule into a bounded local-day
 * fact suitable for a route-stop contract. This deliberately does not answer
 * "open now": it only reports the source's windows for the already-trusted
 * selected local day. Unsupported syntax stays null and raw schedules never
 * leave the candidate pipeline.
 */
function buildSelectedDayHoursFact(value, { weekday, date = null } = {}) {
  const openingHours = normalizeOpeningHours(value);
  if (!openingHours || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) return null;

  if (openingHours === "24/7") {
    return {
      status: "known",
      all_day: true,
      windows: [],
    };
  }

  const intervals = intervalsOnDay(openingHours, { weekday, date });
  if (!intervals) return null;
  const windows = intervals
    .sort(([left], [right]) => left - right)
    .map(([start, end]) => ({
      opens: formatLocalMinute(start),
      closes: formatLocalMinute(end),
    }));
  return {
    status: windows.length ? "known" : "closed",
    all_day: false,
    windows,
  };
}

function normalizeSelectedDayHoursFact(value) {
  if (value?.status === "unknown") return normalizeConditionalSelectedDayHoursFact(value);
  if (!value || typeof value !== "object" || !["known", "closed"].includes(value.status)) return null;
  const source = selectedDaySourceMetadata(value);
  if (value.status === "closed") {
    return { status: "closed", all_day: false, windows: [], ...source };
  }
  if (value.all_day === true) {
    return { status: "known", all_day: true, windows: [], ...source };
  }
  const windows = Array.isArray(value.windows)
    ? value.windows
        .map((window) => ({
          startMinute: parseClock(String(window?.opens || ""), { allowEndOfDay: false }),
          endMinute: parseClock(String(window?.closes || ""), { allowEndOfDay: true }),
        }))
        .filter(({ startMinute, endMinute }) =>
          startMinute !== null && endMinute !== null && startMinute < endMinute,
        )
        .sort((left, right) => left.startMinute - right.startMinute || left.endMinute - right.endMinute)
        .slice(0, 4)
        .map(({ startMinute, endMinute }) => ({
          opens: formatLocalMinute(startMinute),
          closes: formatLocalMinute(endMinute),
        }))
    : [];
  return windows.length ? { status: "known", all_day: false, windows, ...source } : null;
}

// A weekly schedule says when a place is usually open, not that it keeps those
// hours on Christmas Eve, or on the country's own holidays when the country is
// known. On a feast day they become the ordinary hours of an
// unconfirmed day. Open around the clock and closed that weekday stay as said.
function feastDayHours(fact, date, country = null) {
  if (fact?.status !== 'known' || fact.all_day || !isFeastDay(date, country)) return fact;
  return { ...fact, status: 'unknown', windows: [], ordinary_status: 'known',
    ordinary_windows: fact.windows, uncertainty: 'holiday_exceptions' };
}

const FEAST_DAY_UNCONFIRMED = 'opening_hours_holiday_unconfirmed';

function feastDayAvailability(availability, fact, date, country = null) {
  return availability?.eligible === true && feastDayHours(fact, date, country) !== fact
    ? unknown(FEAST_DAY_UNCONFIRMED) : availability;
}

/**
 * The windows a plan may not contradict: this day's own, or on an unconfirmed
 * holiday the ordinary ones. A limit for ordering and arrival only; it never
 * makes the place open. Null when there are none, or it is open all day.
 */
function planningWindows(value) {
  const fact = normalizeSelectedDayHoursFact(value);
  const [windows, raw] = fact?.status === 'known' && !fact.all_day ? [fact.windows, value.windows]
    : fact?.uncertainty === 'holiday_exceptions' && fact.ordinary_status === 'known' ? [fact.ordinary_windows, value.ordinary_windows] : [null, null];
  // The normalizer drops unsupported windows and caps at four: only a complete set is a limit.
  return windows?.length && windows.length < 4 && windows.length === raw.length ? windows : null;
}

// A regular schedule is useful context, but never certifies a conditional day.
// Unlike the legacy known/closed shapes, this fact requires complete provenance
// or, for a weekly schedule on a feast day, says none at all.
function normalizeConditionalSelectedDayHoursFact(value) {
  if (value.all_day !== false || !Array.isArray(value.windows) || value.windows.length ||
      !["known", "closed"].includes(value.ordinary_status) || !Array.isArray(value.ordinary_windows) ||
      !["holiday_exceptions", "unresolved_conditions"].includes(value.uncertainty)) return null;
  const bare = value.uncertainty === "holiday_exceptions" &&
    ["date", "timezone", "source_url", "observed_at"].every(key => value[key] === undefined);
  const source = bare ? {} : selectedDaySourceMetadata(value);
  if (!bare && (!source.date || /[\u0000-\u0020\u007f\\]/.test(value.source_url) ||
      !isValidIsoDate(value.observed_at.slice(0, 10)))) return null;
  const windows = value.ordinary_windows;
  if (value.ordinary_status === "closed" ? windows.length !== 0 :
      !windows.length || windows.length > 4 || windows.some(window =>
        typeof window?.opens !== "string" || typeof window?.closes !== "string" ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(window.opens) ||
        !/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.test(window.closes) ||
        window.opens >= window.closes)) return null;
  return {
    status: "unknown", all_day: false, windows: [], ordinary_status: value.ordinary_status,
    ordinary_windows: windows.map(window => ({ opens: window.opens, closes: window.closes })),
    uncertainty: value.uncertainty, ...source,
  };
}

/**
 * Build the local window used by same-day Planner eligibility. Today starts at
 * the trusted local clock; a future day evaluates the whole local date.
 */
function buildLocalDayAvailabilityWindow({ requestedDate, nowLocalIso, endMinute = null } = {}) {
  const date = typeof requestedDate === "string" ? requestedDate.trim() : "";
  if (!ISO_DATE.test(date) || !isValidIsoDate(date)) return null;

  const localNow = typeof nowLocalIso === "string" ? nowLocalIso.match(LOCAL_ISO) : null;
  if (!localNow) return null;
  let startMinute = 0;
  if (localNow && localNow[1] === date) {
    const hour = Number(localNow[2]);
    const minute = Number(localNow[3]);
    if (hour > 23 || minute > 59) return null;
    startMinute = hour * 60 + minute;
  } else if (localNow && date < localNow[1]) {
    return null;
  }

  if (startMinute >= 1440) return null;
  return {
    weekday: weekdayForIsoDate(date),
    // Hours may name this very date as an exception to the week.
    date,
    startMinute,
    // The traveller may have to be done earlier than midnight.
    endMinute: Number.isInteger(endMinute) && endMinute > startMinute && endMinute < 1440 ? endMinute : 1440,
  };
}

function isValidIsoDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, 12));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

/**
 * The week a source states, and the dates it names as exceptions to it, such as
 * "Mo off; Tu-Su 10:00-18:00; Jan 01,06 off". One unreadable rule still leaves
 * the whole expression unread.
 */
function parseOpeningHours(value) {
  const schedule = Array.from({ length: 7 }, () => ({ seen: false, intervals: [] }));
  const exceptions = [];
  const rules = splitWeeklyRules(value);
  let weekly = 0;

  for (const rule of rules) {
    const exception = parseExceptionRule(rule);
    if (exception) {
      exceptions.push({ ...exception, after: weekly });
      continue;
    }
    const parsed = parseRule(rule);
    if (!parsed) return null;
    weekly += 1;
    for (const day of parsed.days) {
      // Overlapping selectors need the full OSM precedence grammar. Fail open
      // rather than guessing whether a later rule replaces or extends an earlier.
      if (schedule[day].seen) return null;
      schedule[day] = { seen: true, intervals: parsed.intervals };
    }
  }
  if (!weekly) return null;
  // A later rule wins, so only a closure written after the whole week holds.
  for (const exception of exceptions) exception.closed &&= exception.after === weekly;
  return { schedule, exceptions };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A rule for named dates or months, with no weekday in it. "PH off" is one too:
 * which days are holidays is settled by the feast-day check, not here. Holiday
 * hours other than closed, and anything else, are not read.
 */
function parseExceptionRule(rule) {
  const match = rule.match(/^(.+?)\s*:?\s+((?:off|closed)|\d{1,2}:\d{2}.*)$/i);
  if (!match || /['"|]/.test(rule)) return null;
  const isClosed = /^(?:off|closed)$/i.test(match[2]);
  if (match[1] === "PH") return isClosed ? { closed: true, ranges: [] } : null;
  if (!isClosed && !parseIntervals(match[2])) return null;
  const ranges = parseDateRanges(match[1]);
  return ranges && { closed: isClosed, ranges };
}

// "Jan 01,06", "Dec 24-26", "Nov-Mar" or "Apr 24-Sep 20" as [from, through] in MM-DD.
function parseDateRanges(value) {
  const ranges = [];
  let month = null;
  for (const part of value.split(",")) {
    const range = part.trim().match(/^(?:([A-Z][a-z]{2})(?:\s+(\d{1,2}))?|(\d{1,2}))(?:\s*-\s*(?:([A-Z][a-z]{2})(?:\s+(\d{1,2}))?|(\d{1,2})))?$/);
    if (!range) return null;
    const [, fromMonth, fromDay, bareDay, toMonth, toDay, bareToDay] = range;
    if (fromMonth) month = MONTHS.indexOf(fromMonth);
    const lastMonth = toMonth ? MONTHS.indexOf(toMonth) : month;
    if (month === null || month < 0 || lastMonth < 0) return null;
    const firstDay = fromDay || bareDay;
    const lastDay = toDay || bareToDay || (toMonth ? null : firstDay);
    // "Dec 24-Jan" and "Dec-26" name no clear end.
    if (Boolean(firstDay) !== Boolean(lastDay)) return null;
    const from = monthDay(month, firstDay || 1);
    const through = monthDay(lastMonth, lastDay || 31);
    if (Number(firstDay || 1) < 1 || Number(firstDay || 1) > 31 || Number(lastDay || 31) < 1 || Number(lastDay || 31) > 31) return null;
    ranges.push([from, through]);
    month = lastMonth;
  }
  return ranges;
}

function monthDay(month, day) {
  return `${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The source's hours on one local day, or null when it does not settle them.
 * An expression with exceptions says nothing about a weekday without a date.
 */
function intervalsOnDay(openingHours, { weekday, date }) {
  const parsed = parseOpeningHours(openingHours);
  const { schedule, exceptions } = parsed || {};
  if (parsed && !exceptions.length) return intervalsForLocalDay(schedule, weekday);
  if (typeof date !== "string" || !ISO_DATE.test(date) || !isValidIsoDate(date) || weekdayForIsoDate(date) !== weekday) return null;
  if (!parsed) return seasonalIntervalsOnDay(openingHours, date);

  const named = iso => {
    const hits = exceptions.filter(({ ranges }) => rangeOn(ranges, iso));
    return !hits.length ? "week" : hits.every(hit => hit.closed) ? "closed" : "unsettled";
  };
  const today = named(date);
  const yesterday = named(dayBefore(date));
  const previous = (weekday + 6) % 7;
  const runsOver = schedule[previous].intervals.some(([, end]) => end > 1440);
  if (today === "unsettled" || (yesterday === "unsettled" && runsOver)) return seasonalIntervalsOnDay(openingHours, date);
  const own = schedule.slice();
  if (today === "closed") own[weekday] = { seen: true, intervals: [] };
  if (yesterday === "closed") own[previous] = { seen: true, intervals: [] };
  return intervalsForLocalDay(own, weekday);
}

function dayBefore(date) {
  const before = new Date(`${date}T12:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  return before.toISOString().slice(0, 10);
}

const rangeOn = (ranges, iso) => ranges.find(([from, through]) => {
  const day = iso.slice(5);
  return from <= through ? day >= from && day <= through : day >= from || day <= through;
});

// --- Hours that hold for part of the year ---

const WHOLE_YEAR = 366;
// A week written after "Apr-Sep" may still be about that season. One written
// after "Dec 24" is not about Christmas Eve.
const SHORTEST_SEASON = 7;
const WEEKDAY_OR_HOLIDAY = /\b(?:Su|Mo|Tu|We|Th|Fr|Sa|PH)\b/;
const STARTS_RULE = new RegExp(`^\\s*(?:${[...MONTHS, ...Object.keys(DAY_INDEX), "PH"].join("|")})\\b`);

/**
 * "May-Sep Mo-Su 10:00-20:00; Oct-Apr Sa-Su 11:00-16:00": rules in the order they
 * are written, each for some dates (or all), some weekdays (or all) and some
 * hours. Null when one of them is not understood, or when no hours belong to a
 * part of the year: an ordinary week is read above, and only there.
 */
function parseSeasonalHours(value) {
  const rules = [];
  let season = null;
  for (const semicolonRule of value.split(";")) {
    let text = "", added = false;
    for (const part of semicolonRule.split(",")) {
      if (text && hasRuleBody(text) && STARTS_RULE.test(part)) {
        rules.push({ text, added });
        [text, added] = [part, true];
      } else text = text ? `${text},${part}` : part;
    }
    if (text.trim()) rules.push({ text, added });
  }
  for (const rule of rules) {
    const text = rule.text.trim();
    const at = text.search(/\b(?:off|closed|\d{1,2}:\d{2})\b/i);
    if (at < 0 || /['"|]/.test(text)) return null;
    const selector = text.slice(0, at).trim();
    const split = selector.search(WEEKDAY_OR_HOLIDAY);
    const dates = (split < 0 ? selector : selector.slice(0, split)).replace(/\s*:?\s*$/, "");
    const days = (split < 0 ? "" : selector.slice(split)).split(",").map(day => day.trim());
    const weekdays = days.filter(day => day && day !== "PH").join(",");
    rule.ranges = dates ? parseDateRanges(dates) : null;
    rule.named = split >= 0;
    rule.holiday = days.includes("PH");
    rule.days = weekdays ? parseDaySelector(weekdays) : rule.named ? [] : Object.values(DAY_INDEX);
    rule.intervals = /^(?:off|closed)$/i.test(text.slice(at)) ? [] : parseIntervals(text.slice(at));
    if ((dates && !rule.ranges) || !rule.days || !rule.intervals) return null;
    rule.season = rule.ranges || season;
    if (rule.ranges) season = rule.ranges.some(range => daysIn(range) >= SHORTEST_SEASON) ? rule.ranges : null;
  }
  return rules.some(rule => rule.ranges && rule.intervals.length) ? rules : null;
}

function daysIn([from, through]) {
  // A whole month is written as its 31st; 2024 has every date there is.
  const dayOfYear = ([month, day]) => Math.min(Date.UTC(2024, month - 1, day), Date.UTC(2024, month, 0)) / 864e5;
  const days = dayOfYear(through.split("-").map(Number)) - dayOfYear(from.split("-").map(Number)) + 1;
  return days > 0 ? days : days + WHOLE_YEAR;
}

/**
 * One date by these rules: its hours, [] when closed, null when they do not
 * settle it, undefined when none of them speaks of that time of the year. The
 * later rule wins, as the map defines it, except where it was hardly meant to:
 * when it undoes one for a shorter part of the year, or names no weekday and
 * undoes a weekday's closure. `continued`: a rule without dates belongs to the
 * season written before it.
 */
function hoursByRules(rules, date, continued) {
  const weekday = weekdayForIsoDate(date);
  let stated = false, last = null, unsettled = false, holiday = false;
  for (const rule of rules) {
    const ranges = continued ? rule.season : rule.ranges;
    const range = ranges && rangeOn(ranges, date);
    if (ranges && !range) continue;
    const closes = !rule.intervals.length;
    stated ||= !closes;
    holiday ||= rule.holiday && !closes;
    if (!rule.days.includes(weekday)) continue;
    const span = range ? daysIn(range) : WHOLE_YEAR;
    unsettled = Boolean(last) && String(last.rule.intervals) !== String(rule.intervals) && (closes ? span > last.span && !rule.named
      : rule.added || span > last.span || (!last.rule.intervals.length && last.rule.named && !rule.named));
    last = { rule, span };
  }
  if (!last && !stated) return undefined;
  const hours = last ? last.rule.intervals : [];
  return unsettled || (!hours.length && holiday) ? null : hours;
}

function seasonalIntervalsOnDay(value, date) {
  const rules = parseSeasonalHours(value);
  if (!rules) return null;
  const readings = [false, true].map(continued => {
    const [own, before] = [date, dayBefore(date)].map(day => hoursByRules(rules, day, continued));
    if (!own || (before === null && rules.some(({ intervals }) => intervals.some(([, end]) => end > 1440)))) return null;
    const weekday = weekdayForIsoDate(date);
    const schedule = Array.from({ length: 7 }, (_, day) => ({ intervals: day === weekday ? own : day === (weekday + 6) % 7 ? before || [] : [] }));
    return intervalsForLocalDay(schedule, weekday);
  });
  return String(readings[0]) === String(readings[1]) && readings.every(Boolean) ? readings[0] : null;
}

// OSM schedules commonly separate complete day rules with either semicolons
// or commas. A comma is also valid inside a day selector ("Sa,Su") and between
// two time windows, so split only when the text before it already has a rule
// body and the suffix starts another complete day selector + body.
function splitWeeklyRules(value) {
  const rules = [];
  for (const semicolonRule of value.split(";")) {
    let start = 0;
    for (let index = 0; index < semicolonRule.length; index += 1) {
      if (semicolonRule[index] !== ",") continue;
      const prefix = semicolonRule.slice(start, index).trim();
      const suffix = semicolonRule.slice(index + 1);
      if (hasRuleBody(prefix) && startsCompleteDayRule(suffix)) {
        rules.push(prefix);
        start = index + 1;
      }
    }
    const tail = semicolonRule.slice(start).trim();
    if (tail) rules.push(tail);
  }
  return rules;
}

function hasRuleBody(value) {
  return /\b(?:off|closed|\d{1,2}:\d{2})\b/i.test(value);
}

function startsCompleteDayRule(value) {
  return /^\s*(?:Su|Mo|Tu|We|Th|Fr|Sa)(?:-(?:Su|Mo|Tu|We|Th|Fr|Sa))?(?:\s*,\s*(?:Su|Mo|Tu|We|Th|Fr|Sa)(?:-(?:Su|Mo|Tu|We|Th|Fr|Sa))?)*\s+(?:off\b|closed\b|\d{1,2}:\d{2})/i.test(value);
}

function parseRule(rule) {
  if (/['"|]/.test(rule)) return null;
  const bodyMatch = rule.match(/\b(?:off|closed|\d{1,2}:\d{2})\b/i);
  if (!bodyMatch || bodyMatch.index === undefined) return null;

  const daySelector = rule.slice(0, bodyMatch.index).trim();
  const body = rule.slice(bodyMatch.index).trim();
  const days = daySelector ? parseDaySelector(daySelector) : Object.values(DAY_INDEX);
  if (!days) return null;
  if (/^(?:off|closed)$/i.test(body)) return { days, intervals: [] };

  const intervals = parseIntervals(body);
  return intervals ? { days, intervals } : null;
}

function parseIntervals(body) {
  const intervalTokens = body.split(",").map((entry) => entry.trim()).filter(Boolean);
  if (!intervalTokens.length) return null;
  const intervals = [];
  for (const token of intervalTokens) {
    const match = token.match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
    if (!match) return null;
    const start = parseClock(match[1], { allowEndOfDay: false });
    const rawEnd = parseClock(match[2], { allowEndOfDay: true });
    if (start === null || rawEnd === null || rawEnd === start) return null;
    intervals.push([start, rawEnd < start ? rawEnd + 1440 : rawEnd]);
  }
  return intervals;
}

function parseDaySelector(value) {
  const compact = value.replace(/\s+/g, "");
  if (!compact) return null;
  const out = new Set();
  for (const part of compact.split(",")) {
    const range = part.split("-");
    if (range.length === 1 && DAY_TOKEN.test(range[0])) {
      out.add(DAY_INDEX[range[0]]);
      continue;
    }
    if (range.length !== 2 || !DAY_TOKEN.test(range[0]) || !DAY_TOKEN.test(range[1])) return null;
    let day = DAY_INDEX[range[0]];
    const end = DAY_INDEX[range[1]];
    for (let steps = 0; steps < 7; steps += 1) {
      out.add(day);
      if (day === end) break;
      day = (day + 1) % 7;
    }
  }
  return out.size ? [...out] : null;
}

function parseClock(value, { allowEndOfDay }) {
  const match = String(value).match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute > 59 || hour > 24 || (hour === 24 && (!allowEndOfDay || minute !== 0))) return null;
  return hour * 60 + minute;
}

function formatLocalMinute(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1440) return null;
  if (value === 1440) return "24:00";
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function intervalsForLocalDay(schedule, weekday) {
  const intervals = [];
  for (const interval of schedule[weekday].intervals) {
    intervals.push([interval[0], Math.min(interval[1], 1440)]);
  }
  const previous = (weekday + 6) % 7;
  for (const interval of schedule[previous].intervals) {
    if (interval[1] > 1440) intervals.push([0, interval[1] - 1440]);
  }
  return intervals.filter(([start, end]) => end > start);
}

function weekdayForIsoDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
}

function available() {
  return {
    eligible: true,
    status: "available_in_window",
    reason: "opening_hours_overlap_query_window",
  };
}

function closed() {
  return {
    eligible: false,
    status: "closed_for_window",
    reason: "opening_hours_closed_for_query_window",
  };
}

function unknown(reason) {
  return { eligible: true, status: "unknown", reason };
}

module.exports = {
  buildSelectedDayHoursFact,
  buildLocalDayAvailabilityWindow,
  evaluateOpeningHoursForWindow,
  FEAST_DAY_UNCONFIRMED,
  feastDayAvailability,
  feastDayHours,
  isAlwaysClosedOpeningHours,
  normalizeOpeningHours,
  normalizeOpeningHoursSource,
  normalizeSelectedDayHoursFact,
  planningWindows,
};
