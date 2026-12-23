/**
 * Constrained candidate-set selection for agnostic compose.
 *
 * The role reservoir supplies a trusted spine plus bounded alternatives. This
 * helper evaluates those alternatives as WHOLE day sets before the route engine
 * sequences and walking-validates them. It is intentionally not a router: all
 * distances are conservative straight-line diagnostics, and the route engine
 * remains authoritative for order, walking geometry and public route truth.
 */

const { EVERYDAY_RANK } = require('../place-candidates/table-character');
const { daypartSlotForRole } = require("./agnostic-route-ordering");
const { resolveAgnosticWalkingTargetBand } = require("./agnostic-walking-target");
const { normalizeUserIntents } = require("../candidates/intent-vocabulary");
const { significanceRank } = require("../place-candidates/place-significance");

const { matchesPreferenceFocus } = require("./preference-focus");

const DEFAULT_POOL_LIMIT = 12;
const MAX_SET_SIZE = 6;
const MAX_REPAIR_ADDITIONS = 2;
const MIN_WALKING_GAIN_KM = 0.2;
const WALKING_DISTANCE_FACTOR = 1.22;
const DAYPART_STOP_CHAIN_TOLERANCE = 1.08;
const DAYPART_STOP_CHAIN_SLACK_KM = 0.25;
// Without a walking target a shorter day is better only while the walk is long
// enough to be felt. Below this (approximate loop, straight line x 1.22) every
// set is an easy walk, so distance stops deciding and the places do. Always
// preferring the shortest set put five stops on one corner wherever a dense
// centre offered them: a 0.3 km "day" in Copenhagen, 0.5 km in Lisbon.
const EASY_LOOP_KM = 3;
const EASY_LEG_KM = 0.9;
// Two stops this close are one address to a walker: the same building, or next
// door, whatever kinds they are. A preference between sets, never a filter.
const SAME_SPOT_KM = 0.06;
// Straight-line walk from the visitor's own position beyond which a stop needs
// an interest of its own: not one more of what a nearer stop already serves.
const FAR_REPEAT_KM = 1.5;
// A walking preset is a product target, not only a ceiling. Below 60% the
// selected day is honestly under-filled unless stronger request coverage wins.

function selectAgnosticCandidateSet({
  rankedCandidates = [],
  desiredCount = 0,
  requestedPreferences = [],
  start = null,
  end = null,
  shape = "loop",
  targetKm = null,
  poolLimit = DEFAULT_POOL_LIMIT,
  // The start is where the visitor stands, not the centre of a typed place.
  nearOrigin = false,
  allowExpansion = false,
  openSpineRoles = spineRolesHeldByFame(rankedCandidates),
} = {}) {
  const preferences = normalizePreferences(requestedPreferences);
  const pool = buildAgnosticEvaluationPool({ rankedCandidates, requestedPreferences: preferences, poolLimit });
  const count = Math.min(pool.length, clampInteger(desiredCount, pool.length, MAX_SET_SIZE));
  if (!count) return { selected: [], diagnostics: withRepairDiagnostics(emptyDiagnostics()) };

  const context = { start, end, shape, targetKm, nearOrigin, openSpineRoles };
  const base = selectBestSet(pool, count, preferences, context);
  if (!allowExpansion || pool.length <= count) {
    return withSelectedItems(base, count);
  }

  let repaired = null;
  const maxRepairSize = Math.min(pool.length, MAX_SET_SIZE, count + MAX_REPAIR_ADDITIONS);
  for (let size = count + 1; size <= maxRepairSize; size += 1) {
    const candidate = selectBestSet(pool, size, preferences, context);
    if (!isSafeDayValueRepair(base.diagnostics, candidate.diagnostics)) continue;
    if (!repaired || compareTuple(scoreRepair(candidate.diagnostics), scoreRepair(repaired.diagnostics)) > 0) {
      repaired = candidate;
    }
  }

  if (!repaired) return withSelectedItems(base, count);
  return withSelectedItems(repaired, count, repairReasons(base.diagnostics, repaired.diagnostics));
}

function selectBestSet(pool, count, preferences, context) {
  if (!context.nearOrigin) return bestSetWithin(pool, count, preferences, context);
  // Leaving out a far repeat is worth it only when the day gets no longer:
  // several shops together may be the far part the day needs anyway.
  const plain = bestSetWithin(pool, count, preferences, { ...context, nearOrigin: false });
  return bestSetWithin(pool, count, preferences, context, plain.diagnostics.estimated_km);
}

