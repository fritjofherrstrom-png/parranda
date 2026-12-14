// The owner's desk at /owner (lib/owner-desk.mjs): signing in, reading the
// two lists, dismissing reports, putting an undone correction back, and the
// small rules the page draws from them.
import test from "node:test";
import assert from "node:assert/strict";
import {
  dismissReportGroup,
  filterCorrections,
  ownerTypeForTag,
  readCorrection,
  readOwnerDesk,
  readReportGroup,
  restoreOwnerCorrection,
  signInOwner,
  signOutOwner,
  suggestedCorrection,
} from "../src/lib/owner-desk.mjs";

// Answers by path; a function answers from the request.
function routes(table) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    const entry = table[url];
    if (entry === "offline") throw new TypeError("Failed to fetch");
    const [status, body] = typeof entry === "function" ? entry(init) : entry ?? [404, { error: "not_found" }];
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  return { fetcher, calls };
}

const HIDE = { v: 1, event: "add", id: "c_aaa111", at: "2026-12-10T09:00:00.000Z",
  target: { id: "overture-537a9f68", label: "Flat Service", source: "overture", lat: 50.08, lng: 14.42 },
  action: "hide", value: null, reason: "Inte ett ställe att besöka" };
const RETYPE = { v: 1, event: "add", id: "c_bbb222", at: "2026-12-12T09:00:00.000Z",
  target: { id: "osm-node-5", label: "Bar Nu" }, action: "set_type", value: { osm: "amenity=bar" }, reason: "Rätt typ: Bar" };
const GROUP = { target: { id: "osm-node-9", label: "Kafé", source: "osm" }, kind: "wrong_hours", count: 2,
  first_at: "2026-12-01T10:00:00.000Z", last_at: "2026-12-03T10:00:00.000Z",
  notes: [{ at: "2026-12-03T10:00:00.000Z", hours: "tis–lör 10–18" }, { at: "2026-12-01T10:00:00.000Z", comment: "Stängt på måndagar" }, { at: "bad" }] };

test("signing in trims a pasted key and names each refusal", async () => {
  const ok = routes({ "/api/owner/session": [200, { owner: true }] });
  assert.deepEqual(await signInOwner("  the key \n", ok.fetcher), { status: "signed_in" });
  assert.deepEqual(ok.calls[0].body, { key: "the key" });
  assert.equal(ok.calls[0].init.method, "POST");
  assert.equal(ok.calls[0].init.credentials, "same-origin");
  assert.deepEqual(await signInOwner("x", routes({ "/api/owner/session": [401, { error: "wrong_key" }] }).fetcher), { status: "wrong_key" });
  assert.deepEqual(await signInOwner("x", routes({ "/api/owner/session": [429, { retry_after_seconds: 61 }] }).fetcher),
    { status: "rate_limited", minutes: 2 });
  assert.deepEqual(await signInOwner("x", routes({ "/api/owner/session": [429, {}] }).fetcher), { status: "rate_limited" });
  assert.deepEqual(await signInOwner("x", routes({ "/api/owner/session": "offline" }).fetcher), { status: "failed" });
  const empty = routes({});
  assert.deepEqual(await signInOwner("   ", empty.fetcher), { status: "wrong_key" });
  assert.equal(empty.calls.length, 0, "an empty key is not sent");
});

test("signing out posts the end of the session", async () => {
  const { fetcher, calls } = routes({ "/api/owner/session/end": [200, { owner: false }] });
  assert.equal(await signOutOwner(fetcher), true);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(await signOutOwner(routes({ "/api/owner/session/end": "offline" }).fetcher), false);
});

test("the desk reads both lists, newest correction first, and counts unreadable lines", async () => {
  const { fetcher } = routes({
    "/api/owner/session": [200, { owner: true, reports: true }],
    "/api/owner/corrections": [200, { corrections: [HIDE, RETYPE, { id: "c_broken1" }], skipped_lines: 1 }],
    "/api/owner/reports": [200, { queue: [GROUP, { kind: "nonsense" }], skipped_lines: 2 }],
  });
  const desk = await readOwnerDesk(fetcher);
  assert.equal(desk.status, "ready");
  assert.deepEqual(desk.corrections.map((c) => c.id), ["c_bbb222", "c_aaa111"]);
  assert.deepEqual(desk.corrections[1].target, HIDE.target, "the place as it was corrected, with its position");
  assert.equal(desk.reports.length, 1);
  assert.equal(desk.reports[0].firstAt, GROUP.first_at);
  assert.equal(desk.reports[0].notes.length, 2, "a note without a time or words is dropped");
  assert.equal(desk.skippedLines, 3);
});

test("a server without a report queue gives the desk no reports, and asks for none", async () => {
  const { fetcher, calls } = routes({
    "/api/owner/session": [200, { owner: true, reports: false }],
    "/api/owner/corrections": [200, { corrections: [] }],
  });
  const desk = await readOwnerDesk(fetcher);
  assert.deepEqual(desk, { status: "ready", corrections: [], reports: null, skippedLines: 0 });
  assert.equal(calls.some((call) => call.url === "/api/owner/reports"), false);
});

