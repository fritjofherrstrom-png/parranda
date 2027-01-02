// How long a day allows for each kind of place, and what waits for the evening.
// One table for the page's clock and for the server's check that a day ends in
// time: two versions of it once made the planner choose stops its own page then
// told the reader to skip. A plan's arithmetic, never an opening hour.
const STAY = {
  restaurant: 60, taverna: 60, pizza: 50, "street-food": 30, cafe: 35, bakery: 20,
  bar: 60, "wine-bar": 60, "cocktail-bar": 60, "rooftop-bar": 60, "cafe-bar": 45,
  museum: 75, gallery: 45, castle: 60, palace: 45, theatre: 20, "historic-site": 30,
  church: 25, mosque: 25, synagogue: 25, temple: 25, "town-hall": 15, library: 25,
  park: 40, garden: 40, beach: 60, promenade: 30,
  viewpoint: 15, bridge: 15, square: 15, monument: 15, tower: 25, fountain: 10, lighthouse: 20, landmark: 20, cemetery: 25,
  market: 40, event_market: 40, "night-market": 60, shop: 25, bookshop: 25, "vintage-shop": 30,
};
const DEFAULT_STAY = 30;
export const usualStayOf = (type) => STAY[String(type || "")] ?? DEFAULT_STAY;

// How long one stays at an event whose page names no end.
const EVENT_STAY = { music: 120, stage: 120, film: 120, sport: 120, nightlife: 120, festival: 90, tour: 90, talk: 60, food: 60, family: 60, exhibition: 60, market: 45 };
const clock = (value) => { const m = /^(\d{2}):(\d{2})/.exec(String(value || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const COME_AND_GO = new Set(["market", "exhibition", "festival", "food", "nightlife", "family"]);
const lastsOf = (stop) => {
  const from = clock(stop?.time_window?.local_start), to = clock(stop?.time_window?.local_end);
  return from === null || to === null ? null : to > from ? to - from : to + 1440 - from;
};
/** What runs for days can be gone to on any of them without an hour: a show, not a tour that leaves at one. */
export const isOpenRun = (category) => category !== "nightlife" && COME_AND_GO.has(category);
/** A market from ten to four is come to at any time, and nobody stays for all of it. */
export const isOpenHouse = (stop) => COME_AND_GO.has(stop?.chosen_event?.category) && lastsOf(stop) >= 150;
/** An event the traveller put in the day: as long as its page says, within reason. */
export function eventStayOf(stop) {
  const usual = EVENT_STAY[stop?.chosen_event?.category] ?? 60, lasts = lastsOf(stop);
  return lasts === null ? usual : Math.max(20, Math.min(lasts, COME_AND_GO.has(stop.chosen_event.category) ? usual : 210));
}

/** The minute an event in the day begins, or null for one that is open all day. */
export const eventStartOf = (stop) => (stop?.chosen_event ? clock(stop.time_window?.local_start) : null);
/** Minutes into something without a stated end that one can still walk in, and what is worth walking in for. */
const LATE_IN = 10, WORTH_IT = 15;
/** The last minute worth arriving at that event. */
export function eventClosesOf(stop) {
  const from = eventStartOf(stop), to = clock(stop?.time_window?.local_end);
  return from === null ? null : to === null ? from + LATE_IN : (to > from ? to : to + 1440) - WORTH_IT;
}

/** A night market is a dinner, whatever the day ate before it. */
export const NIGHT_MARKET_TYPE = "night-market";
export const MEAL_TYPES = new Set(["restaurant", "taverna", "pizza", NIGHT_MARKET_TYPE]);
export const BAR_TYPES = new Set(["bar", "wine-bar", "cocktail-bar", "rooftop-bar"]);
export const BARS_OPEN_FROM = 17 * 60;
export const DINNER_FROM = 18 * 60;

/**
 * The minute a dinner is had before a show: an early one, when the evening's
 * hour would make the reader late. `latest` is the last minute that is in time.
 */
export const EARLY_DINNER = 17 * 60;
export const beforeTheShow = (waits, latest) => (waits === DINNER_FROM && latest < waits ? Math.max(EARLY_DINNER, latest) : waits);
/** The minute a stop waits for: bars for the evening, a second table and a night market for dinner. 0 when it does not wait. */
export const waitsForEvening = (type, dined) =>
  BAR_TYPES.has(String(type || "")) ? BARS_OPEN_FROM
    : type === NIGHT_MARKET_TYPE || (MEAL_TYPES.has(String(type || "")) && dined) ? DINNER_FROM : 0;

/** As long as a day may stand before a door that is about to open, in minutes. */
export const DOOR_WAIT = 90;
