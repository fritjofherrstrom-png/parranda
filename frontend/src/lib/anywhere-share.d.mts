import type { DayWindow } from "../../../shared/day-window.mjs";
import type { PlannerPreferenceKey, DayEdit } from "../../../shared/planner-intent.mjs";

export interface ShareInputs {
  city?: string | null;
  place?: string;
  placeRef?: string | null;
  preferences?: string[];
  preferencePriority?: string[] | null;
  dayEdit?: DayEdit | null;
  invalidDayEdit?: boolean;
  dayOffset?: number;
  /** The absolute date, when the day is further ahead than tomorrow. */
  dateIso?: string | null;
  dayWindow?: DayWindow | null;
  walkKey?: string;
  lang?: string;
}

export declare function validPlaceRef(value: unknown): string | null;

export declare function encodeShareParams(inputs?: ShareInputs): string;

export declare function buildShareUrl(origin: string, inputs: ShareInputs): string;
export declare function shareablePlace(inputs?: { place?: string | null; placeLabel?: string | null } | null): string | null;

export declare function decodeShareParams(
  search: string | URLSearchParams,
  allowedPrefKeys?: readonly string[] | null,
): { city: string | null; place: string; placeRef: string | null; invalidPlaceRef: boolean; preferences: string[]; explicitEmptyPreferences?: boolean; preferencePriority?: PlannerPreferenceKey[]; dayEdit?: DayEdit | null; invalidDayEdit?: boolean; dayOffset: number; dayWindow?: DayWindow; trip?: { dates: string[]; start: string | null; end: string | null }; walkKey: string; lang: "sv" | "en" | null };
