/**
 * Planner role selector v0.
 *
 * Helper-only bridge from the Candidate Intelligence Spine to future Planner /
 * Your Day composition. It does NOT sequence routes or change public Planner
 * output; it returns role-safe candidate reservoirs with trust/why metadata.
 */

const {
  buildEligibleCandidatePool,
  candidateOrigin,
  candidateProvenance,
  operationalViabilityRank,
  rankEligible,
} = require("../candidates/candidate-pool");
const { plannerUsableOptionsForRole } = require("./candidate-combination");
const { explicitAdmissionByIdentity } = require("./explicit-selection-admission");
const { createMealOrderPolicy } = require('./meal-ordering');
const { retainWalkingFitAlternatives } = require("./walking-fit-selection");
const { scoreCandidateFit } = require("../candidates/fit-scorer");
const { STABLE_PLACE_INTEREST_ROLES, exactInterestRepresentatives } = require("../candidates/intent-vocabulary");
const { calibrateSource } = require("../candidates/source-calibration");
const { normalizeWalkingTargetBand } = require("../place-candidates/day-capacity");
const { normalizeSourceWebsite } = require("../lib/source-website");
const { normalizeSignificance, significanceRank } = require("../place-candidates/place-significance");
const { tableRank, EVERYDAY_RANK } = require("../place-candidates/table-character");
const { normalizeVisitFacts, foodNeedRank } = require("../place-candidates/visit-facts");
const {
  distanceKm,
  sanitizeCandidateReachPolicy,
} = require("./candidate-reach-policy");
const { areaFirst } = require("./named-area");
const { NIGHT_MARKET_TYPE, heldThatEvening, isNightMarket } = require("../place-candidates/night-market");

const EVENING_MARKET_ROLE = "evening_market_option";

const ROLE_SPEC = Object.freeze({
  scenic_anchor: { intents: ["scenic"], slot: "anchor", gate: "may_anchor_route", primaryTypes: ["viewpoint", "lookout", "overlook"] },
  food_anchor: { intents: ["food"], slot: "anchor", gate: "may_anchor_route", primaryTypes: ["restaurant"] },
  coffee_fika_stop: { intents: ["coffee"], slot: "stop", gate: "may_influence_routes", primaryTypes: ["cafe"] },
  evening_bar_option: { intents: ["bars"], slot: "option", gate: "may_influence_routes", primaryTypes: ["bar"] },
  swimming_coast_option: { intents: ["swimming"], slot: "option", gate: "may_influence_routes", primaryTypes: ["beach"] },
  vintage_second_hand_option: { intents: ["second_hand"], slot: "option", gate: "may_influence_routes", primaryTypes: ["vintage-shop"] },
});

// #277/#278 — roles that exist ONLY in the flag-gated agnostic route-output
// experiment (activated by the same experimentalAdmitCandidate seam as #270/#272).
// The `museums` and `markets` intents + matching loader types already existed;
// without route roles those requested preferences were silently dropped. Kept OUT
// of the shared ROLE_SPEC so citypack/default planner-role enumeration (and its
// inspect sidecars) are byte-identical.
const EXPERIMENT_ROLE_SPEC = Object.freeze({
  culture_stop: { intents: ["museums"], slot: "stop", gate: "may_influence_routes", primaryTypes: ["museum", "gallery"] },
  market_stop: { intents: ["markets"], slot: "stop", gate: "may_influence_routes", primaryTypes: ["market", "event_market"] },
  green_walk_stop: { intents: ["green"], slot: "stop", gate: "may_influence_routes", primaryTypes: ["park", "garden", "promenade"] },
  // A night market is an evening of its own. It never competes with the
  // restaurants for the day's tables, nor with a market by day; the evening
  // makes room for it (planner/evening-market.js). The role exists only where
  // there is one, or when one was asked for.
  [EVENING_MARKET_ROLE]: { intents: ["night_markets", "marketplaces", "markets"], serves: ["food", "bars"], slot: "option", gate: "may_influence_routes",
    primaryTypes: [NIGHT_MARKET_TYPE] },
});

// Roles where a place people travel to see is the better answer. Food, coffee,
// bars and second hand stay local: a much-written-about restaurant is not a
// reason to eat there. One carrying sight, the rest of the day from around it.
const SIGHT_ROLES = new Set(["scenic_anchor", "culture_stop", "market_stop", "green_walk_stop", EVENING_MARKET_ROLE]);

// #272 — generic local-feel preference (agnostic experiment only). Within a
// status bucket, external candidates order by: non-chain primary-type (0),
// non-chain secondary (1), chain primary (2), chain secondary (3). The chain
// signal is the OSM brand tag carried by the loader — never name matching.
// Chains are demoted, NEVER banned: they remain valid sparse fallbacks.
// Non-external candidates always rank 0, so curated/citypack flows and any
// path without the experiment seam are byte-identical.
function localFeelRank(spec, candidate) {
  if (candidate.candidate_origin !== "external_open") return 0;
  const chain = candidate.chain === true;
  const primary = Array.isArray(spec.primaryTypes) && spec.primaryTypes.includes(String(candidate.type || "").toLowerCase());
  if (!chain && primary) return 0;
  if (!chain && !primary) return 1;
  if (chain && primary) return 2;
  return 3;
}

function localFeelReasons(spec, candidate) {
  if (candidate.candidate_origin !== "external_open") return [];
  const reasons = [];
  if (candidate.chain === true) reasons.push("chain_candidate");
  if (Array.isArray(spec.primaryTypes) && !spec.primaryTypes.includes(String(candidate.type || "").toLowerCase())) {
    reasons.push("secondary_type_for_role");
  }
  return reasons;
}

const ROLE_ORDER = Object.freeze(Object.keys(ROLE_SPEC));
const STATUS_RANK = Object.freeze({ missing: 0, fallback: 1, partial: 2, filled: 3 });
const DEFAULT_LIMIT_PER_ROLE = 3;
const MAX_LIMIT_PER_ROLE = 6;
// Once the trusted reservoir can cover several different planner roles with
// non-chain places, a chain-only role is no longer a genuine sparse-context
// fallback. Keep it inspectable, but do not auto-compose it into the day.
const LOCAL_BREADTH_FOR_CHAIN_FALLBACK = 3;
const MAX_CAPACITY_FRONTIER_CANDIDATES = 2;
const MIN_CAPACITY_FRONTIER_GAIN_KM = 0.3;
const WALKING_TARGET_TO_SPREAD_FACTOR = 0.55;
// A table that states the reader's food need leads the meal only within the
// widest reach a walking day has (candidate-reach-policy.js). A municipality
// has no reach of its own, and a menu is not worth a day trip.
const FOOD_NEED_REACH_KM = 5;

