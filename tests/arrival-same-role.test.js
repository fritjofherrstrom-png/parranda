"use strict";

// Bounded same-role rescue (day-composition-policy.js orderBalancedDay): a
// stop the day reaches before it opens, with no marked placement, may give
// way to a place of the same role from the engine's own admitted pool that is
// known to be open when the day gets there. Nothing else changes rank.
const test = require("node:test");
const assert = require("node:assert/strict");
const { orderBalancedDay, isComparableWalk } = require("../server/planner/day-composition-policy");
const walk = geometry => ({ estimated_km: geometry.estimatedKm, longest_leg_km: geometry.longestLegKm });

const START = { lat: 50, lng: 20 };
// Saturday 12 Dec 2026, 11:00 local, a day that starts today.
const atEleven = { date: "2026-12-12", nowLocalIso: "2026-12-12T11:00:00" };
const known = (opens, closes) => ({ status: "known", all_day: false, windows: [{ opens, closes }] });
const unknown = { status: "unknown", all_day: false, windows: [] };
const north = km => START.lat + km / 111.32;
// type is the place's own kind (its role); coveredPreferences what it covers
// of this request.
const KIND = { food: "restaurant", green: "park", coffee: "cafe" };
const place = (id, interest, hours, km, extra = {}) => ({ id, type: KIND[interest], coveredPreferences: [interest],
  selectedDayHours: hours, lat: north(km), lng: START.lng, trust: { confidence: "medium" }, ...extra });
// Everything lies on one line north of the start: km along it.
const along = stop => (stop.lat - START.lat) * 111.32;
const lineKm = list => list.reduce((sum, stop, index) => index ? sum + Math.abs(along(stop) - along(list[index - 1])) : sum, 0);
const legs = list => list.slice(1).map((stop, index) => Math.abs(along(stop) - along(list[index])));
const geometryFor = list => ({ estimatedKm: lineKm([START, ...list, START]),
  longestLegKm: Math.max(...legs([START, ...list, START])) });

const park = place("park", "green", unknown, 0.1);
const lateKitchen = place("late-kitchen", "food", known("13:00", "22:00"), 0.15);
const openKitchen = place("open-kitchen", "food", known("11:00", "22:00"), 0.25);
const unknownKitchen = place("unknown-kitchen", "food", unknown, 0.2);

function order(stops, alternatives, extra = {}) {
  return orderBalancedDay({ stops, geometry: geometryFor(stops), geometryFor, chainKm: list => lineKm(list),
    preferences: [], mealContext: atEleven, start: START, alternatives, ...extra });
}
const ids = day => day.stops.map(stop => stop.id);

test("same role: a kitchen opening at 13:00 gives way to a known-open kitchen, never to unknown hours", () => {
  // Park at 11:02, kitchen at 11:33: it opens 87 minutes later, more than a
  // marked wait. The pool's first kitchen has unknown hours and is passed by.
  const day = order([park, lateKitchen], [unknownKitchen, openKitchen]);
  assert.deepEqual(ids(day), ["park", "open-kitchen"]);
  assert.deepEqual(day.sameRoleSwaps, [{ replaced: "late-kitchen", by: "open-kitchen" }]);
  assert.ok(day.stops.every(stop => !stop.arrivalHours), "the day now reports no conflict");
});

test("same role: with only unknown hours in the pool the later opening stays, reported", () => {
  const day = order([park, lateKitchen], [unknownKitchen]);
  assert.deepEqual(ids(day), ["park", "late-kitchen"]);
  assert.deepEqual(day.stops[1].arrivalHours, { status: "opens_later", opens: "13:00" });
  assert.equal(day.sameRoleSwaps, undefined);
});

test("same role: a pinned or kept stop and an edited day are never swapped", () => {
  assert.deepEqual(ids(order([park, lateKitchen], [openKitchen], { pinnedIds: ["late-kitchen"] })), ["park", "late-kitchen"]);
  const recompose = { action: "remove", preserve_retained: false, candidate_id: "x",
    retained_candidate_ids: [], removed_candidate_ids: [] };
  assert.deepEqual(ids(order([park, lateKitchen], [openKitchen], { dayEdit: recompose })), ["park", "late-kitchen"]);
});

test("same role: intent, trust and the walk are kept", () => {
  const openCafe = place("open-cafe", "coffee", known("08:00", "18:00"), 0.25);
  assert.deepEqual(ids(order([park, lateKitchen], [openCafe])), ["park", "late-kitchen"], "another interest is not the same role");
  const lessTrusted = { ...openKitchen, trust: { confidence: "low" } };
  assert.deepEqual(ids(order([park, lateKitchen], [lessTrusted])), ["park", "late-kitchen"], "trust never drops");
  const farKitchen = place("far-kitchen", "food", known("11:00", "22:00"), 3);
  assert.deepEqual(ids(order([park, lateKitchen], [farKitchen])), ["park", "late-kitchen"], "no large new detour");
  const snackBar = { ...openKitchen, id: "snack-bar", type: "fast_food" };
  assert.deepEqual(ids(order([park, lateKitchen], [snackBar])), ["park", "late-kitchen"],
    "a fast-food counter is not the same role as a restaurant");
  const foodAndDrink = { ...openKitchen, id: "food-and-drink", coveredPreferences: ["food", "bars"] };
  assert.deepEqual(ids(order([park, lateKitchen], [foodAndDrink])), ["park", "food-and-drink"],
    "a restaurant that also covers drinks keeps every interest the stop covered");
});

