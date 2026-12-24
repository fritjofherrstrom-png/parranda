import { FOOD_NEEDS, foodNeedAnswer, normalizeFoodNeeds } from "../../../shared/food-needs.mjs";
import { stopTitleText } from "../../../shared/readable-name.mjs";

/**
 * The reader's food needs on this device. A standing answer about the reader,
 * not about one day: it follows them to the next place, and never travels in a
 * link or a shared day.
 */
export const FOOD_NEEDS_KEY = "parranda:food-needs";

// Kept for this page when the browser refuses storage: a need the reader just
// stated must reach the request either way.
let unstored = null;

export function readFoodNeeds() {
  if (unstored) return unstored;
  try {
    return normalizeFoodNeeds(JSON.parse(globalThis.localStorage.getItem(FOOD_NEEDS_KEY)));
  } catch {
    return [];
  }
}

export function writeFoodNeeds(value) {
  const needs = normalizeFoodNeeds(value);
  try {
    if (needs.length) globalThis.localStorage.setItem(FOOD_NEEDS_KEY, JSON.stringify(needs));
    else globalThis.localStorage.removeItem(FOOD_NEEDS_KEY);
    unstored = null;
  } catch {
    unstored = needs;
  }
}

const isMeal = (stop) => ["restaurant", "street-food"].includes(stop?.type) ||
  (Array.isArray(stop?.covered_preferences) && stop.covered_preferences.includes("food"));

/**
 * What the day's tables do not state about the needs that day was built with
 * (the server's `food_needs` answer, so a day built without them says
 * nothing). Unstated is not "cannot": the reader is told to ask.
 */
export function foodNeedNote(stops, needs, lang = "en") {
  const meals = (Array.isArray(stops) ? stops : []).filter(isMeal);
  const asked = normalizeFoodNeeds(needs);
  if (!meals.length || !asked.length) return null;
  const sv = lang === "sv";
  const names = (keys) => new Intl.ListFormat(sv ? "sv" : "en", { type: "disjunction" })
    .format(FOOD_NEEDS.filter(({ key }) => keys.includes(key)).map((need) => (sv ? need.sv : need.en).toLowerCase()));
  const lacks = (stop) => asked.filter((need) => foodNeedAnswer(stop.visit_facts, need) !== "stated");
  const nowhere = asked.filter((need) => meals.every((stop) => lacks(stop).includes(need)));
  const lines = nowhere.length
    ? [sv ? `Inget matställe här anger ${names(nowhere)}.` : `No place to eat here states ${names(nowhere)} food.`] : [];
  for (const stop of meals) {
    const missing = lacks(stop).filter((need) => !nowhere.includes(need));
    const label = stopTitleText(stop, lang);
    if (missing.length && label) lines.push(sv ? `${label} anger inte ${names(missing)}.` : `${label} does not state ${names(missing)} food.`);
  }
  return lines.length ? [...lines, sv ? "Fråga innan du går." : "Ask before you go."].join(" ") : null;
}
