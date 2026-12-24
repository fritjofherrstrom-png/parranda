/**
 * Presentation-only bridge between the authoritative primary route and the
 * broader district candidate structure. It never promotes candidates into the
 * route: suggestions are deduped, distance-bounded context around real route
 * stops and remain separate from Maps directions.
 */

const EARTH_RADIUS_KM = 6371;

const PLANNER_INTENT_ALIASES = Object.freeze({
  scenic: "views",
  museums: "culture",
  coffee: "fika",
  bars: "nightlife",
  vintage: "second_hand",
});

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizedName(stop) {
  const name = text(stop && (stop.label || stop.name));
  return name ? name.toLocaleLowerCase().replace(/\s+/g, " ") : null;
}

function stableIds(stop) {
  return [stop && stop.id, stop && stop.place_id, stop && stop.candidate_id]
    .filter((value) => value != null && String(value).trim())
    .map((value) => String(value).trim());
}

function coordinates(stop) {
  if (!stop || !Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return null;
  return { lat: stop.lat, lng: stop.lng };
}

function distanceKm(a, b) {
  const first = coordinates(a);
  const second = coordinates(b);
  if (!first || !second) return null;
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(second.lat - first.lat);
  const dLng = toRad(second.lng - first.lng);
  const lat1 = toRad(first.lat);
  const lat2 = toRad(second.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

function localFeelRank(stop) {
  if (Number.isFinite(stop && stop.local_feel_rank)) {
    return Math.max(0, Math.min(3, stop.local_feel_rank));
  }
  return stop && stop.chain === true ? 2 : 0;
}

/**
 * Returns optional context near the route, never route stops.
 *
 * - exact stable-id or normalized-name matches with route stops are excluded;
 * - candidates must have coordinates and be within maxDistanceKm of a route stop;
 * - at most one suggestion is shown per route stop, preventing one dense area
 *   from taking over the day;
 * - explicit local-feel evidence is preferred before proximity; branded chains
 *   remain available as sparse fallback rather than being banned;
 * - final output order follows route order, then stable source order.
 */
export function buildRouteContextSuggestions(routeStops, areas, options = {}) {
  const route = (Array.isArray(routeStops) ? routeStops : []).filter((stop) => coordinates(stop));
  if (!route.length) return [];

  const limit = Math.max(0, Math.min(Number.isInteger(options.limit) ? options.limit : 3, 6));
  const maxDistanceKm = Number.isFinite(options.maxDistanceKm) ? Math.max(0, options.maxDistanceKm) : 1.5;
  if (!limit) return [];

  const routeIds = new Set(route.flatMap(stableIds));
  const routeNames = new Set(route.map(normalizedName).filter(Boolean));
  const seenIds = new Set();
  const seenNames = new Set();
  const candidates = [];

  (Array.isArray(areas) ? areas : []).forEach((area, areaIndex) => {
    (Array.isArray(area && area.stops) ? area.stops : []).forEach((stop, sourceIndex) => {
      if (stop?.selected_day_hours?.status === "closed") return;
      const name = normalizedName(stop);
      const ids = stableIds(stop);
      if (!name || !coordinates(stop)) return;
      if (ids.some((id) => routeIds.has(id)) || routeNames.has(name)) return;
      if (ids.some((id) => seenIds.has(id)) || seenNames.has(name)) return;

      let nearest = null;
      route.forEach((routeStop, routeIndex) => {
        const km = distanceKm(stop, routeStop);
        if (km == null || (nearest && nearest.distance_km <= km)) return;
        nearest = { route_stop_index: routeIndex, route_stop: routeStop, distance_km: km };
      });
      if (!nearest || nearest.distance_km > maxDistanceKm) return;

      ids.forEach((id) => seenIds.add(id));
      seenNames.add(name);
      candidates.push({
        ...stop,
        area_index: areaIndex,
        source_index: sourceIndex,
        daypart_hint: area && area.daypart_hint ? area.daypart_hint : null,
        covers: Array.isArray(area && area.covers) ? area.covers.slice() : [],
        route_stop_index: nearest.route_stop_index,
        route_stop_name: text(nearest.route_stop && (nearest.route_stop.label || nearest.route_stop.name)),
        distance_km: nearest.distance_km,
      });
    });
  });

  candidates.sort((a, b) =>
    localFeelRank(a) - localFeelRank(b) ||
    a.route_stop_index - b.route_stop_index ||
    a.distance_km - b.distance_km ||
    a.area_index - b.area_index ||
    a.source_index - b.source_index ||
    String(a.id || a.name).localeCompare(String(b.id || b.name)),
  );

  // Optional context is editorial discovery, not route coverage: never pad a
  // local set with a branded-chain suggestion merely to fill the display limit.
  // A chain remains an honest sparse fallback when it is the ONLY nearby
  // evidence, matching the route reservoir's fail-soft policy without making a
  // generic chain look like an extra Parranda recommendation in a rich place.
  const localCandidates = candidates.filter((candidate) => localFeelRank(candidate) < 2);
  const selectableCandidates = localCandidates.length ? localCandidates : candidates;

  const usedRouteStops = new Set();
  const selected = [];
  for (const candidate of selectableCandidates) {
    if (usedRouteStops.has(candidate.route_stop_index)) continue;
    usedRouteStops.add(candidate.route_stop_index);
    selected.push(candidate);
    if (selected.length >= limit) break;
  }
  return selected.sort((a, b) =>
    a.route_stop_index - b.route_stop_index ||
    a.distance_km - b.distance_km ||
    a.area_index - b.area_index ||
    a.source_index - b.source_index ||
    String(a.id || a.name).localeCompare(String(b.id || b.name)),
  );
}

export function walkingDistanceLabel(km, lang = "en") {
  if (!Number.isFinite(km) || km < 0) return "";
  if (km < 0.1) return lang === "sv" ? "< 0,1 km" : "< 0.1 km";
  const rounded = Math.round(km * 10) / 10;
  return `${lang === "sv" ? String(rounded).replace(".", ",") : rounded} km`;
}

/**
 * The walk between two stops, as the line reads it: under a kilometre in
 * metres, to the nearest hundred the estimate already has, so every leg in
 * one list speaks the same unit ("400 m" never sits beside "< 0,1 km"). A leg
 * that rounds to nothing is "< 100 m" in both languages; a kilometre or more
 * is the ordinary distance label.
 */
export function walkingLegDistanceLabel(km, lang = "en") {
  if (!Number.isFinite(km) || km < 0) return "";
  const metres = Math.round(km * 10) * 100;
  if (metres === 0) return "< 100 m";
  if (metres < 1000) return `${metres} m`;
  return walkingDistanceLabel(km, lang);
}

/**
 * Coverage truth for a composed route. District/place structure is a broader
 * candidate universe and must not be used to claim what the selected route
 * covers or misses.
 */
export function routePreferenceCoverage(routeStops, requestedPreferences) {
  const requested = [];
  for (const value of Array.isArray(requestedPreferences) ? requestedPreferences : []) {
    if (typeof value !== "string" || !value.trim()) continue;
    const normalized = PLANNER_INTENT_ALIASES[value.trim()] || value.trim();
    if (!requested.includes(normalized)) requested.push(normalized);
  }

  const covered = new Set();
  const partial = new Set();
  let hasCoverageEvidence = false;
  for (const stop of Array.isArray(routeStops) ? routeStops : []) {
    const coveredValues = Array.isArray(stop && stop.covered_preferences) ? stop.covered_preferences : [];
    const partialValues = Array.isArray(stop && stop.partial_preferences) ? stop.partial_preferences : [];
    if (coveredValues.length || partialValues.length) hasCoverageEvidence = true;
    for (const value of coveredValues) {
      if (typeof value === "string" && value.trim()) {
        covered.add(PLANNER_INTENT_ALIASES[value.trim()] || value.trim());
      }
    }
    for (const value of partialValues) {
      if (typeof value === "string" && value.trim()) {
        partial.add(PLANNER_INTENT_ALIASES[value.trim()] || value.trim());
      }
    }
  }

  return {
    has_coverage_evidence: hasCoverageEvidence,
    covered_preferences: requested.filter((value) => covered.has(value)),
    partial_preferences: requested.filter((value) => !covered.has(value) && partial.has(value)),
    missing_preferences: hasCoverageEvidence
      ? requested.filter((value) => !covered.has(value) && !partial.has(value))
      : [],
  };
}

/**
 * Local-time anchoring truth for a composed route (#429 engine contract, same
 * vocabulary as the legacy #275/#276 path):
 *   "full_arc_not_now"  → the day leads with dayparts already past in the
 *                         trusted local time (caveat daypart_arc_precedes_local_time)
 *   "anchored_trimmed"  → the day was anchored to now and already-past dayparts
 *                         were dropped (caveat day_anchored_to_current_time)
 *   "evening_plan"      → an anchored evening that keeps picks whose hours
 *                         tonight are unconfirmed (caveat picks_unconfirmed_tonight)
 *   null                → no time-anchoring claim (unknown timezone, future
 *                         plan, or no caveat) — render nothing, never guess.
 * Only these known caveat tokens are consulted; anything else is ignored so
 * raw engine tokens can never leak into product copy.
 */
export function routeTimeAnchoring(primaryRoute) {
  const caveats = Array.isArray(primaryRoute && primaryRoute.caveats) ? primaryRoute.caveats : [];
  if (caveats.includes("daypart_arc_precedes_local_time")) return "full_arc_not_now";
  if (caveats.includes("day_anchored_to_current_time") || primaryRoute?.anchored_to_local_time === true) {
    return caveats.includes("picks_unconfirmed_tonight") ? "evening_plan" : "anchored_trimmed";
  }
  return null;
}

/**
 * The reader's picks an evening plan keeps although their hours tonight are
 * unconfirmed, in the planner's own pick vocabulary. Read only from an anchored
 * evening that says so; anything else gives none.
 */
const TRUSTED_TIMEZONES = new Set(["resolver_attested", "derived_from_weather_provider", "coordinate_boundary"]);

/**
 * Whether an evening plan's evening is tonight for a reader at `now`: true only
 * when the place's own calendar day, read in its trusted timezone, is the day's
 * published date. A composed "today" is no authority after the place's
 * midnight, and the reader's timezone never decides it. Without a trusted
 * place day the answer is false, so the day is named by its date instead.
 */
export function routeEveningIsTonight(response, now = Date.now()) {
  const date = text(response?.days?.[0]?.date);
  const time = response?.agnostic_route_output_experiment?.context?.time;
  const zone = text(time?.timezone);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !zone || time.timezone_known !== true ||
      !TRUSTED_TIMEZONES.has(time.timezone_trust) || !Number.isFinite(now)) return false;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(now)).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}` === date;
  } catch {
    return false;
  }
}

/** Whether every place in the day is planned for the evening, as the engine published it. */
export function routeIsEvening(primaryRoute) {
  const stops = (Array.isArray(primaryRoute?.main_stops) ? primaryRoute.main_stops : []).filter((stop) => stop?.is_live_event !== true);
  return stops.length > 0 && stops.every((stop) => stop?.daypart === "evening");
}

export function routeUnconfirmedTonightPicks(primaryRoute) {
  if (routeTimeAnchoring(primaryRoute) !== "evening_plan") return [];
  const values = Array.isArray(primaryRoute?.unconfirmed_tonight_preferences) ? primaryRoute.unconfirmed_tonight_preferences : [];
  const picks = [];
  for (const value of values) {
    const key = text(value);
    const pick = key && (PLANNER_INTENT_ALIASES[key] || key);
    if (pick && !picks.includes(pick)) picks.push(pick);
  }
  return picks;
}
