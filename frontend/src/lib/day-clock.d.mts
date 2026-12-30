export interface DayClock { start: string; suggested: boolean; times: string[]; stay: [number, number]; done?: string; end?: string; over?: boolean; free?: number; breakdown?: { done: string; visits: number; walk: number; wait: number } }
export function dayClock(input: { stops: any[]; walks: (number | null)[]; date?: string | null; now?: string | null; planStart?: string | null; planEnd?: string | null; strictEnd?: boolean; includeBreakdown?: boolean }): DayClock | null;
export interface RunningClock extends Omit<DayClock, "times"> {
  /** Null for a stop behind, skipped, or past the last one that can be timed. */
  times: (string | null)[];
  /** What the stated hours say about each new arrival, like the server's `arrival_hours`. */
  hours: ({ status: "ended" | "opens_later"; opens?: string } | null)[];
}
export function retimeDay(input: { stops: any[]; walks: (number | null)[]; start: string; from?: number;
  skipped?: (index: number) => boolean; planned?: (string | null)[] | null; planEnd?: string | null }): RunningClock | null;
export function stopDayparts(stops: any[], clock: DayClock | RunningClock | null): string[];
export function dayClockNote(clock: DayClock | RunningClock | null, lang?: "sv" | "en", options?: { finishShown?: boolean }): string;
export function lunchGap(stops: any[], clock: DayClock | RunningClock | null): { before: number; at: string } | null;
export function clockLabel(minute: number): string;
export function usualStay(stop: any): number;