function bestSetWithin(pool, count, preferences, context, maxKm = Infinity) {
  if (pool.length <= count) {
    return {
      subset: pool,
      diagnostics: describeSet(pool, preferences, context),
    };
  }
  const sets = [];
  for (const subset of combinations(pool, count)) {
    const diagnostics = describeSet(subset, preferences, context);
    if (diagnostics.estimated_km > maxKm) continue;
    sets.push({ subset, diagnostics, idKey: subset.map(({ item }) => stableId(item)).sort().join("|") });
  }
  const bestOf = (sightsFrom, limitKm) => sets.reduce((best, entry) => {
    if (entry.diagnostics.estimated_km > limitKm) return best;
    const score = scoreSet({ ...entry.diagnostics, sight_quality: sightQualityFrom(entry.subset, sightsFrom),
      world_sight_quality: sightQualityFrom(entry.subset, Math.max(3, sightsFrom)),
      major_sight_quality: sightQualityFrom(entry.subset, Math.max(2, sightsFrom)) });
    const order = best ? compareTuple(score, best.score) : 1;
    return order > 0 || (order === 0 && entry.idKey < best.idKey) ? { ...entry, score } : best;
  }, null);
  // The day without fame says how long this walk is. A sight then buys a
  // detour in proportion to how far people travel for it, best known first.
  let best = bestOf(Infinity, Infinity);
  if (best && sets.some(({ diagnostics }) => diagnostics.sight_quality > 0)) {
    const plainKm = best.diagnostics.estimated_km;
    for (const rank of [3, 2, 1]) {
      const limit = Math.max(best.diagnostics.estimated_km, plainKm + Math.max(SIGHT_DETOUR_KM[rank] * Math.min(1, Math.max(0, count - 2) / 3), plainKm * 0.25));
      // Three stops are one evening walk: no sight makes it a hike.
      const cap = count <= 3 ? Math.max(plainKm, SHORT_OUTING_KM) : Infinity;
      best = bestOf(rank, Math.min(limit, cap)) || best;
    }
  }
  return best || { subset: [], diagnostics: emptyDiagnostics() };
}

function withSelectedItems(result, baseCount, reasons = []) {
  return {
    selected: result.subset.map(({ item }) => item),
    diagnostics: withRepairDiagnostics(result.diagnostics, {
      applied: reasons.length > 0,
      baseCount,
      reasons,
    }),
  };
}

function withRepairDiagnostics(diagnostics, { applied = false, baseCount = 0, reasons = [] } = {}) {
  return {
    ...diagnostics,
    repair_applied: applied,
    base_candidate_count: baseCount,
    selected_candidate_count: diagnostics.candidate_count || 0,
    repair_reasons: [...reasons],
  };
}

function isSafeDayValueRepair(base, candidate) {
  if (!candidate.within_budget) return false;
  if (!candidate.daypart_walkable) return false;
  if (candidate.exact_preference_count < base.exact_preference_count) return false;
  if (candidate.spine_role_count < base.spine_role_count) return false;
  if (candidate.missing_preferences.length > base.missing_preferences.length) return false;

  const coverageGain =
    candidate.exact_preference_count > base.exact_preference_count ||
    candidate.missing_preferences.length < base.missing_preferences.length;
  const partialGain = candidate.partial_preference_count > base.partial_preference_count;
  const preferenceDepthGain = candidate.bounded_exact_hits > base.bounded_exact_hits;
  const structuralGain =
    candidate.daypart_count > base.daypart_count ||
    candidate.role_count > base.role_count ||
    candidate.unique_family_count > base.unique_family_count ||
    preferenceDepthGain;
  const walkingGain =
    base.under_target_km > 0 &&
    candidate.under_target_km <= base.under_target_km - MIN_WALKING_GAIN_KM;

  if (!coverageGain && !((partialGain || structuralGain) && walkingGain)) return false;
  if (!coverageGain && candidate.chain_count > base.chain_count) return false;
  if (
    !coverageGain &&
    candidate.duplicate_family_count > base.duplicate_family_count &&
    !preferenceDepthGain
  ) return false;
  return true;
}

