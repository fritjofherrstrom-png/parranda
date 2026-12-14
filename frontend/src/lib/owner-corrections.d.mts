import type { PlaceReportTarget } from "./owner-session.mjs";

export type OwnerCorrectionAction = "hide" | "set_type";
export type OwnerHideReason = "not_a_place" | "closed" | "not_here" | "other";
export interface OwnerTypeChoice {
  readonly type: string;
  readonly osm: string;
}
export interface OwnerCorrectionTarget extends PlaceReportTarget {
  lat?: number;
  lng?: number;
}
export type OwnerCorrectionSave =
  | { status: "saved"; id: string; resolvedReports: number }
  | { status: "signed_out" }
  | { status: "failed" };

export const OWNER_TYPE_CHOICES: readonly OwnerTypeChoice[];
export const OWNER_HIDE_REASONS: readonly OwnerHideReason[];
export const OWNER_REASON_MAX: number;
export function ownerCorrectionTarget(stop: unknown): OwnerCorrectionTarget | null;
export function saveOwnerCorrection(
  correction: {
    action: OwnerCorrectionAction;
    target: OwnerCorrectionTarget;
    value?: { osm: string } | null;
    reason: string;
    /** A report kind: the open reports of that kind about the place close as "corrected". */
    fromReport?: string | null;
  },
  fetcher?: typeof fetch,
): Promise<OwnerCorrectionSave>;
export function revokeOwnerCorrection(id: string, fetcher?: typeof fetch): Promise<"revoked" | "signed_out" | "failed">;

/** What the day view asks for when the owner corrects a stop. */
export type OwnerCorrectionRequest =
  | { action: "hide"; reason: string }
  | { action: "set_type"; type: string; osm: string; reason: string };
/** The correction a change carries, for its receipt and its Undo. */
export interface OwnerCorrectionReceipt {
  id: string;
  action: OwnerCorrectionAction;
  label: string;
  type?: string;
}
export type OwnerCorrectionResult = "saved" | "refused" | "signed_out" | "failed";
