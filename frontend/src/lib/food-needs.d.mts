import type { FoodNeed } from "../../../shared/food-needs.mjs";

export declare const FOOD_NEEDS_KEY: string;
export declare function readFoodNeeds(): FoodNeed[];
export declare function writeFoodNeeds(value: readonly FoodNeed[]): void;
export declare function foodNeedNote(
  stops: ReadonlyArray<object> | null | undefined,
  needs: unknown,
  lang?: "sv" | "en",
): string | null;
