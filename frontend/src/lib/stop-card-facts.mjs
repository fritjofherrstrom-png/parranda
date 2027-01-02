import { PLANNER_PREFERENCE_KEYS } from "../../../shared/planner-intent.mjs";
import { selectedDayHoursLabel } from "./selected-day-hours.mjs";
import { readableSourceName } from "./source-names.mjs";

/**
 * What a route stop's card may say about the place itself: what kind of place
 * it is, and whether its source knows its hours for the selected day. Both
 * come from the server's stop; nothing here reads a name or guesses a time.
 */

// Per-stop TYPE chips ("what is this place") — the engine's vocabulary, localized.
const TYPE_LABELS = {
  museum: { sv: "Museum", en: "Museum" },
  gallery: { sv: "Galleri", en: "Gallery" },
  park: { sv: "Park", en: "Park" },
  garden: { sv: "Trädgård", en: "Garden" },
  restaurant: { sv: "Restaurang", en: "Restaurant" },
  bakery: { sv: "Bageri", en: "Bakery" },
  cafe: { sv: "Café", en: "Café" },
  bar: { sv: "Bar", en: "Bar" },
  viewpoint: { sv: "Utsikt", en: "Viewpoint" },
  market: { sv: "Marknad", en: "Market" },
  "night-market": { sv: "Nattmarknad", en: "Night market" },
  "street-food": { sv: "Street food", en: "Street food" },
  beach: { sv: "Strand", en: "Beach" },
  promenade: { sv: "Promenad", en: "Promenade" },
  castle: { sv: "Slott", en: "Castle" },
};

// `vintage-shop` is a route type for every kind of second-hand trade: an
// antiques hall, a charity shop, a vintage shop, a used-games shop. The chip
// names the narrower kind only when the source's own category says so (the
// server's `source.category`); otherwise it is the broad "Second hand". It is
// never "Vintage" unless the source says vintage.
const SECOND_HAND_LABELS = {
  antiques: { sv: "Antik", en: "Antiques" },
  charity: { sv: "Second hand · välgörenhet", en: "Charity shop" },
  vintage: { sv: "Vintage", en: "Vintage" },
  second_hand: { sv: "Second hand", en: "Second hand" },
};

// Kinds of place whose visit depends on opening hours.
const HOURS_RELEVANT_TYPES = new Set([
  "museum",
  "gallery",
  "restaurant",
  "cafe",
  "bakery",
  "bar",
  "market",
  "night-market",
  "vintage-shop",
  "street-food",
  "castle",
]);

export function stopTypeLabel(stop, lang = "en") {
  const type = String(stop?.type || "");
  if (!type) return "";
  if (type === "vintage-shop") {
    const labels = SECOND_HAND_LABELS[String(stop?.source?.category || "")] || SECOND_HAND_LABELS.second_hand;
    return labels[lang] ?? labels.en;
  }
  return TYPE_LABELS[type]?.[lang] ?? type;
}

// True when the kind of place depends on opening hours and its source gives
// none for the selected day. Unknown is said as unknown, never filled in.
export function stopHoursUnknown(stop) {
  return HOURS_RELEVANT_TYPES.has(String(stop?.type || "")) &&
    (stop?.selected_day_hours?.status === "unknown" || !selectedDayHoursLabel(stop?.selected_day_hours, "en"));
}

