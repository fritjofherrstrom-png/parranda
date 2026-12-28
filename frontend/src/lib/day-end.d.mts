import type { DayClock, RunningClock } from "./day-clock.mjs";
export function dayEndNotes(stops: any[] | null | undefined, time: any, lang?: string): string[];
export function finishAdvice(clock: DayClock | RunningClock | null, lastStop: unknown, lang?: string): { headline: string; detail: string } | null;
