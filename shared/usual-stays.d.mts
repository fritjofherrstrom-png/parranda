export declare const MEAL_TYPES: Set<string>;
export declare const BAR_TYPES: Set<string>;
export declare const BARS_OPEN_FROM: number;
export declare const DINNER_FROM: number;
export declare const DOOR_WAIT: number;
export declare function usualStayOf(type: unknown): number;
export declare function waitsForEvening(type: unknown, dined: boolean): number;
export declare const EARLY_DINNER: number;
export declare function beforeTheShow(waits: number, latest: number): number;
/** Events the traveller put in the day (stops with `chosen_event`). */
type EventStop = { chosen_event?: { category?: string | null } | null; time_window?: { local_start?: string | null; local_end?: string | null } | null } | null | undefined;
export declare function isOpenRun(category: string | null | undefined): boolean;
export declare function isOpenHouse(stop: EventStop): boolean;
export declare function eventStayOf(stop: EventStop): number;
export declare function eventStartOf(stop: EventStop): number | null;
export declare function eventClosesOf(stop: EventStop): number | null;
