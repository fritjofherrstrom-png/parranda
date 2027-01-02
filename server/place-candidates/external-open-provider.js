/**
 * External / open evidence provider v1.
 *
 * The first bridge from the Candidate Spine to source-backed candidates BEYOND
 * the curated city catalog. It is deliberately fixture/injection backed and
 * makes NO network calls — a real OSM/Wikidata/open-data fetch would simply
 * populate the `dataset` this provider consumes; the architecture is identical.
 *
 *   external/open record
 *     → source-backed place candidate (NOT Parranda-verified)
 *     → explicit evidence claims (existence / location / category [+ consensus])
 *     → (reduced confidence → gates → fit) handled downstream by the spine
 *
 * Hard product stances baked in here:
 *   - external candidates are city_pack_owned:false, human_verified:false, and
 *     carry candidate_origin:"external_open" so nothing downstream can mistake
 *     them for curated truth.
 *   - confidence is NOT declared by this provider; it emits evidence and lets
 *     the reducer derive belief. Corroboration across source families is what
 *     lifts existence — a single weak family stays weak; consensus alone does
 *     not promote.
 *   - a record with no reliable location (no coords / no known place) becomes a
 *     map_result that the gates will keep out of user-facing moves.
 *
 * Deterministic and pure given its dataset.
 */

const { normalizeSignificance } = require("./place-significance");
const { normalizeTable } = require("./table-character");
const { withSourcePrice } = require("./visit-facts");
const { normalizePlaceCandidate, validatePlaceCandidate } = require("./contract");
const { normalizeOpeningHours, normalizeOpeningHoursSource } = require("./opening-hours");
const { normalizeSelectedHoursCalendar } = require('./opening-hours-calendar');
const { validSiteVisitStatus } = require('./site-visit-status');
const { normalizeSourceNameAliases } = require("./source-name-aliases");
const { createEvidence, SOURCE_FAMILIES } = require("../candidates/evidence");

const EXTERNAL_OPEN_PROVIDER_META = Object.freeze({
  provider_id: "open-data-osm-wikidata-v1",
  source_family: "map",
  source_tier: "inferred",
  source_policy: "open_data_attribution_required",
});

const CANDIDATE_ORIGIN = "external_open";

class ExternalOpenCandidateProvider {
  constructor(cityConfig, { dataset, observedAt = null, useBundledFixtures = false } = {}) {
    if (!cityConfig || typeof cityConfig !== "object") {
      throw new Error("ExternalOpenCandidateProvider requires a city config");
    }
    this.cityConfig = cityConfig;
    this.dataset = dataset;
    this.observedAt = observedAt;
    this.useBundledFixtures = useBundledFixtures === true;
  }

  listCandidates() {
    const records = resolveDataset(this.dataset, this.cityConfig, this.useBundledFixtures);
    return records
      .map((record, index) => mapRecordToCandidate(this.cityConfig, record, this.observedAt, index))
      .filter(Boolean);
  }
}

function createExternalOpenProvider(cityConfig, options = {}) {
  return new ExternalOpenCandidateProvider(cityConfig, options);
}

/**
 * Dataset resolution — FAIL CLOSED at runtime.
 *
 *   - a function → called once with cityConfig (injectable loader; lets tests
 *     count calls and lets a future real fetcher plug in)
 *   - an array → used directly (explicit injection)
 *   - undefined → []
 *
 * Bundled deterministic fixtures are NEVER auto-loaded at runtime; they exist
 * only as a development/testing aid and must be opted into explicitly via the
 * { useBundledFixtures: true } option (test/dev seam) — typically not exposed
 * over HTTP. This stops a `candidate_sources=open` runtime call from silently
 * surfacing demo records as if they were real source-backed open data.
 */
function resolveDataset(dataset, cityConfig, useBundledFixtures) {
  if (typeof dataset === "function") {
    const produced = dataset(cityConfig);
    return Array.isArray(produced) ? produced : [];
  }
  if (Array.isArray(dataset)) {
    return dataset;
  }
  if (useBundledFixtures === true) {
    const { getOpenCandidateFixtures } = require("./fixtures/open-candidates");
    return getOpenCandidateFixtures(cityConfig.key);
  }
  // Fail closed: no loader → no candidates. Real OSM/Wikidata wiring will pass
  // a dataset function; tests/dev opt into bundled fixtures explicitly.
  return [];
}