test("the desk is signed out when the session says so or a list answers 401, and failed otherwise", async () => {
  assert.deepEqual(await readOwnerDesk(routes({ "/api/owner/session": [200, { owner: false, reports: true }] }).fetcher), { status: "signed_out" });
  assert.deepEqual(await readOwnerDesk(routes({
    "/api/owner/session": [200, { owner: true, reports: true }],
    "/api/owner/corrections": [200, { corrections: [] }],
    "/api/owner/reports": [401, { error: "not_signed_in" }],
  }).fetcher), { status: "signed_out" });
  assert.deepEqual(await readOwnerDesk(routes({ "/api/owner/session": [503, {}] }).fetcher), { status: "failed" });
  assert.deepEqual(await readOwnerDesk(routes({
    "/api/owner/session": [200, { owner: true }],
    "/api/owner/corrections": [200, { nothing: true }],
  }).fetcher), { status: "failed" });
  assert.deepEqual(await readOwnerDesk(routes({ "/api/owner/session": "offline" }).fetcher), { status: "failed" });
});

test("only whole corrections and report groups are read", () => {
  assert.equal(readCorrection({ ...HIDE, reason: "" }), null);
  assert.equal(readCorrection({ ...RETYPE, value: null }), null);
  assert.equal(readCorrection({ ...HIDE, action: "set_hours" }), null);
  assert.equal(readCorrection({ ...HIDE, at: "yesterday" }), null);
  assert.equal(readReportGroup({ ...GROUP, count: 0 }), null);
  assert.equal(readReportGroup({ ...GROUP, target: {} }), null);
});

test("dismissing a group posts it as dismissed; a group already gone counts as dismissed", async () => {
  const { fetcher, calls } = routes({ "/api/owner/reports/resolve": [200, { resolved: 2 }] });
  assert.equal(await dismissReportGroup({ targetId: "osm-node-9", kind: "wrong_hours" }, fetcher), "dismissed");
  assert.deepEqual(calls[0].body, { target_id: "osm-node-9", kind: "wrong_hours", resolution: "dismissed" });
  assert.equal(await dismissReportGroup({ targetId: "x", kind: "other" }, routes({ "/api/owner/reports/resolve": [404, {}] }).fetcher), "dismissed");
  assert.equal(await dismissReportGroup({ targetId: "x", kind: "other" }, routes({ "/api/owner/reports/resolve": [401, {}] }).fetcher), "signed_out");
  assert.equal(await dismissReportGroup({ targetId: "x", kind: "other" }, routes({ "/api/owner/reports/resolve": [500, {}] }).fetcher), "failed");
});

test("putting an undone correction back writes the same place, action, type and reason as a new one", async () => {
  const saved = { ...RETYPE, id: "c_new999", at: "2026-12-14T10:00:00.000Z" };
  const { fetcher, calls } = routes({ "/api/owner/corrections": [201, { correction: saved, resolved_reports: 0 }] });
  const result = await restoreOwnerCorrection(readCorrection(RETYPE), fetcher);
  assert.equal(result.status, "saved");
  assert.equal(result.correction.id, "c_new999");
  assert.deepEqual(calls[0].body, { action: "set_type", target: RETYPE.target, value: { osm: "amenity=bar" }, reason: "Rätt typ: Bar" });
  const hide = routes({ "/api/owner/corrections": [201, { correction: { ...HIDE, id: "c_new888" } }] });
  await restoreOwnerCorrection(readCorrection(HIDE), hide.fetcher);
  assert.equal("value" in hide.calls[0].body, false, "a hide carries no value");
  assert.deepEqual(await restoreOwnerCorrection(readCorrection(HIDE), routes({ "/api/owner/corrections": [401, {}] }).fetcher), { status: "signed_out" });
  assert.deepEqual(await restoreOwnerCorrection(readCorrection(HIDE), routes({ "/api/owner/corrections": [400, {}] }).fetcher), { status: "failed" });
});

test("a report suggests the correction it points at, and only that", () => {
  assert.deepEqual(suggestedCorrection("closed"), { form: "hide", reason: "closed" });
  assert.deepEqual(suggestedCorrection("wrong_location"), { form: "hide", reason: "not_here" });
  assert.deepEqual(suggestedCorrection("wrong_type"), { form: "set_type" });
  assert.equal(suggestedCorrection("wrong_hours"), null);
  assert.equal(suggestedCorrection("other"), null);
});

test("a re-type is named by its kind when the day view offers it, else not at all", () => {
  assert.equal(ownerTypeForTag("amenity=bar"), "bar");
  assert.equal(ownerTypeForTag("shop=antiques"), null);
  assert.equal(ownerTypeForTag(null), null);
});

test("the search narrows by every word, across name, id, source, reason and tag", () => {
  const list = [readCorrection(HIDE), readCorrection(RETYPE)];
  assert.deepEqual(filterCorrections(list, "").map((c) => c.id), ["c_aaa111", "c_bbb222"]);
  assert.deepEqual(filterCorrections(list, "flat").map((c) => c.id), ["c_aaa111"]);
  assert.deepEqual(filterCorrections(list, "OVERTURE ställe").map((c) => c.id), ["c_aaa111"]);
  assert.deepEqual(filterCorrections(list, "amenity=bar").map((c) => c.id), ["c_bbb222"]);
  assert.deepEqual(filterCorrections(list, "flat bar"), []);
});
