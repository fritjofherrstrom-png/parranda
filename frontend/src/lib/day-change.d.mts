export interface DayChange {
  inputs: {
    walk: { from: string; to: string } | null;
    day: { from: 0 | 1; to: 0 | 1 } | null;
    picksAdded: string[];
    picksRemoved: string[];
    /** The interests Parranda chose for the new day, when the reader handed it the choice (empty: a mixed day). */
    parrandaChose?: string[] | null;
  };
  stops: {
    added: string[];
    removed: string[];
    kept: number;
    before: number;
    after: number;
    reordered: boolean;
  };
  km: { before: number; after: number } | null;
  hasRoute: boolean;
  routeChanged: boolean;
  /** Names of stops the reader kept that this day answers and the previous one did not. */
  pinned: string[];
  cause: "live" | null;
  trigger: "recheck" | null;
}

export function stopIdentity(stop: any): string | null;

export function describeDayChange(previous: unknown, next: unknown, options?: { cause?: "live" | null; trigger?: "recheck" | null }): DayChange;

export function dayChangeSegments(
  change: DayChange | null | undefined,
  labels?: {
    lang?: string;
    walkLabel?: (key: string) => string;
    pickLabel?: (key: string) => string;
    dayLabel?: (offset: 0 | 1) => string;
  },
): string[];

/** Whether a stop edit moved the stops it kept (or put the replacement in another slot). */
export function stopEditReordered(before: string[], after: string[], edit: { edited: string; replacement?: string | null }): boolean;