function scoreRepair(diagnostics) {
  return [
    diagnostics.exact_preference_count,
    diagnostics.spine_role_count,
    diagnostics.partial_preference_count,
    diagnostics.within_budget ? 1 : 0,
    diagnostics.daypart_walkable ? 1 : 0,
    diagnostics.within_target_band ? 1 : 0,
    -diagnostics.missing_preferences.length,
    -diagnostics.candidate_count,
    -diagnostics.under_target_km,
    diagnostics.daypart_count,
    diagnostics.role_count,
    diagnostics.unique_family_count,
    -diagnostics.chain_count,
    -diagnostics.duplicate_family_count,
    -diagnostics.longest_leg_km,
  ];
}

function repairReasons(base, repaired) {
  const reasons = [];
  if (repaired.exact_preference_count > base.exact_preference_count) reasons.push("adds_requested_coverage");
  if (repaired.partial_preference_count > base.partial_preference_count) reasons.push("adds_partial_coverage");
  if (repaired.bounded_exact_hits > base.bounded_exact_hits) reasons.push("adds_requested_depth");
  if (repaired.daypart_count > base.daypart_count) reasons.push("adds_daypart");
  if (repaired.role_count > base.role_count) reasons.push("adds_route_role");
  if (repaired.unique_family_count > base.unique_family_count) reasons.push("adds_candidate_family");
  if (repaired.under_target_km <= base.under_target_km - MIN_WALKING_GAIN_KM) reasons.push("uses_walking_target");
  return reasons;
}

// Two major sights carry a day on foot. Past that, more fame is a checklist,
// so it stops counting and everyday quality decides.
const MAX_SIGHT_QUALITY = 6;

// The reservoir's first pick carries its role. For a table that pick is often
// the one whose hours happen to be stated, so a format every city has does not
// carry the meal, and a kitchen of the place itself does.
const carriesSpine = item => (item.reservoirSpine === true && item.tableRank !== EVERYDAY_RANK) || item.tableRank === 0;

// Extra walking a sight may add to the day that would do without it, by rank:
// all of it from five stops, a third of it on an evening of three.
const SIGHT_DETOUR_KM = { 1: 0.5, 2: 2, 3: 4 };
const SHORT_OUTING_KM = 4;
const sightQualityFrom = (entries, rank) => Math.min(MAX_SIGHT_QUALITY, entries.reduce((sum, { item }) => {
  const own = significanceRank(item.significance);
  return sum + (own >= rank ? own : 0);
}, 0));

// Roles whose first pick leads because it is widely known, not because it is
// better documented. There any admitted place of the role can carry the role;
// how known it is counts as a sight, within its detour.
function spineRolesHeldByFame(ranked) {
  return new Set((Array.isArray(ranked) ? ranked : []).filter(({ item }) => item?.reservoirSpine === true && significanceRank(item.significance) > 0)
    .flatMap(({ item }) => routeRoles(item)));
}

