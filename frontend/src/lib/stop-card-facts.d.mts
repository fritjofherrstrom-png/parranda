import type { SelectedDayHoursFact } from "./selected-day-hours.mjs";

export interface StopCardFactsInput {
  type?: string | null;
  origin?: string | null;
  covered_preferences?: string[] | null;
  partial_preferences?: string[] | null;
  source?: { category?: string | null; label?: string | null } | null;
  website?: string | null;
  address?: string | null;
  place_details?: { kind?: string | null; address?: string | null } | null;
  selected_day_hours?: SelectedDayHoursFact | null;
  arrival_hours?: { status?: string | null; opens?: string | null; basis?: string | null } | null;
}

export interface StopArrivalNote {
  tone: "warning" | "note";
  text: string;
}

export function stopTypeLabel(stop: StopCardFactsInput | null | undefined, lang?: "sv" | "en"): string;
export function stopHoursUnknown(stop: StopCardFactsInput | null | undefined): boolean;
export function hoursWorthChecking(stop: StopCardFactsInput | null | undefined, date: string | null | undefined): boolean;
export function stopArrivalNote(stop: StopCardFactsInput | null | undefined, lang?: "sv" | "en"): StopArrivalNote | null;
export function stopWebsiteUrl(stop: StopCardFactsInput | null | undefined): string | null;

export function stopMatchedPreferences(stop: StopCardFactsInput | null | undefined, selected: string[] | null | undefined): string[];

export function stopPlaceDetails(stop: StopCardFactsInput | null | undefined, lang?: "sv" | "en"): { kindLabel: string | null; address: string | null };
export function stopSignificanceLabel(stop: StopCardFactsInput | null | undefined, lang?: "sv" | "en"): string | null;
export function stopRowKindLabel(stop: StopCardFactsInput | null | undefined, broadLabel: string | null | undefined, lang?: "sv" | "en"): string;
export function stopSourceLabel(stop: StopCardFactsInput | null | undefined, lang?: "sv" | "en"): string;
