export interface VisitFact { value: string; source: string }
export type VisitFacts = Partial<Record<
  "wheelchair" | "wheelchair_toilet" | "fee" | "reservation" | "price" |
  "vegetarian" | "vegan" | "gluten_free" | "halal" | "kosher", VisitFact>>;
type StopWithFacts = { visit_facts?: VisitFacts | null } | null | undefined;

export declare function stopVisitFactLines(stop: StopWithFacts, lang?: "sv" | "en"): Array<{ kind: "visit" | "access"; text: string }>;
export declare function stopReservationLabel(stop: StopWithFacts, lang?: "sv" | "en"): string | null;