test("same role: covered, unknown, a marked wait and a meal placed later are never swapped", () => {
  const coveredKitchen = place("covered-kitchen", "food", known("11:00", "22:00"), 0.15);
  assert.deepEqual(ids(order([park, coveredKitchen], [openKitchen])), ["park", "covered-kitchen"]);
  assert.deepEqual(ids(order([park, unknownKitchen], [openKitchen])), ["park", "unknown-kitchen"],
    "known open never outranks unknown in general");
  const soonKitchen = place("soon-kitchen", "food", known("11:50", "22:00"), 0.15);
  const waited = order([park, soonKitchen], [openKitchen]);
  assert.deepEqual(ids(waited), ["park", "soon-kitchen"]);
  assert.deepEqual(waited.stops[1].arrivalHours, { status: "wait", opens: "11:50" });
});

test("same role: several swaps are measured against the day before the rescue, not the last swap", () => {
  // Two kitchens opening at 20:00 near the start (the day walks 0.30 km).
  // Each open kitchen alone keeps the walk comparable to the swap before it,
  // but both together walk 1.18 km: no longer comparable to the 0.30 km day.
  const lateA = place("late-a", "food", known("20:00", "23:00"), 0.1);
  const lateB = place("late-b", "food", known("20:00", "23:00"), 0.15);
  const openA = place("open-a", "food", known("10:00", "23:00"), 0.35);
  const openB = place("open-b", "food", known("10:00", "23:00"), 0.59);
  const before = geometryFor([lateA, lateB]);
  const day = order([lateA, lateB], [openA, openB]);
  assert.deepEqual(day.sameRoleSwaps, [{ replaced: "late-a", by: "open-a" }]);
  assert.deepEqual(ids(day), ["open-a", "late-b"]);
  assert.deepEqual(day.stops[1].arrivalHours, { status: "opens_later", opens: "20:00" }, "the second stays reported");
  assert.ok(isComparableWalk(walk(day.geometry), walk(before)), JSON.stringify({ before, after: day.geometry }));
});

test("same role: several swaps that fit the walk of the day before the rescue are all taken", () => {
  const lateA = place("late-a", "food", known("20:00", "23:00"), 0.1);
  const lateB = place("late-b", "food", known("20:00", "23:00"), 0.15);
  const openA = place("open-a", "food", known("10:00", "23:00"), 0.12);
  const openB = place("open-b", "food", known("10:00", "23:00"), 0.2);
  const before = geometryFor([lateA, lateB]);
  const day = order([lateA, lateB], [openA, openB]);
  assert.deepEqual(day.sameRoleSwaps, [{ replaced: "late-a", by: "open-a" }, { replaced: "late-b", by: "open-b" }]);
  assert.ok(isComparableWalk(walk(day.geometry), walk(before)));
});

// --- Composition level -------------------------------------------------------
const { compose, record } = require("./helpers/day-composition-fixtures");
// Tuesday 27 Oct 2026, 10:00Z = 11:00 in Stockholm, a day that starts today.
const elevenToday = { dayRhythm: "balanced", date: "2026-10-27", todayIsoDate: "2026-10-27",
  clock: () => new Date("2026-10-27T10:00:00Z") };
const pool = [
  record("park-1", "park", 2), record("park-2", "park", 9),
  record("museum-1", "museum", 7, { opening_hours: "Mo-Su 10:00-18:00" }),
  record("museum-2", "museum", 11, { opening_hours: "Mo-Su 10:00-18:00" }),
  record("gallery", "gallery", 13, { opening_hours: "Mo-Su 10:00-18:00" }),
  record("cafe", "cafe", 3, { opening_hours: "Mo-Su 08:00-18:00" }),
  record("viewpoint", "viewpoint", 6),
  record("late-kitchen", "restaurant", 4, { opening_hours: "Mo-Su 15:00-22:00" }),
  record("unknown-kitchen", "restaurant", 5),
  record("open-kitchen", "restaurant", 10, { opening_hours: "Mo-Su 11:00-22:00" }),
];

test("composed day at 11:00: a kitchen opening at 15:00 gives way to an open kitchen of the same role", async () => {
  const { stops } = await compose(pool, [], elevenToday);
  const describe = stops.map(stop => `${stop.id}:${stop.arrival_hours?.status || "-"}`).join(",");
  const ids = stops.map(stop => stop.id);
  assert.ok(ids.includes("open-kitchen") && !ids.includes("late-kitchen"), describe);
  assert.ok(!ids.includes("unknown-kitchen"), `unknown hours are never the alternative: ${describe}`);
  assert.ok(!stops.some(stop => stop.arrival_hours?.status === "opens_later"), describe);
});
