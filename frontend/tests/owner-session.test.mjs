import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  NO_OWNER_SESSION,
  forgetOwnerSession,
  openStreetMapUrl,
  ownerSession,
  placeReportTarget,
  readOwnerSession,
  sendPlaceReport,
} from "../src/lib/owner-session.mjs";

const stopLine = readFileSync(new URL("../src/components/planner/StopLine.tsx", import.meta.url), "utf8");
const placeReport = readFileSync(new URL("../src/components/planner/PlaceReport.tsx", import.meta.url), "utf8");

test("only a clear answer from the owner routes turns anything on", () => {
  assert.deepEqual(readOwnerSession(200, { owner: false, reports: true }), { owner: false, reports: true });
  assert.deepEqual(readOwnerSession(200, { owner: true, reports: true }), { owner: true, reports: true });
  // The routes off (404), a failing server, a body that is not the answer.
  assert.deepEqual(readOwnerSession(404, null), NO_OWNER_SESSION);
  assert.deepEqual(readOwnerSession(500, { owner: true, reports: true }), NO_OWNER_SESSION);
  assert.deepEqual(readOwnerSession(200, { owner: "yes", reports: 1 }), NO_OWNER_SESSION);
  assert.deepEqual(readOwnerSession(200, "<html>"), NO_OWNER_SESSION);
});

test("the session is asked once per page, and a failure means neither", async () => {
  forgetOwnerSession();
  let calls = 0;
  const answer = async () => { calls += 1; return { status: 200, ok: true, json: async () => ({ owner: false, reports: true }) }; };
  assert.deepEqual(await ownerSession(answer), { owner: false, reports: true });
  assert.deepEqual(await ownerSession(answer), { owner: false, reports: true });
  assert.equal(calls, 1);

  forgetOwnerSession();
  assert.deepEqual(await ownerSession(async () => { throw new TypeError("offline"); }), NO_OWNER_SESSION);
  forgetOwnerSession();
  assert.deepEqual(await ownerSession(async () => ({ status: 404, ok: false, json: async () => ({}) })), NO_OWNER_SESSION);
  forgetOwnerSession();
});

test("a report names the place by its stable id, name and source family, never where it is", () => {
  assert.deepEqual(placeReportTarget({ id: "osm-node-102", label: "Stop b", lat: 55.6, lng: 13 }),
    { id: "osm-node-102", label: "Stop b", source: "osm" });
  assert.deepEqual(placeReportTarget({ candidate_id: "overture-537a9f68", name: "Flat Service" }),
    { id: "overture-537a9f68", label: "Flat Service", source: "overture" });
  // No id the queue can group by: no report link.
  assert.equal(placeReportTarget({ label: "No id" }), null);
  assert.equal(placeReportTarget({ id: "has spaces", label: "Bad id" }), null);
});

test("an OpenStreetMap place links to its own page there", () => {
  assert.equal(openStreetMapUrl("osm-node-102"), "https://www.openstreetmap.org/node/102");
  assert.equal(openStreetMapUrl("osm-way-7"), "https://www.openstreetmap.org/way/7");
  assert.equal(openStreetMapUrl("osm-relation-9"), "https://www.openstreetmap.org/relation/9");
  assert.equal(openStreetMapUrl("overture-537a9f68"), null);
  assert.equal(openStreetMapUrl("osm-node-12a"), null);
});

test("the report carries what is wrong and only the words that belong to it", async () => {
  const sent = [];
  const accept = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { status: 202 }; };
  const target = { id: "osm-node-102", label: "Stop b", source: "osm" };
  assert.equal(await sendPlaceReport({ target, kind: "wrong_hours", comment: "  Skylt på dörren ", hours: "tis–sön 10–17" }, accept), true);
  // Hours only go with "wrong hours"; an empty comment is not sent.
  assert.equal(await sendPlaceReport({ target, kind: "closed", comment: " ", hours: "tis–sön 10–17" }, accept), true);
  assert.deepEqual(sent, [
    { url: "/api/place-reports", body: { target, kind: "wrong_hours", comment: "Skylt på dörren", hours: "tis–sön 10–17" } },
    { url: "/api/place-reports", body: { target, kind: "closed" } },
  ]);
  // The server refusing is a failure the form says out loud.
  assert.equal(await sendPlaceReport({ target, kind: "other" }, async () => ({ status: 400 })), false);
});

test("the link sits last in the place information, only where reports are taken, and not for the owner", () => {
  // The owner corrects a place (OwnerCorrection) instead of reporting it to themselves.
  assert.match(stopLine, /const reportTarget = ownerAccess\.reports && !ownerAccess\.owner \? placeReportTarget\(stop\) : null;/);
  assert.match(stopLine, /const ownerCorrects = ownerAccess\.owner && Boolean\(correctStop\) && hasRealId && !kept;/);
  assert.match(stopLine, /\(visitContent \|\| sourceLabel \|\| stop\?\.candidate_status === "partial" \|\| reportTarget\) && \(/);
  assert.match(stopLine, /\{reportTarget && <PlaceReport key=\{reportTarget\.id\} target=\{reportTarget\} t=\{t\} \/>\}\s*<\/div>\s*<\/details>/);
  // Fields at 16px: a phone does not zoom into them.
  assert.match(placeReport, /text-\[1rem\]/);
});
