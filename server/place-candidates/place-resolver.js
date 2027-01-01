/**
 * Production trusted place resolver (#263) — freeform place query → coordinate
 * anchor candidates, behind the existing #260 `placeResolver` seam. Nominatim
 * remains primary; an independently gated open-knowledge fallback can recover
 * exact named regions/areas that the street geocoder does not index.
 *
 * Posture (mirrors the repo's Open-Meteo / Overpass wiring):
 *   - DEFAULT-OFF. `resolveDefaultPlaceResolver(env)` returns null unless the
 *     deploy explicitly opts in via PARRANDA_PLACE_RESOLVER. So default behavior
 *     is unchanged; freeform place intake stays unavailable until configured.
 *   - This is LOW-VOLUME, user-triggered dogfood/MVP wiring. It is NOT
 *     commercial-production-cleared: OSM Nominatim's usage policy requires a
 *     valid identifying User-Agent, ~1 request/second, and client-side caching,
 *     and asks geocoding-PRIMARY services to self-host. This resolver shares the
 *     persistent-capable source cache and bounds its serial provider queue;
 *     cross-redeploy durability requires a mounted `PARRANDA_CACHE_DIR`.
 *     Higher-volume or commercial use still needs a paid or self-hosted
 *     provider. Data is © OpenStreetMap contributors under ODbL — a UI that
 *     displays it must show that attribution.
 *
 * Trust + safety:
 *   - Only this server-side resolver's output is trusted; the public payload
 *     supplies only the query string (enforced upstream in agnostic-place-intake).
 *   - Fail-closed: every empty/garbage/HTTP-error/timeout/parse-error path returns
 *     [] — never throws, never guesses, never fabricates a coordinate.
 *   - A strong or ambiguous primary result is authoritative. The fallback runs
 *     only after empty/low evidence and never invents regional bounds from a
 *     coordinate point.
 *   - Conservative confidence: we never label a result "high" (reserved for
 *     human-verified), prefer ambiguity / low-confidence over anchoring a vague
 *     match, and never use provider popularity to overstate certainty.
 *   - The resolver does not supply timezone (no coordinate→timezone lookup).
 *     Agnostic route context may derive a lower-trust timezone separately from
 *     trusted weather-provider auto metadata.
 *
 * Deterministic given its injected `fetcher` / `now` / `sleep` / cache seams
 * (tests inject these; nothing here touches the network unless a real fetcher
 * is configured).
 */

const { isValidCoordinate } = require("../planner/agnostic-place-intake");
const { normalizeNominatimSpatialScope, pointWithinTrustedSpatialScope } = require("./spatial-scope");
const { discoveryLocaleForCountryCode } = require("../pulse-sources/source-discovery-locales");
const { createWikidataPlaceResolver } = require("./wikidata-place-resolver");
const { createSourceCache } = require("./source-cache");
const { createSharedRateGate } = require("./shared-rate-gate");
const { parsePlaceRef, isLinkablePlace } = require("./place-ref");
const { withKnownTowns } = require("./known-towns");
const { mapLookupObjects } = require("./place-significance");
const { createHash } = require("node:crypto");
const { fromProviderResult, resolveWithStatus } = require("./place-resolver-status");

const NOMINATIM_ENDPOINT = "https://nominatim.openstreetmap.org/search";
const NOMINATIM_REVERSE_ENDPOINT = "https://nominatim.openstreetmap.org/reverse";
const NOMINATIM_LOOKUP_ENDPOINT = "https://nominatim.openstreetmap.org/lookup";
const DEFAULT_USER_AGENT = "Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)";
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_REVERSE_TIMEOUT_MS = 2500;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;
const MAX_NAMED_RESULTS = 20;
const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;
// Nominatim allows ~1 req/sec per application. With PARRANDA_CACHE_DIR the web
// process and the scout worker share one gate in that volume (shared-rate-gate).
const DEFAULT_MIN_INTERVAL_MS = 1100;
const DEFAULT_MAX_PENDING_REQUESTS = 8;
const MAX_PENDING_REQUESTS = 100;
const DEFAULT_PROVIDER_COOLDOWN_MS = 5000;
const MAX_PROVIDER_COOLDOWN_MS = 60 * 1000;
// A service that turns this address away is left alone, longer for each time.
const REFUSAL_PAUSE_MS = 60 * 1000;
const MAX_REFUSAL_PAUSE_MS = 30 * 60 * 1000;
const MAX_QUERY_LEN = 200;
const REVERSE_ZOOM = 10;

// Conservative confidence thresholds (tunable). Importance is OSM's popularity-ish
// score; we use it to reject clearly-junk single matches and distinguish a
// clear leader from genuine near-ties — never to exceed "medium" confidence.
const JUNK_IMPORTANCE_FLOOR = 0.2;
const AMBIGUITY_MARGIN = 0.1;
// "Rom" from a Swedish reader is the capital of Italy, not the French village:
// a city known the world over, far ahead, by its name in the reader's language.
// Athens to an English reader may be the one in Georgia: a rival where that
// language is spoken is still asked about.
const WORLD_CITY_IMPORTANCE = 0.7;
const WORLD_CITY_LEAD = 0.3;
// Spoken in so many countries that one we know nothing about may be another.
const FAR_SPOKEN = new Set(["en", "es", "fr", "pt", "ar"]);
const spokenAt = (candidate) => (discoveryLocaleForCountryCode(candidate.admin_context?.country_code)?.language_hints || [])
  .map((hint) => hint.split("-")[0]);

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clone(value) {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function normalizeQuery(raw) {
  if (typeof raw !== "string") return null;
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed || collapsed.length > MAX_QUERY_LEN) return null;
  return collapsed;
}

function providerCooldownMs(response, nowMs, fallbackMs, maxMs) {
  if (![429, 503].includes(Number(response?.status))) return 0;
  const raw = response?.headers && typeof response.headers.get === "function"
    ? response.headers.get("retry-after")
    : null;
  let requestedMs = null;
  if (typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim())) {
    requestedMs = Number(raw.trim()) * 1000;
  } else if (typeof raw === "string" && raw.trim()) {
    const retryAt = Date.parse(raw);
    if (Number.isFinite(retryAt)) requestedMs = retryAt - nowMs;
  }
  const selected = Number.isFinite(requestedMs) && requestedMs > 0 ? requestedMs : fallbackMs;
  return Math.min(maxMs, Math.max(0, selected));
}

/**
 * A refusal is not a busy moment: neither the question (400, 404) nor the
 * server (5xx) is at fault, and asking again only prolongs it. Nothing is sent
 * while the pause lasts, and nobody waits it out.
 */
function createRefusalPause(now) {
  let until = 0;
  let pause = REFUSAL_PAUSE_MS;
  return {
    active: () => now() < until,
    note(response) {
      const status = Number(response?.status);
      if (response?.ok) { pause = REFUSAL_PAUSE_MS; return; }
      if (![401, 403, 406, 418].includes(status) && !(status >= 600)) return;
      until = now() + pause;
      pause = Math.min(MAX_REFUSAL_PAUSE_MS, pause * 2);
    },
  };
}

function normalizeNameForMatch(raw) {
  if (typeof raw !== "string") return null;
  const normalized = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  return normalized || null;
}

function compactAdminText(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  return text && text.length <= 160 ? text : null;
}

function normalizeAdminContext(address) {
  if (!address || typeof address !== "object") return null;
  const countryCode = compactAdminText(address.country_code)?.toLowerCase();
  const context = {
    locality: compactAdminText(address.city || address.town || address.village || address.hamlet),
    municipality: compactAdminText(address.municipality || address.city_district),
    county: compactAdminText(address.county),
    region: compactAdminText(address.state || address.region),
    country: compactAdminText(address.country),
    country_code: countryCode && /^[a-z]{2}$/.test(countryCode) ? countryCode : null,
  };
  return Object.values(context).some(Boolean) ? context : null;
}

