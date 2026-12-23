/** What the server says it is doing; null when it does not say. */
export type PlannerStage = "finding_places" | "composing_day";
export function fetchPlannerLifecycle(url: string, options: {
  payload: unknown;
  signal: AbortSignal;
  onPending?: (frame: { stage: PlannerStage | null }) => void;
  onCancellationReady?: (cancel: () => void) => void;
  fetcher?: typeof fetch;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}): Promise<{ response: Response; body: any }>;
