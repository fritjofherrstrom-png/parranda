/**
 * Landing search routing — pure + testable. Same product contract as the
 * current landing (landing.js):
 *   - a REGISTERED city (exact name or alias) → the modern planner with
 *     its canonical place label and shared any-place engine;
 *   - any other non-empty text → the any-city planner `/anywhere?place=…`
 *     (freeform place, never a recognized city key);
 *   - empty input → nothing.
 * Prefix matching only powers inline completion; it never promotes submitted
 * freeform text by itself. The registry is a map of lowercased alias →
 * { key, label, status } injected by
 * the server at serve time (a city is data, never code).
 */

const STATUS_RANK = { public: 0, beta: 1, preview: 2 };
const MIN_PREFIX_LENGTH = 3;

export function resolveEntry(registry, raw) {
  if (!registry) return null;
  return registry[String(raw || "").trim().toLowerCase()] || null;
}

// Unique city whose alias starts with the typed text — so "Barc" finds Barcelona.
// Ambiguous prefixes stay silent; submit routing remains exact-only.
export function bestPrefixMatch(registry, raw) {
  const q = String(raw || "").trim().toLowerCase();
  if (q.length < MIN_PREFIX_LENGTH || !registry) return null;
  const matches = new Map();
  for (const aliasKey of Object.keys(registry)) {
    if (aliasKey.indexOf(q) !== 0) continue;
    const entry = registry[aliasKey];
    if (!entry) continue;
    const key = entry.key || aliasKey;
    if (!matches.has(key)) matches.set(key, entry);
  }
  if (matches.size !== 1) return null;
  return Array.from(matches.values())[0] || null;
}

// The inline completion suggestion ("Barc" → "Barcelona"), or null.
export function inlineCompletion(registry, typed) {
  const raw = String(typed || "");
  if (!raw.trim()) return null;
  const match = bestPrefixMatch(registry, raw);
  if (!match) return null;
  const label = String(match.label || "");
  if (label.length <= raw.length) return null;
  if (label.toLowerCase().indexOf(raw.toLowerCase()) !== 0) return null;
  return raw + label.slice(raw.length);
}

// Only a day other than today is said in the address.
const setDay = (params, day, trip) => {
  if (typeof day === "string" && /^(1|\d{4}-\d{2}-\d{2})$/.test(day)) params.set("day", day);
  if (!trip?.to) return;
  // A trip runs to a named date, from its first day's hour to its last day's.
  params.set("to", trip.to);
  if (trip.start) params.set("from", trip.start);
  if (trip.end) params.set("until", trip.end);
};

export function curatedCityHref(entry, lang = "en", day = null, trip = null) {
  if (!entry || !entry.key) return null;
  const params = new URLSearchParams();
  params.set("place", String(entry.label || entry.key));
  params.set("planner", "open");
  setDay(params, day, trip);
  params.set("lang", lang === "sv" ? "sv" : "en");
  return `/anywhere?${params.toString()}`;
}

/**
 * The submit decision: where does this input take the user?
 * @returns {{ type: "city"|"anywhere", href: string } | null}
 */
export function routeForInput(registry, raw, lang = "en", { placeRef = null, day = null, trip = null } = {}) {
  const value = String(raw || "").trim();
  if (!value) return null;
  const uiLang = lang === "sv" ? "sv" : "en";
  // Submitting freeform text must never promote a loose prefix into a curated
  // city. Inline completion may turn an accepted suggestion into an exact
  // value, but otherwise the user's text belongs to the any-city planner.
  const entry = resolveEntry(registry, value);
  if (entry && entry.key) {
    return { type: "anywhere", href: curatedCityHref(entry, uiLang, day, trip) };
  }
  const params = new URLSearchParams();
  params.set("place", value);
  // A chosen suggestion's OSM identity keeps the exact place on reload and in
  // other languages; the server re-validates it.
  if (typeof placeRef === "string" && /^[nwr][1-9]\d{0,11}$/.test(placeRef)) params.set("place_ref", placeRef);
  params.set("planner", "open");
  setDay(params, day, trip);
  params.set("lang", uiLang);
  return { type: "anywhere", href: `/anywhere?${params.toString()}` };
}
