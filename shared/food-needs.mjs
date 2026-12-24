/**
 * What a reader must be able to eat. Shared input intent only, like the
 * planner's interests, but not an interest: it ranks tables that a source says
 * serve it, never adds, removes or claims anything about a place.
 *
 * Personal (halal and kosher can tell a faith, gluten-free an illness): it
 * stays on the reader's device and in the request, never in a link or a
 * shared day.
 */
export const FOOD_NEEDS = Object.freeze([
  { key: "vegetarian", sv: "Vegetariskt", en: "Vegetarian" },
  { key: "vegan", sv: "Veganskt", en: "Vegan" },
  { key: "gluten_free", sv: "Glutenfritt", en: "Gluten-free" },
  { key: "halal", sv: "Halal", en: "Halal" },
  { key: "kosher", sv: "Kosher", en: "Kosher" },
]);
export const FOOD_NEED_KEYS = Object.freeze(FOOD_NEEDS.map(({ key }) => key));

/** Known needs only, once each, in one order. */
export function normalizeFoodNeeds(value) {
  return Array.isArray(value) ? FOOD_NEED_KEYS.filter(key => value.includes(key)) : [];
}

/** The request's needs, or null when it asks for something outside the list. */
export function parseFoodNeeds(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) && value.length <= FOOD_NEED_KEYS.length && value.every(key => FOOD_NEED_KEYS.includes(key))
    ? normalizeFoodNeeds(value) : null;
}

// Vegan food is vegetarian food; nothing else follows from anything else.
const ANSWERED_BY = { vegetarian: ["vegetarian", "vegan"] };

/** "stated", "denied" or "unstated": what a place's sources say about one need. */
export function foodNeedAnswer(facts, need) {
  const values = (ANSWERED_BY[need] || [need]).map(key => facts?.[key]?.value);
  if (values.some(value => value === "yes" || value === "only")) return "stated";
  return facts?.[need]?.value === "no" ? "denied" : "unstated";
}
