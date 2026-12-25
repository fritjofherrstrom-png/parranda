import type { Trip } from "./trip-store.mjs";
type Lang = "sv" | "en";
export declare function capital(text: string): string;
export declare function tripDate(dateIso: string, lang: Lang, options: Intl.DateTimeFormatOptions): string;
export declare function tripDayName(dateIso: string, dates: string[], lang: Lang): string;
export declare function tripPlace(trip: Trip): string;
export declare function tripTitle(trip: Trip, lang: Lang): string;
export declare function listed(words: string[], and: string): string;