function mapRecordToCandidate(cityConfig, record, observedAt, index) {
  if (!record || typeof record !== "object") return null;
  const name = firstString(record.name, record.label, record.title);
  if (!name) return null;

  const hasCoords = Number.isFinite(record.lat) && Number.isFinite(record.lng);
  const type = firstString(record.type, record.category, "place");
  // Unclassified attribution and computed/environmental context do not assert
  // a place. Ignore them rather than manufacturing existence corroboration.
  const sources = Array.isArray(record.sources)
    ? record.sources.filter(source => source && normalizeFamily(source.family)) : [];
  if (!sources.length) return null;

  const evidence = buildEvidence(record, sources, hasCoords, type, observedAt);

  // Source tier = the strongest tier any contributing source claims. Provider
  // default applies when a source omits it.
  const sourceTier = strongestTier(sources) || EXTERNAL_OPEN_PROVIDER_META.source_tier;
  const primaryFamily = normalizeFamily(sources[0].family);

  const base = normalizePlaceCandidate({
    id: firstString(record.id, `${cityConfig.key}-ext-${index}`),
    city: cityConfig.key,
    label: name,
    type,
    // located → a real place we can route to; unlocated → a search-style result
    candidate_kind: hasCoords ? "real_place" : "map_result",
    lat: hasCoords ? record.lat : undefined,
    lng: hasCoords ? record.lng : undefined,
    area: firstString(record.area, record.neighborhood),
    tags: Array.isArray(record.tags) ? record.tags : [],
    time_fit: Array.isArray(record.time_fit) ? record.time_fit : [],
    route_roles: ["external_candidate"],
    source: {
      kind: "open_data",
      id: EXTERNAL_OPEN_PROVIDER_META.provider_id,
      // The name a source gives itself ("Visit Sweden", a reviewed feed's
      // label) is what a reader is shown; the provider id is only the
      // fallback for rows that carry no name (osm, overture, wikidata).
      label: firstString(sources[0]?.label, sources[0]?.provider, "open data"),
      url: firstString(sources[0]?.url),
    },
    trust: {
      // NOT verified, NOT declared-high — the reducer derives real belief.
      source_tier: sourceTier,
      confidence: "needs_review",
      human_verified: false,
      freshness: firstString(record.freshness, "fresh"),
    },
    city_pack_owned: false,
  });

  // Spine extras (validatePlaceCandidate tolerates additional fields).
  base.evidence = evidence;
  const { sourcePlaceDetails, normalizeSourcePriceLevel } = require('./place-details');
  const details = sourcePlaceDetails(record, type);
  if (details) base.place_details = details;
  const priceLevel = normalizeSourcePriceLevel(record.source_price_level);
  if (priceLevel) base.source_price_level = priceLevel;
  const readableName = require("../../shared/readable-name.mjs").normalizeReadableNames(record.readable_name, name);
  if (readableName) base.readable_name = readableName;
  const visitFacts = withSourcePrice(record.visit_facts, { type, priceLevel, source: base.source.label });
  if (visitFacts) base.visit_facts = visitFacts;
  base.candidate_origin = CANDIDATE_ORIGIN;
  base.provider_id = EXTERNAL_OPEN_PROVIDER_META.provider_id;
  base.source_family = primaryFamily;
  base.source_policy = firstString(record.source_policy, EXTERNAL_OPEN_PROVIDER_META.source_policy);
  // Source review is deliberately distinct from place-level human verification.
  // The shared gates only honor this bit for an official source under the exact
  // bounded reviewed-profile policy; arbitrary external rows cannot promote it.
  base.operator_reviewed_source = record.operator_reviewed_source === true;
  // Keep a deliberately bounded, machine-readable chain back to the exact
  // operator approval and worker observation. Raw loader configuration and
  // approval evidence stay server-side; route output only needs enough to
  // prove which immutable review and refresh admitted the stop.
  const trustedSource = normalizeTrustedSourceProvenance(record);
  if (trustedSource) base.trusted_source = trustedSource;
  // Chain signal (#272): carried verbatim from the loader record (OSM brand tag,
  // never name matching). Composition may prefer non-chain options; chains stay
  // valid sparse fallbacks.
  base.chain = record.chain === true;
  if (record.requested_identity === true) base.requested_identity = true;
  base.brand = typeof record.brand === "string" && record.brand.trim() ? record.brand.trim() : null;
  const website = safeHttpUrl(record.website);
  if (website) base.website = website;
  const significance = normalizeSignificance(record.significance);
  if (significance) base.significance = significance;
  const table = normalizeTable(record.table);
  if (table) base.table = table;
  const sourceNameAliases = normalizeSourceNameAliases(record.source_name_aliases);
  if (sourceNameAliases.length) base.source_name_aliases = sourceNameAliases;
  const sourceAddress = record.source_address;
  if (sourceAddress && typeof sourceAddress.street === 'string' &&
      typeof sourceAddress.house_number === 'string' &&
      sourceAddress.street.trim().length <= 120 && sourceAddress.house_number.trim().length <= 24 &&
      sourceAddress.street.trim() && sourceAddress.house_number.trim() &&
      !/[\r\n]/.test(sourceAddress.street + sourceAddress.house_number)) {
    base.source_address = {street:sourceAddress.street.trim(),house_number:sourceAddress.house_number.trim()};
  }
  const openingHours = normalizeOpeningHours(record.opening_hours);
  if (openingHours) base.opening_hours = openingHours;
  const hoursSource = openingHours && normalizeOpeningHoursSource(record.opening_hours_source);
  if (hoursSource && website) {
    const observedUrl = new URL(hoursSource.url), venueUrl = new URL(website);
    if (observedUrl.hostname.replace(/^www\./, '') === venueUrl.hostname.replace(/^www\./, '') &&
        observedUrl.pathname === venueUrl.pathname && observedUrl.search === venueUrl.search && observedUrl.port === venueUrl.port) {
      base.opening_hours_source = hoursSource;
    }
  }
  // An explicit invalid private calendar remains unknown instead of borrowing
  // a possibly incompatible weekly fact. This never changes place trust.
  if (Object.prototype.hasOwnProperty.call(record, 'selected_hours_calendar')) {
    base.selected_hours_calendar = normalizeSelectedHoursCalendar(record.selected_hours_calendar, { record: base });
  }
  const operationalStatus = normalizeOperationalStatus(record.operational_status);
  if (operationalStatus) base.operational_status = operationalStatus;
  const operationalReasons = normalizeOperationalReasons(record.operational_reasons);
  if (operationalReasons.length) base.operational_reasons = operationalReasons;

  if (record.operator_visit_evidence && (['confirmed_storefront', 'non_shopping_visit', 'closed_weekdays'].includes(record.operator_visit_evidence.status) ||
      validSiteVisitStatus(record.operator_visit_evidence, base))) {
    base.operator_visit_evidence = record.operator_visit_evidence;
  }
  return validatePlaceCandidate(base, `externalOpenCandidate[${index}]`);
}

