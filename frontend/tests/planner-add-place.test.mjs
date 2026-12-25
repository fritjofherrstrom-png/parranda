/**
 * "Add a place you want to see": a place found by name joins the day as a kept
 * stop, and follows it the way every kept stop does.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { mountPlanner } from "./helpers/planner-harness.mjs";
import { LAST_KEY } from "../src/lib/anywhere-storage.mjs";
import { buildAnywherePayload } from "../src/lib/anywhere-payload.mjs";
import { normalizeDayEdit } from "../../shared/planner-intent.mjs";
import { dayEditWithPlace, readPlaceResult } from "../../shared/requested-places.mjs";

const DATE = "2026-10-14";
const STOPS = [["osm-node-1", "Taberna", "restaurant"], ["cafe", "Café Uno", "cafe"], ["vista", "Mirador", "viewpoint"]];
const PRADO = ["osm-relation-7726080", "Museo del Prado", "museum"];
const RESULT = { place_ref: "r7726080", name: "Museo del Prado", type: "museum", distance_km: 0.7 };

function day(stops, pins = null) {
  return {
    days: [{ date: DATE, experimental_agnostic_route_applied: true, alternatives: [], primary_route: {
      id: "__agnostic_compose__", title: "Plan", summary: "s", estimated_km: 2.4, map_route_points: [], map_path_points: [], legs: [], confidence: "low",
      main_stops: stops.map(([id, label, type], index) => ({ id, label, type, lat: 40.41 + index * 0.002, lng: -3.7, tags: [],
        trust: { source_tier: "inferred", confidence: "low" } })),
    } }],
    agnostic_route_output_experiment: { promotion: { promote: true }, intake: { query: "Madrid" },
      source_status: { anchor: { lat: 40.41, lng: -3.7 } }, ...(pins ? { pinned_candidates: pins } : {}) },
  };
}
const composes = h => h.fetchMock.calls.filter(call => call.url.includes("route-recommendations"));
const searches = h => h.fetchMock.calls.filter(call => call.url.includes("day-place-search"));
const button = (h, re) => [...h.container.querySelectorAll("button")].find(b => re.test(b.getAttribute("aria-label") || "") || re.test((b.textContent || "").trim()));
async function click(h, re) {
  const target = button(h, re);
  assert.ok(target, `${re} exists: ${h.text().slice(0, 600)}`);
  await h.act(() => target.dispatchEvent(new h.window.Event("click", { bubbles: true })));
}
async function open(t, options = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${DATE}T10:00:00Z`) });
  const h = await mountPlanner({ url: "http://localhost/anywhere?place=Madrid&lang=en", ...options });
  const unmount = h.unmount;
  let closed = false;
  h.unmount = async () => { if (!closed) { closed = true; await unmount(); } };
  t.after(() => h.unmount());
  await h.clock.advance(500);
  await h.fetchMock.respond(composes(h)[0], day(STOPS));
  await h.clock.advance(50);
  return h;
}
async function search(h, query, answer, status = 200) {
  if (!h.container.querySelector('input[name="place"]')) await click(h, /Add a place you want to see/);
  const input = h.container.querySelector('input[name="place"]');
  input.value = query;
  const before = searches(h).length;
  await h.act(() => input.form.dispatchEvent(new h.window.Event("submit", { bubbles: true, cancelable: true })));
  const call = searches(h)[before];
  if (call && answer) { await h.fetchMock.respond(call, answer, status); await h.clock.advance(10); }
  return call;
}

test("a place found by name is kept, asked for by identity, and undone", async t => {
  const h = await open(t);
  assert.equal(searches(h).length, 0, "nothing is searched before the reader asks");
  const call = await search(h, "  Prado ", { status: "ready", places: [RESULT] });
  assert.equal(call.body.query, "Prado");
  assert.equal(call.body.place, "Madrid");
  assert.equal(call.body.day_rhythm, "balanced");
  assert.match(h.text(), /Museo del PradoMuseum · 700 m/);
  assert.match(h.text(), /straight line from Madrid/);

  await click(h, /^Add Museo del Prado$/);
  assert.equal(h.container.querySelector('input[name="place"]'), null, "the search closes");
  await h.clock.advance(500);
  const sent = composes(h).at(-1).body;
  assert.equal(composes(h).length, 2);
  assert.deepEqual(sent.pinned_candidate_ids, ["osm-relation-7726080"]);
  assert.deepEqual(sent.requested_place_refs, ["r7726080"]);
  assert.equal(JSON.stringify(sent).includes("Museo del Prado"), false, "the request names an identity, never facts");

  await h.fetchMock.respond(composes(h).at(-1), day([...STOPS, PRADO]));
  await h.clock.advance(50);
  assert.match(h.text(), /Kept: Museo del Prado/);
  const entry = h.readStorage(LAST_KEY);
  assert.equal(entry.commitments.entries["osm-relation-7726080"].label, "Museo del Prado");
  await click(h, /^Undo$/);
  await h.clock.advance(1000);
  assert.doesNotMatch(h.text(), /Museo del Prado/);
});

test("the asked-for place is asked for again after a reload, and not once it is let go", async t => {
  const h = await open(t);
  await search(h, "Prado", { status: "ready", places: [RESULT] });
  await click(h, /^Add Museo del Prado$/);
  await h.clock.advance(500);
  await h.fetchMock.respond(composes(h).at(-1), day([...STOPS, PRADO]));
  await h.clock.advance(50);
  const entry = h.readStorage(LAST_KEY);
  const url = h.window.location.href;
  await h.unmount();
  const again = await mountPlanner({ url, storage: { [LAST_KEY]: entry }, navigationType: "reload" });
  t.after(() => again.unmount());
  await again.clock.advance(500);
  assert.deepEqual(composes(again)[0].body.requested_place_refs, ["r7726080"]);
  await again.fetchMock.respond(composes(again)[0], day([...STOPS, PRADO]));
  await again.clock.advance(50);
  await search(again, "Prado", { status: "ready", places: [RESULT] });
  assert.match(again.text(), /700 m · already chosen/);
  assert.equal(button(again, /^Museo del Prado, already chosen$/).getAttribute("aria-disabled"), "true");
  await click(again, /Museo del Prado/);
  await click(again, /^Kept — release$/);
  await again.clock.advance(500);
  const after = composes(again).at(-1).body;
  assert.equal(composes(again).length, 2);
  assert.equal(after.requested_place_refs, undefined, "a released place is not looked up again");

  assert.equal(buildAnywherePayload({ place: "Madrid", pinnedCandidateIds: [] }).requested_place_refs, undefined);
  assert.deepEqual(buildAnywherePayload({ place: "Madrid", pinnedCandidateIds: ["cafe", "osm-way-5"] }).requested_place_refs, ["w5"]);
});

test("no match, no answer and a partial answer are three different things", async t => {
  const h = await open(t);
  await search(h, "xqzvb", { status: "ready", places: [] });
  assert.match(h.text(), /Found no place to visit called “xqzvb”/);
  await search(h, "Prado", { status: "unavailable", places: [] });
  assert.match(h.text(), /Searching isn’t possible right now/);
  await search(h, "Prado", { error: "rate_limited" }, 429);
  assert.match(h.text(), /Searching isn’t possible right now/);
  await search(h, "Prado", { status: "partial", places: [RESULT, { place_ref: "bogus", name: "X", distance_km: 1 }] });
  assert.match(h.text(), /The map did not answer/);
  assert.equal(button(h, /^Add X$/), undefined, "a row without an identity is not offered");
  assert.equal(await search(h, " ", null), undefined, "an empty name asks nothing");
});

test("a place the day could not hold says which of its reasons it was", async t => {
  for (const [reason, sentence] of [["too_far", /Museo del Prado is too far away for a day on foot/],
    ["closed_for_day", /Museo del Prado is closed for the time this day covers/], ["lookup_failed", /Museo del Prado could not be checked right now/]]) {
    await t.test(reason, async inner => {
      const h = await open(inner);
      await search(h, "Prado", { status: "ready", places: [RESULT] });
      await click(h, /^Add Museo del Prado$/);
      await h.clock.advance(500);
      await h.fetchMock.respond(composes(h).at(-1), day(STOPS, { requested_count: 1, honored_count: 0, unhonored_count: 1,
        unhonored: [{ id: "osm-relation-7726080", reason }] }));
      await h.clock.advance(50);
      assert.match(h.text(), sentence);
    });
  }
});

test("asking for a place again takes back having removed it, and lets the day hold it", () => {
  const edit = normalizeDayEdit({ version: 1, action: "remove", candidate_id: "osm-way-5", retained_candidate_ids: ["a", "b"],
    target_stop_count: 2, slot_index: 0, replacement_preference: null, removed_candidate_ids: ["osm-way-5"], preserve_retained: false });
  assert.equal(dayEditWithPlace(edit, "osm-way-5"), null);
  const both = { ...edit, removed_candidate_ids: ["osm-way-5", "other"] };
  const next = normalizeDayEdit(dayEditWithPlace(both, "osm-way-5"));
  assert.deepEqual([next.candidate_id, next.removed_candidate_ids, next.release_extent], ["other", ["other"], true]);
  assert.deepEqual(normalizeDayEdit(dayEditWithPlace(edit, "osm-way-9")).removed_candidate_ids, ["osm-way-5"], "other removals stand");
  assert.equal(dayEditWithPlace(null, "osm-way-5"), null);
  assert.equal(readPlaceResult({ place_ref: "w1", name: "A", distance_km: -1 }), null);
});

test("a place can be added to a saved day too, and its readable name is the one shown", async t => {
  const first = await open(t);
  const saved = first.readStorage(LAST_KEY);
  await first.unmount();
  const h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage: { [LAST_KEY]: saved } });
  t.after(() => h.unmount());
  await search(h, "Kiyomizu", { status: "ready", places: [{ ...RESULT, name: "清水寺", readable_name: { en: "Kiyomizu-dera" } }] });
  assert.match(h.text(), /Kiyomizu-dera清水寺/);
  await click(h, /^Add Kiyomizu-dera$/);
  await h.clock.advance(500);
  assert.deepEqual(composes(h)[0].body.requested_place_refs, ["r7726080"]);
  assert.deepEqual(composes(h)[0].body.dates, [DATE]);
  // It could not join: said by the name it was chosen by. Undo gives the saved day back.
  await h.fetchMock.respond(composes(h)[0], day(STOPS, { requested: 1, honored: [], unhonored: [{ id: PRADO[0], reason: "too_far" }] }));
  await h.clock.advance(50);
  assert.match(h.text(), /Kiyomizu-dera is too far away/);
  await click(h, /^Undo$/);
  await h.clock.advance(500);
  assert.match(h.text(), /Saved day/);
});

test("a guess is offered as a guess", async t => {
  const h = await open(t);
  await search(h, "Muzeum Prado", { status: "similar", places: [RESULT] });
  assert.match(h.text(), /no place called exactly “Muzeum Prado”. Did you mean one of these\?/);
  assert.ok(button(h, /^Add Museo del Prado$/));
});

test("a place already in the day is not offered as something new", async t => {
  const h = await open(t);
  await search(h, "Taberna", { status: "ready", places: [{ place_ref: "n1", name: "Taberna", type: "restaurant", distance_km: 0.2 }] });
  assert.ok(button(h, /^Keep Taberna, already in the day$/));
  assert.match(h.text(), /already in the day, tap to keep/);
});
