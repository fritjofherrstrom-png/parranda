import type { DayWindow } from "../../../shared/day-window.mjs";
import type { FoodNeed } from "../../../shared/food-needs.mjs";
import type { PlannerPreferenceKey, DayEdit } from "../../../shared/planner-intent.mjs";

export interface AnywherePreference {
  key: string;
  sv: string;
  en: string;
}

export declare const ANYWHERE_PREFERENCES: AnywherePreference[];

export interface DayRhythm {
  key: "calm" | "balanced" | "full" | "free";
  sv: string;
  en: string;
  /** What the engine does with this rhythm, in each language. */
  noteSv: string;
  noteEn: string;
}

export declare const DAY_RHYTHMS: DayRhythm[];

export declare function isoDateFromOffset(offsetDays?: number, from?: Date): string;
export declare function freezeComposeDateIso(options?: {
  dayOffset?: number;
  dateIsoOverride?: string | null;
  now?: Date;
}): string;

export declare function anchorFields(anchor?: {
  city?: string;
  place?: string;
  coords?: { lat: number; lng: number } | null;
  placeSelection?: string | null;
  placeRef?: string | null;
  placeBias?: { lat: number; lng: number } | null;
  placeContextSelection?: string | null;
}): Record<string, unknown>;

export declare function buildAnywherePayload(options?: {
  city?: string;
  place?: string;
  coords?: { lat: number; lng: number } | null;
  placeSelection?: string | null;
  placeBias?: { lat: number; lng: number } | null;
  placeContextSelection?: string | null;
  placeRef?: string | null;
  dates?: string[];
  preferences?: string[];
  preferencePriority?: string[] | null;
  dayEdit?: DayEdit | null;
  invalidDayEdit?: boolean;
  dayRhythm?: "calm" | "balanced" | "full" | "free";
  excludedCandidateIds?: string[];
  visitedCandidateIds?: string[];
  pinnedCandidateIds?: string[];
  liveEventChoices?: Array<{occurrence_id:string;action:"keep"|"remove"|"replace"}>;
  standingCandidateIds?: string[];
  intentMode?: "parranda_chooses" | null;
  dayWindow?: DayWindow | null;
  foodNeeds?: readonly FoodNeed[];
}): {
  place?: string;
  place_query?: string;
  place_selection?: string;
  place_bias?: { lat: number; lng: number };
  place_context_selection?: string;
  place_ref?: string;
  excluded_candidate_ids?: string[];
  pinned_candidate_ids?: string[];
  requested_place_refs?: string[];
  lat?: number;
  lng?: number;
  dates: string[] | undefined;
  home_base: { type: string; label: string };
  start: { type: string; label: string };
  end: { type: string; label: string };
  day_rhythm: string;
  leg_pacing?: string;
  preferences: string[];
  preference_priority?: PlannerPreferenceKey[];
  day_edit?: DayEdit | null;
  food_needs?: FoodNeed[];
  intent_mode?: "parranda_chooses";
  distance_mode: string;
  budget_tier: string;
  experimental_agnostic_route_output?: number;
  include_external_candidates?: number;
  agnostic_engine_compose?: number;
};
export declare function offsetOfDate(iso: unknown, now?: Date): number | null;
export declare const MAX_DAYS_AHEAD: number;
export declare const MAX_TRIP_DAYS: number;
export declare function tripDates(fromIso: unknown, toIso: unknown, now?: Date): string[];