// A pinned candidate must survive the per-role ranking cut.
//
// Each role keeps only its top `limitPerRole` ranked entries. That is a
// RANKING bound, not a trust one: a place the gates already accepted for the
// role can fall out of it simply because two better-scoring places exist. When
// the user has explicitly said "keep this one", losing it to that cut makes
// the commitment unresolvable for reasons the user cannot see or act on.
//
// So a pinned entry is re-admitted after the cut — and only ever from the
// entries this role already ranked. Pinning still cannot introduce a place,
// revive one the gates rejected, or move a place into a role it does not fit;
// it only prevents a ranking cut from silently voiding an explicit choice.
function keepPinnedEntriesInRole(entries, limit, pins) {
  const kept = entries.slice(0, limit);
  if (!pins || pins.size === 0 || kept.length === entries.length) return kept;
  const keptIds = new Set(kept.map((entry) => String(entry?.candidate?.id ?? "")));
  const rescued = entries
    .slice(limit)
    .filter((entry) => {
      const id = String(entry?.candidate?.id ?? "");
      return id && pins.has(id) && !keptIds.has(id);
    });
  return rescued.length ? [...kept, ...rescued] : kept;
}

// A ranking cut must not discard the sole complementary meal period before
// bounded set selection can see it. Swap within the same source/admission tier,
// keeping the existing limit and pins. This never admits a rejected candidate.
function retainMealPeriods(entries, limit, pins, format, context) {
  if (!context || entries.length <= limit) return entries;
  const formatted = new Map(entries.map(entry => [entry, format(entry)]));
  const usable = entry => plannerUsableOptionsForRole({ candidates: [formatted.get(entry)] }).length > 0 &&
    formatted.get(entry).availability?.eligible !== false;
  const score = rows => {
    const stops = rows.filter(usable).map(entry => { const c = formatted.get(entry); return {
      id: c.candidate_id, covered_preferences: c.covered_preferences,
      selectedDayHours: c.availability?.selected_day_hours,
    }; });
    const [current, complementary] = createMealOrderPolicy(stops, context)?.scoreSet(stops) || [0, 0];
    return current * 2 + complementary;
  };
  const selected = entries.slice(0, limit);
  let best = score(selected), replacement = null;
  for (const candidate of entries.slice(limit)) {
    if (!usable(candidate)) continue;
    for (let index = selected.length - 1; index > 0; index--) {
      const a = formatted.get(candidate), b = formatted.get(selected[index]);
      if (pins.has(b.candidate_id) || !usable(selected[index]) || a.confidence !== b.confidence ||
          a.origin !== b.origin || a.provenance?.source_tier !== b.provenance?.source_tier ||
          a.provenance?.human_verified !== b.provenance?.human_verified ||
          (a.food_need_rank ?? 0) > (b.food_need_rank ?? 0)) continue;
      const proposal = [...selected]; proposal[index] = candidate;
      const next = score(proposal);
      if (next > best) { best = next; replacement = { candidate, index }; }
    }
  }
  if (!replacement) return entries;
  const out = [...entries], from = out.indexOf(replacement.candidate);
  [out[replacement.index], out[from]] = [out[from], out[replacement.index]];
  return out;
}

// A cap must not let ID ties erase the source's different place types before
// whole-day selection sees them. Keep each exact evidence/ranking stratum's
// original top-N quota; diversity never takes a slot from a different stratum.
function retainEquivalentTypeOptions(entries, limit) {
  if (entries.length <= limit || limit < 2) return entries;
  const groups = new Map();
  for (const [index, entry] of entries.entries()) {
    const { candidate, fit, derived, availability, calibration, gates } = entry;
    const hours = availability?.selected_day_hours;
    const key = JSON.stringify([
      entry.candidate_status, entry.local_feel_rank, entry.significance_rank || 0, entry.table_rank ?? 1, entry.food_need_rank ?? 0, fit.coverage_rank, fit.primary_score,
      fit.covered_preferences, fit.partial_preferences, fit.missing_preferences,
      operationalViabilityRank(entry), availability?.status, availability?.eligible,
      hours?.status, hours?.date, hours?.timezone, hours?.all_day, hours?.windows,
      hours?.ordinary_status, hours?.ordinary_windows, hours?.uncertainty,
      candidate.city_pack_owned === true, candidateOrigin(candidate), candidate.source_family,
      candidate.trust?.source_tier, candidate.trust?.confidence, candidate.trust?.human_verified,
      derived?.existence_confidence, derived?.human_verified, calibration?.influence,
      gates.may_anchor_route, gates.may_influence_routes, gates.may_show_as_nearby,
      entry.experimental_admission?.allowed === true,
    ]);
    if (!groups.has(key)) groups.set(key, { entries: [], quota: 0 });
    const group = groups.get(key);
    group.entries.push(entry);
    if (index < limit) group.quota += 1;
  }
  const typeOf = entry => {
    const type = typeof entry.candidate.type === 'string' ? entry.candidate.type.trim().toLowerCase() : '';
    return ['', 'unknown', 'other', 'place', 'poi', 'venue'].includes(type) ? null : type;
  };
  const selected = new Set();
  for (const group of groups.values()) {
    const prefix = group.entries.slice(0, group.quota);
    const representatives = new Map();
    for (const entry of group.entries) {
      const type = typeOf(entry);
      if (type && !representatives.has(type)) representatives.set(type, entry);
    }
    const prefixTypes = new Set(prefix.map(typeOf).filter(Boolean));
    const canImprove = group.quota > 1 && prefixTypes.size < Math.min(group.quota, representatives.size);
    const kept = canImprove ? [...representatives.values()].slice(0, group.quota) : prefix;
    for (const entry of kept) selected.add(entry);
    for (const entry of group.entries) {
      if (kept.length >= group.quota) break;
      if (!selected.has(entry)) { kept.push(entry); selected.add(entry); }
    }
  }
  // Keep ordinary rank order inside the chosen set and retain the entire tail
  // for the existing meal/interest/pin rescue policies, with no new surface.
  return [...entries.filter(entry => selected.has(entry)), ...entries.filter(entry => !selected.has(entry))];
}

