"use strict";

/**
 * Overture Places source — bounded global place supply for cold locations.
 *
 * OSM/Overpass remains useful, but a single public Overpass instance is not a
 * dependable worldwide candidate backend. Overture publishes a monthly global
 * GeoParquet place catalog with stable ids, coordinates, categories, websites,
 * source provenance and an existence-confidence signal. This adapter reads a
 * small bounding box directly from the public release with DuckDB, maps only
 * travel-relevant categories into Parranda's existing vocabulary, and emits one
 * honest `open_directory` evidence family. The providers aggregated inside an
 * Overture record are deliberately NOT counted as independent Parranda sources.
 *
 * Runtime posture:
 *   - env-gated by the loader factory;
 *   - cache-warmed outside the route request path;
 *   - hard radius, confidence, row and output caps;
 *   - no review scores, free-text descriptions or raw provider payloads;
 *   - fail closed on STAC, DuckDB, S3, schema or mapping errors;
 *   - injectable release/query seams keep tests deterministic and offline.
 *
 * Sampling posture: the 600 query rows are a stratified sample of the whole
 * window — fixed walking-reach distance rings x route type/subtype — not the 600 rows
 * nearest the anchor. In a dense centre the nearest 600 travel places lie
 * within a few hundred metres, so a nearest-N window cannot describe a 6-9 km
 * day however it is selected afterwards. The sample is independent of
 * preferences and walking budget; `select` then chooses the bounded output for
 * one request, weighted towards that request's walking reach.
 */

const { createBoundedOvertureQuery } = require('./bounded-overture-query');
const { hasContradictoryFoodListing } = require('./overture-category-consistency');
const { createOvertureAssetResolver } = require('./overture-stac-assets');
const { createHash } = require('node:crypto');
const { validSample, validAssets, digest } = require('./overture-sample-cache');
const { normalizeUserIntents, matchCandidateToIntent, STABLE_PLACE_INTEREST_ROLES,
  exactInterestRepresentatives } = require("../candidates/intent-vocabulary");
const { mapRecordToCandidate } = require('./external-open-provider');
const { overtureTable } = require("./table-character");
const { overtureVisitFacts } = require("./visit-facts");
const { normalizePlaceDetails, OVERTURE_KINDS } = require('./place-details');
const { asNightMarket } = require('./night-market');
const { evaluateOperationalViability } = require('./operational-viability');
const { hasGreenspaceCareFacilityConflict } = require('./overture-greenspace-consistency');
const { resolveCandidateIdentity, matchIdentity, mayMatch, createWikidataCache } = require('../candidates/entity-resolution');
const {
  WALKING_REACH_RING_EDGES_KM,
  interleaveAcrossWalkingReach,
  normalizeWalkingTargetBand,
  walkingReachRing,
} = require("./day-capacity");

const OVERTURE_STAC_ROOT = "https://stac.overturemaps.org/";
const OVERTURE_ATTRIBUTION_URL = "https://overturemaps.org/";
const OVERTURE_S3_ROOT = "s3://overturemaps-us-west-2/release";
const DEFAULT_RADIUS_KM = 5;
const MAX_RADIUS_KM = 5;
const DEFAULT_LIMIT = 80;
const MAX_LIMIT = 100;
const QUERY_ROW_LIMIT = 600;
// Overture documents this as an existence-quality signal, not a review score.
// Field QA at 0.90 admitted a geographically wrong attraction record (0.926)
// into Ljubljana. A 0.95 floor keeps the broad directory useful while failing
// closed on that measured tail; it still never becomes ranking/popularity.
const DEFAULT_MIN_CONFIDENCE = 0.95;
const DEFAULT_STAC_TIMEOUT_MS = 5000;
const KM_PER_DEGREE_LAT = 110.574;
const KM_PER_DEGREE_LNG_AT_EQUATOR = 111.32;
const RELEASE_PATTERN = /^\d{4}-\d{2}-\d{2}\.\d+$/;
const OVERTURE_PLACE_LICENSES = Object.freeze([
  "Apache-2.0",
  "CC0-1.0",
  "CDLA-Permissive-2.0",
]);

