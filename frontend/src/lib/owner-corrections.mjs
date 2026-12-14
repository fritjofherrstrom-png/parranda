// The owner's corrections, from the open stop: hide a place everywhere, or put
// its type right. Both are written to the server's corrections log
// (POST /api/owner/corrections) and apply to every day from then on; the day on
// screen is then rebuilt like Replace. Undo revokes the correction
// (POST /api/owner/corrections/:id/revoke). Only the owner's signed-in
// session (an HttpOnly cookie this never sees) is allowed either; the server
// answers 401 to anyone else.
import { placeReportTarget } from "./owner-session.mjs";

// The kinds a place can be re-typed to: one OpenStreetMap tag for each kind
// the loader maps a plain tag to (server/place-candidates/open-data-loader.js
// OSM_TAG_MAP, rows without an extra condition). A root test holds the two
// lists together. Grouped as people look for them: eat and drink, culture
// and shops, outdoors.
export const OWNER_TYPE_CHOICES = Object.freeze([
  { type: "restaurant", osm: "amenity=restaurant" },
  { type: "cafe", osm: "amenity=cafe" },
  { type: "street-food", osm: "amenity=fast_food" },
  { type: "bar", osm: "amenity=bar" },
  { type: "museum", osm: "tourism=museum" },
  { type: "gallery", osm: "tourism=gallery" },
  { type: "castle", osm: "historic=castle" },
  { type: "vintage-shop", osm: "shop=second_hand" },
  { type: "market", osm: "amenity=marketplace" },
  { type: "park", osm: "leisure=park" },
  { type: "garden", osm: "leisure=garden" },
  { type: "beach", osm: "natural=beach" },
  { type: "viewpoint", osm: "tourism=viewpoint" },
  { type: "promenade", osm: "man_made=pier" },
].map(Object.freeze));

// Why a place is hidden, in the order the owner meets them. "other" asks for
// the owner's own words.
export const OWNER_HIDE_REASONS = Object.freeze(["not_a_place", "closed", "not_here", "other"]);
export const OWNER_REASON_MAX = 280;

// The place as the correction names it: the report's id, name and source
// family, and where it is, so the owner's list can show a correction whose
// place has since moved or gone. Null without an id the server accepts.
export function ownerCorrectionTarget(stop) {
  const target = placeReportTarget(stop);
  if (!target) return null;
  const lat = Number(stop?.lat);
  const lng = Number(stop?.lng);
  const located = stop?.lat != null && stop?.lng != null && Number.isFinite(lat) && Number.isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  return { ...target, ...(located ? { lat, lng } : {}) };
}

/**
 * Save one correction. Answers { status: "saved", id, resolvedReports } when
 * the server wrote it, { status: "signed_out" } when it no longer takes this
 * browser as the owner, and { status: "failed" } for anything else (refused,
 * unreachable). `fromReport` (a report kind) also closes the open reports of
 * that kind about the place, as "corrected".
 */
export async function saveOwnerCorrection({ action, target, value = null, reason, fromReport = null }, fetcher = globalThis.fetch) {
  const text = String(reason ?? "").replace(/\s+/g, " ").trim().slice(0, OWNER_REASON_MAX);
  if ((action !== "hide" && action !== "set_type") || !target?.id || !text ||
      (action === "set_type" && !OWNER_TYPE_CHOICES.some((choice) => choice.osm === value?.osm))) {
    return { status: "failed" };
  }
  try {
    const reply = await fetcher("/api/owner/corrections", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action, target, ...(action === "set_type" ? { value: { osm: value.osm } } : {}), reason: text,
        ...(typeof fromReport === "string" && fromReport ? { from_report: { kind: fromReport } } : {}) }),
    });
    if (reply.status === 401) return { status: "signed_out" };
    const body = reply.status === 201 ? await reply.json().catch(() => null) : null;
    const id = body?.correction?.id;
    const resolvedReports = Number.isInteger(body?.resolved_reports) && body.resolved_reports > 0 ? body.resolved_reports : 0;
    return typeof id === "string" && id ? { status: "saved", id, resolvedReports } : { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

/**
 * Take a correction back. "revoked" also when the server no longer knows it
 * (404): either way it no longer applies.
 */
export async function revokeOwnerCorrection(id, fetcher = globalThis.fetch) {
  if (typeof id !== "string" || !id) return "failed";
  try {
    const reply = await fetcher(`/api/owner/corrections/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
    });
    if (reply.status === 401) return "signed_out";
    return reply.ok || reply.status === 404 ? "revoked" : "failed";
  } catch {
    return "failed";
  }
}
