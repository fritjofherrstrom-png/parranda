import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { LAST_KEY, buildSavedEntry, savedEntryId } from "../src/lib/anywhere-storage.mjs";
import { isoDateFromOffset, offsetOfDate } from "../src/lib/anywhere-payload.mjs";
import { decodeShareParams, encodeShareParams } from "../src/lib/anywhere-share.mjs";
import { dayEndNotes, finishAdvice, earlierStart } from "../src/lib/day-end.mjs";
import { dayClock, dayClockNote } from "../src/lib/day-clock.mjs";

const stops = [{ id: "a", label: "Museum", lat: 55.6, lng: 13, type: "museum", tags: [] }, { id: "b", label: "Square", lat: 55.601, lng: 13, type: "square", tags: [] }];
const answer = (date, time = {}) => ({
  days: [{ date, experimental_agnostic_route_applied: true, primary_route: { id: "__agnostic_compose__", main_stops: stops, estimated_km: 0.9,
    legs: [{ to_label: "Square", distance_km: 0.2, estimated_walk_minutes: 3 }], map_route_points: [], map_path_points: [] }, alternatives: [] }],
  agnostic_route_output_experiment: { intake: { status: "resolved", resolved: { label: "Testville" } },
    promotion: { promote: true, readiness: "promotable_limited" }, source_status: { status: "loaded:10" },
    context: { time: { timezone_known: true, now: `${isoDateFromOffset(0)}T09:00:00`, ...time } } },
});
const saved = (offset, inputs = {}) => buildSavedEntry({ place: "Testville", dateIso: isoDateFromOffset(offset), savedAt: "2026-08-20T12:00:00Z",
  safeResponse: answer(isoDateFromOffset(offset)), classification: { status: "composed_limited", placeLabel: "Testville", limitations: [] },
  inputs: { place: "Testville", mode: "typed", selected: ["culture"], walkKey: "balanced", dayOffset: 0, ...inputs } });
const calls = h => h.fetchMock.calls.filter(c => c.url.startsWith("/api/route-recommendations"));
const button = (h, name) => [...h.container.querySelectorAll("button")].find(b => name.test(b.textContent.trim()));
const click = (h, control) => { assert.ok(control, "control exists"); return h.act(() => control.dispatchEvent(new h.window.Event("click", { bubbles: true }))); };
const set = (h, control, value) => h.act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value").set.call(control, value);
  control.dispatchEvent(new h.window.Event("input", { bubbles: true }));
  control.dispatchEvent(new h.window.Event("change", { bubbles: true }));
});

test("any date up to a year ahead can be planned, with the hours the traveller has", async () => {
  const h = await mountPlanner({ url: "http://localhost/anywhere?place=Testville&prefs=culture&lang=en" });
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(isoDateFromOffset(0)));
    await click(h, button(h, /^Adjust/));
    const date = h.container.querySelector('input[type="date"]');
    assert.equal(date.min, isoDateFromOffset(0));
    await set(h, date, "0002-01-01");
    await h.clock.advance(500);
    assert.equal(calls(h).length, 1, "a half-typed year is no day");
    await set(h, date, isoDateFromOffset(23));
    await h.clock.advance(500);
    assert.deepEqual(calls(h)[1].body.dates, [isoDateFromOffset(23)]);
    assert.equal(calls(h)[1].body.day_window, undefined);
    await h.fetchMock.respond(calls(h)[1], answer(isoDateFromOffset(23)));
    assert.match(h.window.location.search, new RegExp(`day=${isoDateFromOffset(23)}`));
    assert.doesNotMatch(h.text(), /Included in tomorrow/);
    assert.match(h.text(), /no weather forecast, and few events are listed yet/);

    const end = [...h.container.querySelectorAll("select")].find(s => /Done by/.test(s.parentElement.textContent));
    await set(h, end, "14:30");
    await h.clock.advance(500);
    assert.deepEqual(calls(h)[2].body.day_window, { start: null, end: "14:30" });
    assert.deepEqual(calls(h)[2].body.dates, [isoDateFromOffset(23)], "the date stays");
    await h.fetchMock.respond(calls(h)[2], answer(isoDateFromOffset(23), { plan_date: isoDateFromOffset(23), plan_start: "10:00", plan_end: "14:30" }));
    assert.deepEqual(h.readStorage(LAST_KEY).inputs.dayWindow, { start: null, end: "14:30" });
    assert.match(h.text(), /approximate from 10:00/);
  } finally { await h.unmount(); }
});