const EXACT_TYPE_MAP = new Map([
  ["cafe", { type: "cafe", tags: ["fika"] }],
  ["coffee_shop", { type: "cafe", tags: ["fika", "coffee"] }],
  ["bakery", { type: "cafe", tags: ["fika"] }],
  ["tea_room", { type: "cafe", tags: ["fika"] }],
  ["ice_cream_shop", { type: "cafe", tags: ["fika"] }],
  ["dessert_shop", { type: "cafe", tags: ["fika"] }],
  ["bar", { type: "bar", tags: ["nattliv"] }],
  ["pub", { type: "bar", tags: ["nattliv"] }],
  ["dance_club", { type: "bar", tags: ["nattliv"] }],
  ["beer_garden", { type: "bar", tags: ["nattliv", "öl"] }],
  ["brewery", { type: "bar", tags: ["nattliv", "öl"] }],
  ["winery", { type: "bar", tags: ["vin"] }],
  ["distillery", { type: "bar", tags: ["lokalt"] }],
  ["museum", { type: "museum", tags: ["kultur", "museum"] }],
  ["art_museum", { type: "museum", tags: ["kultur", "museum"] }],
  ["modern_art_museum", { type: "museum", tags: ["kultur", "museum"] }],
  ["history_museum", { type: "museum", tags: ["kultur", "museum"] }],
  ["art_gallery", { type: "gallery", tags: ["kultur"] }],
  ["park", { type: "park", tags: ["park", "green"] }],
  ["national_park", { type: "park", tags: ["park", "green", "nature"] }],
  ["state_park", { type: "park", tags: ["park", "green", "nature"] }],
  ["nature_reserve", { type: "park", tags: ["park", "green", "nature"] }],
  ["garden", { type: "garden", tags: ["garden", "green"] }],
  ["botanical_garden", { type: "garden", tags: ["garden", "green"] }],
  ["community_garden", { type: "garden", tags: ["garden", "green"] }],
  ["scenic_viewpoint", { type: "viewpoint", tags: ["utsikt"] }],
  ["lookout", { type: "viewpoint", tags: ["utsikt"] }],
  ["marina", { type: "promenade", tags: ["waterfront", "coast"] }],
  ["pier", { type: "promenade", tags: ["waterfront", "coast"] }],
  ["castle", { type: "castle", tags: ["historic", "landmark"] }],
  ["fort", { type: "historic-site", tags: ["historic", "landmark"] }],
  ["historic_site", { type: "historic-site", tags: ["historic", "landmark"] }],
  ["monument", { type: "monument", tags: ["historic", "landmark"] }],
  ["lighthouse", { type: "lighthouse", tags: ["historic", "coast"] }],
  ["beach", { type: "beach", tags: ["coast", "bathing"] }],
  ["farmers_market", { type: "market", tags: ["market", "lokalt"] }],
  ["flea_market", { type: "market", tags: ["market", "loppis"] }],
  ["market", { type: "market", tags: ["market"] }],
  ["farm", { type: "market", tags: ["lokalt"] }],
  ["antique_store", { type: "vintage-shop", tags: ["vintage", "antique"] }],
  ["second_hand_store", { type: "vintage-shop", tags: ["second_hand"] }],
  ["second_hand_clothing_store", { type: "vintage-shop", tags: ["second_hand"] }],
  ["used_bookstore", { type: "vintage-shop", tags: ["second_hand"] }],
]);

// Reviewed PRIMARY labels from Overture's 2026-03-04 taxonomy table, pinned in
// docs/OVERTURE_TAXONOMY_COMPATIBILITY.md. These explicit sets replace suffix
// inference: salad_bar is food, milk_bar is not nightlife, and an unknown future
// *_museum / *_market cannot acquire a role. No runtime ancestor roll-up occurs.
// Cuisine names are provider category identifiers, never place/city branches.
const PRIMARY_CATEGORY_GROUPS = [
  ["restaurant", ["mat"], `
    restaurant african_restaurant east_african_restaurant eritrean_restaurant
    ethiopian_restaurant somalian_restaurant north_african_restaurant algerian_restaurant
    egyptian_restaurant moroccan_restaurant southern_african_restaurant south_african_restaurant
    west_african_restaurant ghanaian_restaurant nigerian_restaurant senegalese_restaurant
    asian_restaurant central_asian_restaurant afghani_restaurant kazakhstani_restaurant
    uzbek_restaurant east_asian_restaurant chinese_restaurant baozi_restaurant
    beijing_restaurant cantonese_restaurant dim_sum_restaurant dongbei_restaurant
    fujian_restaurant hunan_restaurant indo_chinese_restaurant jiangsu_restaurant
    shandong_restaurant shanghainese_restaurant sichuan_restaurant xinjiang_restaurant
    japanese_restaurant sushi_restaurant korean_restaurant mongolian_restaurant
    taiwanese_restaurant ramen_restaurant south_asian_restaurant bangladeshi_restaurant
    himalayan_restaurant nepalese_restaurant indian_restaurant bengali_restaurant
    chettinad_restaurant gujarati_restaurant hyderabadi_restaurant north_indian_restaurant
    punjabi_restaurant rajasthani_restaurant south_indian_restaurant pakistani_restaurant
    sri_lankan_restaurant tibetan_restaurant southeast_asian_restaurant burmese_restaurant
    cambodian_restaurant filipino_restaurant indonesian_restaurant sundanese_restaurant
    laotian_restaurant malaysian_restaurant nasi_restaurant singaporean_restaurant
    thai_restaurant vietnamese_restaurant wok_restaurant bar_and_grill_restaurant
    breakfast_and_brunch_restaurant pancake_house waffle_restaurant buffet_restaurant
    cafeteria comfort_food_restaurant diy_foods_restaurant dumpling_restaurant
    european_restaurant central_european_restaurant austrian_restaurant czech_restaurant
    german_restaurant fischbrotchen_restaurant hungarian_restaurant polish_restaurant
    schnitzel_restaurant slovakian_restaurant swiss_restaurant eastern_european_restaurant
    belarusian_restaurant bulgarian_restaurant lithuanian_restaurant romanian_restaurant
    russian_restaurant tatar_restaurant serbo_croatian_restaurant ukrainian_restaurant
    iberian_restaurant portuguese_restaurant spanish_restaurant basque_restaurant
    catalan_restaurant mediterranean_restaurant greek_restaurant italian_restaurant
    piadina_restaurant pizza_restaurant maltese_restaurant scandinavian_restaurant
    danish_restaurant finnish_restaurant icelandic_restaurant norwegian_restaurant
    swedish_restaurant western_european_restaurant belgian_restaurant british_restaurant
    dutch_restaurant french_restaurant brasserie irish_restaurant scottish_restaurant
    welsh_restaurant haute_cuisine_restaurant international_fusion_restaurant
    asian_fusion_restaurant latin_fusion_restaurant pan_asian_restaurant
    latin_american_restaurant caribbean_restaurant cuban_restaurant dominican_restaurant
    haitian_restaurant jamaican_restaurant puerto_rican_restaurant trinidadian_restaurant
    central_american_restaurant belizean_restaurant costa_rican_restaurant
    guatemalan_restaurant honduran_restaurant nicaraguan_restaurant panamanian_restaurant
    salvadoran_restaurant empanada_restaurant mexican_restaurant south_american_restaurant
    argentine_restaurant bolivian_restaurant brazilian_restaurant chilean_restaurant
    colombian_restaurant ecuadorian_restaurant paraguayan_restaurant peruvian_restaurant
    surinamese_restaurant uruguayan_restaurant venezuelan_restaurant taco_restaurant
    texmex_restaurant meat_restaurant barbecue_restaurant burger_restaurant
    cheesesteak_restaurant chicken_restaurant chicken_wings_restaurant curry_sausage_restaurant
    hot_dog_restaurant meatball_restaurant rotisserie_chicken_restaurant steakhouse
    venison_restaurant wild_game_meats_restaurant middle_eastern_restaurant arabian_restaurant
    armenian_restaurant azerbaijani_restaurant falafel_restaurant georgian_restaurant
    israeli_restaurant kofta_restaurant kurdish_restaurant lebanese_restaurant
    palestinian_restaurant persian_restaurant syrian_restaurant turkish_restaurant
    doner_kebab_restaurant turkmen_restaurant yemenite_restaurant north_american_restaurant
    american_restaurant cajun_and_creole_restaurant southern_american_restaurant
    canadian_restaurant poutinerie_restaurant pacific_rim_restaurant australian_restaurant
    melanesian_restaurant fijian_restaurant micronesian_restaurant guamanian_restaurant
    new_zealand_restaurant polynesian_restaurant hawaiian_restaurant poke_restaurant
    pop_up_restaurant salad_bar seafood_restaurant fish_and_chips_restaurant fish_restaurant
    soul_food soup_restaurant special_diet_restaurant acai_bowls gluten_free_restaurant
    halal_restaurant health_food_restaurant jewish_restaurant kosher_restaurant
    live_and_raw_food_restaurant molecular_gastronomy_restaurant vegan_restaurant
    vegetarian_restaurant supper_club theme_restaurant wrap_restaurant
    fast_food_restaurant fondue_restaurant tapas_bar
  `],
  ["museum", ["kultur", "museum"], `
    museum art_museum asian_art_museum cartooning_museum contemporary_art_museum
    costume_museum decorative_arts_museum design_museum modern_art_museum
    photography_museum textile_museum aviation_museum childrens_museum history_museum
    civilization_museum community_museum military_museum national_museum science_museum
    computer_museum sports_museum state_museum
  `],
  ["bar", ["nattliv"], `
    bar bar_tabac beach_bar beer_bar champagne_bar cigar_bar cocktail_bar dive_bar
    drive_thru_bar gay_bar hookah_bar hotel_bar piano_bar pub irish_pub sake_bar
    speakeasy sports_bar tiki_bar vermouth_bar whiskey_bar wine_bar
  `],
  ["market", ["market"], `
    seafood_market health_market holiday_market night_market public_market flower_market
  `],
];
for (const [type, tags, labels] of PRIMARY_CATEGORY_GROUPS) {
  for (const label of labels.trim().split(/\s+/)) {
    if (!EXACT_TYPE_MAP.has(label)) EXACT_TYPE_MAP.set(label, { type, tags });
  }
}

