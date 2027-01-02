import { FOOD_NEEDS, foodNeedAnswer, normalizeFoodNeeds } from "../../../shared/food-needs.mjs";
import { readableSourceName } from "./source-names.mjs";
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

const isMeal = (stop) => ["restaurant", "street-food", "night-market"].includes(stop?.type) ||
  (Array.isArray(stop?.covered_preferences) && stop.covered_preferences.includes("food"));

/**
 * What the day's tables do not state about the needs that day was built with
 * (the server's `food_needs` answer, so a day built without them says
 * nothing), and what a source says they do not have. Unstated is not "cannot":
 * the reader is told to ask.
 */
export function foodNeedNote(stops, needs, lang = "en") {
  const meals = (Array.isArray(stops) ? stops : []).filter(isMeal);
  const asked = normalizeFoodNeeds(needs);
  if (!meals.length || !asked.length) return null;
  const sv = lang === "sv";
  const names = (keys) => new Intl.ListFormat(sv ? "sv" : "en", { type: "disjunction" })
    .format(FOOD_NEEDS.filter(({ key }) => keys.includes(key)).map((need) => (sv ? need.sv : need.en).toLowerCase()));
  const answering = (stop, answer) => asked.filter((need) => foodNeedAnswer(stop.visit_facts, need) === answer);
  const label = (stop) => stopTitleText(stop, lang);
  const lines = [];
  // A source that says no is an answer, and may be about an illness: it is
  // never softened into "does not state".
  for (const stop of meals) {
    const denied = answering(stop, "denied");
    if (!denied.length || !label(stop)) continue;
    const source = readableSourceName(stop.visit_facts?.[denied[0]]?.source);
    lines.push(sv ? `${label(stop)} har inget ${names(denied)}${source ? ` enligt ${source}` : ""}.`
      : `${label(stop)} has no ${names(denied)} food${source ? ` according to ${source}` : ""}.`);
  }
  const nowhere = asked.filter((need) => meals.every((stop) => answering(stop, "unstated").includes(need)));
  if (nowhere.length) lines.push(sv ? `Inget matställe här anger ${names(nowhere)}.` : `No place to eat here states ${names(nowhere)} food.`);
  for (const stop of meals) {
    const missing = answering(stop, "unstated").filter((need) => !nowhere.includes(need));
    if (missing.length && label(stop)) lines.push(sv ? `${label(stop)} anger inte ${names(missing)}.` : `${label(stop)} does not state ${names(missing)} food.`);
  }
  return lines.length ? [...lines, sv ? "Fråga innan du går." : "Ask before you go."].join(" ") : null;
}