test("the latest start respects a fixed finish until the traveller clears it", async () => {
  const h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage: { [LAST_KEY]: saved(4, { dayWindow: { start: null, end: "17:00" } }) } });
  try {
    await click(h, button(h, /^Adjust/));
    const hours = label => [...h.container.querySelectorAll("select")].find(s => s.parentElement.textContent.startsWith(label));
    const starts = () => [...hours("Start").options].map(option => option.value);
    assert.equal(hours("Done by").value, "17:00");
    assert.equal(starts().at(-1), "16:00");
    assert.ok(starts().includes(""), "the start can stay open");
    await set(h, hours("Start"), "16:00");
    await h.clock.advance(500);
    assert.deepEqual(calls(h)[0].body.day_window, { start: "16:00", end: "17:00" });
    await h.fetchMock.respond(calls(h)[0], answer(isoDateFromOffset(4)));
    await set(h, hours("Done by"), "");
    assert.ok(starts().includes("16:30"));
    await set(h, hours("Start"), "");
    await h.clock.advance(500);
    assert.equal(calls(h).at(-1).body.day_window, undefined);
  } finally { await h.unmount(); }
});

test("a saved day changes when its controls are used, and only then", async () => {
  const h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage: { [LAST_KEY]: saved(4) } });
  try {
    await h.clock.advance(2000);
    assert.equal(calls(h).length, 0);
    await click(h, button(h, /^Adjust/));
    await click(h, button(h, /^Tomorrow$/));
    await h.clock.advance(500);
    assert.deepEqual(calls(h)[0]?.body.dates, [isoDateFromOffset(1)]);
    await h.fetchMock.respond(calls(h)[0], answer(isoDateFromOffset(1)));
    assert.match(h.text(), /Undo/);
    assert.doesNotMatch(h.text(), /Saved day/);
  } finally { await h.unmount(); }
});

test("a saved day whose date has passed is planned for today", async () => {
  const h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage: { [LAST_KEY]: saved(-6, { dayOffset: 1 }) } });
  try {
    await click(h, button(h, /^Adjust/));
    for (const name of [/^Today$/, /^Tomorrow$/]) assert.equal(button(h, name).getAttribute("aria-pressed"), "false");
    await click(h, button(h, /^Full$/));
    await h.clock.advance(1000);
    assert.equal(calls(h).length, 1);
    assert.deepEqual(calls(h)[0].body.dates, [isoDateFromOffset(0)]);
    assert.equal(calls(h)[0].body.day_rhythm, "full");
  } finally { await h.unmount(); }
});

test("a stop can be taken out of a saved day without rebuilding it first", async () => {
  const h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage: { [LAST_KEY]: saved(2) } });
  try {
    const open = [...h.container.querySelectorAll("button[aria-expanded]")].find(b => /Museum/.test(b.textContent));
    await click(h, open);
    await click(h, button(h, /^Remove/));
    await h.clock.advance(500);
    assert.equal(calls(h)[0]?.body.day_edit?.action, "remove");
    assert.deepEqual(calls(h)[0].body.dates, [isoDateFromOffset(2)]);
  } finally { await h.unmount(); }
});

test("a link carries the date and the hours, and an old date becomes today", () => {
  const iso = isoDateFromOffset(12);
  const link = encodeShareParams({ place: "Testville", dayOffset: 12, dateIso: iso, dayWindow: { start: "10:00", end: "14:30" } });
  assert.match(link, new RegExp(`day=${iso}&from=10%3A00&until=14%3A30`));
  const read = decodeShareParams(link);
  assert.equal(read.dayOffset, 12);
  assert.deepEqual(read.dayWindow, { start: "10:00", end: "14:30" });
  assert.equal(decodeShareParams("place=x&day=2020-01-01").dayOffset, 0);
  assert.equal(decodeShareParams("place=x&day=2026-02-31").dayOffset, 0);
  assert.equal(decodeShareParams("place=x&from=14:00&until=13:00").dayWindow, undefined);
  assert.equal(offsetOfDate("2027-03-29", new Date(2027, 2, 27, 23, 30)), 2, "clocks going forward do not lose a day");
  const day = { place: "x", dateIso: iso, selected: ["food"], walkKey: "balanced" };
  assert.notEqual(savedEntryId(day), savedEntryId({ ...day, dayWindow: { start: null, end: "14:30" } }));
});

