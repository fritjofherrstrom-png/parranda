import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { LAST_KEY, SAVED_KEY, buildSavedEntry } from "../src/lib/anywhere-storage.mjs";
import { isoDateFromOffset } from "../src/lib/anywhere-payload.mjs";

const stop = (id, i) => ({ id, label: `Place ${id}`, lat: 55.6 + i / 1000, lng: 13, type: "museum", tags: [] });
const answer = (date, ids) => ({
  days: [{ date, experimental_agnostic_route_applied: true, primary_route: { id: "__agnostic_compose__", main_stops: ids.map(stop), estimated_km: 0.9,
    legs: [], map_route_points: [], map_path_points: [] }, alternatives: [] }],
  agnostic_route_output_experiment: { intake: { status: "resolved", resolved: { label: "Testville" } },
    promotion: { promote: true, readiness: "promotable_limited" }, source_status: { status: "loaded:10" },
    context: { time: { timezone_known: true, now: `${isoDateFromOffset(0)}T09:00:00` } } },
});
const saved = (offset, ids) => buildSavedEntry({ place: "Testville", dateIso: isoDateFromOffset(offset), savedAt: "2026-08-20T12:00:00Z",
  safeResponse: answer(isoDateFromOffset(offset), ids), classification: { status: "composed_limited", placeLabel: "Testville", limitations: [] },
  inputs: { place: "Testville", mode: "typed", selected: ["culture"], walkKey: "balanced", dayOffset: offset } });
const calls = h => h.fetchMock.calls.filter(c => c.url.startsWith("/api/route-recommendations"));
const button = (h, name) => [...h.container.querySelectorAll("button")].find(b => name.test(b.textContent.trim()));
const click = (h, control) => { assert.ok(control, "control exists"); return h.act(() => control.dispatchEvent(new h.window.Event("click", { bubbles: true }))); };

test("a second day steers clear of the first, says so, and one tap allows the same places", async () => {
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Testville&prefs=culture&day=${isoDateFromOffset(4)}&lang=en`,
    storage: { [SAVED_KEY]: [saved(3, ["a", "b"])] } });
  try {
    await h.clock.advance(500);
    assert.deepEqual(calls(h)[0].body.visited_candidate_ids, ["a", "b"]);
    await h.fetchMock.respond(calls(h)[0], answer(isoDateFromOffset(4), ["c", "b"]));
    const note = () => h.container.querySelector("[data-trip-note]")?.textContent;
    assert.match(note(), /Different places from your saved day on .*Place b is on both: there are few others/);
    assert.deepEqual(h.readStorage(LAST_KEY).inputs.avoidedDates, [isoDateFromOffset(3)]);

    await click(h, button(h, /^Allow the same places$/));
    await h.clock.advance(500);
    assert.equal(calls(h)[1].body.visited_candidate_ids, undefined);
    await h.fetchMock.respond(calls(h)[1], answer(isoDateFromOffset(4), ["a", "b"]));
    assert.match(note(), /May include places/);

    await click(h, button(h, /^Undo$/));
    assert.match(note(), /Different places/);
    await h.clock.advance(1000);
    assert.equal(calls(h).length, 2, "undo asks nothing");
  } finally { await h.unmount(); }
});

test("a saved day offers the next one, and the same date never avoids itself", async () => {
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Testville&prefs=culture&day=${isoDateFromOffset(4)}&lang=sv`,
    storage: { [SAVED_KEY]: [saved(4, ["a", "b"])] } });
  try {
    await h.clock.advance(500);
    assert.equal(calls(h)[0].body.visited_candidate_ids, undefined);
    await h.fetchMock.respond(calls(h)[0], answer(isoDateFromOffset(4), ["a", "b"]));
    assert.equal(h.container.querySelector("[data-trip-note]"), null);
    assert.equal(h.container.querySelector("[data-next-day]"), null);
    await click(h, button(h, /^Spara$/));
    assert.match(h.container.querySelector("[data-next-day]").getAttribute("href"), new RegExp(`day=${isoDateFromOffset(5)}`));
  } finally { await h.unmount(); }
});
