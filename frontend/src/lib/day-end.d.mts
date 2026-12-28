import type { DayClock, RunningClock } from "./day-clock.mjs";
export function dayEndNotes(stops: any[] | null | undefined, time: any, lang?: string): string[];
export function finishAdvice(clock: DayClock | RunningClock | null, lastStop: unknown, lang?: string): { headline: string; detail: string } | null;
export function earlierStart(input: {
  stops: any[]; walks: (number | null)[]; date?: string | null; now?: string | null;
  start: string | null; end: string | null; local?: { date: string; clock: string } | null;
}): { start: string; done: string } | null;