function selectPlannerRoleCandidates(cityConfig, payload = {}, helpers = {}) {
  const limitPerRole = clampLimit(payload.limitPerRole ?? payload.limit_per_role);
  const pinnedIds = new Set(
    (Array.isArray(payload.pinnedIds) ? payload.pinnedIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean),
  );
  const candidatePool = buildEligibleCandidatePool(cityConfig, payload, helpers);
  const reachSelection = applyCandidateReachPolicy(candidatePool, helpers.candidateReachPolicy);
  const roleCandidatePool = reachSelection.candidatePool;
  const requestedIntents = new Set(candidatePool.normalized.intents || []);

  // Local-feel preference activates through the same seam as #270 admission:
  // only the agnostic route-output experiment injects this helper, so every
  // other caller (default Planner, Blitz, Pulse, citypack inspect) is untouched.
  const localFeelActive = typeof helpers.experimentalAdmitCandidate === "function";

  // Experiment-only roles (#277) join the set ONLY on the agnostic experiment
  // path; every other caller sees exactly the shared ROLE_SPEC.
  const activeRoleSpec = localFeelActive ? { ...ROLE_SPEC, ...EXPERIMENT_ROLE_SPEC } : ROLE_SPEC;
  if (localFeelActive && !requestedIntents.has("night_markets") && !roleCandidatePool.pool.some(({ candidate }) => isNightMarket(candidate))) {
    delete activeRoleSpec[EVENING_MARKET_ROLE];
  }
  if (localFeelActive) {
    for (const [role, spec] of Object.entries(activeRoleSpec)) {
      const exact = [...requestedIntents].filter(intent => STABLE_PLACE_INTEREST_ROLES[intent] === role);
      if (!exact.length) continue;
      activeRoleSpec[role] = { ...spec, intents: [...spec.intents, ...exact],
        focusIntents: [...spec.intents.filter(intent => requestedIntents.has(intent)), ...exact] };
    }
  }
  const activeRoleOrder = Object.keys(activeRoleSpec);

  const roleEntries = {};
  for (const [role, spec] of Object.entries(activeRoleSpec)) {
    roleEntries[role] = buildRankedEntriesForRole(role, spec, roleCandidatePool, localFeelActive, helpers.placeTimezone || null, helpers.foodNeeds || []);
    if (localFeelActive && helpers.namedArea) {
      roleEntries[role] = areaFirst(roleEntries[role], helpers.namedArea, {
        sights: SIGHT_ROLES.has(role),
        isFallback: (entry) => entry.candidate_status === "fallback",
        covers: (entry) => entry.fit.covered_preferences.length > 0,
      });
    }
    if (localFeelActive) roleEntries[role] = suppressConflictingMapPins(roleEntries[role]);
  }
  if (localFeelActive) {
    applyReservoirChainFallbackPolicy(roleEntries);
    if (helpers.foodNeeds?.length) roleEntries.food_anchor = leadWithFoodNeeds(roleEntries.food_anchor);
  }

  const roleRelevantCandidateCount = uniqueEntryCandidateCount(Object.values(roleEntries).flat());
  // A direct rejection may itself be below the cut until that identity is
  // pinned. Judge counterfactual admission on the complete assessed universe.
  const commitmentAdmission = explicitAdmissionByIdentity(
    Object.values(roleEntries).map(entries => ({ candidates: entries.map(roleAdmissionFields) })),
  );
  const commitmentAdmissibleIds = [...commitmentAdmission]
    .filter(([, allowed]) => allowed).map(([id]) => id);

  // Collected across roles and returned as a SIBLING of `roles`, never on a
  // role entry: buildPlannerCandidateInspectSidecar emits `roles` verbatim, so
  // anything hung on a role entry becomes public payload.
  const rescuableByRole = [];
  const roles = activeRoleOrder.map((role) => {
    const spec = activeRoleSpec[role];
    // Retained edit IDs use pinnedIds too; leave explicit user commitments on
    // their established ranking/rescue path rather than reshaping that day.
    const reservoir = localFeelActive && helpers.agnosticTypeOptions === true && pinnedIds.size === 0
      ? retainEquivalentTypeOptions(roleEntries[role], limitPerRole)
      : roleEntries[role];
    const ranked = spec.intents.includes('food')
      ? retainMealPeriods(reservoir, limitPerRole, pinnedIds,
        entry => formatRoleCandidate(entry, role, roleEntries, activeRoleSpec), helpers.mealContext)
      : reservoir;
    const entries = spec.focusIntents ? retainRoleInterestRepresentatives(ranked, spec.focusIntents) : ranked;
    const candidates = keepPinnedEntriesInRole(entries, limitPerRole, pinnedIds).map((entry) =>
      formatRoleCandidate(entry, role, roleEntries, activeRoleSpec),
    );
    // The tail uses the same individual, identity-wide explicit admission
    // verdict as rescue and public eligibility, never relative peer ranking.
    const pinRescuableCandidateIds = [];
    for (const entry of entries.slice(limitPerRole)) {
      const id = entry?.candidate?.id;
      if (id == null || id === "") continue;
      if (candidates.some((existing) => existing?.candidate_id === id)) continue;
      if (commitmentAdmission.get(String(id)) === true) {
        pinRescuableCandidateIds.push(String(id));
      }
    }
    for (const id of pinRescuableCandidateIds) rescuableByRole.push(id);
    const status = strongestStatus(candidates);
    return {
      role,
      slot: spec.slot,
      gate: spec.gate,
      requested: spec.intents.some((intent) => requestedIntents.has(intent)),
      ...(spec.focusIntents ? { focus_intents: spec.focusIntents } : {}),
      status,
      planner_usable: status === "filled" || status === "partial",
      candidates,
    };
  });
  // The ordinary top N can all be far from the visit the traveller kept.
  // Reserve at most one role's depth from the same assessed supply. Keep
  // these separate from the public roles, the first selection and Add.
  const swaps = [];
  const swap = localFeelActive && helpers.walkSwap;
  if (swap && requestedIntents.has(swap.intent) && commitmentAdmission.get(swap.keptId)) {
    const kept = roleCandidatePool.pool.find(entry => entry.candidate.id === swap.keptId)?.candidate;
    if (validCoordinates(kept)) {
      const byId = new Map();
      for (const role of activeRoleOrder) {
        if (!activeRoleSpec[role].intents.includes(swap.intent)) continue;
        for (const entry of roleEntries[role]) {
          const { candidate } = entry;
          if (!validCoordinates(candidate) || candidate.id === kept.id || byId.has(candidate.id) ||
              !commitmentAdmission.get(candidate.id) || (!entry.fit.covered_preferences.includes(swap.intent) &&
                !entry.fit.partial_preferences.includes(swap.intent)) ||
              !plannerUsableOptionsForRole({ candidates: [roleAdmissionFields(entry)] }).length) continue;
          byId.set(candidate.id, { role, entry, distance: distanceKm(kept, candidate) });
        }
      }
      const nearest = [...byId.values()].sort((a, b) => a.distance - b.distance).slice(0, MAX_LIMIT_PER_ROLE);
      for (const { role, entry } of nearest) swaps.push({ role, ...formatRoleCandidate(entry, role, roleEntries, activeRoleSpec) });
    }
  }
  const roleSurfaceCandidateCount = new Set(
    roles.flatMap((entry) => entry.candidates.map((candidate) => candidate.candidate_id).filter(Boolean)),
  ).size;
  const capacityFrontierActive = localFeelActive && Boolean(normalizeWalkingTargetBand(helpers.walkingTargetBand));
  const capacityFrontierCandidates = capacityFrontierActive
    ? buildCapacityFrontierCandidates({
        roles,
        roleEntries,
        roleSpec: activeRoleSpec,
        origin: candidatePool.context.origin,
        walkingTargetBand: helpers.walkingTargetBand,
      })
    : [];
  const availabilitySummary = candidatePool.availability_summary || null;
  // Separate from extra-depth capacity candidates: same-role substitutions may
  // use the same provisional admission as the selected role, never add breadth.
  const walkingFitCandidates = helpers.walkingFitSelection === true && localFeelActive && pinnedIds.size === 0
    ? retainWalkingFitAlternatives({
        roles,
        candidatesByRole: Object.fromEntries(roles.filter(role => role.requested || role.slot === 'anchor' || role.slot === 'stop').map(({role}) =>
          [role, roleEntries[role].filter(entry => entry.candidate_status !== 'fallback')
            .map(entry => formatRoleCandidate(entry, role, roleEntries, activeRoleSpec))])),
        origin: candidatePool.context.origin,
        band: normalizeWalkingTargetBand(helpers.walkingTargetBand),
      })
    : [];

  return {
    city: cityConfig.key,
    density: candidatePool.density,
    lens: candidatePool.context.lens,
    context: {
      date: candidatePool.context.date || null,
      now: candidatePool.context.now_iso || null,
      time_band: candidatePool.context.timeBand || null,
    },
    requested_preferences: candidatePool.normalized.intents || [],
    roles,
    // Sibling of `roles`, deliberately: the inspect sidecar emits role entries
    // verbatim, and this is internal bookkeeping about the ranked tail — not
    // something the public payload should carry.
    commitment_rescuable_ids: [...new Set(rescuableByRole)],
    // Complete pre-cut verdict; keep private, outside emitted role entries.
    commitment_admissible_ids: commitmentAdmissibleIds,
    // Private sibling; never append these to public role lists or Add supply.
    ...(walkingFitCandidates.length ? { walking_fit_candidates: walkingFitCandidates } : {}),
    ...(swaps.length ? { walking_swap_candidates: swaps } : {}),
    summary: summarizeRoles(roles),
    pipeline_summary: {
      identity_resolved_candidate_count: candidatePool.allCandidates.length,
      eligible_pool_candidate_count: candidatePool.pool.length,
      rejected_candidate_count: candidatePool.rejected.length,
      availability_evaluated_candidate_count: availabilitySummary?.evaluated_candidate_count || 0,
      availability_excluded_candidate_count: availabilitySummary?.excluded_candidate_count || 0,
      availability_unresolved_candidate_count: availabilitySummary?.unresolved_candidate_count || 0,
      role_relevant_candidate_count: roleRelevantCandidateCount,
      role_surface_candidate_count: roleSurfaceCandidateCount,
      ...(capacityFrontierActive
        ? { capacity_frontier_candidate_count: capacityFrontierCandidates.length }
        : {}),
    },
    ...(availabilitySummary
      ? { availability_summary: { ...availabilitySummary } }
      : {}),
    ...(reachSelection.summary ? { reach_policy: reachSelection.summary } : {}),
    ...(capacityFrontierCandidates.length
      ? { capacity_frontier_candidates: capacityFrontierCandidates }
      : {}),
  };
}