const ADMIN_NAME_FIELDS = ["city", "town", "village", "hamlet", "municipality", "city_district", "suburb", "neighbourhood", "quarter", "borough", "county", "state", "region", "country", "country_code"];
const PLACE_BIAS_KM = 30;

function matchingNames(result) {
  const names = [result.name];
  for (const [key, value] of Object.entries(result.namedetails || {}).slice(0, 50)) {
    if (/^(?:name(?::[a-zA-Z-]+)?|alt_name|short_name|official_name|old_name)$/.test(key) && typeof value === "string") {
      names.push(...value.split(";").slice(0, 5));
    }
  }
  const read = (values) => values.filter(x => typeof x === "string" && x.length <= 200).map(normalizeNameForMatch).filter(Boolean);
  // What people call it, beside the thirty others: the map knows the city of
  // Ayutthaya as "Phra Nakhon Si Ayutthaya City Municipality".
  return [...new Set([...[...new Set(read(names))].slice(0, 30), ...read(everydayNames(result))])];
}

// The short name the map gives in a language, and the name of the place a
// boundary belongs to (`_place_name`, from the linked place). Only as a part of
// the long name: "BaLi" is short for Bad Liebenwerda, and no one means it.
function everydayNames(result) {
  const entries = Object.entries(result.namedetails || {}).filter(([, value]) => typeof value === "string" && value.length <= 200);
  const long = entries.filter(([key]) => /^name(?::[a-zA-Z-]+)?$/.test(key)).slice(0, 50).map(([, value]) => normalizeNameForMatch(value)).filter(Boolean);
  // Thai and Japanese put no space between words.
  const isPart = (name) => long.some((full) => ` ${full} `.includes(` ${name} `) || (!/\p{Script=Latin}/u.test(name) && full.includes(name)));
  return entries.filter(([key]) => /^(?:short_name:[a-z]{2}|_place_name(?::[a-z]{2})?)$/.test(key))
    .slice(0, 20).flatMap(([, value]) => value.split(";").slice(0, 2)).filter((value) => {
      const name = normalizeNameForMatch(value);
      return Boolean(name) && isPart(name);
    });
}

function primaryNames(result) {
  const primary = typeof result.namedetails?.name === "string" && result.namedetails.name.trim()
    ? result.namedetails.name : result.name;
  const normalized = normalizeNameForMatch(primary);
  if (!normalized) return [];
  const names = new Set([normalized]);
  // A multilingual primary name may join local names ("Bruxelles - Brussel").
  // Recognize a component only when a source-owned language variant also
  // attests that complete component. Neither a substring nor a lexical hyphen
  // creates another identity, and no language code gets special authority.
  const components = new Set(String(primary).split(/\s*[;/]\s*|\s+[-–—]\s+/u)
    .map(normalizeNameForMatch).filter(Boolean));
  for (const [key, value] of Object.entries(result.namedetails || {}).slice(0, 50)) {
    if (!/^name:[a-zA-Z-]+$/.test(key) || typeof value !== "string" || value.length > 200) continue;
    for (const variant of value.split(";").slice(0, 5).map(normalizeNameForMatch)) {
      if (components.has(variant)) names.add(variant);
    }
  }
  return [...names];
}

function matchesGeographicQuery(candidate, query) {
  const parts = String(query || "").split(",").map(normalizeNameForMatch).filter(Boolean);
  const names = candidate.matching_names || [normalizeNameForMatch(candidate.name)];
  const admins = candidate.admin_names || [];
  if (parts.length === 1 && names.some(name => admins.some(admin => parts[0] === `${name} ${admin}` || parts[0] === `${admin} ${name}`))) return true;
  return parts.length > 0 && parts.some((part, index) => names.includes(part) && parts.every((qualifier, qIndex) => qIndex === index || admins.includes(qualifier)));
}

function normalizeBias(point) {
  if (!point || !isValidCoordinate(point.lat, point.lng)) return null;
  // A coarse search hint is never an exact user/day anchor.
  return { lat: Math.round(point.lat * 100) / 100, lng: Math.round(point.lng * 100) / 100 };
}

const TOWN_TYPES = new Set(["city", "town", "village"]);
const CITY_TYPES = new Set(["city", "town"]);
const PROVINCE_TYPES = new Set(["province", "state", "region", "county"]);

/**
 * The app is read in Swedish and English. A quarter nobody has named in those
 * comes in its own script ("渋谷区"); the source's own Latin name is shown then.
 */
function latinName(result) {
  const shown = typeof result.name === "string" ? result.name.trim() : "";
  if (!/\p{L}/u.test(shown) || /\p{Script=Latin}/u.test(shown)) return null;
  const names = result.namedetails || {};
  const written = [names["name:en"], names.int_name, ...Object.entries(names).filter(([key]) => /^name:[a-z]{2,3}[-_](?:Latn|rm)$/.test(key)).map(([, value]) => value)];
  return written.find((name) => typeof name === "string" && name.length <= 200 && /\p{Script=Latin}/u.test(name))?.split(";")[0].trim() || null;
}

/**
 * A town's boundary can carry its office's name: "Chiang Mai City
 * Municipality". The day is in Chiang Mai. Shown is then the source's own
 * everyday name, and only when the long name holds it word for word, so neither
 * an abbreviation nor another place can take its seat.
 */
function everydayName(result, shown) {
  if (!shown || !TOWN_TYPES.has(String(result.addresstype || result.type || "").toLowerCase())) return null;
  const names = result.namedetails || {};
  const own = typeof names.name === "string" ? names.name : result.name;
  // A Latin short form is its own matter ("Frankfurt" for Frankfurt am Main).
  const keys = /\p{Script=Latin}/u.test(own || "") ? ["_place_name"] : ["short_name:en", "_place_name:en"];
  const long = ` ${normalizeNameForMatch(shown)} `;
  for (const key of keys) {
    const name = typeof names[key] === "string" && names[key].length <= 200 ? names[key].split(";")[0].trim() : "";
    const words = /\p{Script=Latin}/u.test(name) ? normalizeNameForMatch(name) : null;
    if (words && ` ${words} ` !== long && long.includes(` ${words} `)) return name;
  }
  return null;
}

function toRawCandidate(result) {
  if (!result || typeof result !== "object") return null;
  const lat = Number(result.lat);
  const lng = Number(result.lon);
  if (!isValidCoordinate(lat, lng)) return null;
  const importance =
    typeof result.importance === "number" && Number.isFinite(result.importance) ? result.importance : null;
  const label =
    typeof result.display_name === "string" && result.display_name.trim()
      ? result.display_name.trim()
      : typeof result.name === "string" && result.name.trim()
        ? result.name.trim()
        : null;
  const name = typeof result.name === "string" && result.name.trim() ? result.name.trim() : null;
  const latin = latinName(result);
  const osmRef = result.osm_type && result.osm_id ? `${result.osm_type}/${result.osm_id}` : null;
  const osmClass = typeof (result.category ?? result.class) === "string" ? (result.category ?? result.class) : null;
  return {
    lat,
    lng,
    importance,
    label,
    name,
    shown_name: everydayName(result, latin || name) || latin,
    matching_names: matchingNames(result),
    // The display name can follow accept-language; primary-name evidence is
    // independent of the reader's language and includes attested local forms.
    own_names: primaryNames(result),
    names_by_language: Object.fromEntries(Object.entries(result.namedetails || {})
      .filter(([key, value]) => /^name:[a-z]{2}$/.test(key) && typeof value === "string" && value.length <= 200)
      .map(([key, value]) => [key.slice(5), normalizeNameForMatch(value)])),
    // Provider display labels can include additional divisions and postcodes.
    // Keep those source-owned qualifiers so a shared canonical label works too.
    admin_names: [...new Set([...ADMIN_NAME_FIELDS.map(key => normalizeNameForMatch(result.address?.[key])),
      ...String(result.display_name || '').split(',').slice(1).map(normalizeNameForMatch)])].filter(Boolean),
    osm_ref: osmRef,
    osm_class: osmClass,
    is_province: PROVINCE_TYPES.has(String(result.addresstype || "").toLowerCase()),
    is_city: CITY_TYPES.has(String(result.addresstype || "").toLowerCase()),
    is_town: TOWN_TYPES.has(String(result.addresstype || result.type || "").toLowerCase()),
    admin_context: normalizeAdminContext(result.address),
    spatial_scope: normalizeNominatimSpatialScope(result),
  };
}

