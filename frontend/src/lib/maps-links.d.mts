export interface MapStop {
  id?: string | null;
  name?: string | null;
  label?: string | null;
  address?: string | null;
  area?: string | null;
  lat: number;
  lng: number;
}

export declare function mapsPlaceUrl(
  stop: {
    name?: string | null;
    label?: string | null;
    address?: string | null;
    area?: string | null;
    lat?: number;
    lng?: number;
  } | null | undefined,
  placeContext?: string | null,
): string | null;

export declare function mapsWalkToUrl(stop: RoutePoint | null | undefined, placeContext?: string | null): string | null;
export declare function mapsDirectionsToUrl(destination: { lat?: number; lng?: number } | string | null | undefined): string | null;
export declare function mapsNearbyUrl(query: string): string;

export declare function mapsWalkingRouteUrl(
  stops: RoutePoint[] | null | undefined,
  options?: {
    origin?: { lat?: number; lng?: number } | null;
    destination?: { lat?: number; lng?: number } | null;
    placeContext?: string | null;
  },
): string | null;

export interface RoutePoint {
  lat?: number;
  lng?: number;
  label?: string | null;
  name?: string | null;
  address?: string | null;
  area?: string | null;
  chosen_event?: { venue?: string | null } | null;
}

export type RouteEnd =
  | { kind: "origin" | "destination"; point: RoutePoint }
  | { kind: "stop"; point: RoutePoint; index: number };

export interface WalkingRoutePart {
  url: string;
  from: RouteEnd;
  to: RouteEnd;
  /** Indexes into `stops` of the stops this part newly reaches. */
  stopIndexes: number[];
}

export declare function mapsWalkingRouteParts(
  stops: RoutePoint[] | null | undefined,
  options?: {
    origin?: RoutePoint | null;
    destination?: RoutePoint | null;
    placeContext?: string | null;
  },
): WalkingRoutePart[];

export declare function mapsWalkingRouteUrls(
  stops: RoutePoint[] | null | undefined,
  options?: {
    origin?: { lat?: number; lng?: number } | null;
    destination?: { lat?: number; lng?: number } | null;
    placeContext?: string | null;
  },
): string[];

export declare function dayStops(
  day: { areas?: Array<{ stops?: MapStop[] }> } | null | undefined,
): MapStop[];

export declare function primaryRouteStops(
  response:
    | {
        days?: Array<{
          primary_route?: {
            main_stops?: MapStop[];
          };
        }>;
      }
    | null
    | undefined,
): MapStop[];
export function mapsSearchNearStopUrl(query: string, stop: any): string | null;