function retainRoleInterestRepresentatives(entries, focusIntents) {
  const covered = (entry, intent) => entry.fit.covered_preferences.includes(intent);
  const usable = entries.filter(entry => entry.candidate_status !== "fallback");
  const exact = exactInterestRepresentatives(usable, focusIntents, covered);
  const onFocus = usable.filter(entry => [...entry.fit.covered_preferences, ...entry.fit.partial_preferences]
    .some(intent => focusIntents.includes(intent)));
  return [...new Set([...exact, ...onFocus, ...entries])];
}

// The public role lists remain strict top-N by status and shared ranking. For
// the agnostic engine only, retain a separate bounded frontier from the full
// already-gated role entries when those top-N lists are too geographically
// compressed for the trusted walking target. These candidates never change a
// role winner and never bypass status, local-feel, availability or admission
// gates; the route engine may still reject them as incoherent or unnecessary.
function buildCapacityFrontierCandidates({
  roles,
  roleEntries,
  roleSpec,
  origin,
  walkingTargetBand,
}) {
  const band = normalizeWalkingTargetBand(walkingTargetBand);
  if (!band || !validCoordinates(origin)) return [];
  const spreadBand = walkingTargetSpreadBand(band);
  const surfacedIds = new Set(
    roles.flatMap((role) => role.candidates.map((candidate) => candidate.candidate_id).filter(Boolean)),
  );
  const points = roles
    .flatMap((role) => role.candidates.map((candidate) => candidate.coordinates))
    .filter(validCoordinates);
  if (points.length < 2 || candidateSpanKm(points) >= spreadBand.floorKm) return [];

  const eligible = [];
  const seen = new Set();
  for (const [role, entries] of Object.entries(roleEntries)) {
    const spec = roleSpec[role];
    if (!spec || (spec.slot !== "anchor" && spec.slot !== "stop")) continue;
    const strongest = strongestFrontierEntries(entries);
    for (const entry of strongest) {
      const id = entry?.candidate?.id;
      if (!id || surfacedIds.has(id) || seen.has(id) || !validCoordinates(entry.candidate)) continue;
      seen.add(id);
      eligible.push({ role, entry, coordinates: { lat: entry.candidate.lat, lng: entry.candidate.lng } });
    }
  }

  const selected = [];
  while (
    eligible.length &&
    selected.length < MAX_CAPACITY_FRONTIER_CANDIDATES &&
    candidateSpanKm(points) < spreadBand.floorKm
  ) {
    const currentSpan = candidateSpanKm(points);
    eligible.sort((left, right) => compareCapacityFrontier(left, right, points, spreadBand));
    const next = eligible.shift();
    const nextSpan = candidateSpanKm([...points, next.coordinates]);
    if (nextSpan < currentSpan + MIN_CAPACITY_FRONTIER_GAIN_KM) break;
    points.push(next.coordinates);
    selected.push({
      role: next.role,
      ...formatRoleCandidate(next.entry, next.role, roleEntries, roleSpec),
      capacity_reason: "walking_target_frontier",
    });
  }
  return selected;
}