function describeSet(entries, preferences, { start, end, shape, targetKm, nearOrigin = false, openSpineRoles = new Set() }) {
  const exactByPreference = new Map(preferences.map((preference) => [preference, 0]));
  const partialByPreference = new Map(preferences.map((preference) => [preference, 0]));
  const spineRoles = new Set();
  const roles = new Set();
  const dayparts = new Set();
  const families = new Map();
  let spineCount = 0;
  let chainCount = 0;
  let localQuality = 0;
  let trustQuality = 0;
  let operationalQuality = 0;
  let individualScore = 0;
  let sightQuality = 0;
  let tableQuality = 0;

  for (const { item, score } of entries) {
    const covered = candidatePreferences(item, "coveredPreferences", "covered_preferences");
    const partial = candidatePreferences(item, "partialPreferences", "partial_preferences");
    for (const preference of preferences) {
      if (covered.includes(preference)) exactByPreference.set(preference, exactByPreference.get(preference) + 1);
      else if (partial.includes(preference)) partialByPreference.set(preference, partialByPreference.get(preference) + 1);
    }

    const candidateRoles = routeRoles(item);
    for (const role of candidateRoles) {
      roles.add(role);
      dayparts.add(daypartSlotForRole(role));
      if (carriesSpine(item) || openSpineRoles.has(role)) spineRoles.add(role);
    }
    if (item.reservoirSpine === true) spineCount += 1;
    if (item.chain === true) chainCount += 1;
    const family = candidateFamily(item);
    if (family) families.set(family, (families.get(family) || 0) + 1);
    const feelRank = Number.isFinite(item.localFeelRank) ? item.localFeelRank : item.chain === true ? 2 : 0;
    localQuality += Math.max(0, 3 - feelRank);
    trustQuality += candidateTrustRank(item);
    sightQuality += significanceRank(item.significance);
    if (Number.isFinite(item.tableRank)) tableQuality += [1, 0, -0.5, -1][item.tableRank] ?? 0;
    operationalQuality += operationalRank(item);
    individualScore += Number.isFinite(score) ? score : 0;
  }

  const exactPreferenceCount = [...exactByPreference.values()].filter((count) => count > 0).length;
  const partialPreferenceCount = [...partialByPreference.entries()].filter(
    ([preference, count]) => count > 0 && exactByPreference.get(preference) === 0,
  ).length;
  const boundedExactHits = [...exactByPreference.values()].reduce((sum, count) => sum + Math.min(2, count), 0);
  const items = entries.map(({ item }) => item);
  const geometry = approximateDayGeometry(items, { start, end, shape });
  const proximityOrder = approximateProximityOrder(items, { start });
  const daypartOrder = approximateDaypartPostPass(proximityOrder);
  const proximityChainKm = approximateSelectedChainKm(proximityOrder);
  const daypartChainKm = approximateSelectedChainKm(daypartOrder);
  const daypartWalkable = daypartChainKm <= Math.max(
    proximityChainKm * DAYPART_STOP_CHAIN_TOLERANCE,
    proximityChainKm + DAYPART_STOP_CHAIN_SLACK_KM,
  );
  const target = Number.isFinite(targetKm) && targetKm > 0 ? targetKm : null;
  const targetBand = resolveAgnosticWalkingTargetBand(target);
  const budgetLimit = targetBand?.ceilingKm ?? null;
  const targetFloor = targetBand?.floorKm ?? null;
  const withinBudget = budgetLimit === null || geometry.estimated_km <= budgetLimit;
  const withinTargetBand =
    targetFloor === null || (geometry.estimated_km >= targetFloor && geometry.estimated_km <= budgetLimit);
  const overBudgetKm = budgetLimit === null ? 0 : Math.max(0, geometry.estimated_km - budgetLimit);
  const underTargetKm = targetFloor === null ? 0 : Math.max(0, targetFloor - geometry.estimated_km);
  // Without a target, only the walking beyond an easy day counts against a set;
  // with one, prefer the closest coherent set rather than the shortest.
  const targetDistanceKm = target === null
    ? Math.max(0, geometry.estimated_km - EASY_LOOP_KM) : Math.abs(target - geometry.estimated_km);
  const longLegKm = target === null
    ? Math.max(0, geometry.longest_leg_km - EASY_LEG_KM) : geometry.longest_leg_km;
  const duplicateFamilyCount = [...families.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0);
  const coveredPreferences = preferences.filter((preference) => exactByPreference.get(preference) > 0);
  const partialPreferences = preferences.filter(
    (preference) => exactByPreference.get(preference) === 0 && partialByPreference.get(preference) > 0,
  );
  const missingPreferences = preferences.filter(
    (preference) => exactByPreference.get(preference) === 0 && partialByPreference.get(preference) === 0,
  );

  return {
    candidate_count: entries.length,
    exact_preference_count: exactPreferenceCount,
    partial_preference_count: partialPreferenceCount,
    bounded_exact_hits: boundedExactHits,
    spine_role_count: spineRoles.size,
    spine_candidate_count: spineCount,
    role_count: roles.size,
    daypart_count: dayparts.size,
    unique_family_count: families.size,
    duplicate_family_count: duplicateFamilyCount,
    chain_count: chainCount,
    world_sight_quality: sightQualityFrom(entries, 3),
    sight_quality: Math.min(MAX_SIGHT_QUALITY, sightQuality),
    local_quality: localQuality + tableQuality,
    trust_quality: trustQuality,
    operational_quality: operationalQuality,
    within_budget: withinBudget,
    daypart_walkable: daypartWalkable,
    daypart_drift_km: round(Math.max(0, daypartChainKm - proximityChainKm)),
    within_target_band: withinTargetBand,
    target_floor_km: round(targetFloor),
    over_budget_km: round(overBudgetKm),
    under_target_km: round(underTargetKm),
    target_distance_km: round(targetDistanceKm),
    long_walk_km: target === null ? round(targetDistanceKm) : 0,
    estimated_km: geometry.estimated_km,
    longest_leg_km: geometry.longest_leg_km,
    long_leg_km: round(longLegKm),
    same_spot_pairs: countSameSpotPairs(items),
    far_repeat_count: nearOrigin && target === null ? countFarRepeats(items, preferences, start) : 0,
    individual_score: round(individualScore),
    ordered_candidate_ids: geometry.ordered_candidate_ids,
    covered_preferences: coveredPreferences,
    partial_preferences: partialPreferences,
    missing_preferences: missingPreferences,
  };
}

