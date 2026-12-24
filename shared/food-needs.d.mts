export type FoodNeed = "vegetarian" | "vegan" | "gluten_free" | "halal" | "kosher";
export declare const FOOD_NEEDS: ReadonlyArray<{ key: FoodNeed; sv: string; en: string }>;
export declare const FOOD_NEED_KEYS: readonly FoodNeed[];
export declare function normalizeFoodNeeds(value: unknown): FoodNeed[];
export declare function parseFoodNeeds(value: unknown): FoodNeed[] | null;
export declare function foodNeedAnswer(facts: unknown, need: FoodNeed): "stated" | "denied" | "unstated";
