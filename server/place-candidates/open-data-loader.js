/**
 * Real open-data loader seam for Agnostic Blitz (#237).
 *
 * Returns an async loader `({lat,lng}) → records[]` that fetches credible open
 * records (OSM via Overpass; corroborated with Wikidata when tagged) and maps
 * them into the same record shape the #234 external-open-provider already
 * understands. The loader plugs into the existing trusted helper channel
 * (helpers.external_provider.dataset) — no new pipeline, no public injection.
 *
 * Hard product stances baked in:
 *   - NO network in tests: `fetcher` is injectable; default falls back to the
 *     runtime's global fetch. Tests inject a deterministic one.
 *   - Bounded by construction: small radius, hard result limit, AbortController
 *     timeout. No unbounded scraping.
 *   - Fail closed on every error path (network, non-200, parse, timeout,
 *     malformed payload) — return `[]`, never throw, never hallucinate.
 *   - Source honesty: each record carries OSM as a `map` source; when the OSM
 *     element ALSO carries a `wikidata` tag, a SECOND source (`open_knowledge`)
 *     is emitted so the reducer sees real provenance diversity. Without it, a
 *     single-family record stays low and is gated out by the existing shared
 *     gates by default. The explicit agnostic route-output experiment may admit
 *     those attribution-bearing geocoded records through its own seam, but only
 *     with visible gate diagnostics and capped calibration; default Planner,
 *     Blitz, Pulse, and nearby surfaces stay on the safer shared gates.
 *   - No app-owned copy of external text: only attribution-bearing source refs.
 *
 * What this is NOT: Google/Tripadvisor/Facebook/social/review scraping; a
 * persisted clone of any restricted source; an entity-resolution/dedupe
 * service. Those are deliberate next-step boundaries.
 */

const { createSourceCache } = require("./source-cache");
const { createBackgroundSource, SOURCE_COMPLETION, SOURCE_SNAPSHOT, SOURCE_PENDING } = require("./background-source");
const { createWikidataSource, WIKIDATA_CACHE_NAMESPACE } = require("./wikidata-source");
const { createPlaceSignificanceSource, createCachedPlaceSignificanceSource, SIGNIFICANCE_CACHE_NAMESPACE } = require("./place-significance");
const { createOsmGraphSource, OSM_GRAPH_CACHE_NAMESPACE } = require("./osm-graph-source");
const { osmTable } = require("./table-character");
const { osmVisitFacts } = require("./visit-facts");
const { createWikidataAttestingCache, createOsmAttestingCache, attestPublicPlaceRecords, MAX_CONTEXT_RECORDS } = require('./source-url-evidence');
const { normalizeSourceNameAliases } = require("./source-name-aliases");
const { osmReadableNames } = require("../../shared/readable-name.mjs");
const { createOvertureSource } = require("./overture-source");
const { createOvertureSampleCache } = require('./overture-sample-cache');
const {
  createCachedVisitSwedenNapiSource,
  createVisitSwedenNapiSource,
} = require("./visit-sweden-napi-source");
const { normalizeOpeningHours, evaluateOpeningHoursForWindow } = require("./opening-hours");
const { normalizeUserIntents, matchCandidateToIntent, STABLE_PLACE_INTEREST_ROLES,
  exactInterestRepresentatives } = require("../candidates/intent-vocabulary");
const { isCafe } = require('../planner/mealtimes');
const { normalizePlaceDetails } = require("./place-details");
const { NIGHT_MARKET_TYPE, bestNightMarkets, isNightMarket, nightMarketKind } = require("./night-market");
const { createOsmExtractStore } = require("./osm-extract-store");
const {
  sanitizeTrustedSpatialScope,
  deriveSecondaryAnchors,
  allowsRegionalClusterSelection,
  spatialScopeCacheKey,
} = require("./spatial-scope");
const {
  TYPE_CATEGORY,
  MIN_CAPACITY_SPAN_IMPROVEMENT_KM,
  DEFAULT_WALKING_REACH_KM,
  budgetAwareRadiusKm,
  dayCapacityProfile,
  interleaveAcrossWalkingReach,
  normalizeWalkingTargetBand,
  preserveCapacityFrontier,
  walkingReachRing,
} = require("./day-capacity");

// How widely a place is written about changes over years, not hours.
const SIGNIFICANCE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter";
// Mirror failover is a MECHANISM, not a free fix. The loader can try several
// Overpass endpoints in order, failing over on a transport/parse error (never on
// a genuine empty 200). But the DEFAULT is primary-only on purpose: measured live,
// the public fallback mirrors (kumi.systems, private.coffee) take 60-77 s for a
// trivial query — far beyond any route timeout, so defaulting to them would only
// add latency on the sad path for zero rescue. The real cold-loader robustness
// lever is the persistent disk cache (one slow load per place, then cached) + a
// faster/self-hosted Overpass. A deploy that runs such mirrors lists them via
// PARRANDA_OVERPASS_ENDPOINTS to get HA failover.
//
// Measured correction: when overpass-api.de became unreachable from the
// operator's network (an IP ban was suspected, not proven for every host), the
// disk cache did NOT carry a cold place — a cold cache plus a dead primary lost
// the request outright. What actually kept days alive was a second SOURCE
// (Overture), not a second Overpass mirror. Cross-source rescue is therefore
// the primary robustness lever here; see composeOpenDataLoaders.
const DEFAULT_OVERPASS_FALLBACKS = [];
const MAX_QUEUED_ASKS = 4;
const IDLE_MOMENT_MS = 50;
// Overpass (like Nominatim, see place-resolver.js) rejects requests without an
// identifying User-Agent with HTTP 406 — without this header every live call
// fails closed and the loader silently returns [].
const DEFAULT_USER_AGENT = "Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)";
// The aperture a day is collected from when the caller gives no walking budget;
// longer budgets widen it (budgetAwareRadiusKm, shared with the Overture
// directory sample in day-capacity.js).
const DEFAULT_RADIUS_KM = DEFAULT_WALKING_REACH_KM;
const DEFAULT_LIMIT = 25;
// The bounded plan: how many raw elements to ask Overpass for before balancing
// down to the final limit. Wider than the limit so scarce categories survive a
// dense centre; still small and bounded (one query). Each group prints its
// share in ascending OSM id, so in a dense centre this is an AGE cut: the
// ranker sees the ~19 oldest-mapped places per category. Live Overpass,
// walking-budget requests and places no local extract covers keep it (see
// `wholeDiscFor`).
const OVERPASS_FETCH_CAP = 150;
// The whole-disc plan ("Lokalt först 1"): every mapped place inside the disc
// reaches the unchanged client-side ranker, so the disc radius (at most
// MAX_RADIUS_KM) bounds the answer, not a count. Only a local extract answers
// it: the same plan sent to public Overpass timed out server-side in Kraków
// at 3 km (Dec 2026), and the walking-budget capacity frontier is quadratic in
// the ranked disc. This is a safety ceiling only, independent of the limit and
// well above every measured group (largest: Paris food, 11,610 inside 5 km).
// A group that reaches it is reported as `source_cut`; never a silent age cut.
const OSM_GROUP_ELEMENT_CEILING = 15000;
// How many distinct source cuts one loader remembers having reported.
const REPORTED_SOURCE_CUTS = 256;
// Keep the client deadline above the bounded server-side query budget. A
// shorter client deadline turns a valid cold response into fake "no data"
// before Overpass has exhausted the budget we explicitly gave it.
const OVERPASS_QUERY_TIMEOUT_SECONDS = 25;
const DEFAULT_TIMEOUT_MS = 30000;
// Overpass bans an IP automatically when it keeps querying after a 429/406 or
// runs too many queries at once (2 slots per IP on overpass-api.de; measured
// 2026-10-10 as a TCP-level "connection refused" for our whole network while
// the service answered everyone else). These are that service's own signals,
// so the loader obeys them per endpoint instead of letting every request retry.
const OVERPASS_MAX_CONCURRENT_QUERIES = 1;
const OVERPASS_RATE_LIMIT_BACKOFF_MS = 60 * 1000;
const OVERPASS_RATE_LIMIT_BACKOFF_CAP_MS = 30 * 60 * 1000;
const OVERPASS_REJECTED_PAUSE_MS = 6 * 60 * 60 * 1000;
const OVERPASS_UNREACHABLE_PAUSE_MS = 5 * 60 * 1000;
// Stable map/place facts can safely bridge a short provider outage, but stale
// data must stay bounded and visible in source/readiness metadata.
const DEFAULT_STALE_IF_ERROR_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RADIUS_KM = 5.0;
const MAX_LIMIT = 100;
// Adaptive aperture expansion. The first query stays cheap and local. A single
// wider query is allowed when supply is sparse or misses a requested intent;
// its 3/5 km target is response-driven and generic (never place-specific).
const EXPANSION_RADIUS_KM = 3.0;
const REGIONAL_EXPANSION_RADIUS_KM = 5.0;
const MISSING_KIND_RADII_KM = [2, MAX_RADIUS_KM]; // see readMissingKinds
const THIN_RECORD_COUNT = 12; // < ~half the default limit → thin
const THIN_CATEGORY_COUNT = 3; // fewer distinct place types than a real day needs
const SEVERELY_THIN_RECORD_COUNT = 5;
const REGIONAL_CLUSTER_RADIUS_KM = 3;
// How long a varied directory reservoir (Overture) waits for the live primary
// before the day is composed without that live answer. A healthy Overpass
// answer — a cache hit is immediate — must merge with the directory: it
// carries the walking-budget aperture and the second provenance family that
// corroborates directory rows. A primary still outstanding at this bound keeps
// warming its own cache, and the day keeps the best map evidence this anchor
// already holds (see `composeOpenDataLoaders`). This is a latency ceiling for
// the slow/outage path, not a measured Overpass percentile.
const DIRECTORY_PRIMARY_WAIT_MS = 10000;
// At a place whose map primary left a composition at that bound unanswered,
// the directory gives it this short grace instead, for a bounded pause (see
// composeOpenDataLoaders). A cache hit, a coalesced in-flight answer or an
// approved stale fallback arrives well within it.
const SILENT_PRIMARY_GRACE_MS = 1000;
const SILENT_PRIMARY_PAUSE_MS = 5 * 60 * 1000;
const SILENT_PRIMARY_MAX_PLACES = 512;
// Process-private marker: a cache-only primary read found no entry at all, as
// opposed to a cached (possibly genuinely empty) Overpass answer.
const PRIMARY_CACHE_MISS = Symbol("primaryCacheMiss");
// How many walking budgets per anchor, mode, intent set and scope the loader
// remembers as neighbours of each other (Kort/Lagom/Lång plus one custom).
const MAX_REMEMBERED_BUDGETS = 4;
// Only source-owned selections can retain a re-selection over their original
// bounded sample. JSON/public inputs cannot supply this process-private seam.
const SOURCE_CORROBORATION_SELECTION = Symbol('sourceCorroborationSelection');
// Retained evidence is source-owned metadata, never a public payload claim.
// Keep the oldest age when several source snapshots contain a fallback.
function fallbackCacheSummary(groups) {
  const summaries = groups.map(rows => rows?.loader_metadata?.cache)
    .filter(cache => cache?.served_stale === true);
  return summaries.sort((a, b) => (b.stale_age_seconds || 0) - (a.stale_age_seconds || 0))[0] || null;
}
// `others`: the groups held beside this one. When the map did not answer, the
// parks an encyclopedia knows still say that the area has real ones.
function retainCorroboratingRows(rows, primary, others = []) {
  if (typeof rows?.[SOURCE_CORROBORATION_SELECTION] !== 'function') return rows;
  const known = others.flatMap(group => Array.isArray(group) && group !== rows &&
    typeof group[SOURCE_CORROBORATION_SELECTION] !== 'function' ? group : []);
  return rows[SOURCE_CORROBORATION_SELECTION](primary, known);
}

const LOADER_SUPPORTED_INTENTS = new Set([
  "scenic",
  "green",
  "food",
  "coffee",
  "bars",
  "markets",
  "museums",
  "swimming",
  "second_hand",
  ...Object.keys(STABLE_PLACE_INTEREST_ROLES),
]);
const OSM_UNSUPPORTED_INTERESTS = new Set(["brunch", "cheap_eats", "flea_markets", "wine_bars", "cocktail_bars"]);
const OSM_OUTDOOR_INTERESTS = new Set(["viewpoint_places", "waterside", "bathing_places"]);
const OSM_REVISED_INTERESTS = new Set([...OSM_OUTDOOR_INTERESTS, "art_museums", "history_museums"]);

// Small, intent-mapped OSM tag → Parranda type table. Kept conservative so
// every entry maps cleanly into the canonical intent vocabulary. Add lines
// here when adding a new intent — do not branch in the mapping function.
const OSM_TAG_MAP = [
  // scenic — viewpoints are rare in flat city centres, so the scenic role used
  // to go unfilled everywhere (#273). A scenic anchor in any place is also a
  // notable park, public garden, waterfront, or castle. These types are ALREADY
  // recognized as scenic by the shared intent vocabulary (weak_types), so this
  // is purely the loader catching up — zero change to citypack/default scoring.
  // (squares / monuments / attractions need new vocab types → deferred so this
  // PR stays loader-only and changes no shared behaviour.)
  { key: "tourism", value: "viewpoint", type: "viewpoint", tags: ["utsikt"] },
  { key: "leisure", value: "park", type: "park", tags: ["park", "green"] },
  { key: "leisure", value: "nature_reserve", type: "park", tags: ["park", "green"] },
  { key: "leisure", value: "garden", type: "garden", tags: ["garden", "green"] },
  { key: "leisure", value: "marina", type: "promenade", tags: ["waterfront", "coast"] },
  { key: "man_made", value: "pier", type: "promenade", tags: ["waterfront", "coast"] },
  { key: "historic", value: "castle", type: "castle", tags: ["historic", "landmark"] },
  // swimming / coast
  { key: "natural", value: "beach", type: "beach", tags: ["coast"] },
  { key: "leisure", value: "beach_resort", type: "beach", tags: ["coast"] },
  { key: "leisure", value: "swimming_area", type: "beach", tags: ["coast", "bathing"] },
  { key: "leisure", value: "bathing_place", type: "beach", tags: ["coast", "bathing"] },
  // second hand / vintage (NOT generic retail)
  { key: "shop", value: "second_hand", type: "vintage-shop", tags: ["second_hand"] },
  { key: "shop", value: "antiques", type: "vintage-shop", tags: ["vintage", "antique"] },
  { key: "shop", value: "charity", type: "vintage-shop", tags: ["second_hand", "charity"] },
  { key: "shop", value: "vintage", type: "vintage-shop", tags: ["vintage", "second_hand"] },
  // These shops explicitly sell used clothing/books. The qualifier is part of
  // both acquisition and mapping; a name or an ordinary clothes/books tag is
  // never second-hand evidence. Other used merchandise remains outside scope.
  { key: "shop", value: "clothes", and: { second_hand: "yes" }, type: "vintage-shop", tags: ["second_hand"] },
  { key: "shop", value: "clothes", and: { second_hand: "only" }, type: "vintage-shop", tags: ["second_hand"] },
  { key: "shop", value: "books", and: { second_hand: "yes" }, type: "vintage-shop", tags: ["second_hand"] },
  { key: "shop", value: "books", and: { second_hand: "only" }, type: "vintage-shop", tags: ["second_hand"] },
  // food (restaurant / taverna-style / street food)
  { key: "amenity", value: "restaurant", type: "restaurant", tags: ["mat"] },
  { key: "amenity", value: "fast_food", type: "street-food", tags: ["mat"] },
  // coffee / fika — a café, a dedicated coffee shop, a bakery, and a gelateria
  // are all fika stops. All map to the EXISTING `cafe` type (recognized as fika
  // by the shared vocab), so this is purely broader OSM coverage of a role that
  // already exists — no new vocab, every city benefits identically.
  { key: "amenity", value: "cafe", type: "cafe", tags: ["fika"] },
  { key: "shop", value: "coffee", type: "cafe", tags: ["fika"] },
  { key: "shop", value: "bakery", type: "cafe", tags: ["fika"] },
  { key: "shop", value: "pastry", type: "cafe", tags: ["fika"] },
  { key: "amenity", value: "ice_cream", type: "cafe", tags: ["fika"] },
  // bars / evening (pub & biergarten read as bars, not food)
  { key: "amenity", value: "bar", type: "bar", tags: ["nattliv"] },
  { key: "amenity", value: "pub", type: "bar", tags: ["nattliv"] },
  { key: "amenity", value: "biergarten", type: "bar", tags: ["nattliv", "öl"] },
  // markets
  { key: "amenity", value: "marketplace", type: "market", tags: ["market"] },
  // culture
  { key: "tourism", value: "museum", type: "museum", tags: ["kultur", "museum"] },
  { key: "tourism", value: "gallery", type: "gallery", tags: ["kultur"] },
  { key: "amenity", value: "arts_centre", type: "gallery", tags: ["kultur"] },
];

// Night markets (night-market.js) are found among the map's marketplaces. Where
// one eats in the evening is part of food, so a day with food asks for them too,
// with room of their own: they take none from the other kinds.
const MARKETPLACE = OSM_TAG_MAP.find(({ value }) => value === "marketplace");
const NIGHT_MARKET_INTERESTS = new Set(["food", "markets", "marketplaces", "night_markets"]);
const MARKETPLACES_READ = 80;
const NIGHT_MARKETS_KEPT = 3;
const NIGHT_MARKETS_ASKED_FOR = 12;
const wantsNightMarkets = (intents = []) => intents.some(intent => NIGHT_MARKET_INTERESTS.has(intent));
// A market by day stays out of a day that asked for none.
const asksForMarkets = intents => intents.some(intent => ["markets", "marketplaces", "flea_markets"].includes(intent));
const withoutUnaskedMarkets = (records, intents = []) => (!intents.length || !wantsNightMarkets(intents) || asksForMarkets(intents) ? records
  : records.filter(({ type }) => type !== MARKETPLACE.type));

// These refinements of already admitted categories get their own bounded
// output only when requested. They do not change the underlying mapping.
const OSM_QUERY_QUALIFIERS = [
  { key: "tourism", value: "museum", and: { museum: "art" }, type: "museum" },
  { key: "tourism", value: "museum", and: { museum: "history" }, type: "museum" },
  { key: "natural", value: "beach", and: { swimming: "yes" }, type: "beach" },
];