// Higher is better. Coverage and the reservoir's admitted spine are hard
// product constraints. Geometry then rejects implausible sets before marginal
// trust/score gains, while a farther candidate may still win when it adds a
// genuinely missing requested preference or daypart.
function scoreSet(diagnostics) {
  return [
    diagnostics.exact_preference_count,
    diagnostics.spine_role_count,
    diagnostics.partial_preference_count,
    diagnostics.within_budget ? 1 : 0,
    -diagnostics.far_repeat_count,
    // Its detour is already bounded (SIGHT_DETOUR_KM), so a major sight is not
    // lost to a tidier order of lesser places, nor the one everybody comes for
    // to several lesser sights.
    diagnostics.world_sight_quality,
    diagnostics.major_sight_quality || 0,
    diagnostics.daypart_walkable ? 1 : 0,
    diagnostics.daypart_count,
    diagnostics.within_target_band ? 1 : 0,
    diagnostics.sight_quality,
    // Three stops are an evening or an errand: one more hit for an interest that
    // is already served is not worth half a kilometre of it.
    diagnostics.candidate_count <= 3 ? -Math.round((diagnostics.long_walk_km || 0) * 2) : 0,
    diagnostics.bounded_exact_hits,
    diagnostics.role_count,
    diagnostics.unique_family_count,
    -diagnostics.same_spot_pairs,
    diagnostics.local_quality,
    diagnostics.operational_quality,
    diagnostics.trust_quality,
    -diagnostics.duplicate_family_count,
    -diagnostics.chain_count,
    -diagnostics.over_budget_km,
    -diagnostics.under_target_km,
    -diagnostics.target_distance_km,
    -diagnostics.long_leg_km,
    diagnostics.individual_score,
    diagnostics.spine_candidate_count,
  ];
}

function countSameSpotPairs(items) {
  let pairs = 0;
  for (let left = 0; left < items.length; left += 1) {
    for (let right = left + 1; right < items.length; right += 1) {
      if (haversineKm(items[left], items[right]) < SAME_SPOT_KM) pairs += 1;
    }
  }
  return pairs;
}

// Far stops whose every requested interest a nearer stop in the set serves at
// least as exactly, so the only place for an interest is never counted.
function countFarRepeats(items, preferences, start) {
  if (!preferences.length || !finitePoint(start)) return 0;
  const places = items.map((item) => {
    const exact = candidatePreferences(item, "coveredPreferences", "covered_preferences");
    const partial = candidatePreferences(item, "partialPreferences", "partial_preferences");
    return { km: haversineKm(start, item), exact, any: [...exact, ...partial] };
  });
  return places.filter((far) => far.km > FAR_REPEAT_KM && preferences.every((preference) => {
    const key = far.exact.includes(preference) ? "exact" : "any";
    return !far[key].includes(preference) || places.some((near) => near.km < far.km && near[key].includes(preference));
  })).length;
}

function approximateDayGeometry(items, { start, end, shape }) {
  const byDaypart = new Map();
  for (const item of items) {
    const slot = Math.min(...routeRoles(item).map(daypartSlotForRole), 2);
    if (!byDaypart.has(slot)) byDaypart.set(slot, []);
    byDaypart.get(slot).push(item);
  }

  const ordered = [];
  let cursor = finitePoint(start);
  for (const slot of [...byDaypart.keys()].sort((left, right) => left - right)) {
    const remaining = byDaypart.get(slot).slice();
    while (remaining.length) {
      let index = 0;
      if (cursor) {
        for (let candidateIndex = 1; candidateIndex < remaining.length; candidateIndex += 1) {
          const candidateDistance = haversineKm(cursor, remaining[candidateIndex]);
          const currentDistance = haversineKm(cursor, remaining[index]);
          if (
            candidateDistance < currentDistance ||
            (candidateDistance === currentDistance && stableId(remaining[candidateIndex]) < stableId(remaining[index]))
          ) {
            index = candidateIndex;
          }
        }
      } else {
        remaining.sort((left, right) => stableId(left).localeCompare(stableId(right)));
      }
      const [next] = remaining.splice(index, 1);
      ordered.push(next);
      cursor = next;
    }
  }

  const points = [];
  if (finitePoint(start)) points.push(start);
  points.push(...ordered);
  if (shape === "arc" && finitePoint(end)) points.push(end);
  else if (shape === "loop" && finitePoint(start)) points.push(start);

  let total = 0;
  let longest = 0;
  for (let index = 1; index < points.length; index += 1) {
    const leg = haversineKm(points[index - 1], points[index]) * WALKING_DISTANCE_FACTOR;
    total += leg;
    longest = Math.max(longest, leg);
  }
  return {
    estimated_km: round(total),
    longest_leg_km: round(longest),
    selected_chain_km: approximateSelectedChainKm(ordered),
    ordered_candidate_ids: ordered.map(stableId),
  };
}

