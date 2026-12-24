import type { SavedEntry } from "./anywhere-storage.mjs";
export function otherDaysHere(savedDays: SavedEntry[], day?: { anchorKey?: string | null; dateIso?: string | null }): SavedEntry[];
export function plannedPlaceIds(days: SavedEntry[]): string[];
export function savedDaysByPlace(savedDays: SavedEntry[]): { key: string; label: string; days: SavedEntry[] }[];
export function nextDayHref(entry: SavedEntry | null | undefined, savedDays: SavedEntry[], lang?: "sv" | "en", now?: Date): string | null;