// Distinct place TYPES in a record set — a proxy for how varied a day can be.
function distinctCategoryCount(records) {
  const cats = new Set();
  for (const r of Array.isArray(records) ? records : []) {
    if (r && r.type) cats.add(r.type);
  }
  return cats.size;
}

function normalizeRequestedIntents(values = [], { osmOnly = false } = {}) {
  const normalized = normalizeUserIntents(Array.isArray(values) ? values : []);
  return normalized.intents.filter(intent => LOADER_SUPPORTED_INTENTS.has(intent) &&
    (!osmOnly || !OSM_UNSUPPORTED_INTERESTS.has(intent))).sort();
}

function supplyProfile(records, requestedIntents = []) {
  const categories = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    const category = TYPE_CATEGORY[record?.type];
    if (category) categories.add(category);
  }
  const requested = [...new Set(requestedIntents)].sort();
  const levels = new Map(
    requested.map((intent) => {
      let level = "none";
      for (const record of Array.isArray(records) ? records : []) {
        const candidateLevel = matchCandidateToIntent(record, intent).level;
        if (candidateLevel === "strong") {
          level = "strong";
          break;
        }
        if (candidateLevel === "weak") level = "weak";
      }
      return [intent, level];
    }),
  );
  const covered = requested.filter((intent) => levels.get(intent) === "strong");
  const partial = requested.filter((intent) => levels.get(intent) === "weak");
  return {
    record_count: Array.isArray(records) ? records.length : 0,
    category_count: categories.size,
    requested_intent_count: requested.length,
    requested_intents_covered: covered,
    requested_intents_partial: partial,
    requested_intents_missing: requested.filter((intent) => levels.get(intent) === "none"),
  };
}

// A first pass is "thin" when it holds too few records OR too few distinct types
// to compose a varied day. An error result is NOT thin (expanding the radius
// won't fix a down mirror). A bounded pass (live Overpass, or a store answer
// under the bounded plan) keeps exactly that rule. A whole-disc pass has read
// everything the disc holds, so it is judged on the pass the day will use,
// never on the raw disc behind it:
// - A focused request whose pass holds enough places matching the focus is a
//   rich, relevant pool. It needs no more category variety (25 cafés for a
//   café day), and a wider disc cannot add to that.
// - An unfocused pass that is varied but holds no culture or nature visit at
//   all has nothing to carry a day beyond eating and drinking. Balancing gives
//   every category on the disc a share, so such a pass means the disc itself
//   lacks them; only then may the existing expansion budget look wider.
// Unknown hours or thin documentation never make a pass thin.
const VISIT_RESERVE_CATEGORIES = new Set(["culture", "scenic"]);
function isThinSupply(records, requestedIntents = []) {
  if (!Array.isArray(records)) return true;
  if (typeof records.loader_status === "string" && records.loader_status.startsWith("error")) return false;
  const thinByVariety = records.length < THIN_RECORD_COUNT || distinctCategoryCount(records) < THIN_CATEGORY_COUNT;
  if (records.loader_whole_disc !== true) return thinByVariety;
  const focus = Array.isArray(requestedIntents) ? requestedIntents : [];
  if (focus.length) {
    const relevant = records.filter(record =>
      focus.some(intent => matchCandidateToIntent(record, intent).level !== "none"));
    return relevant.length >= THIN_RECORD_COUNT ? false : thinByVariety;
  }
  if (thinByVariety) return true;
  return !records.some(record => VISIT_RESERVE_CATEGORIES.has(TYPE_CATEGORY[record?.type]));
}

// A varied day is worth more than a bigger pile of the same type: category
// VARIETY dominates, record count is the tiebreak. So a wider pass with fewer
// records but more distinct types (8 across 3 categories) beats a thin one with
// more records of one type (15 cafés), while a wider pass that adds neither is
// discarded. This is what "richer" means for the expansion.
function supplyScore(records, requestedIntents = []) {
  const profile = supplyProfile(records, requestedIntents);
  return (
    profile.requested_intents_covered.length * 10_000_000 +
    profile.requested_intents_partial.length * 1_000_000 +
    profile.category_count * 1000 +
    profile.record_count
  );
}

function normalizeAvailabilityWindow(value) {
  if (!value || !Number.isInteger(value.weekday) || value.weekday < 0 || value.weekday > 6 ||
      !Number.isFinite(value.startMinute) || !Number.isFinite(value.endMinute) ||
      value.startMinute < 0 || value.endMinute > 1440 || value.endMinute <= value.startMinute) return null;
  return { weekday: value.weekday, ...(typeof value.date === 'string' ? { date: value.date } : {}), startMinute: value.startMinute, endMinute: value.endMinute };
}
function confirmedOpenRecords(records, window) {
  return records.filter(record => evaluateOpeningHoursForWindow(record.opening_hours, window).status === 'available_in_window');
}
function chooseExpansion(first, { baseRadiusKm, requestedIntents, origin = null, walkingTargetBand = null, availabilityWindow = null }) {
  const profile = supplyProfile(first, requestedIntents);
  const capacity = dayCapacityProfile(first, { origin, walkingTargetBand });
  const requestedGap = profile.requested_intents_covered.length < profile.requested_intent_count;
  const capacityGap = capacity.can_support_target === false;
  const window = normalizeAvailabilityWindow(availabilityWindow);
  const openGap = window && requestedIntents.length > 0 &&
    supplyProfile(confirmedOpenRecords(first, window), requestedIntents).requested_intents_covered.length < requestedIntents.length;
  if (openGap && !String(first?.loader_status || '').startsWith('error') && baseRadiusKm < MAX_RADIUS_KM) {
    return { radius_km: REGIONAL_EXPANSION_RADIUS_KM, trigger: 'requested_opening_gap' };
  }
  const thin = isThinSupply(first, requestedIntents);
  if (!thin && !requestedGap && !capacityGap) {
    return null;
  }
  if (typeof first?.loader_status === "string" && first.loader_status.startsWith("error")) return null;
  if (baseRadiusKm >= MAX_RADIUS_KM) return null;

  if (requestedGap && capacityGap) {
    return { radius_km: REGIONAL_EXPANSION_RADIUS_KM, trigger: "requested_intent_and_capacity_gap" };
  }
  if (requestedGap) {
    return { radius_km: REGIONAL_EXPANSION_RADIUS_KM, trigger: "requested_intent_gap" };
  }
  if (profile.record_count < SEVERELY_THIN_RECORD_COUNT) {
    return { radius_km: REGIONAL_EXPANSION_RADIUS_KM, trigger: "severely_sparse_supply" };
  }
  if (thin) {
    return { radius_km: EXPANSION_RADIUS_KM, trigger: "thin_supply" };
  }
  if (capacityGap) {
    return {
      radius_km: capacity.target_km > 6 ? REGIONAL_EXPANSION_RADIUS_KM : EXPANSION_RADIUS_KM,
      trigger: "walking_target_capacity_gap",
    };
  }
  return null;
}

// Rhythm controls discovery breadth, never a requested walking-distance target.
// Focus/availability gaps may still expand Easy; explicit operator radii win.
function rhythmAwareRadiusKm(band, dayRhythm) {
  if (band) return budgetAwareRadiusKm(band);
  return ({ calm: 1.5, balanced: 3, full: MAX_RADIUS_KM, free: MAX_RADIUS_KM })[dayRhythm]
    ?? budgetAwareRadiusKm(null);
}

// Whole-disc reads are synchronous CPU: the store reads tiles and filters the
// whole disc, then the loader maps and balances every element. A burst of cold
// whole-disc loads at different places would otherwise run as one block and
// hold the event loop (timers, cache hits, health checks) for the whole burst.
// Bounded slots: at most `concurrency` whole-disc reads run at once, each one
// starts on a fresh turn of the event loop, at most `maxQueue` wait, and none
// waits longer than `maxWaitMs`. A request that gets no slot is answered with
// the bounded plan (main's question to the same store), served but never
// stored as the place's whole-disc answer. There is no retry.
const WHOLE_DISC_SLOTS = Object.freeze({ concurrency: 1, maxQueue: 8, maxWaitMs: 2000 });
const yieldToEventLoop = () => new Promise(resolve => setImmediate(resolve));

function createWholeDiscSlots({ concurrency, maxQueue, maxWaitMs } = WHOLE_DISC_SLOTS) {
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  const queueLimit = Math.max(0, Math.floor(Number(maxQueue) || 0));
  const waitMs = Math.max(0, Math.floor(Number(maxWaitMs) || 0));
  let active = 0;
  let shed = 0;
  const queue = [];
  let granting = false;
  const grant = () => {
    granting = false;
    while (active < limit && queue.length) {
      const entry = queue.shift();
      clearTimeout(entry.timer);
      active += 1;
      let released = false;
      entry.resolve(() => {
        if (released) return;
        released = true;
        active -= 1;
        schedule();
      });
    }
  };
  // Grants happen on a later turn of the event loop, never synchronously.
  const schedule = () => {
    if (granting) return;
    granting = true;
    setImmediate(grant);
  };
  return {
    acquire() {
      // A grant waits for a later turn of the event loop, so a request about
      // to start is still in the queue: count the slots and the queue together.
      if (active + queue.length >= limit + queueLimit) {
        shed += 1;
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const entry = { resolve, timer: null };
        entry.timer = setTimeout(() => {
          const index = queue.indexOf(entry);
          if (index >= 0) {
            queue.splice(index, 1);
            shed += 1;
            resolve(null);
          }
        }, waitMs);
        if (typeof entry.timer?.unref === "function") entry.timer.unref();
        queue.push(entry);
        schedule();
      });
    },
    view: Object.freeze({ active: () => active, waiting: () => queue.length, shed: () => shed }),
  };
}

