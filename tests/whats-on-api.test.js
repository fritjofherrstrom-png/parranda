"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildApp } = require("../server/app");
const { createWhatsOn } = require("../server/whats-on");

const QUESTION = { lat: 55.43, lng: 13.82, place: "Ystad", place_ref: null, country: "SE", from: "2026-12-25", to: "2026-12-31" };

async function ask(whatsOn, body) {
  const server = buildApp({ whatsOn, eventSupply: null }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/whats-on`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("the route answers with the contract and is never stored by the browser", async () => {
  const calendar = "https://town.example.org/calendar";
  const whatsOn = createWhatsOn({
    env: { PARRANDA_AGNOSTIC_EVENTS: "enabled" }, clock: () => "2026-12-25T10:00:00Z", hostPauseMs: 0, sleep: () => new Promise(setImmediate),
    directory: { places: [{ lat: 55.43, lng: 13.82, radius_km: 15, language: "sv", calendars: [{ url: calendar, label: "Town calendar" }] }] },
    fetcher: async (url) => (url === calendar ? new Response('<script type="application/ld+json">{"@type":"MusicEvent","name":"Jazz trio","startDate":"2026-12-27T19:00:00+01:00","url":"/jazz","location":{"@type":"Place","name":"Theatre House"}}</script>', { headers: { "content-type": "text/html" } }) : new Response(null, { status: 404 })),
  });
  const first = await ask(whatsOn, QUESTION);
  assert.deepEqual([first.status, first.cache, first.body.contract, first.body.status], [200, "no-store", "whats_on_v1", "collecting"]);
  let answer = first;
  for (let turn = 0; turn < 100 && answer.body.status === "collecting"; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    answer = await ask(whatsOn, QUESTION);
  }
  assert.equal(answer.body.status, "ready");
  assert.deepEqual(answer.body.events.map((row) => [row.title, row.time, row.venue, row.url]), [["Jazz trio", "19:00", "Theatre House", "https://town.example.org/jazz"]]);
});

test("a bad question is a 400, and without the event flag the answer is off", async () => {
  const whatsOn = createWhatsOn({ env: {} });
  assert.deepEqual(await ask(whatsOn, { ...QUESTION, from: "soon" }), { status: 400, cache: "no-store", body: { error: "invalid_dates" } });
  assert.equal((await ask(whatsOn, QUESTION)).body.status, "off");
});

test("nothing in the question can name a source or an address to read", async () => {
  let asked;
  await ask({ read: async (input) => { asked = input; return { contract: "whats_on_v1" }; } }, QUESTION);
  assert.deepEqual(asked, QUESTION);
  const seen = [];
  const whatsOn = createWhatsOn({ env: { PARRANDA_AGNOSTIC_EVENTS: "enabled" }, clock: () => "2026-12-25T10:00:00Z", directory: { places: [] }, hostPauseMs: 0, fetcher: async (url) => { seen.push(new URL(url).hostname); return new Response(null, { status: 404 }); } });
  await whatsOn.read({ ...QUESTION, url: "https://evil.example.org/", directory: { places: [] }, sources: ["https://evil.example.org/"] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(seen.length > 0 && seen.every((host) => ["query.wikidata.org", "overpass-api.de"].includes(host)));
});

test("behind the public guard a caller asking for too many cities gets a 429 with a retry time", async (t) => {
  const before = process.env.PARRANDA_PUBLIC_GUARD;
  process.env.PARRANDA_PUBLIC_GUARD = "enabled";
  t.after(() => { if (before === undefined) delete process.env.PARRANDA_PUBLIC_GUARD; else process.env.PARRANDA_PUBLIC_GUARD = before; });
  const whatsOn = createWhatsOn({ env: { PARRANDA_AGNOSTIC_EVENTS: "enabled" }, clock: () => "2026-12-25T10:00:00Z", directory: { places: [] }, hostPauseMs: 0, fetcher: async () => new Response(null, { status: 404 }) });
  const server = buildApp({ whatsOn, eventSupply: null }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = (lat) => fetch(`http://127.0.0.1:${server.address().port}/api/whats-on`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...QUESTION, lat }) });
  const statuses = [];
  for (let index = 0; index < 14; index += 1) statuses.push((await post(index)).status);
  assert.deepEqual(statuses, [...Array(12).fill(200), 429, 429]);
  const refused = await post(13);
  assert.deepEqual([refused.headers.get("cache-control"), (await refused.json()).error, Number(refused.headers.get("retry-after")) > 0], ["no-store", "rate_limited", true]);
  assert.equal((await post(0)).status, 200, "a city let in before is answered as ever");
});
