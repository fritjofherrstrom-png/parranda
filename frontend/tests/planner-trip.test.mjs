import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { LAST_KEY, SAVED_KEY, savedEntryAnchorKey } from "../src/lib/anywhere-storage.mjs";
import { buildCommitmentSnapshot } from "../src/lib/commitment-snapshot.mjs";
import { isoDateFromOffset as date } from "../src/lib/anywhere-payload.mjs";
import { TRIPS_KEY } from "../src/lib/trip-store.mjs";

const stop = (id, i) => ({ id, label: `Place ${id}`, lat: 55.6 + i / 1000, lng: 13, type: "museum", tags: [], covered_preferences: ["culture"] });
const answer = (offset, ids, extra = {}, experiment = {}) => ({
  days: [{ date: date(offset), experimental_agnostic_route_applied: true, primary_route: { id: "__agnostic_compose__", main_stops: ids.map(stop), estimated_km: 0.9,
    legs: [], map_route_points: [], map_path_points: [] }, alternatives: [] }],
  agnostic_route_output_experiment: { intake: { status: "resolved", resolved: { label: "Testville" } },
    promotion: { promote: true, readiness: "promotable_limited" }, source_status: { status: "loaded:10" },
    context: { time: { timezone_known: true, now: `${date(0)}T09:00:00` } }, ...experiment }, ...extra,
});
const plan = (...offsets) => ({ trip_plan: { version: 1, days: offsets.map((offset) => ({ date: date(offset), sight_ids: [`s${offset}`] })) } });
const LINK = `http://localhost/anywhere?place=Testville&prefs=culture&day=${date(3)}&to=${date(6)}&from=15:00&until=12:00&lang=en`;
const calls = (h) => h.fetchMock.calls.filter((c) => c.url.startsWith("/api/route-recommendations"));
const board = (h) => h.container.querySelector("[data-trip-board]");
const rows = (h) => [...board(h).querySelectorAll("li")];
const button = (h, name, within = h.container) => [...within.querySelectorAll("button")].find((b) => name.test(b.textContent.trim()));
const click = (h, control) => { assert.ok(control, "control exists"); return h.act(() => control.dispatchEvent(new h.window.Event("click", { bubbles: true }))); };
const ids = (h, offset) => h.readStorage(SAVED_KEY).find((entry) => entry.dateIso === date(offset))?.safeResponse.days[0].primary_route.main_stops.map((s) => s.id);

/** The whole trip, each day answered as it is asked for. */
async function built(h, answers = { 3: ["a", "b", "x"], 4: ["c", "d"], 5: ["e", "f"], 6: ["g"] }) {
  await h.clock.advance(500);
  for (const offset of [3, 4, 5, 6]) {
    const call = calls(h).find((c) => c.body.dates[0] === date(offset) && !c.answered);
    assert.ok(call, `day ${offset} is asked for`);
    await h.fetchMock.respond(call, answer(offset, answers[offset], offset === 3 ? plan(3, 4, 5, 6) : {}));
    await h.clock.advance(300);
  }
}