const CATEGORY_TOKEN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const MAX_CATEGORY_LENGTH = 100;
const MAX_HIERARCHY_DEPTH = 16;
// Same closed map at acquisition and normalization: alternate-only or unsupported
// rows cannot crowd safe primary matches out of the 600-row acquisition budget.
const OVERTURE_ROUTE_PRIMARY_CATEGORIES = Object.freeze([...EXACT_TYPE_MAP.keys()]);
const TRAVEL_PRIMARY_SQL = OVERTURE_ROUTE_PRIMARY_CATEGORIES.map((label) => `'${label}'`).join(", ");
// The same closed map, grouped by Parranda route type, stratifies the sample:
// a dense restaurant quarter cannot spend the row budget of museums or parks.
const ROUTE_TYPE_PRIMARIES = new Map();
for (const [label, { type }] of EXACT_TYPE_MAP) {
  if (!ROUTE_TYPE_PRIMARIES.has(type)) ROUTE_TYPE_PRIMARIES.set(type, []);
  ROUTE_TYPE_PRIMARIES.get(type).push(label);
}
const ROUTE_TYPE_SQL = `CASE ${[...ROUTE_TYPE_PRIMARIES]
  .map(([type, labels]) => `WHEN category IN (${labels.map((label) => `'${label}'`).join(", ")}) THEN '${type}'`)
  .join(" ")} END`;

// Share the one universal sample across preferences while making room for
// narrow primary categories that would disappear in dense broad-type strata.
const SUBTYPE_STRATUM_SQL = ", CASE WHEN category IN (" + [
  "breakfast_and_brunch_restaurant", "cafe", "coffee_shop", "bakery",
  "art_museum", "modern_art_museum", "history_museum", "nature_reserve",
  "farmers_market", "flea_market", "public_market", "antique_store",
  "wine_bar", "cocktail_bar", "brewery", "beer_bar", "beer_garden",
].map(category => "'" + category + "'").join(", ") + ") THEN category ELSE route_type END";

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

