import type { DayEdit } from "./planner-intent.mjs";

export interface PlaceResult { id: string; name: string; type: string; distanceKm: number; readable_name?: { sv?: string; en?: string } }
export declare const MAX_REQUESTED_PLACES: number;
export declare const MAX_PLACE_QUERY_LENGTH: number;
export declare function candidateIdForPlaceRef(ref: unknown): string | null;
export declare function placeRefForCandidateId(id: unknown): string | null;
export declare function normalizeRequestedPlaceRefs(value: unknown): string[] | null;
export declare function requestedPlaceRefs(pinnedIds: unknown): string[];
export declare function dayEditWithPlace(edit: DayEdit | null, candidateId: string): DayEdit | null;
export declare function readPlaceResult(value: unknown): PlaceResult | null;
export declare function normalizePlaceQuery(value: unknown): string | null;
