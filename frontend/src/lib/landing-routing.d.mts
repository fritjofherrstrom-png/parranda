export interface CityEntry {
  key: string;
  label: string;
  status?: string;
}

export interface TripRange { to: string; start?: string | null; end?: string | null }

export type CityRegistry = Record<string, CityEntry>;

export declare function resolveEntry(registry: CityRegistry | null | undefined, raw: string): CityEntry | null;

export declare function bestPrefixMatch(registry: CityRegistry | null | undefined, raw: string): CityEntry | null;

export declare function inlineCompletion(registry: CityRegistry | null | undefined, typed: string): string | null;

export declare function curatedCityHref(entry: CityEntry | null | undefined, lang?: string, day?: string | null, trip?: TripRange | null): string | null;

export declare function routeForInput(
  registry: CityRegistry | null | undefined,
  raw: string,
  lang?: string,
  options?: { placeRef?: string | null; day?: string | null; trip?: TripRange | null },
): { type: "anywhere"; href: string } | null;