function normalizeLanguage(value) {
  const language = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z]{2}(?:-[a-z]{2})?$/.test(language) ? language : null;
}

function toCoordinateContext(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const adminContext = normalizeAdminContext(result.address);
  if (!adminContext) return null;
  const label =
    adminContext.locality ||
    adminContext.municipality ||
    adminContext.county ||
    adminContext.region ||
    adminContext.country ||
    null;
  if (!label) return null;
  const context = {
    label,
    provenance: "nominatim_reverse_context",
    attribution: "© OpenStreetMap contributors",
    license: "ODbL",
    source_tier: "inferred",
    admin_context: adminContext,
  };
  const spatialScope = normalizeNominatimSpatialScope(result);
  if (spatialScope) context.spatial_scope = spatialScope;
  return context;
}

/**
 * Assign a conservative confidence to each raw candidate. Capped at "medium":
 * a single clear match anchors; genuine near-ties stay strong so the intake
 * gate reports `ambiguous_place`; vague/junk matches drop to "low".
 */
// Roughly 150 m at the equator — tight enough that two genuinely different
// places never collapse, loose enough to catch the same place indexed at
// slightly different representative points.
const SAME_PLACE_DEGREES = 0.0015;
const SAME_FULL_LABEL_CLUSTER_KM = 5;

/**
 * One place, one candidate.
 *
 * Providers routinely return the SAME place more than once — Nominatim indexes
 * a city as both an administrative relation and a place node, so "Paris" comes
 * back twice with an identical display name and identical importance. Those
 * duplicates are not competing places, but the near-tie test below counts them
 * as if they were, so every famous city with a duplicated index entry failed
 * closed as `ambiguous_place` while genuinely unique names resolved fine.
 *
 * An identical full administrative label may use different representative
 * points for the city and its boundary, so it gets a small city-scale radius.
 * A shared short name with different labels keeps the much tighter rounding
 * tolerance. Provider text alone never collapses distant anchors.
 */
const sameBounds = (a, b) => {
  const [one, other] = [a.spatial_scope?.bounds, b.spatial_scope?.bounds];
  return Boolean(one && other) && Object.keys(one).every((side) => one[side] === other[side]) &&
    [a, b].every((place) => pointWithinTrustedSpatialScope(place, a.spatial_scope));
};

function dedupeSamePlace(rawCandidates) {
  const kept = [];
  for (const candidate of rawCandidates) {
    const label = normalizeNameForMatch(candidate.label);
    const name = normalizeNameForMatch(candidate.name);
    const duplicateOf = kept.find((existing) => {
      const geographic = value => ["settlement", "district", "municipality", "region"].includes(value.spatial_scope?.kind);
      if (geographic(existing) !== geographic(candidate)) return false;
      const sameLabel = Boolean(label && normalizeNameForMatch(existing.label) === label);
      const sameName = Boolean(name && normalizeNameForMatch(existing.name) === name);
      if (sameLabel) return coordinateDistanceKm(existing, candidate) <= SAME_FULL_LABEL_CLUSTER_KM || sameBounds(existing, candidate);
      if (!sameName) return false;
      return Math.abs(existing.lat - candidate.lat) <= SAME_PLACE_DEGREES &&
        Math.abs(existing.lng - candidate.lng) <= SAME_PLACE_DEGREES;
    });
    if (!duplicateOf) {
      kept.push(candidate);
      continue;
    }
    // Keep the strongest representative of the group rather than the first seen.
    // Kraków comes both as the city, whose point is its old market, and as the
    // commune around it, whose point is only the middle of its area: 4.5 km off.
    const stronger = (candidate.importance ?? -1) - (duplicateOf.importance ?? -1);
    if (stronger > 0 || (stronger === 0 && candidate.is_town && !duplicateOf.is_town)) {
      kept[kept.indexOf(duplicateOf)] = candidate;
    }
  }
  return kept;
}

