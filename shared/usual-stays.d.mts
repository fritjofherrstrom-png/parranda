export declare const MEAL_TYPES: Set<string>;
export declare const BAR_TYPES: Set<string>;
export declare const BARS_OPEN_FROM: number;
export declare const DINNER_FROM: number;
export declare const DOOR_WAIT: number;
export declare function usualStayOf(type: unknown): number;
export declare function waitsForEvening(type: unknown, dined: boolean): number;
