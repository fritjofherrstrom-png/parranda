export interface RouteContextStop {
  id?: string | null;
  place_id?: string | null;
  candidate_id?: string | null;
  name?: string | null;
  label?: string | null;
  lat?: number | null;
  lng?: number | null;
  address?: string | null;
  area?: string | null;
  covered_preferences?: string[];
  partial_preferences?: string[];
  type?: string | null;
  tags?: string[];
  chain?: boolean;
  brand?: string | null;
  local_feel_rank?: number | null;
  candidate_origin?: string | null;
}

export interface RouteContextArea {
  daypart_hint?: string | null;
  covers?: string[];
  stops?: RouteContextStop[];
}

export interface RouteContextSuggestion extends RouteContextStop {
  /**
   * Whether the trusted routing path will accept a commitment to this exact
   * identity. Server-declared; absent means no.
   */
  commitment_eligible?: boolean;
  area_index: number;
  source_index: number;
  daypart_hint: string | null;
  covers: string[];
  route_stop_index: number;
  route_stop_name: string | null;
  distance_km: number;
}

export declare function buildRouteContextSuggestions(
  routeStops: RouteContextStop[] | null | undefined,
  areas: RouteContextArea[] | null | undefined,
  options?: { limit?: number; maxDistanceKm?: number },
): RouteContextSuggestion[];

export declare function walkingDistanceLabel(km: number | null | undefined, lang?: "sv" | "en"): string;

/** A walk between stops: metres under a kilometre ("< 100 m" for a leg that rounds to nothing). */
export declare function walkingLegDistanceLabel(km: number | null | undefined, lang?: "sv" | "en"): string;

export interface RoutePreferenceCoverage {
  has_coverage_evidence: boolean;
  covered_preferences: string[];
  partial_preferences: string[];
  missing_preferences: string[];
}

export declare function routePreferenceCoverage(
  routeStops: RouteContextStop[] | null | undefined,
  requestedPreferences: string[] | null | undefined,
): RoutePreferenceCoverage;

export type RouteTimeAnchoring = "full_arc_not_now" | "anchored_trimmed" | "evening_plan" | null;

export declare function routeTimeAnchoring(
  primaryRoute: { caveats?: string[]; anchored_to_local_time?: boolean } | null | undefined,
): RouteTimeAnchoring;

/** Picks an anchored evening plan keeps with unconfirmed hours tonight, as planner pick keys. */
export declare function routeIsEvening(primaryRoute: any): boolean;
export declare function routeUnconfirmedTonightPicks(
  primaryRoute: { caveats?: string[]; anchored_to_local_time?: boolean; unconfirmed_tonight_preferences?: string[] } | null | undefined,
): string[];

/** Whether an evening plan's evening is tonight on the place's own trusted calendar day at `now`. */
export declare function routeEveningIsTonight(
  response: { days?: Array<{ date?: string | null }> | null; agnostic_route_output_experiment?: { context?: { time?: {
    timezone?: string | null; timezone_known?: boolean; timezone_trust?: string | null } | null } | null } | null } | null | undefined,
  now?: number,
): boolean;
