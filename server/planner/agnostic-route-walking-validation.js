/**
 * Agnostic route walking-budget validation (#261).
 *
 * Validates the EXISTING experimental candidate stop order (from #259/#260)
 * against walking distance, leg count, and budget constraints using the shared
 * walking-router contract. This is a VALIDATION step, not an optimizer:
 *
 *   - it routes the stops in the SUPPLIED candidate order — it never reorders,
 *     optimizes, nearest-neighbours, or picks a "best"/"fastest"/"shortest" path;
 *   - it produces honest walking-distance/minute ESTIMATES (heuristic or OSRM),
 *     never a live arrival time;
 *   - it fails closed: if the router can't run, returns invalid leg/path data, or
 *     the order blows the walking budget, it returns explicit blockers and no
 *     validated result — the caller then leaves the baseline route unchanged.
 *
 * Pure except for the awaited (injectable) walking router. Deterministic given
 * its inputs; the default router runs in heuristic mode (no network).
 */

const { routeWalkingPath } = require("../walking-router");
const { pointKey, snapLimitKm } = require("./area-places");

// Conservative, easy-to-defend budgets. A very active full day on foot is well
// under this total; a single uninterrupted leg longer than the per-leg cap is
// not an honest "walk between stops". Overridable for tests via `budget`.
const DEFAULT_TOTAL_WALK_BUDGET_KM = 25;
const DEFAULT_MAX_LEG_BUDGET_KM = 6;
// The product's 4/6/9 km choices are approximate targets, not exact caps. Let a
// coherent day run modestly long, but do not let the independent 25 km safety
// ceiling make the selected profile meaningless. This mirrors the route
// engine's bounded daypart-order tolerance.
const TARGET_WALK_TOLERANCE_RATIO = 1.35;
const MIN_TARGET_WALK_TOLERANCE_KM = 0.8;

