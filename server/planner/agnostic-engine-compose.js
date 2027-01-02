/**
 * Agnostic → engine convergence (#convergence).
 *
 * The route engine already composes an honest, low-confidence walk for a city
 * with zero curated templates: the `agnostic_compose` branch builds the stop
 * pool from `cityConfig.sourceCandidates` (provisional, source-backed places)
 * and orders it through the SAME geometry/scoring/walking-truth pipeline as a
 * registered city. A coordinates-only "any-place" context is just that branch
 * with an empty curated catalog.
 *
 * This module builds the engine-shaped cityConfig for such a place so the
 * any-place path runs through `generateAgnosticRecommendations` — the existing
 * engine — instead of a separate synthesizer. There is deliberately no second
 * routing pipeline here: we only assemble inputs the engine already knows how
 * to consume.
 *
 * Trust posture (mirrors CLAUDE.md):
 *   - Public payload data never becomes a service or a trusted candidate; the
 *     caller supplies already-trusted, source-backed candidates and (optionally)
 *     server-injected context. The services below are honest NO-OPS — they never
 *     fabricate pulse/weather/live signals for a place we have no source for.
 *   - Ordering is the engine's geometry; daypart rhythm (#274–278) is preserved
 *     by the caller as a route LABEL, not the sequencer (staged convergence —
 *     promoting daypart into compose ordering is a follow-up).
 *
 * Pure / side-effect free.
 */

const { buildAgnosticCityContext } = require("../candidates/agnostic-context");
const { FEAST_DAY_UNCONFIRMED, normalizeSelectedDayHoursFact } = require("../place-candidates/opening-hours");
const { normalizeSourceWebsite } = require("../lib/source-website");
const { copyReviewedVenueMentions } = require("../place-candidates/venue-mentions");
const { plannerUsableOptionsForRole } = require("./candidate-combination");
const { EVERYDAY_RANK } = require("../place-candidates/table-character");
const { isIndividuallyAdmitted, explicitAdmissionByIdentity } = require("./explicit-selection-admission");
const { resolveAgnosticWalkingTargetBand } = require("./agnostic-walking-target");

const { matchCandidateToIntent, normalizeUserIntents } = require("../candidates/intent-vocabulary");
const { matchesPreferenceFocus, preferenceFit } = require("./preference-focus");
const { candidateTrustRank } = require("./agnostic-candidate-set");
const { distanceKm } = require("./candidate-reach-policy");
const { usualStayOf } = require("../../shared/usual-stays.mjs");
const { isCafe } = require("./mealtimes");
const { isNightMarket, weekdaysInName } = require("../place-candidates/night-market");

const AGNOSTIC_ENGINE_CITY_KEY = "agnostic-engine-area";
const MAX_CAPACITY_FRONTIER_CANDIDATES = 2;
const SOURCE_CATEGORIES = new Set(["antiques", "charity", "vintage", "second_hand"]);

// Honest no-op services. The engine reaches city services for pulse/weather/
// signals/live/geocode; an any-place context has no curated source for any of
// them, so each returns its empty-but-well-formed shape rather than inventing
// data. `getCityPulse` must expose `.items` (the loop reads `pulse.items`);
// weather/live are `.catch`-guarded in the engine, so an empty object is safe.
// Trusted weather/time, when available, is injected by the caller as route
// context — it is never synthesized here.
function buildAgnosticNoopServices() {
  return {
    async geocodeQuery() {
      return null;
    },
    async fetchWeatherForDates() {
      return {};
    },
    getCityPulse() {
      return { items: [] };
    },
    getDateSignals() {
      return [];
    },
    async fetchLiveEventsForDates() {
      return {};
    },
  };
}

/**
 * Build the engine-shaped cityConfig for a resolved any-place anchor.
 *
 * @param {object} params
 * @param {{lat:number,lng:number}} params.anchor  trusted, resolved coordinates
 * @param {Array<object>} [params.sourceCandidates] source-backed provisional
 *   candidates (place-candidate `draft_place` shape with finite lat/lng). These
 *   become the engine's `sourceCandidates`, feeding `buildProvisionalComposeStops`.
 * @param {string} [params.timezone]
 * @param {(string|function)} [params.todayIsoDate]
 * @param {string} [params.label]
 * @param {string} [params.key]
 * @param {"light"|"peak"} [params.dayProfile]
 * @returns {object} cityConfig accepted by generateAgnosticRecommendations
 */
