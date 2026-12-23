export interface DayClock { start: string; suggested: boolean; times: string[]; stay: [number, number] }
export function dayClock(input: { stops: any[]; walks: (number | null)[]; date?: string | null; now?: string | null }): DayClock | null;
export function stopDayparts(stops: any[], clock: DayClock | null): string[];
export function dayClockNote(clock: DayClock | null, lang?: "sv" | "en"): string;
export function clockLabel(minute: number): string;
export function usualStay(stop: any): number;