test("a link with two dates opens the first day and builds the rest behind it, one at a time", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await h.clock.advance(500);
    assert.equal(calls(h).length, 1);
    assert.deepEqual(calls(h)[0].body.trip_days.map((day) => day.date), [3, 4, 5, 6].map((offset) => date(offset)));
    assert.deepEqual(calls(h)[0].body.day_window, { start: "15:00", end: null });
    assert.match(board(h).textContent, /Four days in Testville.*day 1 of 4/);
    assert.match(rows(h)[1].textContent, /Waiting/);

    await h.fetchMock.respond(calls(h)[0], answer(3, ["a", "b"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    assert.equal(calls(h).length, 2, "one request at a time");
    const second = calls(h)[1].body;
    assert.deepEqual([second.dates, second.visited_candidate_ids], [[date(4)], ["a", "b"]]);
    assert.deepEqual(second.trip_days, [4, 5, 6].map((offset) => ({ date: date(offset), ...(offset === 6 ? { day_window: { start: null, end: "12:00" } } : {}), sight_ids: [`s${offset}`] })));
    assert.match(rows(h)[1].textContent, /Building now/);
    const address = h.window.location.href;

    await h.fetchMock.respond(calls(h)[1], answer(4, ["c"]));
    await h.clock.advance(300);
    assert.equal(h.readStorage(LAST_KEY).dateIso, date(3), "the day on screen is still the one to come back to");
    assert.equal(h.window.location.href, address);
    assert.match(h.container.textContent, /Place a/);
    // A day that cannot be built stops nothing.
    await h.fetchMock.respond(calls(h)[2], { error: "x" }, 500);
    await h.clock.advance(300);
    assert.deepEqual(calls(h)[3].body.day_window, { start: null, end: "12:00" });
    await h.fetchMock.respond(calls(h)[3], answer(6, ["g"]));
    await h.clock.advance(300);
    assert.match(board(h).textContent, /Three of four days are ready.*couldn't be built/);
    await click(h, button(h, /^Try again$/, board(h)));
    await h.clock.advance(300);
    assert.deepEqual(calls(h)[4].body.dates, [date(5)]);
    assert.deepEqual([...calls(h)[4].body.visited_candidate_ids].sort(), ["a", "b", "c", "g"]);
    await h.fetchMock.respond(calls(h)[4], answer(5, ["e"]));
    await h.clock.advance(300);
    assert.match(board(h).textContent, /Your trip is ready/);
    assert.equal(h.readStorage(SAVED_KEY).length, 4);
    assert.equal(board(h).querySelector("img"), null);
  } finally { await h.unmount(); }
});

test("a full server is waited for, not given up on", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["a"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    await h.fetchMock.respond(calls(h)[1], { error: "rate_limited", retry_after_seconds: 20 }, 429);
    await h.clock.advance(19000);
    assert.equal(calls(h).length, 2);
    await h.clock.advance(2000);
    assert.deepEqual(calls(h)[2].body.dates, [date(4)]);
  } finally { await h.unmount(); }
});

test("every day opens without a request, and a change on it is asked for once and kept in the trip", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await built(h);
    const asked = calls(h).length;
    await click(h, rows(h)[2].querySelector("button"));
    await h.clock.advance(1000);
    assert.equal(calls(h).length, asked, "opening asks nothing");
    assert.match(h.container.textContent, /Place e/);
    assert.equal(rows(h)[2].querySelector("button").getAttribute("aria-current"), "date");
    assert.equal(h.readStorage(LAST_KEY).dateIso, date(5));

    await click(h, button(h, /^Adjust/));
    await click(h, button(h, /^Relaxed/));
    await h.clock.advance(1000);
    assert.equal(calls(h).length, asked + 1, "the first change after opening is not swallowed");
    assert.deepEqual(calls(h).at(-1).body.dates, [date(5)]);
    assert.equal(calls(h).at(-1).body.trip_days, undefined, "other choices than the trip's: no share of it");
    await h.fetchMock.respond(calls(h).at(-1), answer(5, ["e2"]));
    await h.clock.advance(300);
    assert.deepEqual(ids(h, 5), ["e2"]);
    assert.equal(h.readStorage(SAVED_KEY).length, 4, "the day it replaced is gone");

    const offer = button(h, /^Use the same choices/);
    await click(h, offer);
    await h.clock.advance(300);
    assert.deepEqual([calls(h).at(-1).body.dates, calls(h).at(-1).body.day_rhythm], [[date(3)], "calm"]);
    assert.match(rows(h)[0].textContent, /Place a.*|Rebuilding/);
    await click(h, button(h, /^Undo$/));
    assert.deepEqual(ids(h, 5), ["e", "f"], "Undo gives the trip its day back too");
  } finally { await h.unmount(); }
});

