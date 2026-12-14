"use strict";

// One sequential planning timeline (arrival-estimate.js): a marked wait or a
// meal placed in a later daypart moves every later arrival, and the order
// score, the closure check and the published report all read the same line.
const test = require("node:test");
const assert = require("node:assert/strict");
const { arrivalStatus, createArrivalHoursPolicy } = require("../server/planner/arrival-estimate");
const { orderBalancedDay } = require("../server/planner/day-composition-policy");

const START = { lat: 50, lng: 20 };
// Friday 11 Dec 2026, 17:00 local, a day that starts today.
const today = { date: "2026-12-11", nowLocalIso: "2026-12-11T17:00:00" };
const known = (opens, closes) => ({ status: "known", all_day: false, windows: [{ opens, closes }] });
const unknown = { status: "unknown", all_day: false, windows: [] };
const place = (id, interest, hours, extra = {}) => ({ ...START, id, coveredPreferences: [interest],
  selectedDayHours: hours, ...extra });
const north = km => START.lat + km / 111.32;
const statusesOf = stops => createArrivalHoursPolicy(stops, { start: START, mealContext: today }).statuses(stops);

// Every stop sits on the start, so every leg is the 2-minute minimum.
test("timeline: a marked wait moves the next arrival", () => {
  const waited = place("waited", "food", known("17:25", "23:00"));
  const next = place("next", "museums", known("10:00", "18:10"));
  const [first, second] = statusesOf([waited, next]);
  assert.deepEqual(first, { status: "wait", opens: "17:25" });
  // Visit 17:25-17:55, then a 2-minute leg: 17:57. A 30-minute visit ends
  // 18:27, after 18:10. Arriving 17:34 (no wait) would have covered it.
  assert.equal(arrivalStatus(next, 17 * 60 + 57).status, "ended");
  assert.equal(second.status, "ended", "the wait is carried into the rest of the day");
});

test("timeline: a meal placed later moves the next arrival", () => {
  const dinner = place("dinner", "food", known("20:00", "23:00"), { plannedMealDaypart: "evening" });
  const next = place("next", "museums", known("10:00", "19:00"));
  const [first, second] = statusesOf([dinner, next]);
  assert.deepEqual(first, { status: "planned_later", opens: "20:00" });
  assert.equal(second.status, "ended", "a stop after a dinner at 20:00 is reached at 20:32, after 19:00");
});

test("timeline: an unresolved later opening is not a placement, the chain never waits for it", () => {
  const bar = place("bar", "bars", known("20:00", "24:00"));
  const museum = place("museum", "museums", known("10:00", "18:10"));
  const policy = createArrivalHoursPolicy([bar, museum], { start: START, mealContext: today });
  assert.deepEqual(policy.statuses([bar, museum]), [
    { status: "opens_later", opens: "20:00" },
    // Bar reached 17:02 with its minimum 15-minute stay, museum 17:19.
    { status: "covers", opens: null },
  ]);
  assert.deepEqual(policy.conflictStops([bar, museum]), [bar], "still a conflict, never counted as solved");
  assert.deepEqual(policy.score([bar, museum]), [-0, -1, -0]);
});

test("timeline: unknown hours stay unknown after a wait", () => {
  const waited = place("waited", "food", known("17:25", "23:00"));
  const mystery = place("mystery", "museums", unknown);
  assert.deepEqual(statusesOf([waited, mystery]).map(entry => entry.status), ["wait", "unknown"]);
});

test("timeline: the order score, the closure check and the report read the same line", () => {
  const waited = place("waited", "food", known("17:25", "23:00"));
  const next = place("next", "museums", known("10:00", "18:10"));
  const policy = createArrivalHoursPolicy([waited, next], { start: START, mealContext: today });
  assert.deepEqual(policy.closedStops([waited, next]), [next]);
  assert.deepEqual(policy.conflictStops([waited, next]), [waited, next]);
  assert.deepEqual(policy.score([waited, next]), [-1, -0, -1]);
});