function isFiniteCoordinate(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function failed(blockers, checks) {
  return { valid: false, blockers, checks, result: null };
}

function isValidPathPoint(point) {
  return Boolean(point) && isFiniteCoordinate(point.lat, point.lng);
}

function pointDistanceKm(a, b) {
  const rad = Math.PI / 180;
  const latDelta = (b.lat - a.lat) * rad;
  const lngDelta = (b.lng - a.lng) * rad;
  const value = Math.sin(latDelta / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(lngDelta / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(value)));
}

function pathVisitsStops(path, points) {
  if (pointDistanceKm(path[0], points[0]) > snapLimitKm(points[0]) ||
      pointDistanceKm(path[path.length - 1], points[points.length - 1]) > snapLimitKm(points[points.length - 1])) return false;
  let cursor = 0;
  for (const point of points) {
    while (cursor < path.length && pointDistanceKm(path[cursor], point) > snapLimitKm(point)) cursor += 1;
    if (cursor === path.length) return false;
  }
  return true;
}

/**
 * @param {object} params
 * @param {Array<{lat:number,lng:number,label?:string}>} params.stops  ordered candidate stops
 * @param {Function} [params.walkingRouter]  injected router (defaults to routeWalkingPath)
 * @param {object} [params.walkingConfig]    passed through to the router; `areaPoints` (area-places.js) names stops that are areas
 * @param {boolean} [params.waitForRateSlot] allow one idle cooldown before a comparison
 * @param {{totalKm?:number,maxLegKm?:number}} [params.budget]
 * @param {number|null} [params.targetKm] approximate user-selected walking profile
 * @returns {Promise<{valid:boolean, blockers:string[], checks:object, result:object|null}>}
 */
async function validateAgnosticWalkingOrder({ stops, walkingRouter, walkingConfig = {}, budget = {}, targetKm = null,
  waitForRateSlot = false } = {}) {
  const resolvedBudget = resolveAgnosticWalkingBudget({ budget, targetKm });
  const totalBudgetKm = resolvedBudget.totalKm;
  const maxLegBudgetKm = resolvedBudget.maxLegKm;
  const router = typeof walkingRouter === "function" ? walkingRouter : routeWalkingPath;

  const orderedStops = Array.isArray(stops) ? stops : [];
  const checks = {
    stop_count: orderedStops.length,
    total_budget_km: totalBudgetKm,
    max_leg_budget_km: maxLegBudgetKm,
    budget_source: resolvedBudget.source,
    target_walk_km: resolvedBudget.targetKm,
  };

  // 1. Need at least an ordered pair, each with finite in-range coordinates.
  if (orderedStops.length < 2) {
    return failed(["invalid_walking_coordinates"], checks);
  }
  const points = orderedStops.map((stop) => ({
    lat: Number(stop.lat),
    lng: Number(stop.lng),
    label: stop.label || null,
    ...(walkingConfig?.areaPoints?.has(pointKey(stop)) ? { area: true } : {}),
  }));
  if (!points.every((point) => isFiniteCoordinate(point.lat, point.lng))) {
    return failed(["invalid_walking_coordinates"], checks);
  }

  // 2. Route the points in the SUPPLIED order. No optimization / reordering.
  let result;
  try {
    result = await router(points, { walkingConfig, ...(waitForRateSlot ? { waitForRateSlot } : {}) });
  } catch (_error) {
    return failed(["walking_route_unavailable"], checks);
  }
  if (!result || !Array.isArray(result.legs)) {
    return failed(["walking_route_unavailable"], checks);
  }

  // 3. Exactly stops.length - 1 legs.
  if (result.legs.length !== points.length - 1) {
    return failed(["invalid_walking_leg_count"], { ...checks, leg_count: result.legs.length });
  }

  // 4. Every leg must have finite, non-negative distance + walking minutes.
  // Retain the existing numeric-string seam for injected/legacy routers, but
  // never coerce absent facts (especially null) into a measured zero.
  const metric = value => value === null || value === undefined || typeof value === 'boolean'
    || (typeof value === 'string' && !value.trim()) ? NaN : Number(value);
  const legDistances = result.legs.map((leg) => metric(leg?.distance_km));
  const legMinutes = result.legs.map((leg) => metric(leg?.estimated_walk_minutes));
  const hasValidLegDistances = legDistances.every((value) => Number.isFinite(value) && value >= 0);
  const hasValidLegMinutes = legMinutes.every((value) => Number.isFinite(value) && value >= 0);
  if (!hasValidLegDistances || !hasValidLegMinutes) {
    return failed(["walking_validation_failed"], { ...checks, leg_count: result.legs.length });
  }

  // 5. Path geometry is part of the walking-router contract. Do not fabricate it
  // here: a missing/invalid path means the route is not walking-validated.
  if (
    !Array.isArray(result.pathPoints) ||
    result.pathPoints.length < points.length ||
    !result.pathPoints.every(isValidPathPoint) ||
    !pathVisitsStops(result.pathPoints, points)
  ) {
    return failed(["invalid_walking_path_points"], { ...checks, leg_count: result.legs.length });
  }

  const hasRouterEstimatedKm = Object.prototype.hasOwnProperty.call(result, "estimatedKm");
  if (hasRouterEstimatedKm && (!Number.isFinite(result.estimatedKm) || result.estimatedKm < 0)) {
    return failed(["walking_validation_failed"], { ...checks, leg_count: result.legs.length });
  }

  const legSumKm = legDistances.reduce((sum, value) => sum + value, 0);
  // Native adapters round each leg and the total independently to 0.1 km.
  // Permit only that accumulated rounding error, not contradictory metrics.
  const roundingToleranceKm = (legDistances.length + 1) * 0.05 + 1e-9;
  if (hasRouterEstimatedKm && Math.abs(result.estimatedKm - legSumKm) > roundingToleranceKm) {
    return failed(["walking_validation_failed"], { ...checks, leg_count: result.legs.length });
  }
  // The polyline is an independent lower bound on distance: visiting the
  // stops in order does not make an arbitrarily long detour trustworthy.
  const pathLengthKm = result.pathPoints.slice(1).reduce((sum, point, index) =>
    sum + pointDistanceKm(result.pathPoints[index], point), 0);
  const attestedKm = Math.max(hasRouterEstimatedKm ? result.estimatedKm : 0, legSumKm);
  // Allow independent metric rounding, endpoint snapping and a 1% spherical
  // geometry approximation; never silently expand acquisition/user budgets.
  const pathToleranceKm = roundingToleranceKm + snapLimitKm(points[0]) + snapLimitKm(points[points.length - 1]) + attestedKm * 0.01;
  if (!Number.isFinite(pathLengthKm) || pathLengthKm > attestedKm + pathToleranceKm) {
    return failed(["walking_validation_failed"], { ...checks, leg_count: result.legs.length });
  }
  // Neither a lower rounded total nor a slightly longer accepted polyline may
  // bypass the user's walking budget.
  const rawTotalKm = Math.max(attestedKm, pathLengthKm);
  const totalKm = Number(rawTotalKm.toFixed(1));
  const maxLegKm = Math.max(...legDistances);
  const totalMinutes = legMinutes.reduce((sum, value) => sum + value, 0);

  const fullChecks = {
    ...checks,
    leg_count: result.legs.length,
    total_walk_km: totalKm,
    max_leg_km: Number(maxLegKm.toFixed(1)),
    total_estimated_walk_minutes: totalMinutes,
    walking_source: result.source || null,
    fallback_used: Boolean(result.fallbackUsed),
  };

  // 5. Budget gates (total + per-leg).
  // The measured legs go with a refusal, so the day can be cut where the walk
  // breaks (walkable-part.js).
  // Check the unrounded distance with a scale-dependent floating-point bound,
  // not a fixed allowance in kilometres. Display rounding never grants budget.
  const budgetPrecisionKm = Number.EPSILON * totalBudgetKm * 8;
  if (!Number.isFinite(rawTotalKm) || rawTotalKm > totalBudgetKm + budgetPrecisionKm) {
    return { valid: false, blockers: ["walking_budget_exceeded"], checks: fullChecks, result: null, legs_km: legDistances };
  }
  if (maxLegKm > maxLegBudgetKm) {
    return { valid: false, blockers: ["walking_leg_budget_exceeded"], checks: fullChecks, result: null, legs_km: legDistances };
  }

  return {
    valid: true,
    blockers: [],
    checks: fullChecks,
    result: {
      source: result.source || null,
      ...(result.source === "osrm" && result.mode === "walking" && !result.fallbackUsed
        ? { mode: "walking", ...(result.attribution ? { attribution: result.attribution } : {}) }
        : {}),
      estimatedKm: totalKm,
      legs: result.legs,
      pathPoints: result.pathPoints,
      fallbackUsed: Boolean(result.fallbackUsed),
    },
  };
}

function resolveAgnosticWalkingBudget({ budget = {}, targetKm = null } = {}) {
  const explicitTotalKm = Number.isFinite(budget.totalKm) && budget.totalKm > 0
    ? budget.totalKm
    : null;
  const normalizedTargetKm = Number.isFinite(targetKm) && targetKm > 0
    ? targetKm
    : null;
  const targetAwareTotalKm = normalizedTargetKm === null
    ? null
    : Number(
        Math.min(
          DEFAULT_TOTAL_WALK_BUDGET_KM,
          Math.max(
            normalizedTargetKm * TARGET_WALK_TOLERANCE_RATIO,
            normalizedTargetKm + MIN_TARGET_WALK_TOLERANCE_KM,
          ),
        ).toFixed(1),
      );

  return {
    totalKm: explicitTotalKm ?? targetAwareTotalKm ?? DEFAULT_TOTAL_WALK_BUDGET_KM,
    maxLegKm: Number.isFinite(budget.maxLegKm) && budget.maxLegKm > 0
      ? budget.maxLegKm
      : DEFAULT_MAX_LEG_BUDGET_KM,
    targetKm: normalizedTargetKm,
    source: explicitTotalKm !== null
      ? "explicit_budget"
      : targetAwareTotalKm !== null
        ? "walking_target_tolerance"
        : "default_safety_budget",
  };
}

module.exports = {
  validateAgnosticWalkingOrder,
  resolveAgnosticWalkingBudget,
  DEFAULT_TOTAL_WALK_BUDGET_KM,
  DEFAULT_MAX_LEG_BUDGET_KM,
  TARGET_WALK_TOLERANCE_RATIO,
  MIN_TARGET_WALK_TOLERANCE_KM,
};
