/** Shared input intent only: no ranking, routing, source facts or authority. */
export const MAX_PLANNER_PREFERENCES = 7;

export const PLANNER_INTEREST_GROUPS = Object.freeze([
  { key: "food_fika", sv: "Mat & fika", en: "Food & coffee", options: [
    { key: "restaurants", sv: "Restauranger", en: "Restaurants" },
    { key: "brunch", sv: "Frukost & brunch", en: "Breakfast & brunch" },
    { key: "cafes", sv: "Kaféer", en: "Cafés" },
    { key: "bakeries", sv: "Bagerier", en: "Bakeries" },
    { key: "cheap_eats", sv: "Billig mat", en: "Cheap eats" },
  ] },
  { key: "culture_history", sv: "Konst & historia", en: "Art & history", options: [
    { key: "art_museums", sv: "Konstmuseer", en: "Art museums" },
    { key: "history_museums", sv: "Historiska museer", en: "History museums" },
    { key: "art_galleries", sv: "Konstgallerier", en: "Art galleries" },
    { key: "historic_sites", sv: "Historiska platser", en: "Historic sites" },
  ] },
  { key: "outdoors", sv: "Ute & vid vattnet", en: "Outdoors & by the water", options: [
    { key: "viewpoint_places", sv: "Utsiktsplatser", en: "Viewpoints" },
    { key: "parks_gardens", sv: "Parker & trädgårdar", en: "Parks & gardens" },
    { key: "waterside", sv: "Vid vattnet", en: "By the water" },
    { key: "bathing_places", sv: "Badplatser", en: "Swimming spots" },
  ] },
  { key: "markets_finds", sv: "Marknader & fynd", en: "Markets & finds", options: [
    { key: "marketplaces", sv: "Marknader", en: "Markets" },
    { key: "flea_markets", sv: "Loppmarknader", en: "Flea markets" },
    { key: "second_hand", sv: "Second hand", en: "Second hand" },
    { key: "antique_shops", sv: "Antikbutiker", en: "Antique shops" },
  ] },
  { key: "evening_live", sv: "Kväll & live", en: "Evening & live", options: [
    { key: "wine_bars", sv: "Vinbarer", en: "Wine bars" },
    { key: "cocktail_bars", sv: "Cocktailbarer", en: "Cocktail bars" },
    { key: "beer_places", sv: "Bryggerier & öl", en: "Breweries & beer" },
    { key: "live_music", sv: "Livemusik", en: "Live music" },
    { key: "night_markets", sv: "Nattmarknader", en: "Night markets" },
  ] },
]);

export const PLANNER_PREFERENCE_KEYS = Object.freeze([...new Set([
  "food", "culture", "views", "fika", "nightlife", "green", "second_hand",
  ...PLANNER_INTEREST_GROUPS.flatMap(({ options }) => options.map(({ key }) => key)),
])]);
const preferenceKeys = new Set(PLANNER_PREFERENCE_KEYS);

function selectedPreferences(value) {
  return Array.isArray(value) ? [...new Set(value.filter(key => preferenceKeys.has(key)))] : [];
}

/**
 * The interests the reader picked, in the order picked: a ranked prefix of the
 * selection. Selected interests outside it stay unranked and weigh equally.
 * An absent/empty priority is neutral, never the default chip order.
 */
export function normalizePreferencePriority(value, selected) {
  const selection = selectedPreferences(selected);
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(key => selection.includes(key)))];
}

/**
 * Toggle a chip. Every pick ranks after the reader's earlier picks, so tapping
 * an interest off and on again moves it last; untouched defaults stay unranked.
 * The same taps therefore always give the same ranking.
 */
export function togglePreferenceSelection(state, key) {
  const selected = selectedPreferences(state?.selected);
  const preferencePriority = normalizePreferencePriority(state?.preferencePriority, selected);
  if (!preferenceKeys.has(key)) return { selected, preferencePriority };
  if (selected.includes(key)) return {
    selected: selected.filter(value => value !== key),
    preferencePriority: preferencePriority.filter(value => value !== key),
  };
  if (selected.length >= MAX_PLANNER_PREFERENCES) return { selected, preferencePriority };
  return { selected: [...selected, key], preferencePriority: [...preferencePriority, key] };
}

function validCandidateId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}

function validCandidateIds(value, limit) {
  return Array.isArray(value) && value.length <= limit && [...value].every(validCandidateId) &&
    new Set(value).size === value.length;
}

/**
 * Canonical manual day intent, never a receipt or evidence of eligible supply.
 * Retained order is meaningful (the old slot); removed IDs are only a set.
 * Invalid input is rejected as a unit, not truncated into a different request.
 */
export function normalizeDayEdit(value) {
  if (!value || typeof value !== "object") return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const fields = ["version", "action", "candidate_id", "retained_candidate_ids", "target_stop_count",
    "slot_index", "replacement_preference", "removed_candidate_ids"];
  if (fields.some(key => !Object.hasOwn(value, key))) return null;
  if (value.version !== 1 || !["replace", "remove"].includes(value.action) ||
      !validCandidateId(value.candidate_id) || !validCandidateIds(value.retained_candidate_ids, 6) ||
      !validCandidateIds(value.removed_candidate_ids, 12) ||
      !Number.isInteger(value.target_stop_count) || value.target_stop_count < 0 || value.target_stop_count > 6 ||
      !Number.isInteger(value.slot_index) || value.slot_index < 0 || value.slot_index > 5 ||
      (value.replacement_preference !== null && !preferenceKeys.has(value.replacement_preference)) ||
      (Object.hasOwn(value, "preserve_retained") && typeof value.preserve_retained !== "boolean") ||
      (Object.hasOwn(value, "release_extent") && (value.release_extent !== true ||
        value.action !== "remove" || value.preserve_retained !== false))) return null;
  const limited = Object.hasOwn(value, "walk_limit_minutes");
  if (limited && (value.action !== "replace" || value.target_stop_count !== 2 ||
      value.preserve_retained === false || value.slot_index > 1 ||
      !Number.isInteger(value.walk_limit_minutes) || value.walk_limit_minutes < 0 ||
      value.walk_limit_minutes > 1440)) return null;
  const retained = value.retained_candidate_ids;
  if (retained.includes(value.candidate_id) || value.removed_candidate_ids.some(id => retained.includes(id)) ||
      value.target_stop_count !== retained.length + (value.action === "replace" ? 1 : 0)) return null;
  return {
    version: 1,
    action: value.action,
    candidate_id: value.candidate_id,
    retained_candidate_ids: [...retained],
    target_stop_count: value.target_stop_count,
    slot_index: value.slot_index,
    replacement_preference: value.replacement_preference,
    removed_candidate_ids: [...value.removed_candidate_ids].sort(),
    ...(value.preserve_retained === false ? { preserve_retained: false } : {}),
    ...(value.release_extent === true ? { release_extent: true } : {}),
    ...(limited ? { walk_limit_minutes: value.walk_limit_minutes } : {}),
  };
}
