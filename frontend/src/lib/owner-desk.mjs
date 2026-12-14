// The owner's desk at /owner: signing in, the open reports and the corrections
// that apply now. Every call is same-origin and carries the owner's session
// cookie, which is HttpOnly: this never sees it. The server answers 401 to
// anyone else, and each answer here names that case, so the page can say
// "sign in again" instead of showing an empty list.
import { OWNER_TYPE_CHOICES } from "./owner-corrections.mjs";
import { PLACE_REPORT_KINDS } from "./owner-session.mjs";

const JSON_HEADERS = Object.freeze({ "Content-Type": "application/json", Accept: "application/json" });

function post(fetcher, path, body) {
  return fetcher(path, { method: "POST", credentials: "same-origin", headers: JSON_HEADERS, body: JSON.stringify(body ?? {}) });
}

function get(fetcher, path) {
  return fetcher(path, { credentials: "same-origin", headers: { Accept: "application/json" } });
}

const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
const time = (value) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);

/**
 * Sign in with the owner key. A key pasted with a stray line break still
 * works: the ends are trimmed, nothing else.
 */
export async function signInOwner(key, fetcher = globalThis.fetch) {
  const value = String(key ?? "").trim();
  if (!value) return { status: "wrong_key" };
  try {
    const reply = await post(fetcher, "/api/owner/session", { key: value });
    if (reply.ok) return { status: "signed_in" };
    if (reply.status === 401) return { status: "wrong_key" };
    if (reply.status === 429) {
      const body = await reply.json().catch(() => null);
      const seconds = Number(body?.retry_after_seconds);
      return Number.isFinite(seconds) && seconds > 0
        ? { status: "rate_limited", minutes: Math.ceil(seconds / 60) }
        : { status: "rate_limited" };
    }
    return { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

export async function signOutOwner(fetcher = globalThis.fetch) {
  try {
    return (await post(fetcher, "/api/owner/session/end")).ok;
  } catch {
    return false;
  }
}

function readTarget(raw) {
  const id = text(raw?.id);
  if (!id) return null;
  const label = text(raw.label);
  const source = text(raw.source);
  const located = Number.isFinite(raw.lat) && Number.isFinite(raw.lng);
  return { id, ...(label ? { label } : {}), ...(source ? { source } : {}), ...(located ? { lat: raw.lat, lng: raw.lng } : {}) };
}

/** One active correction from GET /api/owner/corrections, or null. */
export function readCorrection(raw) {
  const id = text(raw?.id);
  const target = readTarget(raw?.target);
  const at = time(raw?.at);
  const reason = text(raw?.reason);
  if (!id || !target || !at || !reason) return null;
  if (raw.action === "hide") return { id, at, target, action: "hide", value: null, reason };
  const osm = text(raw.value?.osm);
  return raw.action === "set_type" && osm ? { id, at, target, action: "set_type", value: { osm }, reason } : null;
}

/** One group of open reports from GET /api/owner/reports, or null. */
export function readReportGroup(raw) {
  const target = readTarget(raw?.target);
  const count = Number(raw?.count);
  const last = time(raw?.last_at);
  if (!target || !PLACE_REPORT_KINDS.includes(raw?.kind) || !Number.isInteger(count) || count < 1 || !last) return null;
  const notes = (Array.isArray(raw.notes) ? raw.notes : [])
    .map((note) => {
      const at = time(note?.at);
      const comment = text(note?.comment);
      const hours = text(note?.hours);
      return at && (comment || hours) ? { at, ...(comment ? { comment } : {}), ...(hours ? { hours } : {}) } : null;
    })
    .filter(Boolean);
  return { target, kind: raw.kind, count, firstAt: time(raw.first_at) ?? last, lastAt: last, notes };
}

/**
 * Everything the desk shows, read together. `reports` is null when this
 * server keeps no report queue. Lines the server could not read are counted,
 * never hidden: the owner should know the log needs a look.
 */
export async function readOwnerDesk(fetcher = globalThis.fetch) {
  try {
    const session = await get(fetcher, "/api/owner/session");
    if (!session.ok) return { status: "failed" };
    const about = await session.json().catch(() => null);
    if (about?.owner !== true) return { status: "signed_out" };
    const [corrections, reports] = await Promise.all([
      get(fetcher, "/api/owner/corrections"),
      about.reports === true ? get(fetcher, "/api/owner/reports") : Promise.resolve(null),
    ]);
    if (corrections.status === 401 || reports?.status === 401) return { status: "signed_out" };
    if (!corrections.ok || (reports && !reports.ok)) return { status: "failed" };
    const correctionBody = await corrections.json().catch(() => null);
    const reportBody = reports ? await reports.json().catch(() => null) : null;
    if (!Array.isArray(correctionBody?.corrections) || (reports && !Array.isArray(reportBody?.queue))) return { status: "failed" };
    const skipped = (Number(correctionBody.skipped_lines) || 0) + (Number(reportBody?.skipped_lines) || 0);
    return {
      status: "ready",
      // Newest first: the one just made is the one most likely to be undone.
      corrections: correctionBody.corrections.map(readCorrection).filter(Boolean)
        .sort((a, b) => b.at.localeCompare(a.at)),
      // The server's order: places with more reports first, then the latest.
      reports: reportBody ? reportBody.queue.map(readReportGroup).filter(Boolean) : null,
      skippedLines: skipped,
    };
  } catch {
    return { status: "failed" };
  }
}

/**
 * Close every open report of one kind about one place, as dismissed. Nothing
 * is erased: the reports stay in the server's log. A group that is already
 * gone (404) counts as dismissed.
 */
export async function dismissReportGroup({ targetId, kind }, fetcher = globalThis.fetch) {
  try {
    const reply = await post(fetcher, "/api/owner/reports/resolve", { target_id: targetId, kind, resolution: "dismissed" });
    if (reply.status === 401) return "signed_out";
    return reply.ok || reply.status === 404 ? "dismissed" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Put back a correction the owner just undid: the same place, action, type
 * and reason, written again as a new correction (the log never un-revokes).
 * The server checks it as it checks any other.
 */
export async function restoreOwnerCorrection(correction, fetcher = globalThis.fetch) {
  try {
    const reply = await post(fetcher, "/api/owner/corrections", {
      action: correction.action,
      target: correction.target,
      ...(correction.action === "set_type" ? { value: correction.value } : {}),
      reason: correction.reason,
    });
    if (reply.status === 401) return { status: "signed_out" };
    const body = reply.status === 201 ? await reply.json().catch(() => null) : null;
    const saved = readCorrection(body?.correction);
    return saved ? { status: "saved", correction: saved } : { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

/** The kind a re-type names, when it is one the day view offers; else null. */
export function ownerTypeForTag(osm) {
  return OWNER_TYPE_CHOICES.find((choice) => choice.osm === osm)?.type ?? null;
}

/**
 * Which correction a report most likely asks for, to start the form there.
 * Only a suggestion: the owner can always choose the other one.
 */
export function suggestedCorrection(kind) {
  if (kind === "closed") return { form: "hide", reason: "closed" };
  if (kind === "wrong_location") return { form: "hide", reason: "not_here" };
  if (kind === "wrong_type") return { form: "set_type" };
  return null;
}

/** Narrow a long list by what the owner types: name, id, source or reason. */
export function filterCorrections(corrections, query) {
  const words = String(query ?? "").toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return corrections;
  return corrections.filter((correction) => {
    const haystack = [correction.target.label, correction.target.id, correction.target.source, correction.reason, correction.value?.osm]
      .filter(Boolean).join(" ").toLocaleLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
