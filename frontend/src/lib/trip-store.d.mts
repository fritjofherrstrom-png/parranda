import type { SavedEntry } from "./anywhere-storage.mjs";
import type { DayWindow } from "../../../shared/day-window.mjs";
export interface TripAsk { selected: string[]; preferencePriority: string[]; walkKey: string }
export interface TripDay {
  dateIso: string;
  dayWindow: DayWindow | null;
  /** The saved day built for this date. */
  entryId: string | null;
  /** The known sights the server gave this day. */
  sightIds?: string[];
  /** Why it could not be built. */
  miss?: string;
  /** Built, and to be built again with the trip's new choices. */
  again?: boolean;
  /** Saved by the reader before the trip was. */
  own?: boolean;
}
export interface Trip { version: 1; id: string; place: string; placeRef: string | null; placeLabel: string | null; ask: TripAsk; days: TripDay[] }
export interface TripDaysField { date: string; day_window?: DayWindow; sight_ids?: string[] }
type Store = Pick<Storage, "getItem" | "setItem">;
type AskLike = { selected?: string[]; preferencePriority?: string[] | null; walkKey?: string | null } | null | undefined;
export declare const TRIPS_KEY: string;
export declare const TRIP_CAP: number;
export declare function tripDayWindow(dates: string[], dateIso: string, hours?: { start?: string | null; end?: string | null }): DayWindow | null;
export declare function newTrip(options: { key: string; place: string; placeRef?: string | null; placeLabel?: string | null; ask: AskLike; dates: string[]; start?: string | null; end?: string | null }): Trip;
export declare function sameAsk(a: AskLike, b: AskLike): boolean;
export declare function readTrips(storage: Store): Trip[];
export declare function readTrip(storage: Store, id: string): Trip | null;
export declare function readSavedDays(storage: Store): SavedEntry[];
export declare function tripOfEntry(trips: Trip[], entryId: string | null | undefined): Trip | null;
export declare function tripEntries(trip: Trip, savedDays: SavedEntry[]): (SavedEntry | null)[];
export declare function capSaved(list: SavedEntry[], trips: Trip[]): SavedEntry[];
export declare function addTrip(storage: Store, trip: Trip): "saved" | "full" | "failed";
export declare function adoptSavedDays(storage: Store, id: string, made?: SavedEntry | null): boolean;
export declare function resumedTrip(storage: Store, asked: Trip, now?: Date): Trip | null;
export declare function updateTrip(storage: Store, id: string, change: (trip: Trip) => Trip): boolean;
export declare function markTripDay(storage: Store, id: string, dateIso: string, marks: Partial<TripDay>): boolean;
export declare function putTripDay(storage: Store, id: string, entry: SavedEntry): boolean;
export declare function putTripPlan(storage: Store, id: string, plan: any): boolean;
export declare function removeTrip(storage: Store, id: string): boolean;
export declare function forgetTripEntry(storage: Store, entryId: string): boolean;
export declare function daysToBuild(trip: Trip, now?: Date): TripDay[];
export declare function tripDaysField(trip: Trip, dateIso: string, now?: Date): TripDaysField[] | null;
export declare function retryTrip(storage: Store, id: string): boolean;
export declare function hasOwnChoices(entry: SavedEntry | null): boolean;
export declare function daysToChange(trip: Trip, savedDays: SavedEntry[], entry: SavedEntry, now?: Date): { change: string[]; keep: string[] };
export declare function askAgain(storage: Store, id: string, ask: AskLike, dates: string[]): boolean;