test("timeline: a meal plan given to the policy is part of the line it scores", () => {
  const dinner = place("dinner", "food", known("20:00", "23:00"));
  const next = place("next", "museums", known("10:00", "19:00"));
  const plan = list => list.map(stop => (stop === dinner ? { ...stop, plannedMealDaypart: "evening" } : stop));
  const policy = createArrivalHoursPolicy([dinner, next], { start: START, mealContext: today, plan });
  assert.deepEqual(policy.statuses([dinner, next]).map(entry => entry.status), ["planned_later", "ended"]);
  assert.deepEqual(policy.closedStops([dinner, next]), [next], "the plain stop object is returned");
  assert.deepEqual(policy.statuses([next, dinner]).map(entry => entry.status), ["covers", "planned_later"]);
});

test("arrival order: a wait that makes the next stop end is never published as covering it", () => {
  // Kitchen on the start, open 17:25-18:00; gallery 0.4 km north, open until
  // 18:20. Kitchen first: wait to 17:25, gallery at 18:01, too late. Gallery
  // first: kitchen at 17:42, too late for a visit before 18:00. Each order
  // loses one; the one without a wait is chosen and the late stop leaves.
  const kitchen = place("kitchen", "food", known("17:25", "18:00"));
  const gallery = { ...place("gallery", "museums", known("10:00", "18:20")), lat: north(0.4) };
  const result = orderBalancedDay({ stops: [kitchen, gallery], geometry: { estimatedKm: 1 },
    geometryFor: () => ({ estimatedKm: 1 }), chainKm: () => 1, preferences: [], mealContext: today, start: START });
  assert.deepEqual(result.stops.map(stop => stop.id), ["gallery"]);
  assert.deepEqual(result.closedOnArrivalIds, ["kitchen"]);
  const pinned = orderBalancedDay({ stops: [kitchen, gallery], geometry: { estimatedKm: 1 },
    geometryFor: () => ({ estimatedKm: 1 }), chainKm: () => 1, preferences: [], mealContext: today, start: START,
    pinnedIds: ["kitchen", "gallery"] });
  const reported = Object.fromEntries(pinned.stops.map(stop => [stop.id, stop.arrivalHours?.status || "covers"]));
  assert.ok(Object.values(reported).includes("ended"), `a pinned day reports the stop it cannot reach: ${JSON.stringify(reported)}`);
});

// --- Composition level -------------------------------------------------------
const { compose, record } = require("./helpers/day-composition-fixtures");
// Tuesday 27 Oct 2026, 16:00Z = 17:00 in Stockholm, a day that starts today.
const atFive = { dayRhythm: "balanced", date: "2026-10-27", todayIsoDate: "2026-10-27",
  clock: () => new Date("2026-10-27T16:00:00Z") };

// Kitchen 17 m from the start, open 17:25-18:00; gallery 500 m out, open until
// 18:20. After the wait the gallery is reached at 18:02, too late for a visit.
test("composed day at 17:00: a gallery after a waited kitchen is never published as covered", async () => {
  const records = [
    record("early-kitchen", "restaurant", 1, { opening_hours: "Mo-Su 17:25-18:00" }),
    record("gallery", "gallery", 30, { opening_hours: "Mo-Su 10:00-18:20" }),
    record("green", "park", 12, { opening_hours: "Mo-Su 06:00-22:00" }),
    record("late-kitchen", "restaurant", 20, { opening_hours: "Mo-Su 12:00-23:00" }),
  ];
  const { stops } = await compose(records, ["food", "culture"], atFive);
  const ids = stops.map(stop => stop.id);
  const kitchen = ids.indexOf("early-kitchen");
  const gallery = ids.indexOf("gallery");
  const describe = stops.map(stop => `${stop.id}:${stop.arrival_hours?.status || "-"}`).join(",");
  assert.ok(kitchen < 0 || gallery < 0 || gallery < kitchen ||
    stops[gallery].arrival_hours?.status === "ended", describe);
  // The kitchen open now is the feasible meal: the day keeps the gallery.
  assert.ok(stops.length >= 2 && gallery >= 0, describe);
});