test("the times begin when the traveller does, and say when the day runs past the end", () => {
  const input = { stops: [{ type: "museum" }, { type: "square" }], walks: [0, 10], date: "2026-11-05", now: "2026-10-27T12:00:00", planStart: "10:00" };
  const open = dayClock({ ...input, planEnd: "12:30" });
  assert.deepEqual([open.start, open.suggested, open.over, open.done], ["10:00", false, false, "11:40"]);
  assert.match(dayClockNote(open, "sv"), /från 10:00.*Klar runt 11:40/);
  assert.match(dayClockNote(dayClock({ ...input, planEnd: "11:00" }), "en"), /only around 11:40, after your 11:00/);
});

test("undo after a passed day was planned for today gives the saved day back, still a saved day", async () => {
  const entry = saved(-1);
  const h = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage: { [LAST_KEY]: entry } });
  try {
    await click(h, button(h, /^Adjust/));
    await click(h, button(h, /^Relaxed/));
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(isoDateFromOffset(0)));
    await click(h, button(h, /^Undo/));
    await h.clock.advance(500);
    assert.equal(calls(h).length, 1);
    assert.match(h.text(), /Saved day/);
    await click(h, button(h, /^Full/));
    await h.clock.advance(500);
    assert.deepEqual(calls(h)[1].body.dates, [isoDateFromOffset(0)], "never a date that has passed");
  } finally { await h.unmount(); }
});

test("the hours to choose from are the place's own: none is gone where it is still yesterday", async () => {
  const today = isoDateFromOffset(0), yesterday = isoDateFromOffset(-1);
  const h = await mountPlanner({ url: "http://localhost/anywhere?place=Testville&prefs=culture&lang=en" });
  const starts = async (now) => {
    const real = Date.now; Date.now = () => Date.parse(now);
    try { await click(h, button(h, /^Adjust/)); } finally { Date.now = real; }
    return [...h.container.querySelectorAll("select")][0].options.length;
  };
  try {
    await h.clock.advance(500);
    await h.fetchMock.respond(calls(h)[0], answer(today, { timezone: "Etc/UTC", timezone_trust: "coordinate_boundary" }));
    assert.ok(await starts(`${yesterday}T23:30:00Z`) > 20);
    await click(h, button(h, /^Adjust|^Done$/));
  } finally { await h.unmount(); }
});

test("the day says what it cannot keep of the reader's end", () => {
  const time = { timezone_known: true, timezone: "Europe/Stockholm", timezone_trust: "coordinate_boundary", plan_end: "18:00" };
  const concert = { label: "Jazz", is_live_event: true, starts_at: "2027-01-10T19:00:00Z" };
  assert.deepEqual(dayEndNotes([stops[0], concert], time, "sv"), ["Jazz börjar 20:00, efter din sluttid 18:00."]);
  assert.deepEqual(dayEndNotes([concert], { ...time, plan_end: "21:00" }, "en"), []);
  assert.deepEqual(dayEndNotes([concert], { ...time, timezone_trust: "guess" }, "en"), []);
  assert.deepEqual(dayEndNotes([], { plan_end_passed: "18:00" }, "en"), ["Your end time 18:00 is too close or has passed, so this day has no end."]);
  assert.deepEqual(dayEndNotes(null, null), []);
});