function createOpenDataLoader({
  fetcher = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  endpoint = null,
  endpoints = null,
  radiusKm = null,
  limit = DEFAULT_LIMIT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  userAgent = DEFAULT_USER_AGENT,
  cache = null,
  staleIfErrorMs = 0,
  now = () => Date.now(),
  elapsedNow = () => performance.now(),
  // Optional local read path (`osm-extract-store.js`). It answers the same
  // grouped question from a regional extract on disk when it covers the place.
  localSource = null,
  // Answer requests without a walking budget from the whole disc when the
  // local extract covers it (`PARRANDA_OSM_WHOLE_DISC=disabled` turns it off).
  // Live Overpass and walking-budget requests always keep the bounded plan.
  wholeDisc = true,
  // Bounds on concurrent whole-disc reads (see WHOLE_DISC_SLOTS).
  wholeDiscSlots = WHOLE_DISC_SLOTS,
} = {}) {
  if (typeof fetcher !== "function") {
    return null; // honest fail closed: no fetcher → no loader
  }
  // An operator/test that pins a radius keeps it exactly. Otherwise the aperture
  // is derived per request from the walking budget the caller asked for.
  const pinnedRadiusKm = Number.isFinite(radiusKm) ? clamp(radiusKm, 0.1, MAX_RADIUS_KM) : null;
  // Only a store that can say whether it covers a disc answers a whole one.
  const canAnswerWholeDisc = wholeDisc !== false && typeof localSource?.covers === "function";
  const storeCovers = (anchors, radiusM) => {
    try {
      return localSource.covers(anchors, radiusM) === true;
    } catch (_error) {
      return false;
    }
  };
  // Whether a request is answered from the whole disc: the rollback flag is
  // off, the request has no walking budget, and the local extract covers the
  // request's own disc. Its cache key (q4) and every map question it asks
  // follow this one decision, so a key and its plan never disagree. Anything
  // else (no extract, an uncovered place) keeps main's bounded plan and keys.
  // The walking-budget path keeps the bounded plan: its capacity frontier pair
  // search is quadratic in the ranked disc (~30 s of CPU in central Paris)
  // until Hermes lands an exact-equivalent sub-quadratic search.
  function wholeDiscFor(request) {
    if (!canAnswerWholeDisc || !Number.isFinite(request?.lat) || !Number.isFinite(request?.lng)) return false;
    if (normalizeWalkingTargetBand(request.walkingTargetBand)) return false;
    const radiusKmOfRequest = pinnedRadiusKm ?? rhythmAwareRadiusKm(null, request.dayRhythm);
    return storeCovers([{ lat: request.lat, lng: request.lng }], Math.round(radiusKmOfRequest * 1000));
  }
  const boundedLimit = Math.max(1, Math.min(Math.floor(limit), MAX_LIMIT));
  const boundedTimeoutMs = Math.max(50, Math.floor(timeoutMs));
  const attestingCache = createOsmAttestingCache(cache);
  const canAttestCachedRecords = attestingCache !== cache;
  cache = attestingCache;
  const boundedStaleIfErrorMs = Math.max(0, Math.floor(Number(staleIfErrorMs) || 0));
  // Resolve the endpoint set. An explicit single `endpoint` (e.g. an injected
  // test) stays single-shot; otherwise the default primary + fallback mirror(s)
  // give cold-load failover. `endpoints` (array) overrides both.
  const resolvedEndpoints =
    Array.isArray(endpoints) && endpoints.length
      ? endpoints.filter(Boolean)
      : endpoint
        ? [endpoint]
        : [DEFAULT_OVERPASS_ENDPOINT, ...DEFAULT_OVERPASS_FALLBACKS];

  const gate = createOverpassGate({ now, maxWaitMs: boundedTimeoutMs });
  // A slot wait never exceeds the loader's own provider timeout.
  const slots = createWholeDiscSlots({ ...WHOLE_DISC_SLOTS, ...(wholeDiscSlots || {}),
    maxWaitMs: Math.min(Number(wholeDiscSlots?.maxWaitMs ?? WHOLE_DISC_SLOTS.maxWaitMs), boundedTimeoutMs) });
  // A whole-disc question gets a slot, or the bounded plan when none is free in
  // time. The request then is never stored as its whole-disc answer (`shed`).
  async function wholeDiscTurn(mapPlan) {
    if (mapPlan?.wholeDisc !== true) return { plan: mapPlan, release: null };
    const release = await slots.acquire();
    if (release) return { plan: mapPlan, release };
    mapPlan.shed = true;
    return { plan: { wholeDisc: false, storeFailed: false }, release: null };
  }

  // A covered place is answered from the local extract and no provider is
  // asked. A store that cannot answer (not covered, too old, unreadable)
  // returns null and the provider is asked exactly as before.
  function answerLocally(question) {
    if (!localSource || typeof localSource.answer !== "function") return null;
    try {
      const { groups, perCategory, named, limitOf } = planOverpassGroups(question);
      const categories = [...groups.keys()];
      const answered = localSource.answer({
        anchors: question.anchors,
        radiusM: question.radiusM,
        perCategory,
        groups: [...groups].map(([category, selectors]) => ({ selectors, named: named(category), limit: limitOf(category) })),
      });
      if (!answered || !Array.isArray(answered.payload?.elements)) return null;
      // The store counts each group as it prints it. Under the whole-disc plan
      // a group that printed the whole ceiling may have had more in the disc.
      const reached = question.wholeDisc && Array.isArray(answered.reached)
        ? answered.reached.map(index => categories[index]).filter(Boolean) : [];
      return { payload: answered.payload, snapshot: answered.snapshot || null,
        sourceCut: reached.length ? noteSourceCut(reached, perCategory, question, answered.snapshot) : null };
    } catch (_error) {
      return null;
    }
  }
  // Every answered pass records where it came from: the extract snapshot, or
  // null for a live provider answer. The day's label is built from the
  // records it keeps, never from the first pass alone.
  const withSnapshot = (records, local) => {
    Object.defineProperty(records, "loader_snapshot", { value: local?.snapshot || null, enumerable: false, configurable: true });
    return records;
  };
  // A cached answer that was read from an extract is replayed only while the
  // configured store would still answer from that snapshot itself.
  const replayable = (metadata) => {
    const label = metadata && typeof metadata === "object" ? metadata.map_snapshot : null;
    if (!label) return true;
    const extracts = Array.isArray(label.extracts) ? label.extracts : null;
    if (!extracts || !extracts.length || typeof localSource?.acceptsSnapshot !== "function") return false;
    return extracts.every(extract => localSource.acceptsSnapshot(extract));
  };

  // One attempt against one mirror. Returns { ok, payload } on a usable response,
  // or { ok:false, status, error } so the caller can fail over to the next mirror.
  async function attemptOverpass(targetEndpoint, query) {
    const started = elapsedNow();
    const paused = gate.pausedReason(targetEndpoint);
    if (paused) return { ok: false, status: "error_failed_closed", error: paused };
    if (!(await gate.acquire(targetEndpoint))) {
      return { ok: false, status: "error_failed_closed", error: "provider_slot_busy" };
    }
    // The endpoint may have paused while this query waited for its slot.
    const pausedWhileWaiting = gate.pausedReason(targetEndpoint);
    if (pausedWhileWaiting) {
      gate.release(targetEndpoint);
      return { ok: false, status: "error_failed_closed", error: pausedWhileWaiting };
    }
    const remainingMs = boundedTimeoutMs - (elapsedNow() - started);
    if (remainingMs <= 0) {
      gate.release(targetEndpoint);
      return { ok: false, status: "error_failed_closed", error: "timeout_or_abort" };
    }
    const controller = new AbortController();
    let deadlineObserved = false;
    const timedOut = () => {
      if (!deadlineObserved) {
        deadlineObserved = true;
        gate.observeQueryTimeout(targetEndpoint);
      }
      return { ok: false, status: "error_failed_closed", error: "timeout_or_abort" };
    };
    let timer, transport, response;
    const expired = new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(timedOut()); }, remainingMs);
    });
    const work = (async () => {
      try {
        transport = Promise.resolve().then(() => fetcher(targetEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": userAgent,
            Accept: "application/json",
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal,
        }));
        response = await transport;
        // Provider slow-down/rejection is endpoint health, not a late place
        // result. Retain it before handing this transport's slot to a waiter.
        if (!response || response.ok !== true) gate.observeStatus(targetEndpoint, response);
        if (controller.signal.aborted || elapsedNow() - started >= boundedTimeoutMs) return timedOut();
        if (!response || response.ok !== true) {
          return { ok: false, status: "error_failed_closed", error: "http_non_200" };
        }
        try {
          const payload = await response.json();
          if (controller.signal.aborted || elapsedNow() - started >= boundedTimeoutMs) return timedOut();
          // Overpass reports a query it could not finish (server-side timeout,
          // memory) as HTTP 200 with a `remark` and no elements. That is a
          // failed query, not an empty disc: it must never be cached as
          // `loaded:0`, trigger a sparse-supply expansion, or hide the
          // previous answer kept as outage fallback. A query the mirror ran
          // out of time or memory for is reported to the gate as a query
          // timeout, so a mirror that keeps timing out is paused.
          const runtimeError = overpassRuntimeError(payload);
          if (runtimeError) {
            if (/timed out|out of memory/i.test(runtimeError)) gate.observeQueryTimeout(targetEndpoint);
            // The dispatcher's quota refusal is the same signal as HTTP 429.
            else if (/rate_limited/i.test(runtimeError)) gate.observeStatus(targetEndpoint, { status: 429 });
            return { ok: false, status: "error_failed_closed", error: "provider_runtime_error" };
          }
          gate.observeSuccess(targetEndpoint);
          return { ok: true, payload };
        } catch (_error) {
          return controller.signal.aborted ? timedOut()
            : { ok: false, status: "error_failed_closed", error: "parse_error" };
        }
      } catch (error) {
        gate.observeError(targetEndpoint, error);
        return { ok: false, status: "error_failed_closed", error: classifyFetchError(error) };
      } finally {
        if (controller.signal.aborted && response?.body) {
          try { Promise.resolve(response.body.cancel()).catch(() => {}); } catch {}
        }
      }
    })();
    try {
      return await Promise.race([work, expired]);
    } finally {
      clearTimeout(timer);
      // Headers alone do not settle an abort-ignoring response body. The full
      // native fetch+body operation owns the slot, independently of its caller.
      work.then(() => gate.release(targetEndpoint), () => gate.release(targetEndpoint));
    }
  }

  // Reported once per ~11 km area, radius and group set, for at most the
  // REPORTED_SOURCE_CUTS most recent ones: a safety ceiling that bites is an
  // operator signal, not a per-request log line, and never the start position.
  const reportedSourceCuts = new Set();
  function noteSourceCut(groups, bound, question, snapshot) {
    const cut = { bound, groups, order: "osm_id_ascending", radius_km: Math.round(question.radiusM) / 1000 };
    const anchor = question.anchors[0];
    const area = `${anchor.lat.toFixed(1)},${anchor.lng.toFixed(1)}`;
    const signature = `${area}:${cut.radius_km}:${cut.groups.join(".")}`;
    if (!reportedSourceCuts.has(signature)) {
      reportedSourceCuts.add(signature);
      if (reportedSourceCuts.size > REPORTED_SOURCE_CUTS) reportedSourceCuts.delete(reportedSourceCuts.values().next().value);
      const region = typeof snapshot?.region === "string" ? ` (${snapshot.region})` : "";
      console.warn(`[open-data-loader] source cut: ${cut.groups.join(",")} reached ${cut.bound} elements ` +
        `within ${cut.radius_km} km of ~${area}${region}; the rest of the group was not read (${cut.order})`);
    }
    return cut;
  }

  // A request's map plan (see `wholeDiscFor`). A store that covers a disc it
  // was asked whole but does not answer it (a damaged tile, an error) leaves
  // the request with a bounded live answer: `storeFailed` keeps that answer
  // from being stored as the request's whole-disc (q4) answer. The request's
  // own disc is the one `wholeDiscFor` found covered, so a miss there is the
  // store failing, even if coverage has changed since (a region crossing the
  // age limit). Any other disc (the wider pass, scout anchors) is asked again.
  const mapPlanFor = (request) => ({ wholeDisc: wholeDiscFor(request), storeFailed: false });
  function askStore(question, mapPlan, { ownDisc = false } = {}) {
    const wholeDisc = mapPlan?.wholeDisc === true;
    const local = answerLocally(wholeDisc ? { ...question, wholeDisc } : question);
    if (wholeDisc && !local?.payload && (ownDisc || storeCovers(question.anchors, question.radiusM))) mapPlan.storeFailed = true;
    return local;
  }

  // One geocoded query at a given radius, with mirror failover. A request
  // answered from the whole disc asks the local extract for the whole disc;
  // otherwise (and always on live Overpass) the bounded plan is asked, exactly
  // as before. The unchanged ranker then balances the answer down to
  // `boundedLimit` client-side.
  async function fetchAtRadius(lat, lng, radiusM, { queryIntents = [], requestedIntents = [], walkingTargetBand = null, availabilityWindow = null, mapPlan: requestPlan = null, ownDisc = false } = {}) {
    const turn = await wholeDiscTurn(requestPlan);
    try {
      return await fetchAtRadiusInTurn(lat, lng, radiusM, { queryIntents, requestedIntents, walkingTargetBand,
        availabilityWindow, mapPlan: turn.plan, ownDisc, release: turn.release });
    } finally {
      if (turn.release) turn.release();
    }
  }

  async function fetchAtRadiusInTurn(lat, lng, radiusM, { queryIntents = [], requestedIntents = [], walkingTargetBand = null, availabilityWindow = null, mapPlan = null, ownDisc = false, release = null } = {}) {
    const question = {
      anchors: [{ lat, lng }],
      radiusM,
      limit: Math.min(boundedLimit * 6, OVERPASS_FETCH_CAP),
      mappings: mappingsForRequestedIntents(queryIntents),
      focusedIntents: queryIntents.length ? queryIntents : requestedIntents,
    };
    const wholeDisc = mapPlan?.wholeDisc === true;
    const local = askStore(question, mapPlan, { ownDisc });
    const localPayload = local?.payload || null;
    // A live provider call never holds a whole-disc slot.
    if (!localPayload && release) release();
    // The store's read and the mapping below are two blocks, not one.
    if (wholeDisc && localPayload) await yieldToEventLoop();
    const query = buildOverpassQueryForAnchors(question);
    // Try each mirror in order; fail over ONLY on a transport/parse error — a
    // genuine 200 (even with zero elements) is a real answer, not a failure.
    let last = { status: "error_failed_closed", error: "no_endpoint" };
    for (const targetEndpoint of localPayload ? [null] : resolvedEndpoints) {
      const attempt = localPayload ? { ok: true, payload: localPayload } : await attemptOverpass(targetEndpoint, query);
      if (attempt.ok) {
        const mapped = withoutUnaskedMarkets(mapOsmPayload(attempt.payload, { lat, lng }), queryIntents);
        const records = balanceMappedRecords(mapped, boundedLimit, { lat, lng }, {
          requestedIntents,
          walkingTargetBand,
          availabilityWindow,
        });
        if (localPayload && wholeDisc) {
          // This pass read the whole disc; isThinSupply judges it as such.
          Object.defineProperty(records, "loader_whole_disc", { configurable: true, enumerable: false, value: true });
          if (local.sourceCut) {
            Object.defineProperty(records, "loader_source_cut", { value: local.sourceCut, enumerable: false, configurable: true });
          }
        }
        return withSnapshot(withLoaderStatus(attestPublicPlaceRecords(records, 'osm'), records.length > 0 ? `loaded:${records.length}` : "loaded:0", null), local);
      }
      last = attempt;
    }
    return withLoaderStatus([], last.status, last.error);
  }

  async function fetchAcrossAnchors(anchors, radiusM, { requestedIntents = [], mapPlan: requestPlan = null } = {}) {
    const turn = await wholeDiscTurn(requestPlan);
    try {
      return await fetchAcrossAnchorsInTurn(anchors, radiusM, { requestedIntents, mapPlan: turn.plan, release: turn.release });
    } finally {
      if (turn.release) turn.release();
    }
  }

  async function fetchAcrossAnchorsInTurn(anchors, radiusM, { requestedIntents = [], mapPlan = null, release = null } = {}) {
    const boundedAnchors = (Array.isArray(anchors) ? anchors : [])
      .filter((anchor) => Number.isFinite(anchor?.lat) && Number.isFinite(anchor?.lng))
      .slice(0, 2);
    if (!boundedAnchors.length) return { status: "loaded:0", error: null, clusters: [] };
    const question = {
      anchors: boundedAnchors,
      radiusM,
      limit: Math.min(boundedLimit * 6 * boundedAnchors.length, OVERPASS_FETCH_CAP),
      mappings: OSM_TAG_MAP,
      focusedIntents: requestedIntents,
    };
    const wholeDisc = mapPlan?.wholeDisc === true;
    const local = askStore(question, mapPlan);
    const localPayload = local?.payload || null;
    if (!localPayload && release) release();
    if (wholeDisc && localPayload) await yieldToEventLoop();
    const query = buildOverpassQueryForAnchors(question);
    let last = { status: "error_failed_closed", error: "no_endpoint" };
    for (const targetEndpoint of localPayload ? [null] : resolvedEndpoints) {
      const attempt = localPayload ? { ok: true, payload: localPayload } : await attemptOverpass(targetEndpoint, query);
      if (!attempt.ok) {
        last = attempt;
        continue;
      }
      const mapped = mapOverpassResponse(
        attempt.payload,
        // Keep the complete, already source-bounded response until it has
        // been partitioned. A dense first anchor must not crowd a better second
        // cluster out of the global candidate limit before comparison. A
        // whole-disc answer is kept whole; each cluster is balanced below.
        localPayload && wholeDisc ? Number.POSITIVE_INFINITY : OVERPASS_FETCH_CAP,
        { origin: boundedAnchors[0] },
      );
      const sourceCut = localPayload && wholeDisc ? local.sourceCut : null;
      // Source evidence refuses (never truncates) a context over its bound,
      // which a whole-disc union can exceed: attest it in slices.
      for (let start = 0; start < mapped.length; start += MAX_CONTEXT_RECORDS) {
        attestPublicPlaceRecords(mapped.slice(start, start + MAX_CONTEXT_RECORDS), 'osm');
      }
      const buckets = boundedAnchors.map(() => []);
      for (const record of mapped) {
        let nearestIndex = -1;
        let nearestKm = Number.POSITIVE_INFINITY;
        for (let index = 0; index < boundedAnchors.length; index += 1) {
          const km = distanceKm(boundedAnchors[index], record);
          if (km < nearestKm) {
            nearestKm = km;
            nearestIndex = index;
          }
        }
        if (nearestIndex >= 0 && nearestKm <= radiusM / 1000 + 0.05) buckets[nearestIndex].push(record);
      }
      const clusters = boundedAnchors.map((anchor, index) => ({
        anchor,
        records: withLoaderStatus(
          balanceMappedRecords(buckets[index], boundedLimit, anchor, { requestedIntents }),
          buckets[index].length ? `loaded:${Math.min(buckets[index].length, boundedLimit)}` : "loaded:0",
          null,
        ),
      }));
      return { status: `loaded:${mapped.length}`, error: null, clusters, snapshot: local?.snapshot || null,
        source_cut: sourceCut };
    }
    return { status: last.status, error: last.error, clusters: [] };
  }

  const loadPrimaryOpenDataAround = async function loadPrimaryOpenDataAround({
    lat,
    lng,
    requestedIntents = [],
    anchorMode = "unknown",
    walkingTargetBand = null,
    dayRhythm = null,
    availabilityWindow = null,
  } = {}, { onAnsweredPass = null, mapPlan = null } = {}) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return withLoaderStatus([], "loaded:0", null);

    const normalizedRequestedIntents = normalizeRequestedIntents(requestedIntents, { osmOnly: true });
    // Preserve already-acquired requested experiences before the map is
    // balanced down to the limit. Modern rhythm owns density; unrelated
    // category variety must not consume its supply.
    const selectionIntents = dayRhythm || normalizedRequestedIntents.some(intent => STABLE_PLACE_INTEREST_ROLES[intent])
      ? normalizedRequestedIntents : [];
    const normalizedWalkingTargetBand = normalizeWalkingTargetBand(walkingTargetBand);
    const normalizedWindow = normalizeAvailabilityWindow(availabilityWindow);
    const origin = { lat, lng };
    // The aperture this request is answered from. A pinned radius wins; else it
    // follows the budget the caller actually asked for.
    const requestRadiusKm = pinnedRadiusKm ?? rhythmAwareRadiusKm(normalizedWalkingTargetBand, dayRhythm);

    const first = await fetchAtRadius(lat, lng, Math.round(requestRadiusKm * 1000), {
      requestedIntents: selectionIntents,
      walkingTargetBand: normalizedWalkingTargetBand,
      availabilityWindow: normalizedWindow,
      mapPlan,
      ownDisc: true,
    });
    const initialProfile = supplyProfile(first, normalizedRequestedIntents);
    const initialDayCapacity = dayCapacityProfile(first, {
      origin,
      walkingTargetBand: normalizedWalkingTargetBand,
    });
    const expansion = chooseExpansion(first, {
      baseRadiusKm: requestRadiusKm,
      requestedIntents: normalizedRequestedIntents,
      origin,
      walkingTargetBand: normalizedWalkingTargetBand,
      availabilityWindow: normalizedWindow,
    });
    let selected = first;
    let wider = null;
    let selectedRadiusKm = requestRadiusKm;
    let selectionReason = expansion
      ? "wider_supply_not_richer"
      : typeof first.loader_status === "string" && first.loader_status.startsWith("error")
        ? "loader_error"
        : "expansion_not_needed";

    // Adaptive aperture: one bounded wider query when total supply is thin OR
    // the requested intent family is absent. Very sparse/request-gap contexts
    // may use the full reviewed 5 km ceiling; ordinary thin supply uses 3 km.
    // The wider result wins only when it improves requested coverage or variety.
    if (expansion) {
      // A custom base can sit above the ordinary 3 km expansion target. In that
      // case use the regional ceiling rather than repeating the same query.
      const widerKm = Math.min(
        expansion.radius_km > requestRadiusKm ? expansion.radius_km : MAX_RADIUS_KM,
        MAX_RADIUS_KM,
      );
      const expansionQueryIntents = expansion.trigger === "requested_opening_gap"
        ? normalizedRequestedIntents
        : expansion.trigger === "requested_intent_gap"
        ? [
            ...initialProfile.requested_intents_partial,
            ...initialProfile.requested_intents_missing,
          ]
        : [];
      // The first pass has answered; only its wider query is outstanding. A
      // composition that has to answer at its bounded wait may keep this map
      // evidence instead of dropping the family (a copy, labelled as such).
      if (typeof onAnsweredPass === "function" && first.length > 0 &&
          !String(first.loader_status || "").startsWith("error")) {
        onAnsweredPass(withLoaderMetadata(withLoaderStatus([...first], first.loader_status, null), {
          base_radius_km: requestRadiusKm,
          selected_radius_km: requestRadiusKm,
          attempted_radius_km: widerKm,
          expansion_applied: false,
          expansion_trigger: expansion.trigger,
          selection_reason: "expansion_outstanding",
          map_snapshot: mapSnapshotLabel(first, [{ records: first, snapshot: first.loader_snapshot }]),
          anchor_mode: normalizeAnchorMode(anchorMode),
          requested_intents: normalizedRequestedIntents,
          expansion_query_intents: expansionQueryIntents,
          initial_profile: initialProfile,
          selected_profile: initialProfile,
          walking_target: normalizedWalkingTargetBand,
          initial_day_capacity: initialDayCapacity,
          selected_day_capacity: initialDayCapacity,
          ...sourceCutMetadata(first.loader_source_cut),
        }));
      }
      wider = await fetchAtRadius(lat, lng, Math.round(widerKm * 1000), {
        queryIntents: expansionQueryIntents,
        requestedIntents: selectionIntents,
        walkingTargetBand: normalizedWalkingTargetBand,
        availabilityWindow: normalizedWindow,
        mapPlan,
      });
      const combined = mergeLoaderRecords(first, wider, boundedLimit, origin, {
        requestedIntents: selectionIntents,
        walkingTargetBand: normalizedWalkingTargetBand,
        availabilityWindow: normalizedWindow,
      });
      if (isWiderSupplyBetter(first, combined, {
        requestedIntents: normalizedRequestedIntents,
        origin,
        walkingTargetBand: normalizedWalkingTargetBand,
        trigger: expansion.trigger,
        availabilityWindow: normalizedWindow,
      })) {
        selected = combined;
        selectedRadiusKm = widerKm;
        selectionReason = "richer_wider_supply";
      } else if (combined.loader_error) {
        // Choosing the useful base rows must not erase a failed wider query.
        selected = withLoaderStatus([...first], first.loader_status, combined.loader_error);
      }
    }
    return withLoaderMetadata(selected, {
      base_radius_km: requestRadiusKm,
      selected_radius_km: selectedRadiusKm,
      attempted_radius_km: expansion
        ? Math.min(expansion.radius_km > requestRadiusKm ? expansion.radius_km : MAX_RADIUS_KM, MAX_RADIUS_KM)
        : null,
      expansion_applied: selectedRadiusKm > requestRadiusKm,
      expansion_trigger: expansion?.trigger || null,
      selection_reason: selectionReason,
      map_snapshot: mapSnapshotLabel(selected, [
        { records: first, snapshot: first.loader_snapshot },
        { records: wider, snapshot: wider?.loader_snapshot },
      ]),
      anchor_mode: normalizeAnchorMode(anchorMode),
      requested_intents: normalizedRequestedIntents,
      expansion_query_intents: expansion?.trigger === "requested_opening_gap"
        ? normalizedRequestedIntents
        : expansion?.trigger === "requested_intent_gap"
        ? [...initialProfile.requested_intents_partial, ...initialProfile.requested_intents_missing]
        : [],
      initial_profile: initialProfile,
      selected_profile: supplyProfile(selected, normalizedRequestedIntents),
      walking_target: normalizedWalkingTargetBand,
      initial_day_capacity: initialDayCapacity,
      selected_day_capacity: dayCapacityProfile(selected, {
        origin,
        walkingTargetBand: normalizedWalkingTargetBand,
      }),
      // The cut of the pass(es) whose records the day keeps.
      ...sourceCutMetadata(first.loader_source_cut,
        selectedRadiusKm > requestRadiusKm ? wider?.loader_source_cut : null),
    });
  };

  const loadOpenDataAround = async function loadOpenDataAround(request = {}, { onAnsweredPass = null, mapPlan = mapPlanFor(request) } = {}) {
    const primary = await loadPrimaryOpenDataAround(request, { onAnsweredPass, mapPlan });
    const anchorMode = normalizeAnchorMode(request.anchorMode);
    const scope = anchorMode === "place" ? sanitizeTrustedSpatialScope(request.spatialScope) : null;
    const primaryMetadata = primary.loader_metadata || null;
    const baseMetadata = {
      ...(primaryMetadata || {}),
      spatial_scope: scope ? summarizeSpatialScope(scope) : null,
    };
    if (!scope) return withLoaderMetadata(primary, baseMetadata);

    if (
      scope.collection_mode === "regional_bounded" &&
      !allowsRegionalClusterSelection(scope)
    ) {
      return withLoaderMetadata(primary, {
        ...baseMetadata,
        regional_scout: {
          attempted: false,
          reason: "primary_zone_preserved",
          selected_anchor: "primary",
          cluster_count: 1,
        },
      });
    }

    const secondaryAnchors = deriveSecondaryAnchors(scope, { lat: request.lat, lng: request.lng });
    const selectedProfile = primaryMetadata?.selected_profile || supplyProfile(primary,
      normalizeRequestedIntents(request.requestedIntents, { osmOnly: true }));
    const hasRequestedGap = selectedProfile.requested_intents_covered.length < selectedProfile.requested_intent_count;
    const needsRegionalScout =
      scope.collection_mode === "regional_bounded" &&
      secondaryAnchors.length > 0 &&
      !String(primary.loader_status || "").startsWith("error") &&
      (selectedProfile.record_count < THIN_RECORD_COUNT || hasRequestedGap);
    if (!needsRegionalScout) {
      return withLoaderMetadata(primary, {
        ...baseMetadata,
        regional_scout: {
          attempted: false,
          reason: scope.collection_mode === "regional_bounded" ? "primary_supply_sufficient" : "scope_not_bounded_regional",
          selected_anchor: "primary",
          cluster_count: 1,
        },
      });
    }

    // The primary anchor has answered; only the regional scout is outstanding.
    if (typeof onAnsweredPass === "function" && primary.length > 0) {
      onAnsweredPass(withLoaderMetadata(
        withLoaderStatus([...primary], primary.loader_status, primary.loader_error),
        { ...baseMetadata, selection_reason: "regional_scout_outstanding" },
      ));
    }
    const regional = await fetchAcrossAnchors(secondaryAnchors, REGIONAL_CLUSTER_RADIUS_KM * 1000, {
      requestedIntents: request.dayRhythm ? normalizeRequestedIntents(request.requestedIntents, { osmOnly: true }) : [],
      mapPlan,
    });
    const requestedIntents = normalizeRequestedIntents(request.requestedIntents, { osmOnly: true });
    let selected = primary;
    let selectedAnchor = { id: "primary", lat: request.lat, lng: request.lng };
    let bestScore = supplyScore(primary, requestedIntents);
    const clusterProfiles = [];
    for (const cluster of regional.clusters) {
      const profile = supplyProfile(cluster.records, requestedIntents);
      const score = supplyScore(cluster.records, requestedIntents);
      clusterProfiles.push({
        id: cluster.anchor.id,
        record_count: profile.record_count,
        requested_intents_covered: profile.requested_intents_covered,
        requested_intents_missing: profile.requested_intents_missing,
      });
      if (score > bestScore) {
        selected = cluster.records;
        selectedAnchor = cluster.anchor;
        bestScore = score;
      }
    }
    const selectedRegional = selectedAnchor.id !== "primary";
    const { source_cut: primarySourceCut = null, ...scoutBaseMetadata } = baseMetadata;
    return withLoaderMetadata(selected, {
      ...scoutBaseMetadata,
      ...(selectedRegional
        ? {
            selected_radius_km: REGIONAL_CLUSTER_RADIUS_KM,
            attempted_radius_km: REGIONAL_CLUSTER_RADIUS_KM,
            expansion_applied: true,
            expansion_trigger: "regional_scope_gap",
            selection_reason: "richer_regional_cluster",
            map_snapshot: mapSnapshotLabel(selected, [{ records: selected, snapshot: regional.snapshot }]),
            selected_profile: supplyProfile(selected, requestedIntents),
            selected_day_capacity: dayCapacityProfile(selected, {
              origin: selectedAnchor,
              walkingTargetBand: request.walkingTargetBand,
            }),
          }
        : {}),
      // The cut of the pass whose records the day keeps: the scout's or the primary's.
      ...sourceCutMetadata(selectedRegional ? regional.source_cut : primarySourceCut),
      regional_scout: {
        attempted: true,
        status: safeLoaderToken(regional.status),
        reason: selectedRegional ? "richer_regional_cluster" : "primary_cluster_retained",
        selected_anchor: selectedAnchor.id,
        selected_anchor_coords: { lat: selectedAnchor.lat, lng: selectedAnchor.lng },
        cluster_count: 1 + regional.clusters.length,
        clusters: clusterProfiles,
      },
    });
  };

  // One request's identity: the ~110 m anchor bucket plus everything that
  // shaped its query. q4 marks a request the local extract answers from the
  // whole disc (`wholeDiscFor`: no walking budget, its own disc covered, not
  // rolled back). Its answers are never balanced from the per-group id-ordered
  // source cut (the oldest ~19 places per category): the q3/q2/bare answers of
  // the same request remain outage fallback only, and a bounded live answer
  // given while the store failed is never stored under q4. Every other
  // request (a walking budget, an uncovered place, no extract, the rollback)
  // keeps main's q3/q2 identity unchanged.
  // v10 invalidates the modern category-only source cut;
  // v9 included the trusted availability window and rhythm aperture.
  // v8 invalidates every row collected before the aperture
  // followed the walking budget: a `t9` row cached under v7 was gathered from
  // a 1.5 km disc, so reusing it would keep serving the narrow day this fixes.
  // `budgetsKey` is the same identity without the walking budget: requests
  // that differ only in Kort/Lagom/Lång share it.
  function requestIdentity(request) {
    const band = normalizeWalkingTargetBand(request.walkingTargetBand);
    const radiusKm = pinnedRadiusKm ?? rhythmAwareRadiusKm(band, request.dayRhythm);
    const anchorKey = `${request.lat.toFixed(3)},${request.lng.toFixed(3)}`;
    const requestedIntents = normalizeRequestedIntents(request.requestedIntents, { osmOnly: true });
    const shape = `l${boundedLimit}:m${normalizeAnchorMode(request.anchorMode)}:i${requestedIntents.join(".") || "all"}`;
    const scopeKey = spatialScopeCacheKey(request.spatialScope ?? null);
    const window = normalizeAvailabilityWindow(request.availabilityWindow);
    const windowKey = window ? `${window.weekday}.${window.startMinute}.${window.endMinute}` : "none";
    const identity = {
      key: !request.dayRhythm && !window
        ? `v8:${anchorKey}:r${radiusKm}:${shape}:t${band ? band.targetKm : "none"}:s${scopeKey}`
        : `${request.dayRhythm ? 'v10' : 'v9'}:${anchorKey}:r${radiusKm}:w${windowKey}:${shape}:t${band ? band.targetKm : "none"}:s${scopeKey}`,
      budgetsKey: `${request.dayRhythm ? 'v10' : 'v8'}-budgets:${anchorKey}:${shape}:s${scopeKey}`,
      evidenceKey: `${request.dayRhythm ? 'v10' : 'v8'}-evidence:${anchorKey}:l${boundedLimit}:m${normalizeAnchorMode(request.anchorMode)}:s${scopeKey}`,
      radiusKm,
      targetKm: band ? band.targetKm : null,
    };
    // Exact requests that need the revised map facts refresh their own query
    // (q3, else q2). A whole-disc request refreshes under q4. The previous
    // query contracts are kept, newest first, as positive outage fallback
    // only, and their independently collected neighbour evidence stays
    // findable while this contract's answer is outstanding.
    const revised = requestedIntents.some(intent => OSM_REVISED_INTERESTS.has(intent));
    if (!wholeDiscFor(request)) {
      const revision = revised ? "q3" : "q2";
      // Where whole-disc answers can exist, the same anchor's unbudgeted
      // (q4) answers stay neighbour evidence for a walking budget, as on main.
      const wholeDiscIndexKeys = canAnswerWholeDisc ? [`q4:${identity.budgetsKey}`, `q4:${identity.evidenceKey}`] : [];
      return {
        ...identity,
        wholeDisc: false,
        key: `${revision}:${identity.key}`,
        budgetsKey: `${revision}:${identity.budgetsKey}`,
        evidenceKey: `${revision}:${identity.evidenceKey}`,
        previousKeys: [revised ? `q2:${identity.key}` : identity.key],
        otherIndexKeys: [
          ...(revised ? [`q2:${identity.budgetsKey}`, `q2:${identity.evidenceKey}`] : [`q3:${identity.evidenceKey}`]),
          ...wholeDiscIndexKeys,
        ],
      };
    }
    const previousKeys = revised
      ? [`q3:${identity.key}`, `q2:${identity.key}`]
      : [`q2:${identity.key}`, identity.key];
    return {
      ...identity,
      wholeDisc: true,
      key: `q4:${identity.key}`,
      budgetsKey: `q4:${identity.budgetsKey}`,
      evidenceKey: `q4:${identity.evidenceKey}`,
      previousKeys,
      otherIndexKeys: [
        `q3:${identity.budgetsKey}`, `q3:${identity.evidenceKey}`,
        `q2:${identity.budgetsKey}`, `q2:${identity.evidenceKey}`,
      ],
    };
  }

  // Answered passes of loads still in flight (a first pass whose wider query,
  // or a primary whose regional scout, is outstanding), by request identity.
  // Process-private; cleared when the load settles and its answer is cached.
  const answeredPasses = new Map();
  async function loadTracked(request, key, mapPlan) {
    const holder = { records: null };
    try {
      return await loadOpenDataAround(request, {
        mapPlan,
        onAnsweredPass: (records) => {
          holder.records = records;
          answeredPasses.set(key, holder);
        },
      });
    } finally {
      if (answeredPasses.get(key) === holder) answeredPasses.delete(key);
    }
  }
  // Another question to the same map servers, under the same gate and failover
  // (place-significance.js asks for objects by identity). Null when none answers.
  // The map a day is made from goes first: this waits until nothing is in
  // flight, one at a time, and a long queue is not joined. The servers answer a
  // client that asks too much at once with a refusal, and then the day has no map.
  let asking = 0;
  let previousAsk = Promise.resolve();
  function askMap(query) {
    if (asking >= MAX_QUEUED_ASKS) return Promise.resolve(null);
    asking += 1;
    const answer = previousAsk.then(async () => {
      for (const targetEndpoint of resolvedEndpoints) {
        if (gate.pausedReason(targetEndpoint) || !(await gate.whenIdle(targetEndpoint))) continue;
        const attempt = await attemptOverpass(targetEndpoint, query);
        if (attempt.ok) return attempt.payload;
      }
      return null;
    }).finally(() => { asking -= 1; });
    previousAsk = answer.catch(() => null);
    return answer;
  }

  const hasAnchor = (request) => Number.isFinite(request?.lat) && Number.isFinite(request?.lng);
  const readProgress = (anchor, request = {}) => {
    const merged = { ...request, ...anchor };
    return hasAnchor(merged) ? answeredPasses.get(requestIdentity(merged).key)?.records || null : null;
  };

  if (!cache || typeof cache.get !== "function") {
    const trackedLoader = (request = {}) => {
      if (!hasAnchor(request)) return loadOpenDataAround(request);
      const identity = requestIdentity(request);
      return loadTracked(request, identity.key, { wholeDisc: identity.wholeDisc, storeFailed: false });
    };
    trackedLoader.readProgress = readProgress;
    trackedLoader.wholeDiscSlots = slots.view;
    trackedLoader.askMap = askMap;
    return trackedLoader;
  }

  // Which walking budgets this anchor, mode, intent set and scope have a
  // stored answer for, most recent first. Only pointers: the answers stay in
  // their own entries and keep their own expiry.
  const canIndexBudgets = typeof cache.set === "function" && typeof cache.peek === "function";
  function rememberBudget(identity) {
    if (!canIndexBudgets) return;
    for (const indexKey of [identity.budgetsKey, identity.evidenceKey]) {
      const previous = cache.peek(indexKey);
      cache.set(indexKey, [
        { key: identity.key, target_km: identity.targetKm, radius_km: identity.radiusKm },
        ...(Array.isArray(previous) ? previous : []).filter((entry) => entry?.key !== identity.key),
      ].slice(0, MAX_REMEMBERED_BUDGETS));
    }
  }

  // The same anchor's fresh map answer for another walking budget, or null. A
  // budget switch (Lagom → Lång) changes the query key, but not the place or
  // the trust of an answer this process already verified and stored: when the
  // new budget's own answer is outstanding or failed, this is map evidence a
  // composition can keep instead of dropping the family. It never asks the
  // provider, never serves an expired or failed entry, and never crosses to a
  // regional cluster. The nearest aperture wins, then the nearest budget.
  function readNeighbouring(anchor, request = {}) {
    const merged = { ...request, ...anchor };
    if (!canIndexBudgets || !hasAnchor(merged)) return null;
    const own = requestIdentity(merged);
    const entries = [own.budgetsKey, own.evidenceKey, ...own.otherIndexKeys].flatMap(key => {
      const index = cache.peek(key);
      return Array.isArray(index) ? index : [];
    });
    const budgets = new Map(entries.filter(entry => typeof entry?.key === "string" &&
      entry.key !== own.key && !own.previousKeys.includes(entry.key)).map(entry => [entry.key, entry]));
    if (!budgets.size) return null;
    const distance = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) : Number.POSITIVE_INFINITY);
    const best = [...budgets.values()]
      .map((entry) => ({ entry, value: cache.peek(entry.key) }))
      .filter(({ value }) =>
        Array.isArray(value?.records) && value.records.length > 0 && replayable(value.metadata) &&
        typeof value.status === "string" && !value.status.startsWith("error") &&
        [undefined, null, "primary"].includes(value.metadata?.regional_scout?.selected_anchor))
      .sort((a, b) =>
        distance(a.entry.radius_km, own.radiusKm) - distance(b.entry.radius_km, own.radiusKm) ||
        distance(a.entry.target_km, own.targetKm) - distance(b.entry.target_km, own.targetKm))[0];
    if (!best) return null;
    return withLoaderMetadata(withLoaderStatus([...best.value.records], best.value.status, null), {
      ...(best.value.metadata && typeof best.value.metadata === "object" ? best.value.metadata : {}),
      primary_collection_target_km: Number.isFinite(best.entry.target_km) ? best.entry.target_km : null,
    });
  }

  // Cached loader: repeat/concurrent lookups for the same anchor must not re-hit
  // Overpass (the "no public flip without persistent caching" guardrail). The key
  // buckets the anchor to ~110 m and carries the radius/limit that shaped the
  // query; the cache coalesces concurrent identical lookups and (when file-backed)
  // survives across requests. Only non-error results are stored, so a transient
  // outage is never frozen in.
  const cachedLoader = async function cachedLoadOpenDataAround(request = {}) {
    if (!hasAnchor(request)) {
      return loadOpenDataAround(request);
    }
    const identity = requestIdentity(request);
    const key = identity.key;
    // The key and the map plan come from the same decision.
    const mapPlan = { wholeDisc: identity.wholeDisc, storeFailed: false };
    let produced = false;
    let entry = request.cacheOnly === true ? cache.peek(key) : await cache.get(
      key,
      async () => {
        const result = await loadTracked(request, key, mapPlan);
        produced = true;
        return {
          records: Array.from(result),
          status: result.loader_status,
          error: result.loader_error,
          metadata: result.loader_metadata || null,
        };
      },
      {
        // A bounded live answer given because a covering store failed is
        // served, never stored as this request's whole-disc answer.
        // A request shed to the bounded plan (no whole-disc slot in time) is
        // served the same way.
        shouldStore: (value) => !mapPlan.storeFailed && !mapPlan.shed &&
          value && typeof value.status === "string" && !value.status.startsWith("error"),
        // Fresh, stored on disk or kept as the outage fallback: an answer read
        // from an extract obeys the extract's age limit on every replay.
        validateCached: (value) => replayable(value?.metadata),
        staleIfErrorMs: boundedStaleIfErrorMs,
        onStale: (stale, info) => {
          const refreshReason = safeLoaderToken(
            info?.refreshValue?.error ||
              (info?.refreshError ? classifyFetchError(info.refreshError) : "provider_failed"),
          );
          return {
            ...stale,
            error: "stale_cache_refresh_failed",
            metadata: {
              ...(stale?.metadata && typeof stale.metadata === "object" ? stale.metadata : {}),
              cache: {
                served_stale: true,
                stale_age_seconds: Math.max(0, Math.floor(Number(info?.staleAgeMs) / 1000) || 0),
                refresh_reason: refreshReason,
              },
            },
          };
        },
      },
    );
    if (request.cacheOnly === true && entry && !replayable(entry.metadata)) entry = null;
    // Preserve the existing outage safety net during a query-contract upgrade.
    // Only a failed refresh may retain positive previous-contract map facts;
    // they keep their original age, are never stored under the new contract,
    // and cannot prove that the broader query found no additional places.
    if (request.cacheOnly !== true && entry?.status?.startsWith('error') &&
        boundedStaleIfErrorMs > 0 && typeof cache.inspect === 'function') {
      const ageOf = (candidate) => Number.isFinite(candidate?.expiresAt) ? Math.max(0, now() - candidate.expiresAt) : Infinity;
      const old = identity.previousKeys.map(previousKey => cache.inspect(previousKey)).find(candidate =>
        ageOf(candidate) <= boundedStaleIfErrorMs && Array.isArray(candidate?.value?.records) &&
        candidate.value.records.length > 0 && replayable(candidate.value.metadata) &&
        typeof candidate.value.status === 'string' && !candidate.value.status.startsWith('error') &&
        candidate.value.error !== 'stale_cache_refresh_failed');
      const age = ageOf(old);
      if (old) {
        // This validated predecessor read bypasses get/peek. Retain the same
        // source-owned destination proof without granting it to other caches.
        if (canAttestCachedRecords) attestPublicPlaceRecords(old.value.records, 'osm');
        entry = { ...old.value, error: 'stale_cache_refresh_failed', metadata: {
          ...(old.value.metadata || {}),
          cache: { served_stale: true, stale_age_seconds: Math.floor(age / 1000),
            refresh_reason: safeLoaderToken(entry.error || 'provider_failed'), query_contract: 'previous' },
        } };
      }
    }
    if (!entry) {
      const miss = withLoaderStatus([], 'loaded:0', null);
      Object.defineProperty(miss, PRIMARY_CACHE_MISS, { value: true });
      return miss;
    }
    // A fresh, stored, non-empty answer becomes findable by the same anchor's
    // other walking budgets. A stale fallback or a failure never does.
    if (produced && !mapPlan.storeFailed && !mapPlan.shed && Array.isArray(entry.records) && entry.records.length > 0 &&
        typeof entry.status === "string" && !entry.status.startsWith("error") &&
        entry.error !== "stale_cache_refresh_failed") {
      rememberBudget(identity);
    }
    return withLoaderMetadata(
      withLoaderStatus(entry.records, entry.status, entry.error),
      entry.metadata || null,
    );
  };
  cachedLoader.readCached = (anchor, request = {}) => cachedLoader({ ...request, ...anchor, cacheOnly: true });
  cachedLoader.readProgress = readProgress;
  cachedLoader.readNeighbouring = readNeighbouring;
  // Read-only view of the whole-disc slots, for tests and diagnostics.
  cachedLoader.wholeDiscSlots = slots.view;
  cachedLoader.askMap = askMap;
  return cachedLoader;
}