function buildAgnosticEngineCityConfig({
  anchor,
  sourceCandidates = [],
  timezone = "UTC",
  todayIsoDate,
  label = "Nearby",
  key = AGNOSTIC_ENGINE_CITY_KEY,
  dayProfile = null,
  stopCap = null,
  // The day on screen stands: other stops only fill the room it leaves.
  dayStands = false,
  preferencePriority = [],
  preferFirstChoice = false,
  dayEdit = null,
  reservedLiveStopCount = 0,
  // Known sights this day of a trip should hold when it can (trip-allocation.js).
  tripSightIds = [],
  mealContext = null,
  // Only for the meal-spacing recomposition, judged on its final route.
  mealSpacing = false,
  // A typed place: the anchor is a search centre the published day leaves out,
  // so stops are ordered for the stop chain alone.
  orderOnStopChain = false,
  // The visitor's own position: a far stop must add something (see
  // countFarRepeats in agnostic-candidate-set).
  nearOrigin = false,
  // Reserve material for the same-role rescue only (mapSameRoleReserve).
  sameRoleReserve = [],
  // Cafés for a day that has to give up a table only (mapCafeReserve).
  cafeReserve = [],
  // Night markets open that evening, for the dinner only (mapEveningMarketReserve).
  eveningMarkets = [],
} = {}) {
  if (!anchor || !Number.isFinite(anchor.lat) || !Number.isFinite(anchor.lng)) {
    throw new Error("buildAgnosticEngineCityConfig requires a finite anchor lat/lng");
  }

  const base = buildAgnosticCityContext({
    key,
    label,
    lat: anchor.lat,
    lng: anchor.lng,
    timezone: timezone || "UTC",
    todayIsoDate,
  });

  // Only finite-geo candidates can become stops; the engine filters again, but
  // dropping the rest here keeps the provisional pool honest and inspectable.
  const usableCandidates = (Array.isArray(sourceCandidates) ? sourceCandidates : []).filter(
    (candidate) => candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng),
  );

  return {
    ...base,
    fallbackLabel: label,
    // The engine reaches the catalog for allItems / routeTemplates /
    // findItemByName. An any-place context has an empty VERIFIED catalog (every
    // real stop comes from sourceCandidates), so findItemByName resolves to
    // nothing rather than throwing on the bare shape buildAgnosticCityContext
    // returns. Zero templates is exactly what triggers the agnostic_compose
    // branch.
    catalog: {
      allItems: [],
      routeTemplates: [],
      provenanceById: {},
      findItemByName: () => null,
    },
    // The provisional pool the engine's agnostic_compose orders into a walk.
    // Never part of the verified spine — each carries its own low trust.
    sourceCandidates: usableCandidates,
    // Server-owned any-place depth policy. This sits on the constructed config,
    // not the public request payload, so callers cannot promote their own route.
    __agnosticDayProfile: ["light", "variation", "peak"].includes(dayProfile) ? dayProfile : null,
    __preferencePriority: Array.isArray(preferencePriority) ? [...preferencePriority] : [],
    __tripSightIds: Array.isArray(tripSightIds) ? [...tripSightIds] : [],
    __preferFirstChoice: preferFirstChoice === true,
    __dayEdit: dayEdit ? structuredClone(dayEdit) : null,
    // Trusted server-local date/time only; the public request cannot set it.
    __mealContext: mealContext ? { ...(mealContext.laterDay === true ? { laterDay: true } : {}), date: mealContext.date, nowLocalIso: mealContext.nowLocalIso,
      endMinute: Number.isFinite(mealContext.endMinute) ? mealContext.endMinute : null, fullDay: mealContext.fullDay === true } : null,
    __mealSpacing: mealSpacing === 'one_table' ? mealSpacing : mealSpacing === true,
    // How many stops are left room for when the day starts in the evening.
    __stopCap: Number.isInteger(stopCap) && stopCap > 0 ? stopCap : null,
    __dayStands: dayStands === true,
    __orderOnStopChain: orderOnStopChain === true,
    __nearOrigin: nearOrigin === true,
    // Never part of the pool the engine selects from: only the same-role
    // rescue in orderBalancedDay may swap one in for a later opening.
    __sameRoleReserve: (Array.isArray(sameRoleReserve) ? sameRoleReserve : []).filter(
      (candidate) => candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng),
    ),
    // Never part of that pool either: selectBalancedDay may offer one to a day
    // that would otherwise hold more meals than a person eats.
    __cafeReserve: (Array.isArray(cafeReserve) ? cafeReserve : []).filter(
      (candidate) => candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng),
    ),
    // Nor these: only the dinner of a finished choice may be had at one.
    __eveningMarkets: (Array.isArray(eveningMarkets) ? eveningMarkets : []).filter(
      (candidate) => candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng),
    ),
    // One source-eligible explicit evening occurrence belongs inside the day.
    // This private config is constructed by the server, never public payload.
    __reservedLiveStopCount: reservedLiveStopCount === 1 ? 1 : 0,
    services: buildAgnosticNoopServices(),
  };
}

// --- candidate supply ------------------------------------------------------

