"use strict";
// Same-role rescue, supply side. An unrequested role is offered no depth from
// experimentally admitted places (mapPlannerReservoirToSourceCandidates), so a
// day built from single-source supply reaches the engine with only the
// combination's picks. An admitted, known-open place of the same role and
// tier may still reach the rescue in orderBalancedDay — as reserve material it
// can only swap into an unresolved later opening, never join the day on its
// own. A place a gate rejected never becomes reserve.
const test = require("node:test");
const assert = require("node:assert/strict");
const { record, compose } = require("./helpers/day-composition-fixtures");
const { mapSameRoleReserve } = require("../server/planner/agnostic-engine-compose");

const single = (id, type, index, extra = {}) => {
  const place = record(id, type, index, extra);
  place.sources = [place.sources[0]];
  return place;
};
const at = hour => ({ dayRhythm: "balanced", date: "2026-10-27", todayIsoDate: "2026-10-27",
  clock: () => new Date(`2026-10-27T${String(hour - 1).padStart(2, "0")}:00:00Z`) });
const ids = stops => stops.map(stop => stop.id);

const singleSourceDay = (extra = []) => [
  single("park", "park", 3),
  single("late-kitchen", "restaurant", 1, { opening_hours: "Mo-Su 13:00-21:00" }),
  single("open-kitchen", "restaurant", 6, { opening_hours: "Mo-Su 08:00-22:00" }),
  single("unknown-kitchen", "restaurant", 9),
  ...extra,
];

test("reserve: an admitted open kitchen cut from the reservoir still reaches the rescue", async () => {
  const { stops } = await compose(singleSourceDay(), [], at(11));
  assert.ok(ids(stops).includes("open-kitchen"), JSON.stringify(ids(stops)));
  assert.ok(!ids(stops).includes("late-kitchen"));
  assert.ok(!ids(stops).includes("unknown-kitchen"), "unknown hours are never an alternative");
  assert.equal(stops.some(stop => stop.arrival_hours?.status === "opens_later"), false);
  assert.equal(stops.length, 2, "reserve swaps in place; it never adds a stop");
});

test("reserve: a gate-rejected kitchen is never reserve, even open and closest", async () => {
  const records = singleSourceDay([
    single("inactive-kitchen", "restaurant", 2, { opening_hours: "Mo-Su 08:00-22:00", operational_status: "inactive" }),
  ]);
  const { stops } = await compose(records, [], at(11));
  assert.ok(!ids(stops).includes("inactive-kitchen"));
  assert.ok(ids(stops).includes("open-kitchen"), JSON.stringify(ids(stops)));
});

test("reserve: without a later opening the day is the day the reservoir gave", async () => {
  // At 14:00 the nearest kitchen is open: nothing to rescue, nothing changes.
  const { stops } = await compose(singleSourceDay(), [], at(14));
  assert.deepEqual(ids(stops).sort(), ["late-kitchen", "park"]);
  assert.equal(stops.some(stop => stop.arrival_hours), false, "no conflict to report");
});

// --- The reserve itself (mapSameRoleReserve) -------------------------------

const candidate = (id, extra = {}) => ({
  candidate_id: id, name: id, type: "restaurant", coordinates: { lat: 55.6, lng: 13 },
  planner_usable: true, candidate_status: "partial", confidence: "low",
  covered_preferences: ["food"], partial_preferences: [], local_feel_rank: 0,
  operational_viability: { rank: 1 }, experimental_admission: { allowed: true },
  availability: { eligible: true, status: "available_in_window", selected_day_hours: { status: "known", all_day: false, windows: [{ opens: "08:00", closes: "22:00" }] } },
  provenance: { source_tier: "inferred" }, ...extra,
});
const roles = (entries, admissible) => ({ requested_preferences: [], roles: entries,
  commitment_admissible_ids: admissible });
const picked = (id, role) => ({ id, role, route_roles: [role], lat: 55.6, lng: 13 });

test("reserve: only same-role, best-tier, admitted, known-open places of a role the day holds", () => {
  const plannerRoles = roles([
    { role: "food_anchor", slot: "anchor", requested: false, candidates: [
      candidate("pick"),
      candidate("open"),
      candidate("unknown", { availability: { eligible: true, status: "unknown" } }),
      candidate("lower-tier", { operational_viability: { rank: 2 } }),
      candidate("not-admitted"),
      candidate("fallback", { candidate_status: "fallback", planner_usable: false }),
    ] },
    { role: "culture_stop", slot: "stop", requested: false, candidates: [candidate("museum", { type: "museum" })] },
  ], ["pick", "open", "unknown", "lower-tier", "fallback", "museum"]);
  const reserve = mapSameRoleReserve({ sourceCandidates: [picked("pick", "food_anchor")], plannerRoles, dayRhythm: "balanced" });
  assert.deepEqual(reserve.map(item => item.id), ["open"]);
  assert.equal(reserve[0].reservoir_reserve, true);
  assert.equal(reserve[0].role, "food_anchor");
});

test("reserve: stays inside the per-role and total reservoir bounds", () => {
  const many = Array.from({ length: 9 }, (_, index) => candidate(`open-${index}`));
  const plannerRoles = roles([{ role: "food_anchor", slot: "anchor", requested: false, candidates: [candidate("pick"), ...many] }],
    ["pick", ...many.map(item => item.candidate_id)]);
  const one = mapSameRoleReserve({ sourceCandidates: [picked("pick", "food_anchor")], plannerRoles, dayRhythm: "balanced" });
  assert.equal(one.length, 5, "six per role, the pick included");
  const full = Array.from({ length: 10 }, (_, index) => picked(`other-${index}`, "culture_stop"));
  const capped = mapSameRoleReserve({ sourceCandidates: [picked("pick", "food_anchor"), ...full], plannerRoles, dayRhythm: "balanced" });
  assert.equal(capped.length, 1, "twelve in all");
  assert.deepEqual(mapSameRoleReserve({ sourceCandidates: [picked("pick", "food_anchor")], plannerRoles, dayRhythm: null }), [],
    "legacy distance requests keep their reservoir");
});