function buildOverpassQuery({ lat, lng, radiusM, limit, mappings = OSM_TAG_MAP, focusedIntents = [], wholeDisc = false }) {
  return buildOverpassQueryForAnchors({
    anchors: [{ lat, lng }],
    radiusM,
    limit,
    mappings,
    focusedIntents,
    wholeDisc,
  });
}

// The grouped question behind one map query: which selectors form each
// category group and how many elements each group may return. Overpass and
// the local extract are both asked this same question, and answer it the same
// way (nodes, then ways, then relations, each by ascending id).
// - The bounded plan's group size is a share of `limit` (an age cut in a
//   dense centre). Only outdoor groups are name-filtered.
// - The whole-disc plan's group size is the fixed safety ceiling, never a
//   share of the output limit, and every group is name-filtered (the mapper
//   discards unnamed elements), so both paths count the same elements.
function planOverpassGroups({ limit, mappings = OSM_TAG_MAP, focusedIntents = [], wholeDisc = false }) {
  // Per-category `out` budgets. Overpass outputs nodes before ways, so a single
  // combined `out center N` lets food/bar/cafe NODES exhaust N before park/
  // castle WAYS are ever emitted — scarce area-typed scenic places vanished
  // server-side (#273). Grouping by category with its own `out` guarantees each
  // category contributes regardless of node/way ordering. Still one request.
  const groups = new Map();
  for (const { key, value, and, type } of mappings) {
    const category = TYPE_CATEGORY[type] || "other";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push({ key, value, and });
  }
  const broadGroupCount = groups.size;
  for (const intent of focusedIntents.filter(intent => STABLE_PLACE_INTEREST_ROLES[intent])) {
    const selectors = [...OSM_TAG_MAP, ...OSM_QUERY_QUALIFIERS].filter(mapping => {
      const rawTags = { [mapping.key]: mapping.value, ...mapping.and };
      return matchCandidateToIntent({ type: mapping.type, tags: mapping.tags,
        place_details: osmPlaceDetails(rawTags, mapping.type) }, intent).level === "strong";
    });
    if (selectors.length) groups.set(intent, selectors);
  }
  const perCategory = groups.size === broadGroupCount ? Math.max(6, Math.ceil(limit / groups.size))
    : Math.max(1, Math.floor(limit / groups.size));
  if (wantsNightMarkets(focusedIntents)) groups.set(NIGHT_MARKET_TYPE, [MARKETPLACE]);
  if (wholeDisc) return { groups, perCategory: OSM_GROUP_ELEMENT_CEILING, named: () => true, limitOf: () => OSM_GROUP_ELEMENT_CEILING };
  return { groups, perCategory, named: (category) => category === NIGHT_MARKET_TYPE || OSM_OUTDOOR_INTERESTS.has(category),
    limitOf: (category) => (category === NIGHT_MARKET_TYPE ? MARKETPLACES_READ : perCategory) };
}

