/**
 * The planner's vocabulary: engine tokens mapped to words a reader recognises,
 * and the few sentences that are pure functions of server evidence.
 *
 * Nothing here reads a title, guesses a reason, or derives a fact the server did
 * not state. A token without a mapping falls back to itself in `label`, and a
 * reason this build does not know falls back to the plain sentence.
 */
import { PLANNER_INTEREST_GROUPS } from "../../../../shared/planner-intent.mjs";
import { ANYWHERE_PREFERENCES } from "../../lib/anywhere-payload.mjs";
import type { LiveEventRelevance } from "../../lib/pulse-view.mjs";
import type { NoDayCause } from "../../lib/no-day-state.mjs";

export type Lang = "sv" | "en";
export type Translate = (sv: string, en: string) => string;
type LabelMap = Record<string, { sv: string; en: string }>;

export const DAYPART_LABELS: LabelMap = {
  morning: { sv: "Morgon", en: "Morning" },
  midday: { sv: "Mitt på dagen", en: "Midday" },
  afternoon: { sv: "Eftermiddag", en: "Afternoon" },
  evening: { sv: "Kväll", en: "Evening" },
};

export const INTENT_LABELS: LabelMap = {
  food: { sv: "Mat", en: "Food" },
  culture: { sv: "Kultur", en: "Culture" },
  views: { sv: "Utsikt", en: "Views" },
  fika: { sv: "Fika", en: "Coffee" },
  nightlife: { sv: "Kvällsliv", en: "Nightlife" },
  green: { sv: "Grönt", en: "Green" },
  second_hand: { sv: "Second hand", en: "Second hand" },
  market: { sv: "Marknad", en: "Market" },
  // The candidate spine's preference axes (#369 covered_preferences) use the
  // loader's category vocabulary — aliases so raw engine tokens never render.
  scenic: { sv: "Utsikt", en: "Views" },
  museums: { sv: "Kultur", en: "Culture" },
  coffee: { sv: "Fika", en: "Coffee" },
  bars: { sv: "Bar", en: "Bars" },
  swimming: { sv: "Bad", en: "Swimming" },
  vintage: { sv: "Second hand", en: "Vintage" },
};

// Per-stop TYPE chips ("what is this place") — every kind the open-data sources
// and the curated catalogs publish, localized. A kind this build has no words
// for renders no chip (typeLabel): a raw engine token is never product copy.
export const TYPE_LABELS: LabelMap = {
  museum: { sv: "Museum", en: "Museum" },
  gallery: { sv: "Galleri", en: "Gallery" },
  park: { sv: "Park", en: "Park" },
  garden: { sv: "Trädgård", en: "Garden" },
  restaurant: { sv: "Restaurang", en: "Restaurant" },
  cafe: { sv: "Café", en: "Café" },
  bar: { sv: "Bar", en: "Bar" },
  viewpoint: { sv: "Utsikt", en: "Viewpoint" },
  market: { sv: "Marknad", en: "Market" },
  "night-market": { sv: "Nattmarknad", en: "Night market" },
  "vintage-shop": { sv: "Second hand", en: "Vintage" },
  "street-food": { sv: "Street food", en: "Street food" },
  beach: { sv: "Strand", en: "Beach" },
  promenade: { sv: "Promenad", en: "Promenade" },
  castle: { sv: "Slott", en: "Castle" },
  "historic-site": { sv: "Historisk plats", en: "Historic site" },
  monument: { sv: "Monument", en: "Monument" },
  lighthouse: { sv: "Fyr", en: "Lighthouse" },
  bakery: { sv: "Bageri", en: "Bakery" },
  shop: { sv: "Butik", en: "Shop" },
  bookshop: { sv: "Bokhandel", en: "Bookshop" },
  church: { sv: "Kyrka", en: "Church" },
  bridge: { sv: "Bro", en: "Bridge" },
  square: { sv: "Torg", en: "Square" },
  street: { sv: "Gata", en: "Street" },
  landmark: { sv: "Sevärdhet", en: "Landmark" },
  cemetery: { sv: "Kyrkogård", en: "Cemetery" },
  palace: { sv: "Palats", en: "Palace" },
  mosque: { sv: "Moské", en: "Mosque" },
  synagogue: { sv: "Synagoga", en: "Synagogue" },
  temple: { sv: "Tempel", en: "Temple" },
  "town-hall": { sv: "Stadshus", en: "Town hall" },
  tower: { sv: "Torn", en: "Tower" },
  fountain: { sv: "Fontän", en: "Fountain" },
  library: { sv: "Bibliotek", en: "Library" },
  theatre: { sv: "Teater", en: "Theatre" },
  cinema: { sv: "Bio", en: "Cinema" },
  music: { sv: "Livemusik", en: "Live music" },
  "cultural-venue": { sv: "Kulturscen", en: "Cultural venue" },
  event_market: { sv: "Marknad", en: "Market" },
  "wine-bar": { sv: "Vinbar", en: "Wine bar" },
  "cocktail-bar": { sv: "Cocktailbar", en: "Cocktail bar" },
  "rooftop-bar": { sv: "Takbar", en: "Rooftop bar" },
  "cafe-bar": { sv: "Café & bar", en: "Café & bar" },
  pizza: { sv: "Pizzeria", en: "Pizzeria" },
  taverna: { sv: "Taverna", en: "Taverna" },
};

