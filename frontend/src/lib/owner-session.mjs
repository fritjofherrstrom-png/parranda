// What this server lets the day view offer about a place, asked once per page.
//
// GET /api/owner/session answers { owner, reports } when the owner's
// corrections are set up on this server, and the app's ordinary 404 when they
// are not. Anything but a clear answer means neither: the day view then shows
// no "Something wrong with this place?" and no owner controls, exactly as
// before. The cookie that makes `owner` true is HttpOnly; this never sees it.

export const NO_OWNER_SESSION = Object.freeze({ reports: false, owner: false });

export function readOwnerSession(status, body) {
  if (status !== 200 || !body || typeof body !== "object") return NO_OWNER_SESSION;
  return Object.freeze({ reports: body.reports === true, owner: body.owner === true });
}

let pending = null;

export function ownerSession(fetcher = globalThis.fetch) {
  if (pending) return pending;
  if (typeof fetcher !== "function") return Promise.resolve(NO_OWNER_SESSION);
  pending = Promise.resolve()
    .then(() => fetcher("/api/owner/session", { credentials: "same-origin", headers: { Accept: "application/json" } }))
    .then(async (reply) => readOwnerSession(reply?.status, reply?.ok ? await reply.json().catch(() => null) : null))
    .catch(() => NO_OWNER_SESSION);
  return pending;
}

// Tests only: forget the answer so the next call asks again.
export function forgetOwnerSession() {
  pending = null;
}

// The report form's choices, in the order people think of them.
export const PLACE_REPORT_KINDS = Object.freeze(["closed", "wrong_type", "wrong_hours", "wrong_location", "other"]);
export const PLACE_REPORT_COMMENT_MAX = 280;
export const PLACE_REPORT_HOURS_MAX = 120;

// The place as the report names it, and only what the queue keeps: its stable
// id, its name and the family of its source. Null when the stop has no id the
// server accepts (the queue groups reports by id).
const REPORT_TARGET_ID = /^[a-z0-9][a-z0-9_:.-]{0,127}$/i;
export function placeReportTarget(stop) {
  const id = String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim();
  if (!REPORT_TARGET_ID.test(id)) return null;
  const label = String(stop?.label || stop?.name || "").trim().slice(0, 200);
  const source = /^([a-z]+)-/.exec(id)?.[1];
  return { id, ...(label ? { label } : {}), ...(source ? { source } : {}) };
}

// An OpenStreetMap place can also be put right at the source, for everyone.
const OSM_ID = /^osm-(node|way|relation)-(\d+)$/;
export function openStreetMapUrl(id) {
  const match = OSM_ID.exec(String(id ?? ""));
  return match ? `https://www.openstreetmap.org/${match[1]}/${match[2]}` : null;
}

export async function sendPlaceReport({ target, kind, comment = "", hours = "", website = "" }, fetcher = globalThis.fetch) {
  const body = {
    target,
    kind,
    ...(comment.trim() ? { comment: comment.trim().slice(0, PLACE_REPORT_COMMENT_MAX) } : {}),
    ...(kind === "wrong_hours" && hours.trim() ? { hours: hours.trim().slice(0, PLACE_REPORT_HOURS_MAX) } : {}),
    ...(website ? { website } : {}),
  };
  const reply = await fetcher("/api/place-reports", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  return reply.status === 202;
}