// One `source_cut` for the day from the passes that reached the ceiling, or
// nothing at all when none did.
function sourceCutMetadata(...cuts) {
  const present = cuts.filter(cut => cut && Array.isArray(cut.groups) && cut.groups.length);
  if (!present.length) return {};
  return {
    source_cut: {
      bound: present[0].bound,
      groups: [...new Set(present.flatMap(cut => cut.groups))],
      order: present[0].order,
      radius_km: Math.max(...present.map(cut => cut.radius_km)),
    },
  };
}

// Overpass answers a query it could not finish with HTTP 200, a `remark` and
// no (or partial) elements, e.g. "runtime error: Query timed out in "query" at
// line 1 after 27 seconds." or "runtime error: Query run out of memory".
// Returns that remark, or null for any other answer.
function overpassRuntimeError(payload) {
  const remark = typeof payload?.remark === "string" ? payload.remark.trim() : "";
  return /^runtime error/i.test(remark) ? remark : null;
}

function buildOverpassQueryForAnchors({ anchors, radiusM, limit, mappings = OSM_TAG_MAP, focusedIntents = [], wholeDisc = false }) {
  const { groups, named, limitOf } = planOverpassGroups({ limit, mappings, focusedIntents, wholeDisc });
  const blocks = [];
  let i = 0;
  for (const [category, entries] of groups) {
    const setName = `c${i}`;
    // Unnamed outdoor features are discarded by the mapper. Keep them out of
    // the focused quota, where node ordering can otherwise hide named ways.
    const nameFilter = named(category) ? '["name"]' : '';
    const filters = entries
      .flatMap(({ key, value, and }) => {
        const selector = [[key, value], ...Object.entries(and || {})]
          .map(([key, value]) => `["${key}"="${value}"]`).join('');
        return anchors.flatMap(({ lat, lng }) => ['node', 'way', 'relation']
          .map(kind => `${kind}${selector}${nameFilter}(around:${radiusM},${lat},${lng});`));
      })
      .join("");
    blocks.push(`(${filters})->.${setName};.${setName} out center ${limitOf(category)};`);
    i += 1;
  }
  return `[out:json][timeout:${OVERPASS_QUERY_TIMEOUT_SECONDS}];${blocks.join("")}`;
}

function mapOverpassResponse(payload, limit, { origin = null, requestedIntents = [], walkingTargetBand = null, availabilityWindow = null } = {}) {
  return balanceMappedRecords(mapOsmPayload(payload, origin), limit, origin, { requestedIntents, walkingTargetBand, availabilityWindow });
}

// Map + dedupe everything the source returned (already bounded by its plan),
// preserving response order.
function mapOsmPayload(payload, origin = null) {
  if (!payload || !Array.isArray(payload.elements)) return [];
  const mapped = [];
  const seenIds = new Set();
  const nameOnly = new Set();
  for (const element of payload.elements) {
    const record = mapOsmElement(element);
    if (!record) continue;
    if (seenIds.has(record.id)) continue; // exact-id dedupe inside the loader
    seenIds.add(record.id);
    mapped.push(record);
    if (record.type === "viewpoint" && !Object.keys(element.tags).some(key => !NAME_AND_BOOKKEEPING.test(key))) nameOnly.add(record);
  }
  if (!nameOnly.size) return mapped;
  // Anyone can call a spot a viewpoint, and a haulage firm in Chiang Mai is one
  // on the map. Most that state nothing but a name are real, so they stand where
  // they are the only ones; one near them, or nearer the start, that says more
  // about itself goes before them.
  const described = mapped.filter(record => record.type === "viewpoint" && !nameOnly.has(record));
  return mapped.filter(record => !nameOnly.has(record) || !described.some(other =>
    distanceKm(record, other) <= NAME_ONLY_YIELDS_KM || distanceKm(origin, other) < distanceKm(origin, record)));
}
const NAME_AND_BOOKKEEPING = /^(name|tourism|source(:.*)?|note|fixme|created_by|check_date(:.*)?|survey:date)$/i;
const NAME_ONLY_YIELDS_KM = 2;

function balanceMappedRecords(mapped, limit, origin, { requestedIntents = [], walkingTargetBand = null, availabilityWindow = null } = {}) {
  // Night markets stand beside the cut: a town with many must not lose its
  // museums to them, nor a dense one its only night market to restaurants.
  const markets = mapped.filter(isNightMarket);
  if (markets.length) {
    return [...balanceMappedRecords(mapped.filter(record => !markets.includes(record)), limit, origin,
      { requestedIntents, walkingTargetBand, availabilityWindow }),
    ...bestNightMarkets(markets, requestedIntents.includes("night_markets") || asksForMarkets(requestedIntents) ? NIGHT_MARKETS_ASKED_FOR : NIGHT_MARKETS_KEPT,
      { weekday: normalizeAvailabilityWindow(availabilityWindow)?.weekday, distanceOf: record => distanceKm(origin, record) })];
  }
  const ranked = rankMappedRecords(mapped, origin, availabilityWindow);
  if (mapped.length <= limit) return ranked;

  const intents = normalizeRequestedIntents(requestedIntents);
  if (intents.length) {
    const exactIntents = intents.filter(intent => STABLE_PLACE_INTEREST_ROLES[intent]);
    const covers = (record, intent) => matchCandidateToIntent(record, intent).level === 'strong';
    const level = record => intents.some(intent => matchCandidateToIntent(record, intent).level === 'strong') ? 2
      : intents.some(intent => matchCandidateToIntent(record, intent).level === 'weak') ? 1 : 0;
    const window = normalizeAvailabilityWindow(availabilityWindow);
    const usable = record => record.operational_status !== 'inactive' &&
      (!window || evaluateOpeningHoursForWindow(record.opening_hours, window).eligible !== false);
    const selected = [];
    for (const tier of [5, 4, 3, 2, 1, 0]) {
      if (selected.length >= limit) break;
      const group = ranked.filter(record => level(record) + (usable(record) ? 3 : 0) === tier);
      const representatives = exactInterestRepresentatives(group,
        exactIntents.filter(intent => !selected.some(record => covers(record, intent))), covers);
      selected.push(...representatives.slice(0, limit - selected.length));
      // Reuse the category/reach balancing within the requested union. This
      // preserves minority interests as well as repeated same-interest depth.
      // Known closed/inactive matches cannot consume the positive quota; their
      // source facts remain available behind viable options, never reopened.
      selected.push(...balanceMappedRecords(group.filter(record => !representatives.includes(record)),
        limit - selected.length, origin, { walkingTargetBand, availabilityWindow }));
    }
    // A day of nothing but food is a coffee, a lunch and a dinner. In a dense
    // centre tables alone fill this cut; the nearest café takes its last place,
    // as the directory's own cut already keeps one of each kind.
    if (intents.length === 1 && intents[0] === 'food' && limit > 1 && !selected.some(isCafe)) {
      const cafe = ranked.find(record => isCafe(record) && usable(record));
      if (cafe) selected.splice(limit - 1, 1, cafe);
    }
    return selected;
  }

  // Category-balanced round-robin: a food-dense centre must not crowd out the
  // single scenic anchor. Buckets keep response order; we take one per category
  // per round until the limit is reached. Deterministic given the input order.
  const buckets = new Map();
  for (const record of ranked) {
    const category = TYPE_CATEGORY[record.type] || "other";
    if (!buckets.has(category)) buckets.set(category, []);
    buckets.get(category).push(record);
  }
  // With a walking budget each category offers its records across the
  // walkable disc (shared reach rings), not nearest-first: Overpass returned
  // them from the whole budget aperture, and a nearest-25 cut in a dense centre
  // keeps a few hundred metres of it. Other sources can then corroborate
  // places at walking distance, not only beside the anchor. No budget keeps
  // today's proximity order for nearby surfaces.
  const band = normalizeWalkingTargetBand(walkingTargetBand);
  if (band && Number.isFinite(origin?.lat) && Number.isFinite(origin?.lng)) {
    for (const [category, bucket] of buckets) {
      const position = new Map(bucket.map((record, index) => [record, index]));
      buckets.set(category, interleaveAcrossWalkingReach(bucket, {
        walkingTargetBand: band,
        ringOf: (record) => walkingReachRing(distanceKm(origin, record)),
        compare: (left, right) => position.get(left) - position.get(right),
      }));
    }
  }
  const order = [...buckets.keys()]; // first-seen category order — deterministic
  const balanced = [];
  let round = 0;
  while (balanced.length < limit) {
    let tookOne = false;
    for (const category of order) {
      const bucket = buckets.get(category);
      if (round < bucket.length) {
        balanced.push(bucket[round]);
        tookOne = true;
        if (balanced.length >= limit) break;
      }
    }
    if (!tookOne) break; // all buckets exhausted
    round += 1;
  }
  return preserveCapacityFrontier(balanced, ranked, limit, origin, walkingTargetBand);
}

function mappingsForRequestedIntents(requestedIntents = []) {
  if (!requestedIntents.length) return OSM_TAG_MAP;
  const requested = new Set(requestedIntents);
  const mappings = OSM_TAG_MAP.filter((mapping) =>
    (mapping === MARKETPLACE && requested.has("night_markets")) || [...requested].some(
      (intent) => matchCandidateToIntent({ type: mapping.type, tags: mapping.tags }, intent).level === "strong",
    ),
  );
  return mappings.length ? mappings : OSM_TAG_MAP;
}

// Which extract snapshots the kept map records came from. `passes` lists the
// answered passes in the order their records were merged; a record that two
// passes share is the first pass's record. Null when no kept record came
// from an extract.
function mapSnapshotLabel(selected, passes) {
  const origin = new Map();
  for (const pass of passes) {
    for (const record of Array.isArray(pass?.records) ? pass.records : []) {
      if (record && !origin.has(record.id)) origin.set(record.id, pass.snapshot || null);
    }
  }
  const extracts = new Map();
  let live = false;
  for (const record of Array.isArray(selected) ? selected : []) {
    if (!record || !origin.has(record.id)) continue;
    const snapshot = origin.get(record.id);
    if (!snapshot) {
      live = true;
      continue;
    }
    extracts.set(`${snapshot.region}|${snapshot.data_timestamp}`, {
      region: snapshot.region,
      data_timestamp: snapshot.data_timestamp,
    });
  }
  if (!extracts.size) return null;
  return {
    extracts: [...extracts.values()].sort((a, b) =>
      a.data_timestamp.localeCompare(b.data_timestamp) || a.region.localeCompare(b.region)),
    includes_live_answer: live,
  };
}

function mergeLoaderRecords(first, wider, limit, origin, { requestedIntents = [], walkingTargetBand = null, availabilityWindow = null } = {}) {
  const deduped = [];
  const ids = new Set();
  for (const record of [...(Array.isArray(first) ? first : []), ...(Array.isArray(wider) ? wider : [])]) {
    if (!record || ids.has(record.id)) continue;
    ids.add(record.id);
    deduped.push(record);
  }
  const selected = balanceMappedRecords(deduped, limit, origin, { requestedIntents, walkingTargetBand, availabilityWindow });
  return withLoaderStatus(
    selected,
    selected.length ? `loaded:${selected.length}` : first?.loader_status || wider?.loader_status || "loaded:0",
    first?.loader_error || wider?.loader_error || null,
  );
}

function isWiderSupplyBetter(first, combined, {
  requestedIntents = [],
  origin = null,
  walkingTargetBand = null,
  trigger = null,
  availabilityWindow = null,
} = {}) {
  const window = normalizeAvailabilityWindow(availabilityWindow);
  if (trigger === 'requested_opening_gap' && window) {
    return supplyScore(confirmedOpenRecords(combined, window), requestedIntents) >
      supplyScore(confirmedOpenRecords(first, window), requestedIntents);
  }
  if (!["walking_target_capacity_gap", "requested_intent_and_capacity_gap"].includes(trigger)) {
    return supplyScore(combined, requestedIntents) > supplyScore(first, requestedIntents);
  }

  const initialSupply = supplyProfile(first, requestedIntents);
  const combinedSupply = supplyProfile(combined, requestedIntents);
  const coverageNotWorse =
    combinedSupply.requested_intents_covered.length >= initialSupply.requested_intents_covered.length &&
    combinedSupply.requested_intents_partial.length >= initialSupply.requested_intents_partial.length &&
    combinedSupply.category_count >= initialSupply.category_count;
  if (!coverageNotWorse) return false;

  const initial = dayCapacityProfile(first, { origin, walkingTargetBand });
  const expanded = dayCapacityProfile(combined, { origin, walkingTargetBand });
  const capacityImproved = (
    (expanded.can_support_target === true && initial.can_support_target !== true) ||
    expanded.candidate_span_km >= initial.candidate_span_km + MIN_CAPACITY_SPAN_IMPROVEMENT_KM
  );
  if (trigger === "walking_target_capacity_gap") return capacityImproved;

  return capacityImproved || requestedCoverageRank(combinedSupply) > requestedCoverageRank(initialSupply);
}

function requestedCoverageRank(profile) {
  return profile.requested_intents_covered.length * 2 + profile.requested_intents_partial.length;
}

function rankMappedRecords(records, origin, availabilityWindow = null) {
  const window = normalizeAvailabilityWindow(availabilityWindow);
  const availabilityRank = record => {
    if (!window) return 0;
    const status = evaluateOpeningHoursForWindow(record.opening_hours, window).status;
    return status === 'available_in_window' ? 0 : status === 'unknown' ? 1 : 2;
  };
  if (!origin || !Number.isFinite(origin.lat) || !Number.isFinite(origin.lng)) return records;
  if (!window) return [...records].sort((a, b) =>
    operationalRecordRank(a) - operationalRecordRank(b) ||
    Number(a.chain === true) - Number(b.chain === true) ||
    distanceKm(origin, a) - distanceKm(origin, b) ||
    String(a.id).localeCompare(String(b.id)),
  );
  return [...records].sort((a, b) =>
    availabilityRank(a) - availabilityRank(b) ||
    operationalRecordRank(a) - operationalRecordRank(b) ||
    Number(a.chain === true) - Number(b.chain === true) ||
    distanceKm(origin, a) - distanceKm(origin, b) ||
    String(a.id).localeCompare(String(b.id)),
  );
}

function operationalRecordRank(record) {
  if (record?.operational_status === "source_indicated_active") return 0;
  if (record?.operational_status === "unknown") return 1;
  return 2;
}