function validCoordinate(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

function validCategory(value) {
  return typeof value === "string" && value.length <= MAX_CATEGORY_LENGTH && CATEGORY_TOKEN.test(value);
}

function categoryMapping(primary) {
  return validCategory(primary) ? EXACT_TYPE_MAP.get(primary) || null : null;
}

function validPrimaryHierarchy(primary, hierarchy) {
  return validCategory(primary) && Array.isArray(hierarchy)
    && hierarchy.length >= 1 && hierarchy.length <= MAX_HIERARCHY_DEPTH
    && hierarchy.every(validCategory) && new Set(hierarchy).size === hierarchy.length
    && hierarchy[hierarchy.length - 1] === primary;
}

function firstHttpUrl(values) {
  for (const value of Array.isArray(values) ? values : []) {
    try {
      const url = new URL(String(value || "").trim());
      if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
    } catch (_error) {
      // Malformed source atoms are ignored, never repaired.
    }
  }
  return null;
}

function normalizeOperationalStatus(value) {
  const status = String(value || "").trim().toLowerCase();
  if (status.includes("closed")) {
    return { status: "inactive", reasons: ["overture_operating_status_closed"] };
  }
  if (status === "open" || status === "active") {
    return { status: "source_indicated_active", reasons: ["overture_operating_status_active"] };
  }
  return { status: "unknown", reasons: [] };
}

function normalizeOvertureLicenses(values) {
  const allowed = new Set(OVERTURE_PLACE_LICENSES);
  const licenses = [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || "").trim())
    .filter((value) => allowed.has(value)))];
  return OVERTURE_PLACE_LICENSES.filter((license) => licenses.includes(license));
}

function mapOvertureRow(row, { minConfidence = DEFAULT_MIN_CONFIDENCE } = {}) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.id || "").trim();
  const name = String(row.name || "").trim();
  if (row.lat === null || row.lat === undefined || row.lng === null || row.lng === undefined) return null;
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  const confidence = Number(row.confidence);
  if (!/^[0-9a-f-]{20,64}$/i.test(id) || !name || !validCoordinate(lat, lng)) return null;
  if (!Number.isFinite(confidence) || confidence < minConfidence) return null;
  const operational = normalizeOperationalStatus(row.operating_status);
  if (operational.status === "inactive") return null;
  // Both aliases are projected from the SAME new taxonomy struct. No fallback
  // to legacy categories, a basic icon category, ancestors or alternate facets.
  if (!validPrimaryHierarchy(row.category, row.category_hierarchy)) return null;
  const mapping = categoryMapping(row.category);
  if (!mapping) return null;
  // Places is a multi-license dataset and each row's `sources` atoms own the
  // applicable license. Keep only the closed official set selected in SQL;
  // missing or newly unknown terms fail closed instead of being mislabeled.
  const licenses = normalizeOvertureLicenses(row.licenses);
  if (!licenses.length) return null;
  const brand = String(row.brand || "").trim() || null;
  const website = firstHttpUrl(row.websites);
  if (hasContradictoryFoodListing({ name, type: mapping.type, website })) return null;
  const details = normalizePlaceDetails({ kind: OVERTURE_KINDS[row.category] }, mapping.type);
  const record = {
    id: `overture-${id}`,
    name,
    type: mapping.type,
    lat,
    lng,
    tags: [...mapping.tags],
    sources: [{
      provider: "overture",
      family: "open_directory",
      tier: "inferred",
      url: OVERTURE_ATTRIBUTION_URL,
      license: licenses.join(" + "),
    }],
    chain: Boolean(brand),
    brand,
    operational_status: operational.status,
    operational_reasons: operational.reasons,
    ...(website ? { website } : {}),
    ...(details ? { place_details: details } : {}),
    ...(overtureVisitFacts(row.category) ? { visit_facts: overtureVisitFacts(row.category) } : {}),
    ...(["restaurant", "street-food"].includes(mapping.type) && overtureTable(row.category) ? { table: overtureTable(row.category) } : {}),
  };
  return hasGreenspaceCareFacilityConflict(record) ? null : asNightMarket(record, { marked: row.category === "night_market" });
}

function longitudeClause(lng, delta) {
  const min = lng - delta;
  const max = lng + delta;
  if (min < -180) return `(bbox.xmin >= ${(min + 360).toFixed(7)} OR bbox.xmin <= ${max.toFixed(7)})`;
  if (max > 180) return `(bbox.xmin >= ${min.toFixed(7)} OR bbox.xmin <= ${(max - 360).toFixed(7)})`;
  return `bbox.xmin BETWEEN ${min.toFixed(7)} AND ${max.toFixed(7)}`;
}

function kmPerDegreeLng(lat) {
  return KM_PER_DEGREE_LNG_AT_EQUATOR * Math.max(0.01, Math.abs(Math.cos((lat * Math.PI) / 180)));
}

// The same planar distance the SQL computes, so JavaScript assigns a record to
// the ring the query sampled it from. Longitude differences wrap at +/-180.
function sampleDistanceKm(anchor, point) {
  const dLat = (point.lat - anchor.lat) * KM_PER_DEGREE_LAT;
  const dLng = ((((point.lng - anchor.lng) + 540) % 360) - 180) * kmPerDegreeLng(anchor.lat);
  return Math.sqrt(dLat ** 2 + dLng ** 2);
}

