/**
 * Agnostic route-output EXPERIMENT (#259) — flag-gated route mutation/synthesis.
 *
 * This is the first step from observability to capability on
 * /api/route-recommendations: behind an explicit experiment flag, a
 * coordinate-only / non-citypack ("any-place") request can RETURN an
 * experimental route built from trusted source-backed candidates — or, when
 * strict eligibility fails, honest blockers and no route.
 *
 * Hard rules:
 *   - Mutation/synthesis happens ONLY when the caller passes the explicit
 *     experiment flag (gated in app.js, NEVER by `inspect=`).
 *   - The baseline result object is never mutated in place: we deep-clone first.
 *   - Trusted candidates come from the server loader and geo-bounded server catalogs. The
 *     public request payload can never inject candidates (fail-closed).
 *   - No named-city or narrow-intent branching: the agnostic context is built
 *     purely from coordinates.
 *   - The experimental route is honest: candidate role order can seed a small
 *     proximity sequence, but only inside this flag-gated experiment and only
 *     when the produced order passes walking-budget validation. It still
 *     surfaces walking distance/minute ESTIMATES and may carry a bounded
 *     selected-local-day source-hours fact — never raw schedules, current-open
 *     state, a live arrival time, or "better/optimal/fastest/shortest" claims.
 *
 * Pure except for the awaited trusted loader + injectable walking router.
 * Deterministic given its inputs.
 */

const { buildAgnosticCityContext } = require("../candidates/agnostic-context");
const { normalizeUserIntents } = require("../candidates/intent-vocabulary");
const { EXISTENCE_CLAIM_TYPES } = require("../candidates/evidence");
const { buildProviderSpecs } = require("../candidates/candidate-pool");
const { DEFAULT_LIMIT_PER_ROLE, selectPlannerRoleCandidates } = require("./role-selector");
const {
  chooseDayInterests,
  freeRhythmDayProfile,
  ignoredForExplicitPreferences,
  normalizeIntentMode,
  publishInterestChoice,
} = require("./parranda-chooses");
const { summarizeDayflowHonesty } = require("./dayflow-honesty");
const { buildCandidateCombinationInspect } = require("./candidate-combination-inspect");
const { distanceKm, resolveAgnosticCandidateReachPolicy } = require("./candidate-reach-policy");
const { namedAreaOf } = require("./named-area");
const { buildRouteCandidateFromCandidateCombination } = require("./candidate-combination-route-adapter");
const { assessCityCandidateReadiness } = require("../place-candidates/readiness");
const { readClockInstant } = require("../lib/clock");
const {
  buildSelectedDayHoursFact,
  buildLocalDayAvailabilityWindow,
  evaluateOpeningHoursForWindow,
  FEAST_DAY_UNCONFIRMED,
  feastDayAvailability,
  feastDayHours,
  normalizeOpeningHours,
  isAlwaysClosedOpeningHours,
  normalizeSelectedDayHoursFact,
} = require("../place-candidates/opening-hours");
const { normalizeSelectedHoursCalendar, resolveCandidateDayHours } = require('../place-candidates/opening-hours-calendar');
const { validateAgnosticWalkingOrder } = require("./agnostic-route-walking-validation");
const { areaPointsOf } = require("./area-places");
const { operatorClosureForWindow } = require('../place-candidates/operator-visit-evidence');
const { dayStopCap, opensAfterDay } = require("./mealtimes");
const { clockMinutes } = require("../../shared/day-window.mjs");
const { dayClock } = require("../../shared/day-clock.mjs");
const { closureAtArrival, dayStartMinute } = require("./arrival-estimate");
const { placeChosenEvents } = require("./chosen-events");
const { buildAgnosticRouteOrdering, daypartForRole, knownLastDaypartForRole, timeBandRank } = require("./agnostic-route-ordering");
const { resolveWalkableMicroBase } = require("./walkable-micro-base");
const { resolveAgnosticContext, collectInfluenceReasons, planningClock } = require("./agnostic-route-context");
const { buildDayflowContext } = require("./dayflow-context");
const { buildDayWeatherSummary } = require("./day-weather-summary");
const { calibrateAgnosticRouteReadiness } = require("./agnostic-route-readiness-calibration");
const { buildAgnosticConstraintNegotiation } = require("./agnostic-constraint-negotiation");
const { resolveAgnosticWalkingTargetBand } = require("./agnostic-walking-target");
const { settlePinsWithinWalkingBudget } = require("./pin-walking-budget");
const { classifyUnhonouredPins, PIN_REFUSAL_REASONS } = require("./pin-refusal-reasons");
const { collectCommitmentUpstreamEligibleIds } = require("./commitment-eligibility");
const { EXCLUDED_LOADED_IDS } = require("./excluded-candidates");
const { weaveEveningEventRouteStop } = require("../candidates/event-route-stop-weave");
const { MUSIC_ROUTE_ALTERNATIVES } = require("../candidates/evening-event-weave");
const { generateAgnosticRecommendations, buildLegMetrics } = require("../route-engine");
const { projectRouteToSelectedStopChain } = require("./route-public-geometry");
const { replacementKeepsOtherStops } = require("./walking-fit-selection");
const { candidatesOfWalkablePart, isWalkTooLong } = require("./walkable-part");
const {
  canonicalPriority, dayEditOutcome, isComparableWalk, normalizeDayEdit,
  routeNeedsMealSpacing, acceptMealSpacedFinal,
} = require('./day-composition-policy');
const { activeLiveChoices } = require('./live-occurrence-choice');
const { normalizeSourceWebsite } = require('../lib/source-website');
const {
  buildAgnosticEngineCityConfig,
  mapPlannerReservoirToSourceCandidates,
  mapSameRoleReserve,
  mapCafeReserve,
  mapEveningMarketReserve,
  buildWalkingFitReservoirs,
  shorterSwapCandidates,
} = require("./agnostic-engine-compose");

// A route needs at least an ordered pair of geocoded, stable-id stops. Fewer
// than this is honestly "not a route".
const MIN_VIABLE_GEOCODED_STOPS = 2;
// Geometry coherence that is honest enough to present an (unvalidated) order.
const ACCEPTABLE_COHERENCE = new Set(["strong", "ok"]);

// Loader status → explicit, honest blocker. Mirrors the #257 diagnostic mapping
// so HTTP and diagnostics never drift.
const LOADER_BLOCKERS = Object.freeze({
  no_loader_configured: "no_trusted_loader",
  no_anchor: "no_anchor_for_trusted_fetch",
  error_failed_closed: "loader_error",
  "loaded:0": "no_usable_trusted_records",
  skipped: "external_candidates_not_requested",
});

/**
 * Resolve trusted server-side candidate records. The public payload is never
 * consulted here — only the injected openDataLoader. Fail-closed: any
 * missing/empty/error state becomes an explicit status, never a throw.
 */
async function resolveTrustedHelpers({
  externalRequested,
  openDataLoader,
  anchor,
  requestedIntents = [],
  anchorMode = "unknown",
  spatialScope = null,
  walkingTargetBand = null,
  dayRhythm = null,
}) {
  const baseStatus = {
    status: "skipped",
    external_candidates_requested: Boolean(externalRequested),
    anchor: anchor || null,
  };
  if (!externalRequested) {
    return { helpers: {}, sourceStatus: baseStatus, trustedRecords: [] };
  }
  if (typeof openDataLoader !== "function") {
    return { helpers: {}, sourceStatus: { ...baseStatus, status: "no_loader_configured" }, trustedRecords: [] };
  }
  if (!anchor) {
    return { helpers: {}, sourceStatus: { ...baseStatus, status: "no_anchor" }, trustedRecords: [] };
  }
  try {
    const records = await openDataLoader({
      ...anchor,
      requestedIntents: Array.isArray(requestedIntents) ? requestedIntents : [],
      anchorMode: normalizeAnchorMode(anchorMode),
      spatialScope,
      walkingTargetBand,
      ...(dayRhythm ? { dayRhythm } : {}),
    });
    const loaderStatus = typeof records?.loader_status === "string" ? records.loader_status : null;
    const loaderError = records?.loader_error || null;
    const collection = sanitizeLoaderCollectionMetadata(records?.loader_metadata);
    if (loaderStatus === "error_failed_closed") {
      return {
        helpers: {},
        sourceStatus: { ...baseStatus, status: "error_failed_closed", error: loaderError, ...(collection ? { collection } : {}) },
        trustedRecords: [],
      };
    }
    if (!Array.isArray(records)) {
      return {
        helpers: {},
        sourceStatus: { ...baseStatus, status: "loaded:0", error: loaderError, ...(collection ? { collection } : {}) },
        trustedRecords: [],
      };
    }
    if (records.length === 0) {
      return {
        helpers: {},
        sourceStatus: { ...baseStatus, status: "loaded:0", error: loaderError, ...(collection ? { collection } : {}) },
        // A filtered empty array can still carry private server-owned identity
        // for records that were loaded and then excluded. Preserve the exact
        // array without treating it as usable candidate supply.
        trustedRecords: records,
      };
    }
    return {
      helpers: { external_provider: { dataset: records } },
      sourceStatus: {
        ...baseStatus,
        status: `loaded:${records.length}`,
        error: loaderError,
        ...(collection ? { collection } : {}),
      },
      trustedRecords: records,
    };
  } catch (_error) {
    return {
      helpers: {},
      sourceStatus: { ...baseStatus, status: "error_failed_closed", error: "fetch_error" },
      trustedRecords: [],
    };
  }
}

function normalizeAnchorMode(value) {
  return ["coordinates", "place"].includes(String(value)) ? String(value) : "unknown";
}

const PRIMARY_COLLECTIONS = new Set([
  "cached_supply",
  "first_pass_while_expanding",
  "neighbouring_budget_cache",
  "background_refresh",
]);
const PRIMARY_COLLECTION_REASONS = new Set([
  "primary_outstanding_at_wait_bound",
  "primary_failed",
  "no_answered_map_evidence",
]);

function sanitizeLoaderCollectionMetadata(value) {
  if (!value || typeof value !== "object") return null;
  const profile = (input) => {
    if (!input || typeof input !== "object") return null;
    return {
      record_count: Number.isFinite(input.record_count) ? input.record_count : 0,
      category_count: Number.isFinite(input.category_count) ? input.category_count : 0,
      requested_intent_count: Number.isFinite(input.requested_intent_count) ? input.requested_intent_count : 0,
      requested_intents_covered: sanitizeTokens(input.requested_intents_covered),
      requested_intents_partial: sanitizeTokens(input.requested_intents_partial),
      requested_intents_missing: sanitizeTokens(input.requested_intents_missing),
    };
  };
  const capacity = (input) => {
    if (!input || typeof input !== "object") return null;
    return {
      target_km: finiteOrNull(input.target_km),
      target_floor_km: finiteOrNull(input.target_floor_km),
      independent_candidate_count: Number.isFinite(input.independent_candidate_count)
        ? input.independent_candidate_count
        : 0,
      category_count: Number.isFinite(input.category_count) ? input.category_count : 0,
      candidate_span_km: finiteOrNull(input.candidate_span_km),
      anchor_reach_km: finiteOrNull(input.anchor_reach_km),
      can_support_target: typeof input.can_support_target === "boolean" ? input.can_support_target : null,
    };
  };
  return {
    base_radius_km: finiteOrNull(value.base_radius_km),
    selected_radius_km: finiteOrNull(value.selected_radius_km),
    attempted_radius_km: finiteOrNull(value.attempted_radius_km),
    expansion_applied: value.expansion_applied === true,
    expansion_trigger: safeToken(value.expansion_trigger),
    selection_reason: safeToken(value.selection_reason),
    anchor_mode: normalizeAnchorMode(value.anchor_mode),
    requested_intents: sanitizeTokens(value.requested_intents),
    expansion_query_intents: sanitizeTokens(value.expansion_query_intents),
    initial_profile: profile(value.initial_profile),
    selected_profile: profile(value.selected_profile),
    initial_day_capacity: capacity(value.initial_day_capacity),
    selected_day_capacity: capacity(value.selected_day_capacity),
    cache: sanitizeLoaderCacheSummary(value.cache),
    // Set when the map evidence was read from a local regional extract and
    // not from a live provider answer: which extract, and when its data ends.
    map_snapshot: sanitizeMapSnapshot(value.map_snapshot),
    // How the primary map source took part. Absent when it was awaited live.
    //   cached_supply              answered from this request's own cache entry
    //   first_pass_while_expanding its first pass answered; only the wider
    //                              query was outstanding at the bounded wait
    //   neighbouring_budget_cache  this anchor's fresh answer for another
    //                              walking budget (`primary_collection_target_km`)
    //                              while this budget's was outstanding or failed
    //   background_refresh         no answered map evidence at the bounded wait;
    //                              other families composed the day
    primary_collection: PRIMARY_COLLECTIONS.has(value.primary_collection)
      ? value.primary_collection
      : null,
    primary_collection_reason: PRIMARY_COLLECTION_REASONS.has(value.primary_collection_reason)
      ? value.primary_collection_reason
      : null,
    primary_collection_target_km: finiteOrNull(value.primary_collection_target_km),
    // Present only when a map group reached the loader's safety ceiling, so
    // part of that group in the disc was not read (oldest ids were kept).
    ...(sanitizeSourceCut(value.source_cut) ? { source_cut: sanitizeSourceCut(value.source_cut) } : {}),
    spatial_scope: sanitizeSpatialScopeSummary(value.spatial_scope),
    source_completion: value.source_completion && ['partial', 'complete'].includes(value.source_completion.status) ? {
      status: value.source_completion.status,
      reason: safeToken(value.source_completion.reason),
      pending: finiteOrNull(value.source_completion.pending),
      completed: finiteOrNull(value.source_completion.completed),
      failed: finiteOrNull(value.source_completion.failed),
    } : null,
    operator_evidence: value.operator_evidence && typeof value.operator_evidence === 'object' ? {
      attempted: finiteOrNull(value.operator_evidence.attempted),
      confirmed: finiteOrNull(value.operator_evidence.confirmed),
      excluded: finiteOrNull(value.operator_evidence.excluded),
      candidates: (Array.isArray(value.operator_evidence.candidates) ? value.operator_evidence.candidates : []).slice(0, 4).map(item => ({
        id: typeof item.id === 'string' ? item.id.slice(0, 160) : null,
        status: ['confirmed_storefront', 'non_shopping_visit', 'closed_weekdays', 'unresolved', 'not_observed'].includes(item.status) ? item.status : null,
      })),
    } : null,
    regional_scout: sanitizeRegionalScout(value.regional_scout),
  };
}

function sanitizeLoaderCacheSummary(value) {
  if (!value || typeof value !== "object" || value.served_stale !== true) return null;
  return {
    served_stale: true,
    stale_age_seconds: Number.isFinite(value.stale_age_seconds)
      ? Math.max(0, Math.floor(value.stale_age_seconds))
      : null,
    refresh_reason: safeToken(value.refresh_reason),
  };
}

// Every extract whose records the day keeps, oldest first, and whether a live
// provider answer is mixed in. A label that is present but cannot be read in
// full is not shortened: it publishes as `unreadable`, which a shared day
// refuses, rather than as a day with no snapshot.
const MAX_MAP_SNAPSHOT_EXTRACTS = 4;
function sanitizeMapSnapshot(value) {
  if (value === undefined || value === null) return null;
  const extracts = value && typeof value === "object" && Array.isArray(value.extracts) ? value.extracts : null;
  const read = extracts && extracts.length >= 1 && extracts.length <= MAX_MAP_SNAPSHOT_EXTRACTS
    ? extracts.map(extract => {
        const region = safeToken(extract?.region);
        const dataMs = typeof extract?.data_timestamp === "string" ? Date.parse(extract.data_timestamp) : NaN;
        return region && Number.isFinite(dataMs) ? { region, data_timestamp: new Date(dataMs).toISOString() } : null;
      })
    : null;
  if (!read || read.includes(null) || typeof value.includes_live_answer !== "boolean") return { unreadable: true };
  return { extracts: read, includes_live_answer: value.includes_live_answer };
}

function sanitizeSourceCut(value) {
  if (!value || typeof value !== "object") return null;
  const groups = sanitizeTokens(value.groups);
  const bound = finiteOrNull(value.bound);
  if (!groups.length || !(bound > 0)) return null;
  return { bound, groups, order: safeToken(value.order), radius_km: finiteOrNull(value.radius_km) };
}

function sanitizeSpatialScopeSummary(value) {
  if (!value || typeof value !== "object") return null;
  return {
    source: safeToken(value.source),
    kind: safeToken(value.kind),
    collection_mode: safeToken(value.collection_mode),
    diagonal_km: finiteOrNull(value.diagonal_km),
  };
}

function sanitizeRegionalScout(value) {
  if (!value || typeof value !== "object") return null;
  return {
    attempted: value.attempted === true,
    status: safeToken(value.status),
    reason: safeToken(value.reason),
    selected_anchor: safeToken(value.selected_anchor),
    cluster_count: Number.isFinite(value.cluster_count) ? value.cluster_count : 0,
    clusters: (Array.isArray(value.clusters) ? value.clusters : []).slice(0, 2).map((cluster) => ({
      id: safeToken(cluster?.id),
      record_count: Number.isFinite(cluster?.record_count) ? cluster.record_count : 0,
      requested_intents_covered: sanitizeTokens(cluster?.requested_intents_covered),
      requested_intents_missing: sanitizeTokens(cluster?.requested_intents_missing),
    })),
  };
}

function attachMicroBaseSummary(sourceStatus, summary) {
  if (!summary || !sourceStatus || typeof sourceStatus !== "object") return sourceStatus;
  return {
    ...sourceStatus,
    collection: {
      ...(sourceStatus.collection || {}),
      walkable_micro_base: summary,
    },
  };
}

