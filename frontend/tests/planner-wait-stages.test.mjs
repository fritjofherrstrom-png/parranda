/**
 * A first visit to a place can take 20 to 50 seconds, and one sentence stood
 * unchanged all that time (Dec 2026). The wait now says the stage the server
 * itself reports, and after a while that a first search takes longer. Nothing
 * is estimated: no percentage, no countdown, and an unknown stage keeps the
 * plain sentence.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { mountPlanner } from "./helpers/planner-harness.mjs";

const token = "a".repeat(48);
const frame = (stage) => ({ planner_lifecycle: { version: 1, state: "warm_pending", token,
  retry_after_ms: 1000, remaining_ms: 80000, max_polls: 30, ...(stage ? { stage } : {}) } });
const NOTE = { en: "The first search for a place can take up to a minute.", sv: "Första sökningen på en plats kan ta upp till en minut." };

async function waiting(t, stage, { lang = "en", url = `http://localhost/anywhere?place=Lisbon&lang=${lang}` } = {}) {
  const h = await mountPlanner({ url });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  await h.fetchMock.respond(h.fetchMock.pending().find((c) => c.url.startsWith("/api/route-recommendations")), frame(stage), 202);
  return h;
}
const poll = async (h, stage) => {
  await h.clock.advance(1000);
  const call = h.fetchMock.pending().find((c) => c.url === "/api/planner-status");
  assert.ok(call, "the planner asks for the same job");
  await h.fetchMock.respond(call, frame(stage), 202);
};
const region = (h) => {
  const regions = [...h.container.querySelectorAll('main [aria-live="polite"]')];
  assert.equal(regions.length, 1, "one polite live region");
  return regions[0];
};
const visible = (h) => {
  const copy = h.container.querySelector("main").cloneNode(true);
  copy.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return copy.textContent;
};

test("the wait names the server's own stage, in English and Swedish", async (t) => {
  const en = await waiting(t, "finding_places");
  assert.equal(region(en).textContent, "Finding places in Lisbon …");
  await poll(en, "composing_day");
  assert.equal(region(en).textContent, "Putting your day together …");
});

test("the Swedish stages", async (t) => {
  const sv = await waiting(t, "finding_places", { lang: "sv" });
  assert.equal(region(sv).textContent, "Letar platser i Lisbon …");
  await poll(sv, "composing_day");
  assert.equal(region(sv).textContent, "Sätter ihop din dag …");
});

test("an older server or an unknown stage keeps the plain sentence", async (t) => {
  const h = await waiting(t, null);
  assert.equal(region(h).textContent, "Finding places and building your day …");
  await poll(h, "polishing");
  assert.equal(region(h).textContent, "Finding places and building your day …");
});

test("a poll with the same stage writes nothing to the live region", async (t) => {
  const h = await waiting(t, "finding_places");
  let writes = 0;
  const observer = new h.window.MutationObserver((records) => { writes += records.length; });
  observer.observe(region(h), { childList: true, characterData: true, subtree: true });
  await poll(h, "finding_places");
  await poll(h, "finding_places");
  assert.equal(writes + observer.takeRecords().length, 0);
  observer.disconnect();
});

for (const lang of ["en", "sv"]) test(`${lang}: after about 20 seconds one calm line stands where the title's shape was`, async (t) => {
  const h = await waiting(t, "finding_places", { lang });
  const heading = () => h.container.querySelector('[data-day-shape="heading"]');
  await h.clock.advance(900);
  await poll(h, "finding_places");
  assert.doesNotMatch(h.text(), new RegExp(NOTE[lang]));
  const rows = heading().parentElement.childElementCount;
  for (let i = 0; i < 20; i += 1) await poll(h, "composing_day");
  assert.equal(visible(h).split(NOTE[lang]).length - 1, 1, "shown once");
  assert.equal(region(h).textContent.split(NOTE[lang]).length - 1, 1, "and heard once, in the same region");
  assert.ok(heading().textContent.includes(NOTE[lang]), "in the held title row, so nothing below it moves");
  assert.equal(heading().getAttribute("aria-hidden"), "true");
  assert.match(heading().className, /min-h-9/);
  assert.equal(heading().parentElement.childElementCount, rows, "no row was added");
  assert.doesNotMatch(h.text(), /\d+ ?%/);
});