function walkingTargetSpreadBand(band) {
  return {
    targetKm: band.targetKm * WALKING_TARGET_TO_SPREAD_FACTOR,
    floorKm: band.floorKm * WALKING_TARGET_TO_SPREAD_FACTOR,
    ceilingKm: band.ceilingKm * WALKING_TARGET_TO_SPREAD_FACTOR,
  };
}

function strongestFrontierEntries(entries) {
  const eligible = (Array.isArray(entries) ? entries : []).filter(
    (entry) =>
      (entry.candidate_status === "filled" || entry.candidate_status === "partial") &&
      entry.availability?.eligible !== false &&
      entry.candidate?.chain !== true &&
      !(entry.experimental_admission && entry.experimental_admission.allowed === true),
  );
  const strongestStatus = eligible.reduce(
    (rank, entry) => Math.max(rank, STATUS_RANK[entry.candidate_status] || 0),
    0,
  );
  let tier = eligible.filter((entry) => (STATUS_RANK[entry.candidate_status] || 0) === strongestStatus);
  const covering = tier.filter(
    (entry) => Array.isArray(entry.fit?.covered_preferences) && entry.fit.covered_preferences.length > 0,
  );
  if (covering.length) tier = covering;
  const operationalRank = tier.reduce(
    (best, entry) => Math.min(best, operationalViabilityRank(entry)),
    Number.POSITIVE_INFINITY,
  );
  tier = tier.filter((entry) => operationalViabilityRank(entry) === operationalRank);
  const localRank = tier.reduce(
    (best, entry) => Math.min(best, Number.isFinite(entry.local_feel_rank) ? entry.local_feel_rank : 0),
    Number.POSITIVE_INFINITY,
  );
  return tier.filter(
    (entry) => (Number.isFinite(entry.local_feel_rank) ? entry.local_feel_rank : 0) === localRank,
  );
}

function compareCapacityFrontier(left, right, points, band) {
  const rank = (candidate) => {
    const span = candidateSpanKm([...points, candidate.coordinates]);
    const reachesFloor = span >= band.floorKm;
    return [
      reachesFloor ? 0 : 1,
      reachesFloor && span <= band.ceilingKm ? 0 : 1,
      reachesFloor ? Math.abs(span - band.targetKm) : -span,
      String(candidate.entry.candidate.id),
    ];
  };
  const leftRank = rank(left);
  const rightRank = rank(right);
  for (let index = 0; index < leftRank.length; index += 1) {
    if (leftRank[index] === rightRank[index]) continue;
    return leftRank[index] < rightRank[index] ? -1 : 1;
  }
  return 0;
}

function candidateSpanKm(points) {
  let span = 0;
  for (let left = 0; left < points.length; left += 1) {
    for (let right = left + 1; right < points.length; right += 1) {
      span = Math.max(span, distanceKm(points[left], points[right]));
    }
  }
  return span;
}

function applyCandidateReachPolicy(candidatePool, value) {
  const policy = sanitizeCandidateReachPolicy(value);
  const origin = candidatePool?.context?.origin;
  if (!policy || !validCoordinates(origin)) {
    return { candidatePool, summary: null };
  }

  const excluded = [];
  const pool = candidatePool.pool.filter((entry) => {
    const candidate = entry?.candidate;
    const candidateCoords = validCoordinates(candidate)
      ? { lat: candidate.lat, lng: candidate.lng }
      : null;
    const withinReach =
      candidateCoords && distanceKm(origin, candidateCoords) <= policy.max_origin_distance_km;
    if (!withinReach) excluded.push(candidate?.id || null);
    return withinReach;
  });
  return {
    candidatePool: { ...candidatePool, pool },
    summary: {
      ...policy,
      applied: true,
      eligible_candidate_count: pool.length,
      excluded_candidate_count: excluded.length,
    },
  };
}

function validCoordinates(value) {
  return Boolean(value) && Number.isFinite(value.lat) && Number.isFinite(value.lng);
}

function uniqueEntryCandidateCount(entries) {
  return new Set(
    (Array.isArray(entries) ? entries : [])
      .map((entry) => entry?.candidate?.id)
      .filter(Boolean),
  ).size;
}