function attachWalkableMicroBaseToRoute(route, summary) {
  if (!route || !summary?.applied) return route;
  route.walkable_micro_base = {
    mode: summary.mode,
    reason: summary.reason,
    shift_km: summary.shift_km,
    cluster_candidate_count: summary.cluster_candidate_count,
    covered_intents: sanitizeTokens(summary.covered_intents),
  };
  route.caveats = dedupe([
    ...(Array.isArray(route.caveats) ? route.caveats : []),
    "walkable_micro_base_selected",
  ]);
  return route;
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function safeToken(value) {
  return typeof value === "string" && /^[a-z0-9_:-]{1,80}$/.test(value) ? value : null;
}

function sanitizeTokens(values) {
  return [...new Set((Array.isArray(values) ? values : []).map(safeToken).filter(Boolean))].slice(0, 12);
}

function safeAssessReadiness(cityConfig, options) {
  try {
    return assessCityCandidateReadiness(cityConfig, options);
  } catch (_error) {
    return null;
  }
}

function admitExperimentalInferredExternalCandidate({ candidate, derived, gates } = {}) {
  const hasCoords = Number.isFinite(candidate?.lat) && Number.isFinite(candidate?.lng);
  const attribution = collectCandidateAttribution(candidate);
  const sourceTier = String(candidate?.trust?.source_tier || "").toLowerCase();
  const external = candidate?.candidate_origin === "external_open" || candidate?.city_pack_owned === false;
  const sourceBacked = attribution.length > 0;
  if (!external || sourceTier !== "inferred" || !hasCoords || !hasText(candidate?.label) || !sourceBacked) {
    return { allowed: false };
  }
  // Encyclopedic records include historical institutions/collections. A type,
  // coordinate and website seed do not establish a present-day visit. Keep
  // knowledge as corroboration under the ordinary gates; the experimental
  // current-place exception must not turn knowledge-only evidence into a stop.
  // Unknown/missing family labels and duplicate knowledge providers add no
  // independent place evidence. Pins use the same admitted pool.
  const placeFamilies = new Set((candidate.evidence || [])
    .filter(item => EXISTENCE_CLAIM_TYPES.has(item.claim_type) && Number(item.weight) > 0 && item.value !== false)
    .map(item => item.source_ref?.source_family));
  const independentPlaceFamilies = new Set(["catalog", "official", "map", "open_directory", "community", "editorial", "live"]);
  if (placeFamilies.has("open_knowledge") && ![...placeFamilies].some(family => independentPlaceFamilies.has(family))) {
    return { allowed: false, reasons: ["knowledge_only_requires_independent_place_evidence"] };
  }
  const gateReasons = Array.isArray(gates?.reasons) ? gates.reasons : [];
  const reasons = dedupe([
    "experimental_inferred_external_admission",
    "source_backed_external_candidate",
    "has_coordinates",
    ...gateReasons,
  ]);
  if (candidate?.trust?.human_verified !== true && Number(derived?.provenance_diversity || 0) < 2) {
    reasons.push("blocked_promotion_uncorroborated");
  }
  if (String(derived?.existence_confidence || "") === "low") {
    reasons.push("low_existence_confidence");
  }
  return {
    allowed: true,
    policy: "experimental_inferred_external",
    reasons: dedupe(reasons),
    gate_reasons: gateReasons,
  };
}

function collectCandidateAttribution(candidate) {
  const evidence = Array.isArray(candidate?.evidence) ? candidate.evidence : [];
  return evidence
    .map((item) => item && item.source_ref)
    .filter((ref) => ref && (hasText(ref.provider_id) || hasText(ref.url) || hasText(ref.label)));
}

function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Decide whether a trusted candidate combination is eligible to BECOME the
 * returned route. Hard blockers prevent mutation; caveats accompany a produced
 * route. Readiness (#place-candidates/readiness thresholds) is surfaced as an
 * honest caveat, not a hard block — the produced route is always experimental.
 */
function evaluateEligibility({
  externalRequested,
  sourceStatus,
  adaptedBody,
  candidateReadiness,
  engineSourceCandidates = null,
  plannerRoles = null,
  candidateCombination = null,
  curatedCandidateCount = 0,
  geometryAuthority = "combination",
  dayEdit = null,
}) {
  const blockers = [];
  // Walking-order honesty is decided downstream by the #261 walking-budget
  // validation step — not pre-asserted here.
  const caveats = [];
  const checks = {};

  checks.external_candidates_requested = Boolean(externalRequested);
  if (!externalRequested) {
    blockers.push("external_candidates_not_requested");
  }

  const loaderStatus = (sourceStatus && sourceStatus.status) || "skipped";
  checks.trusted_loader_status = loaderStatus;
  if (curatedCandidateCount) checks.curated_candidate_count = curatedCandidateCount;
  const loaderBlocker = LOADER_BLOCKERS[loaderStatus];
  // External failures remain observable, but cannot veto independently gated
  // catalog supply. Geometry, preferences and walking still decide eligibility.
  // With no catalog supply, keep the existing loader blockers.
  if (externalRequested && loaderBlocker && curatedCandidateCount === 0 &&
      !(dayEdit?.action === 'remove' && !dayEdit.release_extent && loaderStatus === 'loaded:0')) {
    blockers.push(loaderBlocker);
  }

  const stops = Array.isArray(adaptedBody?.stops) ? adaptedBody.stops : [];
  const combinationGeocodedStops = stops.filter(
    (stop) =>
      stop &&
      stop.candidate_id &&
      stop.coordinates &&
      Number.isFinite(stop.coordinates.lat) &&
      Number.isFinite(stop.coordinates.lng),
  );
  const engineGeocodedStops = (Array.isArray(engineSourceCandidates) ? engineSourceCandidates : []).filter(
    (candidate) =>
      candidate && candidate.id && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng),
  );
  const geocodedStops = engineGeocodedStops.length ? engineGeocodedStops : combinationGeocodedStops;
  const geocodedCount = geocodedStops.length;
  // Manual shortening is not automatic route readiness. Count only factual
  // eligible supply; a zero/one-stop choice never fabricates a source pair.
  const minimumCount = dayEdit?.release_extent ? MIN_VIABLE_GEOCODED_STOPS : dayEdit?.action === 'remove' ? 0
    : dayEdit ? Math.min(MIN_VIABLE_GEOCODED_STOPS, dayEdit.target_stop_count) : MIN_VIABLE_GEOCODED_STOPS;
  const coherence = (adaptedBody?.geometry_summary && adaptedBody.geometry_summary.coherence) || "incomplete";
  const reachExcludedCount = Number(plannerRoles?.reach_policy?.excluded_candidate_count) || 0;
  const outsideOriginReach =
    (Array.isArray(candidateCombination?.reasons) &&
      candidateCombination.reasons.includes("no_combination_within_origin_reach")) ||
    (reachExcludedCount > 0 && geocodedCount < minimumCount);
  checks.geocoded_stop_count = geocodedCount;
  checks.combination_geocoded_stop_count = combinationGeocodedStops.length;
  if (engineGeocodedStops.length) checks.engine_reservoir_geocoded_stop_count = engineGeocodedStops.length;
  checks.geometry_coherence = coherence;
  if (outsideOriginReach) checks.candidate_cluster_within_origin_reach = false;
  if (geocodedCount < minimumCount) {
    blockers.push("insufficient_geocoded_candidates");
  }
  if (outsideOriginReach) {
    blockers.push("candidate_cluster_outside_origin_reach");
  } else if (dayEdit && geocodedCount < MIN_VIABLE_GEOCODED_STOPS) {
    checks.geometry_validation = 'manual_short_day';
  } else if (!ACCEPTABLE_COHERENCE.has(coherence)) {
    // Pairwise span describes a role-ordered seed, not the walk the engine
    // selects and sequences. A fixed 2.5 km seed veto made even no-limit days
    // impossible before that authoritative selection ran. Only the engine may
    // defer a complete, geocoded seed's spread verdict; its FINISHED public
    // chain must pass the existing independent walking budgets before mutation.
    if (geometryAuthority === "engine" && coherence === "weak" &&
        combinationGeocodedStops.length === stops.length && stops.length >= MIN_VIABLE_GEOCODED_STOPS) {
      checks.geometry_validation = "engine_walk_pending";
    } else {
      blockers.push(coherence === "incomplete" ? "incomplete_geometry" : "weak_geometry");
    }
  }

  // Readiness reuse — honest SOFT caveat. A real, coherent trusted pair still
  // produces an (experimental) route, but we never hide that the place is below
  // the planner-candidate readiness bar.
  checks.can_support_planner = candidateReadiness ? Boolean(candidateReadiness.can_support_planner) : null;
  checks.real_place_count = candidateReadiness ? candidateReadiness.real_place_count ?? null : null;
  checks.coordinate_coverage = candidateReadiness ? candidateReadiness.coordinate_coverage ?? null : null;
  checks.candidate_pipeline = buildCandidatePipelineChecks({
    candidateReadiness,
    plannerRoles,
    candidateCombination,
    combinationGeocodedCount: combinationGeocodedStops.length,
    engineGeocodedCount: engineGeocodedStops.length,
  });
  if (plannerRoles?.reach_policy) {
    checks.candidate_reach_policy = {
      policy: plannerRoles.reach_policy.policy,
      max_origin_distance_km: plannerRoles.reach_policy.max_origin_distance_km,
      scope_kind: plannerRoles.reach_policy.scope_kind,
    };
  }
  if (candidateReadiness && candidateReadiness.can_support_planner === false) {
    caveats.push("below_planner_candidate_threshold");
  }

  return {
    eligible: blockers.length === 0,
    blockers: dedupe(blockers),
    caveats: dedupe(caveats),
    checks,
  };
}

function buildCandidatePipelineChecks({
  candidateReadiness,
  plannerRoles,
  candidateCombination,
  combinationGeocodedCount,
  engineGeocodedCount,
}) {
  const pipeline = plannerRoles?.pipeline_summary || {};
  return {
    coordinate_ready_real_place_count: candidateReadiness?.coordinate_ready_real_place_count ?? null,
    identity_resolved_candidate_count: pipeline.identity_resolved_candidate_count ?? null,
    eligible_pool_candidate_count: pipeline.eligible_pool_candidate_count ?? null,
    rejected_candidate_count: pipeline.rejected_candidate_count ?? null,
    availability_evaluated_candidate_count: pipeline.availability_evaluated_candidate_count ?? null,
    availability_excluded_candidate_count: pipeline.availability_excluded_candidate_count ?? null,
    availability_unresolved_candidate_count: pipeline.availability_unresolved_candidate_count ?? null,
    role_relevant_candidate_count: pipeline.role_relevant_candidate_count ?? null,
    role_surface_candidate_count: pipeline.role_surface_candidate_count ?? null,
    ...(plannerRoles?.reach_policy
      ? {
          reach_eligible_candidate_count: plannerRoles.reach_policy.eligible_candidate_count,
          reach_excluded_candidate_count: plannerRoles.reach_policy.excluded_candidate_count,
        }
      : {}),
    combination_selected_candidate_count: Array.isArray(candidateCombination?.selected)
      ? candidateCombination.selected.length
      : null,
    combination_geocoded_stop_count: combinationGeocodedCount,
    engine_reservoir_geocoded_stop_count: engineGeocodedCount || 0,
  };
}

/**
 * Build the experimental primary_route from the adapted candidate body. It stays
 * clearly experimental. Without #261 walking validation it omits geometry/timing;
 * after validation it uses the existing route-result walking fields (`legs`,
 * `map_path_points`) and bounded selected-day source hours while still avoiding
 * raw schedules, current-open-state, or live-arrival claims.
 */
function buildExperimentalPrimaryRoute({ cityKey, adaptedBody, walkingValidation = null, routeOrdering = null, currentTimeBand = null, anchoredToLocalTime = false, trimmedDayparts = [] }) {
  const inputStops = Array.isArray(adaptedBody?.stops) ? adaptedBody.stops : [];
  const stops = inputStops.map((stop) => {
    const selectedDayHours = normalizeSelectedDayHoursFact(stop.selected_day_hours);
    const website = normalizeSourceWebsite(stop.website);
    return {
      id: stop.candidate_id || null,
      label: stop.label || null,
      role: stop.role || null,
      origin: stop.origin || null,
      confidence: stop.confidence || null,
      // #275 — honest daypart label (morning…evening), approximate arc position,
      // NOT a scheduled clock time. Derived from the same role→slot map ordering
      // uses, so the label always matches the sequence.
      daypart: daypartForRole(stop.role || null),
      lat: stop.coordinates && Number.isFinite(stop.coordinates.lat) ? stop.coordinates.lat : null,
      lng: stop.coordinates && Number.isFinite(stop.coordinates.lng) ? stop.coordinates.lng : null,
      ...(["known", "unknown"].includes(selectedDayHours?.status) ? { selected_day_hours: selectedDayHours } : {}),
      ...(website ? { website } : {}),
    };
  });
  const stopIds = stops.map((stop) => stop.id).filter(Boolean);
  const gateDiagnostics = inputStops
    .map((stop) => buildGateDiagnostic(stop))
    .filter(Boolean);

  const base = {
    id: `agnostic-experimental:${cityKey || "agnostic"}:${[...stopIds].sort().join("+") || "empty"}`,
    experimental: true,
    experimental_agnostic_route: true,
    source: "trusted_candidate_pool",
    // Neutral, honest title — no city name, no "better/best/optimal/fastest".
    title: "Experimental any-place candidate route",
    // Order is whatever trusted candidate order the caller supplied: candidate
    // role order by default, or the flag-gated proximity sequence after it has
    // passed walking-budget validation. Validation itself never reorders.
    main_stops: stops,
    target_roles: Array.isArray(adaptedBody?.target_roles) ? adaptedBody.target_roles : [],
    unresolved_roles: Array.isArray(adaptedBody?.unresolved_roles) ? adaptedBody.unresolved_roles : [],
    geometry_summary: adaptedBody?.geometry_summary || null,
    trust_summary: adaptedBody?.trust_summary || null,
    gate_diagnostics: gateDiagnostics,
    route_ordering: sanitizeRouteOrdering(routeOrdering),
  };

  // #261/#265 — when the supplied candidate order passed walking-budget
  // validation, surface honest walking distance/minute ESTIMATES (heuristic or
  // OSRM, never a live arrival time). The supplied order may be original role
  // order or the #265 proximity sequence; validation checked it, it did not
  // optimize it.
  if (walkingValidation && walkingValidation.valid && walkingValidation.result) {
    const wr = walkingValidation.result;
    const totalWalkMinutes = (Array.isArray(wr.legs) ? wr.legs : []).reduce(
      (sum, leg) => sum + (Number.isFinite(leg && leg.estimated_walk_minutes) ? leg.estimated_walk_minutes : 0),
      0,
    );
    const caveats = ["experimental"];
    if (wr.source !== "osrm" || wr.fallbackUsed) caveats.push("heuristic_walking_estimate");
    if (wr.fallbackUsed) caveats.push("walking_router_fallback_used");
    if (routeOrdering && routeOrdering.applied) caveats.push("experimental_daypart_sequence");
    // #275 — daypart-arc honesty. The arc is the ordered list of stop dayparts.
    // When the trusted current local band is known and sits AFTER the arc's
    // earliest daypart, the day leads with an already-past part of the day —
    // surface that honestly rather than pretending it is anchored to "now".
    const daypartHonesty = buildRouteDaypartHonesty({
      daypartArc: stops.map((stop) => stop.daypart),
      currentTimeBand,
      anchoredToLocalTime,
      trimmedDayparts,
    });
    caveats.push(...daypartHonesty.caveats);
    return {
      ...base,
      summary:
        "Experimental route composed from trusted source-backed candidates. The stop order follows a rough daypart rhythm and has been validated against a walking budget; walking distances and minutes are estimates, not a live arrival time.",
      order_source:
        routeOrdering && routeOrdering.applied
          ? routeOrdering.source || "trusted_candidate_pool+daypart_rhythm+proximity_sequence"
          : "trusted_candidate_pool+candidate_role_order",
      order_confidence: "walking_budget_validated",
      routing_source: wr.source || "heuristic",
      estimated_km: wr.estimatedKm,
      estimated_walk_minutes: totalWalkMinutes,
      legs: wr.legs,
      map_path_points: wr.pathPoints,
      ...daypartHonesty,
      caveats,
    };
  }

  // Fallback (no validation supplied): the pre-#261 unvalidated shape.
  const hasSelectedDayHours = stops.some((stop) => stop.selected_day_hours?.status === 'known');
  return {
    ...base,
    summary:
      "Experimental route composed from trusted source-backed candidates. Stop order is unvalidated; no walking time or current opening state is implied.",
    order_source: "candidate_role_order",
    order_confidence: "unvalidated",
    routing_source: "none",
    caveats: [
      "walking_order_unvalidated",
      "no_walking_time",
      hasSelectedDayHours ? "selected_day_hours_not_live" : "no_opening_hours",
      "experimental",
    ],
  };
}

function sanitizeRouteOrdering(ordering) {
  if (!ordering || typeof ordering !== "object") return null;
  return {
    applied: Boolean(ordering.applied),
    changed: Boolean(ordering.changed),
    source: ordering.source || null,
    confidence: ordering.confidence || null,
    original_stop_ids: Array.isArray(ordering.original_stop_ids) ? ordering.original_stop_ids : [],
    ordered_stop_ids: Array.isArray(ordering.ordered_stop_ids) ? ordering.ordered_stop_ids : [],
    reasons: Array.isArray(ordering.reasons) ? ordering.reasons : [],
    fallback_used: Boolean(ordering.fallback_used),
    fallback_reason: ordering.fallback_reason || null,
    failed_sequence_validation: ordering.failed_sequence_validation || null,
  };
}

// #276 — anchor the day to the trusted current local band by dropping stops
// whose daypart is already fully past. Conservative: never thins the day below
// two stops, and if anchoring would, keeps the full arc untouched (the caller
// then preserves the #275 not-anchored caveat). Only the caller decides WHEN to
// call this (today-dated requests with a known timezone) — this is pure.
function anchorAdaptedBodyToCurrentBand(adaptedBody, currentRank) {
  const stops = Array.isArray(adaptedBody?.stops) ? adaptedBody.stops : [];
  const kept = [];
  const trimmedDayparts = [];
  for (const stop of stops) {
    const daypart = daypartForRole(stop.role || null);
    const rank = timeBandRank(daypart);
    if (rank !== null && rank < currentRank) {
      if (!trimmedDayparts.includes(daypart)) trimmedDayparts.push(daypart);
    } else {
      kept.push(stop);
    }
  }
  if (kept.length < 2 || kept.length === stops.length) {
    return { anchored: false, adaptedBody, trimmedDayparts: [] };
  }
  return {
    anchored: true,
    trimmedDayparts,
    adaptedBody: {
      ...adaptedBody,
      stops: kept,
      stop_ids: kept.map((s) => s.candidate_id || s.id || s.place_id).filter(Boolean),
      target_roles: kept.map((s) => s.role).filter(Boolean),
    },
  };
}

// Anchor BEFORE composition so ordering and geometry use the actual reservoir.
// A role's usual daypart is only a heuristic: a requested experience with
// source-supported availability in the remaining day can move to the current
// band. An explicitly requested experience with unknown hours keeps the full
// unanchored arc rather than being discarded on typical timing alone. With fewer than two retained
// candidates, keep the full arc and its explicit not-anchored caveat.
//
// An evening plan for today, for a day with a rhythm (the planner always sends
// one). A role whose kind of experience fits the evening (a meal, a view) is
// planned for tonight. A requested experience whose kind usually fits the
// daytime (a museum, a market) stays in tonight's plan: unknown hours do not
// mean it only works by day, and the reader's picks are never moved to another
// date. A place that serves a pick only partly still serves it. Such a pick is
// planned for tonight and named as unconfirmed tonight, the same way for one
// pick or several. Non-requested daytime places are trimmed as at any band,
// known closures are never planned, and a plan that would keep fewer than two
// stops keeps the full arc and its caveat.
function anchorSourceCandidatesToCurrentBand(sourceCandidates, currentRank, pinnedIds = [], preferences = [], preserveRequestedUnknownTime = false) {
  const candidates = Array.isArray(sourceCandidates) ? sourceCandidates : [];
  const requested = normalizeUserIntents(preferences).intents;
  const currentBand = ["morning", "midday", "afternoon", "evening"][currentRank];
  const eveningPlan = currentBand === "evening" && preserveRequestedUnknownTime;
  // An explicit "keep this" outranks the typical-timing heuristic. Trimming a
  // pinned place because its role usually happens earlier in the day would drop
  // exactly what the user asked to keep.
  const pins = new Set(Array.isArray(pinnedIds) ? pinnedIds : []);
  const kept = [];
  const trimmedDayparts = [];
  let keptUnconfirmed = false;
  let retimed = false;
  let retainedUnknownRequestedTime = false;
  let keptOpenNow = 0;
  const unchanged = { anchored: false, candidates, trimmedDayparts: [] };
  for (const candidate of candidates) {
    const role = candidate?.role || (Array.isArray(candidate?.route_roles) ? candidate.route_roles[0] : null);
    const daypart = daypartForRole(role || null);
    const rank = timeBandRank(daypart);
    // On a feast day the ordinary hours still say when a place fits the day;
    // that they are unconfirmed is said on the place itself.
    const sourceAvailable = candidate?.availability?.eligible === true &&
      (candidate.availability.status === "available_in_window" || candidate.availability.reason === FEAST_DAY_UNCONFIRMED);
    const requestedExperience = Array.isArray(candidate?.covered_preferences) &&
      requested.some(intent => candidate.covered_preferences.includes(intent));
    const servesPick = requestedExperience || (Array.isArray(candidate?.partial_preferences) &&
      requested.some(intent => candidate.partial_preferences.includes(intent)));
    const notKnownClosed = candidate?.availability?.eligible !== false;
    const passed = rank !== null && rank < currentRank;
    if (passed && currentBand && sourceAvailable && requestedExperience) {
      kept.push({ ...candidate, anchored_daypart: currentBand });
      retimed = true;
    } else if (eveningPlan && passed && notKnownClosed && knownLastDaypartForRole(role || null) === "evening") {
      kept.push({ ...candidate, anchored_daypart: "evening" });
      retimed = true;
    } else if (eveningPlan && passed && servesPick && notKnownClosed) {
      kept.push({ ...candidate, anchored_daypart: "evening" });
      keptUnconfirmed = true;
    } else if (preserveRequestedUnknownTime && passed && requestedExperience && notKnownClosed) {
      // Typical timing is not a source closure. Keep the explicit experience
      // with unknown hours, but do not claim this full arc is anchored to now.
      kept.push(candidate);
      retainedUnknownRequestedTime = true;
    } else if (preserveRequestedUnknownTime && passed && sourceAvailable) {
      // A place whose own hours are open in what is left of the day is not
      // trimmed for its typical daypart: the source fact outranks typical
      // timing. It is placed in the current band; whether a visit still fits
      // before it closes is the arrival check's question (arrival-estimate.js).
      // It does not count toward the two places that let anchoring trim at
      // all, so it never causes a trim that would not happen without it.
      kept.push({ ...candidate, anchored_daypart: currentBand });
      keptOpenNow += 1;
      retimed = true;
    } else if (passed && !pins.has(String(candidate?.id ?? ""))) {
      if (!trimmedDayparts.includes(daypart)) trimmedDayparts.push(daypart);
    } else {
      kept.push(candidate);
    }
  }
  const eveningKept = eveningPlan && (retimed || keptUnconfirmed);
  if (kept.length - keptOpenNow < 2 || retainedUnknownRequestedTime || (kept.length === candidates.length && !retimed && !eveningKept)) {
    return unchanged;
  }
  return { anchored: true, candidates: kept, trimmedDayparts };
}

// The requested picks whose every published place has unknown hours and a kind
// that usually fits the daytime. Read from the finished day only: a place the
// day does not use says nothing about the ones it shows, and neither does a
// shown place whose hours end before the visit fits.
function unconfirmedPicksTonight(stops, preferences) {
  const serving = intent => (Array.isArray(stops) ? stops : []).filter(stop => stop?.is_live_event !== true &&
    [stop?.covered_preferences, stop?.partial_preferences].some(served => Array.isArray(served) && served.includes(intent)));
  const fitsTonight = stop => stop.arrival_hours?.status !== "ended" &&
    (stop.selected_day_hours?.status === "known" || knownLastDaypartForRole(stop.role) === "evening");
  return normalizeUserIntents(preferences).intents.filter(intent => {
    const places = serving(intent);
    return places.length > 0 && !places.some(fitsTonight);
  }).sort();
}

function buildRouteDaypartHonesty({
  daypartArc,
  currentTimeBand = null,
  anchoredToLocalTime = false,
  trimmedDayparts = [],
  unconfirmedTonightPreferences = [],
  stopRoles = [],
} = {}) {
  const arc = (Array.isArray(daypartArc) ? daypartArc : []).filter(Boolean);
  // Requested picks an evening plan keeps although only places whose kind
  // usually fits the daytime serve them, in the stops' own preference
  // vocabulary. Only an anchored evening carries them.
  const unconfirmed = anchoredToLocalTime && Array.isArray(unconfirmedTonightPreferences)
    ? [...new Set(unconfirmedTonightPreferences.filter(value => typeof value === "string" && value))]
    : [];
  const currentRank = timeBandRank(currentTimeBand);
  // A balanced day that interleaves bands withholds its arc labels, but its
  // stops still say whether the day leads with dayparts already past (review,
  // 25 Oct 2026: a museum and a gallery at 20:00 carried no note at all). Each
  // stop is read by the last daypart its role still fits, so a museum at 15:00
  // or an evening walk at 20:00 is not "past"; an unknown role has no daypart.
  const stopRanks = arc.length ? [] : (Array.isArray(stopRoles) ? stopRoles : [])
    .map(role => timeBandRank(knownLastDaypartForRole(role))).filter(rank => rank !== null);
  const earliestRank = arc.length ? timeBandRank(arc[0]) : stopRanks.length ? Math.min(...stopRanks) : null;
  const caveats = [];
  if (anchoredToLocalTime) caveats.push("day_anchored_to_current_time");
  if (!anchoredToLocalTime && currentRank !== null && earliestRank !== null && earliestRank < currentRank) {
    caveats.push("daypart_arc_precedes_local_time");
  }
  if (unconfirmed.length) caveats.push("picks_unconfirmed_tonight");
  return {
    daypart_arc: arc,
    current_local_time_band: currentRank !== null ? currentTimeBand : null,
    anchored_to_local_time: Boolean(anchoredToLocalTime),
    trimmed_dayparts: Array.isArray(trimmedDayparts) ? [...new Set(trimmedDayparts.filter(Boolean))] : [],
    ...(unconfirmed.length ? { unconfirmed_tonight_preferences: unconfirmed } : {}),
    caveats,
  };
}

function buildGateDiagnostic(stop) {
  const admission = stop?.experimental_admission;
  const admitted = Boolean(admission && admission.allowed === true);
  const localFeelReasons = Array.isArray(stop?.local_feel_reasons) ? stop.local_feel_reasons : [];
  // #272 — a gate-passing external candidate can still be a chain or a
  // secondary-type pick; surface that honestly on any selected stop that has a
  // local-feel signal, not only experimentally admitted ones. Stops with
  // neither admission nor a local-feel signal stay out of the diagnostics list
  // (today's behavior).
  if (!admitted && !localFeelReasons.length) return null;
  const diagnostic = {
    candidate_id: stop.candidate_id || null,
    role: stop.role || null,
  };
  if (admitted) {
    diagnostic.policy = admission.policy || "experimental_inferred_external";
    diagnostic.reasons = Array.isArray(admission.reasons) ? admission.reasons : [];
    diagnostic.gate_reasons = Array.isArray(admission.gate_reasons) ? admission.gate_reasons : [];
  }
  if (localFeelReasons.length) diagnostic.local_feel_reasons = localFeelReasons;
  return diagnostic;
}

/**
 * A minimal, clearly-experimental day for an unknown/non-citypack place whose
 * baseline returned `days: []`. It intentionally does NOT mimic a finalized
 * Planner day: no date_signals, no dayflow_context, no alternatives.
 */
function buildExperimentalDay({ date, primaryRoute }) {
  return {
    date: date || null,
    experimental: true,
    experimental_agnostic_day: true,
    source: "agnostic_route_output_experiment",
    note: "Experimental any-place candidate day — not a finalized Parranda planner day.",
    primary_route: primaryRoute,
    alternatives: [],
  };
}

/**
 * Deep-clone the baseline result, then either replace days[0].primary_route or
 * synthesize a minimal experimental first day. The original is never mutated.
 */
function applyRouteMutation({ baselineResult, primaryRoute, date }) {
  const clone = deepClone(baselineResult);
  const days = Array.isArray(clone.days) ? clone.days : [];

  if (days[0] && days[0].primary_route) {
    days[0].primary_route = primaryRoute;
    days[0].experimental_agnostic_route_applied = true;
    clone.days = days;
  } else {
    clone.days = [buildExperimentalDay({ date, primaryRoute }), ...days.slice(1)];
  }
  return clone;
}

/**
 * Build the public root for an engaged any-place experiment.
 *
 * The normal Planner baseline may come from the default city when no `city` was
 * supplied. Only compact presence facts may survive in experiment diagnostics;
 * the fallback route and city truth must never survive as the public any-place
 * result. In particular, a non-promoted experiment has no public day, and a
 * promoted route must not inherit the fallback city's identity, home base, or
 * readiness.
 */
function buildAgnosticPublicResult({
  result,
  routeApplied = false,
  manualEmptyApplied = false,
  requestedCity = null,
  cityFallbackUsed = false,
} = {}) {
  const publicResult = deepClone(result || {});
  publicResult.city = requestedCity || null;
  publicResult.requested_city = requestedCity || null;
  publicResult.city_fallback_used = Boolean(requestedCity && cityFallbackUsed);
  // The baseline's display label names the FALLBACK city, never the requested
  // place — on this path no recognized city exists to name. (It went unnoticed
  // while the only fallback label was Swedish "Rom", which no "rome" check saw.)
  publicResult.city_label = null;
  publicResult.resolved_home_base = null;
  publicResult.resolved_start = null;
  publicResult.resolved_end = null;
  publicResult.readiness = null;
  if (!routeApplied) {
    const day = publicResult.days?.[0];
    publicResult.days = manualEmptyApplied && day?.manual_empty_day === true && !day.primary_route
      ? [{ date: day.date, primary_route: null, alternatives: [], manual_empty_day: true }]
      : [];
  }
  return publicResult;
}

function buildExperimentBlock({
  routeMutation,
  eligibility,
  baselineResult,
  candidateReadiness,
  experimentalRoute,
  sourceStatus,
  walkingValidation = null,
  routeOrdering = null,
  context = null,
  dayflowContextPresent = false,
  requestedDate = null,
  plannerRoles = null,
  walkingKmTarget = null,
}) {
  const baselineDay = baselineResult && Array.isArray(baselineResult.days) ? baselineResult.days[0] : null;
  const block = {
    experimental: true,
    route_mutation: routeMutation,
    selected_variant: routeMutation ? "experimental_agnostic" : "baseline",
    source: "trusted_candidate_pool",
    source_status: sourceStatus || null,
    eligibility,
    baseline: {
      had_primary_route: Boolean(baselineDay && baselineDay.primary_route),
      had_readiness: Boolean(baselineResult && baselineResult.readiness),
    },
    candidate_readiness: candidateReadiness || null,
    experimental_route: routeMutation ? experimentalRoute : null,
    readiness_blockers: eligibility.blockers,
    caveats: eligibility.caveats,
  };
  block.readiness_calibration = calibrateAgnosticRouteReadiness({
    routeMutation,
    eligibility,
    candidateReadiness,
    experimentalRoute,
    sourceStatus,
    walkingValidation,
    routeOrdering,
    context,
    dayflowContextPresent,
    requestedDate,
  });
  block.constraint_negotiation = buildAgnosticConstraintNegotiation({
    routeMutation,
    experimentalRoute,
    plannerRoles,
    walkingKmTarget,
    walkingValidation,
    blockers: eligibility.blockers,
  });
  return block;
}

function buildBlockedAgnosticRouteOutputExperiment({ baselineResult, blocker, sourceStatus = null }) {
  return buildExperimentBlock({
    routeMutation: false,
    eligibility: {
      eligible: false,
      blockers: [blocker],
      caveats: [],
      checks: {},
    },
    baselineResult,
    candidateReadiness: null,
    experimentalRoute: null,
    sourceStatus,
  });
}

/**
 * Compose the agnostic route-output experiment.
 *
 * With `intentMode: "parranda_chooses"` and no explicit preferences, the
 * engine chooses the day's interests from the same trusted evidence and
 * publishes that choice as `experiment.parranda_chooses`.
 *
 * @returns {Promise<{ result: object, experiment: object }>} `result` is the
 *   baseline (unchanged) when not eligible, or a deep-cloned mutated/synthesized
 *   result when eligible. `experiment` is the top-level diagnostics block.
 */
// Availability and publication consume the same authoritative local-day
// projection. Ordinary windows attached to uncertainty are source context only.
function calendarObservationNow(clock) {
  const instant = readClockInstant(clock);
  return instant ? instant.getTime() : NaN;
}

function calendarDayAvailability(record, { date, context, window }) {
  const projected = resolveCandidateDayHours(record, { date,
    timezone: context?.timezoneKnown ? context.contextBlock?.time?.timezone : null,
    availabilityWindow: window,
    now: Number.isFinite(context?.calendarObservedNow) ? context.calendarObservedNow : NaN,
    country: context?.countryCode || null,
  });
  if (!projected) return null;
  let fact = projected.selected_day_hours;
  if (!fact && projected.status === 'unknown' && projected.ordinary_day_hours) {
    const ordinary = projected.ordinary_day_hours;
    fact = { status: 'unknown', all_day: false, windows: [], ordinary_status: ordinary.status,
      ordinary_windows: ordinary.windows, uncertainty: /holiday/.test(projected.reason) ? 'holiday_exceptions' : 'unresolved_conditions',
      date: ordinary.date, timezone: ordinary.timezone, source_url: ordinary.source_url, observed_at: ordinary.observed_at };
  }
  const selected = normalizeSelectedDayHoursFact(fact);
  return { eligible: projected.eligible, reason: projected.reason,
    status: projected.status === 'unknown' ? 'unknown' : projected.eligible ? 'available_in_window' : 'closed_for_window',
    ...(selected ? { selected_day_hours: selected } : {}),
  };
}

function withCandidateHours(composition, snapshot, requestedDate) {
  // The composer resolves omitted dates too; use that same private day identity
  // even when publication withholds a route. Never infer another date in UI.
  const date = snapshot?.date || requestedDate;
  const facts = new Map();
  const ctx = snapshot?.context;
  const window = ctx?.timezoneKnown ? buildLocalDayAvailabilityWindow({ requestedDate: date, nowLocalIso: ctx.now, endMinute: ctx.endMinute }) : null;
  for (const record of snapshot?.records || []) {
    const calendar = calendarDayAvailability(record, { date, context: ctx, window });
    if (calendar) {
      if (calendar.selected_day_hours && record.id != null) facts.set(String(record.id), calendar.selected_day_hours);
      continue;
    }
    const closure = window ? operatorClosureForWindow(record, window) : null;
    const fact = closure?.selected_day_hours || (window ? feastDayHours(buildSelectedDayHoursFact(record.opening_hours, window), date, ctx.countryCode) :
      isAlwaysClosedOpeningHours(record.opening_hours) ? { status: 'closed', all_day: false, windows: [] } : null);
    if (!fact) continue;
    const source = record.opening_hours_source;
    const normalized = normalizeSelectedDayHoursFact({ ...fact,
      ...(source && window ? { date, timezone: ctx.contextBlock.time.timezone,
        source_url: source.url, observed_at: source.observed_at } : {}),
    });
    if (normalized && record.id != null) facts.set(String(record.id), normalized);
  }
  return { ...composition, candidateHours: facts };
}

// The single exit of every any-place composition: original compose, day edits
// (Keep/Replace/Remove), the Live route upgrade replay and the async planner
// status worker all return through here. Place media are hydrated exactly once,
// on the final composed day, after hydrateVisitContent ran inside the engine
// pass and before any caller can publish or share the day. Hydrating each
// intermediate trial (focus fallback, enrichment replay) instead would spend the
// wait budget more than once per request.
async function composeAgnosticRouteOutput(args) {
  const composition = await composeFinalAgnosticRouteOutput(args);
  await hydrateComposedPlaceMedia(composition, args?.lang);
  return composition;
}

// Display only: never changes which stops a day has or their order. With the
// feature off (PARRANDA_PLACE_MEDIA_DIR unset) the route is left untouched.
async function hydrateComposedPlaceMedia(composition, lang) {
  const experiment = composition?.experiment;
  const route = composition?.result?.days?.[0]?.primary_route;
  if (experiment?.synthesized_via !== "agnostic_compose_engine" || experiment.route_mutation !== true ||
      !route || !Array.isArray(route.main_stops)) return;
  try {
    await require("../place-media/hydrate").hydratePlaceMedia(route, { lang });
  } catch (_error) {
    // Media never fail a day; the stops keep what they had (request-supplied
    // media fields were already dropped before anything could throw).
  }
}

async function composeFinalAgnosticRouteOutput(args) {
  if (args.synthesizeVia !== 'engine' || typeof args.openDataLoader?.enrichSelected !== 'function') {
    let retained;
    const composition = await composeAgnosticRouteOutputOnce({ ...args, onRetainComposition: value => {
      retained = value;
      args.onRetainComposition?.(value);
    } });
    return withCandidateHours(composition, retained, args.date);
  }
  let snapshot;
  const initial = await composeAgnosticRouteOutputOnce({ ...args,
    onRetainComposition: value => { snapshot = value; },
  });
  const stops = initial.result?.days?.[0]?.primary_route?.main_stops || [];
  if (!snapshot || !stops.length || !Array.isArray(snapshot.records)) {
    if (snapshot) args.onRetainComposition?.(snapshot);
    return withCandidateHours(initial, snapshot, args.date);
  }
  // The day is nearly settled: its photos and texts may start now, beside the
  // hours, instead of after them.
  require("../place-media/prepare").prepareStopMedia(stops);
  // Check only the identities actually selected by the real composer. No new
  // source discovery, source reacquisition, or unbounded retry is permitted.
  const updates = await args.openDataLoader.enrichSelected(snapshot.records, {
    selectedIds: stops.map(stop => String(stop.id || '')).filter(Boolean),
    date: snapshot.date,
  });
  // Observation age uses a trusted UTC instant, separately from the frozen
  // local-day selection context. Acquisition must not move the planned day.
  if (snapshot.context) snapshot.context.calendarObservedNow = calendarObservationNow(args.clock);
  let changed = false;
  const records = snapshot.records.map((record, index) => {
    const update = Array.isArray(updates) ? updates[index] : null;
    if (update?.id !== record.id || update?.lat !== record.lat || update?.lng !== record.lng) return record;
    const hasCalendar = Object.prototype.hasOwnProperty.call(update, 'selected_hours_calendar');
    const calendar = hasCalendar ? normalizeSelectedHoursCalendar(update.selected_hours_calendar, { record, now: snapshot.context?.calendarObservedNow }) : null;
    if (hasCalendar && !calendar) return record;
    const previousCalendar = normalizeSelectedHoursCalendar(record.selected_hours_calendar, { record });
    const calendarChanged = calendar && JSON.stringify(calendar) !== JSON.stringify(previousCalendar);
    const hours = normalizeOpeningHours(update.opening_hours);
    const hoursDateMatches = update.opening_hours_source?.valid_for_date === undefined || update.opening_hours_source.valid_for_date === snapshot.date;
    const hoursChanged = hoursDateMatches && hours && hours !== record.opening_hours;
    if (!hoursChanged && !calendarChanged) return record;
    changed = true;
    // A time fact must not lend a new name, coordinate, type, family, review
    // decision or place-trust upgrade to an already admitted candidate.
    return { ...record, ...(hoursChanged ? { opening_hours: hours, opening_hours_source: update.opening_hours_source } : {}),
      ...(calendarChanged ? { selected_hours_calendar: calendar } : {}) };
  });
  if (!changed) {
    args.onRetainComposition?.(snapshot);
    return withCandidateHours(initial, snapshot, args.date);
  }
  for (const key of ['loader_status', 'loader_error', 'loader_metadata', EXCLUDED_LOADED_IDS]) {
    if (snapshot.records[key] !== undefined) Object.defineProperty(records, key, { value: snapshot.records[key] });
  }
  // One replay of the same frozen supply/context applies the new facts through
  // normal admission, preference, pin/edit and final walking gates. The replay
  // loader has no enrichment method and cannot restart either acquisition.
  const replayed = await composeAgnosticRouteOutputOnce({ ...args, openDataLoader: async () => records,
    date: snapshot.date, retainedContext: snapshot.context,
  });
  return withCandidateHours(replayed, { records, context: snapshot.context, date: snapshot.date }, args.date);
}

// One composition with the opt-in interest choice reported on its experiment.
async function composeAgnosticRouteOutputOnce(args = {}) {
  const interestReport = {};
  const output = await composeAgnosticRouteOutputCore({ ...args, interestReport });
  // Back to the reader who sent them, so the day can say what no table on it
  // states. Never part of a shared day (published-day-fields.js).
  if (args.foodNeeds?.length && output?.experiment) output.experiment.food_needs = [...args.foodNeeds];
  if (interestReport.choice && output?.experiment) {
    output.experiment.parranda_chooses = interestReport.choice.status === "ignored_explicit_preferences"
      ? interestReport.choice
      : publishInterestChoice(interestReport.choice, {
          fellBack: interestReport.fellBack || null,
          // Only the engine path weaves inside composition; elsewhere the
          // response layer may still weave, so no claim is made either way.
          liveEventWoven: output.experiment.synthesized_via === "agnostic_compose_engine"
            ? output.eventWeave?.applied === true
            : null,
        });
  }
  return output;
}

async function composeAgnosticRouteOutputCore({
  coords,
  baselineResult,
  externalRequested = false,
  openDataLoader = null,
  curatedCandidates = [],
  preferences = [],
  preferencePriority = [],
  dayEdit = null,
  pinnedStopIds = [],
  // Known sights this day of a trip should hold when it can. A wish, not a pin:
  // hours, reach, interests and the walk still decide, and none is reported.
  tripSightIds = [],
  liveEventChoices = [],
  // Events the traveller put in the day from What's on, as stops this server read itself.
  chosenEvents = [],
  standingStopIds = [],
  liveSelectionPending = false,
  lens = null,
  // What the reader must be able to eat (shared/food-needs.mjs). It ranks
  // tables; it is not an interest and never decides which stops a day has.
  foodNeeds = [],
  // Opt-in "Parranda chooses" mode (see parranda-chooses.js). Never inferred.
  intentMode = null,
  // Private out-parameter: where the interest choice is reported to the wrapper.
  interestReport = null,
  date = null,
  todayIsoDate = null,
  timezone = "UTC",
  lang = "en",
  walkingRouter = null,
  walkingConfig = null,
  // The request's own distance mode. "no_limit" means the user asked for no
  // walking ceiling at all, and a ceiling the settling rule invents on their
  // behalf is not a ceiling they agreed to.
  distanceMode = null,
  // The place structure the evening event was woven into, so the authoritative
  // finalisation can apply the SAME weave the response will carry.
  eveningEventStructure = null,
  walkingBudget = null,
  walkingKmTarget = null,
  dayRhythm = null,
  // #262 — trusted context seams. Public payload weather is NEVER trusted; the
  // weather/time context comes only from these server-injected sources.
  weatherProvider = null,
  clock = null,
  trustedTimezone = null,
  placeLabel = null,
  // When the traveller starts and must be done, already validated.
  dayWindow = null,
  timezoneOfCoordinates = null,
  countryCode = null,
  anchorMode = "unknown",
  spatialScope = null,
  // Synthesis backend. "engine" routes the admitted candidates through the
  // route engine's own agnostic_compose (the convergence path); "legacy" keeps
  // the in-module experimental synthesizer (default, so existing callers/tests
  // are unchanged). The legacy synthesizer is staged for removal once the engine
  // path is proven in production.
  synthesizeVia = "legacy",
  // Private server-owned replay context; never populated by HTTP intake.
  retainedContext = undefined,
  onRetainComposition = null,
}) {
  const normalizedEdit = normalizeDayEdit(dayEdit);
  if (dayEdit != null && !normalizedEdit) {
    const experiment = buildBlockedAgnosticRouteOutputExperiment({ baselineResult, blocker: 'invalid_day_edit' });
    experiment.day_edit = { version: 1, action: null, status: 'refused', reason: 'invalid_day_edit',
      target_stop_count: null, actual_stop_count: 0, retained_candidate_ids: [],
      unavailable_retained_candidate_ids: [], replacement_candidate_id: null, result_candidate_ids: [] };
    return { result: baselineResult, experiment };
  }
  dayEdit = normalizedEdit;
  const retainedSelectionIds = dayEdit && (dayEdit.action === 'replace' || dayEdit.preserve_retained !== false)
    ? dayEdit.retained_candidate_ids : [];
  const selectionRequestIds = [...new Set([...(Array.isArray(pinnedStopIds) ? pinnedStopIds : []), ...retainedSelectionIds])];
  const agnosticLabel = safeAgnosticPlaceLabel(placeLabel);
  const agnosticContext = buildAgnosticCityContext({
    lat: coords.lat,
    lng: coords.lng,
    ...(agnosticLabel ? { label: agnosticLabel } : {}),
    timezone: timezone || "UTC",
    todayIsoDate: typeof todayIsoDate === "function" ? todayIsoDate : todayIsoDate || undefined,
  });
  const origin = { lat: coords.lat, lng: coords.lng };
  const effectiveDate = date || agnosticContext.todayIsoDate();

  const resolvedTrusted = await resolveTrustedHelpers({
    externalRequested,
    openDataLoader,
    anchor: origin,
    requestedIntents: preferences,
    anchorMode,
    spatialScope,
    walkingTargetBand: resolveAgnosticWalkingTargetBand(walkingKmTarget),
    dayRhythm,
  });
  const helpers = { ...resolvedTrusted.helpers, curated_candidates: curatedCandidates };
  // Which of the known places are areas, for every walking check of this day.
  walkingConfig = { ...walkingConfig, areaPoints: areaPointsOf(resolvedTrusted.trustedRecords) };
  const loadedCandidateIds = [
    ...curatedCandidates.map(candidate => candidate.id),
    ...(Array.isArray(resolvedTrusted.trustedRecords)
      ? resolvedTrusted.trustedRecords.map((record) => record?.id)
      : []),
    ...(Array.isArray(resolvedTrusted.trustedRecords?.[EXCLUDED_LOADED_IDS])
      ? resolvedTrusted.trustedRecords[EXCLUDED_LOADED_IDS]
      : []),
  ].filter((id) => id != null && id !== "").map(String);
  const microBase = resolveWalkableMicroBase({
    origin,
    records: resolvedTrusted.trustedRecords,
    requestedIntents: preferences,
    anchorMode,
    spatialScope,
    loaderMetadata: resolvedTrusted.trustedRecords?.loader_metadata || null,
  });
  const selectionOrigin = microBase.anchor || origin;
  const sourceStatus = attachMicroBaseSummary(resolvedTrusted.sourceStatus, microBase.summary);

  // #262 / correction #5 — only resolve trusted context (which may fetch weather)
  // when we will actually run trusted candidate selection. When a hard blocker is
  // already known (no external opt-in, or the loader skipped/empty/errored), skip
  // the weather call; context is never an eligibility substitute.
  const loaderStatus = (sourceStatus && sourceStatus.status) || "skipped";
  const willRunTrustedSelection =
    Boolean(externalRequested) && typeof loaderStatus === "string" && (curatedCandidates.length > 0 || (loaderStatus.startsWith("loaded:") && loaderStatus !== "loaded:0"));
  let calendarObservedNow = null;
  const observedClock = () => {
    const instant = readClockInstant(clock);
    calendarObservedNow = instant ? instant.getTime() : null;
    return instant;
  };
  const ctx = retainedContext !== undefined ? structuredClone(retainedContext) : willRunTrustedSelection
    ? await resolveAgnosticContext({
        coords: selectionOrigin,
        date: effectiveDate,
        trustedTimezone,
        weatherProvider,
        clock: observedClock,
        lang,
        cityLabel: agnosticContext.label,
        dayWindow,
        timezoneOfCoordinates,
      })
    : null;
  if (ctx && retainedContext === undefined) {
    ctx.calendarObservedNow = calendarObservedNow;
    // Resolver-attested only: which country's holidays this day may be.
    ctx.countryCode = countryCode;
  }
  if (typeof onRetainComposition === 'function') onRetainComposition({ records: resolvedTrusted.trustedRecords, context: ctx, date: effectiveDate });

  // Rhythm owns day depth; the number of requested interests must not cut
  // off otherwise eligible same-interest options before engine composition.
  const rhythmDepth = Boolean(dayRhythm);
  const baseRolePayload = {
    ...(rhythmDepth ? { limitPerRole: 6 } : {}),
    city: agnosticContext.key,
    date: effectiveDate,
    lens: lens || null,
    // Trusted weather only — payload weather is never consulted.
    weather: ctx ? ctx.weather || null : null,
    origin: selectionOrigin,
    // Trusted time only, in the candidate-pool's expected payload format
    // (`hour` number + ISO `now`), and only when the timezone is known.
    ...(ctx && ctx.timeAppliesToRequestedDate ? { hour: ctx.hour, now: ctx.now } : {}),
    // Signal the engine's external opt-in so the source-backed provider runs.
    include_external_candidates: externalRequested ? 1 : undefined,
    candidate_sources: externalRequested ? "open" : undefined,
    // Transient retained IDs use the same ranking rescue as pins, not a
    // commitment ledger entry or a trust/admission exception.
    pinnedIds: tripSightIds.length ? [...selectionRequestIds, ...tripSightIds] : selectionRequestIds,
  };

  // #262 — time-of-day may influence selection ONLY when a trusted timezone is
  // known. Otherwise, explicitly disable the candidate-pool's fallback now/time
  // context so it never synthesizes a midday band that would tilt scoring. This
  // applies only to this flag-gated agnostic path (default citypack/blitz flows
  // never pass through here, so their time behavior is untouched).
  const trustedTimezoneKnown = Boolean(ctx && ctx.timezoneKnown);
  const trustedTimeAppliesToRequestedDate = Boolean(ctx && ctx.timeAppliesToRequestedDate);
  const availabilityWindow = trustedTimezoneKnown
    ? buildLocalDayAvailabilityWindow({ requestedDate: effectiveDate, nowLocalIso: ctx.now, endMinute: ctx.endMinute })
    : null;
  // A kitchen that closes in five minutes is open, but no longer a visit. Said
  // here, where places are first chosen, so that an open one takes its room;
  // the later arrival check could only leave the day without a table. What the
  // person keeps stays theirs.
  const keptByPerson = new Set((Array.isArray(selectionRequestIds) ? selectionRequestIds : []).map(String));
  // Nor does a bar take the room of a sight in a day that is over before bars
  // open, unless an evening out is all that was asked for.
  const asksForMoreThanBars = normalizeUserIntents(preferences).intents.some(intent => intent !== 'nightlife');
  const withRoomForVisit = (candidate, availability) => {
    if (asksForMoreThanBars && !keptByPerson.has(String(candidate?.id)) &&
        opensAfterDay(candidate, ctx?.endMinute)) {
      return { ...availability, eligible: false, status: 'closed_for_window', reason: 'opens_after_the_day_ends' };
    }
    if (!trustedTimeAppliesToRequestedDate || !availabilityWindow || availability?.eligible !== true ||
        keptByPerson.has(String(candidate?.id)) ||
        closureAtArrival({ ...candidate, selected_day_hours: availability.selected_day_hours }, availabilityWindow.startMinute) !== 'closed_on_arrival') return availability;
    return { ...availability, eligible: false, status: 'closed_for_window', reason: 'opening_hours_end_before_a_visit' };
  };
  const availabilityHelpers = {
        evaluateCandidateAvailability: ({ candidate }) => withRoomForVisit(candidate, (() => {
          const calendar = calendarDayAvailability(candidate, { date: effectiveDate, context: ctx, window: availabilityWindow });
          if (calendar) return calendar;
          // A complete explicit weekly closure needs no timezone. It remains
          // an availability fact, not a claim that the business is inactive.
          if (!availabilityWindow) {
            return isAlwaysClosedOpeningHours(candidate?.opening_hours)
              ? { eligible: false, status: 'closed_for_window', reason: 'opening_hours_closed_all_week' }
              : null;
          }
          const closure=operatorClosureForWindow(candidate,availabilityWindow);
          if(closure)return closure;
          if (typeof candidate?.opening_hours !== "string") return null;
          const weekly = buildSelectedDayHoursFact(candidate.opening_hours, availabilityWindow);
          const availability = feastDayAvailability(evaluateOpeningHoursForWindow(candidate.opening_hours, availabilityWindow), weekly, effectiveDate, ctx.countryCode);
          const selectedDayHours = feastDayHours(weekly, effectiveDate, ctx.countryCode);
          const source = candidate.opening_hours_source;
          return selectedDayHours
            ? { ...availability, selected_day_hours: {
                ...selectedDayHours,
                ...(source ? { date: effectiveDate, timezone: ctx.contextBlock.time.timezone,
                  source_url: source.url, observed_at: source.observed_at } : {}),
              } }
            : availability;
        })()),
      };
  const providerSpecs = buildProviderSpecs({
    externalEnabled: Boolean(externalRequested),
    externalOptions: helpers.external_provider || null,
    curatedCandidates,
    now: effectiveDate,
  });
  const candidateReadiness = safeAssessReadiness(agnosticContext, { providerSpecs });

  // One selection pipeline per preference set: role reservoirs, combination,
  // engine supply and eligibility. Explicit preferences run it once. "Parranda
  // chooses" reads the no-preference run as its survey, then runs it again for
  // the interests it chose.
  const namedArea = anchorMode === "place" ? namedAreaOf(spatialScope) : null;
  function buildSelection(selectionPreferences) {
    const rolePayload = { ...baseRolePayload, preferences: selectionPreferences };
    const candidateReachPolicy = resolveAgnosticCandidateReachPolicy({ anchorMode, spatialScope, dayRhythm, preferences: selectionPreferences, availabilityWindow });
    const selectionBaseHelpers = {
      ...helpers,
      ...availabilityHelpers,
      ...(candidateReachPolicy ? { candidateReachPolicy } : {}),
      ...(namedArea ? { namedArea } : {}),
      walkingTargetBand: resolveAgnosticWalkingTargetBand(walkingKmTarget),
      walkingFitSelection: synthesizeVia === "engine",
      ...(dayEdit?.walk_limit_minutes !== undefined && anchorMode === 'place' && distanceMode === 'no_limit'
        ? { walkSwap: { keptId: retainedSelectionIds[0],
          intent: normalizeUserIntents([dayEdit.replacement_preference]).intents[0] } } : {}),
      experimentalAdmitCandidate: admitExperimentalInferredExternalCandidate,
      // Private caller-owned scope: registered-city fill shares admission but
      // must keep its established reservoir selection, not this type policy.
      agnosticTypeOptions: true,
      foodNeeds,
      // The place's own trusted zone. Never the city context's: that one falls
      // back to a default city, and a default would call its kitchen local here.
      placeTimezone: ctx?.timezoneKnown ? ctx.contextBlock?.time?.timezone || null : null,
      mealContext: preferencePriority?.[0] === 'food' && ctx?.timezoneKnown && ctx.timeAppliesToRequestedDate
        ? { date: effectiveDate, nowLocalIso: ctx.now, endMinute: ctx.endMinute, fullDay: dayRhythm === 'full' } : null,
    };
    const selectionHelpers = trustedTimeAppliesToRequestedDate
      ? {
          ...selectionBaseHelpers,
        }
      : {
          ...selectionBaseHelpers,
          resolveNowContext: (cfg, pl) => ({
            date: (pl && pl.date) || cfg.todayIsoDate(),
            hour: null,
            weekday: null,
            now_iso: null,
          }),
          resolveTimeBand: () => null,
        };

    const plannerRoles = selectPlannerRoleCandidates(agnosticContext, rolePayload, selectionHelpers);
    const dayflowHonesty = summarizeDayflowHonesty(plannerRoles);
    const candidateCombination = buildCandidateCombinationInspect({
      plannerRoles,
      dayflowHonesty,
      route: null,
      options: {
        origin: selectionOrigin,
        // Exact coordinates and local place scopes keep the composed day within
        // walking reach of the trusted anchor. Resolver-attested municipality or
        // region scopes deliberately retain wider flexibility for rural/regional
        // discovery where a useful day need not sit in one town centre.
        ...(candidateReachPolicy
          ? { maxOriginDistanceKm: candidateReachPolicy.max_origin_distance_km }
          : {}),
      },
    });
    const adapted = buildRouteCandidateFromCandidateCombination({
      city: agnosticContext.key,
      candidateCombination,
    });
    const adaptedBody = adapted && adapted.body ? adapted.body : {};
    const engineSourceCandidates = synthesizeVia === "engine"
      ? mapPlannerReservoirToSourceCandidates({
          selected: (candidateCombination && candidateCombination.selected) || [],
          plannerRoles,
          city: agnosticContext.key,
          walkingKmTarget,
          dayRhythm,
          includeCapacityFrontier: false,
          pinnedIds: Array.isArray(pinnedStopIds) ? [...pinnedStopIds, ...tripSightIds] : tripSightIds,
          retainedIds: retainedSelectionIds,
        })
      : null;
    const capacitySourceCandidates = synthesizeVia === "engine"
      ? mapPlannerReservoirToSourceCandidates({
          selected: (candidateCombination && candidateCombination.selected) || [],
          plannerRoles,
          city: agnosticContext.key,
          walkingKmTarget,
          dayRhythm,
          includeCapacityFrontier: true,
          // The repaired route can REPLACE the base one, so the capacity
          // reservoir has to be able to honour the same commitments. Without the
          // pins here, repair composes from a reservoir that never saw them and
          // the replacement silently drops what the user kept.
          pinnedIds: Array.isArray(pinnedStopIds) ? [...pinnedStopIds, ...tripSightIds] : tripSightIds,
          retainedIds: retainedSelectionIds,
        })
      : null;

    const eligibility = evaluateEligibility({
      externalRequested,
      sourceStatus,
      adaptedBody,
      candidateReadiness,
      engineSourceCandidates,
      plannerRoles,
      candidateCombination,
      curatedCandidateCount: curatedCandidates.length,
      geometryAuthority: synthesizeVia === "engine" ? "engine" : "combination",
      dayEdit: synthesizeVia === 'engine' ? dayEdit : null,
    });
    return {
      preferences: selectionPreferences,
      plannerRoles,
      candidateCombination,
      adaptedBody,
      engineSourceCandidates,
      capacitySourceCandidates,
      eligibility,
    };
  }

  const explicitPreferences = Array.isArray(preferences) ? preferences : [];
  const explicitSelection = buildSelection(explicitPreferences);
  let selection = explicitSelection;
  if (normalizeIntentMode(intentMode) && interestReport) {
    if (explicitPreferences.length) {
      // The reader's own picks are the answer; the mode never overrides them.
      interestReport.choice = ignoredForExplicitPreferences();
    } else {
      const choice = chooseDayInterests({
        survey: explicitSelection.plannerRoles,
        weather: ctx ? ctx.weather || null : null,
        timeBand: ctx && ctx.timeAppliesToRequestedDate ? ctx.timeBand : null,
        timeAppliesToRequestedDate: trustedTimeAppliesToRequestedDate,
        remainingMinutes: availabilityWindow ? availabilityWindow.endMinute - availabilityWindow.startMinute : null,
        liveEvent: eveningEventStructure?.district_day?.evening_event || null,
        countedUpTo: rhythmDepth ? 6 : DEFAULT_LIMIT_PER_ROLE,
      });
      interestReport.choice = choice;
      if (choice.preferences.length) {
        const focused = buildSelection(choice.preferences);
        if (focused.eligibility.eligible || !explicitSelection.eligibility.eligible) selection = focused;
        else interestReport.fellBack = "focused_selection_not_eligible";
      }
    }
  }
  const {
    plannerRoles,
    candidateCombination,
    adaptedBody,
    engineSourceCandidates,
    capacitySourceCandidates,
    eligibility,
  } = selection;
  const pinsBlockedBy = blockedPinReasons({
    pinnedIds: pinnedStopIds,
    records: resolvedTrusted.trustedRecords,
    origin: selectionOrigin,
    reachKm: plannerRoles.reach_policy?.max_origin_distance_km,
    availabilityOf: candidate => availabilityHelpers.evaluateCandidateAvailability({ candidate }),
  });

  // #262 — the trusted-context surface (or a cheap "skipped" marker when a hard
  // blocker meant no trusted selection ran). When context ran, explain how it
  // influenced composition via the SELECTED candidates' weather/time fit reasons.
  const contextBlock = ctx ? ctx.contextBlock : buildSkippedContextBlock({ loaderStatus, externalRequested });
  function applyInfluence(influenced) {
    if (!ctx) return;
    const influence = collectInfluenceReasons(influenced.plannerRoles, influenced.candidateCombination);
    contextBlock.influence.weather_fit_reasons = influence.weather;
    contextBlock.influence.time_fit_reasons = influence.time;
    if (influenced.plannerRoles.availability_summary) {
      const summary = influenced.plannerRoles.availability_summary;
      contextBlock.influence.opening_hours_fed_into_selection = summary.evaluated_candidate_count > 0;
      contextBlock.influence.opening_hours_excluded_candidate_count = summary.excluded_candidate_count;
      contextBlock.influence.opening_hours_unresolved_candidate_count = summary.unresolved_candidate_count;
    }
  }
  applyInfluence(selection);

  if (!eligibility.eligible) {
    // No engine day exists to be withheld here: eligibility stopped before
    // composition. Preserve the furthest truthful stage each requested pin
    // reached instead of letting the response layer blanket them as
    // day_not_published. This matters especially when exclusion filtered the
    // trusted array to zero records while its private loaded-id evidence
    // remains attached.
    const precompositionPinnedRefusals = loaderStatus === "loaded:0"
      && Array.isArray(pinnedStopIds)
      && pinnedStopIds.length
      ? classifyUnhonouredPins({
          pinnedIds: pinnedStopIds,
          stops: [],
          plannerRoles,
          sourceCandidates: Array.isArray(engineSourceCandidates) ? engineSourceCandidates : [],
          loadedCandidateIds,
          shedForBudget: [],
          blockedBy: pinsBlockedBy,
        })
      : null;
    const experiment = buildExperimentBlock({
      routeMutation: false,
      eligibility,
      baselineResult,
      candidateReadiness,
      experimentalRoute: null,
      sourceStatus,
      context: contextBlock,
      requestedDate: effectiveDate,
      plannerRoles,
      walkingKmTarget,
    });
    experiment.context = contextBlock;
    if (dayEdit) experiment.day_edit = dayEditOutcome(dayEdit, [], 'composition_unavailable');
    return {
      result: baselineResult,
      experiment,
      ...(Array.isArray(precompositionPinnedRefusals) ? { precompositionPinnedRefusals } : {}),
    };
  }

  // Local-time comparison is meaningful only for a today-dated request with a
  // trusted timezone. The same context drives both synthesis backends so the
  // promoted engine route cannot lose the legacy path's honesty contract.
  const trustedBand = ctx && ctx.timeAppliesToRequestedDate ? ctx.timeBand : null;
  const trustedBandRank = timeBandRank(trustedBand);
  const isTodayRequest = Boolean(
    ctx && ctx.timeAppliesToRequestedDate && typeof ctx.now === "string" && effectiveDate === ctx.now.slice(0, 10),
  );
  const routeCurrentBand = isTodayRequest ? trustedBand : null;

  // Convergence path: synthesize the route through the engine's own
  // agnostic_compose instead of the in-module experimental synthesizer. The
  // admitted candidates become the engine's source candidates; the engine owns
  // geometry/ordering/walking-truth and the honesty markers. Daypart rhythm
  // (#274–278) is preserved as a label, not the sequencer (follow-up promotes it
  // into compose ordering).
  if (synthesizeVia === "engine") {
    const engineArgs = {
      agnosticContext,
      origin: selectionOrigin,
      effectiveDate,
      candidateReadiness,
      sourceStatus,
      contextBlock,
      ctx,
      baselineResult,
      walkingKmTarget: Number.isFinite(walkingKmTarget) ? walkingKmTarget : undefined,
      dayRhythm,
      distanceMode,
      // Chosen interests focus the day, but only the reader's own picks may
      // keep an eligible Live event out of it.
      weavePreferences: explicitPreferences,
      preferencePriority,
      dayEdit,
      pinnedStopIds,
      tripSightIds,
      liveEventChoices,
      chosenEvents,
      standingStopIds,
      liveSelectionPending,
      loadedCandidateIds,
      pinsBlockedBy,
      walkingRouter,
      walkingConfig,
      eveningEventStructure,
      timezone: contextBlock?.time?.timezone || timezone,
      lang,
      currentTimeBand: routeCurrentBand,
      currentTimeBandRank: isTodayRequest ? trustedBandRank : null,
      anchorMode,
      microBaseSummary: microBase.summary,
      // Pass ONLY the resolver-attested label (may be null). The prose builder
      // must fall back to neutral, never to agnosticContext.label — which is the
      // "Nearby" geometry placeholder, not a real place name.
      placeLabel: agnosticLabel,
    };
    const selectionArgs = (chosen) => ({
      plannerRoles: chosen.plannerRoles,
      candidateCombination: chosen.candidateCombination,
      sourceCandidates: chosen.engineSourceCandidates,
      capacitySourceCandidates: chosen.capacitySourceCandidates,
      eligibility: chosen.eligibility,
      preferences: chosen.preferences,
    });
    const composed = await composeAgnosticRouteViaEngine({ ...engineArgs, ...selectionArgs(selection) });
    // A day Parranda focused for the reader must still be a day. When the
    // focus cannot be composed, or answers none of its own interests, the
    // varied day the reader would otherwise have had is published instead.
    // A manual day edit is atomic and answers the day on screen, so it is
    // never swapped for a different day.
    const focusFailure = selection === explicitSelection || dayEdit ? null : focusedDayFailure(composed);
    if (!focusFailure || !explicitSelection.eligibility.eligible) return composed;
    interestReport.fellBack = focusFailure;
    applyInfluence(explicitSelection);
    return composeAgnosticRouteViaEngine({ ...engineArgs, ...selectionArgs(explicitSelection) });
  }

  // #276 — time-anchored selection. ONLY for a today-dated request with a
  // trusted timezone: drop stops whose daypart is already fully past so the day
  // starts at "now" instead of always at the morning. A future-dated request is
  // a plan — keep the full arc untouched. Conservative: anchoring never thins
  // the day below two stops (else the full arc is kept + the #275 caveat stands).
  let workingBody = adaptedBody;
  let anchoredToLocalTime = false;
  let trimmedDayparts = [];
  if (isTodayRequest && trustedBandRank !== null) {
    const anchored = anchorAdaptedBodyToCurrentBand(adaptedBody, trustedBandRank);
    if (anchored.anchored) {
      workingBody = anchored.adaptedBody;
      anchoredToLocalTime = true;
      trimmedDayparts = anchored.trimmedDayparts;
    }
  }
  // The arc-vs-now caveat (#275) is only meaningful for a today-dated request:
  // for a future plan, leading with the morning is correct, not "already past".
  // The route candidate arrives in role order. For the flag-gated experiment we
  // may apply a conservative daypart-rhythm sequence, then validate that produced
  // order against walking budgets before any mutation. If the sequence fails
  // but the original role order validates, fall back to the original order.
  const orderingAttempt = buildAgnosticRouteOrdering({ adaptedBody: workingBody });
  let finalAdaptedBody = orderingAttempt.adaptedBody;
  let routeOrdering = orderingAttempt.ordering;
  let walking = await validateAgnosticWalkingOrder({
    stops: toWalkingStops(finalAdaptedBody),
    walkingRouter,
    walkingConfig: walkingConfig || {},
    budget: walkingBudget || {},
    targetKm: walkingKmTarget,
  });

  if (!walking.valid && routeOrdering && routeOrdering.applied) {
    const failedSequenceValidation = { valid: walking.valid, blockers: walking.blockers, checks: walking.checks };
    // Fall back to the (anchored) role order, not the full pre-anchor set.
    const originalWalking = await validateAgnosticWalkingOrder({
      stops: toWalkingStops(workingBody),
      walkingRouter,
      walkingConfig: walkingConfig || {},
      budget: walkingBudget || {},
      targetKm: walkingKmTarget,
    });
    if (originalWalking.valid) {
      finalAdaptedBody = workingBody;
      walking = originalWalking;
      routeOrdering = {
        ...routeOrdering,
        applied: false,
        changed: false,
        source: "trusted_candidate_pool+candidate_role_order",
        confidence: "role_order_fallback",
        ordered_stop_ids: routeOrdering.original_stop_ids,
        fallback_used: true,
        fallback_reason: "daypart_sequence_failed_walking_validation",
        failed_sequence_validation: failedSequenceValidation,
        reasons: dedupe([...(routeOrdering.reasons || []), "fallback_to_candidate_role_order"]),
      };
    } else {
      walking = {
        ...originalWalking,
        blockers: dedupe([...(walking.blockers || []), ...(originalWalking.blockers || [])]),
      };
      routeOrdering = {
        ...routeOrdering,
        failed_sequence_validation: failedSequenceValidation,
      };
    }
  }

  const walkingSummary = { valid: walking.valid, blockers: walking.blockers, checks: walking.checks };

  if (!walking.valid) {
    // Trusted candidates were eligible, but their existing order failed walking
    // validation → no route. Baseline unchanged; explicit walking blockers.
    const walkingFailedEligibility = {
      ...eligibility,
      eligible: false,
      blockers: dedupe([...eligibility.blockers, ...walking.blockers]),
    };
    const experiment = buildExperimentBlock({
      routeMutation: false,
      eligibility: walkingFailedEligibility,
      baselineResult,
      candidateReadiness,
      experimentalRoute: null,
      sourceStatus,
      walkingValidation: walkingSummary,
      routeOrdering: sanitizeRouteOrdering(routeOrdering),
      context: contextBlock,
      requestedDate: effectiveDate,
      plannerRoles,
      walkingKmTarget,
    });
    experiment.walking_validation = walkingSummary;
    experiment.route_ordering = sanitizeRouteOrdering(routeOrdering);
    experiment.context = contextBlock;
    return { result: baselineResult, experiment };
  }

  const experimentalRoute = buildExperimentalPrimaryRoute({
    cityKey: agnosticContext.key,
    adaptedBody: finalAdaptedBody,
    walkingValidation: walking,
    routeOrdering,
    // #275/#276 — the band is comparison-relevant ONLY for a today-dated request
    // (null for a future plan or unknown tz, so no spurious not-anchored caveat).
    currentTimeBand: routeCurrentBand,
    // #276 — whether the day was trimmed to start at the current local band.
    anchoredToLocalTime,
    trimmedDayparts,
  });
  attachWalkableMicroBaseToRoute(experimentalRoute, microBase.summary);
  const mutated = applyRouteMutation({ baselineResult, primaryRoute: experimentalRoute, date: effectiveDate });
  if (mutated.days?.[0]) mutated.days[0].weather_summary = buildDayWeatherSummary(ctx?.weather, effectiveDate);

  // #262 — attach an honest day-level dayflow read when the trusted weather is
  // dayflow-relevant (buildDayflowContext returns null on boring weather). Live
  // is always empty for any-place context (no trusted live source).
  if (ctx && ctx.weather && mutated.days && mutated.days[0]) {
    const dayflow = buildDayflowContext({
      weather: ctx.weather,
      liveEvents: [],
      primaryRoute: experimentalRoute,
      date: effectiveDate,
      cityConfig: agnosticContext,
      lang,
    });
    if (dayflow) {
      mutated.days[0].dayflow_context = dayflow;
    }
  }
  const dayflowContextPresent = Boolean(mutated.days && mutated.days[0] && mutated.days[0].dayflow_context);

  const experiment = buildExperimentBlock({
    routeMutation: true,
    eligibility,
    baselineResult,
    candidateReadiness,
    experimentalRoute,
    sourceStatus,
    walkingValidation: walkingSummary,
    routeOrdering: sanitizeRouteOrdering(routeOrdering),
    context: contextBlock,
    dayflowContextPresent,
    requestedDate: effectiveDate,
    plannerRoles,
    walkingKmTarget,
  });
  experiment.walking_validation = walkingSummary;
  experiment.route_ordering = sanitizeRouteOrdering(routeOrdering);
  experiment.context = contextBlock;
  return {
    result: mutated,
    experiment,
  };
}

// Convergence synthesizer: route the admitted candidates through the route
// engine's own agnostic_compose. The engine owns geometry/ordering/walking-truth
// and stamps the honesty markers (routing_source "agnostic_compose",
// confidence "low", provisional stops). Calibration + the experiment block are
// computed the same way as the legacy path, so the promotion gate and inspect
// surfaces see an identical shape.
async function composeAgnosticRouteViaEngine({
  agnosticContext,
  origin,
  effectiveDate,
  plannerRoles,
  candidateCombination,
  sourceCandidates: suppliedSourceCandidates,
  capacitySourceCandidates: suppliedCapacitySourceCandidates,
  eligibility,
  candidateReadiness,
  sourceStatus,
  contextBlock,
  ctx,
  baselineResult,
  walkingKmTarget,
  dayRhythm = null,
  distanceMode = null,
  preferences,
  // The reader's own picks, for the Live weave. Defaults to `preferences`.
  weavePreferences = preferences,
  preferencePriority = [],
  dayEdit = null,
  pinnedStopIds,
  tripSightIds = [],
  liveEventChoices = [],
  chosenEvents = [],
  standingStopIds = [],
  liveSelectionPending = false,
  loadedCandidateIds = [],
  pinsBlockedBy = null,
  walkingRouter = null,
  walkingConfig = null,
  eveningEventStructure = null,
  timezone,
  lang,
  currentTimeBand = null,
  currentTimeBandRank = null,
  anchorMode = "unknown",
  microBaseSummary = null,
  placeLabel,
}) {
  const retainedSelectionIds = dayEdit && (dayEdit.action === 'replace' || dayEdit.preserve_retained !== false)
    ? dayEdit.retained_candidate_ids : [];
  const selectionRequestIds = [...new Set([...(pinnedStopIds || []), ...retainedSelectionIds])];
  const sourceCandidates = Array.isArray(suppliedSourceCandidates)
    ? suppliedSourceCandidates
    : mapPlannerReservoirToSourceCandidates({
        selected: (candidateCombination && candidateCombination.selected) || [],
        plannerRoles,
        city: agnosticContext.key,
        walkingKmTarget,
        dayRhythm,
        includeCapacityFrontier: false,
        pinnedIds: Array.isArray(pinnedStopIds) ? [...pinnedStopIds, ...tripSightIds] : tripSightIds,
        retainedIds: retainedSelectionIds,
      });
  const capacitySourceCandidates = Array.isArray(suppliedCapacitySourceCandidates)
    ? suppliedCapacitySourceCandidates
    : mapPlannerReservoirToSourceCandidates({
        selected: (candidateCombination && candidateCombination.selected) || [],
        plannerRoles,
        city: agnosticContext.key,
        walkingKmTarget,
        dayRhythm,
        includeCapacityFrontier: true,
        pinnedIds: Array.isArray(pinnedStopIds) ? [...pinnedStopIds, ...tripSightIds] : tripSightIds,
        retainedIds: retainedSelectionIds,
      });
  const timeAnchoring = Number.isInteger(currentTimeBandRank)
    ? anchorSourceCandidatesToCurrentBand(sourceCandidates, currentTimeBandRank, selectionRequestIds, preferences, Boolean(dayRhythm))
    : { anchored: false, candidates: sourceCandidates, trimmedDayparts: [] };

  function profileForCandidates(candidates) {
    if (dayRhythm === 'calm') return 'light';
    if (dayRhythm === 'balanced') return 'variation';
    if (dayRhythm === 'full') return 'peak';
    if (dayRhythm !== 'free') return (Number.isFinite(walkingKmTarget) ? walkingKmTarget : 6) <= 4 ? 'light' : 'peak';
    // Free grants the engine a choice; do not force a full day from sparse
    // eligible supply or the last hours of a trusted same-day window.
    const window = contextBlock?.time?.timezone_known
      ? buildLocalDayAvailabilityWindow({ requestedDate: effectiveDate, nowLocalIso: contextBlock.time.now,
        ...planningClock(contextBlock.time) })
      : null;
    return freeRhythmDayProfile({
      candidateCount: new Set(candidates.map(candidate => candidate.id)).size,
      remainingMinutes: window ? window.endMinute - window.startMinute : null,
    });
  }

  const activeLiveKeeps = activeLiveChoices(liveEventChoices, effectiveDate).filter(choice => choice.action === 'keep');
  // The day may hold a lower-ranked concert, because the first was too far or
  // over too early. An edit that keeps that stop is about that concert.
  const keptAlternative = dayEdit && dayEdit.preserve_retained !== false &&
    eveningEventStructure?.[MUSIC_ROUTE_ALTERNATIVES]?.find(event =>
      event.id && dayEdit.retained_candidate_ids.includes(`live-event-${event.id}`));
  if (keptAlternative) {
    eveningEventStructure = { ...eveningEventStructure,
      district_day: { ...eveningEventStructure.district_day, evening_event: keptAlternative } };
  }
  const currentEvent = eveningEventStructure?.district_day?.evening_event;
  const currentLiveId = currentEvent?.id ? `live-event-${currentEvent.id}` : null;
  const retainedLiveRequested = Boolean(dayEdit && dayEdit.preserve_retained !== false && currentLiveId &&
    dayEdit.retained_candidate_ids.includes(currentLiveId));
  const exactLiveKeep = Boolean(currentEvent?.live_choice_eligible === true &&
    activeLiveKeeps.some(choice => choice.occurrence_id === currentEvent.live_occurrence_id));
  const preserveLive = exactLiveKeep || (retainedLiveRequested && currentEvent?.live_choice_eligible === true);
  // The stable-place engine does not own ephemeral identities. Reserve their
  // real slot, then judge the final mixed chain against the ORIGINAL edit.
  const ephemeralIds = new Set([...(preserveLive ? [currentLiveId] : []), ...chosenEvents.map(event => event.id)]);
  const stableDayEdit = dayEdit && ephemeralIds.size ? {
    ...dayEdit,
    retained_candidate_ids: dayEdit.retained_candidate_ids.filter(id => !ephemeralIds.has(id)),
    target_stop_count: Math.max(0, dayEdit.target_stop_count - ephemeralIds.size),
  } : dayEdit;
  const chosenIds = new Set(chosenEvents.map(event => event.live_occurrence_id));
  const placeChosen = composed => placeChosenEvents({ ...composed, events: chosenEvents, start: origin,
    startMinute: dayStartMinute(planningClock(contextBlock?.time)), protectedIds: selectionRequestIds.filter((id) => !standingStopIds.includes(id)) });
  const validateFinalWalking = (dayEdit || chosenEvents.length || eligibility.checks?.geometry_validation === "engine_walk_pending"
    || (walkingConfig?.defaultProvider === "osrm" && walkingConfig?.transportMode === "foot"))
    ? (stops, { waitForRateSlot = false } = {}) => validateAgnosticWalkingOrder({
        stops,
        walkingRouter,
        walkingConfig: walkingConfig || {},
        waitForRateSlot,
        targetKm: distanceMode === "no_limit" ? null : walkingKmTarget,
      })
    : null;

  const clockOfDay = planningClock(contextBlock?.time);
  const later = !clockOfDay && contextBlock?.time?.timezone_known === true && effectiveDate > String(contextBlock.time.now || '').slice(0, 10);
  const mealContext = clockOfDay ? { ...clockOfDay, fullDay: dayRhythm === 'full' }
    : later ? { date: effectiveDate, laterDay: true, fullDay: dayRhythm === 'full',
      ...(contextBlock.time.plan_end ? { endMinute: clockMinutes(contextBlock.time.plan_end) } : {}) } : null;
  async function runEngine(candidates, pins = pinnedStopIds, { mealSpacing = false, preferFirstChoice = false } = {}) {
    const dayStands = !dayEdit && standingStopIds.length > 0 && standingStopIds.every((id) => pins?.includes(id));
    const engineCityConfig = buildAgnosticEngineCityConfig({
      anchor: origin,
      sourceCandidates: candidates,
      timezone: timezone || "UTC",
      todayIsoDate: agnosticContext.todayIsoDate,
      label: safeAgnosticPlaceLabel(placeLabel) || agnosticContext.label,
      key: agnosticContext.key,
      dayProfile: profileForCandidates(candidates),
      preferencePriority,
      preferFirstChoice,
      dayEdit: stableDayEdit,
      reservedLiveStopCount: preserveLive ? 1 : 0,
      tripSightIds,
      mealContext,
      // An edit keeps the extent of the day it edits.
      // A day the traveller puts an event in, or takes one out of, is that day:
      // nothing nobody asked for comes with it.
      dayStands,
      stopCap: dayEdit ? null : dayStands && chosenEvents.length ? pins.length : dayStopCap(mealContext,
        Math.max(normalizeUserIntents(preferences).intents.length, (Array.isArray(pins) ? pins.length : 0) + ephemeralIds.size)),
      mealSpacing,
      // Same condition as the public projection in sanitizeAgnosticEngineRoute.
      orderOnStopChain: normalizeAnchorMode(anchorMode) === "place",
      nearOrigin: normalizeAnchorMode(anchorMode) === "coordinates",
      // Bounded together with the candidates this run was given.
      cafeReserve: mapCafeReserve({ sourceCandidates: candidates, plannerRoles, city: agnosticContext.key, dayRhythm }),
      // A day being edited, or one that stands, gets no dinner nobody put there.
      eveningMarkets: dayEdit || dayStands ? []
        : mapEveningMarketReserve({ sourceCandidates: candidates, plannerRoles, city: agnosticContext.key, dayRhythm }),
      sameRoleReserve: mapSameRoleReserve({
        sourceCandidates: candidates,
        plannerRoles,
        city: agnosticContext.key,
        dayRhythm,
        pinnedIds: Array.isArray(pins) ? pins : [],
        retainedIds: retainedSelectionIds,
      }),
    });
    const engineResult = await generateAgnosticRecommendations({
      cityConfig: engineCityConfig,
      dates: [effectiveDate],
      start: { type: "auto" },
      end: { type: "auto" },
      walkingKmTarget: Number.isFinite(walkingKmTarget) ? walkingKmTarget : 6,
      distanceMode,
      preferences: Array.isArray(preferences) ? preferences : [],
      lang,
      pinnedStopIds: Array.isArray(pins) ? pins : [],
    });
    const day = sanitizeAgnosticEngineDay({
      day: (engineResult && Array.isArray(engineResult.days) && engineResult.days[0]) || null,
      // Route PROSE uses the attested label or neutral fallback — never the
      // "Nearby" geometry placeholder from the coordinates-only config.
      placeLabel: safeAgnosticPlaceLabel(placeLabel),
      lang,
      anchorMode,
    });
    if (day) day.weather_summary = buildDayWeatherSummary(ctx?.weather, effectiveDate);
    return day;
  }

  // ONE finalisation pipeline, used for every candidate pin set and for the
  // published day alike: compose, the engine's own ordering and bridge
  // insertion, then capacity repair. Judging a pin on anything less than this
  // measures a route that is never published — the previous guard scored an
  // unordered array before bridge insertion, so it could refuse a pin the
  // finished route would have absorbed and accept one that ended over the
  // ceiling anyway.
  async function finalize(pins) {
    let anchored = timeAnchoring.anchored;
    let trimmed = timeAnchoring.trimmedDayparts;
    let repairApplied = false;
    // The candidates and pins behind the day held below, so a recomposition
    // can ask the same question with one rule changed.
    let held = { candidates: timeAnchoring.candidates, pins };
    let day = await runEngine(timeAnchoring.candidates, pins);
    let route = (day && day.primary_route) || null;
    if (!route && anchored) {
      // A smaller time-anchored reservoir may still fail the engine's independent
      // geometry/readiness checks. Keep the full-day route if it is viable, but do
      // not claim it is anchored; the caveat below makes that limitation explicit.
      day = await runEngine(sourceCandidates, pins);
      route = (day && day.primary_route) || null;
      held = { candidates: sourceCandidates, pins };
      anchored = false;
      trimmed = [];
    }

    if (
      !dayEdit && hasAdditionalCandidateIds(sourceCandidates, capacitySourceCandidates) &&
      shouldTryCapacityRepair(route, walkingKmTarget)
    ) {
      let capacityAnchoring = anchored && Number.isInteger(currentTimeBandRank)
        ? anchorSourceCandidatesToCurrentBand(capacitySourceCandidates, currentTimeBandRank, pins, preferences, Boolean(dayRhythm))
        : { anchored: false, candidates: capacitySourceCandidates, trimmedDayparts: [] };
      let repairedDay = await runEngine(capacityAnchoring.candidates, pins);
      let repairedRoute = repairedDay?.primary_route || null;
      if (!repairedRoute && capacityAnchoring.anchored) {
        repairedDay = await runEngine(capacitySourceCandidates, pins);
        repairedRoute = repairedDay?.primary_route || null;
        capacityAnchoring = { anchored: false, candidates: capacitySourceCandidates, trimmedDayparts: [] };
      }
      if (shouldUseCapacityRepair({
        baseRoute: route,
        repairedRoute,
        walkingKmTarget,
        preferences,
        pinnedIds: pins,
      })) {
        day = repairedDay;
        route = repairedRoute;
        held = { candidates: capacityAnchoring.candidates, pins };
        anchored = capacityAnchoring.anchored;
        trimmed = capacityAnchoring.trimmedDayparts;
        repairApplied = true;
      }
    }
    // A small same-role substitution search can use useful candidates lost at
    // top-N/role-depth cuts, without adding any lower-trust stops. Deliberately
    // leave commitment settling and event routing on their existing lifecycle;
    // this adds no repeated pin search or extra event-provider calls.
    if (!dayEdit && !pinnedStopIds?.length && distanceMode !== 'no_limit' &&
        !eveningEventStructure?.district_day?.evening_event &&
        shouldTryCapacityRepair(route, walkingKmTarget)) {
      const variants = buildWalkingFitReservoirs({sourceCandidates,plannerRoles,origin,walkingKmTarget});
      const selectionBaseRoute = route;
      const sourceIds = new Set(sourceCandidates.map(candidate => candidate.id));
      for (const candidates of variants) {
        const trialIds = new Set(candidates.map(candidate => candidate.id));
        const removedId = sourceCandidates.find(candidate => !trialIds.has(candidate.id))?.id;
        const addedId = candidates.find(candidate => !sourceIds.has(candidate.id))?.id;
        const trialAnchoring = anchored && Number.isInteger(currentTimeBandRank)
          ? anchorSourceCandidatesToCurrentBand(candidates,currentTimeBandRank,[],preferences,Boolean(dayRhythm))
          : {anchored:false,candidates};
        if (anchored && !trialAnchoring.anchored) continue;
        const trialDay = await runEngine(trialAnchoring.candidates, []);
        const trialRoute = trialDay?.primary_route;
        if (replacementKeepsOtherStops(selectionBaseRoute,trialRoute,removedId,addedId) &&
            shouldUseCapacityRepair({baseRoute:route,repairedRoute:trialRoute,walkingKmTarget,preferences}) &&
            preservesReplacementQuality(route,trialRoute,preferences)) {
          day = trialDay;
          route = trialRoute;
          held = { candidates: trialAnchoring.candidates, pins: [] };
          repairApplied = true;
        }
        if (!shouldTryCapacityRepair(route,walkingKmTarget)) break;
      }
    }
    // The event weave is part of what gets EMITTED, and it extends the route by
    // up to MAX_EVENT_LEG_KM. Settling against the pre-weave geometry therefore
    // judged a route the response would not carry: a day settled just inside
    // the ceiling could be published well outside it, with only the diagnostics
    // reconciled afterwards. So the weave runs here, and what this function
    // returns is the day as it will actually be sent.
    const weave = dayEdit && !preserveLive ? { ...placeChosen({ day, route }), outcome: null } : await applyEveningEventWeave({ day, route });
    return {
      day: weave.day,
      route: weave.route,
      anchored,
      trimmed,
      repairApplied,
      weave: weave.outcome,
      held,
    };
  }

  // A second main meal needs its own place in the day (#702, owner decision
  // 13 Nov 2026; review 14 Nov). Decided on comparable FINAL results: the held
  // day and a recomposition with the meal-spacing selection, each after the
  // same Live weave and the same final walking validation. The alternative
  // replaces the held day whole only when acceptMealSpacedFinal confirms it;
  // any refusal or failure keeps the held day, never the baseline fallback.
  // With a street router the alternative is measured on real streets too: one
  // more route per alternative, asked for only when two meals ended up side by side. The held
  // day is measured first; when it only got an estimate from a configured
  // router, nothing is compared. The chosen day keeps the walk it was judged
  // on, so it is not routed again. A user edit is
  // its own atomic answer and is never recomposed here.
  async function finalWalkingOf(result, options) {
    return result.weave?.finalWalkingValidation ??
      (validateFinalWalking ? await validateFinalWalking(result.route.map_route_points, options) : null);
  }
  async function chooseMealSpacedFinal(original, knownWalking = null) {
    if (dayEdit || !original?.route || !original.held) return original;
    const core = { ...original.route, main_stops: (original.route.main_stops || []).filter(stop => stop.is_live_event !== true) };
    if (!routeNeedsMealSpacing(core, preferences)) return original;
    let kept = original;
    try {
      const walked = knownWalking ?? await finalWalkingOf(original);
      if (walked) kept = { ...original, walking: walked };
      if (walked && (walked.valid === false || walked.checks?.fallback_used === true)) return kept;
      // First two meals apart; when that walk is too long, one table and one
      // more place. Each is measured, and the first that holds is the day.
      const judged = new Set();
      for (const mealSpacing of [true, 'one_table']) {
        const spacedDay = await runEngine(original.held.candidates, original.held.pins, {
          mealSpacing, preferFirstChoice: original.held.preferFirstChoice,
        });
        const chain = (spacedDay?.primary_route?.main_stops || []).map(stop => stop.id).join('|');
        if (!chain || judged.has(chain)) continue;
        judged.add(chain);
        const woven = await applyEveningEventWeave({ day: spacedDay, route: spacedDay.primary_route });
        const trial = { ...original, day: woven.day, route: woven.route, weave: woven.outcome };
        const trialWalked = await finalWalkingOf(trial, { waitForRateSlot: true });
        if (acceptMealSpacedFinal({
          original: { route: original.route, weave: original.weave, validation: walked },
          trial: { route: trial.route, weave: trial.weave, validation: trialWalked },
          preferences,
          pins: original.held.pins,
        })) return { ...trial, ...(trialWalked ? { walking: trialWalked } : {}) };
      }
      return kept;
    } catch (_error) {
      return kept;
    }
  }

  // A day whose measured walk is too long is made again from the places on the
  // side of the break where the traveller is, and measured again. Each round
  // leaves places out, so the rounds are few. What is refused here stays
  // refused: a measured walk never gives way to an estimate, and a place the
  // traveller holds on to is never left out. A distance the traveller asked for
  // is its own answer and is not reinterpreted here.
  async function chooseWalkableFinal(original, refused) {
    if (dayEdit || distanceMode !== 'no_limit' || chosenEvents.length || activeLiveKeeps.length ||
        !original.held || !isWalkTooLong(refused)) return original;
    const { pins } = original.held;
    let { route } = original;
    let { candidates } = original.held;
    let walking = refused;
    try {
      for (let round = 0; round < 3; round += 1) {
        candidates = candidatesOfWalkablePart({ points: route.map_route_points, walking, candidates, pins, origin,
          startsAtOrigin: normalizeAnchorMode(anchorMode) !== 'place' });
        if (!candidates) return original;
        const day = await runEngine(candidates, pins, { preferFirstChoice: original.held.preferFirstChoice });
        if (!day?.primary_route || !repairKeepsEveryHonouredPin(original.route, day.primary_route, pins)) return original;
        const woven = await applyEveningEventWeave({ day, route: day.primary_route });
        const trial = { ...original, day: woven.day, route: woven.route, weave: woven.outcome,
          held: { ...original.held, candidates } };
        walking = await finalWalkingOf(trial, { waitForRateSlot: true });
        if (walking?.checks?.walking_source !== refused.checks.walking_source ||
            walking.checks.fallback_used !== refused.checks.fallback_used) return original;
        if (walking.valid) return { ...trial, walking };
        route = trial.route;
      }
      return original;
    } catch (_error) {
      return original;
    }
  }

  /**
   * Apply the evening-event weave to a candidate day, fail-soft.
   *
   * Returns the inputs unchanged when there is nothing to weave, when the
   * gates refuse, or on any error — the same contract the response path has
   * always had, so this can never turn a composable day into a failure.
   */
  async function applyEveningEventWeave(composed) {
    // The traveller's own events first: the evening's extends what they leave.
    const { day, route } = placeChosen(composed);
    if (!route || !eveningEventStructure) return { day, route, outcome: null };
    let woven;
    try {
      woven = await weaveEveningEventRouteStop({
        result: { days: [{ ...day, experimental_agnostic_route_applied: true, primary_route: route }] },
        placeStructure: eveningEventStructure,
        requestedPreferences: weavePreferences,
        walkingRouter: typeof walkingRouter === "function" ? walkingRouter : undefined,
        walkingConfig: walkingConfig || undefined,
        validateFinalWalking,
        time: contextBlock?.time,
        start: origin,
        keepEvent: retainedLiveRequested,
      });
    } catch (_error) {
      return { day, route, outcome: null };
    }
    if (!woven || !woven.applied) {
      return { day, route, outcome: woven || null };
    }
    const wovenDay = woven.result?.days?.[0] || null;
    const wovenRoute = wovenDay?.primary_route || null;
    if (!wovenRoute) return { day, route, outcome: woven };
    return { day: { ...day, primary_route: wovenRoute }, route: wovenRoute, outcome: woven };
  }

  // An opt-in comparison of two ordinary places. The first result is still
  // useful if the traveller relaxes the ceiling. Hold its exact walk until a
  // second selection from the same admitted, time-scoped pool proves a fit.
  async function shorterSwap(original) {
    const limit = dayEdit?.walk_limit_minutes;
    const time = contextBlock?.time;
    if (!dayRhythm || distanceMode !== 'no_limit' ||
        normalizeAnchorMode(anchorMode) !== 'place' || ephemeralIds.size || activeLiveKeeps.length ||
        original.weave?.applied || !original.held || !time?.plan_start || !time.plan_end) return original;
    const slot = dayEdit.slot_index;
    const matches = route => route?.main_stops?.length === 2 && route.map_route_points?.length === 2 &&
      route.main_stops[1 - slot].id === dayEdit.retained_candidate_ids[0] &&
      route.main_stops.every(stop => !stop.is_live_event && !stop.chosen_event);
    if (!matches(original.route)) return original;
    const walk = await finalWalkingOf(original);
    const kept = { ...original, walking: walk };
    if (!walk?.valid || walk.checks.total_estimated_walk_minutes <= limit) return kept;
    try {
      const previousId = original.route.main_stops[slot].id;
      const available = clockMinutes(time.plan_end) - clockMinutes(time.plan_start);
      const pair = shorterSwapCandidates({ candidates: original.held.candidates, plannerRoles, dayEdit,
        previousId, available, anchored: original.anchored });
      if (!pair) return kept;
      const day = await runEngine(pair, original.held.pins);
      const route = day?.primary_route;
      if (!matches(route) || route.main_stops[slot].id !== pair[1].id ||
          !preservesReplacementQuality(original.route, route, preferences)) return kept;
      const walking = await validateFinalWalking(route.map_route_points, { waitForRateSlot: true });
      const minutes = walking.checks.total_estimated_walk_minutes;
      if (!walking.valid || !Number.isFinite(minutes) || minutes > limit ||
          walking.checks.walking_source !== walk.checks.walking_source ||
          walking.checks.fallback_used !== walk.checks.fallback_used ||
          !dayClock({ stops: route.main_stops, walks: [0, minutes], date: effectiveDate, now: time.now,
            planStart: time.plan_start, planEnd: time.plan_end, strictEnd: true })) return kept;
      return { ...original, day, route, walking };
    } catch {
      return kept;
    }
  }

  const requestedPins = Array.isArray(pinnedStopIds) ? [...pinnedStopIds] : [];
  let finalized = await finalize(requestedPins);
  // A manual edit is atomic: incompatibility with a commitment must be
  // refused, not retried as a different edit after silently shedding that pin.
  // The independent final-chain gate below still owns its walking budgets.
  if (!dayEdit && requestedPins.length) {
    finalized = await settlePinsWithinWalkingBudget({
      finalize,
      withPins: finalized,
      pins: requestedPins,
      walkingKmTarget,
      origin,
      sourceCandidates,
      distanceMode,
    });
  }
  let checkedWalking = null;
  const firstChoice = canonicalPriority(preferencePriority, preferences)[0];
  const ordinaryRoute = finalized.route;
  const competingEvent = finalized.weave?.applied ||
    (currentEvent && !finalized.weave?.blockers?.includes('event_outside_preference_focus'));
  if (dayRhythm && distanceMode === 'no_limit' && !dayEdit && !requestedPins.length &&
      !activeLiveKeeps.length && !competingEvent && firstChoice && ordinaryRoute && finalized.held &&
      !routePreferenceCoverage(ordinaryRoute, [firstChoice]).exact) {
    // Retry the selection only within the same admitted reservoir and time
    // scope. Keep the ordinary route until the new chain passes validation.
    const { candidates, pins } = finalized.held;
    if (routePreferenceCoverage({ main_stops: candidates }, [firstChoice]).exact) {
      const day = await runEngine(candidates, pins, { preferFirstChoice: true });
      const route = day?.primary_route;
      if (route && routePreferenceCoverage(route, [firstChoice]).exact &&
          route.main_stops.length >= Math.max(2, ordinaryRoute.main_stops.length - 1) &&
          route.main_stops.length <= ordinaryRoute.main_stops.length &&
          isComparableWalk(route, ordinaryRoute)) {
        // Give the ordinary chain the same first routing slot it had before
        // comparing. A rate-limited estimate cannot overwrite that verdict.
        const ordinaryWalking = validateFinalWalking ? await validateFinalWalking(ordinaryRoute.map_route_points) : null;
        const walking = validateFinalWalking ? await validateFinalWalking(route.map_route_points, { waitForRateSlot: true }) : null;
        checkedWalking = ordinaryWalking;
        if (!walking || (walking.valid && comparableRoutedWalk(walking, ordinaryWalking))) {
          finalized = { ...finalized, day, route, held: { ...finalized.held, preferFirstChoice: true } };
          checkedWalking = walking;
        }
      }
    }
  }
  if (dayEdit?.walk_limit_minutes !== undefined) finalized = await shorterSwap(finalized);
  if (!dayEdit && finalized.route) {
    checkedWalking ??= await finalWalkingOf(finalized);
    finalized = await chooseWalkableFinal(finalized, checkedWalking);
    if (finalized.walking) checkedWalking = finalized.walking;
  }
  finalized = await chooseMealSpacedFinal(finalized, checkedWalking);
  if (finalized.walking) checkedWalking = finalized.walking;
  const comparedRoute = finalized.route;
  let engineDay = finalized.day;
  let engineRoute = finalized.route;
  let anchoredToLocalTime = finalized.anchored;
  let trimmedDayparts = finalized.trimmed;
  const capacityRepairApplied = finalized.repairApplied;
  // WHY each unmet commitment went unmet, named at the only layer that can tell
  // the causes apart: the reservoir, what reached the composer, and what the
  // walking budget shed are all visible here and nowhere downstream.
  const pinnedRefusals = requestedPins.length
    ? classifyUnhonouredPins({
        pinnedIds: requestedPins,
        stops: finalized.route?.main_stops,
        plannerRoles,
        sourceCandidates,
        loadedCandidateIds,
        shedForBudget: finalized.shedForBudget,
        blockedBy: pinsBlockedBy,
      })
    : [];
  // The weave that was applied to the day being returned. The response path
  // uses this instead of weaving again, so the route the settling judged and
  // the route the client receives are the same object.
  const eventWeave = finalized.weave || null;

  const engineEdit = engineDay?.day_edit || engineRoute?.day_edit;
  // Explicit selection and mixed edits are atomic. No substitute occurrence,
  // restored removed stop, lost pin or extra automatic append counts as applied.
  const keptOccurrenceIds = new Set((engineRoute?.main_stops || [])
    .filter(stop => stop.is_live_event === true && stop.live_choice_eligible === true)
    .map(stop => stop.live_occurrence_id));
  const missingLiveKeep = !liveSelectionPending &&
    activeLiveKeeps.some(choice => !keptOccurrenceIds.has(choice.occurrence_id));
  // A previous automatic occurrence can disappear from the current source
  // snapshot or lose selection. Its retained identity is still an obligation;
  // checking only the newly selected source event would silently drop it.
  const missingRetainedLive = dayEdit && dayEdit.preserve_retained !== false &&
    dayEdit.retained_candidate_ids.some(id => id.startsWith('live-event-') &&
      !(engineRoute?.main_stops || []).some(stop => stop.id === id));
  const liveExtent = (dayEdit?.release_extent ? null : dayEdit?.target_stop_count) ?? ({ light: 4, variation: 5, peak: 6 })[profileForCandidates(sourceCandidates)];
  const liveCountConflict = preserveLive && engineRoute?.main_stops?.length > liveExtent;
  const livePinConflict = activeLiveKeeps.some(choice => !chosenIds.has(choice.occurrence_id)) && requestedPins.some(id =>
    !(engineRoute?.main_stops || []).some(stop => stop.id === id));
  const editRefusal = engineEdit?.status === 'refused' ? engineEdit.reason
    : missingLiveKeep ? 'live_keep_not_preserved'
    : missingRetainedLive ? 'retained_live_not_preserved'
    : liveCountConflict ? 'live_choice_extent_conflict'
    : livePinConflict ? 'live_choice_pin_conflict' : null;
  if ((dayEdit || activeLiveKeeps.length) && editRefusal) {
    const reason = editRefusal;
    const experiment = buildExperimentBlock({ routeMutation: false,
      eligibility: { ...eligibility, eligible: false, blockers: [...eligibility.blockers, reason] },
      baselineResult, candidateReadiness, experimentalRoute: null, sourceStatus,
      context: contextBlock, requestedDate: effectiveDate, plannerRoles, walkingKmTarget });
    if (dayEdit) experiment.day_edit = dayEditOutcome(dayEdit, [], reason);
    experiment.context = contextBlock;
    experiment.synthesized_via = 'agnostic_compose_engine';
    return { result: baselineResult, experiment, eventWeave, pinnedRefusals };
  }
  if (dayEdit && engineRoute) {
    engineRoute.day_edit = dayEditOutcome(dayEdit, engineRoute.main_stops);
    if (engineDay?.day_edit) engineDay.day_edit = engineRoute.day_edit;
  }

  if (dayEdit?.action === 'remove' && !dayEdit.release_extent && !(engineRoute?.main_stops || []).length) {
    const result = applyRouteMutation({ baselineResult, primaryRoute: null, date: effectiveDate });
    scrubAgnosticAppliedDay(result, null);
    result.days[0].manual_empty_day = true;
    const experiment = buildExperimentBlock({ routeMutation: true, eligibility, baselineResult,
      candidateReadiness, experimentalRoute: null, sourceStatus, context: contextBlock,
      requestedDate: effectiveDate, plannerRoles, walkingKmTarget });
    experiment.day_edit = dayEditOutcome(dayEdit, []);
    experiment.synthesized_via = 'agnostic_compose_engine';
    experiment.context = contextBlock;
    experiment.walking_validation = { valid: null, blockers: [], checks: { status: 'not_required_manual_empty_day' } };
    return { result, experiment, eventWeave, pinnedRefusals, commitmentEligibleIds: new Set() };
  }

  if (engineRoute) {
    const unconfirmedTonightPreferences = anchoredToLocalTime && currentTimeBand === "evening"
      ? unconfirmedPicksTonight(engineRoute.main_stops, preferences) : [];
    const daypartHonesty = buildRouteDaypartHonesty({
      daypartArc: engineRoute.daypart_arc,
      currentTimeBand,
      anchoredToLocalTime,
      trimmedDayparts,
      unconfirmedTonightPreferences,
      stopRoles: (Array.isArray(engineRoute.main_stops) ? engineRoute.main_stops : []).map(stop => stop?.role),
    });
    Object.assign(engineRoute, daypartHonesty, {
      caveats: dedupe([...(Array.isArray(engineRoute.caveats) ? engineRoute.caveats : []), ...daypartHonesty.caveats]),
    });
    attachWalkableMicroBaseToRoute(engineRoute, microBaseSummary);
  }

  // No coherent walk (engine returns < 2 viable stops → null route). Honest
  // empty; baseline unchanged, explicit thin blocker.
  if (!engineRoute) {
    const thinEligibility = {
      ...eligibility,
      eligible: false,
      blockers: dedupe([...(eligibility.blockers || []), "agnostic_compose_too_thin"]),
    };
    const experiment = buildExperimentBlock({
      routeMutation: false,
      eligibility: thinEligibility,
      baselineResult,
      candidateReadiness,
      experimentalRoute: null,
      sourceStatus,
      context: contextBlock,
      requestedDate: effectiveDate,
      plannerRoles,
      walkingKmTarget,
    });
    experiment.context = contextBlock;
    experiment.synthesized_via = "agnostic_compose_engine";
    return { result: baselineResult, experiment };
  }

  // A deferred seed-span verdict is not permission to publish. Validate the
  // final (post-selection, post-weave, public) stop chain with the SAME safety
  // budgets used by agnostic walking validation. Never validate the unordered
  // reservoir or invent a compactness label for the seed.
  const deferredWalking = (engineRoute === comparedRoute ? checkedWalking : null) ?? eventWeave?.finalWalkingValidation ??
    (validateFinalWalking ? await validateFinalWalking(engineRoute.map_route_points) : null);
  if (deferredWalking && !deferredWalking.valid) {
    const rejectedEligibility = {
      ...eligibility,
      eligible: false,
      blockers: dedupe([...(eligibility.blockers || []), ...deferredWalking.blockers]),
      checks: { ...eligibility.checks, geometry_validation: "engine_walk_rejected" },
    };
    const experiment = buildExperimentBlock({
      routeMutation: false, eligibility: rejectedEligibility, baselineResult,
      candidateReadiness, experimentalRoute: null, sourceStatus,
      walkingValidation: deferredWalking, context: contextBlock,
      requestedDate: effectiveDate, plannerRoles, walkingKmTarget,
    });
    experiment.walking_validation = deferredWalking;
    experiment.synthesized_via = "agnostic_compose_engine";
    if (dayEdit) experiment.day_edit = dayEditOutcome(dayEdit, [], 'walking_validation_failed');
    return { result: baselineResult, experiment, pinnedRefusals };
  }
  if (deferredWalking) {
    const metrics = buildLegMetrics(deferredWalking.result.legs, "balanced", {
      shape: engineRoute.route_shape || "arc", lang,
    });
    const legMinutes = deferredWalking.result.legs.map(leg => Number(leg.estimated_walk_minutes));
    Object.assign(engineRoute, {
      estimated_km: deferredWalking.result.estimatedKm,
      legs: deferredWalking.result.legs,
      map_path_points: deferredWalking.result.pathPoints,
      geometry_source: deferredWalking.result.source || null,
      geometry_mode: deferredWalking.result.mode === "walking" ? "walking" : null,
      geometry_attribution: deferredWalking.result.attribution || null,
      longest_leg_km: metrics.longestLegKm,
      longest_leg_minutes: Math.max(...legMinutes),
      average_leg_minutes: Math.round(legMinutes.reduce((sum, value) => sum + value, 0) / legMinutes.length),
      long_leg_count: metrics.longLegCount,
      route_continuity_score: metrics.routeContinuityScore,
      dead_walk_penalty: metrics.deadWalkPenalty,
      leg_fit_note: metrics.note,
      route_quality_warnings: metrics.warnings,
    });
    eligibility.checks.geometry_validation = "engine_walk_validated";
    if (deferredWalking.checks.walking_source === "heuristic" || deferredWalking.checks.fallback_used) {
      eligibility.caveats = dedupe([...eligibility.caveats, "heuristic_walking_estimate"]);
      engineRoute.caveats = dedupe([...(engineRoute.caveats || []), "heuristic_walking_estimate",
        ...(deferredWalking.checks.fallback_used ? ["walking_router_fallback_used"] : [])]);
    }
  }

  // Display-only notes bind to finalized catalog identities, never ranking or
  // request-supplied descriptions. Do this after final walking/event selection.
  require("../place-candidates/visit-content").hydrateVisitContent(engineRoute);
  // Place media (photo, kicker, excerpt) follow on the FINAL composition only:
  // see hydrateComposedPlaceMedia, called once from composeAgnosticRouteOutput.

  // Engine geometry owns the actual stop order. Daypart rhythm (#274–278) is a
  // label here, not the sequencer — promoting it into compose ordering is a
  // follow-up, so we record the intent honestly rather than fabricate an arc.
  const routeOrdering = {
    source: "engine_geometry",
    applied: false,
    changed: false,
    confidence: "engine_compose",
    daypart_arc: null,
    capacity_repair_applied: capacityRepairApplied,
    reasons: dedupe([
      "engine_geometry_ordering",
      "daypart_promotion_pending",
      ...(capacityRepairApplied ? ["walking_target_capacity_repair"] : []),
    ]),
  };
  // The engine only returns a route after its own walking-truth pass, so a
  // present route is walking-coherent. We do not claim a budget check the engine
  // did not run; the source string marks where validation came from.
  const walkingSummary = deferredWalking
    ? { valid: deferredWalking.valid, blockers: deferredWalking.blockers, checks: deferredWalking.checks }
    : {
        valid: true,
        blockers: [],
        checks: { walking_source: engineRoute.routing_source || "agnostic_compose" },
      };
  const dayflowContextPresent = Boolean(engineDay.dayflow_context);

  const experiment = buildExperimentBlock({
    routeMutation: true,
    eligibility,
    baselineResult,
    candidateReadiness,
    experimentalRoute: engineRoute,
    sourceStatus,
    walkingValidation: walkingSummary,
    routeOrdering,
    context: contextBlock,
    dayflowContextPresent,
    requestedDate: effectiveDate,
    plannerRoles,
    walkingKmTarget,
  });
  experiment.walking_validation = walkingSummary;
  experiment.route_ordering = routeOrdering;
  experiment.context = contextBlock;
  experiment.synthesized_via = "agnostic_compose_engine";
  if (dayEdit) experiment.day_edit = dayEditOutcome(dayEdit, engineRoute.main_stops);

  const result = applyRouteMutation({ baselineResult, primaryRoute: engineRoute, date: effectiveDate });
  // scrubAgnosticAppliedDay is the single owner of the promoted day's fallback-
  // sensitive fields (date_signals, alternatives, live_events, dayflow_context).
  scrubAgnosticAppliedDay(result, engineDay);

  // Which exact identities this request's trusted routing path would accept a
  // commitment to. Declared from the reservoir and the composer's own supply —
  // never from what the finished route happened to select.
  const commitmentEligibleIds = collectCommitmentUpstreamEligibleIds({ plannerRoles, sourceCandidates });

  return { result, experiment, eventWeave, pinnedRefusals, commitmentEligibleIds };
}

// Why a day focused on Parranda's chosen interests cannot stand in for the
// varied day, or null when it can.
function focusedDayFailure(composed) {
  const experiment = composed?.experiment;
  if (!experiment || experiment.route_mutation !== true) return "focused_day_not_composed";
  const coverage = experiment.constraint_negotiation?.preference_coverage;
  const requested = Array.isArray(coverage?.requested_preferences) ? coverage.requested_preferences : [];
  const answered = [
    ...(Array.isArray(coverage?.covered_preferences) ? coverage.covered_preferences : []),
    ...(Array.isArray(coverage?.partial_preferences) ? coverage.partial_preferences : []),
  ];
  return requested.length && !answered.length ? "focused_day_answers_no_chosen_interest" : null;
}

function hasAdditionalCandidateIds(baseCandidates, expandedCandidates) {
  const baseIds = new Set((Array.isArray(baseCandidates) ? baseCandidates : []).map((candidate) => candidate?.id).filter(Boolean));
  return (Array.isArray(expandedCandidates) ? expandedCandidates : []).some(
    (candidate) => candidate?.id && !baseIds.has(candidate.id),
  );
}

function shouldTryCapacityRepair(route, walkingKmTarget) {
  const band = resolveAgnosticWalkingTargetBand(walkingKmTarget);
  if (!band) return false;
  if (!route) return true;
  return Number.isFinite(route.estimated_km) && route.estimated_km < band.floorKm;
}

/** Kept places a gate turned away before composition, with the gate's own answer. */
function blockedPinReasons({ pinnedIds, records, origin, reachKm, availabilityOf }) {
  const pins = new Set((Array.isArray(pinnedIds) ? pinnedIds : []).map(String));
  const reasons = new Map();
  if (!pins.size) return reasons;
  for (const record of Array.isArray(records) ? records : []) {
    if (!pins.has(String(record?.id))) continue;
    if (Number.isFinite(reachKm) && distanceKm(origin, record) > reachKm) {
      reasons.set(String(record.id), PIN_REFUSAL_REASONS.TOO_FAR);
    } else if (availabilityOf(record)?.status === "closed_for_window") {
      reasons.set(String(record.id), PIN_REFUSAL_REASONS.CLOSED_FOR_DAY);
    }
  }
  return reasons;
}

function honouredPins(route, pinnedIds) {
  const pins = new Set(Array.isArray(pinnedIds) ? pinnedIds.map((id) => String(id)) : []);
  if (pins.size === 0) return new Set();
  return new Set(
    (route?.main_stops || []).map((stop) => String(stop?.id)).filter((id) => pins.has(id)),
  );
}

/**
 * Repair may only ever ADD to what the base route already kept.
 *
 * Counting was not enough: with A and B both pinned, a base honouring A and a
 * repair honouring B score the same, so the repair was accepted and the user
 * silently traded one commitment for another. The invariant is containment —
 * baseHonoured ⊆ repairedHonoured — not arithmetic.
 */
function repairKeepsEveryHonouredPin(baseRoute, repairedRoute, pinnedIds) {
  const base = honouredPins(baseRoute, pinnedIds);
  if (base.size === 0) return true;
  const repaired = honouredPins(repairedRoute, pinnedIds);
  for (const id of base) {
    if (!repaired.has(id)) return false;
  }
  return true;
}

function shouldUseCapacityRepair({ baseRoute, repairedRoute, walkingKmTarget, preferences, pinnedIds = [] }) {
  const band = resolveAgnosticWalkingTargetBand(walkingKmTarget);
  if (!band || !repairedRoute || !Number.isFinite(repairedRoute.estimated_km)) return false;
  if (repairedRoute.estimated_km > band.ceilingKm) return false;
  if ((repairedRoute.main_stops || []).length < 2) return false;
  // A better walking target never justifies dropping an explicit commitment.
  // Every other test here is about route quality, which the user did not ask
  // about; "keep this one" is the thing they did ask for, so it outranks the
  // repair's own reason for existing.
  if (!repairKeepsEveryHonouredPin(baseRoute, repairedRoute, pinnedIds)) return false;
  if (!baseRoute) return true;
  if (!Number.isFinite(baseRoute.estimated_km) || baseRoute.estimated_km >= band.floorKm) return false;
  if (repairedRoute.estimated_km < baseRoute.estimated_km + 0.3) return false;
  if (
    Math.abs(band.targetKm - repairedRoute.estimated_km) >=
    Math.abs(band.targetKm - baseRoute.estimated_km)
  ) {
    return false;
  }
  if ((repairedRoute.main_stops || []).length < (baseRoute.main_stops || []).length) return false;
  if ((repairedRoute.route_quality_warnings || []).length > (baseRoute.route_quality_warnings || []).length) return false;

  const baseCoverage = routePreferenceCoverage(baseRoute, preferences);
  const repairedCoverage = routePreferenceCoverage(repairedRoute, preferences);
  return (
    repairedCoverage.exact >= baseCoverage.exact &&
    repairedCoverage.supported >= baseCoverage.supported &&
    repairedCoverage.missing <= baseCoverage.missing
  );
}

function routePreferenceCoverage(route, preferences) {
  const normalized = normalizeUserIntents(Array.isArray(preferences) ? preferences : []);
  const requested = [...new Set([...(normalized.intents || []), ...(normalized.unmapped || [])])];
  const stops = Array.isArray(route?.main_stops) ? route.main_stops : [];
  let exact = 0;
  let partial = 0;
  for (const preference of requested) {
    const covered = stops.some((stop) =>
      Array.isArray(stop.covered_preferences) && stop.covered_preferences.includes(preference),
    );
    const adjacent = !covered && stops.some((stop) =>
      Array.isArray(stop.partial_preferences) && stop.partial_preferences.includes(preference),
    );
    if (covered) exact += 1;
    else if (adjacent) partial += 1;
  }
  return {
    exact,
    supported: exact + partial,
    missing: Math.max(0, requested.length - exact - partial),
  };
}

function comparableRoutedWalk(preferred, ordinary) {
  if (ordinary?.checks.walking_source === 'osrm' && preferred.checks.walking_source !== 'osrm') return false;
  if (!ordinary?.valid && preferred.checks.fallback_used) return false;
  // When the bounded router can only measure one chain, use the comparable
  // engine estimates already checked for both. Never mix measurement types.
  if (!ordinary?.valid ||
      preferred.checks.walking_source !== ordinary.checks.walking_source ||
      preferred.checks.fallback_used !== ordinary.checks.fallback_used) return true;
  const distance = ({ checks }) => ({ estimated_km: checks.total_walk_km, longest_leg_km: checks.max_leg_km });
  return isComparableWalk(distance(preferred), distance(ordinary));
}

function preservesReplacementQuality(baseRoute, nextRoute, preferences) {
  const warnings = new Set(baseRoute?.route_quality_warnings || []);
  if ((nextRoute?.route_quality_warnings || []).some(warning => !warnings.has(warning))) return false;
  const {intents=[],unmapped=[]} = normalizeUserIntents(preferences || []);
  const rank = (route,intent) => (route?.main_stops || []).reduce((best,stop) => Math.max(best,
    stop.covered_preferences?.includes(intent) ? 2 : stop.partial_preferences?.includes(intent) ? 1 : 0),0);
  return [...intents,...unmapped].every(intent => rank(nextRoute,intent) >= rank(baseRoute,intent));
}

function sanitizeAgnosticEngineDay({ day, placeLabel, lang, anchorMode = "unknown" }) {
  if (!day || typeof day !== "object") return day;
  const cleaned = deepClone(day);
  cleaned.date_signals = [];
  if (cleaned.primary_route) {
    cleaned.primary_route = sanitizeAgnosticEngineRoute({
      route: cleaned.primary_route,
      placeLabel,
      lang,
      anchorMode,
    });
  }
  return cleaned;
}

function sanitizeAgnosticEngineRoute({ route, placeLabel, lang, anchorMode = "unknown" }) {
  if (!route || typeof route !== "object") return route;
  let cleaned = deepClone(route);
  if (normalizeAnchorMode(anchorMode) === "place") {
    cleaned = projectRouteToSelectedStopChain(cleaned);
  }
  const prose = buildAgnosticRouteProse({ placeLabel, lang, curated: cleaned.main_stops?.length > 0 && cleaned.main_stops.every(stop => stop.origin === "curated_catalog") });
  cleaned.title = prose.title;
  cleaned.summary = prose.summary;
  cleaned.why_recommended = prose.why_recommended;
  cleaned.agnostic_route_prose = true;
  return cleaned;
}

function scrubAgnosticAppliedDay(result, engineDay) {
  if (!result || !Array.isArray(result.days) || !result.days[0]) return;
  const day = result.days[0];
  // applyRouteMutation only REPLACES days[0].primary_route; every other day-level
  // field survives from the baseline fallback day. On the any-place path those
  // belong to the fallback CITY (e.g. a Malmö request whose baseline was Rome),
  // so the promoted agnostic day must not carry them until the agnostic engine
  // owns a trusted source for each:
  //   - date_signals: fallback city's seasonal signals ("Sommarkväll i Rom").
  //   - alternatives: fallback city's alternate routes (the engine emits ONE
  //     route, never alternatives, so these are ALWAYS the baseline's).
  //   - live_events: fallback city's per-day events. The CORRECT agnostic events
  //     ride the top-level `live_events` sidecar (geo-keyed to the anchor); this
  //     per-day copy is unconsumed leakage. Delete it, never the sidecar.
  //   - dayflow_context: the fallback city's weather read. The engine-compose
  //     path does not (yet) produce an anchor weather read, so a surviving
  //     baseline dayflow would show the WRONG city's weather (e.g. Rome's "37°"
  //     on a Helsinki day) — the frontend renders it as "Dagens läsning". Use
  //     the engine's when it has one, otherwise DELETE it: an honest absence,
  //     never another place's weather.
  day.date_signals = [];
  day.alternatives = [];
  delete day.live_events;
  if (engineDay && engineDay.dayflow_context) {
    day.dayflow_context = engineDay.dayflow_context;
  } else {
    delete day.dayflow_context;
  }
  if (engineDay?.weather_summary) day.weather_summary = engineDay.weather_summary;
  else delete day.weather_summary;
}

function buildAgnosticRouteProse({ placeLabel, lang, curated = false }) {
  const sv = String(lang || "").toLowerCase().startsWith("sv");
  const label = safeAgnosticPlaceLabel(placeLabel) || (sv ? "platsen" : "this place");
  if (curated) return {
    title: sv ? `Plan för ${label}` : `Plan for ${label}`,
    summary: sv ? `Byggd från kuraterade Parranda-platser nära ${label}.` : `Built from curated Parranda places near ${label}.`,
    why_recommended: sv ? 'Lokala kuraterade stopp som matchar dina val, med uppskattad gångsträcka.' : 'Local curated stops matching your choices, with estimated walking distance.',
  };
  return sv
    ? {
        title: `Plan för ${label}`,
        summary: `Byggd från källstödda platser nära ${label}; täckningen kan vara tunnare än i en fullt kurerad Parranda-stad.`,
        why_recommended: `Rutten använder källstödda stopp som matchar dina val nära ${label}, med provisorisk tillit där katalogen är tunn.`,
      }
    : {
        title: `Plan for ${label}`,
        summary: `Built from source-backed places near ${label}; coverage may be thinner than in a fully curated Parranda city.`,
        why_recommended: `The route uses source-backed stops that match your choices near ${label}, with provisional trust where the catalog is thin.`,
      };
}

function safeAgnosticPlaceLabel(value) {
  if (typeof value !== "string") return null;
  // A resolver label is often a full display name ("Malmö, Malmö kommun, Skåne
  // län, Sverige"). Route prose reads as Parranda's own voice, so take just the
  // primary locality (the first comma-segment) — "Plan för Malmö", not the whole
  // administrative chain.
  const cleaned = value.split(",")[0].replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 80);
}