test("a place moves to another day only when it gets in there, and Undo puts both days back", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await built(h);
    const open = async () => {
      await click(h, [...h.container.querySelectorAll("button[aria-expanded]")].find((b) => /Place x/.test(b.textContent)));
      await click(h, button(h, /^Another day$/));
    };
    const send = async () => { const at = calls(h).length; await click(h, [...h.container.querySelectorAll('[role="group"] button')].filter((b) => !b.closest("[hidden]") && /day$/.test(b.textContent)).at(-2)); await h.clock.advance(300); assert.equal(calls(h).length, at + 1); return calls(h).at(-1); };
    await open();
    const refused = await send();
    assert.deepEqual([refused.body.dates, refused.body.pinned_candidate_ids], [[date(5)], ["x"]]);
    await h.fetchMock.respond(refused, answer(5, ["e", "f"], {}, { pinned_candidates: { unhonored: [{ id: "x", reason: "walking_budget" }] } }));
    await h.clock.advance(1000);
    assert.match(h.container.querySelector("[data-trip-move]").textContent, /Place x is too far.*Both days are as they were/);
    assert.deepEqual([ids(h, 3), ids(h, 5)], [["a", "b", "x"], ["e", "f"]]);

    if (!button(h, /^Another day$/)) await open(); else await click(h, button(h, /^Another day$/));
    const placed = await send();
    await h.fetchMock.respond(placed, answer(5, ["e", "x"]));
    await h.clock.advance(1000);
    assert.deepEqual(ids(h, 5), ["e", "x"]);
    const removal = calls(h).at(-1);
    assert.deepEqual([removal.body.dates, removal.body.day_edit.action, removal.body.day_edit.candidate_id], [[date(3)], "remove", "x"]);
    await h.fetchMock.respond(removal, answer(3, ["a", "b"], {}, { day_edit: { version: 1, action: "remove", status: "applied" } }));
    await h.clock.advance(300);
    assert.match(h.container.querySelector("[data-trip-move]").textContent, /Place x is now on.*Place f is no longer on/);
    assert.deepEqual(ids(h, 3), ["a", "b"]);
    const asked = calls(h).length;
    await click(h, button(h, /^Undo$/));
    await h.clock.advance(1000);
    assert.deepEqual([ids(h, 3), ids(h, 5)], [["a", "b", "x"], ["e", "f"]]);
    assert.equal(calls(h).length, asked, "without asking the server");
  } finally { await h.unmount(); }
});

test("the same link again takes up the trip where it was, and a fourth trip asks for room", async () => {
  let h = await mountPlanner({ url: LINK });
  let storage;
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["a"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    storage = { [SAVED_KEY]: h.readStorage(SAVED_KEY), [TRIPS_KEY]: h.readStorage(TRIPS_KEY), [LAST_KEY]: h.readStorage(LAST_KEY) };
  } finally { await h.unmount(); }
  h = await mountPlanner({ url: LINK, storage });
  try {
    await h.clock.advance(500);
    assert.match(h.container.textContent, /Place a/);
    assert.deepEqual(calls(h).map((c) => c.body.dates[0]), [date(4)], "the built day is not built again");
  } finally { await h.unmount(); }
  h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=sv", storage });
  try {
    await h.clock.advance(500);
    assert.equal(calls(h).length, 0, "opening a stored trip asks nothing by itself");
    await click(h, button(h, /^Fortsätt planera$/, board(h)));
    await h.clock.advance(300);
    assert.deepEqual(calls(h)[0].body.dates, [date(4)]);
  } finally { await h.unmount(); }
  const other = (id) => ({ ...storage[TRIPS_KEY][0], id, place: `Elsewhere ${id}`, placeLabel: null, days: storage[TRIPS_KEY][0].days.map((day) => ({ ...day, entryId: null })) });
  h = await mountPlanner({ url: LINK, storage: { [TRIPS_KEY]: ["1", "2", "3"].map(other) } });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["a"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    assert.equal(calls(h).length, 1);
    assert.match(board(h).textContent, /already have three saved trips/);
    assert.doesNotMatch(board(h).textContent, /No day is ready/, "the first day is right below");
    await click(h, button(h, /^Remove the trip to Elsewhere 2/));
    await h.clock.advance(300);
    assert.deepEqual(calls(h)[1].body.dates, [date(4)]);
    assert.deepEqual(h.readStorage(TRIPS_KEY).map((trip) => trip.place), ["Testville", "Elsewhere 1", "Elsewhere 3"]);
  } finally { await h.unmount(); }
});

const ask = (h, ...offsets) => offsets.map((offset) => calls(h).findLast((c) => c.body.dates[0] === date(offset)));
const saved = (h, offset) => h.readStorage(SAVED_KEY).find((entry) => entry.dateIso === date(offset));
const relax = async (h) => { await click(h, button(h, /^Adjust/)); await click(h, button(h, /^Relaxed/)); await h.clock.advance(1000); };

test("a place the reader must choose first is still a trip once it is chosen", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], { days: [], agnostic_route_output_experiment: { source_status: { status: "no_anchor" }, intake: { query: "Testville", status: "unresolved", resolved: null,
      blockers: ["ambiguous_place"], candidates: [{ label: "Testville, A", selection_id: "a", place_ref: "r1" }, { label: "Testville, B", selection_id: "b", place_ref: "r2" }] } } });
    await h.clock.advance(300);
    assert.deepEqual(h.readStorage(TRIPS_KEY) ?? [], [], "it takes no room among the trips yet");
    await click(h, button(h, /Testville, B/));
    await h.clock.advance(500);
    assert.equal(calls(h).at(-1).body.trip_days.length, 4);
    await h.fetchMock.respond(calls(h).at(-1), answer(3, ["a"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    assert.match(board(h).textContent, /Four days in Testville/);
    assert.deepEqual(calls(h).at(-1).body.dates, [date(4)]);
    assert.equal(calls(h).at(-1).body.place_ref, "r2", "the place that was chosen");
  } finally { await h.unmount(); }
});