function finiteCoords(coordinates) {
  if (!coordinates || typeof coordinates !== "object") return null;
  const { lat, lng } = coordinates;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function isExplicitlyUnavailable(candidate) {
  return candidate?.availability?.eligible === false;
}

function isExperimentallyAdmitted(candidate) {
  return candidate?.experimental_admission?.allowed === true;
}

// Index the RICH role candidates (from formatRoleCandidate) by role+id and by
// bare id. The combination's `selected[]` (formatSelected) is intentionally
// lossy — it drops type/provenance/attribution — so to build honestly-attributed
// source candidates we join each selected pick back to its rich source here.
function buildRichCandidateIndex(plannerRoles) {
  const index = new Map();
  const roles = Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : [];
  for (const roleEntry of roles) {
    const role = roleEntry?.role;
    const candidates = Array.isArray(roleEntry?.candidates) ? roleEntry.candidates : [];
    for (const candidate of candidates) {
      const id = candidate?.candidate_id;
      if (!id) continue;
      if (role) index.set(`${role}::${id}`, candidate);
      if (!index.has(`*::${id}`)) index.set(`*::${id}`, candidate);
    }
  }
  return index;
}

// Identity dedupe chooses one role for publication, but that role's fit is
// deliberately narrower than the place's assessed fit. Merge facts only from
// current admitted assessments; descriptive also_covers metadata is not an
// admission decision. Retained frontier/walking records are the same trusted
// role assessments, including those beyond the public per-role cut.
function assessedIdentityPreferences(plannerRoles, rich, id) {
  const covered = new Set(rich?.covered_preferences || []);
  const partial = new Set(rich?.partial_preferences || []);
  const assessments = [
    ...(plannerRoles?.roles || []).flatMap(entry => entry.candidates || []),
    ...(plannerRoles?.capacity_frontier_candidates || []),
    ...(plannerRoles?.walking_fit_candidates || []),
  ];
  for (const candidate of assessments) {
    if (candidate?.candidate_id !== id || candidate.planner_usable !== true ||
        !["filled", "partial"].includes(candidate.candidate_status) ||
        isExplicitlyUnavailable(candidate) || !finiteCoords(candidate.coordinates) ||
        !(candidate.gates?.may_anchor_route === true || candidate.gates?.may_influence_routes === true ||
          isExperimentallyAdmitted(candidate))) continue;
    for (const intent of candidate.covered_preferences || []) covered.add(intent);
    for (const intent of candidate.partial_preferences || []) partial.add(intent);
  }
  return { covered: [...covered], partial: [...partial].filter(intent => !covered.has(intent)) };
}

// Map ONE admitted, source-backed candidate to the engine's sourceCandidate
// (place-candidate draft_place) shape. Trust is reconstructed CONSERVATIVELY:
// these are never curated/human-verified, so the route built from them stays
// honestly low-confidence. Source attribution (provider label/url) is preserved
// from the rich candidate's provenance so provenance survives to the stop.
function toSourceCandidate({
  pick,
  rich,
  coords,
  city,
  role,
  reservoirSelected = false,
  reservoirSupport = false,
  reservoirFrontier = false,
  requestedIntents = null,
  plannerRoles = null,
}) {
  const provenance = (rich && rich.provenance) || {};
  const attribution = Array.isArray(provenance.attribution) ? provenance.attribution : [];
  const firstSource = attribution[0] || {};
  const confidence = (rich && rich.confidence) || pick.confidence || "needs_review";
  const roleCovered = Array.isArray(rich?.covered_preferences) ? [...rich.covered_preferences] : [];
  const assessed = assessedIdentityPreferences(plannerRoles, rich, pick.candidate_id);
  const requested = Array.isArray(requestedIntents) ? [...new Set(requestedIntents)] : null;
  const coveredPreferences = requested
    ? assessed.covered.filter((intent) => requested.includes(intent))
    : assessed.covered;
  const partialPreferences = requested
    ? assessed.partial.filter((intent) => requested.includes(intent))
    : assessed.partial;
  const missingPreferences = requested
    ? requested.filter(
        (intent) => !coveredPreferences.includes(intent) && !partialPreferences.includes(intent),
      )
    : Array.isArray(rich?.missing_preferences)
      ? [...rich.missing_preferences]
      : [];
  const selectedDayHours = normalizeSelectedDayHoursFact(rich?.availability?.selected_day_hours);
  const website = normalizeSourceWebsite(rich?.website);
  const venueMentions = copyReviewedVenueMentions({
    id: pick.candidate_id,
    label: (rich && rich.label) || pick.label || pick.candidate_id,
    lat: coords.lat, lng: coords.lng,
    source_address: rich?.source_address,
    address: rich?.place_details?.address,
  }, provenance.venue_mentions);
  return {
    id: pick.candidate_id,
    city,
    label: (rich && rich.label) || pick.label || pick.candidate_id,
    type: (rich && rich.type) || "place",
    candidate_kind: "draft_place",
    is_structural: false,
    city_pack_owned: rich?.origin === "curated_catalog",
    lat: coords.lat,
    lng: coords.lng,
    area: null,
    // Role semantics remain available to the route engine even when this is a
    // supporting stop. User-facing coverage below is narrowed to what the user
    // actually requested, so a scenic support stop cannot claim to cover
    // "views" in a food-only request.
    tags: roleCovered,
    role: role || null,
    route_roles: role ? [role] : [],
    candidate_status: (rich && rich.candidate_status) || pick.candidate_status || null,
    planner_usable: rich ? rich.planner_usable === true : pick.planner_usable === true,
    origin: (rich && rich.origin) || pick.origin || "external_open",
    covered_preferences: coveredPreferences,
    partial_preferences: partialPreferences,
    missing_preferences: missingPreferences,
    fit_reasons: Array.isArray(rich?.fit_reasons) ? [...rich.fit_reasons] : [],
    lens_reasons: Array.isArray(rich?.lens_reasons) ? [...rich.lens_reasons] : [],
    weather_reasons: Array.isArray(rich?.weather_reasons) ? [...rich.weather_reasons] : [],
    time_reasons: Array.isArray(rich?.time_reasons) ? [...rich.time_reasons] : [],
    also_covers: Array.isArray(rich?.also_covers)
      ? rich.also_covers.map((entry) => ({ ...entry }))
      : [],
    reconciliation: rich?.reconciliation || null,
    ...(website ? { website } : {}),
    ...(rich?.readable_name ? { readable_name: rich.readable_name } : {}),
    ...(rich?.place_details ? { place_details: rich.place_details } : {}),
    ...(rich?.significance ? { significance: rich.significance } : {}),
    ...(Number.isFinite(rich?.table_rank) ? { table_rank: rich.table_rank } : {}),
    ...(rich?.visit_facts ? { visit_facts: rich.visit_facts } : {}),
    ...(Number.isFinite(rich?.food_need_rank) ? { food_need_rank: rich.food_need_rank } : {}),
    ...(selectedDayHours ? { selected_day_hours: selectedDayHours } : {}),
    // Keep the server's remaining-day availability verdict separate from the
    // public selected-day hours fact. Typical role timing cannot override an
    // explicitly requested experience supported by this verdict.
    ...(rich?.availability ? { availability: {
      eligible: rich.availability.eligible === true,
      status: rich.availability.status,
      ...(rich.availability.reason === FEAST_DAY_UNCONFIRMED ? { reason: FEAST_DAY_UNCONFIRMED } : {}),
    } } : {}),
    source: {
      kind: rich?.origin === "curated_catalog" ? "city_catalog" : "open_geo_source",
      label: firstSource.label || provenance.source_family || "open data",
      url: firstSource.url || null,
      // What the source's own category says the place is, where the route
      // type is broader than that (see sourceCategoryOf in role-selector).
      ...(SOURCE_CATEGORIES.has(rich?.source_category) ? { category: rich.source_category } : {}),
    },
    trust: {
      source_tier: provenance.source_tier || "inferred",
      confidence,
      human_verified: provenance.human_verified === true,
      freshness: "unknown",
    },
    confidence,
    freshness: "unknown",
    reservoir_selected: reservoirSelected === true,
    reservoir_support: reservoirSupport === true,
    reservoir_frontier: reservoirFrontier === true,
    chain: rich?.chain === true,
    brand: typeof rich?.brand === "string" ? rich.brand : null,
    local_feel_rank: Number.isFinite(rich?.local_feel_rank) ? rich.local_feel_rank : null,
    operational_viability_rank: Number.isFinite(rich?.operational_viability?.rank)
      ? rich.operational_viability.rank
      : null,
    provenance: {
      why_included: rich?.origin === "curated_catalog" ? "Nearby curated catalog candidate admitted to the shared route engine." : "Source-backed candidate admitted to the agnostic route.",
      provider_id: provenance.provider_id || null,
      attribution,
      corroborated_by_external: provenance.corroborated_by_external === true,
      ...(venueMentions.length ? { venue_mentions: venueMentions } : {}),
      ...(provenance.trusted_source ? { trusted_source: { ...provenance.trusted_source } } : {}),
      weatherTags: [],
    },
  };
}

/**
 * Project a bounded, role-safe candidate reservoir into the route engine.
 * Candidate Combination winners remain the neutral spine. Requested coverage
 * stays reachable before depth so explicit priority can choose another role.
 * Automatic rhythm depth may traverse already admitted requested-role tiers
 * in their existing order, up
 * to six per role and the total reservoir bound. This includes honestly labelled
 * experimental admission; it never upgrades source trust or revives a rejected
 * place. Existing explicit pins keep their admitted identities. Support roles
 * and legacy distance requests retain their smaller depth.
 */
// The rhythm reservoir's bounds: places in all, and places of one role.
const RHYTHM_RESERVOIR_LIMIT = 12;
// One for the day, and one to change it for.
const NIGHT_MARKETS_OFFERED = 2;
const RHYTHM_DEPTH_PER_ROLE = 6;

function mapPlannerReservoirToSourceCandidates({
  selected = [],
  plannerRoles = null,
  city = AGNOSTIC_ENGINE_CITY_KEY,
  dayRhythm = null,
  limit = dayRhythm ? RHYTHM_RESERVOIR_LIMIT : 8,
  perRole = 2,
  walkingKmTarget = null,
  includeCapacityFrontier = true,
  pinnedIds = [],
  retainedIds = [],
} = {}) {
  const richIndex = buildRichCandidateIndex(plannerRoles);
  const selectedPicks = Array.isArray(selected) ? selected : [];
  const requestedIntents = Array.isArray(plannerRoles?.requested_preferences)
    ? plannerRoles.requested_preferences
    : null;
  const out = mapAdmittedSelectionToSourceCandidates({
    selected: selectedPicks,
    plannerRoles,
    city,
    requestedIntents,
  }).map(
    (candidate) => ({ ...candidate, reservoir_selected: true }),
  );
  const seen = new Set(out.map((candidate) => candidate.id));

  // A pinned candidate must reach the engine even when role selection did not
  // choose it: an explicit "keep this" is a stronger signal than the ranking
  // that left it out. It is still drawn ONLY from the gated role reservoir, so
  // pinning can never introduce a place or revive one the gates rejected — and
  // a pin nowhere in that reservoir simply finds nothing and is reported
  // unhonoured by the caller.
  const selectionIds = [...new Set([...(Array.isArray(pinnedIds) ? pinnedIds : []),
    ...(Array.isArray(retainedIds) ? retainedIds : [])])];
  const pins = new Set(selectionIds);
  if (pins.size > 0) {
    // The private selector verdict includes assessments below every role cut.
    // Standalone callers judge their supplied assessed universe instead.
    const admittedIds = Array.isArray(plannerRoles?.commitment_admissible_ids)
      ? new Set(plannerRoles.commitment_admissible_ids.map(String))
      : new Set([...explicitAdmissionByIdentity(plannerRoles?.roles)]
        .filter(([, allowed]) => allowed).map(([id]) => id));
    for (const roleEntry of Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : []) {
      const role = roleEntry?.role;
      if (!role) continue;
      // Relative best-tier selection is for automatic choices. An explicit
      // pin/retained identity must pass the same individual admission and
      // availability gates, not disappear merely because another place now
      // ranks better. Only already-gated candidates in this role are inspected.
      for (const rich of Array.isArray(roleEntry.candidates) ? roleEntry.candidates : []) {
        const id = rich?.candidate_id;
        if (!id || !pins.has(String(id)) || seen.has(id)) continue;
        if (!admittedIds.has(String(id)) || !isIndividuallyAdmitted(rich)) continue;
        // Pins can use explicit experimental admission. Modern requested-role
        // rhythm depth below can also use these admitted places, in tier order;
        // support/legacy depth remains stricter. Every path preserves the
        // lower-trust label and can only reach candidates the shared pool admits.
        const coords = finiteCoords(rich.coordinates);
        if (!coords) continue;
        seen.add(id);
        out.push(
          toSourceCandidate({
        plannerRoles,
            pick: { role, candidate_id: id, coordinates: coords },
            rich: richIndex.get(`${role}::${id}`) || rich,
            coords,
            city,
            role,
            requestedIntents,
          }),
        );
      }
    }
  }

  const selectedRoles = new Set(selectedPicks.map((pick) => pick?.role).filter(Boolean));
  const boundedLimit = Math.max(out.length, Math.min(12, Math.max(1, Math.trunc(Number(limit) || 8))));
  const requested = normalizeUserIntents(requestedIntents || []).intents;
  const requestedIntentCount = requested.length;
  const rhythmDepth = Boolean(dayRhythm);
  const variedActivities = requestedIntentCount > 1;
  // Preserve safe requested-interest depth independently of preference count.
  // The engine's rhythm/time budget chooses the actual day, not this reservoir.
  // Requested-role depth may use the same honestly labelled, source-backed
  // admission as an explicit Add. Source confidence must not erase rhythm.
  const boundedPerRole = rhythmDepth ? RHYTHM_DEPTH_PER_ROLE : Math.min(3, Math.max(1, Math.trunc(Number(perRole) || 2)));

  // Combination has only six target-role slots. Its fixed role order must not
  // erase a requested interest before the engine sees explicit priority. Offer
  // missing exact coverage BEFORE selected-role depth consumes the bound. This
  // is choice, not a per-interest stop quota: the chooser still publishes at
  // most six, using actual fit masks, and neutral requests retain their spine.
  // Only the existing gate-passing support tier is advanced; experimental
  // support keeps its stricter deferred admission below.
  let gatePassingSupportCount = 0;
  if (rhythmDepth) {
    const covered = new Set(out.flatMap(candidate => preferenceFit(candidate).coveredPreferences));
    for (const roleEntry of Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : []) {
      if (out.length >= boundedLimit) break;
      if (!roleEntry?.requested || selectedRoles.has(roleEntry.role) ||
          !["anchor", "stop"].includes(roleEntry.slot)) continue;
      const rich = plannerUsableOptionsForRole(roleEntry).find(candidate =>
        candidate?.candidate_id && !seen.has(candidate.candidate_id) &&
        !isExperimentallyAdmitted(candidate) && finiteCoords(candidate.coordinates) &&
        preferenceFit(candidate).coveredPreferences.some(intent =>
          requested.includes(intent) && !covered.has(intent)));
      if (!rich) continue;
      seen.add(rich.candidate_id);
      gatePassingSupportCount += 1;
      out.push(toSourceCandidate({
        plannerRoles,
        pick: { role: roleEntry.role, candidate_id: rich.candidate_id, coordinates: rich.coordinates },
        rich: richIndex.get(`${roleEntry.role}::${rich.candidate_id}`) || rich,
        coords: finiteCoords(rich.coordinates), city, role: roleEntry.role,
        reservoirSupport: true, requestedIntents,
      }));
      for (const intent of preferenceFit(rich).coveredPreferences) covered.add(intent);
    }
  }

  const depthStates = (Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : [])
    .filter(entry => entry?.role && selectedRoles.has(entry.role))
    .map(roleEntry => ({
      role: roleEntry.role,
      count: 1,
      // A day has one evening: more night markets than it can use would only
      // take the room of its sights and tables.
      most: variedActivities && roleEntry.role === "evening_market_option" ? Math.min(boundedPerRole, NIGHT_MARKETS_OFFERED) : boundedPerRole,
      options: (rhythmDepth && roleEntry.requested
        ? requestedRhythmDepthOptions(roleEntry)
        : plannerUsableOptionsForRole(roleEntry).filter(rich => !isExperimentallyAdmitted(rich)))
        .filter(rich => rich?.candidate_id && !seen.has(rich.candidate_id) && finiteCoords(rich.coordinates)),
    }));
  // Round-robin only for modern rhythm requests: an early role cannot consume
  // the entire reservoir before the chooser even sees the other requested depth.
  for (let round = 1; round < boundedPerRole && out.length < boundedLimit; round += 1) {
    for (const state of depthStates) {
      while (state.options.length && state.count < state.most && out.length < boundedLimit) {
        const variedIndex = variedActivities
          ? state.options.findIndex(rich => sameActivityDepthTier(rich, state.options[0]) &&
            rich.type && !out.some(candidate => candidate.type === rich.type)) : -1;
        const [rich] = state.options.splice(variedIndex < 0 ? 0 : variedIndex, 1);
        const id = rich.candidate_id;
        if (seen.has(id)) continue;
        seen.add(id);
        state.count += 1;
        out.push(toSourceCandidate({
        plannerRoles,
          pick: { role: state.role, candidate_id: id, coordinates: rich.coordinates },
          rich: richIndex.get(`${state.role}::${id}`) || rich,
          coords: finiteCoords(rich.coordinates), city, role: state.role, requestedIntents,
        }));
        if (rhythmDepth) break;
      }
    }
  }

  // Additional roles may add depth only within the requested intent union.
  // Unrequested interests are not automatic day filler. With no preferences,
  // the existing diverse-day behaviour remains available.
  const supportRoles = (Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : []).filter(
    (roleEntry) =>
      roleEntry &&
      !selectedRoles.has(roleEntry.role) &&
      (roleEntry.slot === "anchor" || roleEntry.slot === "stop"),
  );
  const deferredExperimentalSupport = [];
  for (const roleEntry of supportRoles) {
    if (out.length >= boundedLimit) break;
    const role = roleEntry.role;
    const options = plannerUsableOptionsForRole(roleEntry)
      .filter((candidate) => matchesPreferenceFocus(candidate, requestedIntents, selectionIds));
    const rich = options.find(
      (candidate) =>
        candidate?.candidate_id &&
        !seen.has(candidate.candidate_id) &&
        !isExperimentallyAdmitted(candidate),
    );
    if (!rich) {
      const admitted = options.find(
        (candidate) =>
          candidate?.candidate_id &&
          !seen.has(candidate.candidate_id) &&
          isExperimentallyAdmitted(candidate),
      );
      if (admitted) deferredExperimentalSupport.push({ role, rich: admitted });
      continue;
    }
    const coords = finiteCoords(rich.coordinates);
    if (!coords) continue;
    seen.add(rich.candidate_id);
    gatePassingSupportCount += 1;
    out.push(
      toSourceCandidate({
        plannerRoles,
        pick: { role, candidate_id: rich.candidate_id, coordinates: coords },
        rich: richIndex.get(`${role}::${rich.candidate_id}`) || rich,
        coords,
        city,
        role,
        reservoirSupport: true,
        requestedIntents,
      }),
    );
  }

  // Experimental admission remains available for a role the user explicitly
  // requested. For unrequested day breadth it is only a bounded bridge: all
  // shared-gate support is admitted first, and at most one lower-trust option
  // may extend an already supported spine. This keeps a useful three-stop thin
  // day possible without padding it with several uncorroborated places.
  if (gatePassingSupportCount > 0 && out.length < boundedLimit) {
    const deferred = chooseSupportBridge(
      deferredExperimentalSupport.filter(
        ({ rich }) => rich?.candidate_id && !seen.has(rich.candidate_id) && finiteCoords(rich.coordinates),
      ),
      out,
    );
    if (deferred) {
      const coords = finiteCoords(deferred.rich.coordinates);
      seen.add(deferred.rich.candidate_id);
      out.push(
        toSourceCandidate({
        plannerRoles,
          pick: {
            role: deferred.role,
            candidate_id: deferred.rich.candidate_id,
            coordinates: coords,
          },
          rich: richIndex.get(`${deferred.role}::${deferred.rich.candidate_id}`) || deferred.rich,
          coords,
          city,
          role: deferred.role,
          reservoirSupport: true,
          requestedIntents,
        }),
      );
    }
  }

  const focused = out.filter((candidate) => matchesPreferenceFocus(candidate, requestedIntents, selectionIds));
  out.splice(0, out.length, ...focused);
  seen.clear();
  for (const candidate of out) seen.add(candidate.id);

  // A single requested intent must not be structurally unable to form a day
  // from single-source supply while two intents can: a two-intent day already
  // publishes one experimentally admitted place per requested role, two in
  // all. When nothing else joined a one-place requested spine, that same role
  // may add its next planner-usable place — one, under the same shared gates,
  // availability and local-feel/operational tiers the combination used. The
  // spine never grows beyond two experimental places this way, and any lower
  // trust stays labelled on the stop and capped in readiness.
  if (out.length === 1 && selectedPicks.some((pick) => pick.candidate_id === out[0].id)) {
    appendSecondSpinePlace({ out, seen, spine: selectedPicks.find((pick) => pick.candidate_id === out[0].id), plannerRoles, richIndex, city, requestedIntents });
  }

  if (includeCapacityFrontier) {
    appendWalkingCapacityFrontier({
      out,
      seen,
      plannerRoles,
      richIndex,
      city,
      requestedIntents,
      boundedLimit,
      walkingKmTarget,
    });
  }

  return out.filter((candidate) => matchesPreferenceFocus(candidate, requestedIntents, selectionIds));
}

/**
 * Reserve for the same-role rescue (orderBalancedDay). The reservoir above
 * gives a role the day did not ask for no depth from experimentally admitted
 * places, so a day built from single-source supply can reach the engine with
 * only the combination's picks. When one of them opens later than the day
 * gets there, the rescue then has nothing to swap in, although the role
 * selector already admitted a known-open place of the same role and tier.
 *
 * This hands such places to the rescue, and to nothing else: the engine keeps
 * them out of the pool it selects from (route-engine.js), so a reserve place
 * can only take an unresolved later opening's slot, never join a day.
 *
 * Bounded and gated like the reservoir itself, never wider:
 * - only rhythm requests, whose reservoir bounds are 12 places and 6 per role,
 *   counted together with the supplied candidates;
 * - only roles the supplied day already holds;
 * - only the role's best planner-usable tier (plannerUsableOptionsForRole,
 *   the tier the combination picked from: same trust and rank tier), and only
 *   places individually admitted, as a pin must be;
 * - only places whose own known hours are open in what is left of the day
 *   (unknown hours are never an alternative), which time anchoring would
 *   keep in any band;
 * - the same preference focus as the reservoir.
 * No source call, radius, retry or later expansion; a place a gate rejected
 * is not in the role selector's tier and never becomes reserve.
 */
function mapSameRoleReserve({
  sourceCandidates = [],
  plannerRoles = null,
  city = AGNOSTIC_ENGINE_CITY_KEY,
  dayRhythm = null,
  pinnedIds = [],
  retainedIds = [],
} = {}) {
  if (!dayRhythm) return [];
  const supplied = Array.isArray(sourceCandidates) ? sourceCandidates.filter(Boolean) : [];
  let room = RHYTHM_RESERVOIR_LIMIT - supplied.length;
  if (room <= 0) return [];
  const perRole = new Map();
  for (const candidate of supplied) {
    if (candidate.role) perRole.set(candidate.role, (perRole.get(candidate.role) || 0) + 1);
  }
  const seen = new Set(supplied.map((candidate) => String(candidate.id)));
  const admittedIds = Array.isArray(plannerRoles?.commitment_admissible_ids)
    ? new Set(plannerRoles.commitment_admissible_ids.map(String))
    : null;
  const requestedIntents = Array.isArray(plannerRoles?.requested_preferences)
    ? plannerRoles.requested_preferences
    : null;
  const selectionIds = [...(Array.isArray(pinnedIds) ? pinnedIds : []), ...(Array.isArray(retainedIds) ? retainedIds : [])];
  const richIndex = buildRichCandidateIndex(plannerRoles);
  // On a feast day the ordinary hours are the best there is for any place.
  const knownOpenInWindow = (rich) => rich?.availability?.eligible === true &&
    ((rich.availability.status === "available_in_window" && rich.availability.selected_day_hours?.status === "known") ||
      rich.availability.reason === FEAST_DAY_UNCONFIRMED);
  const reserve = [];
  for (const roleEntry of Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : []) {
    const role = roleEntry?.role;
    if (!role || !perRole.has(role)) continue;
    for (const rich of plannerUsableOptionsForRole(roleEntry)) {
      if (room <= 0 || perRole.get(role) >= RHYTHM_DEPTH_PER_ROLE) break;
      const id = rich?.candidate_id;
      const coords = finiteCoords(rich?.coordinates);
      if (!id || !coords || seen.has(String(id)) || !knownOpenInWindow(rich)) continue;
      if (!isIndividuallyAdmitted(rich) || (admittedIds && !admittedIds.has(String(id)))) continue;
      const mapped = toSourceCandidate({
        plannerRoles,
        pick: { role, candidate_id: id, coordinates: coords },
        rich: richIndex.get(`${role}::${id}`) || rich,
        coords, city, role, requestedIntents,
      });
      if (!matchesPreferenceFocus(mapped, requestedIntents, selectionIds)) continue;
      seen.add(String(id));
      perRole.set(role, perRole.get(role) + 1);
      room -= 1;
      reserve.push({ ...mapped, reservoir_reserve: true });
    }
  }
  return reserve;
}

/**
 * Cafés the reservoir left out, for a day that has to give up a table.
 *
 * A café nobody asked for is no filler, so the reservoir leaves it out when only
 * places to eat were found. Such a day holds a lunch and a dinner at most
 * (mealBudget in day-composition-policy.js), and a breakfast or a coffee is part
 * of what a person eats. The best few are offered there and nowhere else:
 * individually admitted, as a pin must be, in the role's own order, under the
 * same preference focus and with the same labelled trust. No source call.
 */
const CAFE_RESERVE = 3;
function mapCafeReserve({ sourceCandidates = [], plannerRoles = null, city = AGNOSTIC_ENGINE_CITY_KEY, dayRhythm = null } = {}) {
  const requestedIntents = Array.isArray(plannerRoles?.requested_preferences) ? plannerRoles.requested_preferences : null;
  if (!dayRhythm || !normalizeUserIntents(requestedIntents || []).intents.includes("food")) return [];
  const seen = new Set((Array.isArray(sourceCandidates) ? sourceCandidates : []).filter(Boolean).map((candidate) => String(candidate.id)));
  const richIndex = buildRichCandidateIndex(plannerRoles);
  const reserve = [];
  for (const roleEntry of Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : []) {
    for (const rich of Array.isArray(roleEntry?.candidates) ? roleEntry.candidates : []) {
      if (reserve.length >= CAFE_RESERVE) return reserve;
      const id = rich?.candidate_id;
      const coords = finiteCoords(rich?.coordinates);
      if (!id || !coords || seen.has(String(id)) || !isCafe(rich) || !isIndividuallyAdmitted(rich)) continue;
      const mapped = toSourceCandidate({
        plannerRoles,
        pick: { role: roleEntry.role, candidate_id: id, coordinates: coords },
        rich: richIndex.get(`${roleEntry.role}::${id}`) || rich,
        coords, city, role: roleEntry.role, requestedIntents,
      });
      // Its own role judged it as a coffee. What it is to this request is read
      // from the same vocabulary: part of Food, never a table.
      const partial = [...new Set([...mapped.partial_preferences, ...requestedIntents.filter((intent) =>
        !mapped.covered_preferences.includes(intent) && matchCandidateToIntent(rich, intent).level === "weak")])];
      const cafe = { ...mapped, partial_preferences: partial, reservoir_reserve: true,
        missing_preferences: mapped.missing_preferences.filter((intent) => !partial.includes(intent)) };
      if (!matchesPreferenceFocus(cafe, requestedIntents)) continue;
      seen.add(String(id));
      reserve.push(cafe);
    }
  }
  return reserve;
}

/**
 * Night markets for the dinner of a day that asked for food (evening-market.js):
 * individually admitted, as a pin must be, and known to be open that evening, by
 * their own hours or by the weekday in their name. A day that asked for markets
 * has them among its ordinary candidates, and so has one that already holds one.
 */
function mapEveningMarketReserve({ sourceCandidates = [], plannerRoles = null, city = AGNOSTIC_ENGINE_CITY_KEY, dayRhythm = null } = {}) {
  const requestedIntents = Array.isArray(plannerRoles?.requested_preferences) ? plannerRoles.requested_preferences : [];
  const entry = (Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : []).find(({ role }) => role === "evening_market_option");
  if (!dayRhythm || !entry || entry.requested || !normalizeUserIntents(requestedIntents).intents.includes("food") ||
      (Array.isArray(sourceCandidates) ? sourceCandidates : []).some(isNightMarket)) return [];
  return entry.candidates.filter((rich) => isIndividuallyAdmitted(rich) && finiteCoords(rich.coordinates) &&
    (rich.availability?.status === "available_in_window" || (!rich.availability && weekdaysInName([rich.label]))))
    .map((rich) => toSourceCandidate({
      plannerRoles,
      pick: { role: entry.role, candidate_id: rich.candidate_id, coordinates: rich.coordinates },
      rich, coords: finiteCoords(rich.coordinates), city, role: entry.role, requestedIntents,
    }));
}

// Interests whose places are a short pause in a day (a coffee, a drink), not
// a visit that carries part of it. The classification follows each place's
// own source-mapped type through preferenceFit; it says nothing about quality.
const PAUSE_PREFERENCES = new Set(["coffee", "bars"]);

// The single lower-trust bridge (#395) used to go to the first role in fixed
// role order, so a coffee stop always won over an open museum, gallery or
// green walk that the day lacked. With whole-disc supply nearly every young
// place is lower trust, so that order decided most mixed days. The bridge is
// still one place, drawn from the same gated, focus-filtered options; only
// the choice between them changes: a place that adds an interest the day does
// not cover yet comes first, then a visit before a pause, then a place whose
// known hours cover the window before one with unknown hours. Unknown hours
// are never treated as closed. Ties keep the original role order.
function chooseSupportBridge(deferred, out) {
  if (!deferred.length) return null;
  const covered = new Set(out.flatMap(candidate => preferenceFit(candidate).coveredPreferences));
  const key = ({ rich }) => {
    const interests = preferenceFit(rich).coveredPreferences;
    return [
      interests.some(intent => !covered.has(intent)) ? 1 : 0,
      interests.length && interests.every(intent => PAUSE_PREFERENCES.has(intent)) ? 0 : 1,
      rich?.availability?.status === "available_in_window" ? 1 : 0,
    ];
  };
  const better = (left, right) => {
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return left[index] > right[index];
    }
    return false;
  };
  let best = deferred[0];
  let bestKey = key(best);
  for (const entry of deferred.slice(1)) {
    const entryKey = key(entry);
    if (better(entryKey, bestKey)) {
      best = entry;
      bestKey = entryKey;
    }
  }
  return best;
}

