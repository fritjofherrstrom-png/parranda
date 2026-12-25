export type DayWindow = { start: string | null; end: string | null };
export declare const EARLIEST_START: number;
export declare const SHORTEST_WINDOW: number;
export declare const clockMinutes: (value: unknown) => number | null;
export declare function normalizeDayWindow(value: unknown): DayWindow | null;