function normalizeOperationalStatus(value) {
  const token = firstString(value).toLowerCase();
  return ["inactive", "source_indicated_active", "unknown"].includes(token) ? token : "";
}

function normalizeTrustedSourceProvenance(record) {
  if (
    record?.operator_reviewed_source !== true ||
    record?.source_policy !== "reviewed_profile_bounded_refresh"
  ) return null;
  const profileKey = boundedMachineValue(record.source_profile_key, {
    prefix: "place-source-profile-v1:",
    max: 160,
  });
  const profileRevision = boundedMachineValue(record.source_profile_revision, {
    prefix: "sha256:",
    max: 80,
  });
  const approvalKey = boundedMachineValue(record.source_approval_key, {
    prefix: "source-profile-approval-v1:",
    max: 160,
  });
  const sourceId = boundedMachineValue(record.source_feed_id, { max: 120 });
  const adapter = boundedMachineValue(record.source_adapter, { max: 80 });
  const adapterContractRevision = boundedMachineValue(record.source_adapter_contract_revision, { max: 80 });
  const observedAt = normalizedIso(record.source_observed_at);
  const expiresAt = normalizedIso(record.source_expires_at);
  if (
    !profileKey || !profileRevision || !approvalKey || !sourceId || !adapter ||
    !adapterContractRevision ||
    !observedAt || !expiresAt || expiresAt <= observedAt
  ) return null;
  return {
    profile_key: profileKey,
    profile_revision: profileRevision,
    approval_key: approvalKey,
    source_id: sourceId,
    adapter,
    adapter_contract_revision: adapterContractRevision,
    observed_at: observedAt,
    expires_at: expiresAt,
  };
}