test("what the reader keeps while a day is built again stands", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await built(h);
    await relax(h);
    await h.fetchMock.respond(calls(h).at(-1), answer(3, ["a2"]));
    await h.clock.advance(300);
    await click(h, button(h, /^Use the same choices/));
    await h.clock.advance(300);
    const [rebuild] = ask(h, 4);
    assert.deepEqual(rebuild.body.visited_candidate_ids, ["a2"], "days about to be replaced hold no place back");
    await click(h, rows(h)[1].querySelector("button"));
    await click(h, [...h.container.querySelectorAll("button[aria-expanded]")].find((b) => /Place d/.test(b.textContent)));
    await click(h, button(h, /^Keep this/));
    await h.clock.advance(300);
    await h.fetchMock.respond(rebuild, answer(4, ["n1", "n2"]));
    await h.clock.advance(300);
    assert.deepEqual(ids(h, 4), ["c", "d"]);
    assert.equal(saved(h, 4).commitments.entries.d.kind, "pin");
  } finally { await h.unmount(); }
});

test("a day that could not be built again says so and is really tried again", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await built(h);
    await relax(h);
    await h.fetchMock.respond(calls(h).at(-1), answer(3, ["a2"]));
    await h.clock.advance(300);
    await click(h, button(h, /^Use the same choices/));
    await h.clock.advance(300);
    for (const offset of [4, 5, 6]) { await h.fetchMock.respond(ask(h, offset)[0], {}, 500); await h.clock.advance(300); }
    assert.doesNotMatch(board(h).textContent, /Your trip is ready/);
    assert.match(rows(h)[1].textContent, /Couldn't be rebuilt/);
    const asked = calls(h).length;
    await click(h, button(h, /^Try again$/, board(h)));
    await h.clock.advance(300);
    assert.equal(calls(h).length, asked + 1);
    assert.equal(calls(h).at(-1).body.day_rhythm, "calm");
  } finally { await h.unmount(); }
});

test("Undo after a day outside the trip brings the trip back with its day", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await built(h);
    await click(h, button(h, /^Adjust/));
    await click(h, button(h, /^Today$/));
    await h.clock.advance(1000);
    assert.deepEqual(calls(h).at(-1).body.dates, [date(0)]);
    await h.fetchMock.respond(calls(h).at(-1), answer(0, ["z"]));
    await h.clock.advance(300);
    assert.equal(board(h), null);
    await click(h, button(h, /^Undo$/));
    await h.clock.advance(300);
    assert.match(board(h).textContent, /Four days in Testville/);
    assert.equal(rows(h)[0].querySelector("button").getAttribute("aria-current"), "date");
  } finally { await h.unmount(); }
});

test("a reader's own saved day takes its place in the trip, also as its first", async () => {
  let h = await mountPlanner({ url: LINK });
  let mine;
  try { await built(h); mine = [3, 4].map((offset) => ({ ...saved(h, offset), commitments: { ...saved(h, offset).commitments, entries: { q: { kind: "pin", label: "Q" } } } })); } finally { await h.unmount(); }
  // The first one was saved under a name only the answer gives away.
  mine[0] = { ...mine[0], place: "Other", inputs: { ...mine[0].inputs, place: "Other" } };
  h = await mountPlanner({ url: LINK, storage: { [SAVED_KEY]: mine } });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["new"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    assert.deepEqual([ids(h, 3), ids(h, 4)], [["a", "b", "x"], ["c", "d"]]);
    assert.ok([3, 4].every((offset) => saved(h, offset).commitments.entries.q));
    assert.deepEqual(calls(h).at(-1).body.dates, [date(5)], "only what is missing is built");
    assert.match(h.container.textContent, /Place x/);
  } finally { await h.unmount(); }
});

test("elsewhere the trip is one row among the saved days", async () => {
  let h = await mountPlanner({ url: LINK });
  let storage;
  try { await built(h); storage = { [SAVED_KEY]: h.readStorage(SAVED_KEY), [TRIPS_KEY]: h.readStorage(TRIPS_KEY) }; } finally { await h.unmount(); }
  h = await mountPlanner({ url: "http://localhost/anywhere?place=Other&lang=en", storage });
  try {
    await h.clock.advance(500);
    assert.equal(h.container.querySelectorAll("[data-saved-trip]").length, 1);
    assert.equal(h.container.querySelectorAll('[aria-label^="Remove:"]').length, 1);
  } finally { await h.unmount(); }
});