function toWalkingStops(adaptedBody) {
  return (Array.isArray(adaptedBody?.stops) ? adaptedBody.stops : []).map((stop) => ({
    lat: stop.coordinates && Number.isFinite(stop.coordinates.lat) ? stop.coordinates.lat : null,
    lng: stop.coordinates && Number.isFinite(stop.coordinates.lng) ? stop.coordinates.lng : null,
    label: stop.label || null,
    id: stop.candidate_id || null,
  }));
}

// A cheap context marker for paths where a hard blocker meant we never ran
// trusted selection (so no weather/time was fetched). Honest about the skip.
function buildSkippedContextBlock({ loaderStatus, externalRequested }) {
  const reason = !externalRequested
    ? "external_candidates_not_requested"
    : LOADER_BLOCKERS[loaderStatus] || "context_not_resolved";
  return {
    status: "skipped",
    reason,
    time: {
      timezone: null,
      timezone_known: false,
      timezone_source: null,
      timezone_trust: "unavailable",
      status: "timezone_unavailable",
      now: null,
      time_band: null,
    },
    weather: { status: "skipped", read: null },
    computed_signals: [],
    live: { available: false, reason: "no_any_place_live_source" },
    influence: { weather_fed_into_selection: false, time_fed_into_selection: false, weather_fit_reasons: [], time_fit_reasons: [] },
  };
}

function deepClone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function dedupe(list) {
  return [...new Set(list)];
}

module.exports = {
  composeAgnosticRouteOutput,
  resolveTrustedHelpers,
  evaluateEligibility,
  buildExperimentalPrimaryRoute,
  buildExperimentalDay,
  applyRouteMutation,
  buildAgnosticPublicResult,
  buildExperimentBlock,
  buildBlockedAgnosticRouteOutputExperiment,
  admitExperimentalInferredExternalCandidate,
  shouldUseCapacityRepair,
  scrubAgnosticAppliedDay,
  MIN_VIABLE_GEOCODED_STOPS,
  // exported for tests
  buildRouteDaypartHonesty,
};