function withLoaderStatus(records, status, error) {
  const output = Array.isArray(records) ? records : [];
  Object.defineProperty(output, "loader_status", {
    value: status,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(output, "loader_error", {
    value: error,
    enumerable: false,
    configurable: true,
  });
  return output;
}

function withLoaderMetadata(records, metadata) {
  const output = Array.isArray(records) ? records : [];
  Object.defineProperty(output, "loader_metadata", {
    value: metadata && typeof metadata === "object" ? metadata : null,
    enumerable: false,
    configurable: true,
  });
  return output;
}

function summarizeSpatialScope(scope) {
  return {
    source: scope.source,
    kind: scope.kind,
    collection_mode: scope.collection_mode,
    diagonal_km: scope.diagonal_km,
  };
}

function safeLoaderToken(value) {
  return typeof value === "string" && /^[a-z0-9_:-]{1,80}$/.test(value) ? value : "provider_failed";
}

function normalizeAnchorMode(value) {
  return ["coordinates", "place"].includes(String(value)) ? String(value) : "unknown";
}

function distanceKm(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// Per-endpoint politeness for one loader (one per process in the app): at most
// OVERPASS_MAX_CONCURRENT_QUERIES in flight, and a pause after the provider says
// "slow down" (429/503/504, honouring Retry-After and doubling while it
// repeats), "not you" (403/406, manual bans) or cannot be connected to at all
// (refused or connect timeout: how an IP ban looks, and each attempt otherwise
// costs a request ~10 s). An actually started query exceeding its own total
// deadline has a separate short hold; unrelated upstream aborts and other
// errors keep their former behaviour. A paused endpoint fails fast, so cached,
// stale and other-source rescue paths still answer.
function createOverpassGate({ now, maxWaitMs }) {
  const endpoints = new Map();
  const state = (endpoint) => {
    if (!endpoints.has(endpoint)) {
      endpoints.set(endpoint, { pausedUntil: 0, reason: null, strikes: 0, active: 0, waiters: [], idle: [] });
    }
    return endpoints.get(endpoint);
  };
  const pause = (entry, ms, reason) => {
    entry.strikes += 1;
    entry.pausedUntil = Math.max(entry.pausedUntil, now() + ms);
    entry.reason = reason;
  };
  return {
    pausedReason(endpoint) {
      const entry = state(endpoint);
      return now() < entry.pausedUntil ? entry.reason : null;
    },
    acquire(endpoint) {
      const entry = state(endpoint);
      if (entry.active < OVERPASS_MAX_CONCURRENT_QUERIES) {
        entry.active += 1;
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        const waiter = { resolve };
        waiter.timer = setTimeout(() => {
          entry.waiters = entry.waiters.filter((candidate) => candidate !== waiter);
          resolve(false);
        }, maxWaitMs);
        entry.waiters.push(waiter);
      });
    },
    release(endpoint) {
      const entry = state(endpoint);
      const next = entry.waiters.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve(true);
      } else {
        entry.active = Math.max(0, entry.active - 1);
        if (!entry.active) for (const settle of entry.idle.splice(0)) settle();
      }
    },
    // For a question that must never stand in the way of another: true once
    // nothing has been in flight for a moment (a day's map may be read in two
    // steps), false when that took longer than any query may.
    async whenIdle(endpoint) {
      const entry = state(endpoint);
      const wait = (ms, register) => new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        register?.(() => { clearTimeout(timer); resolve(); });
      });
      for (const until = Date.now() + maxWaitMs; Date.now() < until;) {
        if (entry.active) await wait(until - Date.now(), (settle) => entry.idle.push(settle));
        else {
          await wait(IDLE_MOMENT_MS);
          if (!entry.active) return true;
        }
      }
      return false;
    },
    observeSuccess(endpoint) {
      const entry = state(endpoint);
      entry.strikes = 0;
      entry.reason = null;
    },
    observeStatus(endpoint, response) {
      const entry = state(endpoint);
      const status = Number(response?.status);
      if (status === 429 || status === 503 || status === 504) {
        const backoff = Math.min(
          OVERPASS_RATE_LIMIT_BACKOFF_MS * 2 ** Math.min(entry.strikes, 10),
          OVERPASS_RATE_LIMIT_BACKOFF_CAP_MS,
        );
        // The 30-minute cap bounds our own exponential backoff. An explicit
        // provider Retry-After takes precedence, bounded separately to six
        // hours; never reinterpret that cap as permission to retry earlier.
        pause(entry, Math.max(backoff, retryAfterMs(response, now())), "provider_rate_limited");
      } else if (status === 403 || status === 406) {
        pause(entry, OVERPASS_REJECTED_PAUSE_MS, "provider_rejected_client");
      } else if (status === 500 || status === 502) {
        // A server/gateway failure is neither a query answer nor an IP ban.
        // Keep a short quiet period (or explicit Retry-After), without strikes.
        const until = now() + Math.max(OVERPASS_RATE_LIMIT_BACKOFF_MS, retryAfterMs(response, now()));
        if (until > entry.pausedUntil) {
          entry.pausedUntil = until;
          entry.reason = "provider_unavailable";
        }
      }
    },
    observeQueryTimeout(endpoint) {
      const entry = state(endpoint);
      const at = now();
      // This attempt exhausted its real queue+transport budget. Briefly stop
      // repeated cold queries; do not classify it as a connect failure/IP ban,
      // increment exponential strikes, or overwrite a stronger provider pause.
      if (at >= entry.pausedUntil) {
        entry.pausedUntil = at + OVERPASS_RATE_LIMIT_BACKOFF_MS;
        entry.reason = "provider_timed_out";
      }
    },
    observeError(endpoint, error) {
      if (!isConnectFailure(error)) return;
      const entry = state(endpoint);
      pause(
        entry,
        Math.min(OVERPASS_UNREACHABLE_PAUSE_MS * 2 ** Math.min(entry.strikes, 10), OVERPASS_REJECTED_PAUSE_MS),
        "provider_unreachable",
      );
    },
  };
}

function retryAfterMs(response, nowMs) {
  const raw = response?.headers?.get?.("retry-after");
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(seconds * 1000, OVERPASS_REJECTED_PAUSE_MS));
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - nowMs, OVERPASS_REJECTED_PAUSE_MS)) : 0;
}