test("a day of the trip picked in Adjust has its own hours", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["a"], plan(3, 4, 5, 6)));
    await h.clock.advance(300);
    for (const offset of [4, 5, 6]) { await h.fetchMock.respond(ask(h, offset)[0], {}, 500); await h.clock.advance(300); }
    await click(h, button(h, /^Adjust/));
    const picker = h.container.querySelector('input[type="date"]');
    await h.act(() => { Object.getOwnPropertyDescriptor(h.window.HTMLInputElement.prototype, "value").set.call(picker, date(6)); picker.dispatchEvent(new h.window.Event("input", { bubbles: true })); picker.dispatchEvent(new h.window.Event("change", { bubbles: true })); });
    await h.clock.advance(1500);
    assert.deepEqual([calls(h).at(-1).body.dates, calls(h).at(-1).body.day_window], [[date(6)], { start: null, end: "12:00" }]);
  } finally { await h.unmount(); }
});

test("over midnight the first day stays its own date and the next day is left alone", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 9, 25, 23, 50) });
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Testville&prefs=culture&to=${date(2)}&lang=en` });
  try {
    await h.clock.advance(500);
    for (const offset of [0, 1, 2]) { await h.fetchMock.respond(ask(h, offset)[0], answer(offset, [`p${offset}`])); await h.clock.advance(300); }
    const [first, second] = [date(0), date(1)];
    t.mock.timers.setTime(new Date(2026, 9, 26, 0, 10).getTime());
    const asked = calls(h).length;
    await relax(h);
    if (calls(h).length > asked) {
      assert.deepEqual(calls(h).at(-1).body.dates, [first]);
      await h.fetchMock.respond(calls(h).at(-1), answer(-1, ["late"]));
      await h.clock.advance(300);
    }
    assert.deepEqual(h.readStorage(SAVED_KEY).find((entry) => entry.dateIso === second).safeResponse.days[0].primary_route.main_stops.map((s) => s.id), ["p1"]);
  } finally { await h.unmount(); }
});

const DENMARK = { intake: { status: "resolved", resolved: { label: "Testville, Denmark", selection_id: "dk", place_ref: "r2" } } };
const pinned = (entry, id) => ({ ...entry, commitments: buildCommitmentSnapshot({ anchorKey: savedEntryAnchorKey(entry), dayKey: entry.id, entries: { [id]: { kind: "pin", label: `Place ${id}` } } }) });
const versions = (h, offset) => h.readStorage(SAVED_KEY).filter((entry) => entry.dateIso === date(offset)).map((entry) => entry.safeResponse.days[0].primary_route.main_stops.map((s) => s.id).join()).sort();
const withStops = (entry, names) => ({ ...entry, savedAt: "2026-08-20T12:00:00Z", safeResponse: { ...entry.safeResponse, days: answer(3, names).days } });

/** Day 3 as this reader had saved it: with the trip's choices, and Relaxed. */
async function savedDays() {
  const h = await mountPlanner({ url: LINK });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["m1", "m2"], plan(3, 4, 5, 6), DENMARK));
    await h.clock.advance(300);
    const balanced = withStops(saved(h, 3), ["m1", "m2"]);
    await relax(h);
    await h.fetchMock.respond(calls(h).findLast((c) => c.body.day_rhythm === "calm"), answer(3, ["r1", "r2"], {}, DENMARK));
    await h.clock.advance(300);
    return { balanced: pinned(balanced, "m2"), calm: pinned(withStops(saved(h, 3), ["r1", "r2"]), "r2") };
  } finally { await h.unmount(); }
}

test("a saved day changed in the trip stays saved, and its place and stops count for the other days", async () => {
  const { balanced } = await savedDays();
  const h = await mountPlanner({ url: LINK, storage: { [SAVED_KEY]: [balanced] } });
  try {
    await h.clock.advance(500);
    assert.match(h.container.textContent, /Place m1/);
    assert.deepEqual([calls(h)[0].body.dates, calls(h)[0].body.visited_candidate_ids, calls(h)[0].body.place_ref], [[date(4)], ["m1", "m2"], "r2"]);
    await h.fetchMock.respond(calls(h)[0], answer(4, ["c", "x"], {}, DENMARK));
    await h.clock.advance(300);
    await relax(h);
    await h.fetchMock.respond(ask(h, 3)[0], answer(3, ["calm"], {}, DENMARK));
    await h.clock.advance(300);
    assert.deepEqual(versions(h, 3), ["calm", "m1,m2"]);
    await click(h, button(h, /^Undo$/));
    await h.clock.advance(300);
    assert.deepEqual(versions(h, 3), ["m1,m2"]);
    // A place moved into the saved day joins what is kept there.
    await click(h, rows(h)[1].querySelector("button"));
    await click(h, [...h.container.querySelectorAll("button[aria-expanded]")].find((b) => /Place x/.test(b.textContent)));
    await click(h, button(h, /^Another day$/));
    await click(h, [...h.container.querySelectorAll('[role="group"] button')].filter((b) => !b.closest("[hidden]") && /day$/.test(b.textContent)).at(-1));
    await h.clock.advance(300);
    assert.deepEqual([...ask(h, 3)[0].body.pinned_candidate_ids].sort(), ["m2", "x"]);
  } finally { await h.unmount(); }
});

test("choices the reader already has a saved day for bring that day, and Undo leaves it saved", async () => {
  const { calm } = await savedDays();
  const h = await mountPlanner({ url: LINK, storage: { [SAVED_KEY]: [calm] } });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["n3"], plan(3, 4, 5, 6), DENMARK));
    await h.clock.advance(300);
    await relax(h);
    await h.fetchMock.respond(ask(h, 3)[0], answer(3, ["other"], {}, DENMARK));
    await h.clock.advance(300);
    assert.match(h.container.textContent, /Place r1/);
    assert.deepEqual(versions(h, 3), ["r1,r2"]);
    await click(h, button(h, /^Undo$/));
    await h.clock.advance(300);
    assert.match(h.container.textContent, /Place n3/);
    assert.deepEqual(versions(h, 3), ["n3", "r1,r2"]);
    assert.equal(h.readStorage(SAVED_KEY).find((entry) => entry.id === calm.id).commitments.entries.r2.kind, "pin");
    assert.match(rows(h)[0].textContent, /Place n3/);
  } finally { await h.unmount(); }
});

test("room for a fourth trip brings the reader's saved day to the page, not only to the board", async () => {
  const { balanced } = await savedDays();
  const other = (id) => ({ version: 1, id, place: `Elsewhere ${id}`, placeRef: null, placeLabel: null, ask: { selected: ["culture"], preferencePriority: [], walkKey: "balanced" },
    days: [3, 4].map((offset) => ({ dateIso: date(offset), dayWindow: null, entryId: null })) });
  const h = await mountPlanner({ url: LINK, storage: { [SAVED_KEY]: [balanced], [TRIPS_KEY]: ["1", "2", "3"].map(other) } });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(3, ["n3"], plan(3, 4, 5, 6), DENMARK));
    await h.clock.advance(300);
    await click(h, button(h, /^Remove the trip to Elsewhere 2/));
    await h.clock.advance(300);
    assert.match(rows(h)[0].textContent, /Place m1/);
    assert.match(h.container.querySelector('section[aria-label="The route"]').textContent, /Place m1/);
    assert.deepEqual(versions(h, 3), ["m1,m2"]);
  } finally { await h.unmount(); }
});

test("a chosen place whose first day cannot be built still has its other days", async () => {
  const h = await mountPlanner({ url: LINK });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], { days: [], agnostic_route_output_experiment: { source_status: { status: "no_anchor" }, intake: { query: "Testville", status: "unresolved", resolved: null,
      blockers: ["ambiguous_place"], candidates: [{ label: "Testville, A", selection_id: "a", place_ref: "r1" }, { label: "Testville, B", selection_id: "b", place_ref: "r2" }] } } });
    await h.clock.advance(300);
    await click(h, button(h, /Testville, B/));
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h).at(-1), { days: [], place_structure: { areas: [{ name: "Centre" }], area_count: 1 }, agnostic_route_output_experiment: { source_status: { status: "loaded:2" },
      intake: { status: "resolved", resolved: { label: "Testville, B" } }, promotion: { promote: false } } });
    await h.clock.advance(300);
    assert.match(rows(h)[0].textContent, /Couldn't be built/);
    assert.deepEqual([calls(h).at(-1).body.dates, calls(h).at(-1).body.place_ref], [[date(4)], "r2"]);
  } finally { await h.unmount(); }
});
