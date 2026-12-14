export interface OwnerSession {
  readonly reports: boolean;
  readonly owner: boolean;
}
export type PlaceReportKind = "closed" | "wrong_type" | "wrong_hours" | "wrong_location" | "other";
export interface PlaceReportTarget {
  id: string;
  label?: string;
  source?: string;
}
export const NO_OWNER_SESSION: OwnerSession;
export function readOwnerSession(status: number | undefined, body: unknown): OwnerSession;
export function ownerSession(fetcher?: typeof fetch): Promise<OwnerSession>;
export function forgetOwnerSession(): void;
export const PLACE_REPORT_KINDS: readonly PlaceReportKind[];
export const PLACE_REPORT_COMMENT_MAX: number;
export const PLACE_REPORT_HOURS_MAX: number;
export function placeReportTarget(stop: unknown): PlaceReportTarget | null;
export function openStreetMapUrl(id: unknown): string | null;
export function sendPlaceReport(
  report: { target: PlaceReportTarget; kind: PlaceReportKind; comment?: string; hours?: string; website?: string },
  fetcher?: typeof fetch,
): Promise<boolean>;