// No TCP connection at all, as Node's fetch reports it: refused, or (when an
// address family hangs) undici's connect timeout. Never a slow query.
const CONNECT_FAILURE_CODES = new Set(["ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);
function isConnectFailure(error) {
  for (let current = error, depth = 0; current && depth < 4; current = current.cause, depth += 1) {
    if (CONNECT_FAILURE_CODES.has(current.code)) return true;
    if (Array.isArray(current.errors) && current.errors.some((inner) => CONNECT_FAILURE_CODES.has(inner?.code))) return true;
  }
  return false;
}

function classifyFetchError(error) {
  const name = typeof error?.name === "string" ? error.name.toLowerCase() : "";
  const message = typeof error?.message === "string" ? error.message.toLowerCase() : "";
  if (name.includes("abort") || message.includes("abort") || message.includes("timeout")) {
    return "timeout_or_abort";
  }
  return "fetch_error";
}

// `given` classifies a row another source identified on the map (see
// place-significance.js); everything else about the row is read the same way.
function mapOsmElement(element, given = null) {
  if (!element || typeof element !== "object") return null;
  const tags = element.tags && typeof element.tags === "object" ? element.tags : null;
  if (!tags) return null;

  const name = typeof tags.name === "string" ? tags.name.replace(/\s+/g, " ").trim() : "";
  if (!name) return null; // no name → not a place

  const coords = resolveElementCoords(element);
  if (!coords) return null; // no coords → cannot become a place target

  // Often passed straight to Array.map, whose second argument is an index.
  const mapping = given && typeof given === "object" ? given : findOsmMapping(tags);
  if (!mapping) return null; // not an intent-mapped category

  const elementType = String(element.type || "node").toLowerCase();
  const osmId = element.id;
  if (osmId === undefined || osmId === null) return null;

  const sources = [
    {
      provider: "osm",
      family: "map",
      tier: "inferred",
      url: `https://www.openstreetmap.org/${elementType}/${osmId}`,
    },
  ];

  // Wikidata corroboration: when the OSM element itself links to a Wikidata
  // entity, emit a SECOND source claim from the `open_knowledge` family (linked
  // open knowledge graph) — that's how a single OSM element can carry real
  // provenance diversity. `open_knowledge` is deliberately NOT `community`: it
  // must add diversity without inheriting community/local-lens calibration.
  // Without this second source the candidate stays single-family and is gated
  // out by the existing gates — OSM alone never becomes a user-facing move.
  const wikidataId = typeof tags.wikidata === "string" ? tags.wikidata.trim() : "";
  if (/^Q\d+$/.test(wikidataId)) {
    sources.push({
      provider: "wikidata",
      family: "open_knowledge",
      tier: "inferred",
      url: `https://www.wikidata.org/wiki/${wikidataId}`,
    });
  }

  // Chain signal (#272): the OSM `brand` / `brand:wikidata` TAG is the signal —
  // never name-string matching. Chains stay valid candidates (sparse fallback);
  // downstream composition may prefer non-chain options, never ban them.
  const brandName = typeof tags.brand === "string" && tags.brand.trim() ? tags.brand.trim() : null;
  const brandWikidata = typeof tags["brand:wikidata"] === "string" && tags["brand:wikidata"].trim();
  const website = firstHttpUrl(tags.website, tags["contact:website"]);
  const street = typeof tags['addr:street'] === 'string' ? tags['addr:street'].trim() : '';
  const houseNumber = typeof tags['addr:housenumber'] === 'string' ? tags['addr:housenumber'].trim() : '';
  const sourceAddress = street && houseNumber && street.length <= 120 && houseNumber.length <= 24 &&
    !/[\r\n]/.test(street + houseNumber)
    ? { street, house_number: houseNumber } : null;
  const openingHours = normalizeOpeningHours(tags.opening_hours);
  const sourceNameAliases = normalizeSourceNameAliases(
    [tags.alt_name, tags.official_name].filter((value) => typeof value === "string")
      .flatMap((value) => value.split(";")),
  ).filter((value) => value !== name);
  const operational = extractOsmOperationalMetadata(tags, { website, openingHours });
  const nightMarket = mapping.type === MARKETPLACE.type && tags.amenity === MARKETPLACE.value ? nightMarketKind({ names: [tags.name, tags["name:en"], tags.alt_name],
    openingHours, marked: tags.marketplace === "night_market" }) : null;
  const details = nightMarket ? normalizePlaceDetails({ kind: nightMarket }, NIGHT_MARKET_TYPE) : osmPlaceDetails(tags, mapping.type);
  const readableName = osmReadableNames(tags);
  const visitFacts = osmVisitFacts(tags);

  return {
    id: `osm-${elementType}-${osmId}`,
    name,
    type: nightMarket ? NIGHT_MARKET_TYPE : mapping.type,
    lat: coords.lat,
    lng: coords.lng,
    tags: details?.kind === 'swimming_prohibited' ? mapping.tags.filter(tag => tag !== 'bathing') : mapping.tags.slice(),
    sources,
    chain: Boolean(brandName || brandWikidata),
    brand: brandName,
    operational_status: operational.status,
    operational_reasons: operational.reasons,
    // Source-owned operational metadata only. It does not raise place trust.
    // The website may seed bounded source discovery; opening hours may only
    // exclude a candidate when trusted local-time evaluation proves no overlap.
    ...(website ? { website } : {}),
    ...(sourceAddress ? { source_address: sourceAddress } : {}),
    ...(details ? { place_details: details } : {}),
    ...(visitFacts ? { visit_facts: visitFacts } : {}),
    ...(["restaurant", "street-food"].includes(mapping.type) && osmTable(tags) ? { table: osmTable(tags) } : {}),
    ...(sourceNameAliases.length ? { source_name_aliases: sourceNameAliases } : {}),
    ...(readableName ? { readable_name: readableName } : {}),
    ...(openingHours ? { opening_hours: openingHours } : {}),
    ...(tags.amenity === "marketplace" ? {
      osm_marketplace: true,
      osm_market_hall: tags.building === "marketplace" || tags.indoor === "yes",
    } : {}),
  };
}

function osmPlaceDetails(tags, type) {
  const bathingPlace = ['swimming_area', 'bathing_place'].includes(tags.leisure) ||
    (tags.natural === 'beach' && tags.swimming === 'yes');
  const kind = tags.shop === 'antiques' ? 'antiques'
    : tags.shop === 'bakery' ? 'bakery'
    : tags.amenity === 'cafe' ? 'cafe'
    : tags.tourism === 'museum' && tags.museum === 'art' ? 'art_museum'
    : tags.tourism === 'museum' && tags.museum === 'history' ? 'history_museum'
    : tags.tourism === 'museum' && tags.museum === 'children' ? 'childrens_museum'
    : tags.tourism === 'museum' && tags.museum === 'person' ? 'biographical_museum'
    : tags.tourism === 'gallery' ? 'art_gallery'
    : tags.leisure === 'nature_reserve' ? 'nature_reserve'
    : tags.leisure === 'garden' && tags['garden:type'] === 'botanical' ? 'botanical_garden'
    : type === 'beach' && tags.swimming === 'no' ? 'swimming_prohibited'
    : bathingPlace ? 'bathing_place'
    : tags.amenity === 'marketplace' ? 'marketplace'
    : tags.amenity === 'biergarten' ? 'beer_place' : null;
  return normalizePlaceDetails({ kind }, type);
}

function extractOsmOperationalMetadata(tags, { website = null, openingHours = null } = {}) {
  const reasons = [];
  const lifecyclePrefixes = ["disused", "abandoned", "demolished", "removed", "razed"];
  for (const [key, rawValue] of Object.entries(tags || {})) {
    const normalizedKey = String(key || "").trim().toLowerCase();
    const value = String(rawValue || "").trim().toLowerCase();
    if (!value || ["no", "false", "0"].includes(value)) continue;
    if (lifecyclePrefixes.some((prefix) => normalizedKey === prefix || normalizedKey.startsWith(`${prefix}:`))) {
      reasons.push(`osm_lifecycle_${normalizedKey.split(":", 1)[0]}`);
    }
  }
  const construction = String(tags?.construction || "").trim().toLowerCase();
  if (construction && !["no", "false", "0"].includes(construction)) {
    reasons.push("osm_lifecycle_construction");
  }
  if (/^(?:closed|off)$/i.test(String(openingHours || "").trim())) {
    reasons.push("osm_opening_hours_explicitly_closed");
  }
  if (reasons.length) {
    return { status: "inactive", reasons: [...new Set(reasons)] };
  }

  const activeSignals = [];
  if (openingHours) activeSignals.push("operational_opening_hours_present");
  if (website) activeSignals.push("operational_website_present");
  return {
    status: activeSignals.length ? "source_indicated_active" : "unknown",
    reasons: activeSignals,
  };
}

function firstHttpUrl(...values) {
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    try {
      const url = new URL(value.trim());
      if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
    } catch (_error) {
      // Invalid source-owned website atoms are ignored, never repaired.
    }
  }
  return null;
}

function resolveElementCoords(element) {
  if (Number.isFinite(element.lat) && Number.isFinite(element.lon)) {
    return { lat: element.lat, lng: element.lon };
  }
  const center = element.center && typeof element.center === "object" ? element.center : null;
  if (center && Number.isFinite(center.lat) && Number.isFinite(center.lon)) {
    return { lat: center.lat, lng: center.lon };
  }
  return null;
}

function findOsmMapping(tags) {
  for (const mapping of OSM_TAG_MAP) {
    if (tags[mapping.key] === mapping.value &&
        Object.entries(mapping.and || {}).every(([key, value]) => tags[key] === value)) return mapping;
  }
  return null;
}

/**
 * Read PARRANDA_OPEN_DATA_LOADER from the env at call time (not module load)
 * so tests can flip it deterministically and so a fresh `buildApp()` reflects
 * current config. Returns null when not "enabled", so the default `buildApp()`
 * with no override has no loader — production opts in explicitly.
 */
function resolveDefaultOpenDataLoader(env = process.env) {
  const flag = String(env?.PARRANDA_OPEN_DATA_LOADER || "").toLowerCase();
  if (flag !== "enabled" && flag !== "1" && flag !== "true") return null;
  // Wrap the live Overpass loader in a persistent-capable cache so a deploy can
  // turn it on without re-hitting Overpass on every request. File-backed when
  // PARRANDA_CACHE_DIR is set (point it at a mounted disk to survive redeploys);
  // in-memory + de-duping otherwise.
  const ttlMs = Number(env?.PARRANDA_SOURCE_CACHE_TTL_MS);
  const staleRaw = env?.PARRANDA_SOURCE_CACHE_STALE_IF_ERROR_MS;
  const parsedStaleMs = staleRaw === undefined || staleRaw === null || staleRaw === "" ? null : Number(staleRaw);
  const staleIfErrorMs = Number.isFinite(parsedStaleMs) && parsedStaleMs >= 0
    ? parsedStaleMs
    : DEFAULT_STALE_IF_ERROR_MS;
  const cache = createSourceCache({
    namespace: "overpass",
    dir: env?.PARRANDA_CACHE_DIR || null,
    ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : undefined,
  });
  // Deploy-overridable Overpass mirror set (comma-separated) for cold-load
  // failover; defaults to the built-in primary + fallback mirror.
  const endpointsRaw = String(env?.PARRANDA_OVERPASS_ENDPOINTS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  // Optional local OpenStreetMap read path, off unless a directory built by
  // `scripts/build-osm-extract.js` is configured. Places it does not cover
  // are asked from Overpass as before. A store answers however old it is;
  // PARRANDA_OSM_EXTRACT_MAX_AGE_DAYS sets a limit only when given.
  const extractDir = String(env?.PARRANDA_OSM_EXTRACT_DIR || "").trim();
  const extractMaxAgeDays = Number(env?.PARRANDA_OSM_EXTRACT_MAX_AGE_DAYS);
  const localSource = extractDir
    ? createOsmExtractStore({
        dir: extractDir,
        ...(Number.isFinite(extractMaxAgeDays) && extractMaxAgeDays > 0
          ? { maxAgeMs: extractMaxAgeDays * 24 * 60 * 60 * 1000 } : {}),
      })
    : null;
  // "Lokalt först 1": a covered place is answered from the whole disc unless
  // the operator rolls it back to the bounded plan everywhere.
  const wholeDiscFlag = String(env?.PARRANDA_OSM_WHOLE_DISC || "").trim().toLowerCase();
  const osmLoader = createOpenDataLoader({
    cache,
    staleIfErrorMs,
    wholeDisc: !["disabled", "off", "false", "0"].includes(wholeDiscFlag),
    ...(endpointsRaw.length ? { endpoints: endpointsRaw } : {}),
    ...(localSource ? { localSource } : {}),
  });

  // Optional SECOND open source family: Wikidata notable places. When enabled,
  // both sources are queried (each independently cached) and concatenated; the
  // downstream entity-resolution merges OSM↔Wikidata duplicates so a place both
  // sources know carries two families (`map` + `open_knowledge`) → real
  // cross-source consensus past the single-family ceiling the reducer enforces.
  const wikiFlag = String(env?.PARRANDA_WIKIDATA_SOURCE || "").toLowerCase();
  const wikiEnabled = wikiFlag === "enabled" || wikiFlag === "1" || wikiFlag === "true";
  // Label-language priority (local first) so Wikidata names match local OSM
  // names for entity-resolution. Configurable per deploy; multi-city per-request
  // locale resolution is a follow-up.
  const labelLanguages = String(env?.PARRANDA_WIKIDATA_LABEL_LANGS || "en")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  let wikiSource = null;
  if (wikiEnabled) {
    const wikiRaw = createWikidataSource({ labelLanguages });
    if (typeof wikiRaw === "function") {
      const wikiCache = createSourceCache({
        namespace: WIKIDATA_CACHE_NAMESPACE,
        dir: env?.PARRANDA_CACHE_DIR || null,
        ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : undefined,
      });
      wikiSource = createBackgroundSource({
        cache: createWikidataAttestingCache(wikiCache, WIKIDATA_CACHE_NAMESPACE),
        keyFor: ({ lat, lng } = {}) => `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}`,
        load: wikiRaw,
        // Start only after the primary has selected its regional cluster.
        // Wikidata remains optional, non-blocking corroboration when primary
        // supply exists; an empty/failed primary can await this same job as
        // fallback within the existing lifecycle deadline (never reacquire it).
        // Its producer is owned by active lifecycle consumers and aborted
        // when the last one leaves, just like primary background supply.
        eager: false,
        waitForCompletion: false,
        shouldStore: value => Array.isArray(value) && value.length > 0,
      });
    }
  }

  // Overture is a global structured place directory, independent from the OSM
  // map family. Its cold GeoParquet read also stays out of the route request:
  // first visit starts a bounded warm; a repeat receives the cached rows. This
  // removes Overpass as a single point of failure without pretending Overture's
  // internal contributing datasets are multiple independent Parranda sources.
  const overtureFlag = String(env?.PARRANDA_OVERTURE_SOURCE || "").toLowerCase();
  const overtureEnabled = overtureFlag === "enabled" || overtureFlag === "1" || overtureFlag === "true";
  let overtureSource = null;
  if (overtureEnabled) {
    const overtureRaw = createOvertureSource({
      cacheDir: env?.PARRANDA_CACHE_DIR || null,
      radiusKm: Number(env?.PARRANDA_OVERTURE_RADIUS_KM) || undefined,
      limit: Number(env?.PARRANDA_OVERTURE_LIMIT) || undefined,
      minConfidence: Number(env?.PARRANDA_OVERTURE_MIN_CONFIDENCE) || undefined,
    });
    const overtureCache = createSourceCache({
      // v6 retains the same stratified sample plus pinned source/query proof.
      // Bare v5 arrays cannot be revalidated, so remain in their old namespace.
      namespace: "overture-v6",
      dir: env?.PARRANDA_CACHE_DIR || null,
      ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : undefined,
    });
    overtureSource = createOvertureBackgroundSource({ source: overtureRaw,
      cache: createOvertureSampleCache({ cache: overtureCache, validateReceipt: overtureRaw.validateReceipt,
        validatePreviousReceipt: overtureRaw.validatePreviousReceipt }) });
  }

  // Official Swedish place supply through Visit Sweden's documented NAPI
  // search endpoint. Unlike the slow bulk/catalog sources, one bounded bbox
  // request is started alongside Overpass and cached persistently. It may add
  // display ideas by itself, but it is deliberately not an early primary
  // rescue: the normal merge must get a chance to corroborate exact identities
  // across independent families before the shared route gates promote them.
  const visitSwedenFlag = String(env?.PARRANDA_VISIT_SWEDEN_SOURCE || "").toLowerCase();
  const visitSwedenEnabled = visitSwedenFlag === "enabled" || visitSwedenFlag === "1" || visitSwedenFlag === "true";
  let visitSwedenSource = null;
  if (visitSwedenEnabled) {
    const visitSwedenRaw = createVisitSwedenNapiSource({
      radiusKm: Number(env?.PARRANDA_VISIT_SWEDEN_RADIUS_KM) || undefined,
      limit: Number(env?.PARRANDA_VISIT_SWEDEN_LIMIT) || undefined,
    });
    const visitSwedenCache = createSourceCache({
      namespace: "visit-sweden-napi-v1",
      dir: env?.PARRANDA_CACHE_DIR || null,
      ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : undefined,
    });
    visitSwedenSource = createCachedVisitSwedenNapiSource({
      source: visitSwedenRaw,
      cache: visitSwedenCache,
    });
  }

  // One gate for everything asked of the map's planet graph: its budget is per
  // client, so a refusal to one question is a refusal to the next.
  const mapGraphGate = createMapGraphGate();

  // Which of the places nearby people travel to see. Follows the Wikidata
  // switch (the same family of services) unless it is turned off by name.
  const significanceFlag = String(env?.PARRANDA_PLACE_SIGNIFICANCE || "").trim().toLowerCase();
  const significanceSource = wikiEnabled && !["disabled", "off", "false", "0"].includes(significanceFlag)
    ? createCachedPlaceSignificanceSource({
        source: createPlaceSignificanceSource({ mapElement: mapOsmElement, graphGate: mapGraphGate, askMap: osmLoader.askMap,
          lookup: require("./place-resolver").createSharedMapLookup({ env }) }),
        attest: rows => attestPublicPlaceRecords(rows, "osm"),
        prepare: rows => require("../place-media/prepare").prepareSightMedia(rows),
        cache: createSourceCache({
          namespace: SIGNIFICANCE_CACHE_NAMESPACE,
          dir: env?.PARRANDA_CACHE_DIR || null,
          ttlMs: SIGNIFICANCE_TTL_MS,
        }),
      })
    : null;

  // The same map through its planet graph, for the kinds a failed map read left
  // out. On with any of the sources above; PARRANDA_OSM_GRAPH=disabled turns it off.
  const graphFlag = String(env?.PARRANDA_OSM_GRAPH || "").trim().toLowerCase();
  const mapGraphSource = ["disabled", "off", "false", "0"].includes(graphFlag) ? null
    : createMapGraphSource({ gate: mapGraphGate, cache: createSourceCache({
        namespace: OSM_GRAPH_CACHE_NAMESPACE,
        dir: env?.PARRANDA_CACHE_DIR || null,
        ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : undefined,
      }) });

  const loader = !wikiSource && !overtureSource && !visitSwedenSource && !significanceSource
    ? osmLoader : composeOpenDataLoaders(osmLoader, wikiSource, overtureSource, visitSwedenSource, { significanceSource, mapGraphSource });
  const { createOperatorVisitEnricher } = require('./operator-visit-evidence');
  loader.enrich = createOperatorVisitEnricher({ env });
  // The Live schedule reader reuses this same cached map acquisition without
  // starting the independent knowledge/directory/official place suppliers.
  Object.defineProperty(loader, "loadOsmPlaces", { value: osmLoader });
  // A place the reader asks for by name is read from the same extract.
  if (localSource) Object.defineProperty(loader, "localPlaces", { value: localSource });
  return loader;
}

// The map's planet graph (osm-graph-source.js) under this loader's own rules:
// the same tags an interest is answered by, the same mapping and balancing, and
// its own provider gate, so a refusal there is obeyed the way Overpass's is.
const MAP_GRAPH_WAIT_MS = 9000;
const createMapGraphGate = ({ now = () => Date.now(), maxWaitMs = MAP_GRAPH_WAIT_MS } = {}) => createOverpassGate({ now, maxWaitMs });
function createMapGraphSource({ cache = null, fetcher, now = () => Date.now(), timeoutMs, gate = createMapGraphGate({ now, maxWaitMs: timeoutMs }) } = {}) {
  return createOsmGraphSource({
    ...(fetcher ? { fetcher } : {}), ...(timeoutMs ? { timeoutMs } : {}), cache,
    gate,
    selectorsFor: intent => intent === "night_markets" ? [MARKETPLACE]
      : OSM_TAG_MAP.filter(({ type, tags }) => matchCandidateToIntent({ type, tags }, intent).level !== "none"),
    toRecords: (elements, { origin, intents }) => balanceMappedRecords(withoutUnaskedMarkets(mapOsmPayload({ elements }, origin), intents),
      DEFAULT_LIMIT, origin, { requestedIntents: intents }),
    attest: rows => attestPublicPlaceRecords(rows, "osm"),
  });
}

// Overture caches one stratified sample per anchor window; every request then
// selects its own bounded output from it (preferences + walking budget). A
// changed Kort/Lagom/Lång budget or preference set therefore re-selects from
// the same cached evidence instead of starting another GeoParquet query, and
// the selection can never be a different window's leftovers.
function createOvertureBackgroundSource({ source, cache }) {
  const sampleKey = typeof source?.sampleKey === "string" ? source.sampleKey : "default";
  const keyFor = typeof source.cacheKeyFor === 'function' ? source.cacheKeyFor
    : ({ lat, lng } = {}) => `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}:${sampleKey}`;
  const background = createBackgroundSource({
    cache,
    keyFor,
    load: (anchor) => source.acquire({ ...anchor, previousSample: cache.previous?.(keyFor(anchor)) || null }),
  });
  const forRequest = (rows, anchor = {}, request = {}) => {
    const selection = {
      lat: anchor.lat, lng: anchor.lng,
      requestedIntents: normalizeRequestedIntents(request.requestedIntents),
      walkingTargetBand: request.walkingTargetBand,
      heldIds: Array.isArray(request.heldCandidateIds) ? request.heldCandidateIds : [],
    };
    const retainedSample = [...rows];
    const select = (primary, known = []) => {
      const selected = source.select(retainedSample, { ...selection, corroborationRecords: primary, knownRecords: known });
      if (rows.source_error) Object.defineProperty(selected, 'source_error', { value: rows.source_error });
      if (rows.loader_metadata) withLoaderMetadata(selected, rows.loader_metadata);
      return selected;
    };
    const selected = select([]);
    Object.defineProperty(selected, SOURCE_CORROBORATION_SELECTION, { value: select });
    return selected;
  };
  return {
    eager: true,
    readCached(anchor, request) {
      return forRequest(background.readCached(anchor, request), anchor, request);
    },
    load(anchor, request) {
      const value = background.load(anchor, request);
      const completion = value?.[SOURCE_COMPLETION];
      if (!completion) return forRequest(value, anchor, request);
      const pending = [];
      Object.defineProperty(pending, SOURCE_COMPLETION, {
        value: Promise.resolve(completion).then((rows) => forRequest(rows, anchor, request)),
      });
      Object.defineProperty(pending, SOURCE_SNAPSHOT, { value: () => {
        const snapshot = typeof value[SOURCE_SNAPSHOT] === 'function' ? value[SOURCE_SNAPSHOT]() : null;
        return Array.isArray(snapshot) ? forRequest(snapshot, anchor, request) : null;
      } });
      return pending;
    },
  };
}

// A cold eager read is a handle to its original producer, not a permanently
// empty source. Reconsider only those captured jobs as they settle. A later
// cache generation must never rescue this request, and the primary retains
// its existing opportunity measured from its original start.
async function awaitPrimaryOrRescue(primary, groups, requestedIntents, remainingWaitMs) {
  const completed = new Map();
  const snapshots = () => groups.map(group => completed.get(group) || group);
  const adequate = () => {
    const profile = supplyProfile(snapshots().flat(), requestedIntents);
    return profile.record_count >= THIN_RECORD_COUNT && profile.category_count >= THIN_CATEGORY_COUNT;
  };
  let ready;
  const readiness = new Promise(resolve => { ready = resolve; });
  const pending = groups.filter(group => group[SOURCE_COMPLETION]);
  for (const group of pending) {
    Promise.resolve(group[SOURCE_COMPLETION]).catch(failedSourceValue).then(rows => {
      completed.set(group, Array.isArray(rows) ? rows : failedSourceValue());
      if (adequate()) ready(true);
      else if (completed.size === pending.length) ready(false);
    });
  }
  if (adequate()) ready(true);
  else if (!pending.length) return { rescue: false, groups };
  let timer;
  const window = new Promise(resolve => {
    timer = setTimeout(resolve, Math.max(0, remainingWaitMs));
  });
  try {
    const rescue = await Promise.race([
      primary.then(() => false),
      readiness.then(value => value ? window.then(() => true) : false),
    ]);
    return { rescue, groups: snapshots() };
  } finally { clearTimeout(timer); }
}

function failedSourceValue() {
  const failed = [];
  Object.defineProperty(failed, 'source_error', { value: 'fetch_error' });
  return failed;
}

// The map cache's anchor bucket (~110 m): a rhythm or interest change at the
// same place shares that place's pause; another place never does.
function silentPlaceKey(anchor) {
  const lat = Number(anchor?.lat);
  const lng = Number(anchor?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(3)},${lng.toFixed(3)}` : null;
}

// Compose the OSM loader (returns a `withLoaderStatus` array) with bounded
// background sources (plain arrays). OSM runs first so a selected regional
// cluster anchors every other source to the SAME place. A legacy function gets
// only the anchor; a descriptor's `load(anchor, request)` may also use bounded
// private request context (for example requested intents).
function composeOpenDataLoaders(
  osmLoader,
  wikiSource = null,
  overtureSource = null,
  visitSwedenSource = null,
  {
    significanceSource = null,
    // `createMapGraphSource`: the requested kinds a failed map read left out.
    mapGraphSource = null,
    primaryWaitMs = DIRECTORY_PRIMARY_WAIT_MS,
    silentGraceMs = SILENT_PRIMARY_GRACE_MS,
    silentPauseMs = SILENT_PRIMARY_PAUSE_MS,
  } = {},
) {
  // Process-private, per place (the map cache's ~110 m anchor bucket): a map
  // primary that left a composition at the wait bound unanswered. A slow query
  // is not proof of a dead source, so this never reaches another place. While
  // a place is paused its primary is still started exactly as before (identical
  // in-flight queries coalesce, a late answer already cached is a cache hit, a
  // refused one serves its approved stale fallback), but a varied directory
  // gives it only a short grace instead of the full wait. The pause is bounded,
  // and a primary that answers inside the full bound ends it, even while
  // paused. Start order decides: an older request never undoes what a newer
  // one observed. Engine review, 25 Oct 2026: every staging request paid the
  // full wait for a map source that never answered (11–16 s per adjustment).
  const silentPlaces = new Map();
  const answeredInBound = new Map();
  let primaryOrder = 0;
  const remember = (map, key, value) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > SILENT_PRIMARY_MAX_PLACES) map.delete(map.keys().next().value);
  };
  const recordPrimaryAnswer = (place, order) => {
    if (!place) return;
    remember(answeredInBound, place, Math.max(order, answeredInBound.get(place) || 0));
    if ((silentPlaces.get(place)?.order || 0) <= order) silentPlaces.delete(place);
  };
  const composedLoader = async function loadComposedOpenData(request = {}) {
    const sources = [wikiSource, overtureSource, visitSwedenSource, significanceSource].filter(Boolean);
    const primaryAnchor = { lat: request.lat, lng: request.lng };
    const place = silentPlaceKey(primaryAnchor);
    const order = ++primaryOrder;
    const requestedIntents = normalizeRequestedIntents(request.requestedIntents);
    // Every kind of place comes in one map question, so a refused one leaves the
    // day to a directory that knows restaurants and little else. The requested
    // kinds that no other source holds within reach are read from the map's
    // planet graph: first an easy walk away, then once as far as the map itself
    // is ever asked. Never when the map answered: then a kind that is
    // missing does not exist there, and a shorter day is the honest one.
    const readMissingKinds = async (rows) => {
      if (!mapGraphSource || !Number.isFinite(request.lat) || !Number.isFinite(request.lng)) return [];
      const wanted = normalizeRequestedIntents(request.requestedIntents, { osmOnly: true });
      const found = [];
      for (const radiusKm of MISSING_KIND_RADII_KM) {
        const near = [...rows, ...found].filter(row => distanceKm(primaryAnchor, row) <= radiusKm);
        const intents = supplyProfile(near, wanted).requested_intents_missing;
        if (!intents.length) break;
        // Dinner at a night market rides along with the first question, and asks none of its own.
        const evening = radiusKm === MISSING_KIND_RADII_KM[0] && wantsNightMarkets(wanted) && !intents.includes("night_markets") &&
          !rows.some(isNightMarket) ? ["night_markets"] : [];
        const read = await mapGraphSource.load(primaryAnchor, { intents: [...intents, ...evening], radiusKm }).catch(failedSourceValue);
        found.push(...read);
        if (read.source_error) break;
      }
      return found;
    };
    // The lifecycle's warm path reads existing evidence, including cached NAPI
    // corroboration, without launching refreshes just to render an adequate day.
    // This is private server context, never copied from the public payload.
    //
    // It requires the primary itself to have answered from cache (an empty
    // answer counts). Cached background rows alone — warm Wikidata or a warm
    // directory — cannot stand in for a primary nobody asked: the Overpass key
    // carries the intents and walking budget while theirs do not, so a changed
    // pick or budget used to serve a background-only day and never fetch the
    // map family again. Nor may the fast path answer a question the cached
    // evidence cannot: a missing requested intent or a reservoir that cannot
    // span the walking band goes through acquisition, which re-reads every
    // cache and fetches only the sources that have not answered yet.
    const cacheReadStartedAt = Date.now();
    const primaryCached = request.preferCachedSupply === true && typeof osmLoader.readCached === 'function'
      ? await osmLoader.readCached(primaryAnchor, request) : null;
    if (Array.isArray(primaryCached) && primaryCached[PRIMARY_CACHE_MISS] !== true) {
      // A real primary-cache answer recovers the place just as the ordinary
      // loader's cache hit does. Background cache rows alone never do this.
      const failed = typeof primaryCached.loader_status === 'string' && primaryCached.loader_status.startsWith('error');
      if (!failed && Date.now() - cacheReadStartedAt <= primaryWaitMs) recordPrimaryAnswer(place, order);
      const selected = primaryCached?.loader_metadata?.regional_scout?.selected_anchor_coords;
      const sameAnchor = !selected || (selected.lat === primaryAnchor.lat && selected.lng === primaryAnchor.lng);
      // Significance is the exception: held rows answer at once, and a place that
      // was cached without them gets its one bounded read here, or it would
      // keep the lesser day for as long as the map answer lives.
      const cachedGroups = await Promise.all(sources.map(source => source.joinsRescue === true
        ? source.load(primaryAnchor, request)
        : typeof source.readCached === 'function' ? source.readCached(primaryAnchor, request) : []));
      const selectedGroups = cachedGroups.map(rows => retainCorroboratingRows(rows, primaryCached, cachedGroups));
      const cached = [...primaryCached, ...selectedGroups.flat()];
      const rescue = [...primaryCached, ...selectedGroups.filter((_, index) => sources[index].primaryRescue !== false).flat()];
      const profile = supplyProfile(rescue, requestedIntents);
      const capacity = dayCapacityProfile(cached, { origin: primaryAnchor, walkingTargetBand: request.walkingTargetBand });
      const answersRequest = profile.requested_intents_missing.length === 0 && capacity.can_support_target !== false;
      if (sameAnchor && answersRequest &&
          profile.record_count >= THIN_RECORD_COUNT && profile.category_count >= THIN_CATEGORY_COUNT) {
        return withLoaderMetadata(withLoaderStatus(cached, `loaded:${cached.length}`, null), {
          ...primaryCached.loader_metadata,
          selected_profile: supplyProfile(cached, requestedIntents),
          selected_day_capacity: capacity,
          primary_collection: 'cached_supply',
        });
      }
    }
    // Eager sources are started before waiting on the live primary. Cache-only
    // bulk sources warm out-of-band; bounded APIs may finish concurrently. Only
    // sources allowed to be a primary rescue participate in the early-return
    // profile. This is the latency rescue for a primary outage: a varied
    // directory waits at most `primaryWaitMs` for the primary, never the full
    // 30-second Overpass deadline, and never pre-empts a primary that answers.
    const eagerLoads = new Map();
    for (const source of sources.filter((candidate) => candidate?.eager === true)) {
      eagerLoads.set(
        source,
        Promise.resolve().then(() => source.load(primaryAnchor, request)).catch(failedSourceValue),
      );
    }
    // A source that joins the day waited a bounded time for its own answer. The
    // map often takes longer; what has arrived since then belongs to the day.
    const joinedRows = async source => {
      const rows = await eagerLoads.get(source);
      return rows?.length ? rows : source.readCached(primaryAnchor, request);
    };
    const silence = place ? silentPlaces.get(place) : null;
    const paused = Boolean(silence && Date.now() - silence.since < silentPauseMs &&
      silence.order > (answeredInBound.get(place) || 0));
    if (silence && !paused) silentPlaces.delete(place);
    const primaryStartedAt = Date.now();
    let primarySettled = false;
    const osmPromise = Promise.resolve(osmLoader(request))
      .catch(() => withLoaderStatus([], "error_failed_closed", "osm_threw"));
    osmPromise.then((answer) => {
      primarySettled = true;
      const failed = typeof answer?.loader_status === "string" && answer.loader_status.startsWith("error");
      if (!place || failed || Date.now() - primaryStartedAt > primaryWaitMs) return;
      // Answered inside the full bound: this place's map source is answering.
      recordPrimaryAnswer(place, order);
    });
    const eagerGroups = [];
    for (const [source, pending] of eagerLoads) {
      if (source.primaryRescue === false) continue;
      const loaded = await pending;
      if (Array.isArray(loaded)) eagerGroups.push(loaded);
      // A real captured source job, not a serialized status or an optional
      // corroborator, can acknowledge this lifecycle before the primary ends.
      if (loaded?.[SOURCE_COMPLETION] && source.waitForCompletion !== false &&
          typeof request[SOURCE_PENDING] === 'function') request[SOURCE_PENDING]();
    }
    // A varied directory is a rescue, not a substitute: give the primary a
    // bounded chance to answer first. If it settles — with rows or a failure —
    // the ordinary merge below keeps both families (and still rescues a
    // failed primary). A primary still outstanding at the bound keeps running
    // and caches its answer for the next request; this composition answers
    // now, without asking any provider again. At a place whose primary went
    // silent at the bound, that chance is the short grace (see above).
    const rescue = await awaitPrimaryOrRescue(osmPromise, eagerGroups, requestedIntents,
      (paused ? Math.min(silentGraceMs, primaryWaitMs) : primaryWaitMs) - (Date.now() - primaryStartedAt));
    if (rescue.rescue && !primarySettled) {
      if (!paused && place && order > (answeredInBound.get(place) || 0)) {
        remember(silentPlaces, place, { since: Date.now(), order });
      }
      // Keep the primary promise observed so a background failure can never
      // become an unhandled rejection.
      osmPromise.catch(() => {});
      // Keep the best map evidence this anchor already holds instead of
      // dropping the family: this request's own answered first pass (only its
      // wider query is outstanding), else the same anchor's fresh answer for
      // another walking budget (a Kort/Lagom/Lång switch). Both are reads of
      // this process's cache. Only when neither exists does the day go without
      // the map family, and the metadata says why.
      const answered = typeof osmLoader.readProgress === "function"
        ? osmLoader.readProgress(primaryAnchor, request) : null;
      const neighbour = answered?.length || typeof osmLoader.readNeighbouring !== "function"
        ? null : osmLoader.readNeighbouring(primaryAnchor, request);
      const mapEvidence = answered?.length ? answered : neighbour?.length ? neighbour : null;
      // Every other source adds what it already holds for this anchor at zero
      // network cost — cached Wikidata corroboration and cached official
      // evidence — so the downstream identity merge can still corroborate.
      // Cold ones keep warming without adding latency here.
      const held = [];
      for (const source of sources) {
        if (source?.eager === true && source.primaryRescue !== false) continue; // already in the rescue
        if (source?.joinsRescue === true) {
          held.push(...await joinedRows(source));
          continue;
        }
        const cached = typeof source?.readCached === "function"
          ? await Promise.resolve(source.readCached(primaryAnchor, request)).catch(() => []) : [];
        if (Array.isArray(cached)) held.push(...retainCorroboratingRows(cached, mapEvidence || [], [...rescue.groups, held]));
      }
      const records = [...(mapEvidence || []), ...rescue.groups.flatMap(rows => retainCorroboratingRows(rows, mapEvidence || [], [...rescue.groups, held])), ...held];
      records.push(...await readMissingKinds(records));
      const rescueError = rescue.groups.map(rows => rows?.source_error || rows?.loader_error)
        .filter(Boolean).map(safeLoaderToken).find(Boolean) || null;
      return withLoaderMetadata(
        withLoaderStatus(records, `loaded:${records.length}`, rescueError),
        {
          ...(mapEvidence?.loader_metadata || {}),
          cache: fallbackCacheSummary([mapEvidence, ...rescue.groups]),
          selected_profile: supplyProfile(records, requestedIntents),
          selected_day_capacity: dayCapacityProfile(records, {
            origin: primaryAnchor,
            walkingTargetBand: request.walkingTargetBand,
          }),
          primary_collection: answered?.length
            ? "first_pass_while_expanding"
            : neighbour?.length ? "neighbouring_budget_cache" : "background_refresh",
          primary_collection_reason: mapEvidence
            ? "primary_outstanding_at_wait_bound"
            : "no_answered_map_evidence",
        },
      );
    }

    const osm = await osmPromise;
    // If bounded regional scouting selected a richer sub-anchor, warm/read the
    // independent knowledge source around that SAME cluster. Mixing primary-
    // anchor Wikidata rows into a remote selected cluster would fabricate one
    // walkable reservoir from two places.
    const selectedCoords = osm?.loader_metadata?.regional_scout?.selected_anchor_coords;
    const wikiAnchor =
      selectedCoords && Number.isFinite(selectedCoords.lat) && Number.isFinite(selectedCoords.lng)
        ? selectedCoords
        : { lat: request.lat, lng: request.lng };
    const osmRecords = Array.isArray(osm) ? osm : [];
    // The primary carried nothing: either it errored outright or it came back
    // empty. Both leave the day dependent on another source.
    const primaryErrored = typeof osm?.loader_status === "string" && osm.loader_status.startsWith("error");
    const primaryFailed = osmRecords.length === 0 || primaryErrored;
    // The requested budget's own map answer failed (for example a 504) while
    // this anchor holds a fresh answer for another walking budget: keep that
    // map evidence, labelled, instead of leaving the day to other families.
    // The failure itself stays visible as `loader_error`. A genuine empty
    // answer is an answer and is not replaced.
    const neighbour = primaryErrored && typeof osmLoader.readNeighbouring === "function"
      ? osmLoader.readNeighbouring(primaryAnchor, request) : null;
    const mapRecords = neighbour?.length ? neighbour : osmRecords;
    const backgroundGroups = [];
    const backgroundFailures = [];
    const completions = [];
    for (const source of sources) {
      const sameAsPrimary =
        Number(wikiAnchor.lat).toFixed(6) === Number(primaryAnchor.lat).toFixed(6) &&
        Number(wikiAnchor.lng).toFixed(6) === Number(primaryAnchor.lng).toFixed(6);
      // Reusing the eager result avoids a duplicate read — but an eager source
      // that missed its cache returned [] and started an out-of-band warm. When
      // the primary ALSO failed, reusing that [] is what loses the whole day:
      // nothing is left to answer with, even though the warm is landing right
      // now and the very next request will succeed. Observed live with the
      // primary provider globally unreachable — first request 0 records,
      // second identical request 80. So in exactly that case the source is
      // consulted again.
      //
      // HOW it is consulted depends on what the source is, because "read it
      // again" is free for one kind and a second network call for the other:
      //
      //   - a cache-only source (its eager read is a peek that warms out of
      //     band) is simply re-read: on a warmed cache it now answers, and if
      //     it is still cold it returns [] and we fail closed just the same;
      //   - a source that declares `primaryRescue: false` performs a bounded
      //     LIVE request in `load()`, so re-reading it would issue a second
      //     provider call inside one composition and break its single-attempt
      //     bound. It is offered its cache-only `readCached()` instead, which
      //     still lets already-fetched official rows rescue the day at zero
      //     network cost, and is skipped entirely when it has no such peek.
      const eagerResult = sameAsPrimary ? eagerLoads.get(source) : null;
      const eagerRecords = await Promise.resolve(eagerResult).catch(() => []);
      // Retain the original acquisition even if it settled between reads. A
      // failed acquisition must not silently be started again by rescue.
      if (sameAsPrimary && eagerRecords?.[SOURCE_COMPLETION]) {
        // A same-key cache hit may belong to a newer producer. Only this
        // composition's retained job can attest its result and failure health.
        const originalSnapshot = typeof eagerRecords[SOURCE_SNAPSHOT] === 'function'
          ? eagerRecords[SOURCE_SNAPSHOT]() : null;
        if (Array.isArray(originalSnapshot)) {
          backgroundGroups.push(originalSnapshot);
          if (originalSnapshot.source_error) backgroundFailures.push(safeLoaderToken(originalSnapshot.source_error));
          continue;
        }
        backgroundGroups.push(eagerRecords);
        if (eagerRecords.source_error) backgroundFailures.push(safeLoaderToken(eagerRecords.source_error));
        if (primaryFailed || source.waitForCompletion !== false) {
          completions.push(eagerRecords[SOURCE_COMPLETION]);
        }
        continue;
      }
      const eagerWasEmpty = Array.isArray(eagerRecords) && eagerRecords.length === 0;
      const rescue = primaryFailed && eagerWasEmpty && !eagerRecords?.source_error;
      // An eager bounded API has already spent this composition's live budget
      // at the original anchor. A regional move may read the selected anchor's
      // cache, but must not acquire a second coordinate window or mix clusters.
      const liveRescueBarred = source?.primaryRescue === false &&
        (rescue || (!sameAsPrimary && eagerLoads.has(source)));
      const loaded = await Promise.resolve().then(() =>
        liveRescueBarred
          ? (typeof source.readCached === "function" ? source.readCached(wikiAnchor, request) : [])
          : rescue
            ? (typeof source === "function" ? source(wikiAnchor) : source.load(wikiAnchor, request))
            : (eagerResult && source?.joinsRescue === true ? joinedRows(source) : eagerResult) || (typeof source === "function" ? source(wikiAnchor) : source.load(wikiAnchor, request)),
      ).catch(failedSourceValue);
      if (Array.isArray(loaded)) backgroundGroups.push(loaded);
      if (loaded?.source_error) backgroundFailures.push(safeLoaderToken(loaded.source_error));
      if (loaded?.[SOURCE_COMPLETION] && (primaryFailed || source.waitForCompletion !== false)) {
        completions.push(loaded[SOURCE_COMPLETION]);
      }
    }
    const primaryCompletionIndex = osm?.[SOURCE_COMPLETION] ? completions.length : null;
    if (primaryCompletionIndex !== null) completions.push(osm[SOURCE_COMPLETION]);
    // A wider map question that failed leaves its kinds out too. Rows kept from
    // before an outage were a whole answer.
    const mapReadFailed = primaryErrored || Boolean(osm?.loader_error && osm.loader_error !== "stale_cache_refresh_failed");
    const missingKinds = mapReadFailed
      ? await readMissingKinds([...mapRecords, ...backgroundGroups.flat()]) : [];
    const records = [...mapRecords, ...missingKinds, ...backgroundGroups.flatMap(rows => retainCorroboratingRows(rows, mapRecords, backgroundGroups))];
    const status = records.length > 0 ? `loaded:${records.length}`
      : backgroundFailures.length ? 'error_failed_closed' : (osm.loader_status || "loaded:0");
    const collectionError = osm.loader_error || backgroundFailures[0] || null;
    const mapMetadata = neighbour?.length
      ? {
          ...neighbour.loader_metadata,
          primary_collection: "neighbouring_budget_cache",
          primary_collection_reason: "primary_failed",
        }
      : osm.loader_metadata;
    const fallbackCache = fallbackCacheSummary([mapRecords, ...backgroundGroups]);
    const metadata = mapMetadata || fallbackCache
      ? {
          ...mapMetadata,
          ...(fallbackCache ? { cache: fallbackCache } : {}),
          requested_intents: requestedIntents,
          selected_profile: supplyProfile(records, requestedIntents),
          selected_day_capacity: dayCapacityProfile(records, {
            origin: wikiAnchor,
            walkingTargetBand: request.walkingTargetBand,
          }),
        }
      : null;
    const result = withLoaderMetadata(
      withLoaderStatus(records, status, collectionError),
      metadata,
    );
    if (completions.length) {
      // Keep already acquired rows; wait once for the original source jobs.
      // Rebuild metadata from those rows, never by re-entering a live loader.
      const finished = new Map();
      const snapshot = () => {
        const groups = [...finished.values()];
        // Reviewed-source composition can wrap an already composed primary.
        // Read its private progress too: awaiting its all-sources completion
        // again would otherwise hide individually finished source jobs.
        const primarySnapshot = typeof osm?.[SOURCE_SNAPSHOT] === 'function' ? osm[SOURCE_SNAPSHOT]() : null;
        const primaryCompleted = primaryCompletionIndex !== null ? finished.get(primaryCompletionIndex) : null;
        // A source snapshot/completion is its current frame, not a delta. A
        // nested composer may have replaced its directory selection within the
        // same cap; unioning the old flattened frame would resurrect evictions.
        const primaryRows = Array.isArray(primarySnapshot) ? primarySnapshot
          : Array.isArray(primaryCompleted) ? primaryCompleted : mapRecords;
        const backgroundCompleted = [...finished.entries()].filter(([index]) => index !== primaryCompletionIndex).map(([, rows]) => rows);
        const settled = [...primaryRows, ...missingKinds, ...[...backgroundGroups, ...backgroundCompleted].flatMap(rows =>
          Array.isArray(rows) ? retainCorroboratingRows(rows, primaryRows, [...backgroundGroups, ...backgroundCompleted]) : [])];
        const unique = [...new Map(settled.map(row => [row.id, row])).values()];
        const hasFailure = rows => Boolean(rows?.source_error || rows?.loader_error ||
          rows?.loader_status === 'error_failed_closed' ||
          (Number.isFinite(rows?.loader_metadata?.source_completion?.failed) &&
            rows.loader_metadata.source_completion.failed > 0));
        const failedGroups = groups.filter(hasFailure);
        const failed = failedGroups.length > 0 || hasFailure(primaryRows);
        const completionError = [...groups, primaryRows].map(rows =>
          rows?.source_error || rows?.loader_error).filter(Boolean).map(safeLoaderToken).find(Boolean);
        return withLoaderMetadata(withLoaderStatus(unique,
          unique.length ? `loaded:${unique.length}` : failed ? 'error_failed_closed' : status,
          collectionError || completionError || (failed ? 'fetch_error' : null)), {
          ...metadata,
          cache: fallbackCacheSummary([primaryRows, ...backgroundGroups, ...backgroundCompleted]) || metadata?.cache,
          source_completion: {
            status: finished.size === completions.length ? 'complete' : 'partial',
            completed: finished.size, pending: completions.length - finished.size,
            failed: failedGroups.length,
          },
          selected_profile: supplyProfile(unique, requestedIntents),
          selected_day_capacity: dayCapacityProfile(unique, { origin: wikiAnchor, walkingTargetBand: request.walkingTargetBand }),
        });
      };
      const completion = Promise.all(completions.map((work, index) => Promise.resolve(work).then(rows => {
        finished.set(index, rows);
      }))).then(snapshot);
      Object.defineProperty(result, SOURCE_SNAPSHOT, { value: snapshot });
      Object.defineProperty(result, SOURCE_COMPLETION, { value: completion });
    }
    return result;
  };
  // The app may compose the primary with the reviewed-source bridge again.
  // Preserve its private post-acquisition check through that composition.
  if (typeof osmLoader.enrich === 'function') composedLoader.enrich = osmLoader.enrich;
  return composedLoader;
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

module.exports = {
  DEFAULT_OVERPASS_ENDPOINT,
  DEFAULT_USER_AGENT,
  DEFAULT_RADIUS_KM,
  DEFAULT_LIMIT,
  DEFAULT_TIMEOUT_MS,
  OVERPASS_QUERY_TIMEOUT_SECONDS,
  MAX_RADIUS_KM,
  MAX_LIMIT,
  EXPANSION_RADIUS_KM,
  REGIONAL_EXPANSION_RADIUS_KM,
  DIRECTORY_PRIMARY_WAIT_MS,
  OSM_TAG_MAP,
  createOpenDataLoader,
  resolveDefaultOpenDataLoader,
  composeOpenDataLoaders,
  createMapGraphSource,
  createMapGraphGate,
  createOvertureBackgroundSource,
  budgetAwareRadiusKm,
  // exported for tests / introspection
  OSM_GROUP_ELEMENT_CEILING,
  buildOverpassQuery,
  mapOverpassResponse,
  mapOsmElement,
  findOsmMapping,
  extractOsmOperationalMetadata,
  normalizeRequestedIntents,
  supplyProfile,
  dayCapacityProfile,
};
