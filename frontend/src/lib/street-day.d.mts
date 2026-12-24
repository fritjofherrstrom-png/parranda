import type { DayClock, RunningClock } from "./day-clock.mjs";

export const STREET_KEY: string;
export const STAY_KEY: string;
export const STAY_MAX: number;

export interface PlaceClock { date: string; clock: string }
export interface TimesFrom { at: string; stop: string; walk: number }
export interface StreetMarks { date: string | null; skipped: string[]; timesFrom: TimesFrom | null }
export interface WalkLeg { km: number | null; minutes: number | null }

export function stopId(stop: any): string;
export function placeClock(time: any, instant?: number): PlaceClock | null;
export function readStreetMarks(value: any, date: string | null): StreetMarks;

export interface StreetLine<Lead extends WalkLeg = WalkLeg> {
  plan: DayClock | null;
  clock: DayClock | RunningClock | null;
  legs: (WalkLeg | null)[];
  walks: (number | null)[];
  lead: Lead | null;
  /** The stops not skipped today, as indexes into the line. */
  active: number[];
  /** The stop the times go on from, or -1 for the plan's own times. */
  from: number;
}
export interface StreetLineInput<Lead extends WalkLeg = WalkLeg> {
  core: any[];
  live?: boolean;
  legs: (WalkLeg | null)[];
  startLeg?: Lead | null;
  date?: string | null;
  now?: string | null;
  planHours?: { plan_start?: string; plan_end?: string } | null;
  skipped?: ReadonlySet<string>;
  timesFrom?: TimesFrom | null;
}
export function streetLine<Lead extends WalkLeg = WalkLeg>(input: StreetLineInput<Lead>): StreetLine<Lead>;
export function stopByTheClock(line: StreetLine, clock: string): number | null;
export function timesDiffer(shown: DayClock | RunningClock | null, next: DayClock | RunningClock | null, minutes?: number): boolean;

export function dayAsText(input: {
  lang: "sv" | "en";
  place: string | null;
  date: string | null | undefined;
  stops: any[];
  timeOf: (stop: any) => string | null | undefined;
  timingOf?: (stop: any) => string;
  skipped?: ReadonlySet<string>;
  mapsPlaceContext?: string | null;
}): string;
