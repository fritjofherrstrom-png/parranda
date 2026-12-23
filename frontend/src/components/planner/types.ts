/**
 * Shapes the planner reads from `/api/route-recommendations` and
 * `/api/live-events`. Every field is optional because the server may omit it;
 * the surface renders only what is present and never fills a gap itself.
 */
import type { EventSourceLinkKind, PulseTimeWindow } from "../../lib/pulse-view.mjs";

export interface DistrictArea {
  center?: { lat: number; lng: number } | null;
  daypart_hint?: string | null;
  covers?: string[];
  stop_names?: string[];
  stops?: Array<{
    id?: string | null;
    place_id?: string | null;
    candidate_id?: string | null;
    name?: string | null;
    type?: string | null;
    lat: number;
    lng: number;
    address?: string | null;
    area?: string | null;
    /**
     * Whether the trusted routing path will accept a commitment to this exact
     * identity. Server-declared; absent means no.
     */
    commitment_eligible?: boolean;
  }>;
  stop_ids?: string[];
}

export interface PlaceStructure {
  provenance?: string;
  area_count?: number;
  district_day?: {
    areas?: DistrictArea[];
    legs?: Array<{ distance_km?: number | null }>;
    covered_intents?: string[];
    missing_intents?: string[];
    evening_event?: {
      title?: string | null;
      starts_at?: string | null;
      place?: string | null;
      source_label?: string | null;
      source_url?: string | null;
      source_link_kind?: EventSourceLinkKind | null;
      source_link_host?: string | null;
      woven_into_route?: boolean;
      route_leg_km?: number | null;
    } | null;
  };
}

export interface PulseEvent {
  /** Server-issued eligibility for this exact source occurrence, never a group. */
  live_occurrence_id?: string;
  live_choice_eligible?: boolean;
  occurrence_date?: string;
  tags?: string[];
  /** Exact accepted source slots in an explicit source series or display group. */
  occurrences?: PulseEvent[];
  /** Display-only programme grouping; establishes neither recurrence nor eligibility. */
  display_group_kind?: "source_program";
  source_provider_id?: string;
  /** An explicit publisher series identity, never inferred from a display group. */
  source_series_id?: string;
  source_occurrence_id?: string;
  id?: string;
  title?: string;
  starts_at?: string;
  ends_at?: string;
  starts_on?: string;
  ends_on?: string;
  time_window?: PulseTimeWindow | null;
  recurrence?: { rule?: string; occurrence_status?: "unconfirmed" } | null;
  /** Observed dates of the source programme, not continuous opening hours. */
  programme?: { title: string; source_url: string; starts_on: string; ends_on: string } | null;
  calendar_fact?: { kind: "public_holiday"; scope: "national" | "regional" | "local";
    country_code: string; area: string; temporal_scope: "full_day" | "half_day";
    flags: ("Recommended" | "Provisional" | "OneTime" | "Exception")[] } | null;
  place?: string;
  /** The reviewed feed that listed the event — attribution, not the link's destination. */
  source_label?: string;
  /** Credits supplied by the event's sources, independently of its link. */
  sources?: Array<{ attribution?: string | null }>;
  source_url?: string;
  /** Server classification of where `source_url` leads (site root or other page). */
  source_link_kind?: EventSourceLinkKind | null;
  source_link_host?: string | null;
  timezone?: string;
  lat?: number;
  lng?: number;
  live_proximity?: "nearby" | "local" | "in_place";
  geographic_relevance?: string | null;
  source_scope_verified?: boolean;
  anchor_distance_km?: number;
  // The server's preference fit for this row, in canonical intents.
  preference_match?: string;
  requested_preferences?: string[];
  matched_preferences?: string[];
  partial_preferences?: string[];
  highlight_reason?: string;
}

export interface LiveSourceHealth {
  status?: string;
  result?: string;
  reasons?: string[];
  selected_source_count?: number;
  responding_source_count?: number;
  event_bearing_source_count?: number;
  empty_source_count?: number;
  failed_source_count?: number;
  unavailable_source_count?: number;
  raw_event_count?: number;
  normalized_event_count?: number;
  accepted_event_count?: number;
  surfaced_event_count?: number;
  rejected_event_count?: number;
}

export interface LiveEvents {
  selected_date?: string;
  coverage?: string;
  pending?: boolean;
  feed?: { label?: string; license?: string } | null;
  feeds?: Array<{ label?: string; license?: string | null }>;
  acquisition?: { source_health?: LiveSourceHealth | null; rejection_summary?: Array<{ reason: string; count: number }> } | null;
  tonight?: PulseEvent[];
  this_week?: PulseEvent[];
  /** Only on a shared day: events the sender saw that are not in this copy. */
  omitted_event_count?: number;
  browse?: {
    contract?: string;
    max_rows_per_bucket?: number;
    tonight?: { ranked_event_count?: number; highlight_count?: number; more_count?: number; hidden_count?: number; more?: PulseEvent[] };
    this_week?: { ranked_event_count?: number; highlight_count?: number; more_count?: number; hidden_count?: number; more?: PulseEvent[] };
  };
}

/** Which sources could not be fetched, as `liveSourceFailure` reports it. */
export interface LiveFailure {
  selected: number;
  responding: number;
}
