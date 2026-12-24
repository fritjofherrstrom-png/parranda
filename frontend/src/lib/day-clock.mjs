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
const STAY = {
  restaurant: 60, taverna: 60, pizza: 50, "street-food": 30, cafe: 35, bakery: 20,
  bar: 60, "wine-bar": 60, "cocktail-bar": 60, "rooftop-bar": 60, "cafe-bar": 45,
  museum: 75, gallery: 45, castle: 60, palace: 45, theatre: 20, "historic-site": 30,
  church: 25, mosque: 25, synagogue: 25, temple: 25, "town-hall": 15, library: 25,
  park: 40, garden: 40, beach: 60, promenade: 30,
  viewpoint: 15, bridge: 15, square: 15, monument: 15, tower: 25, fountain: 10, lighthouse: 20, landmark: 20, cemetery: 25,
  market: 40, event_market: 40, shop: 25, bookshop: 25, "vintage-shop": 30,
};
const DEFAULT_STAY = 30;
const MEALS = new Set(["restaurant", "taverna", "pizza"]);
const INDOOR_SIGHTS = new Set(["museum", "gallery", "castle", "palace", "church", "mosque", "synagogue", "temple", "library"]);
const LUNCH = [11 * 60 + 30, 14 * 60 + 30];
const DINNER = [17 * 60 + 30, 21 * 60];
const SIGHT_HOURS = [10 * 60, 16 * 60 + 30];
const BANDS = { morning: [6 * 60, 11 * 60 + 30], midday: [11 * 60, 15 * 60 + 30], afternoon: [14 * 60, 18 * 60 + 30], evening: [17 * 60, 23 * 60] };
const FIRST_START = 9 * 60 + 30;
const LAST_START = 20 * 60;
const LATEST = 23 * 60 + 30;
const shortVisit = (stop) => stop?.type === "museum" ? 45 : 30;
const CLOCK = /^(\d{2}):(\d{2})$/;
const LOCAL = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)/;