function boundedMachineValue(value, { prefix = "", max = 120 } = {}) {
  const token = firstString(value);
  if (!token || token.length > max || (prefix && !token.startsWith(prefix))) return "";
  return /^[A-Za-z0-9._:+-]+$/.test(token) ? token : "";
}

function normalizedIso(value) {
  const date = new Date(firstString(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function normalizeOperationalReasons(values) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => firstString(value).toLowerCase())
      .filter((value) => /^[a-z0-9_:-]{1,80}$/.test(value)),
  )];
}

function safeHttpUrl(value) {
  const raw = firstString(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch (_error) {
    return "";
  }
}

function buildEvidence(record, sources, hasCoords, type, observedAt) {
  const evidence = [];

  for (const source of sources) {
    const family = normalizeFamily(source.family);
    const ref = {
      provider_id: firstString(source.provider, source.provider_id, "open-data"),
      source_family: family,
      source_tier: firstString(source.tier, "inferred"),
      url: firstString(source.url) || undefined,
      // provider_id keys the source; label is what the stop's credit shows.
      label: firstString(source.label, source.provider) || undefined,
    };
    const freshness = firstString(source.freshness, record.freshness, "fresh");
    // A cache hit is not a new source observation. Sources with acquisition
    // timestamps retain them when mapped for a later Planner request.
    const sourceObservedAt = normalizedIso(source.observed_at) || observedAt;

    evidence.push(
      createEvidence({ claim_type: "existence", value: true, ...ref, observed_at: sourceObservedAt, freshness }),
    );
    if (hasCoords) {
      evidence.push(
        createEvidence({
          claim_type: "location",
          value: { lat: record.lat, lng: record.lng },
          ...ref,
          observed_at: sourceObservedAt,
          freshness,
        }),
      );
    }
    evidence.push(
      createEvidence({ claim_type: "category", value: type, ...ref, observed_at: sourceObservedAt, freshness }),
    );
  }

  // Consensus is recorded as evidence but quarantined — banding + the reducer
  // make sure it confirms, never promotes.
  const popularity = record.popularity || record.consensus;
  if (popularity && typeof popularity === "object") {
    const ref = {
      provider_id: "map-consensus",
      source_family: "map",
      source_tier: "inferred",
      url: firstString(popularity.url) || undefined,
    };
    if (Number.isFinite(popularity.count)) {
      evidence.push(createEvidence({ claim_type: "popularity", value: popularity.count, ...ref, observed_at: observedAt }));
    }
    if (Number.isFinite(popularity.rating)) {
      evidence.push(createEvidence({ claim_type: "sentiment", value: popularity.rating, ...ref, observed_at: observedAt }));
    }
  }

  return evidence;
}

function normalizeFamily(family) {
  const value = firstString(family).toLowerCase();
  return SOURCE_FAMILIES.has(value) && !["computed", "environmental"].includes(value) ? value : null;
}

const TIER_RANK = { official: 5, verified: 4, curated: 3, computed: 2, editorial: 2, inferred: 1, fallback: 0 };
function strongestTier(sources) {
  let best = null;
  let bestRank = -1;
  for (const source of sources) {
    const tier = firstString(source.tier).toLowerCase();
    const rank = TIER_RANK[tier];
    if (rank !== undefined && rank > bestRank) {
      bestRank = rank;
      best = tier;
    }
  }
  return best;
}

function firstString(...values) {
  return values.map((value) => String(value === undefined || value === null ? "" : value).trim()).find(Boolean) || "";
}

module.exports = {
  EXTERNAL_OPEN_PROVIDER_META,
  CANDIDATE_ORIGIN,
  ExternalOpenCandidateProvider,
  createExternalOpenProvider,
  mapRecordToCandidate,
};
