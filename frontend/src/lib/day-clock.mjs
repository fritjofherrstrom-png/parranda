/**
 * About when a day reaches each stop, from three things it says out loud: when
 * you start, the walks between the stops, and a usual stay for each kind of
 * place. It is a plan's arithmetic, never a promise and never an opening hour.
 *
 * Today the start is the place's own time when the day was built. Another day
 * has none, so one is suggested: the earliest that puts meals at mealtimes and
 * indoor sights in the daytime, and keeps every opening hour a source states.
 * When no start does, there are no times at all rather than wrong ones.
 */
import { BARS_OPEN_FROM as BARS_FROM, BAR_TYPES as BARS, DINNER_FROM, DOOR_WAIT, MEAL_TYPES as MEALS, usualStayOf, waitsForEvening } from "../../../shared/usual-stays.mjs";
import { EARLIEST_START } from "../../../shared/day-window.mjs";

const INDOOR_SIGHTS = new Set(["museum", "gallery", "castle", "palace", "church", "mosque", "synagogue", "temple", "library"]);
const LUNCH = [11 * 60 + 30, 14 * 60 + 30];
const DINNER = [17 * 60 + 30, 21 * 60];
const SIGHT_HOURS = [10 * 60, 16 * 60 + 30];
const BANDS = { morning: [6 * 60, 11 * 60 + 30], midday: [11 * 60, 15 * 60 + 30], afternoon: [14 * 60, 18 * 60 + 30], evening: [17 * 60, 23 * 60] };
const FIRST_START = 9 * 60 + 30;
const LAST_START = 20 * 60;
const LATEST = 23 * 60 + 30;
/** Minutes past the end that no estimate can tell from in time. */
const GRACE = 10;
const shortVisit = (stop) => stop?.type === "museum" ? 45 : 30;
const CLOCK = /^(\d{2}):(\d{2})$/;
const LOCAL = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)/;