/** A stop's type chip, or "" when this build has no words for the kind. */
export function typeLabel(key: string | null | undefined, lang: Lang): string {
  return (key && TYPE_LABELS[key]?.[lang]) || "";
}

export function label(map: LabelMap, key: string | null | undefined, lang: Lang): string {
  if (!key) return "";
  return map[key]?.[lang] ?? key;
}

export const PLANNER_INTENT_ALIASES: Record<string, string> = {
  scenic: "views",
  museums: "culture",
  coffee: "fika",
  bars: "nightlife",
  vintage: "second_hand",
};

const PICK_LABELS = new Map([
  ...ANYWHERE_PREFERENCES,
  ...PLANNER_INTEREST_GROUPS.flatMap(({ options }) => options),
].map(option => [option.key, option]));

/** The pick exactly as its chip reads ("Food & drink"), or the intent label. */
export function pickLabel(key: string, lang: Lang): string {
  const chip = PICK_LABELS.get(key);
  return chip ? (lang === "en" ? chip.en : chip.sv) : label(INTENT_LABELS, key, lang);
}

/**
 * An interest named as its chip reads, or null when this build has no words
 * for the key. Where the server lists interests (covered, partial, missing),
 * an unknown key is left out rather than shown raw: "bathing_places" is never
 * product copy.
 */
export function interestName(key: string, lang: Lang): string | null {
  const chip = PICK_LABELS.get(key);
  if (chip) return lang === "en" ? chip.en : chip.sv;
  return INTENT_LABELS[key]?.[lang] ?? null;
}

/**
 * The one sentence a resolved place without a day shows, for the one cause
 * `noDayState` chose. Every clause restates a verdict the planner already
 * derived from server evidence; none names a cause it did not choose.
 */
export function noDayMessage(
  state: {
    cause: NoDayCause;
    /** Sources: every place source failed, so nothing was fetched. */
    sourcesUnanswered?: boolean;
    /** Sources: what failed, from the loader's completion record. */
    sourceNote?: string;
    /** Supply: the trusted loader's real-place count behind a scarcity verdict. */
    sparseCount?: number | null;
    /** Supply: places were found and grouped, but no route was composed. */
    placesWithoutRoute?: boolean;
    /** Interests: live music the reader picked is listed in Live for this day. */
    liveMusicListed?: boolean;
  },
  where: { position: boolean; place: string },
  t: Translate,
): string {
  if (state.cause === "interests") {
    return [
      t("Vi kunde inte bekräfta en gångbar dag med de här intressena.", "We couldn’t confirm a walkable day with these interests."),
      state.liveMusicListed ? t("Livemusik finns i Live.", "Live music is listed in Live.") : "",
    ].filter(Boolean).join(" ");
  }
  if (state.cause === "sources") {
    if (state.sourcesUnanswered) {
      return t(
        `Platskällorna svarade inte just nu, så Parranda kunde inte hämta platser ${where.position ? "nära dig" : `för ${where.place}`} — inget hittas på. Försök igen om en stund.`,
        `The place sources didn't answer just now, so Parranda couldn't fetch places ${where.position ? "near you" : `for ${where.place}`} — nothing is invented in its place. Try again in a moment.`,
      );
    }
    return `${t("Parranda kunde inte bygga en dag här just nu.", "Parranda couldn't build a day here right now.")} ${
      state.sourceNote || t("Alla platser kunde inte hämtas.", "Some places could not be loaded.")}`;
  }
  if (state.sparseCount && state.sparseCount > 0) {
    const count = state.sparseCount;
    return t(
      `Parranda hittade ${count === 1 ? "1 riktig plats" : `${count} riktiga platser`} ${where.position ? "nära dig" : `nära ${where.place}`}, men inte tillräckligt för en pålitlig dag ännu — inget hittas på.`,
      `Parranda found ${count === 1 ? "1 real place" : `${count} real places`} ${where.position ? "near you" : `near ${where.place}`}, but not enough for a reliable day yet — nothing is invented in its place.`,
    );
  }
  if (state.placesWithoutRoute) {
    return t("Parranda hittade platser, men kunde inte bygga en rutt ännu.", "Parranda found places, but couldn't build a route yet.");
  }
  return t(
    `Parranda kunde inte bygga en dag ${where.position ? "nära dig" : `för ${where.place}`} ännu.`,
    `Parranda couldn't build a day ${where.position ? "near you" : `for ${where.place}`} yet.`,
  );
}

export const HOURS_RELEVANT_TYPES = new Set([
  "museum",
  "gallery",
  "restaurant",
  "cafe",
  "bar",
  "market",
  "night-market",
  "vintage-shop",
  "street-food",
  "castle",
]);