function approximateProximityOrder(items, { start }) {
  const remaining = items.slice();
  const ordered = [];
  let cursor = finitePoint(start);

  while (remaining.length) {
    let index = 0;
    if (cursor) {
      for (let candidateIndex = 1; candidateIndex < remaining.length; candidateIndex += 1) {
        const candidateDistance = haversineKm(cursor, remaining[candidateIndex]);
        const currentDistance = haversineKm(cursor, remaining[index]);
        if (
          candidateDistance < currentDistance ||
          (candidateDistance === currentDistance && stableId(remaining[candidateIndex]) < stableId(remaining[index]))
        ) {
          index = candidateIndex;
        }
      }
    } else {
      remaining.sort((left, right) => stableId(left).localeCompare(stableId(right)));
    }
    const [next] = remaining.splice(index, 1);
    ordered.push(next);
    cursor = next;
  }

  return ordered;
}

function approximateDaypartPostPass(items) {
  return items
    .map((item, index) => ({ item, index, slot: candidateDaypartSlot(item) }))
    .sort((left, right) => left.slot - right.slot || left.index - right.index)
    .map(({ item }) => item);
}

function candidateDaypartSlot(item) {
  const slots = routeRoles(item).map(daypartSlotForRole).filter(Number.isFinite);
  return slots.length ? Math.min(...slots) : 2;
}

function approximateSelectedChainKm(items) {
  let total = 0;
  for (let index = 1; index < items.length; index += 1) {
    total += haversineKm(items[index - 1], items[index]) * WALKING_DISTANCE_FACTOR;
  }
  return Number(total.toFixed(1));
}

function candidatePreferences(item, camelKey, snakeKey) {
  const hasExplicitFit = Array.isArray(item?.[camelKey]) || Array.isArray(item?.[snakeKey]);
  const values = Array.isArray(item?.[camelKey])
    ? item[camelKey]
    : Array.isArray(item?.[snakeKey])
      ? item[snakeKey]
      : camelKey === "coveredPreferences" && !hasExplicitFit && Array.isArray(item?.tags)
        ? item.tags
        : [];
  return normalizePreferences(values);
}