// A full requested-interest day needs depth, not one winner from its best
// evidence tier. Exhaust each existing usable tier in priority order, then
// offer the next tier with its original confidence/admission intact. Only the
// already admitted role universe is consulted; no source fetch or trust change.
function requestedRhythmDepthOptions(roleEntry) {
  let remaining = [...(roleEntry.candidates || [])];
  const out = [];
  while (remaining.length) {
    const tier = plannerUsableOptionsForRole({ ...roleEntry, candidates: remaining });
    if (!tier.length) break;
    out.push(...tier);
    const selected = new Set(tier);
    remaining = remaining.filter(candidate => !selected.has(candidate));
  }
  return out;
}

function sameActivityDepthTier(candidate, reference) {
  const coverage = values => JSON.stringify([...new Set(normalizeUserIntents(values || []).intents)].sort());
  return isExperimentallyAdmitted(candidate) === isExperimentallyAdmitted(reference) &&
    candidate.operational_viability?.rank === reference.operational_viability?.rank &&
    candidate.local_feel_rank === reference.local_feel_rank &&
    (candidate.significance_rank || 0) === (reference.significance_rank || 0) &&
    (candidate.table_rank === EVERYDAY_RANK) === (reference.table_rank === EVERYDAY_RANK) &&
    candidate.food_need_rank === reference.food_need_rank &&
    candidate.candidate_status === reference.candidate_status &&
    candidate.confidence === reference.confidence && candidate.origin === reference.origin &&
    candidate.provenance?.source_tier === reference.provenance?.source_tier &&
    candidate.provenance?.human_verified === reference.provenance?.human_verified &&
    coverage(candidate.covered_preferences) === coverage(reference.covered_preferences) &&
    coverage(candidate.partial_preferences) === coverage(reference.partial_preferences);
}