function applyReservoirChainFallbackPolicy(roleEntries = {}) {
  const hasUsableNonChain = (entry) =>
    entry &&
    entry.candidate_status !== "fallback" &&
    entry.candidate_status !== "missing" &&
    entry.availability?.eligible !== false &&
    Number(entry.local_feel_rank) < 2;
  const rolesWithLocalOptions = Object.values(roleEntries).filter((entries) =>
    Array.isArray(entries) && entries.some(hasUsableNonChain),
  );
  const distinctLocalCandidateIds = new Set(
    rolesWithLocalOptions.flatMap((entries) =>
      entries.filter(hasUsableNonChain).map((entry) => entry.candidate?.id).filter(Boolean),
    ),
  );
  if (
    rolesWithLocalOptions.length < LOCAL_BREADTH_FOR_CHAIN_FALLBACK ||
    distinctLocalCandidateIds.size < LOCAL_BREADTH_FOR_CHAIN_FALLBACK
  ) {
    return;
  }

  for (const entries of Object.values(roleEntries)) {
    if (!Array.isArray(entries)) continue;
    const hasStrongLocalOption = entries.some(
      (entry) =>
        hasUsableNonChain(entry) &&
        Array.isArray(entry.fit?.covered_preferences) &&
        entry.fit.covered_preferences.length > 0,
    );
    if (hasStrongLocalOption) continue;
    for (const entry of entries) {
      if (
        Number(entry.local_feel_rank) >= 2 &&
        entry.food_need_rank !== 0 &&
        entry.candidate_status !== "fallback" &&
        entry.candidate_status !== "missing"
      ) {
        entry.candidate_status = "fallback";
        entry.local_feel_reasons = [
          ...(Array.isArray(entry.local_feel_reasons) ? entry.local_feel_reasons : []),
          "chain_not_auto_composed_with_broad_local_reservoir",
        ];
      }
    }
    // buildRankedEntriesForRole sorted before this cross-role policy had the
    // reservoir breadth needed to act. Restore the public status-tier contract
    // after demotion while preserving the existing order within each tier.
    entries.sort((a, b) => STATUS_RANK[b.candidate_status] - STATUS_RANK[a.candidate_status]);
  }
}

function buildRankedEntriesForRole(role, spec, candidatePool, localFeelActive = false, timezone = null, foodNeeds = []) {
  const sights = localFeelActive && SIGHT_ROLES.has(role);
  const table = localFeelActive && role === "food_anchor";
  const needs = table ? foodNeeds : [];
  const origin = candidatePool.context.origin;
  const inReach = candidate => !validCoordinates(origin) || distanceKm(origin, candidate) <= FOOD_NEED_REACH_KM;
  const day = candidatePool.context.date || null;
  const evening = { date: day, weekday: day ? new Date(`${day}T12:00:00Z`).getUTCDay() : null };
  // Closed that evening by its own hours or its name, or with hours nobody can
  // read for the date (many are seasonal): not a place to send anybody.
  const mayServe = candidate => (isNightMarket(candidate)
    ? role === EVENING_MARKET_ROLE && heldThatEvening({ names: [candidate.label], openingHours: candidate.opening_hours }, evening)
    : role !== EVENING_MARKET_ROLE);
  const entries = candidatePool.pool
    .filter(({ candidate }) => mayServe(candidate))
    .map(({ candidate, derived, gates, evidence, availability, operational, experimental_admission }) => {
      const fit = scoreCandidateFit({
        candidate,
        userIntents: spec.serves ? [...spec.intents, ...spec.serves] : spec.intents,
        userModifiers: candidatePool.normalized.modifiers,
        context: candidatePool.context,
      });
      const covered = coversAny(fit.covered_preferences, spec.intents);
      const adjacent = coversAny(fit.partial_preferences, spec.intents);
      if (!covered && !adjacent) {
        return null;
      }
      const calibration = calibrateSource({
        family: candidate.source_family || (candidate.city_pack_owned ? "catalog" : "map"),
        tier: candidate.trust?.source_tier,
        intents: spec.intents,
        lens: candidatePool.context.lens,
        density: candidatePool.density,
        diversity: derived.provenance_diversity,
        freshness: derived.freshness,
      });
      return {
        candidate,
        derived,
        gates,
        evidence,
        fit,
        calibration,
        availability,
        operational,
        experimental_admission,
        candidate_status: candidateStatusForRole({ fit, gates, spec, experimentalAdmission: experimental_admission }),
        ...(localFeelActive
          ? { local_feel_rank: localFeelRank(spec, candidate), local_feel_reasons: localFeelReasons(spec, candidate) }
          : {}),
        ...(sights && significanceRank(candidate.significance)
          ? { significance_rank: significanceRank(candidate.significance) } : {}),
        // A meal: the food of this place first, a format every city has last.
        ...(table && candidate.candidate_origin === "external_open"
          ? { table_rank: tableRank(candidate.table, timezone) } : {}),
        // What the reader must be able to eat, as the place's sources state it.
        ...(needs.length
          ? { food_need_rank: Math.max(foodNeedRank(candidate.visit_facts, needs), inReach(candidate) ? 0 : needs.length) } : {}),
      };
    })
    .filter((entry) => entry && entry.candidate_status !== "missing");

  // Experimentally admitted entries (shared gates rejected them; the agnostic
  // experiment admitted them anyway) rank AFTER every gate-passing entry of the
  // same status: a candidate that actually cleared the shared gates must never
  // lose its role to an admitted one on fit score alone.
  const isAdmitted = (entry) => entry.experimental_admission && entry.experimental_admission.allowed === true;
  const byStatus = {
    filled: entries.filter((entry) => entry.candidate_status === "filled"),
    partial: entries.filter((entry) => entry.candidate_status === "partial" && !isAdmitted(entry)),
    partialAdmitted: entries.filter((entry) => entry.candidate_status === "partial" && isAdmitted(entry)),
    fallback: entries.filter((entry) => entry.candidate_status === "fallback"),
  };

  // #272 — within each status bucket, order by coverage FIRST (a candidate that
  // actually covers the role's intent always beats an adjacent-only one — local
  // feel must never trump coverage), THEN how widely known a sight is, THEN
  // local-feel tier, THEN fit. Inactive
  // seam → plain rankEligible, exactly today's order.
  const rankByLocalFeel = (bucket) => {
    if (!localFeelActive) return rankEligible(bucket);
    const covers = (entry) => Array.isArray(entry.fit.covered_preferences) && entry.fit.covered_preferences.length > 0;
    const groups = new Map();
    for (const entry of bucket) {
      const feel = Number.isFinite(entry.local_feel_rank) ? entry.local_feel_rank : 0;
      const key = `${covers(entry) ? 0 : 1}:${3 - (entry.significance_rank || 0)}:${entry.table_rank === EVERYDAY_RANK ? 1 : 0}:${
        operationalViabilityRank(entry)}:${entry.table_rank ?? 0}:${feel}`;
      const group = groups.get(key) || [];
      group.push(entry);
      groups.set(key, group);
    }
    return [...groups.entries()]
      .sort(([a], [b]) => compareRankKey(a, b))
      .flatMap(([, group]) => promoteAddressedSibling(rankEligible(group)));
  };

  return [
    ...rankByLocalFeel(byStatus.filled),
    ...rankByLocalFeel(byStatus.partial),
    ...rankByLocalFeel(byStatus.partialAdmitted),
    ...rankByLocalFeel(byStatus.fallback),
  ];
}

