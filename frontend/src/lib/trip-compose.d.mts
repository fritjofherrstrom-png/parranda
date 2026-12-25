import type { SavedEntry } from "./anywhere-storage.mjs";
import type { LiveCompletionCapability } from "./live-completion.mjs";
import type { Trip } from "./trip-store.mjs";
export type TripAnswer = { kind: "built"; entry: SavedEntry; plan: any; live: LiveCompletionCapability | null }
  | { kind: "busy"; waitMs: number } | { kind: "failed"; reason: string };
export type TripChange = { building?: string; built?: SavedEntry; live?: SavedEntry };
export declare function stopsOf(entry: SavedEntry | null | undefined): any[];
export declare function composeTripDay(options: { trip: Trip; dateIso: string; savedDays: SavedEntry[]; lang: "sv" | "en"; decision: any; foodNeeds?: any[]; signal: AbortSignal;
  pin?: { id: string; label: string } | null; from?: SavedEntry | null; fetcher?: typeof fetch; now?: () => Date }): Promise<TripAnswer>;
export declare function followTripLive(options: { storage: Storage; tripId: string; entry: SavedEntry; capability: LiveCompletionCapability; signal: AbortSignal; onChange: (change: TripChange) => void }): Promise<unknown>;
export declare function buildTrip(options: { storage: Storage; tripId: string; lang: "sv" | "en"; decision: any; foodNeeds?: any[]; signal: AbortSignal;
  busy?: () => boolean; onChange?: (change: TripChange) => void }): Promise<"done" | "stopped" | "unsaved">;
