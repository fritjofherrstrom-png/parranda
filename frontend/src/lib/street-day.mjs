/**
 * The day on the street: what the reader does with today's line on this device.
 * A stop skipped today and the times counted from now change what the line says,
 * never the day itself: nothing here reaches the server, a saved day or a share.
 */
import { dayClock, retimeDay } from "./day-clock.mjs";
import { distanceKm } from "./line-progress.mjs";
import { stopTitle } from "../../../shared/readable-name.mjs";
import { mapsPlaceUrl } from "./maps-links.mjs";
import { selectedDayHoursLabel } from "./selected-day-hours.mjs";
import { stopHoursUnknown, stopPlaceDetails } from "./stop-card-facts.mjs";

/** One record, for one date: a new day starts without marks and leaves no history. */
export const STREET_KEY = "parranda:street-today";
/** Where the reader said they are staying. Read here and nowhere else. */
export const STAY_KEY = "parranda:stay";
export const STAY_MAX = 160;

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const TRUSTED_TIMEZONES = new Set(["resolver_attested", "derived_from_weather_provider"]);

export const stopId = (stop) => String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim();

/** The place's own date and clock at `instant`, or null without a trusted timezone. */
export function placeClock(time, instant = Date.now()) {
  if (time?.timezone_known !== true || !TRUSTED_TIMEZONES.has(time.timezone_trust) || !Number.isFinite(instant)) return null;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: time.timezone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, clock: `${parts.hour}:${parts.minute}` };
  } catch {
    return null;
  }
}

/** The stored marks, only when they were made for this date. */
export function readStreetMarks(value, date) {
  const none = { date, skipped: [], timesFrom: null };
  if (!date || value?.date !== date) return none;
  const from = value.timesFrom;
  return {
    date,
    skipped: Array.isArray(value.skipped) ? [...new Set(value.skipped.filter((id) => typeof id === "string" && id))].slice(0, 100) : [],
    timesFrom: from && CLOCK.test(from.at) && typeof from.stop === "string" && from.stop && Number.isFinite(from.walk) && from.walk >= 0
      ? { at: from.at, stop: from.stop, walk: from.walk } : null,
  };
}

const sum = (values) => values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null;

/** The walk past skipped stops: the server's own estimate for two points, never longer than going by way of them. */
function walkPast(from, to, legs) {
  const through = { km: sum(legs.map((leg) => leg?.km)), minutes: sum(legs.map((leg) => leg?.minutes)) };
  if (![from?.lat, from?.lng, to?.lat, to?.lng].every(Number.isFinite)) return through;
  const km = Math.round(distanceKm(from, to) * 12.2) / 10;
  const direct = { km, minutes: Math.max(2, Math.round(km * 12)) };
  return through.minutes !== null && through.minutes < direct.minutes ? through : direct;
}

/**
 * The line as it is walked today: the walk into each stop, what comes before
 * the first one, and about when each is reached.
 *
 *   legs       the published walk into each core stop (null for the first);
 *   startLeg   the published walk from the day's own start, when it has one;
 *   skipped    stop ids left out today;
 *   timesFrom  { at, stop, walk }: the place's clock when the reader asked for
 *              times from now, the stop they go on from, and the walk to it.
 */