const minutes = (value) => { const m = CLOCK.exec(String(value || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const within = (value, [from, to]) => value >= from && value <= to;
export const clockLabel = (minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export const usualStay = (stop) => usualStayOf(stop?.type);

/** The opening spans a source states for the day (or usually, on a holiday), or null when they cannot be read. */
function statedSpans(stop) {
  const hours = stop?.selected_day_hours;
  const windows = hours?.status === "unknown" && hours.ordinary_status === "known" ? hours.ordinary_windows
    : hours?.status === "known" && hours.all_day !== true ? hours.windows : null;
  if (!Array.isArray(windows)) return null;
  const spans = windows.map((window) => [minutes(window?.opens), minutes(window?.closes)]);
  return spans.length && spans.every(([opens, closes]) => opens !== null && closes !== null) ? spans : null;
}

const fits = (stop, arrival, [opens, closes]) =>
  arrival >= opens && arrival + Math.min(shortVisit(stop), usualStay(stop)) <= (closes <= opens ? closes + 1440 : closes);

/** false only when the source's own complete hours say this visit cannot be made then. */
function hoursAllow(stop, arrival) {
  const hours = stop?.selected_day_hours;
  if (hours?.status === "closed" || stop?.arrival_hours?.status === "ended") return false;
  // A holiday leaves today's hours unconfirmed, but the card still shows the
  // regular ones. A time must not contradict them either.
  if (hours?.status === "unknown" && hours.ordinary_status === "closed") return false;
  const spans = statedSpans(stop);
  return !spans || spans.some((span) => fits(stop, arrival, span));
}

/** What the stated hours say about an arrival, in the words of the server's own `arrival_hours`. */
function arrivalConflict(stop, arrival) {
  const spans = statedSpans(stop);
  if (!spans || spans.some((span) => fits(stop, arrival, span))) return null;
  const later = spans.map(([opens]) => opens).filter((opens) => opens > arrival);
  return later.length ? { status: "opens_later", opens: clockLabel(Math.min(...later)) } : { status: "ended" };
}

const waitsUntil = (stop, dined) => waitsForEvening(stop?.type, dined || stop?.daypart === "evening");

/**
 * `given`: the reader set the start, so a bar that comes first and states no
 * hours waits too. `doors`: an arrival a little before the stated opening waits for it.
 */
function walkDay(stops, walks, start, { given = false, doors = false } = {}) {
  const times = [];
  let at = start, dined = false;
  for (const [index, stop] of stops.entries()) {
    // A second table is the dinner, wherever the first one was lunch.
    at = Math.max(at + walks[index], index || (given && !statedSpans(stop)) ? waitsUntil(stop, dined) : 0);
    dined ||= MEALS.has(String(stop?.type || ""));
    if (doors && !hoursAllow(stop, at)) {
      const opens = Math.min(...(statedSpans(stop) || []).map(([from]) => from).filter((from) => from > at));
      if (opens - at <= DOOR_WAIT) at = opens;
    }
    times.push(at);
    at += usualStay(stop);
  }
  return times;
}

function sensible(stops, times, parts = Object.keys(BANDS)) {
  const meals = [];
  for (const [index, stop] of stops.entries()) {
    const at = times[index];
    const type = String(stop?.type || "");
    if (MEALS.has(type)) {
      const meal = within(at, LUNCH) ? "lunch" : within(at, DINNER) ? "dinner" : null;
      if (!meal || meals.includes(meal)) return false;
      meals.push(meal);
    }
    if (BARS.has(type) && at < BARS_FROM - 60) return false;
    if (INDOOR_SIGHTS.has(type) && stop?.selected_day_hours?.status !== "known" && !within(at, SIGHT_HOURS)) return false;
    if (parts.includes(stop?.daypart) && !within(at, BANDS[stop.daypart])) return false;
  }
  return true;
}

const allowed = (stops, times) => times.at(-1) <= LATEST && stops.every((stop, index) => hoursAllow(stop, times[index]));
const five = (minute) => Math.round(minute / 5) * 5;
/** When the day is over, told only to somebody who gave it an end. */
function ending(over, planEnd) {
  const done = five(over), end = minutes(planEnd);
  return end === null ? {} : { done: clockLabel(done % 1440), end: planEnd, over: done > end + GRACE };
}

/**
 * @param {{ stops: any[], walks: (number | null)[], date?: string | null, now?: string | null }} input
 *   walks: minutes into each stop; the first from where the day starts (0 when it starts there).
 *   now: the place's local time when the day was built, "2026-12-23T14:51:00".
 *   planStart, planEnd: the hours the traveller gave the day, "10:00".
 * @returns {{ start: string, suggested: boolean, times: string[], stay: [number, number], done?: string, end?: string, over?: boolean, free?: number } | null}
 *   free: the stop the day waits for, with time of one's own before it.
 */
export function dayClock({ stops, walks, date = null, now = null, planStart = null, planEnd = null }) {
  if (!Array.isArray(stops) || stops.length < 2 || walks?.length !== stops.length) return null;
  if (!walks.every((walk) => Number.isFinite(walk) && walk >= 0)) return null;
  if (stops.some((stop) => stop?.is_live_event === true)) return null;
  const local = LOCAL.exec(String(now || ""));
  if (!local || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) || date < local[1]) return null;
  let start = null, walked = null;
  // A start the traveller chose is the start, on any day.
  const chosen = minutes(planStart);
  const suggested = date !== local[1] && chosen === null;
  if (!suggested) {
    const begins = chosen ?? five(Number(local[2]) * 60 + Number(local[3]));
    let times = walkDay(stops, walks, begins, { given: true });
    // Nine o'clock was asked for and the museum opens at ten: it is waited for.
    if (!allowed(stops, times)) times = walkDay(stops, walks, begins, { given: true, doors: true });
    // The day is already under way: its times are said as they fall, late or
    // not. Only an hour the source states can take them away, or a dinner the
    // day keeps for the evening that these stays would reach in the afternoon.
    // In the small hours there is no day to put on a clock.
    const early = stops.some((stop, index) => MEALS.has(String(stop?.type || "")) && stop?.daypart === "evening" && times[index] < BANDS.evening[0]);
    if (begins >= BANDS.morning[0] && !early && allowed(stops, times)) [start, walked] = [begins, times];
  } else {
    // An end alone leaves the start open: earlier than usual when the train is
    // early, and the first one the hours allow when no other keeps the end.
    const end = minutes(planEnd);
    const first = end === null ? FIRST_START : Math.max(EARLIEST_START, Math.min(FIRST_START, end - 180));
    const search = (good) => {
      for (let begins = first; begins <= LAST_START && start === null; begins += 15) {
        const times = walkDay(stops, walks, begins);
        if (allowed(stops, times) && good(times)) start = begins;
      }
    };
    const likes = [
      (times) => sensible(stops, times),
      // Two museums before a table that is no later than lunch may not fit the
      // hours of a "midday" the plan never counted. The meals decide then, and the
      // headings are read off the clock. What waits for the evening still does.
      (times) => sensible(stops, times, ["evening"]),
    ];
    if (end !== null) {
      // A start that keeps the end comes before a nicer one that does not, and
      // when none keeps it, the earliest is the least late.
      const kept = (times) => times.at(-1) + usualStay(stops.at(-1)) <= end + GRACE;
      for (const suits of [...likes, () => true]) search((times) => suits(times) && kept(times));
      search(() => true);
    }
    for (const suits of likes) search(suits);
  }
  if (start === null) return null;
  walked ??= walkDay(stops, walks, start);
  const times = walked;
  const stays = stops.map(usualStay);
  const free = stops.findIndex((stop, index) => index > 0 && walked[index] - walked[index - 1] - stays[index - 1] - walks[index] >= 45);
  return { start: clockLabel(start), suggested, times: times.map((minute) => clockLabel(five(minute))),
    stay: [Math.min(...stays), Math.max(...stays)],
    ...(free > 0 ? { free } : {}),
    ...ending(times.at(-1) + stays.at(-1), planEnd) };
}

/**
 * The same arithmetic for a day already under way: the stops from `from` on,
 * without those skipped, starting at `start`. The reader is out there, so an
 * hour that no longer fits is said beside its stop (`hours`), not a reason to
 * give no times. Dinner and bars still wait for the evening when the rest of the
 * day gets shorter, unless the reader goes on from there now.
 *
 * @param {{ stops: any[], walks: (number | null)[], start: string, from?: number, skipped?: (index: number) => boolean, planned?: (string | null)[] | null, planEnd?: string | null }} input
 */
export function retimeDay({ stops, walks, start, from = 0, skipped = () => false, planned = null, planEnd = null }) {
  const begins = minutes(start);
  if (!Array.isArray(stops) || walks?.length !== stops.length || begins === null || begins < BANDS.morning[0]) return null;
  if (stops.some((stop) => stop?.is_live_event === true)) return null;
  const times = stops.map(() => null);
  const hours = stops.map(() => null);
  const stays = [];
  let at = five(begins), dined = false, free = 0;
  for (const [index, stop] of stops.entries()) {
    if (index < from || skipped(index)) continue;
    if (!Number.isFinite(walks[index]) || walks[index] < 0) break;
    at += walks[index];
    const meal = MEALS.has(String(stop?.type || "")), kept = minutes(planned?.[index]);
    const waits = waitsUntil(stop, dined || (kept !== null && kept >= DINNER[0]));
    if (at < waits && (stays.length || meal)) {
      const until = kept !== null && kept >= BANDS.evening[0] ? Math.max(at, kept) : waits;
      if (!free && stays.length && until - at >= 45) free = index;
      at = until;
    }
    dined ||= meal;
    times[index] = clockLabel(five(at) % 1440);
    hours[index] = arrivalConflict(stop, at);
    stays.push(usualStay(stop));
    at += usualStay(stop);
  }
  if (!stays.length) return null;
  return { start: clockLabel(five(begins)), suggested: false, times, stay: [Math.min(...stays), Math.max(...stays)], hours,
    ...(free ? { free } : {}), ...ending(at, planEnd) };
}

/**
 * The daypart each stop is listed under. The day's own, unless its clock says
 * another: a day begun late reaches a planned "afternoon" table at 19:50, and a
 * heading above that time must not call it afternoon. Then every heading is
 * read off the clock, so they still follow one another down the page.
 */
export function stopDayparts(stops, clock) {
  const own = stops.map((stop) => String(stop?.daypart || ""));
  if (clock?.times?.length !== stops.length) return own;
  const times = clock.times.map(minutes);
  if (own.some(Boolean) && own.every((part, index) => times[index] === null || !BANDS[part] || within(times[index], BANDS[part]))) return own;
  const read = times.map((at, index) => at === null ? own[index]
    : at < BANDS.morning[0] ? "evening" : at < 11 * 60 ? "morning" : at < 14 * 60 ? "midday" : at < 17 * 60 + 30 ? "afternoon" : "evening");
  // A stop without a time (visited, or skipped today) never stands under a later part than the next one.
  const order = Object.keys(BANDS);
  for (let index = read.length - 2; index >= 0; index -= 1) {
    if (times[index] === null && order.indexOf(read[index]) > order.indexOf(read[index + 1]) && read[index + 1]) read[index] = read[index + 1];
  }
  return read;
}

const FEEDS = new Set([...MEALS, "street-food", "cafe", "cafe-bar", "bakery", "market", "event_market"]);

/**
 * Where a day without a table meets lunchtime: the stop it is had before, and
 * about when. Null when the day already has somewhere to eat around noon, or
 * is not out then.
 *
 * @returns {{ before: number, at: string } | null}
 */
export function lunchGap(stops, clock) {
  const times = clock?.times?.map(minutes);
  if (!times || times.length !== stops.length) return null;
  if (stops.some((stop, index) => times[index] !== null && FEEDS.has(String(stop?.type || "")) && within(times[index], [11 * 60, 15 * 60]))) return null;
  for (let index = 1; index < stops.length; index += 1) {
    if (times[index - 1] === null || times[index] === null) continue;
    const leaves = five(times[index - 1] + usualStay(stops[index - 1]));
    if (within(leaves, [LUNCH[0], 13 * 60 + 45])) return { before: index, at: clockLabel(leaves) };
  }
  return null;
}

/** The assumption, said once where the times begin. */
export function dayClockNote(clock, lang = "en") {
  if (!clock) return "";
  const [least, most] = clock.stay;
  const stay = least === most ? `${least}` : `${least}–${most}`;
  const wait = clock.free === undefined ? "" : lang === "sv" ? ` Före stoppet ${clock.times[clock.free]} har du fri tid.` : ` You have free time before the ${clock.times[clock.free]} stop.`;
  // The end the traveller must keep comes first when the day does not hold it.
  const ending = !clock.end ? "" : lang === "sv"
    ? clock.over ? ` Klar först runt ${clock.done}, efter din sluttid ${clock.end}: hoppa över ett stopp eller korta ett besök.` : ` Klar runt ${clock.done}.`
    : clock.over ? ` Done only around ${clock.done}, after your ${clock.end}: skip a stop or shorten a visit.` : ` Done around ${clock.done}.`;
  if (lang === "sv") return (clock.suggested
    ? `Börja gärna ${clock.start}. Tiderna är ungefärliga och räknar med ${stay} min per stopp.`
    : `Tiderna är ungefärliga från ${clock.start} och räknar med ${stay} min per stopp.`) + wait + ending;
  return (clock.suggested
    ? `A good start is ${clock.start}. Times are approximate and allow ${stay} min per stop.`
    : `Times are approximate from ${clock.start} and allow ${stay} min per stop.`) + wait + ending;
}
