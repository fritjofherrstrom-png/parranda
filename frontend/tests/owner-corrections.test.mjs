// The owner's corrections from the day view (lib/owner-corrections.mjs): what
// is sent, and how each answer is read.
import test from "node:test";
import assert from "node:assert/strict";
import {
  OWNER_TYPE_CHOICES,
  ownerCorrectionTarget,
  revokeOwnerCorrection,
  saveOwnerCorrection,
} from "../src/lib/owner-corrections.mjs";

function fakeFetch(status, body = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    if (status === "offline") throw new TypeError("Failed to fetch");
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  return { fetcher, calls };
}

const stop = { id: "osm-node-102", label: "Stop b", lat: 55.598, lng: 12.998, type: "park", hours: "x" };

test("the target is the place's id, name, source family and position, nothing more", () => {
  assert.deepEqual(ownerCorrectionTarget(stop), { id: "osm-node-102", label: "Stop b", source: "osm", lat: 55.598, lng: 12.998 });
  assert.deepEqual(ownerCorrectionTarget({ id: "osm-node-1", label: "No position" }), { id: "osm-node-1", label: "No position", source: "osm" });
  assert.deepEqual(ownerCorrectionTarget({ id: "osm-node-1", label: "Null", lat: null, lng: null }), { id: "osm-node-1", label: "Null", source: "osm" },
    "a missing position is not 0,0");
  assert.equal(ownerCorrectionTarget({ id: "not an id!", label: "x" }), null);
});

test("hiding sends the action, the place and the reason, and reads the correction's id", async () => {
  const { fetcher, calls } = fakeFetch(201, { correction: { id: "c_abc123" } });
  const result = await saveOwnerCorrection({ action: "hide", target: ownerCorrectionTarget(stop), reason: "  Inte ett   ställe  " }, fetcher);
  assert.deepEqual(result, { status: "saved", id: "c_abc123", resolvedReports: 0 });
  assert.equal(calls[0].url, "/api/owner/corrections");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.deepEqual(calls[0].body, { action: "hide", target: ownerCorrectionTarget(stop), reason: "Inte ett ställe" });
});

test("a type correction sends only an offered kind's tag", async () => {
  const bar = OWNER_TYPE_CHOICES.find((choice) => choice.type === "bar");
  const { fetcher, calls } = fakeFetch(201, { correction: { id: "c_def456" } });
  const result = await saveOwnerCorrection({ action: "set_type", target: { id: "osm-node-1" }, value: { osm: bar.osm }, reason: "Rätt typ: Bar" }, fetcher);
  assert.deepEqual(result, { status: "saved", id: "c_def456", resolvedReports: 0 });
  assert.deepEqual(calls[0].body.value, { osm: "amenity=bar" });

  const refused = fakeFetch(201, { correction: { id: "c_x" } });
  assert.deepEqual(await saveOwnerCorrection({ action: "set_type", target: { id: "osm-node-1" }, value: { osm: "office=company" }, reason: "x" }, refused.fetcher),
    { status: "failed" });
  assert.equal(refused.calls.length, 0, "a kind the log would refuse is never sent");
});

test("nothing is sent without a reason or a known action", async () => {
  const { fetcher, calls } = fakeFetch(201, { correction: { id: "c_x" } });
  assert.deepEqual(await saveOwnerCorrection({ action: "hide", target: { id: "osm-node-1" }, reason: "   " }, fetcher), { status: "failed" });
  assert.deepEqual(await saveOwnerCorrection({ action: "set_hours", target: { id: "osm-node-1" }, reason: "x" }, fetcher), { status: "failed" });
  assert.equal(calls.length, 0);
});

test("each answer is read for what it means", async () => {
  const save = (status, body) => saveOwnerCorrection({ action: "hide", target: { id: "osm-node-1" }, reason: "x" }, fakeFetch(status, body).fetcher);
  assert.deepEqual(await save(401), { status: "signed_out" });
  assert.deepEqual(await save(400, { error: "bad_target" }), { status: "failed" });
  assert.deepEqual(await save(201, {}), { status: "failed" }, "no id, no correction to take back");
  assert.deepEqual(await save("offline"), { status: "failed" });

  const revoke = (status) => revokeOwnerCorrection("c_abc123", fakeFetch(status).fetcher);
  assert.equal(await revoke(200), "revoked");
  assert.equal(await revoke(404), "revoked", "a correction the server does not know no longer applies");
  assert.equal(await revoke(401), "signed_out");
  assert.equal(await revoke(500), "failed");
  assert.equal(await revoke("offline"), "failed");
  const { fetcher, calls } = fakeFetch(200);
  await revokeOwnerCorrection("c_abc123", fetcher);
  assert.equal(calls[0].url, "/api/owner/corrections/c_abc123/revoke");
  assert.equal(calls[0].init.method, "POST");
});

test("a correction made from a report names the report's kind and reads how many reports it closed", async () => {
  const { fetcher, calls } = fakeFetch(201, { correction: { id: "c_rep123" }, resolved_reports: 3 });
  const result = await saveOwnerCorrection({ action: "hide", target: { id: "osm-node-7", label: "X" }, reason: "Har stängt", fromReport: "closed" }, fetcher);
  assert.deepEqual(result, { status: "saved", id: "c_rep123", resolvedReports: 3 });
  assert.deepEqual(calls[0].body.from_report, { kind: "closed" });
  const plain = fakeFetch(201, { correction: { id: "c_plain1" } });
  await saveOwnerCorrection({ action: "hide", target: { id: "osm-node-7" }, reason: "x" }, plain.fetcher);
  assert.equal("from_report" in plain.calls[0].body, false, "a correction from the day view closes no reports");
});