function appendSecondSpinePlace({ out, seen, spine, plannerRoles, richIndex, city, requestedIntents }) {
  const role = spine?.role;
  const roleEntry = (Array.isArray(plannerRoles?.roles) ? plannerRoles.roles : [])
    .find((entry) => entry?.role === role);
  if (!role || !roleEntry) return;
  // Excluding the places already in the reservoir lets the shared trust-tier
  // primitive offer the role's next option, including an experimentally
  // admitted one once no other gate-passing option remains.
  const remaining = {
    ...roleEntry,
    candidates: (Array.isArray(roleEntry.candidates) ? roleEntry.candidates : [])
      .filter((candidate) => candidate?.candidate_id && !seen.has(candidate.candidate_id)),
  };
  const rich = plannerUsableOptionsForRole(remaining).find((candidate) => finiteCoords(candidate.coordinates));
  if (!rich) return;
  const coords = finiteCoords(rich.coordinates);
  seen.add(rich.candidate_id);
  out.push(
    toSourceCandidate({
      plannerRoles,
      pick: { role, candidate_id: rich.candidate_id, coordinates: coords },
      rich: richIndex.get(`${role}::${rich.candidate_id}`) || rich,
      coords,
      city,
      role,
      requestedIntents,
    }),
  );
}

// The role selector is the single owner of capacity-frontier choice because it
// can see every already-gated role entry before public top-N truncation. This
// adapter only projects that explicit trusted frontier into engine candidates;
// it never derives a second, potentially divergent frontier from role lists.
function appendWalkingCapacityFrontier({
  out,
  seen,
  plannerRoles,
  richIndex,
  city,
  requestedIntents,
  boundedLimit,
  walkingKmTarget,
}) {
  const band = resolveAgnosticWalkingTargetBand(walkingKmTarget);
  if (!band || out.length >= boundedLimit) return;
  let added = 0;
  const frontier = Array.isArray(plannerRoles?.capacity_frontier_candidates)
    ? plannerRoles.capacity_frontier_candidates
    : [];
  for (const rich of frontier) {
    if (out.length >= boundedLimit || added >= MAX_CAPACITY_FRONTIER_CANDIDATES) break;
    const id = rich?.candidate_id;
    const coords = finiteCoords(rich?.coordinates);
    const role = rich?.role;
    if (
      !id || !coords || !role || seen.has(id) ||
      !matchesPreferenceFocus(rich, requestedIntents) ||
      isExperimentallyAdmitted(rich) || isExplicitlyUnavailable(rich) || rich.chain === true
    ) continue;
    seen.add(id);
    added += 1;
    out.push(
      toSourceCandidate({
        plannerRoles,
        pick: {
          role,
          candidate_id: id,
          coordinates: coords,
        },
        rich: richIndex.get(`${role}::${id}`) || rich,
        coords,
        city,
        role,
        reservoirSupport: true,
        reservoirFrontier: true,
        requestedIntents,
      }),
    );
  }
}