export function partialPreferenceLabels(stop: any, selected: string[], lang: Lang): string[] {
  const requested = new Set(selected.map((value) => PLANNER_INTENT_ALIASES[value] || value));
  const labels: string[] =
    (Array.isArray(stop?.partial_preferences) ? stop.partial_preferences : [])
      .map((value: string) => PLANNER_INTENT_ALIASES[value] || value)
      .filter((value: string) => requested.has(value))
      .map((value: string) => INTENT_LABELS[value]?.[lang] ?? pickLabel(value, lang));
  return [...new Set<string>(labels)];
}

/**
 * WHY a Live row is shown, in the user's language. The kind and the picks come
 * from the server's fit (`liveEventRelevance`); nothing here reads the title or
 * guesses. A row without an established reason gets no line at all. Picks are
 * named exactly as their chips read.
 */
export function liveRelevanceSentence(
  relevance: LiveEventRelevance | null,
  lang: Lang,
  t: Translate,
): string | null {
  if (!relevance) return null;
  const picks = relevance.preferences.map((key) => pickLabel(key, lang)).join(", ");
  switch (relevance.kind) {
    case "match":
      return t(`Matchar: ${picks}`, `Matches: ${picks}`);
    case "looser_match":
      return t(`Lösare träff för: ${picks}`, `A looser match for: ${picks}`);
    case "local_discovery":
      return t("Lokal upptäckt utanför dina val", "A local discovery beyond your picks");
    default:
      return null;
  }
}

/** "3.2 km away" for a nearby-fallback Live row; nothing for a local one. */
export function nearbyDistanceLabel(
  event: { live_proximity?: string; anchor_distance_km?: number },
  lang: Lang,
): string | null {
  if (!["nearby", "in_place"].includes(event.live_proximity ?? "") || !Number.isFinite(event.anchor_distance_km)) return null;
  const distance = Number(event.anchor_distance_km).toLocaleString(lang === "sv" ? "sv-SE" : "en-US", {
    maximumFractionDigits: 1,
  });
  return lang === "sv" ? `${distance} km bort` : `${distance} km away`;
}

/**
 * WHY a kept place did not make it, in the user's language.
 *
 * The reason is READ from the server, never derived here. A client can see that
 * a stop is absent; it cannot see whether the reservoir ever held the place, or
 * whether the walking budget shed it — and guessing between those would be a
 * fabrication dressed as an explanation.
 *
 * Anything unrecognised — a reason from a newer server, or none at all — falls
 * back to the plain sentence this surface has always shown. A day is allowed to
 * say only that it could not fit something; it is never allowed to invent why.
 */
/** `onDay` names another day than the one on screen, as "on Sunday". */
export function unkeptReasonSentence(entry: { label: string; reason: string | null }, t: Translate, onDay: string | null = null): string {
  const name = entry.label || t("En plats du valde", "A place you kept");
  switch (entry.reason) {
    case "walking_budget":
      return t(
        `${name} ligger för långt bort för den promenad du bad om.`,
        `${name} is too far for the walk you asked for.`,
      );
    case "unknown_candidate":
      // Deliberately says what the server actually knows — that nothing
      // routable matched the id — rather than guessing WHY nothing did. Seen
      // on staging: a place still listed as a nearby idea, whose id is another
      // provider's name for a stop already in the day. "No longer in the
      // evidence" contradicted the list the user was looking at.
      return t(
        `${name} är inget Parranda kan lägga in i rutten här.`,
        `${name} isn't something Parranda can route to here.`,
      );
    case "not_offered_to_route":
      return t(
        `${name} finns här, men passade ingen roll ${onDay ?? "i den här dagen"}.`,
        `${name} is here, but did not fit any role ${onDay ?? "in this day"}.`,
      );
    case "not_selected":
      return t(
        `${name} kunde ha varit med, men dagen byggdes utan den.`,
        `${name} could have been included, but the day was built without it.`,
      );
    case "too_far":
      return t(
        `${name} ligger för långt bort för en dag till fots härifrån.`,
        `${name} is too far away for a day on foot from here.`,
      );
    case "closed_for_day":
      return t(
        onDay ? `${name} har stängt ${onDay} den tid dagen omfattar, enligt öppettiderna vi har.` : `${name} har stängt den tid dagen omfattar, enligt öppettiderna vi har.`,
        `${name} is closed ${onDay ? `${onDay} ` : ""}for the time ${onDay ? "the" : "this"} day covers, by the opening hours we have.`,
      );
    case "lookup_failed":
      return t(
        `${name} kunde inte kontrolleras just nu. Platsen finns kvar bland dina val och prövas igen nästa gång dagen byggs.`,
        `${name} could not be checked right now. It stays among your choices and is tried again the next time the day is built.`,
      );
    case "day_not_published":
      return t(
        `${name} kom inte med — Parranda kunde inte stå för den dag som höll den.`,
        `${name} did not make it — Parranda could not stand behind the day that held it.`,
      );
    default:
      // No reason given, or one this build does not know.
      return t(
        `${name} kunde inte få plats ${onDay ?? "i dagen"}.`,
        `${name} could not fit ${onDay ?? "in this day"}.`,
      );
  }
}