function buildOvertureQuery({ release, lat, lng, radiusKm = DEFAULT_RADIUS_KM, rowLimit = QUERY_ROW_LIMIT, minConfidence = DEFAULT_MIN_CONFIDENCE, parquetPaths = null } = {}) {
  if (!RELEASE_PATTERN.test(String(release || "")) || !validCoordinate(lat, lng)) return null;
  const radius = clamp(radiusKm, 0.1, MAX_RADIUS_KM, DEFAULT_RADIUS_KM);
  const limit = Math.max(1, Math.min(Math.floor(Number(rowLimit) || QUERY_ROW_LIMIT), QUERY_ROW_LIMIT));
  const confidence = clamp(minConfidence, 0.5, 1, DEFAULT_MIN_CONFIDENCE);
  const lngKm = kmPerDegreeLng(lat);
  const latDelta = radius / KM_PER_DEGREE_LAT;
  const lngDelta = radius / lngKm;
  const latMin = Math.max(-90, lat - latDelta);
  const latMax = Math.min(90, lat + latDelta);
  const path = `${OVERTURE_S3_ROOT}/${release}/theme=places/type=place/*`;
  const prefix = `${OVERTURE_S3_ROOT}/${release}/theme=places/type=place/`;
  if (parquetPaths !== null && (!Array.isArray(parquetPaths) || !parquetPaths.length || parquetPaths.length > 64
    || parquetPaths.some(p => typeof p !== 'string' || !p.startsWith(prefix)
      || !/^part-[A-Za-z0-9_-]+\.zstd\.parquet$/.test(p.slice(prefix.length))))) return null;
  const parquetInput = parquetPaths === null ? `'${path}'` : `[${[...new Set(parquetPaths)].map(p => `'${p}'`).join(', ')}]`;
  const distance = `sqrt(pow((bbox.ymin - ${lat.toFixed(7)}) * ${KM_PER_DEGREE_LAT}, 2)`
    + ` + pow(((((bbox.xmin - ${lng.toFixed(7)}) + 540) % 360) - 180) * ${lngKm.toFixed(7)}, 2))`;
  // The shared walking-reach rings (day-capacity.js); the last runs to the edge.
  const ring = `CASE ${WALKING_REACH_RING_EDGES_KM.map((edge, index) => `WHEN distance_km < ${edge} THEN ${index}`).join(" ")}`
    + ` ELSE ${WALKING_REACH_RING_EDGES_KM.length} END`;
  // Stratified, not nearest-N: every (distance ring, route type) stratum offers
  // its nearest non-chain rows first, and the final order interleaves strata by
  // rank so the row budget is shared fairly across the whole walkable window.
  return `WITH window_rows AS (
  SELECT id,
    names.primary AS name,
    taxonomy.primary AS category,
    taxonomy.hierarchy AS category_hierarchy,
    confidence,
    operating_status,
    websites,
    brand.names.primary AS brand,
    list_distinct(list_transform(sources, source -> source.license)) AS licenses,
    bbox.xmin AS lng,
    bbox.ymin AS lat,
    ${distance} AS distance_km
  FROM read_parquet(${parquetInput}, hive_partitioning=1)
  WHERE bbox.ymin BETWEEN ${latMin.toFixed(7)} AND ${latMax.toFixed(7)}
    AND ${longitudeClause(lng, lngDelta)}
    AND confidence >= ${confidence.toFixed(3)}
    AND (operating_status IS NULL OR lower(operating_status) NOT LIKE '%closed%')
    AND taxonomy.primary IN (${TRAVEL_PRIMARY_SQL})
    AND len(taxonomy.hierarchy) BETWEEN 1 AND ${MAX_HIERARCHY_DEPTH}
    AND taxonomy.primary = list_extract(taxonomy.hierarchy, -1)
), strata AS (
  SELECT *, ${ring} AS reach_ring, ${ROUTE_TYPE_SQL} AS route_type
  FROM window_rows
  WHERE distance_km <= ${radius.toFixed(3)}
), ranked AS (
  SELECT *, row_number() OVER (
    PARTITION BY reach_ring, route_type${SUBTYPE_STRATUM_SQL} ORDER BY brand IS NOT NULL, distance_km, id
  ) AS stratum_rank
  FROM strata
)
SELECT id,
  name,
  category,
  category_hierarchy,
  confidence,
  operating_status,
  websites,
  brand,
  licenses,
  lng,
  lat
FROM ranked
ORDER BY stratum_rank, reach_ring, route_type, distance_km, id
LIMIT ${limit}`;
}