for (const lang of ["sv", "en"]) test(`${lang} flags a late finish above the map and states the time left at the last flexible stop`, async t => {
  const day = isoDateFromOffset(2);
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Testville&lang=${lang}&day=${day}&prefs=food&from=16%3A00&until=17%3A00`, props: { lang } });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  const result = answer(day, { plan_date: day, plan_start: "16:00", plan_end: "17:00" });
  const route = result.days[0].primary_route;
  route.main_stops = [{ ...stops[0], type: "square" }, { ...stops[1], type: "restaurant" }];
  route.legs[0].estimated_walk_minutes = 10;
  await h.fetchMock.respond(calls(h)[0], result);
  const facts = h.container.querySelector("[data-day-facts]");
  assert.match(facts.textContent, /17:25.*17:00/);
  assert.match(facts.textContent, lang === "sv" ? /35 min på sista stoppet/ : /35 min at the last stop/);
  assert.doesNotMatch(facts.textContent, /Lagom tempo|Balanced pace/);
  assert.doesNotMatch(h.container.querySelector("[data-day-clock]").textContent, /17:25/, "the clock does not repeat the conflict");
  assert.equal(h.container.querySelector("[data-day-idea]"), null, "one piece of advice in the available space");
  assert.equal(calls(h).length, 1);
  const option = facts.querySelector("details");
  assert.ok(option);
  assert.match(option.textContent, /15:30.*16:55/);
  await click(h, option.querySelector("summary"));
  assert.equal(calls(h).length, 1, "preview never requests another day");
  await click(h, option.querySelector("button"));
  await h.clock.advance(500);
  assert.equal(calls(h).length, 2);
  assert.ok(h.container.querySelector("[data-day-facts]"), "keep the accepted day during the update");
  assert.ok(!h.container.querySelector("[data-day-shape], [data-arrival]"), "the loader must not cover an accepted day");
  assert.deepEqual(calls(h)[1].body.day_window, { start: "15:30", end: "17:00" });
  assert.deepEqual(calls(h)[1].body.dates, [day]);
  const earlier = structuredClone(result);
  earlier.agnostic_route_output_experiment.context.time.plan_start = "15:30";
  await h.fetchMock.respond(calls(h)[1], earlier);
  assert.doesNotMatch(h.container.querySelector("[data-day-facts]").textContent, /17:25/);
  assert.deepEqual(h.readStorage(LAST_KEY).inputs.dayWindow, { start: "15:30", end: "17:00" });
});

test("the latest feasible half hour respects walks, opening hours, events, and the place's own date", () => {
  const stops = [{ type: "square" }, { type: "restaurant" }];
  const day = { stops, walks: [0, 10], date: "2027-01-03", now: "2027-01-02T09:00:00", start: "16:00", end: "17:00" };
  assert.deepEqual(earlierStart(day), { start: "15:30", done: "16:55" });
  assert.deepEqual(earlierStart({ ...day, walks: [0, 20] }), { start: "15:00", done: "16:35" }, "do not propose even a five-minute overrun");
  const opens = { status: "known", windows: [{ opens: "16:30", closes: "20:00" }] };
  for (const patch of [
    { start: "06:00", end: "07:00" }, { start: null }, { end: null }, { walks: [0, null] },
    { now: "2027-01-03T08:00:00" }, { local: { date: day.date, clock: "15:32" } },
    { stops: [stops[0], { ...stops[1], selected_day_hours: opens }] },
    { stops: [{ ...stops[0], chosen_event: {} }, stops[1]] },
    { stops: [stops[0], { ...stops[1], is_live_event: true }] },
  ]) assert.equal(earlierStart({ ...day, ...patch }), null);
});

test("finish advice never suggests shortening a fixed event or guessing incomplete times", () => {
  const clock = { over: true, end: "17:00", done: "17:25", times: ["16:00", "16:25"] };
  assert.equal(finishAdvice(null, {}), null);
  assert.equal(finishAdvice({ ...clock, over: false }, {}), null);
  for (const stop of [null, { chosen_event: {} }, { is_live_event: true }]) {
    assert.doesNotMatch(finishAdvice(clock, stop).detail, /min/);
  }
  assert.doesNotMatch(finishAdvice({ ...clock, times: ["16:00", null] }, {}).detail, /min/);
  assert.match(finishAdvice({ ...clock, done: "00:15" }, {}, "sv").headline, /nästa dag/);
  assert.doesNotMatch(finishAdvice({ ...clock, done: "00:15" }, {}).detail, /min/);
});