/**
 * Join the selected role-combination back to the rich planner-role candidates
 * and project the result into engine `sourceCandidates`. Only candidates with
 * finite coordinates survive (a stop must have a location); duplicates by id are
 * collapsed. Pure / side-effect free.
 *
 * @param {object} params
 * @param {Array<object>} params.selected     candidateCombination.selected[]
 * @param {object} params.plannerRoles         selectPlannerRoleCandidates() result
 * @param {string} [params.city]               cityConfig.key the candidates bind to
 * @returns {Array<object>} sourceCandidate[]
 */
function mapAdmittedSelectionToSourceCandidates({
  selected = [],
  plannerRoles = null,
  city = AGNOSTIC_ENGINE_CITY_KEY,
  requestedIntents = null,
} = {}) {
  const index = buildRichCandidateIndex(plannerRoles);
  const out = [];
  const seen = new Set();
  for (const pick of Array.isArray(selected) ? selected : []) {
    const id = pick && pick.candidate_id;
    if (!id || seen.has(id)) continue;
    const role = pick.role || null;
    const rich = (role && index.get(`${role}::${id}`)) || index.get(`*::${id}`) || null;
    // Availability is computed from trusted server time/opening-hours facts.
    // Do not let a stale pre-combination selection reintroduce a candidate
    // which the shared role reservoir now knows is closed for the day window.
    if (isExplicitlyUnavailable(rich)) continue;
    const coords = finiteCoords(pick.coordinates) || (rich && finiteCoords(rich.coordinates));
    if (!coords) continue; // no geo → cannot honestly be a stop
    seen.add(id);
    out.push(toSourceCandidate({ pick, rich, coords, city, role, requestedIntents, plannerRoles }));
  }
  return out;
}

