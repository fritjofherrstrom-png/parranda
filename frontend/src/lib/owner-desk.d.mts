import type { OwnerCorrectionTarget, OwnerHideReason } from "./owner-corrections.mjs";
import type { PlaceReportKind } from "./owner-session.mjs";

export interface DeskCorrection {
  id: string;
  at: string;
  target: OwnerCorrectionTarget;
  action: "hide" | "set_type";
  value: { osm: string } | null;
  reason: string;
}
export interface DeskReportNote {
  at: string;
  comment?: string;
  hours?: string;
}
export interface DeskReportGroup {
  target: OwnerCorrectionTarget;
  kind: PlaceReportKind;
  count: number;
  firstAt: string;
  lastAt: string;
  notes: DeskReportNote[];
}
export type OwnerDesk =
  | { status: "ready"; corrections: DeskCorrection[]; reports: DeskReportGroup[] | null; skippedLines: number }
  | { status: "signed_out" }
  | { status: "failed" };
export type OwnerSignIn =
  | { status: "signed_in" }
  | { status: "wrong_key" }
  | { status: "rate_limited"; minutes?: number }
  | { status: "failed" };
export interface SuggestedCorrection {
  form: "hide" | "set_type";
  reason?: OwnerHideReason;
}

export function signInOwner(key: string, fetcher?: typeof fetch): Promise<OwnerSignIn>;
export function signOutOwner(fetcher?: typeof fetch): Promise<boolean>;
export function readCorrection(raw: unknown): DeskCorrection | null;
export function readReportGroup(raw: unknown): DeskReportGroup | null;
export function readOwnerDesk(fetcher?: typeof fetch): Promise<OwnerDesk>;
export function dismissReportGroup(
  group: { targetId: string; kind: PlaceReportKind },
  fetcher?: typeof fetch,
): Promise<"dismissed" | "signed_out" | "failed">;
export function restoreOwnerCorrection(
  correction: DeskCorrection,
  fetcher?: typeof fetch,
): Promise<{ status: "saved"; correction: DeskCorrection } | { status: "signed_out" } | { status: "failed" }>;
export function ownerTypeForTag(osm: string | null | undefined): string | null;
export function suggestedCorrection(kind: PlaceReportKind): SuggestedCorrection | null;
export function filterCorrections<T extends DeskCorrection>(corrections: T[], query: string): T[];