// A meal the reader can eat comes before a better documented one they may
// not. Nothing leaves the list, a fallback stays a fallback, and where no
// table answers the need better than another the order is left alone.
function leadWithFoodNeeds(entries) {
  const meal = entry => entry.candidate_status !== "fallback" && entry.fit.covered_preferences.length > 0;
  const ranks = new Set(entries.filter(meal).map(entry => entry.food_need_rank));
  if (ranks.size < 2) return entries;
  const lead = entry => (meal(entry) ? entry.food_need_rank : Number.MAX_SAFE_INTEGER);
  return [...entries].sort((a, b) => lead(a) - lead(b));
}

// Two map pins with the same exact name can be far enough apart to resist
// identity merging, yet close enough that the weaker pin may send a visitor to
// the wrong storefront. Keep both identities in the eligible pool (they may be
// separate branches), but fail closed for routing on an addressless, web-less
// map pin when a same-type namesake within 2 km has both source-owned address
// and website. Two independently addressed branches remain separate options.
// This is a source-evidence preference, NOT operator verification.
function suppressConflictingMapPins(entries) {
  const normalized = entry => String(entry.candidate?.label || '').normalize('NFC').trim().toLocaleLowerCase();
  const mapped = entry => entry.candidate?.candidate_origin === 'external_open' &&
    entry.candidate?.source_family === 'map';
  const located = entry => Boolean(entry.candidate?.source_address?.street &&
    entry.candidate?.source_address?.house_number && entry.candidate?.website);
  return entries.filter(entry => {
    const c = entry.candidate;
    if (!mapped(entry) || c.source_address || c.website || !normalized(entry) ||
        !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return true;
    return !entries.some(other => other !== entry && mapped(other) && located(other) &&
      other.candidate.type === c.type && normalized(other) === normalized(entry) &&
      Number.isFinite(other.candidate.lat) && Number.isFinite(other.candidate.lng) &&
      distanceKm({lat:c.lat,lng:c.lng},{lat:other.candidate.lat,lng:other.candidate.lng}) <= 2);
  });
}

function promoteAddressedSibling(ranked) {
  // Source-owned address + website is stronger location evidence than a
  // nearby addressless map point with the same exact name and role. Do not
  // merge, reject, or claim operator verification: distinct branches remain.
  const out = [...ranked];
  const name = entry => String(entry.candidate?.label || '').normalize('NFC').trim().toLocaleLowerCase();
  const sourced = entry => Boolean(entry.candidate?.website &&
    entry.candidate?.source_address?.street && entry.candidate?.source_address?.house_number);
  for (let i = 0; i < out.length; i++) {
    if (sourced(out[i]) || !name(out[i])) continue;
    const matching = out.findIndex((entry,j) => j > i && sourced(entry) &&
      entry.candidate?.type === out[i].candidate?.type && name(entry) === name(out[i]));
    if (matching > i) {
      const [betterLocated] = out.splice(matching,1);
      out.splice(i,0,betterLocated);
    }
  }
  return out;
}

function candidateStatusForRole({ fit, gates, spec, experimentalAdmission = null }) {
  const covered = coversAny(fit.covered_preferences, spec.intents);
  const adjacent = coversAny(fit.partial_preferences, spec.intents);
  if (!covered && !adjacent) {
    return "missing";
  }
  if (covered && gates[spec.gate] === true) {
    return "filled";
  }
  if (gates.may_influence_routes === true) {
    return "partial";
  }
  if (experimentalAdmission && experimentalAdmission.allowed === true && (covered || adjacent)) {
    return "partial";
  }
  if (gates.may_show_as_nearby === true) {
    return "fallback";
  }
  return "missing";
}

// A broad route type can hide what the source itself says a place is: the
// `vintage-shop` role type holds antiques halls, charity shops, vintage shops
// and every other kind of second-hand trade. Name the narrower category only
// from the tags the loader derived from the source's own category (OSM `shop`,
// Overture taxonomy), from a closed set, and never from a name. Anything else
// is the broad, honest "second hand"; it is never presented as vintage.
function sourceCategoryOf(candidate) {
  if (String(candidate?.type || "") !== "vintage-shop") return null;
  const tags = new Set(Array.isArray(candidate.tags) ? candidate.tags.map((tag) => String(tag).toLowerCase()) : []);
  if (tags.has("antique")) return "antiques";
  if (tags.has("charity")) return "charity";
  if (tags.has("vintage")) return "vintage";
  return "second_hand";
}

// Share admission fields with the rich formatter without formatting every
// pre-cut candidate's provenance just to answer counterfactual eligibility.
function roleAdmissionFields(entry) {
  const { candidate, candidate_status, fit, availability, operational } = entry;
  return {
    candidate_id: candidate.id,
    candidate_status,
    planner_usable: candidate_status === "filled" || candidate_status === "partial",
    covered_preferences: fit.covered_preferences,
    ...(Number.isFinite(entry.local_feel_rank) ? { local_feel_rank: entry.local_feel_rank } : {}),
    ...(entry.significance_rank ? { significance_rank: entry.significance_rank } : {}),
    ...(Number.isFinite(entry.table_rank) ? { table_rank: entry.table_rank } : {}),
    ...(Number.isFinite(entry.food_need_rank) ? { food_need_rank: entry.food_need_rank } : {}),
    ...(availability ? { availability: { ...availability } } : {}),
    ...(operational ? { operational_viability: { ...operational, reasons: [...operational.reasons] } } : {}),
  };
}

function formatRoleCandidate(entry, role, roleEntries, roleSpec = ROLE_SPEC) {
  const { candidate, derived, fit, gates, calibration, experimental_admission } = entry;
  const provenance = candidateProvenance(candidate, derived);
  const website = normalizeSourceWebsite(candidate.website);
  return {
    ...roleAdmissionFields(entry),
    label: candidate.label,
    type: candidate.type,
    candidate_kind: candidate.candidate_kind,
    origin: candidateOrigin(candidate),
    confidence: derived.existence_confidence || candidate.trust?.confidence || null,
    provenance,
    attribution: provenance.attribution,
    ...(website ? { website } : {}),
    ...(candidate.readable_name ? { readable_name: candidate.readable_name } : {}),
    ...(candidate.place_details ? { place_details: candidate.place_details } : {}),
    ...(normalizeSignificance(candidate.significance) ? { significance: normalizeSignificance(candidate.significance) } : {}),
    ...(normalizeVisitFacts(candidate.visit_facts) ? { visit_facts: normalizeVisitFacts(candidate.visit_facts) } : {}),
    partial_preferences: fit.partial_preferences,
    missing_preferences: fit.missing_preferences,
    fit_reasons: fit.reasons,
    // #272 — present ONLY when the experiment seam is active (entry carries the
    // rank); default/citypack role payloads stay byte-identical.
    ...(Number.isFinite(entry.local_feel_rank)
      ? {
          local_feel_reasons: entry.local_feel_reasons || [],
          chain: entry.candidate.chain === true,
          brand: typeof entry.candidate.brand === "string" ? entry.candidate.brand : null,
          ...(sourceCategoryOf(entry.candidate) ? { source_category: sourceCategoryOf(entry.candidate) } : {}),
        }
      : {}),
    experimental_admission: sanitizeExperimentalAdmission(experimental_admission),
    lens_reasons: fit.dimensions?.local?.reasons || [],
    // Surface the already-computed weather/time fit reasons (e.g.
    // "rain_favors_indoor", "time_match:evening") so downstream context can
    // honestly explain how trusted weather/time influenced this candidate.
    weather_reasons: fit.dimensions?.weather?.reasons || [],
    time_reasons: fit.dimensions?.time?.reasons || [],
    gates: {
      may_anchor_route: gates.may_anchor_route === true,
      may_influence_routes: gates.may_influence_routes === true,
      may_show_as_nearby: gates.may_show_as_nearby === true,
      reasons: gates.reasons || [],
    },
    reconciliation: candidate.reconciliation || provenance.reconciliation || null,
    coordinates: Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng)
      ? { lat: candidate.lat, lng: candidate.lng }
      : null,
    calibration: calibration
      ? { level: calibration.level, influence: calibration.influence, reasons: calibration.reasons }
      : null,
    also_covers: alsoCovers(candidate.id, role, roleEntries, roleSpec),
  };
}