export function streetLine({ core, live = false, legs, startLeg = null, date = null, now = null, planHours = null, skipped = new Set(), timesFrom = null }) {
  const out = (index) => skipped.has(stopId(core[index])) && stopId(core[index]) !== "";
  const plan = live ? null : dayClock({ stops: core, walks: core.map((_, i) => (i === 0 ? startLeg?.minutes ?? 0 : legs[i]?.minutes ?? null)), date, now,
    planStart: planHours?.plan_start ?? null, planEnd: planHours?.plan_end ?? null });
  const planEnd = planHours?.plan_end ?? null;
  const shownLegs = core.map(() => null);
  const walks = core.map(() => null);
  let lead = startLeg;
  let last = -1;
  core.forEach((stop, index) => {
    if (out(index)) return;
    if (last < 0) {
      if (index === 0) shownLegs[0] = legs[0];
      else if (startLeg) {
        const by = [startLeg, ...legs.slice(1, index + 1)];
        lead = { ...startLeg, km: sum(by.map((leg) => leg?.km)), minutes: sum(by.map((leg) => leg?.minutes)) };
      }
      walks[index] = index > 0 && startLeg ? lead.minutes : startLeg?.minutes ?? 0;
    } else {
      shownLegs[index] = last === index - 1 ? legs[index] : walkPast(core[last], stop, legs.slice(last + 1, index + 1));
      walks[index] = shownLegs[index]?.minutes ?? null;
    }
    last = index;
  });
  const active = core.map((_, index) => index).filter((index) => !out(index));
  const from = timesFrom ? core.findIndex((stop) => stopId(stop) === timesFrom.stop) : -1;
  const line = { plan, clock: plan, legs: shownLegs, walks, lead, active, from: -1 };
  if (live) return line;
  if (from >= 0) {
    const first = active.find((index) => index >= from);
    const clock = retimeDay({ stops: core, start: timesFrom.at, from, skipped: out, planned: plan?.times, planEnd,
      walks: walks.map((walk, index) => (index === from && index === first ? timesFrom.walk : walk)) });
    if (clock) return { ...line, clock, from };
  }
  if (plan && active.length < core.length) {
    const clock = retimeDay({ stops: core, walks, start: plan.start, skipped: out, planned: plan.times, planEnd });
    return { ...line, clock: clock && { ...clock, suggested: plan.suggested } };
  }
  return line;
}

const minuteOf = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/**
 * Where the times go on from when nothing says where the reader is: the stop
 * the shown times have reached, else the first one left.
 */
export function stopByTheClock(line, clock) {
  const times = line.clock?.times ?? [];
  const reached = line.active.filter((index) => times[index] && minuteOf(times[index]) <= minuteOf(clock));
  return reached.at(-1) ?? line.active.find((index) => index >= line.from) ?? line.active[0] ?? null;
}

/** Whether new times would tell the reader something the shown ones do not. */
export function timesDiffer(shown, next, minutes = 10) {
  if (!next) return false;
  if (!shown) return true;
  return next.times.some((time, index) => time && (!shown.times[index] || Math.abs(minuteOf(time) - minuteOf(shown.times[index])) >= minutes));
}

/**
 * The day on screen as plain text, for a message or a note: the stops in order,
 * each with its time, address, hours and Maps link where the day has them. For
 * a day around the reader's position the caller gives no `place`, and the walk
 * from and back to that position is not in the text.
 */
export function dayAsText({ lang, place, date, stops, timeOf, timingOf = () => "", skipped = new Set(), mapsPlaceContext = null }) {
  const sv = lang === "sv";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))
    ? new Date(`${date}T00:00:00Z`).toLocaleDateString(sv ? "sv-SE" : "en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : null;
  const blocks = stops.map((stop, index) => {
    const { title, local } = stopTitle(stop, lang);
    const name = local ? `${title} (${local})` : title;
    if (!name) return null;
    const time = timeOf(stop);
    const out = skipped.has(stopId(stop)) && stopId(stop) !== "";
    return [
      `${index + 1}. ${name}${time ? ` · ${sv ? "ca" : "about"} ${time}` : ""}${out ? ` · ${sv ? "hoppas över i dag" : "skipped today"}` : ""}`,
      timingOf(stop),
      stopPlaceDetails(stop, lang).address,
      selectedDayHoursLabel(stop?.selected_day_hours, lang)
        ?? (stopHoursUnknown(stop) ? (sv ? "Öppettider saknas för den valda dagen" : "Opening hours unavailable for the selected day") : null),
      mapsPlaceUrl(stop, mapsPlaceContext),
    ].filter(Boolean).join("\n");
  }).filter(Boolean);
  return [[place || (sv ? "Min dag" : "My day"), day].filter(Boolean).join(" · "), ...blocks].join("\n\n");
}