function buildEvaluationPool(ranked, preferences, limit) {
  const requestedRepresentatives = [];
  for (const preference of preferences) {
    const exact = ranked.find(({ item }) =>
      candidatePreferences(item, "coveredPreferences", "covered_preferences").includes(preference),
    );
    const adjacent = exact
      ? null
      : ranked.find(({ item }) =>
          candidatePreferences(item, "partialPreferences", "partial_preferences").includes(preference),
        );
    if (exact || adjacent) requestedRepresentatives.push(exact || adjacent);
  }

  const selected = [];
  const seen = new Set();
  for (const entry of [...requestedRepresentatives, ...ranked]) {
    const id = stableId(entry.item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    selected.push(entry);
    if (selected.length >= limit) break;
  }
  return selected;
}

// Initial and priority selection use the same finite, on-intent,
// coverage-aware pool. Retained commitments may enlarge the input reservoir;
// the exhaustive search still evaluates at most twelve candidates.
function buildAgnosticEvaluationPool({ rankedCandidates = [], requestedPreferences = [],
  poolLimit = DEFAULT_POOL_LIMIT } = {}) {
  const preferences = normalizePreferences(requestedPreferences);
  const ranked = uniqueRankedCandidates(rankedCandidates)
    .filter(({ item }) => finitePoint(item) && matchesPreferenceFocus(item, preferences))
    .sort(compareRankedCandidates);
  return buildEvaluationPool(ranked, preferences,
    clampInteger(poolLimit, DEFAULT_POOL_LIMIT, DEFAULT_POOL_LIMIT));
}

function compareRankedCandidates(left, right) {
  return right.score - left.score || stableId(left.item).localeCompare(stableId(right.item));
}

function candidateFamily(item) {
  return normalizeToken(item?.type || item?.candidateKind || item?.candidate_kind || routeRoles(item)[0]);
}

function routeRoles(item) {
  const roles = Array.isArray(item?.routeRoles)
    ? item.routeRoles
    : Array.isArray(item?.route_roles)
      ? item.route_roles
      : item?.role
        ? [item.role]
        : [];
  return [...new Set(roles.map(normalizeToken).filter(Boolean))];
}

function candidateTrustRank(item) {
  const confidence = item?.trust?.confidence || item?.confidence;
  const confidenceRank = { high: 3, strong: 3, medium: 2, low: 1, needs_review: 0 }[String(confidence)] || 0;
  return confidenceRank + (item?.trust?.human_verified === true ? 2 : 0) + (item?.candidateOrigin === "curated_catalog" ? 2 : 0);
}

function operationalRank(item) {
  const rank = Number.isFinite(item?.operationalViabilityRank)
    ? item.operationalViabilityRank
    : Number.isFinite(item?.operational_viability?.rank)
      ? item.operational_viability.rank
      : null;
  return rank === null ? 0 : Math.max(0, 3 - rank);
}

function uniqueRankedCandidates(entries) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = entry?.item;
    const id = stableId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ item, score: Number(entry.score) || 0 });
  }
  return out;
}

function* combinations(values, size, start = 0, prefix = []) {
  if (prefix.length === size) {
    yield prefix;
    return;
  }
  for (let index = start; index <= values.length - (size - prefix.length); index += 1) {
    yield* combinations(values, size, index + 1, [...prefix, values[index]]);
  }
}

function compareTuple(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function normalizePreferences(values) {
  const normalized = normalizeUserIntents(Array.isArray(values) ? values : []);
  // Keep unknown tokens visible as missing evidence instead of silently
  // dropping them, while comparing every known alias in the spine's canonical
  // intent space (culture -> museums, views -> scenic, nightlife -> bars).
  return [...new Set([...normalized.intents, ...normalized.unmapped])];
}

function normalizeToken(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function stableId(item) {
  const id = item?.id || item?.candidate_id || item?.place_id;
  return id == null ? "" : String(id);
}

function finitePoint(value) {
  return value && Number.isFinite(value.lat) && Number.isFinite(value.lng) ? value : null;
}

function haversineKm(left, right) {
  const leftPoint = finitePoint(left);
  const rightPoint = finitePoint(right);
  if (!leftPoint || !rightPoint) return Number.POSITIVE_INFINITY;
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const lat1 = toRad(leftPoint.lat);
  const lat2 = toRad(rightPoint.lat);
  const dLat = toRad(rightPoint.lat - leftPoint.lat);
  const dLng = toRad(rightPoint.lng - leftPoint.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function clampInteger(value, fallback, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) return Math.min(Math.max(0, fallback), max);
  return Math.min(Math.trunc(number), max);
}

function round(value) {
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
}

function emptyDiagnostics() {
  return {
    candidate_count: 0,
    exact_preference_count: 0,
    partial_preference_count: 0,
    bounded_exact_hits: 0,
    spine_role_count: 0,
    spine_candidate_count: 0,
    role_count: 0,
    daypart_count: 0,
    unique_family_count: 0,
    duplicate_family_count: 0,
    chain_count: 0,
    local_quality: 0,
    trust_quality: 0,
    operational_quality: 0,
    within_budget: true,
    daypart_walkable: true,
    daypart_drift_km: 0,
    within_target_band: true,
    target_floor_km: 0,
    over_budget_km: 0,
    under_target_km: 0,
    target_distance_km: 0,
    estimated_km: 0,
    longest_leg_km: 0,
    long_leg_km: 0,
    same_spot_pairs: 0,
    far_repeat_count: 0,
    individual_score: 0,
    ordered_candidate_ids: [],
    covered_preferences: [],
    partial_preferences: [],
    missing_preferences: [],
  };
}

module.exports = {
  selectAgnosticCandidateSet,
  spineRolesHeldByFame,
  buildAgnosticEvaluationPool,
  candidateTrustRank,
};
