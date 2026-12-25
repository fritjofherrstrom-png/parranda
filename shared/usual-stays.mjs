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
  market: 40, event_market: 40, shop: 25, bookshop: 25, "vintage-shop": 30,
};
const DEFAULT_STAY = 30;
export const usualStayOf = (type) => STAY[String(type || "")] ?? DEFAULT_STAY;

export const MEAL_TYPES = new Set(["restaurant", "taverna", "pizza"]);
export const BAR_TYPES = new Set(["bar", "wine-bar", "cocktail-bar", "rooftop-bar"]);
export const BARS_OPEN_FROM = 17 * 60;
export const DINNER_FROM = 18 * 60;

/** The minute a stop waits for: bars for the evening, a second table for dinner. 0 when it does not wait. */
export const waitsForEvening = (type, dined) =>
  BAR_TYPES.has(String(type || "")) ? BARS_OPEN_FROM : MEAL_TYPES.has(String(type || "")) && dined ? DINNER_FROM : 0;

/** As long as a day may stand before a door that is about to open, in minutes. */
export const DOOR_WAIT = 90;
