export function storePlaceChoice(choice: { place?: string; selection?: string | null; label?: string | null }): void;
export function consumePlaceChoice(place: string): { placeSelection?: string; selectionLabel?: string; placeContextSelection?: string };
export declare function placeKindLabel(kind: string | null | undefined, t: (sv: string, en: string) => string): string;
export declare function isPlaceSuggestion(row: unknown): boolean;
export declare function fetchNearMatches(query: string, options: { lang: string; signal: AbortSignal; fetcher?: typeof fetch }):
  Promise<Array<{ label: string; title: string; context: string; query: string; selection_id: string; kind?: string; place_ref?: string; attribution?: string; license?: string }>>;
