// Type surface for pulse-view.mjs (the .mjs is the source of truth).
// Structurally generic: callers keep their own stop/event types (e.g. MapStop)
// — no index signatures required, no `any` at the component boundary.

export interface PulseTimeWindow {
  /** "continuous" | "daily" | "all_day" | "occurrences" | "period" */
  kind?: string;
  /** Source explicitly says whole day; kind alone may mean unknown clock. */
  all_day_explicit?: boolean;
  starts_at?: string | null;
  ends_at?: string | null;
  starts_on?: string | null;
  ends_on?: string | null;
  /** Stated source-local occurrence dates (kind "occurrences" only). */
  dates?: string[] | null;
  local_start?: string | null;
  local_end?: string | null;
  timezone?: string | null;
}

// `T extends object` (not `{ is_live_event?: … }`): the discriminant fields are
// optional on every caller type, and TS's weak-type check would otherwise reject
// stop types that don't mention them at all (e.g. MapStop). The runtime reads
// `is_live_event`/`event_id` defensively either way.
export declare function splitRouteStops<T extends object>(
  stops: readonly T[] | null | undefined,
): { core: T[]; woven: T[] };

export declare function wovenEventIds(stops: readonly object[] | null | undefined): Set<string>;

export declare function pulseRowsWithoutOccurrence<E extends object>(rows: E[], occurrenceId?: string): E[];

export declare function pulseEventBuckets<E extends object>(
  liveEvents: { tonight?: E[]; this_week?: E[] } | null | undefined,
  wovenIds?: Set<string>,
): { tonight: E[]; thisWeek: E[] };

export declare function pulseBrowseBuckets<E extends object>(
  liveEvents:
    | {
        browse?: {
          tonight?: { more?: E[] };
          this_week?: { more?: E[] };
        };
      }
    | null
    | undefined,
  wovenIds?: Set<string>,
): { tonight: E[]; thisWeek: E[] };

export interface LiveEventRelevance {
  kind: "match" | "looser_match" | "local_discovery";
  preferences: string[];
}

export interface LiveEventFit {
  preference_match?: string;
  requested_preferences?: string[];
  matched_preferences?: string[];
  partial_preferences?: string[];
  highlight_reason?: string;
}

export declare function liveEventRelevance(
  ev: LiveEventFit | null | undefined,
  selectedPreferences: readonly string[] | null | undefined,
): LiveEventRelevance | null;

export declare function liveHighlightGroups<E extends LiveEventFit>(
  events: readonly E[] | null | undefined,
  selectedPreferences: readonly string[] | null | undefined,
): { picks: E[]; other: E[] };

export declare function eventTiming(
  ev:
    | {
        starts_at?: string | null;
        ends_at?: string | null;
        starts_on?: string | null;
        ends_on?: string | null;
        timezone?: string | null;
        time_window?: PulseTimeWindow | null;
        calendar_fact?: { kind?: string } | null;
      }
    | null
    | undefined,
  lang: "sv" | "en",
  now?: Date,
  selectedDate?: string | null,
): string;

export type EventProgress = "upcoming" | "running" | "started_end_unknown" | "ended";

/** Null when the shown day is not the venue's today, or the facts do not say. */
export declare function eventProgress(
  ev: Parameters<typeof eventTiming>[0],
  now?: Date,
  selectedDate?: string | null,
): EventProgress | null;

/** The shown day's rows without ended ones; started rows without an end last. */
export declare function currentPulseRows<E extends object>(
  rows: readonly E[] | null | undefined,
  now: Date,
  selectedDate: string | null | undefined,
): E[];

/** A departures-board time column, or null when the timing is not one clock. */
export declare function eventBoardClock(
  ev: Parameters<typeof eventTiming>[0],
  lang: "sv" | "en",
  now?: Date,
  selectedDate?: string | null,
): { at: string; until: string | null; now: boolean } | null;

export declare function hasUpcomingEveningStart(
  ev: { starts_at?: string; timezone?: string; time_window?: PulseTimeWindow | null; recurrence?: { occurrence_status?: string } | null },
  date: string,
  now: Date,
): boolean;

/** Session uncertainty for source periods; rendered separately from timing. */
export declare function eventTimingNotice(
  ev: Parameters<typeof eventTiming>[0],
  lang: "sv" | "en",
): string;

export declare function pulseHealthState(
  liveEvents:
    | {
        coverage?: string;
        pending?: boolean;
        omitted_event_count?: number;
        acquisition?: { source_health?: { status?: string; result?: string; reasons?: string[] } | null } | null;
      }
    | null
    | undefined,
  buckets: { tonight: unknown[]; thisWeek: unknown[] } | null | undefined,
  wovenStops?: object[],
): "hidden" | "uncovered" | "pending" | "unavailable" | "partial" | "ok" | "rejected_empty" | "soft_empty" | "omitted";

export declare function liveSourceFailure(
  liveEvents:
    | {
        coverage?: string;
        pending?: boolean;
        omitted_event_count?: number;
        acquisition?: {
          source_health?: { status?: string; selected_source_count?: number; responding_source_count?: number } | null;
        } | null;
      }
    | null
    | undefined,
  buckets: { tonight: unknown[]; thisWeek: unknown[] } | null | undefined,
): { selected: number; responding: number } | null;

export declare function clothingAdvice(
  observed: { max_temp?: number; condition?: string; precipitation_probability_max?: number } | null | undefined,
  lang: "sv" | "en",
): { headline: string; advice: string } | null;

export declare function pulseSourceLine(
  liveEvents:
    | {
        feeds?: Array<{ label?: string; license?: string | null }>;
        feed?: { label?: string; license?: string | null } | null;
      }
    | null
    | undefined,
): string | null;

export type EventSourceLinkKind = "page" | "site_home";

export declare function eventSourceLink(
  ev:
    | {
        source_url?: string | null;
        source_link_kind?: string | null;
        source_link_host?: string | null;
      }
    | null
    | undefined,
  lang: "sv" | "en",
): { href: string; host: string; kind: EventSourceLinkKind; text: string } | null;