function coordinateDistanceKm(a, b) {
  const toRadians = (value) => (value * Math.PI) / 180;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const deltaLat = lat2 - lat1;
  const deltaLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// Whether `container` is a municipality or region that another matched
// settlement's own provider address names as the area it lies in. Same country
// only, with the settlement inside the provider's validated bounds. A shared
// administrative name alone cannot identify which namesake area contains it.
function containsMatchedSettlement(container, matches) {
  if (!["municipality", "region"].includes(container.spatial_scope?.kind)) return false;
  const containerName = normalizeNameForMatch(container.name);
  const countryCode = container.admin_context?.country_code;
  if (!containerName || !countryCode) return false;
  return matches.some(place => place !== container &&
    place.spatial_scope?.kind === "settlement" &&
    place.admin_context?.country_code === countryCode &&
    pointWithinTrustedSpatialScope(place, container.spatial_scope) &&
    [place.admin_context?.municipality, place.admin_context?.county, place.admin_context?.region]
      .map(normalizeNameForMatch).includes(containerName));
}

function classifyConfidences(rawCandidates, query = null, context = {}) {
  if (!rawCandidates.length) return [];
  const sorted = [...dedupeSamePlace(rawCandidates)].sort((a, b) => (b.importance ?? -1) - (a.importance ?? -1));

  // A geocoder's popularity-ish `importance` is not identity evidence. Small
  // villages and districts can have a low score while still being an exact,
  // structurally bounded result. Trust the provider-owned exact name + OSM ref
  // + bounded place/admin structure enough to anchor at our maximum automatic
  // level (`medium`). Multiple exact names stay ambiguous unless comparable
  // provider importance establishes one clear leader; no label substring or
  // client field can trigger this path.
  const normalizedQuery = normalizeNameForMatch(query);
  const exactStructuralMatches = normalizedQuery
    ? sorted.filter((candidate) => (
        matchesGeographicQuery(candidate, query) &&
        Boolean(candidate.osm_ref) &&
        Boolean(candidate.admin_context) &&
        ["settlement", "district", "municipality", "region"].includes(candidate.spatial_scope?.kind) &&
        // How much area a day may collect does not decide which city was named.
        (candidate.spatial_scope.collection_mode !== "broad_anchor_only" || candidate.spatial_scope.kind === "settlement")
      ))
    : [];
  if (exactStructuralMatches.length > 0) {
    // Already importance-sorted after dedupe. Compare exact identities only:
    // a surrounding administrative container must not manufacture a near-tie.
    // A settlement and the area its own address names as the one it lies in
    // ("Ystad" and "Ystads kommun", whose OSM names include the town's) are
    // one answer: the area stays a weak alternative. Asking for the area by
    // its own name still selects it, since the settlement does not match that.
    // Missing scores cannot establish dominance, nor can junk-floor leaders.
    const identities = exactStructuralMatches.filter(candidate => !containsMatchedSettlement(candidate, exactStructuralMatches));
    const near = normalizeBias(context.near);
    const local = near ? identities.filter(candidate => coordinateDistanceKm(candidate, near) <= PLACE_BIAS_KM) : [];
    const [leader, runnerUp] = identities;
    // Popularity cannot settle competing exact identities when the leader
    // matches only a translated name. This also applies when every competing
    // match is translated; no language is evidence of which place was meant.
    // What its own country calls it is its own name too: the map has "City of
    // Edinburgh", and Scotland says Edinburgh.
    const ownName = candidate => matchesGeographicQuery({ ...candidate,
      matching_names: [...(candidate.own_names || []), ...spokenAt(candidate).map((language) => candidate.names_by_language?.[language]).filter(Boolean)],
    }, query);
    const readersLanguage = String(context.language || "").slice(0, 2);
    const worldCity = leader.names_by_language?.[readersLanguage] === normalizedQuery &&
      leader.spatial_scope?.kind === "settlement" && leader.importance >= WORLD_CITY_IMPORTANCE &&
      identities.slice(1).every((rival) => {
        const spoken = spokenAt(rival);
        return leader.importance - rival.importance >= WORLD_CITY_LEAD &&
          (spoken.length ? !spoken.includes(readersLanguage) : Boolean(rival.admin_context?.country_code) && !FAR_SPOKEN.has(readersLanguage));
      });
    const translatedLeader = !String(query).includes(",") && !ownName(leader) &&
      identities.length > 1 && !worldCity;
    const leads = Boolean(runnerUp) &&
      identities.every((candidate) => candidate.importance !== null) &&
      leader.importance >= JUNK_IMPORTANCE_FLOOR &&
      // Decimal boundary scores can round to a gap just above the margin.
      // Require a lead beyond floating-point noise before weakening a rival.
      leader.importance - runnerUp.importance > AMBIGUITY_MARGIN +
        Number.EPSILON * Math.max(1, Math.abs(leader.importance), Math.abs(runnerUp.importance));
    const dominant = !translatedLeader && leads;
    const exact = new Set(local.length === 1 ? local : dominant ? [leader] : identities);
    // "Bali" is too wide to plan in one piece, so it is no match above. But a
    // reader who is asked which Bali must be offered the one everyone knows.
    const widest = exact.size > 1 ? sorted.find((candidate) => !exactStructuralMatches.includes(candidate) &&
      Boolean(candidate.osm_ref) && Boolean(candidate.admin_context) && candidate.spatial_scope?.kind === "region" &&
      normalizeNameForMatch(candidate.name) === normalizedQuery &&
      candidate.importance - leader.importance > AMBIGUITY_MARGIN &&
      !containsMatchedSettlement(candidate, exactStructuralMatches)) : null;
    if (widest) exact.add(widest);
    return sorted.map((candidate) => ({
      ...candidate,
      confidence: exact.has(candidate) ? "medium" : "low",
      // Order only: the reader is still asked, with this city offered first.
      ...(candidate === leader && exact.size > 1 && !widest && leads && candidate.osm_class === "place" &&
        candidate.spatial_scope.kind === "settlement" ? { clear_leader: true } : {}),
    }));
  }

  // An administrative qualifier must be corroborated by the provider, not
  // dropped so that popularity can turn a different place into the destination.
  // Source-owned street-address queries need not contain the venue's name.
  // Preserve their established resolver behavior; this guard binds geographic
  // names to their qualifiers rather than reinterpreting event addresses.
  if (context.purpose !== "event_venue" && String(query || "").includes(",") && !sorted.some(candidate => matchesGeographicQuery(candidate, query))) {
    return sorted.map(candidate => ({ ...candidate, confidence: "low" }));
  }

  // "LX Factory, Lissabon": the whole name, in the town the reader named, once.
  // How famous it is says nothing about whether it was meant.
  if (context.purpose !== "event_venue" && String(query || "").includes(",")) {
    const named = sorted.filter((candidate) => matchesGeographicQuery(candidate, query));
    if (named.length === 1) return sorted.map((candidate) => ({ ...candidate, confidence: candidate === named[0] ? "medium" : "low" }));
  }

  if (sorted.length === 1) {
    const only = sorted[0];
    const conf = only.importance !== null && only.importance < JUNK_IMPORTANCE_FLOOR ? "low" : "medium";
    return [{ ...only, confidence: conf }];
  }

  const topImportance = sorted[0].importance;
  // No importance signal at all → trust Nominatim's ranking: anchor the top, rest low.
  if (topImportance === null) {
    return sorted.map((candidate, index) => ({ ...candidate, confidence: index === 0 ? "medium" : "low" }));
  }

  // Junk floor catches multi-result vague queries (e.g. two near-ties at
  // importance 0.05 / 0.04). Without this, the near-tie branch would promote
  // both to "medium" and the intake would fire `ambiguous_place` on junk.
  if (topImportance < JUNK_IMPORTANCE_FLOOR) {
    return sorted.map((candidate) => ({ ...candidate, confidence: "low" }));
  }

  // Nominatim commonly returns both a settlement and its surrounding
  // municipality as near-ties (for example `Simrishamn` and `Simrishamns
  // kommun`). That is one user intent, not two competing places. When exactly
  // one non-junk candidate's own name matches the complete query, prefer it and
  // keep the administrative/container result weak. Multiple exact-name matches
  // (for example distinct Springfields) remain ambiguous and fail closed in the
  // intake layer.
  const exactNameMatches = normalizedQuery
    ? sorted.filter((candidate) => normalizeNameForMatch(candidate.name) === normalizedQuery)
    : [];
  if (exactNameMatches.length === 1 && exactNameMatches[0].importance >= JUNK_IMPORTANCE_FLOOR) {
    const exactMatch = exactNameMatches[0];
    return sorted.map((candidate) => ({
      ...candidate,
      confidence: candidate === exactMatch ? "medium" : "low",
    }));
  }

  const inAnchorTier = (candidate) =>
    candidate.importance !== null && candidate.importance >= topImportance - AMBIGUITY_MARGIN;
  const anchorCount = sorted.filter(inAnchorTier).length;

  return sorted.map((candidate) => {
    if (!inAnchorTier(candidate)) return { ...candidate, confidence: "low" };
    // >= 2 near-ties → all strong (intake → ambiguous_place). A single clear
    // winner anchors as "medium" unless its importance is junk-floor low.
    if (anchorCount >= 2) return { ...candidate, confidence: "medium" };
    const conf = candidate.importance < JUNK_IMPORTANCE_FLOOR ? "low" : "medium";
    return { ...candidate, confidence: conf };
  });
}

/**
 * "Krabi" is a town, and the province around it. The map may answer with the
 * province alone, and a day planned from the middle of a province is a day in
 * the woods. Which province stood alone as the answer, if one did.
 */
function provinceAlone(classified, query, context) {
  if (context.purpose === "event_venue" || String(query || "").includes(",")) return null;
  const answers = classified.filter((candidate) => candidate.confidence === "medium");
  return answers.length === 1 && answers[0].is_province ? answers[0] : null;
}

// The one town of the province's name: called what the reader typed, inside the
// province, and with the province in its own address. Anything less, or more
// than one, leaves the province as the answer.
function townOfProvince(rows, province, query) {
  const provinceName = normalizeNameForMatch(province.name);
  const towns = dedupeSamePlace(rows.filter((candidate) => candidate.is_city && Boolean(candidate.osm_ref) &&
    candidate.matching_names.includes(normalizeNameForMatch(query)) &&
    candidate.admin_context?.country_code === province.admin_context?.country_code &&
    pointWithinTrustedSpatialScope(candidate, province.spatial_scope) &&
    candidate.admin_names.includes(provinceName)));
  return towns.length === 1 ? towns[0] : null;
}

function finalizeCandidate(candidate) {
  const shown = candidate.shown_name || null;
  const [first, ...within] = String(candidate.label || "").split(",");
  const out = {
    label: shown && first.trim() === candidate.name ? [shown, ...within].join(",") : candidate.label,
    // The place's own primary name, for a short visible title only; never
    // identity or match evidence on its own.
    ...(candidate.name ? { name: shown || candidate.name } : {}),
    lat: candidate.lat,
    lng: candidate.lng,
    confidence: candidate.confidence,
    // Compact provenance/attribution/license — sufficient for downstream trust;
    // raw provider fields are dropped. A separately normalized spatial scope may
    // preserve validated bounds without exposing the Nominatim response shape.
    provenance: "nominatim_osm",
    attribution: "© OpenStreetMap contributors",
    license: "ODbL",
    source_tier: "inferred",
    osm_ref: candidate.osm_ref,
    ...(candidate.osm_class ? { osm_class: candidate.osm_class } : {}),
    // Deliberately NO timezone — the resolver does not do coordinate→timezone lookup.
  };
  if (candidate.clear_leader) out.clear_leader = true;
  if (candidate.admin_context) out.admin_context = candidate.admin_context;
  if (candidate.spatial_scope) out.spatial_scope = candidate.spatial_scope;
  return out;
}

/**
 * Build a Nominatim-backed place resolver. Returns `async (query) => candidates[]`.
 */
function createNominatimPlaceResolver({
  fetcher = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  endpoint = NOMINATIM_ENDPOINT,
  reverseEndpoint = NOMINATIM_REVERSE_ENDPOINT,
  lookupEndpoint = NOMINATIM_LOOKUP_ENDPOINT,
  userAgent = DEFAULT_USER_AGENT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  reverseTimeoutMs = DEFAULT_REVERSE_TIMEOUT_MS,
  limit = DEFAULT_LIMIT,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  cacheDir = null,
  sourceCache = null,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxPendingRequests = DEFAULT_MAX_PENDING_REQUESTS,
  providerCooldownMs: fallbackProviderCooldownMs = DEFAULT_PROVIDER_COOLDOWN_MS,
  maxProviderCooldownMs = MAX_PROVIDER_COOLDOWN_MS,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // A directory every process using this provider mounts (the source cache
  // volume): Nominatim's 1 request/s is per application, not per process.
  sharedGateDir = null,
} = {}) {
  const clampedLimit = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const sharedGate = typeof sharedGateDir === "string" && sharedGateDir
    ? createSharedRateGate({ dir: sharedGateDir, name: "nominatim", intervalMs: minIntervalMs, now, sleep })
    : null;
  const clampedMaxPending = clampInt(
    maxPendingRequests,
    1,
    MAX_PENDING_REQUESTS,
    DEFAULT_MAX_PENDING_REQUESTS,
  );
  // Pre-validate the configured endpoint ONCE. An invalid endpoint makes the
  // resolver fail closed (return []) without ever calling fetch — never throws.
  let endpointValid = true;
  let reverseEndpointValid = true;
  let lookupEndpointValid = true;
  try {
    // eslint-disable-next-line no-new
    new URL(endpoint);
  } catch (_error) {
    endpointValid = false;
  }
  try {
    // eslint-disable-next-line no-new
    new URL(reverseEndpoint);
  } catch (_error) {
    reverseEndpointValid = false;
  }
  try {
    // eslint-disable-next-line no-new
    new URL(lookupEndpoint);
  } catch (_error) {
    lookupEndpointValid = false;
  }
  const endpointIdentity = createHash("sha256")
    .update(`${endpoint}|limit:${clampedLimit}`)
    .digest("hex")
    .slice(0, 16);
  const reverseEndpointIdentity = createHash("sha256")
    .update(`${reverseEndpoint}|zoom:${REVERSE_ZOOM}`)
    .digest("hex")
    .slice(0, 16);
  const lookupEndpointIdentity = createHash("sha256").update(lookupEndpoint).digest("hex").slice(0, 16);
  const cache = sourceCache || createSourceCache({
    namespace: "place-resolver-nominatim-v14",
    ttlMs: cacheTtlMs,
    dir: cacheDir,
    now,
  });
  // Per-instance provider state: a single global rate gate plus a bounded FIFO.
  // The cache coalesces identical misses before they reach this queue.
  let nextSlot = 0;
  let cooldownUntil = 0;
  const refusal = createRefusalPause(now);
  let queueActive = false;
  const requestQueue = [];

  // fetchAndMap distinguishes provider SUCCESS from FAILURE so the caller only
  // caches successes. A successful 200 (including a legitimate empty array) is
  // cacheable; any http-non-ok / network / timeout / parse / malformed failure is
  // NOT cacheable (so a transient blip never poison-caches `[]` for the TTL).
  // The public contract still returns `candidates[]` and fails closed.
  async function fetchJsonQueued(buildUrl, requestTimeoutMs = timeoutMs) {
    if (typeof fetcher !== "function" || refusal.active()) return { ok: false, data: null };

    // Global rate gate: distinct queries are serialized so a provider cooldown
    // learned from one response also protects queries that were already queued.
    const current = now();
    const start = Math.max(current, nextSlot, cooldownUntil);
    nextSlot = start + minIntervalMs;
    const execute = async (sharedTurn = null) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
      try {
        const url = buildUrl();
        let pendingResponse;
        try {
          pendingResponse = fetcher(url.toString(), {
            signal: controller.signal,
            headers: { "User-Agent": userAgent, Accept: "application/json" },
          });
        } finally {
          // Account for pauses between admission and invocation. The timestamp
          // after fetch starts is conservative even if this process was delayed.
          const dispatchedAt = now();
          nextSlot = Math.max(nextSlot, dispatchedAt + minIntervalMs);
          if (sharedTurn) sharedTurn.noteStarted(dispatchedAt);
        }
        const response = await pendingResponse;
        refusal.note(response);
        if (!response || !response.ok) {
          const cooldownMs = providerCooldownMs(
            response,
            now(),
            clampInt(fallbackProviderCooldownMs, 0, MAX_PROVIDER_COOLDOWN_MS, DEFAULT_PROVIDER_COOLDOWN_MS),
            clampInt(maxProviderCooldownMs, 0, MAX_PROVIDER_COOLDOWN_MS, MAX_PROVIDER_COOLDOWN_MS),
          );
          if (cooldownMs > 0) {
            cooldownUntil = Math.max(cooldownUntil, now() + cooldownMs);
            if (sharedTurn) sharedTurn.noteCooldown(cooldownUntil);
          }
          return { ok: false, data: null };
        }
        return { ok: true, data: await response.json() };
      } catch (_error) {
        return { ok: false, data: null };
      } finally {
        clearTimeout(timer);
      }
    };
    if (sharedGate) {
      try {
        return await sharedGate.run(execute, { earliest: start });
      } catch (_error) {
        // Unconfirmed shared state or an occupied lock must never bypass the gate.
        return { ok: false, data: null };
      }
    }
    const wait = start - now();
    if (wait > 0) await sleep(wait);
    return execute();
  }

  function mapSearchRows(rows) {
    // Both language pages must meet the same evidence contract before mapping.
    const coordinateValue = value => (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
    return rows.filter(row => row && typeof row === 'object' && !Array.isArray(row) &&
      coordinateValue(row.lat) && coordinateValue(row.lon) &&
      Math.abs(Number(row.lat)) <= 90 && Math.abs(Number(row.lon)) <= 180)
      .map(toRawCandidate).filter(candidate => typeof candidate?.label === 'string' && candidate.label.trim() !== '');
  }

  async function fetchAndMapQueued(query, context) {
    const startedAt = now();
    let providerUrl;
    const result = await fetchJsonQueued(() => {
      const url = new URL(endpoint);
      url.searchParams.set("q", query);
      url.searchParams.set("format", "jsonv2");
      // A compact allowlisted subset becomes trusted server-side place context
      // for source-family discovery. The raw address never leaves this module.
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("namedetails", "1");
      // The outline, to within some thirty metres: a quarter is not a rectangle.
      url.searchParams.set("polygon_geojson", "1");
      url.searchParams.set("polygon_threshold", "0.0003");
      if (context.language) url.searchParams.set("accept-language", context.language);
      if (context.near) {
        const latDelta = PLACE_BIAS_KM / 111.32;
        const lngDelta = latDelta / Math.max(0.05, Math.cos(context.near.lat * Math.PI / 180));
        url.searchParams.set("viewbox", [Math.max(-180, context.near.lng - lngDelta), Math.min(90, context.near.lat + latDelta), Math.min(180, context.near.lng + lngDelta), Math.max(-90, context.near.lat - latDelta)].join(","));
      }
      url.searchParams.set("limit", String(clampedLimit));
      providerUrl = url;
      return url;
    });
    if (!result.ok || !Array.isArray(result.data)) return { ok: false, candidates: [] };
    // Malformed rows are not evidence of absence (nor coordinates at zero).
    const raw = mapSearchRows(result.data);
    const validRows = raw.length === result.data.length;
    let classified = classifyConfidences(raw, query, context);
    // UI language can translate administrative names while the qualified query
    // contains native names. One native-language read may corroborate aliases,
    // but only for the exact same provider identity and nearby coordinates.
    // It shares the original time/rate budget and never changes the query.
    const namedQuery = String(query).split(',').map(normalizeNameForMatch).filter(Boolean);
    const qualifierGap = context.language && context.purpose !== 'event_venue' && namedQuery.length > 1 &&
      raw.some(candidate => candidate.osm_ref && candidate.matching_names.some(name => namedQuery.includes(name))) &&
      !raw.some(candidate => matchesGeographicQuery(candidate, query)) &&
      !classified.some(candidate => candidate.confidence === 'medium');
    const remainingMs = timeoutMs - (now() - startedAt) - Math.max(0, nextSlot - now(), cooldownUntil - now());
    if (qualifierGap && remainingMs >= 50) {
      const native = await fetchJsonQueued(() => {
        const url = new URL(providerUrl); url.searchParams.delete('accept-language'); return url;
      }, remainingMs);
      if (!native.ok || !Array.isArray(native.data)) {
        return { ok: false, candidates: classified.map(finalizeCandidate) };
      }
      const nativeRows = mapSearchRows(native.data);
      if (nativeRows.length !== native.data.length) {
        return { ok: false, candidates: classified.map(finalizeCandidate) };
      }
      for (const candidate of raw) {
        const aliases = nativeRows.find(other => other.osm_ref === candidate.osm_ref &&
          candidate.admin_context?.country_code &&
          other.admin_context?.country_code === candidate.admin_context.country_code &&
          coordinateDistanceKm(other, candidate) <= 0.15);
        if (aliases) candidate.admin_names = [...new Set([...candidate.admin_names, ...aliases.admin_names])];
      }
      classified = classifyConfidences(raw, query, context);
    }
    const province = provinceAlone(classified, query, context);
    const left = timeoutMs - (now() - startedAt) - Math.max(0, nextSlot - now(), cooldownUntil - now());
    if (province && left >= 50) {
      const towns = await fetchJsonQueued(() => {
        const url = new URL(providerUrl); url.searchParams.set("featureType", "city"); return url;
      }, left);
      // The province is an answer on its own. It is only not kept for later.
      if (!towns.ok || !Array.isArray(towns.data)) return { ok: true, passing: true, candidates: classified.map(finalizeCandidate) };
      const town = townOfProvince(mapSearchRows(towns.data), province, query);
      if (town) {
        classified = [{ ...town, confidence: "medium" },
          ...classified.filter(({ osm_ref }) => osm_ref !== town.osm_ref).map((candidate) => ({ ...candidate, confidence: "low" }))];
      }
    }
    return { ok: validRows, candidates: classified.map(finalizeCandidate) };
  }

  async function fetchCoordinateContextQueued(coords, language) {
    const result = await fetchJsonQueued(() => {
      const url = new URL(reverseEndpoint);
      url.searchParams.set("lat", String(coords.lat));
      url.searchParams.set("lon", String(coords.lng));
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("zoom", String(REVERSE_ZOOM));
      if (language) url.searchParams.set("accept-language", language);
      return url;
    }, reverseTimeoutMs);
    if (!result.ok) return { ok: false, context: null };
    const context = toCoordinateContext(result.data);
    return context ? { ok: true, context } : { ok: false, context: null };
  }

  async function fetchRefQueued(parsed, language) {
    const result = await fetchJsonQueued(() => {
      const url = new URL(lookupEndpoint);
      url.searchParams.set("osm_ids", parsed.lookupId);
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("namedetails", "1");
      // The outline, to within some thirty metres: a quarter is not a rectangle.
      url.searchParams.set("polygon_geojson", "1");
      url.searchParams.set("polygon_threshold", "0.0003");
      if (language) url.searchParams.set("accept-language", language);
      return url;
    });
    if (!result.ok || !Array.isArray(result.data)) return { ok: false };
    // Invalid provider rows are not evidence of absence. In particular, never
    // let Number(null), Number('') or a boolean invent a coordinate at zero.
    const coordinateValue = value => (typeof value === "number" && Number.isFinite(value)) ||
      (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
    const candidates = [];
    for (const row of result.data) {
      if (!row || typeof row !== "object" || Array.isArray(row) ||
          !["node", "way", "relation"].includes(row.osm_type) ||
          !/^[1-9]\d{0,11}$/.test(String(row.osm_id)) ||
          !coordinateValue(row.lat) || !coordinateValue(row.lon)) return { ok: false };
      const candidate = toRawCandidate(row);
      if (!candidate) return { ok: false };
      candidates.push(candidate);
    }
    // Exact type and id before anything else: no dedupe, classification or
    // dominance logic may swap the identity the link named.
    const raw = candidates.find(candidate => candidate.osm_ref === parsed.osmRef);
    if (!raw) return { ok: true, outcome: "not_found" };
    if (!isLinkablePlace(raw)) return { ok: true, outcome: "unsupported" };
    // Exact by construction, but never above the resolver's automatic ceiling.
    return { ok: true, outcome: "resolved", candidate: finalizeCandidate({ ...raw, confidence: "medium" }) };
  }

  async function fetchOutlineQueued(parsed, threshold) {
    const result = await fetchJsonQueued(() => {
      const url = new URL(lookupEndpoint);
      for (const [key, value] of Object.entries({ osm_ids: parsed.lookupId, format: "jsonv2", polygon_geojson: "1", polygon_threshold: threshold })) url.searchParams.set(key, value);
      return url;
    });
    if (!result.ok || !Array.isArray(result.data)) return { ok: false };
    const shape = result.data.find((row) => `${row?.osm_type}/${row?.osm_id}` === parsed.osmRef)?.geojson;
    const polygons = shape?.type === "Polygon" ? [shape.coordinates] : shape?.type === "MultiPolygon" ? shape.coordinates : [];
    // A place without an area is an answer too: nothing lies inside it.
    const rings = (Array.isArray(polygons) ? polygons : []).flat().filter((ring) => Array.isArray(ring) && ring.length >= 4 &&
      ring.every((point) => Array.isArray(point) && isValidCoordinate(point[1], point[0])));
    return { ok: true, rings };
  }

  // Places as the map holds them (tags, position, identity), for a place the
  // reader names. Unlike the anchor paths above this grades nothing: the
  // caller decides what is a place to visit and how far the day reaches.
  async function fetchObjectsQueued(baseEndpoint, params) {
    const result = await fetchJsonQueued(() => {
      const url = new URL(baseEndpoint);
      for (const [key, value] of Object.entries({ ...params, format: "jsonv2", extratags: "1", namedetails: "1" })) {
        url.searchParams.set(key, value);
      }
      return url;
    });
    if (!result.ok || !Array.isArray(result.data)) return { ok: false };
    return { ok: true, objects: result.data.flatMap(row => {
      const [object] = mapLookupObjects([row]);
      const lat = parseFloat(row?.lat);
      const lon = parseFloat(row?.lon);
      return object && isValidCoordinate(lat, lon) ? [{ ...object, lat, lon }] : [];
    }) };
  }

  async function objectsFor(key, baseEndpoint, params) {
    const result = await cache.get(key, () => enqueueProviderTask(() => fetchObjectsQueued(baseEndpoint, params)),
      { shouldStore: (value) => value && value.ok === true });
    return result?.ok ? { status: "ok", objects: clone(result.objects) } : { status: "unavailable", objects: [] };
  }

  async function drainQueue() {
    if (queueActive) return;
    queueActive = true;
    try {
      while (requestQueue.length) {
        const entry = requestQueue.shift();
        let result;
        try {
          result = await entry.task();
        } catch (_error) {
          result = { ok: false, candidates: [] };
        }
        entry.resolve(result);
      }
    } finally {
      queueActive = false;
      // A producer may enqueue between the final length check and this finally.
      if (requestQueue.length) void drainQueue();
    }
  }

  function enqueueProviderTask(task) {
    const pendingCount = requestQueue.length + (queueActive ? 1 : 0);
    if (pendingCount >= clampedMaxPending) {
      return Promise.resolve({ ok: false, candidates: [] });
    }
    return new Promise((resolve) => {
      requestQueue.push({ task, resolve });
      void drainQueue();
    });
  }

  async function resolvePlace(rawQuery, options = {}) {
    return (await resolvePlace.resolveWithStatus(rawQuery, options)).candidates;
  }

  resolvePlace.resolveWithStatus = async function(rawQuery, options = {}) {
    const query = normalizeQuery(rawQuery);
    if (!query) return { status: 'ok', candidates: [] };
    // An invalid configured endpoint fails closed without ever calling fetch.
    if (!endpointValid) return { status: 'unavailable', candidates: [] };
    const context = { language: normalizeLanguage(options.language), near: normalizeBias(options.near), purpose: options.purpose === "event_venue" ? "event_venue" : "place" };
    const queryIdentity = createHash("sha256").update(JSON.stringify([query.toLowerCase(), context.language, context.near, context.purpose])).digest("hex");
    // v11: bypass verdicts that took the province for its city.
    const key = `v11:${endpointIdentity}:${queryIdentity}`;
    const result = await cache.get(
      key,
      () => enqueueProviderTask(() => fetchAndMapQueued(query, context)),
      { shouldStore: (value) => value && value.ok === true && value.passing !== true },
    );
    return clone(fromProviderResult(result));
  };

  resolvePlace.resolveCoordinates = async function resolveCoordinates(rawCoordinates, context = {}) {
    const lat = Number(rawCoordinates?.lat);
    const lng = Number(rawCoordinates?.lng);
    if (!isValidCoordinate(lat, lng) || !reverseEndpointValid || typeof fetcher !== "function") return null;
    const language = normalizeLanguage(context.language);
    const coordinateIdentity = createHash("sha256")
      .update(`${lat.toFixed(5)},${lng.toFixed(5)}:${language || "default"}`)
      .digest("hex");
    const key = `reverse-v1:${reverseEndpointIdentity}:${coordinateIdentity}`;
    const result = await cache.get(
      key,
      () => enqueueProviderTask(() => fetchCoordinateContextQueued({ lat, lng }, language)),
      { shouldStore: (value) => value && value.ok === true },
    );
    return clone(result?.context || null);
  };

  // Exact OSM identity → the provider's own record, named in the reader's
  // language. The caller supplies only an id; coordinates, names and bounds
  // come from the provider. A failed read ("unavailable") and an identity the
  // provider no longer has ("not_found") stay distinct.
  resolvePlace.lookupRef = async function lookupRef(rawRef, context = {}) {
    const parsed = parsePlaceRef(rawRef);
    if (!parsed) return { status: "invalid" };
    if (!lookupEndpointValid || typeof fetcher !== "function") return { status: "unavailable" };
    const language = normalizeLanguage(context.language);
    // v4: a town is called by its everyday name, not its office's.
    const key = `lookup-v4:${lookupEndpointIdentity}:${parsed.lookupId}:${language || "default"}`;
    const result = await cache.get(
      key,
      () => enqueueProviderTask(() => fetchRefQueued(parsed, language)),
      { shouldStore: (value) => value && value.ok === true },
    );
    if (!result?.ok) return { status: "unavailable" };
    return result.outcome === "resolved" ? { status: "resolved", candidate: clone(result.candidate) } : { status: result.outcome };
  };

  // The edge of an area as the map draws it, sea and holes included: every ring
  // as [lng, lat] points, for telling what lies inside. `detailKm` is how far
  // the drawn line may stray; a country needs no more than a village's width.
  resolvePlace.lookupOutline = async function lookupOutline(rawRef, { detailKm = 0.1 } = {}) {
    const parsed = parsePlaceRef(rawRef);
    if (!parsed) return { status: "invalid", rings: [] };
    if (!lookupEndpointValid || typeof fetcher !== "function") return { status: "unavailable", rings: [] };
    const threshold = String(Number((Math.min(2, Math.max(0.05, detailKm)) / 111.32).toPrecision(1)));
    const result = await cache.get(
      `outline-v1:${lookupEndpointIdentity}:${parsed.lookupId}:${threshold}`,
      () => enqueueProviderTask(() => fetchOutlineQueued(parsed, threshold)),
      { shouldStore: (value) => value && value.ok === true },
    );
    return result?.ok ? { status: "ok", rings: result.rings } : { status: "unavailable", rings: [] };
  };

  // The objects behind a handful of references, in one read. An object the map
  // no longer has is simply not among them.
  resolvePlace.lookupObjects = async function lookupObjects(refs) {
    const ids = [...new Set((Array.isArray(refs) ? refs : []).map(ref => parsePlaceRef(ref)?.lookupId))].sort();
    if (!ids.length || ids.length > MAX_LIMIT || ids.includes(undefined)) return { status: "invalid", objects: [] };
    if (!lookupEndpointValid || typeof fetcher !== "function") return { status: "unavailable", objects: [] };
    return objectsFor(`objects-v2:${lookupEndpointIdentity}:${ids.join(",")}`, lookupEndpoint, { osm_ids: ids.join(",") });
  };

  // Places by name inside a box around a point. `bounded` keeps the answer to
  // the day's own area; one submitted search is one request.
  resolvePlace.searchObjects = async function searchObjects(rawQuery, { near, radiusKm } = {}) {
    const query = normalizeQuery(rawQuery);
    const point = normalizeBias(near);
    if (!query || !point || !(radiusKm > 0)) return { status: "invalid", objects: [] };
    if (!endpointValid || typeof fetcher !== "function") return { status: "unavailable", objects: [] };
    // The centre is rounded to about a kilometre, so the box is that much wider.
    const latDelta = (radiusKm + 1) / 111.32;
    const lngDelta = latDelta / Math.max(0.05, Math.cos(point.lat * Math.PI / 180));
    const viewbox = [Math.max(-180, point.lng - lngDelta), Math.min(90, point.lat + latDelta),
      Math.min(180, point.lng + lngDelta), Math.max(-90, point.lat - latDelta)].map(value => value.toFixed(4)).join(",");
    const identity = createHash("sha256").update(JSON.stringify([query.toLowerCase(), viewbox])).digest("hex");
    return objectsFor(`named-v2:${endpointIdentity}:${identity}`, endpoint,
      { q: query, viewbox, bounded: "1", limit: String(MAX_NAMED_RESULTS) });
  };

  return resolvePlace;
}

/**
 * Env-gated default factory (mirrors resolveDefaultOpenDataLoader). Returns null
 * unless the deploy opts in via PARRANDA_PLACE_RESOLVER. The Wikidata fallback
 * has its own PARRANDA_WIKIDATA_PLACE_RESOLVER gate. `overrides` is a small test
 * seam (e.g. inject deterministic provider functions).
 */
function resolveDefaultPlaceResolver(env = process.env, overrides = {}) {
  const flag = String((env && env.PARRANDA_PLACE_RESOLVER) ?? "").trim().toLowerCase();
  if (!["enabled", "1", "true"].includes(flag)) return null;
  const userAgent =
    (env && typeof env.PARRANDA_PLACE_RESOLVER_USER_AGENT === "string" && env.PARRANDA_PLACE_RESOLVER_USER_AGENT.trim()) ||
    DEFAULT_USER_AGENT;
  const endpoint =
    (env && typeof env.PARRANDA_PLACE_RESOLVER_ENDPOINT === "string" && env.PARRANDA_PLACE_RESOLVER_ENDPOINT.trim()) ||
    NOMINATIM_ENDPOINT;
  const reverseEndpoint =
    (env && typeof env.PARRANDA_PLACE_REVERSE_ENDPOINT === "string" && env.PARRANDA_PLACE_REVERSE_ENDPOINT.trim()) ||
    NOMINATIM_REVERSE_ENDPOINT;
  const lookupEndpoint =
    (env && typeof env.PARRANDA_PLACE_LOOKUP_ENDPOINT === "string" && env.PARRANDA_PLACE_LOOKUP_ENDPOINT.trim()) ||
    NOMINATIM_LOOKUP_ENDPOINT;
  const timeoutMs = clampInt(env && env.PARRANDA_PLACE_RESOLVER_TIMEOUT_MS, 50, 30000, DEFAULT_TIMEOUT_MS);
  const reverseTimeoutMs = clampInt(
    env && env.PARRANDA_PLACE_REVERSE_TIMEOUT_MS,
    50,
    10000,
    DEFAULT_REVERSE_TIMEOUT_MS,
  );
  const cacheTtlMs = clampInt(
    env && env.PARRANDA_PLACE_RESOLVER_CACHE_TTL_MS,
    0,
    7 * 24 * 60 * 60 * 1000,
    DEFAULT_CACHE_TTL_MS,
  );
  const maxPendingRequests = clampInt(
    env && env.PARRANDA_PLACE_RESOLVER_MAX_PENDING_REQUESTS,
    1,
    MAX_PENDING_REQUESTS,
    DEFAULT_MAX_PENDING_REQUESTS,
  );
  const {
    fallbackResolver: injectedFallbackResolver,
    wikidataFetcher,
    wikidataEndpoint,
    wikidataLanguages,
    ...nominatimOverrides
  } = overrides;
  const primaryResolver = withKnownTowns(createNominatimPlaceResolver({
    userAgent,
    endpoint,
    reverseEndpoint,
    lookupEndpoint,
    timeoutMs,
    reverseTimeoutMs,
    cacheTtlMs,
    cacheDir: env && env.PARRANDA_CACHE_DIR,
    sharedGateDir: (env && env.PARRANDA_CACHE_DIR) || null,
    maxPendingRequests,
    ...nominatimOverrides,
  }));
  const fallbackFlag = String((env && env.PARRANDA_WIKIDATA_PLACE_RESOLVER) ?? "").trim().toLowerCase();
  if (!["enabled", "1", "true"].includes(fallbackFlag)) return primaryResolver;
  const configuredLanguages = wikidataLanguages || String(
    (env && env.PARRANDA_PLACE_RESOLVER_LANGS) || "en,sv",
  ).split(",");
  const fallbackResolver = typeof injectedFallbackResolver === "function"
    ? injectedFallbackResolver
    : createWikidataPlaceResolver({
        fetcher: wikidataFetcher,
        endpoint: wikidataEndpoint,
        userAgent,
        timeoutMs: clampInt(
          env && env.PARRANDA_WIKIDATA_PLACE_RESOLVER_TIMEOUT_MS,
          50,
          30000,
          DEFAULT_TIMEOUT_MS,
        ),
        languages: configuredLanguages,
        cacheDir: env && env.PARRANDA_CACHE_DIR,
      });
  return composePlaceResolvers(primaryResolver, fallbackResolver);
}

function composePlaceResolvers(primaryResolver, fallbackResolver) {
  if (typeof primaryResolver !== "function") return typeof fallbackResolver === "function" ? fallbackResolver : null;
  if (typeof fallbackResolver !== "function") return primaryResolver;
  const resolveAcrossSources = async function resolveAcrossSources(query, context = {}) {
    return (await resolveAcrossSources.resolveWithStatus(query, context)).candidates;
  };
  resolveAcrossSources.resolveWithStatus = async (query, context = {}) => {
    const primary = await resolveWithStatus(primaryResolver, query, context);
    // Strong primary sets include deliberate ambiguity; fallback cannot choose.
    if (primary.candidates.some(hasAnchorConfidence)) return primary;
    const fallback = await resolveWithStatus(fallbackResolver, query, context);
    if (fallback.candidates.some(hasAnchorConfidence)) return { status: 'ok', candidates: fallback.candidates };
    return {
      status: primary.status === 'ok' && fallback.status === 'ok' ? 'ok' : 'unavailable',
      candidates: primary.candidates.length ? primary.candidates : fallback.candidates,
    };
  };
  if (typeof primaryResolver.resolveCoordinates === "function") {
    resolveAcrossSources.resolveCoordinates = (...args) => primaryResolver.resolveCoordinates(...args);
  }
  for (const method of ["lookupRef", "lookupOutline", "lookupObjects", "searchObjects"]) {
    if (typeof primaryResolver[method] === "function") resolveAcrossSources[method] = (...args) => primaryResolver[method](...args);
  }
  if (typeof primaryResolver.lookupRef === "function" && typeof fallbackResolver.lookupRef === "function") {
    resolveAcrossSources.lookupRef = async (...args) => {
      const primary = await primaryResolver.lookupRef(...args);
      return primary?.status === "unavailable" ? fallbackResolver.lookupRef(...args) : primary;
    };
  }
  return resolveAcrossSources;
}

// The same service's identity lookup for other readers in this app: one queue,
// one cooldown, the configured endpoint. Null without a shared queue; a call
// that would wait longer than a few seconds is given up instead.
function createSharedMapLookup({ env = {}, fetcher = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  timeoutMs = 4000, maxWaitMs = 3000 } = {}) {
  const dir = env?.PARRANDA_CACHE_DIR;
  if (!dir || typeof fetcher !== "function") return null;
  const endpoint = String(env.PARRANDA_PLACE_LOOKUP_ENDPOINT || "").trim() || NOMINATIM_LOOKUP_ENDPOINT;
  const userAgent = String(env.PARRANDA_PLACE_RESOLVER_USER_AGENT || "").trim() || DEFAULT_USER_AGENT;
  const gate = createSharedRateGate({ dir, name: "nominatim", intervalMs: DEFAULT_MIN_INTERVAL_MS, maxLockWaitMs: maxWaitMs,
    sleep: ms => ms > maxWaitMs ? Promise.reject(new Error("shared_rate_gate_busy")) : new Promise(resolve => setTimeout(resolve, ms)) });
  const refusal = createRefusalPause(() => Date.now());
  return async (ids, { signal } = {}) => refusal.active() ? null : gate.run(async turn => {
    if (signal?.aborted) return null;
    const url = `${endpoint}?${new URLSearchParams({ format: "jsonv2", extratags: "1", namedetails: "1", osm_ids: ids.join(",") })}`;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      turn.noteStarted(Date.now());
      const response = await fetcher(url, { headers: { "User-Agent": userAgent, Accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      refusal.note(response);
      if (response?.ok === true) return await response.json();
      const cooldown = providerCooldownMs(response, Date.now(), DEFAULT_PROVIDER_COOLDOWN_MS, MAX_PROVIDER_COOLDOWN_MS);
      if (cooldown > 0) turn.noteCooldown(Date.now() + cooldown);
      return null;
    } catch { return null; }
  });
}

function hasAnchorConfidence(candidate) {
  return ["high", "medium"].includes(String(candidate?.confidence || "").toLowerCase());
}

module.exports = {
  createNominatimPlaceResolver,
  composePlaceResolvers,
  createSharedMapLookup,
  resolveDefaultPlaceResolver,
  DEFAULT_USER_AGENT,
  DEFAULT_MAX_PENDING_REQUESTS,
};
