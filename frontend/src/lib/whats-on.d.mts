import type { Lang } from "../components/planner/copy";
export type WhatsOnCategory = "music" | "stage" | "exhibition" | "market" | "festival" | "sport" | "film" | "food" | "nightlife" | "family" | "tour" | "talk" | "other";
export interface WhatsOnEvent {
  id: string;
  title: string;
  category: WhatsOnCategory;
  kind: "dated" | "running";
  /** The asked-for days it takes place. */
  days: string[];
  /** The calendar names those days itself; otherwise it only says from when to when. */
  days_named: boolean;
  starts_on: string;
  ends_on: string | null;
  time: string | null;
  end_time: string | null;
  /** The clock of each day, when the days do not share one. */
  times: Record<string, { time: string; end_time: string | null }> | null;
  venue: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  price: string | null;
  url: string;
  /** The page of each day, when a seller has one for every evening. */
  links: Record<string, string> | null;
  link_host: string;
  source_label: string;
  sources: { label: string; url: string }[];
  year_inferred: boolean;
  /** What the event's own page says of its tickets. */
  tickets: "sold_out" | "few_left" | null;
  /** When the event's own page was last seen to hold it. */
  checked_at: string | null;
  /** What the day plan knows it by, once it has a place and an hour. */
  plan_id: string | null;
}
export interface WhatsOnSource { label: string; host: string; url: string; events: number; status: "ok" | "empty" | "failed" | "blocked" }
export interface WhatsOnAnswer { status: "collecting" | "ready" | "off"; refining: boolean; updated_at: string | null; from: string; to: string; events: WhatsOnEvent[]; sources: WhatsOnSource[] }
export interface WhatsOnAsk { lat: number; lng: number; place: string | null; place_ref: string | null; country: string | null; from: string; to: string }
export type WhatsOnGroupKey = "night" | "day" | "evening" | "untimed" | "running" | "begun";
export interface WhatsOnGroup { key: WhatsOnGroupKey; events: WhatsOnEvent[] }
type PlaceNow = { date: string; clock: string } | null | undefined;
/** Read anew each time: the place's date and clock when its timezone is known, and the date that is today there. */
export type WhatsOnClock = () => { now: { date: string; clock: string } | null; todayIso: string };
export declare const WHATS_ON_CONTRACT: string;
export declare const MAX_DAYS: number;
export declare const POLL_DELAYS_MS: number[];
export declare const SLOW_POLL_DELAYS_MS: number[];
export declare const REFINE_DELAYS_MS: number[];
export declare const RETRY_DELAYS_MS: number[];
export declare const MAX_IN_DAY: number;
export declare const CATEGORY_WORDS: Record<WhatsOnCategory, { sv: string; en: string }>;
export declare function addDays(dateIso: string, days: number): string;
export declare function datesBetween(from: string, to: string): string[];
export declare function whatsOnRange(dayIso: string | null, tripDates: string[], todayIso: string): { from: string; to: string } | null;
export declare function whatsOnAsk(options: { response: unknown; dayIso: string | null; tripDates?: string[]; todayIso: string }): WhatsOnAsk | null;
export declare function readWhatsOn(body: unknown): WhatsOnAnswer | null;
export declare function eventsOn(events: WhatsOnEvent[], dayIso: string): WhatsOnEvent[];
export declare function categoryCounts(events: WhatsOnEvent[], chosen?: WhatsOnCategory[]): { category: WhatsOnCategory; count: number }[];
export declare function filterEvents(events: WhatsOnEvent[], filter?: { categories?: WhatsOnCategory[]; query?: string }): WhatsOnEvent[];
export declare function hasBegun(event: WhatsOnEvent, clock: string | null): boolean;
export declare function clockOn(dayIso: string, now: PlaceNow): string | null;
export declare function groupDay(events: WhatsOnEvent[], clock?: string | null): WhatsOnGroup[];
export declare function firstRows<Row>(groups: { key: WhatsOnGroupKey; events: Row[] }[], limit: number): { key: WhatsOnGroupKey; events: Row[] }[];
export declare function chooseForCard(events: WhatsOnEvent[], options?: { interests?: string[]; clock?: string | null; limit?: number; kept?: string[] }): WhatsOnEvent[];
export declare function planChoiceId(event: WhatsOnEvent, dayIso: string): string | null;
export declare function canJoinDay(event: WhatsOnEvent, options: { dayIso: string; clock?: string | null; stops: { lat?: number; lng?: number }[] }): boolean;
export type WhatsOnGathered = { event: WhatsOnEvent; house?: undefined; events?: undefined } | { house: string; events: WhatsOnEvent[]; event?: undefined };
export declare function gatherScreenings(events: WhatsOnEvent[]): WhatsOnGathered[];
export declare function ticketWords(tickets: WhatsOnEvent["tickets"], lang: Lang): string;
export declare function checkedWords(checkedAt: string | null, lang: Lang, now?: Date): string;
export declare function chosenEventFacts(stop: any, dayIso: string, lang: Lang): { starts: string | null; venue: string; address: string; kind: string; when: string; price: string; tickets: string; source: string; url: string | null };
export declare function arrivedSince(shown: WhatsOnEvent[], latest: WhatsOnEvent[]): WhatsOnEvent[];
export declare function fullestDay(events: WhatsOnEvent[], dates: string[], exceptIso: string): { date: string; count: number } | null;
export declare function onDayWords(dateIso: string, todayIso: string, lang: Lang): string;
export declare function untilWords(event: WhatsOnEvent, dayIso: string, lang: Lang): string;
export declare function groupWords(key: WhatsOnGroupKey, lang: Lang): string;
export declare function openWords(options: { total: number; shown: number; where: string; dayIso: string; todayIso: string; lang: Lang }): string;
export declare function readSources(sources: WhatsOnSource[]): { names: string[]; read: number; unread: number };
export declare function emptyDayWords(options: { dayIso: string; todayIso: string; read: number; searching: boolean; lang: Lang }): string;
export declare function dayLabel(dateIso: string, lang: Lang): string;
export function priceWords(price: string | null, lang: "sv" | "en"): string;