async function resolveLatestOvertureRelease({
  fetcher = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  endpoint = OVERTURE_STAC_ROOT,
  timeoutMs = DEFAULT_STAC_TIMEOUT_MS,
  signal = null,
} = {}) {
  if (typeof fetcher !== "function") return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), Math.max(100, Math.floor(Number(timeoutMs) || DEFAULT_STAC_TIMEOUT_MS)));
  try {
    const response = await fetcher(endpoint, {
      headers: { Accept: "application/json", "User-Agent": "Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)" },
      signal: controller.signal,
    });
    if (!response || response.ok !== true) return null;
    const payload = await response.json();
    const direct = String(payload?.latest || "").trim();
    if (RELEASE_PATTERN.test(direct)) return direct;
    const latestLink = Array.isArray(payload?.links)
      ? payload.links.find((link) => link?.rel === "child" && link?.latest === true)
      : null;
    const match = String(latestLink?.href || "").match(/\/(\d{4}-\d{2}-\d{2}\.\d+)\/catalog\.json$/);
    return match && RELEASE_PATTERN.test(match[1]) ? match[1] : null;
  } catch (_error) {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function createDuckDbQueryRows({ cacheDir = null } = {}) {
  return createBoundedOvertureQuery({ cacheDir });
}

function distanceKm(a, b) {
  const toRadians = (value) => (value * Math.PI) / 180;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const deltaLat = lat2 - lat1;
  const deltaLng = toRadians(b.lng - a.lng);
  const h = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function intentMatch(record, intents) {
  let fit = 0;
  let level = "none";
  for (const intent of intents) {
    const match = matchCandidateToIntent(record, intent);
    fit += match.strength;
    if (match.level === "strong" || (match.level === "weak" && level === "none")) level = match.level;
  }
  return { fit, level };
}

// Budget-aware fill for one request: (sample ring, route type) strata across
// the walkable disc. Requested intents weigh double (strong) or 1.5x
// (adjacent); within a stratum: intent fit, then non-chain, then proximity.
function spreadAcrossWalkingReach(entries, { band }) {
  return interleaveAcrossWalkingReach(entries, {
    walkingTargetBand: band,
    ringOf: (entry) => entry.ring,
    stratumOf: (entry) => entry.record.type,
    weightOf: (members) => (members.some((entry) => entry.level === "strong")
      ? 2
      : members.some((entry) => entry.level === "weak") ? 1.5 : 1),
    compare: (left, right) =>
      right.fit - left.fit ||
      Number(left.record.chain === true) - Number(right.record.chain === true) ||
      left.distance - right.distance ||
      String(left.record.id).localeCompare(String(right.record.id)),
  });
}

// Places a map draws and a directory only lists. One live day had a hotel named
// after a park as its park, another a distillery's office as its wine bar. Where
// the map has places of the kind close by, a directory row nobody else confirms
// is not needed; where it has none, the row is still the best there is.
const MAPPED_NEARBY_KM = 1.2;
const GREEN = { types: ['park', 'garden'], mapped: 1 };
const BAR = { types: ['bar', 'wine-bar', 'cocktail-bar'], mapped: 4 };
const MAPPED_KINDS = [GREEN, BAR];

function coveredByTheMap(record, primaryRecords) {
  const kind = MAPPED_KINDS.find(({ types }) => types.includes(record.type));
  if (!kind) return false;
  let near = 0;
  for (const primary of primaryRecords) {
    if (kind.types.includes(primary?.type) && Number.isFinite(primary.lat) && Number.isFinite(primary.lng) &&
        distanceKm(record, primary) <= MAPPED_NEARBY_KM &&
        // A park that is gone or shut says nothing about the one that is not.
        evaluateOperationalViability({ candidate: primary }).route_eligible !== false && ++near >= kind.mapped) return true;
  }
  return false;
}

function selectRecords(records, { anchor, requestedIntents = [], walkingTargetBand = null, corroborationRecords = [], knownRecords = [], heldIds = [], limit = DEFAULT_LIMIT } = {}) {
  // Apply the same negative consistency checks to retained samples before they
  // can rank or lend corroboration. Keep stored facts and receipts unchanged.
  records = records.filter(record => !hasGreenspaceCareFacilityConflict(record) && !hasContradictoryFoodListing(record));
  const { retained, ambiguous } = corroborationSelection(records, corroborationRecords);
  const intents = normalizeUserIntents(requestedIntents).intents;
  // What the reader kept, or has in the day they are editing, stays theirs.
  const held = new Set(heldIds);
  const known = [...(corroborationRecords || []), ...(knownRecords || [])];
  const entries = records.filter(record => !ambiguous.has(record.id) &&
    (retained.has(record.id) || held.has(record.id) || !coveredByTheMap(record, known))).map((record) => ({
    record,
    ...intentMatch(record, intents),
    distance: distanceKm(anchor, record),
    ring: walkingReachRing(sampleDistanceKm(anchor, record)),
  }));
  const ranked = [...entries].sort((left, right) =>
    right.fit - left.fit ||
    left.distance - right.distance ||
    String(left.record.id).localeCompare(String(right.record.id)));
  // Seed one member of each engine type before filling by fit/proximity. Dense
  // restaurant supply must not crowd every park, museum or local market out.
  const selected = [];
  const taken = new Set();
  const seenTypes = new Set();
  const representatives = exactInterestRepresentatives(ranked,
    intents.filter(intent => STABLE_PLACE_INTEREST_ROLES[intent]),
    (entry, intent) => matchCandidateToIntent(entry.record, intent).level === 'strong');
  for (const entry of representatives.slice(0, limit)) {
    seenTypes.add(entry.record.type);
    taken.add(entry);
    selected.push(entry.record);
  }
  for (const entry of ranked) {
    if (selected.length >= limit) return selected;
    if (seenTypes.has(entry.record.type)) continue;
    seenTypes.add(entry.record.type);
    taken.add(entry);
    selected.push(entry.record);
  }
  // Already-acquired evidence for the primary cannot disappear merely because
  // its directory twin is farther from the anchor than unrelated places. Keep
  // the original raw row; ordinary identity/reducer/gates still decide trust.
  for (const entry of ranked) {
    if (selected.length >= limit) break;
    if (taken.has(entry) || !retained.has(entry.record.id)) continue;
    taken.add(entry);
    selected.push(entry.record);
  }
  // Without a walking budget the directory stays proximity-first (nearby
  // surfaces such as Blitz). With one, the fill follows the day's reach.
  const band = normalizeWalkingTargetBand(walkingTargetBand);
  const remaining = ranked.filter((entry) => !taken.has(entry));
  const fill = band ? spreadAcrossWalkingReach(remaining, { band }) : remaining;
  for (const entry of fill) {
    if (selected.length >= limit) break;
    selected.push(entry.record);
  }
  return selected;
}

function corroborationSelection(records, primaryRecords) {
  const retained = new Set(), ambiguous = new Set();
  const ids = new Set(records.map(record => record.id));
  const primary = (Array.isArray(primaryRecords) ? primaryRecords : [])
    .filter(record => record && !ids.has(record.id))
    .map((record, index) => mapRecordToCandidate({ key: 'agnostic' }, record, null, index)).filter(Boolean);
  if (!primary.length) return { retained, ambiguous };
  const directory = records.map((record, index) => mapRecordToCandidate({ key: 'agnostic' }, record, null, index)).filter(Boolean);
  const primaryIds = new Set(primary.map(candidate => candidate.id));
  const resolved = resolveCandidateIdentity([...primary, ...directory]);
  const wikidataCache = createWikidataCache();
  for (const candidate of resolved.candidates) {
    const members = [candidate.id, ...(candidate.merged_from || []).map(record => record.id)];
    if (members.some(id => primaryIds.has(id))) for (const id of members) if (ids.has(id)) retained.add(id);
  }
  // Resolving only the selected prefix could manufacture corroboration when a
  // conflicting entity/address/alias witness lives beyond the cut. Withhold
  // potential twins which the full acquired universe could not safely merge.
  for (const candidate of directory) {
    if (!retained.has(candidate.id) && primary.some(p => mayMatch(p, candidate, wikidataCache) && matchIdentity(p, candidate).same)) ambiguous.add(candidate.id);
  }
  return { retained, ambiguous };
}

const { attestPublicPlaceRecords } = require('./source-url-evidence');

function createOvertureSource({
  queryRows = null,
  releaseResolver = resolveLatestOvertureRelease,
  assetResolver = null,
  assetFetcher = null,
  assetVerifier = null,
  now = Date.now,
  cacheDir = null,
  radiusKm = DEFAULT_RADIUS_KM,
  limit = DEFAULT_LIMIT,
  minConfidence = DEFAULT_MIN_CONFIDENCE,
} = {}) {
  const executeQuery = typeof queryRows === "function" ? queryRows : createDuckDbQueryRows({ cacheDir });
  // Injectable row fixtures own their offline query seam. Native acquisition
  // always uses the complete official release manifest, never a wildcard rescue.
  const resolveAssets = typeof assetResolver === 'function' ? assetResolver
    : (!queryRows || assetFetcher ? createOvertureAssetResolver({ fetcher: assetFetcher || globalThis.fetch }) : null);
  const boundedRadius = clamp(radiusKm, 0.1, MAX_RADIUS_KM, DEFAULT_RADIUS_KM);
  const boundedLimit = Math.max(1, Math.min(Math.floor(Number(limit) || DEFAULT_LIMIT), MAX_LIMIT));
  const boundedConfidence = clamp(minConfidence, 0.5, 1, DEFAULT_MIN_CONFIDENCE);
  const sampleKey = `r${boundedRadius}:c${boundedConfidence}`;
  const cacheKeyFor = ({ lat, lng } = {}) => `${Number(lat).toFixed(7)},${Number(lng).toFixed(7)}:${sampleKey}`;
  const hashQuery = query => createHash('sha256').update('overture-v6:normalizer-1\0').update(query).digest('hex');
  const sampleQuery = ({ release, parquetPaths, lat, lng }) => parquetPaths?.length === 0
    ? JSON.stringify({ empty: true, release, lat: lat.toFixed(7), lng: lng.toFixed(7), radius: boundedRadius, confidence: boundedConfidence })
    : buildOvertureQuery({ release, parquetPaths, lat, lng, radiusKm: boundedRadius, minConfidence: boundedConfidence });
  const verifyAssets = typeof assetVerifier === 'function' ? assetVerifier
    : (paths, options) => require('./overture-parquet-prefetch').inspectOvertureAssets(paths, options);
  const withReceipt = (records, receipt) => {
    Object.defineProperty(records, 'source_receipt', { value: receipt });
    return records;
  };

  // One bounded, stratified sample of the whole window. It depends only on the
  // anchor and the source's own caps, so it can be cached once and re-selected
  // for any preference set or walking budget without another S3 query.
  async function acquire({ lat, lng, signal, previousSample = null } = {}) {
    if (!validCoordinate(lat, lng)) return [];
    lat = Number(lat.toFixed(7)); lng = Number(lng.toFixed(7));
    try {
      signal?.throwIfAborted();
      const metadataDeadlineMs = Date.now() + DEFAULT_STAC_TIMEOUT_MS;
      const release = await releaseResolver({ signal });
      if (!RELEASE_PATTERN.test(String(release || '')) || signal?.aborted || Date.now() >= metadataDeadlineMs) throw new Error('overture_release_unavailable');
      const parquetPaths = resolveAssets
        ? await resolveAssets({ release, lat, lng, radiusKm: boundedRadius, signal, deadlineMs: metadataDeadlineMs, revalidate: Boolean(previousSample) }) : null;
      if (signal?.aborted || Date.now() >= metadataDeadlineMs) throw new Error('overture_cancelled');
      if (resolveAssets && !Array.isArray(parquetPaths)) throw new Error('overture_stac_unavailable');
      const query = sampleQuery({ release, parquetPaths, lat, lng });
      if (!query) throw new Error('overture_release_unavailable');
      const queryHash = hashQuery(query);
      const prior = previousSample?.receipt;
      const sameSample = Array.isArray(parquetPaths) && validSample(previousSample?.records, prior, now())
        && prior.release === release && prior.queryHash === queryHash
        && JSON.stringify(prior.assets.map(asset => asset.path)) === JSON.stringify(parquetPaths);
      // A freshly read complete manifest can itself prove the empty window.
      // There is no object to HEAD, and a metadata failure cannot reach here.
      if (Array.isArray(parquetPaths) && !parquetPaths.length) {
        return withReceipt([], { version: 1, release, queryHash, assets: [],
          acquiredAt: sameSample ? prior.acquiredAt : now(), verifiedAt: now(), recordsHash: digest([]) });
      }
      if (sameSample) {
        const assets = await verifyAssets(parquetPaths, { signal, deadlineMs: metadataDeadlineMs });
        signal?.throwIfAborted();
        if (Date.now() >= metadataDeadlineMs || !validAssets(assets, release)) throw new Error('overture_verification_failed');
        if (JSON.stringify(assets) === JSON.stringify(prior.assets)) {
          return withReceipt(structuredClone(previousSample.records), { ...structuredClone(prior), verifiedAt: now() });
        }
      }
      const rows = await executeQuery(query, { signal, ...(parquetPaths ? {
        prefetch: { paths: parquetPaths, window: { lat, lng, radiusKm: boundedRadius }, distanceFilter: 'sample-radius-v1' },
      } : {}) });
      signal?.throwIfAborted();
      const records = [];
      const seen = new Set();
      for (const row of Array.isArray(rows) ? rows : []) {
        const record = mapOvertureRow(row, { minConfidence: boundedConfidence });
        if (!record || seen.has(record.id) || distanceKm({ lat, lng }, record) > boundedRadius + 0.05) continue;
        seen.add(record.id);
        records.push(record);
      }
      // Native acquisition pins every fetched range to a strong object ETag.
      // Fixture-only row seams without that proof cannot populate v6 cache.
      if (Array.isArray(rows?.source_assets)) {
        const assets = rows.source_assets;
        if (!validAssets(assets, release) || JSON.stringify(assets.map(asset => asset.path)) !== JSON.stringify(parquetPaths)) {
          throw new Error('overture_unbound_acquisition');
        }
        return withReceipt(records, { version: 1, release, queryHash, assets: structuredClone(assets),
          acquiredAt: now(), verifiedAt: now(), recordsHash: digest(records) });
      }
      return records;
    } catch (_error) {
      const failed = [];
      Object.defineProperty(failed, 'source_error', { value: 'fetch_error' });
      return failed;
    }
  }

  // The bounded output for one request. A failed acquisition stays failed.
  function select(records, { lat, lng, requestedIntents = [], walkingTargetBand = null, corroborationRecords = [], knownRecords = [], heldIds = [] } = {}) {
    if (!Array.isArray(records) || records.source_error) return records;
    if (!validCoordinate(lat, lng)) return [];
    return attestPublicPlaceRecords(selectRecords(records, {
      anchor: { lat, lng },
      requestedIntents,
      walkingTargetBand,
      corroborationRecords, knownRecords, heldIds,
      limit: boundedLimit,
    }), 'overture');
  }

  const loadOvertureAround = async function loadOvertureAround(request = {}) {
    return select(await acquire(request), request);
  };
  loadOvertureAround.acquire = acquire;
  loadOvertureAround.select = select;
  // Everything besides the anchor that shapes the cached sample. The ring and
  // stratum layout itself is versioned by the cache namespace.
  loadOvertureAround.sampleKey = sampleKey;
  loadOvertureAround.cacheKeyFor = cacheKeyFor;
  loadOvertureAround.validateReceipt = (receipt, key) => {
    const pair = String(key).split(':')[0].split(',').map(Number);
    if (!validCoordinate(pair[0], pair[1]) || cacheKeyFor({ lat: pair[0], lng: pair[1] }) !== key
      || !validAssets(receipt?.assets, receipt?.release)) return false;
    const query = sampleQuery({ release: receipt.release, parquetPaths: receipt.assets.map(asset => asset.path), lat: pair[0], lng: pair[1] });
    return Boolean(query && receipt.queryHash === hashQuery(query));
  };
  // Older sample contracts are evidence only during a bounded positive
  // outage fallback. They cannot establish fresh absence or renew by HEAD.
  loadOvertureAround.validatePreviousReceipt = (receipt, key) => {
    const pair = String(key).split(':')[0].split(',').map(Number);
    if (!validCoordinate(pair[0], pair[1]) || cacheKeyFor({ lat: pair[0], lng: pair[1] }) !== key
      || !validAssets(receipt?.assets, receipt?.release)) return false;
    const query = sampleQuery({ release: receipt.release, parquetPaths: receipt.assets.map(asset => asset.path), lat: pair[0], lng: pair[1] });
    const previousQuery = query?.replace(SUBTYPE_STRATUM_SQL, '');
    return Boolean(previousQuery && previousQuery !== query &&
      [previousQuery, previousQuery.replace(/, 'used_bookstore'/g, '')]
        .some(previous => receipt.queryHash === hashQuery(previous)));
  };
  return loadOvertureAround;
}

module.exports = {
  OVERTURE_STAC_ROOT,
  OVERTURE_ATTRIBUTION_URL,
  DEFAULT_RADIUS_KM,
  DEFAULT_LIMIT,
  DEFAULT_MIN_CONFIDENCE,
  QUERY_ROW_LIMIT,
  OVERTURE_PLACE_LICENSES,
  OVERTURE_ROUTE_PRIMARY_CATEGORIES,
  categoryMapping,
  normalizeOvertureLicenses,
  mapOvertureRow,
  buildOvertureQuery,
  resolveLatestOvertureRelease,
  createDuckDbQueryRows,
  createOvertureSource,
  selectRecords,
};