function compareRankKey(a, b) {
  const left = a.split(":").map(Number);
  const right = b.split(":").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff) return diff;
  }
  return 0;
}

function alsoCovers(candidateId, currentRole, roleEntries, roleSpec = ROLE_SPEC) {
  const covers = [];
  for (const [role, entries] of Object.entries(roleEntries)) {
    if (role === currentRole) continue;
    const spec = roleSpec[role];
    if (!spec) continue;
    const entry = entries.find((candidateEntry) => candidateEntry.candidate.id === candidateId);
    if (!entry || entry.candidate_status === "fallback") continue;
    covers.push({
      role,
      status: entry.candidate_status,
      match: coversAny(entry.fit.covered_preferences, spec.intents) ? "covered" : "partial",
    });
  }
  return covers;
}

function sanitizeExperimentalAdmission(admission) {
  if (!admission || admission.allowed !== true) return null;
  return {
    allowed: true,
    policy: admission.policy || "experimental_inferred_external",
    reasons: Array.isArray(admission.reasons) ? admission.reasons : [],
    gate_reasons: Array.isArray(admission.gate_reasons) ? admission.gate_reasons : [],
  };
}

function strongestStatus(candidates) {
  return candidates.reduce((best, candidate) => {
    const status = candidate.candidate_status || "fallback";
    return STATUS_RANK[status] > STATUS_RANK[best] ? status : best;
  }, "missing");
}

function summarizeRoles(roles) {
  return roles.reduce(
    (summary, role) => {
      summary.by_status[role.status] = (summary.by_status[role.status] || 0) + 1;
      if (role.requested) summary.requested_roles.push(role.role);
      if (role.planner_usable) summary.planner_usable_roles.push(role.role);
      return summary;
    },
    { by_status: {}, requested_roles: [], planner_usable_roles: [] },
  );
}

function coversAny(values = [], intents = []) {
  return intents.some((intent) => values.includes(intent));
}

function clampLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT_PER_ROLE;
  return Math.max(1, Math.min(MAX_LIMIT_PER_ROLE, Math.trunc(parsed)));
}

/**
 * The intents a planner role exists to satisfy, across both the shared spec and
 * the experiment-only roles. One vocabulary, so a caller can ask "was this
 * unresolved role something the user actually requested?" without re-deriving
 * the mapping.
 */
function intentsForRole(role) {
  const key = typeof role === "string" ? role.trim() : "";
  if (!key) return [];
  const spec = ROLE_SPEC[key] || EXPERIMENT_ROLE_SPEC[key];
  return spec ? [...spec.intents, ...Object.keys(STABLE_PLACE_INTEREST_ROLES)
    .filter(intent => STABLE_PLACE_INTEREST_ROLES[intent] === key)] : [];
}

module.exports = {
  DEFAULT_LIMIT_PER_ROLE,
  MAX_LIMIT_PER_ROLE,
  ROLE_ORDER,
  ROLE_SPEC,
  LOCAL_BREADTH_FOR_CHAIN_FALLBACK,
  candidateStatusForRole,
  intentsForRole,
  keepPinnedEntriesInRole,
  selectPlannerRoleCandidates,
};