const minutes = (value) => { const m = CLOCK.exec(String(value || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const within = (value, [from, to]) => value >= from && value <= to;
export const clockLabel = (minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export const usualStay = (stop) => STAY[String(stop?.type || "")] ?? DEFAULT_STAY;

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

function walkDay(stops, walks, start) {
  const times = [];
  let at = start;
  for (const [index, stop] of stops.entries()) {
    at += walks[index];
    times.push(at);
    at += usualStay(stop);
  }
  return times;
}

function sensible(stops, times) {
  const meals = [];
  for (const [index, stop] of stops.entries()) {
    const at = times[index];
    const type = String(stop?.type || "");
    if (MEALS.has(type)) {
      const meal = within(at, LUNCH) ? "lunch" : within(at, DINNER) ? "dinner" : null;
      if (!meal || meals.includes(meal)) return false;
      meals.push(meal);
    }
    if (INDOOR_SIGHTS.has(type) && stop?.selected_day_hours?.status !== "known" && !within(at, SIGHT_HOURS)) return false;
    if (BANDS[stop?.daypart] && !within(at, BANDS[stop.daypart])) return false;
  }
  return true;
}

const allowed = (stops, times) => times.at(-1) <= LATEST && stops.every((stop, index) => hoursAllow(stop, times[index]));
const five = (minute) => Math.round(minute / 5) * 5;

/**
 * @param {{ stops: any[], walks: (number | null)[], date?: string | null, now?: string | null }} input
 *   walks: minutes into each stop; the first from where the day starts (0 when it starts there).
 *   now: the place's local time when the day was built, "2026-12-23T14:51:00".
 * @returns {{ start: string, suggested: boolean, times: string[], stay: [number, number] } | null}
 */
export function dayClock({ stops, walks, date = null, now = null }) {
  if (!Array.isArray(stops) || stops.length < 2 || walks?.length !== stops.length) return null;
  if (!walks.every((walk) => Number.isFinite(walk) && walk >= 0)) return null;
  if (stops.some((stop) => stop?.is_live_event === true)) return null;
  const local = LOCAL.exec(String(now || ""));
  if (!local || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) || date < local[1]) return null;
  let start = null;
  const suggested = date !== local[1];
  if (!suggested) {
    const begins = five(Number(local[2]) * 60 + Number(local[3]));
    const times = walkDay(stops, walks, begins);
    // The day is already under way: its times are said as they fall, late or
    // not. Only an hour the source states can take them away, or a dinner the
    // day keeps for the evening that these stays would reach in the afternoon.
    // In the small hours there is no day to put on a clock.
    const early = stops.some((stop, index) => MEALS.has(String(stop?.type || "")) && stop?.daypart === "evening" && times[index] < BANDS.evening[0]);
    if (begins >= BANDS.morning[0] && !early && allowed(stops, times)) start = begins;
  } else {
    for (let begins = FIRST_START; begins <= LAST_START && start === null; begins += 15) {
      const times = walkDay(stops, walks, begins);
      if (allowed(stops, times) && sensible(stops, times)) start = begins;
    }
  }
  if (start === null) return null;
  const stays = stops.map(usualStay);
  return { start: clockLabel(start), suggested, times: walkDay(stops, walks, start).map((minute) => clockLabel(five(minute))),
    stay: [Math.min(...stays), Math.max(...stays)] };
}

/**
 * The same arithmetic for a day already under way: the stops from `from` on,
 * without those skipped, starting at `start`. The reader is out there, so an
 * hour that no longer fits is said beside its stop (`hours`), not a reason to
 * give no times. A dinner kept for the evening keeps its planned time when the
 * rest of the day gets shorter; without one its time, and all after it, is unknown.
 *
 * @param {{ stops: any[], walks: (number | null)[], start: string, from?: number, skipped?: (index: number) => boolean, planned?: (string | null)[] | null }} input
 */
export function retimeDay({ stops, walks, start, from = 0, skipped = () => false, planned = null }) {
  const begins = minutes(start);
  if (!Array.isArray(stops) || walks?.length !== stops.length || begins === null || begins < BANDS.morning[0]) return null;
  if (stops.some((stop) => stop?.is_live_event === true)) return null;
  const times = stops.map(() => null);
  const hours = stops.map(() => null);
  const stays = [];
  let at = five(begins);
  for (const [index, stop] of stops.entries()) {
    if (index < from || skipped(index)) continue;
    if (!Number.isFinite(walks[index]) || walks[index] < 0) break;
    at += walks[index];
    if (MEALS.has(String(stop?.type || "")) && stop?.daypart === "evening" && at < BANDS.evening[0]) {
      const kept = minutes(planned?.[index]);
      if (kept === null || kept < at) break;
      at = kept;
    }
    times[index] = clockLabel(five(at) % 1440);
    hours[index] = arrivalConflict(stop, at);
    stays.push(usualStay(stop));
    at += usualStay(stop);
  }
  if (!stays.length) return null;
  return { start: clockLabel(five(begins)), suggested: false, times, stay: [Math.min(...stays), Math.max(...stays)], hours };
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
  if (own.every((part, index) => times[index] === null || !BANDS[part] || within(times[index], BANDS[part]))) return own;
  const read = times.map((at, index) => at === null ? own[index]
    : at < BANDS.morning[0] ? "evening" : at < 11 * 60 ? "morning" : at < 14 * 60 ? "midday" : at < 17 * 60 + 30 ? "afternoon" : "evening");
  // A stop without a time (visited, or skipped today) never stands under a later part than the next one.
  const order = Object.keys(BANDS);
  for (let index = read.length - 2; index >= 0; index -= 1) {
    if (times[index] === null && order.indexOf(read[index]) > order.indexOf(read[index + 1]) && read[index + 1]) read[index] = read[index + 1];
  }
  return read;
}

/** The assumption, said once where the times begin. */
export function dayClockNote(clock, lang = "en") {
  if (!clock) return "";
  const [least, most] = clock.stay;
  const stay = least === most ? `${least}` : `${least}–${most}`;
  if (lang === "sv") return clock.suggested
    ? `Börja gärna ${clock.start}. Tiderna är ungefärliga och räknar med ${stay} min per stopp.`
    : `Tiderna är ungefärliga från ${clock.start} och räknar med ${stay} min per stopp.`;
  return clock.suggested
    ? `A good start is ${clock.start}. Times are approximate and allow ${stay} min per stop.`
    : `Times are approximate from ${clock.start} and allow ${stay} min per stop.`;
}