// A two-place trial still goes through the normal editor and walking gates.
// Straight-line distance only prioritizes the single alternative to measure.
function shorterSwapCandidates({ candidates, plannerRoles, dayEdit, previousId, available, anchored }) {
  const kept = candidates.find(item => item.id === dayEdit.retained_candidate_ids[0]);
  const previous = candidates.find(item => item.id === previousId);
  const intent = normalizeUserIntents([dayEdit.replacement_preference]).intents[0];
  if (!kept || !previous || !intent) return null;
  const pool = new Map(candidates.map(item => [item.id, item]));
  // A time-anchored pool has already been trimmed. Never reintroduce a place
  // that was outside the retained band.
  if (!anchored) for (const rich of plannerRoles.walking_swap_candidates || []) {
    if (pool.has(rich.candidate_id) || !finiteCoords(rich.coordinates) || !isIndividuallyAdmitted(rich) ||
        !(rich.gates?.may_anchor_route || rich.gates?.may_influence_routes || isExperimentallyAdmitted(rich))) continue;
    pool.set(rich.candidate_id, toSourceCandidate({ plannerRoles, rich, pick: rich,
      coords: rich.coordinates, city: kept.city, role: rich.role, requestedIntents: plannerRoles.requested_preferences }));
  }
  const excluded = new Set([kept.id, previousId, dayEdit.candidate_id, ...dayEdit.removed_candidate_ids]);
  const exact = preferenceFit(previous).coveredPreferences.includes(intent);
  const eligible = [...pool.values()].filter(item => {
    if (excluded.has(item.id) || item.label === kept.label || (previous.city_pack_owned && !item.city_pack_owned) ||
        (previous.candidate_status === 'filled' && item.candidate_status !== 'filled') ||
        candidateTrustRank(item) < candidateTrustRank(previous) ||
        (item.food_need_rank ?? 1) > (previous.food_need_rank ?? 1) ||
        usualStayOf(kept.type) + usualStayOf(item.type) > available) return false;
    const fit = preferenceFit(item);
    return fit.coveredPreferences.includes(intent) || (!exact && fit.partialPreferences.includes(intent));
  });
  const [next] = eligible.sort((a, b) => distanceKm(kept, a) - distanceKm(kept, b));
  return next ? [kept, next] : null;
}