const SHUT_EARLY_WEEK = new Set(["museum", "gallery", "shop", "bookshop", "vintage-shop", "market", "library"]);
/** Shops rest on Sundays and museums on Mondays in many places: then missing hours are worth seeing before the walk. */
export function hoursWorthChecking(stop, date) {
  // Regular hours shown beside an unconfirmed holiday are not unknown ones.
  if (!stopHoursUnknown(stop) || selectedDayHoursLabel(stop?.selected_day_hours, "en") || !SHUT_EARLY_WEEK.has(String(stop?.type || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return false;
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 1;
}

// The day's own arrival estimate against the place's known hours, as the
// server reports it (arrival_hours: basis "planning_estimate"). Only the
// conflicts the server reports are said; covering and unknown hours have no
// note. A later opening the day could not resolve and hours that end before a
// minimum visit fits are warnings: a person walking the day would find it
// closed, or closing. "ended" does not say the place has closed when the day
// gets there: the arrival may be before closing with too little time left
// for the visit. A day the source calls closed has its own hours line. A wait
// the day already allows for and a meal placed later in the day are plain
// notes. Times are shown only when they are clock times.
const ARRIVAL_CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ARRIVAL_NOTES = {
  opens_later: {
    tone: "warning",
    timed: { sv: (at) => `Öppnar ${at}, efter att du beräknas komma fram`, en: (at) => `Opens ${at}, after you're expected to arrive` },
    untimed: { sv: "Öppnar efter att du beräknas komma fram", en: "Opens after you're expected to arrive" },
  },
  ended: {
    tone: "warning",
    untimed: { sv: "Besöket hinns inte före stängning", en: "Not enough time for the visit before closing" },
  },
  begun: {
    tone: "warning",
    untimed: { sv: "Har redan börjat när du beräknas komma fram", en: "Will have begun by the time you're expected to arrive" },
  },
  wait: {
    tone: "note",
    timed: { sv: (at) => `Öppnar ${at}. Dagen räknar med en kort väntan`, en: (at) => `Opens ${at}. The day allows a short wait` },
    untimed: { sv: "Öppnar snart. Dagen räknar med en kort väntan", en: "Opens soon. The day allows a short wait" },
  },
  planned_later: {
    tone: "note",
    timed: { sv: (at) => `Öppnar ${at}. Besöket ligger senare i dagen`, en: (at) => `Opens ${at}. The visit is planned for later in the day` },
    untimed: { sv: "Besöket ligger senare i dagen", en: "The visit is planned for later in the day" },
  },
};

// The same conflicts read off a holiday's ordinary hours, which nobody has
// confirmed for the day: said as what is usual, never as that day's fact.
const USUAL_ARRIVAL_NOTES = {
  opens_later: { sv: (at) => `Öppnar vanligtvis ${at}, efter att du beräknas komma fram`, en: (at) => `Usually opens ${at}, after you're expected to arrive` },
  ended: { sv: () => "Besöket hinns inte före ordinarie stängning", en: () => "Not enough time for the visit before the usual closing time" },
  wait: { sv: (at) => `Öppnar vanligtvis ${at}. Dagen räknar med en kort väntan`, en: (at) => `Usually opens ${at}. The day allows a short wait` },
  planned_later: { sv: (at) => `Öppnar vanligtvis ${at}. Besöket ligger senare i dagen`, en: (at) => `Usually opens ${at}. The visit is planned for later in the day` },
};

export function stopArrivalNote(stop, lang = "en") {
  const fact = stop?.arrival_hours;
  if (!fact || typeof fact !== "object" || !Object.hasOwn(ARRIVAL_NOTES, fact.status)) return null;
  const note = ARRIVAL_NOTES[fact.status];
  const language = lang === "sv" ? "sv" : "en";
  const at = typeof fact.opens === "string" && ARRIVAL_CLOCK.test(fact.opens) ? fact.opens : null;
  if (stop.selected_day_hours?.status === "unknown" && (at || fact.status === "ended")) {
    return { tone: note.tone, text: USUAL_ARRIVAL_NOTES[fact.status][language](at) };
  }
  return { tone: note.tone, text: at && note.timed ? note.timed[language](at) : note.untimed[language] };
}

// Source attribution is not a venue website. Accept only the distinct website
// atom, including on saved days, and leave unusable destinations without a link.
export function stopWebsiteUrl(stop) {
  if (typeof stop?.website !== "string") return null;
  const href = stop.website.trim();
  if (href.length > 2048 || !/^https?:\/\//i.test(href) || /[\u0000-\u0020\u007f\\]/.test(href)) return null;
  try {
    const url = new URL(href);
    return ["https:", "http:"].includes(url.protocol) && url.hostname && !url.username && !url.password && url.href.length <= 2048
      ? href : null;
  } catch {
    return null;
  }
}

// A card may explain only the fit already declared by the server. A type or
// name cannot create a match, and partial evidence must not become a full fit.
const PREFERENCE_ALIASES = { scenic: "views", museums: "culture", coffee: "fika", bars: "nightlife", vintage: "second_hand" };
const preferenceKeys = new Set(PLANNER_PREFERENCE_KEYS);
const canonicalPreferences = (values) => Array.isArray(values)
  ? values.filter((value) => typeof value === "string")
    .map((value) => PREFERENCE_ALIASES[value] || value).filter((value) => preferenceKeys.has(value))
  : [];

export function stopMatchedPreferences(stop, selected) {
  const covered = new Set(canonicalPreferences(stop?.covered_preferences));
  const partial = new Set(canonicalPreferences(stop?.partial_preferences));
  return [...new Set(canonicalPreferences(selected))].filter((key) => covered.has(key) && !partial.has(key));
}

// Closed source-kind vocabulary: these are factual labels, never generated
// descriptions of a business, its stock, quality or a promised experience.
const PLACE_KINDS = {
  antiques: { type: 'vintage-shop', sv: 'Antik', en: 'Antiques' },
  second_hand_clothing: { type: 'vintage-shop', sv: 'Begagnade kläder', en: 'Second-hand clothing' },
  coffee_shop: { type: 'cafe', sv: 'Kaffebar', en: 'Coffee shop' },
  bakery: { type: 'cafe', sv: 'Bageri', en: 'Bakery' },
  tea_room: { type: 'cafe', sv: 'Tesalong', en: 'Tea room' },
  art_museum: { type: 'museum', sv: 'Konstmuseum', en: 'Art museum' },
  history_museum: { type: 'museum', sv: 'Historiskt museum', en: 'History museum' },
  botanical_garden: { type: 'garden', sv: 'Botanisk trädgård', en: 'Botanical garden' },
  nature_reserve: { type: 'park', sv: 'Naturreservat', en: 'Nature reserve' },
  farmers_market: { type: 'market', sv: 'Bondemarknad', en: "Farmers' market" },
  flea_market: { type: 'market', sv: 'Loppmarknad', en: 'Flea market' },
  evening_market: { type: 'night-market', sv: 'Kvällsmarknad', en: 'Evening market' },
};
const placeAddress = (value) => typeof value === 'string' && value.trim().length <= 160 &&
  !/[\u0000-\u001f\u007f]/.test(value) && value.trim() ? value.trim() : null;

// The row badge names the source's closed kind when it narrows the route type
// ("Botanical garden" for a garden); otherwise the broad type label. A
// second-hand trade whose own source category is specific ("Charity shop")
// keeps that category on the row; a merged duplicate's kind never replaces it.
/**
 * How widely a sight is known, as its own countable fact: in how many languages
 * Wikipedia describes it. Said only where it means something (20 or more).
 */
export function stopSignificanceLabel(stop, lang = "en") {
  const languages = stop?.significance?.source === "wikipedia" ? stop.significance.languages : null;
  if (!Number.isInteger(languages) || languages < 20 || languages > 400) return null;
  return lang === "sv" ? `Beskrivs på ${languages} språk i Wikipedia` : `Described in ${languages} languages on Wikipedia`;
}

export function stopRowKindLabel(stop, broadLabel, lang = 'en') {
  const category = String(stop?.source?.category || '');
  if (stop?.type === 'vintage-shop' && category !== 'second_hand' && Object.hasOwn(SECOND_HAND_LABELS, category)) return broadLabel || '';
  const kind = stopPlaceDetails(stop, lang).kindLabel || broadLabel || '';
  // The server read it from the source's own kitchen category, never a name.
  if (kind && stop?.type === 'restaurant' && stop.local_kitchen === true) return lang === 'sv' ? `${kind}, lokalt kök` : `${kind}, local kitchen`;
  return kind;
}

export function stopSourceLabel(stop, lang = "en") {
  const label = readableSourceName(stop?.source?.label);
  if (stop?.origin === "curated_catalog" && label.toLowerCase() === "catalog") {
    return lang === "sv" ? "Parrandas katalog" : "Parranda’s catalog";
  }
  return label;
}

export function stopPlaceDetails(stop, lang = 'en') {
  const details = stop?.place_details;
  const kind = details && typeof details === 'object' && !Array.isArray(details) &&
    typeof details.kind === 'string' && Object.hasOwn(PLACE_KINDS, details.kind)
    ? PLACE_KINDS[details.kind] : null;
  const kindLabel = kind && kind.type === stop?.type ? kind[lang] || kind.en : null;
  return {
    kindLabel: kindLabel === stopTypeLabel(stop, lang) ? null : kindLabel,
    address: placeAddress(details?.address) || placeAddress(stop?.address),
  };
}