// At most three one-for-one alternatives, with the same reservoir size. This
// does not relax role-depth gates or change the published commitment contract.
function buildWalkingFitReservoirs({sourceCandidates, plannerRoles, origin, walkingKmTarget}) {
  const { comparableRoleReplacement, proposalCost, MAX_WALKING_FIT_TRIALS, MAX_WALKING_FIT_RESERVOIR } = require('./walking-fit-selection');
  const band = resolveAgnosticWalkingTargetBand(walkingKmTarget);
  if (!band || sourceCandidates.length < 2 || sourceCandidates.length > MAX_WALKING_FIT_RESERVOIR) return [];
  const richIndex = buildRichCandidateIndex(plannerRoles);
  const ids = new Set(sourceCandidates.map(c => c.id));
  const options = [];
  for (const base of sourceCandidates.filter(c => c.reservoir_selected || c.reservoir_support)) {
    const rich = richIndex.get(`${base.role}::${base.id}`);
    for (const next of plannerRoles?.walking_fit_candidates || []) {
      if (next.role !== base.role || ids.has(next.candidate_id) || !finiteCoords(next.coordinates) ||
          !comparableRoleReplacement(rich,next)) continue;
      const replacement = toSourceCandidate({plannerRoles,pick:{candidate_id:next.candidate_id},rich:next,
        coords:next.coordinates,city:base.city,role:base.role,
        reservoirSelected:base.reservoir_selected === true,reservoirSupport:base.reservoir_support === true,
        requestedIntents:plannerRoles.requested_preferences});
      options.push({cost:proposalCost(next.coordinates,origin,band),key:`${base.id}:${next.candidate_id}`,
        records:sourceCandidates.map(c => c.id === base.id ? replacement : c)});
    }
  }
  return options.sort((a,b)=>a.cost-b.cost || a.key.localeCompare(b.key))
    .slice(0,MAX_WALKING_FIT_TRIALS).map(option=>option.records);
}

module.exports = {
  AGNOSTIC_ENGINE_CITY_KEY,
  buildAgnosticEngineCityConfig,
  mapSameRoleReserve,
  mapCafeReserve,
  mapEveningMarketReserve,
  buildAgnosticNoopServices,
  mapAdmittedSelectionToSourceCandidates,
  mapPlannerReservoirToSourceCandidates,
  buildWalkingFitReservoirs,
  shorterSwapCandidates,
};
