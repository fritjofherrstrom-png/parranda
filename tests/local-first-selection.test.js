"use strict";

// "Lokalt först" selection round (Hermes review of #726). The whole disc gives
// the ranker many more young, OSM-only places. Those are usable but carry the
// experimental (lower-trust) admission, so selection steps that were tuned for
// the old ~19-oldest supply must not let them crowd out culture, nature or
// known hours. These are the regression cases Hermes asked for first.
const test = require("node:test");
const assert = require("node:assert/strict");

const { mapPlannerReservoirToSourceCandidates } = require("../server/planner/agnostic-engine-compose");

function rich(overrides = {}) {
  return {
    candidate_id: "osm-node-1",
    label: "Place",
    type: "cafe",
    candidate_kind: "draft_place",
    confidence: "needs_review",
    candidate_status: "partial",
    planner_usable: true,
    local_feel_rank: 0,
    coordinates: { lat: 50.06, lng: 19.94 },
    provenance: {
      provider_id: "overpass", source_family: "openstreetmap", source_tier: "inferred", human_verified: false,
      attribution: [{ provider_id: "overpass", label: "OpenStreetMap", url: "https://osm.org/node/1" }],
      corroborated_by_external: false,
    },
    ...overrides,
  };
}
const EXPERIMENTAL = { allowed: true, policy: "experimental_inferred_external" };
const at = (lat, lng) => ({ coordinates: { lat, lng } });

// A mixed, unfocused rhythm day shaped like the Kraków B days: a gate-passing
// park + a lower-trust food spine, gate-passing market support, and three
// lower-trust support roles. Only one lower-trust bridge is allowed (#395).
function mixedDay({ requested = [], culture = null, coffee = null } = {}) {
  const park = rich({ candidate_id: "park", label: "Park", type: "park", covered_preferences: ["scenic"], ...at(50.061, 19.941) });
  const food = rich({ candidate_id: "food", label: "Bistro", type: "street-food", covered_preferences: ["food"],
    experimental_admission: EXPERIMENTAL, ...at(50.0605, 19.9405) });
  const market = rich({ candidate_id: "market", label: "Market", type: "market", candidate_status: "filled",
    covered_preferences: ["markets"], ...at(50.062, 19.942) });
  const cafe = coffee || rich({ candidate_id: "cafe", label: "Cafe", type: "cafe", covered_preferences: ["coffee"],
    experimental_admission: EXPERIMENTAL, availability: { eligible: true, status: "available_in_window" }, ...at(50.0607, 19.9402) });
  const museum = culture || rich({ candidate_id: "museum", label: "Museum", type: "museum", covered_preferences: ["museums"],
    experimental_admission: EXPERIMENTAL, availability: { eligible: true, status: "available_in_window" }, ...at(50.0612, 19.9412) });
  const roles = {
    city: "agnostic-engine-area",
    requested_preferences: requested,
    roles: [
      { role: "scenic_anchor", slot: "anchor", requested: requested.includes("scenic"), candidates: [park] },
      { role: "food_anchor", slot: "anchor", requested: requested.includes("food"), candidates: [food] },
      { role: "coffee_fika_stop", slot: "stop", requested: requested.includes("coffee"), candidates: [cafe] },
      { role: "culture_stop", slot: "stop", requested: requested.includes("museums"), candidates: [museum] },
      { role: "market_stop", slot: "stop", requested: requested.includes("markets"), candidates: [market] },
    ],
  };
  const selected = [
    { role: "scenic_anchor", candidate_id: "park", coordinates: park.coordinates },
    { role: "food_anchor", candidate_id: "food", coordinates: food.coordinates },
  ];
  return { roles, selected };
}

test("role cut: a mixed day's single lower-trust bridge keeps an open culture place before the nearest pause", () => {
  const { roles, selected } = mixedDay();
  const ids = mapPlannerReservoirToSourceCandidates({ selected, plannerRoles: roles, dayRhythm: "balanced" })
    .map(candidate => candidate.id);
  assert.ok(ids.includes("museum"), `culture lost to the nearest support place: ${ids.join(",")}`);
  // #395 still bounds unrequested lower-trust support to one bridge.
  assert.equal(ids.filter(id => id === "museum" || id === "cafe").length, 1);
  assert.ok(ids.includes("market"), "gate-passing support is still admitted first");
});

test("role cut: an explicit café day gets no culture quota", () => {
  const { roles, selected } = mixedDay({ requested: ["coffee"] });
  const ids = mapPlannerReservoirToSourceCandidates({ selected, plannerRoles: roles, dayRhythm: "balanced" })
    .map(candidate => candidate.id);
  assert.ok(!ids.includes("museum"), `culture added to an explicit café day: ${ids.join(",")}`);
});

test("role cut: culture that is known closed for the window is never the bridge", () => {
  const closed = rich({ candidate_id: "museum", label: "Museum", type: "museum", covered_preferences: ["museums"],
    experimental_admission: EXPERIMENTAL, availability: { eligible: false, status: "closed_for_window" }, ...at(50.0612, 19.9412) });
  const { roles, selected } = mixedDay({ culture: closed });
  const ids = mapPlannerReservoirToSourceCandidates({ selected, plannerRoles: roles, dayRhythm: "balanced" })
    .map(candidate => candidate.id);
  assert.ok(!ids.includes("museum"));
  assert.ok(ids.includes("cafe"), "the bridge falls back to the next usable role");
});

test("role cut: when gate-passing culture is already in the day, the bridge goes to another missing family", () => {
  const safeMuseum = rich({ candidate_id: "museum", label: "Museum", type: "museum", covered_preferences: ["museums"],
    availability: { eligible: true, status: "available_in_window" }, ...at(50.0612, 19.9412) });
  const { roles, selected } = mixedDay({ culture: safeMuseum });
  const ids = mapPlannerReservoirToSourceCandidates({ selected, plannerRoles: roles, dayRhythm: "balanced" })
    .map(candidate => candidate.id);
  assert.ok(ids.includes("museum") && ids.includes("cafe"), ids.join(","));
});

// --- Known hours at the earliest plausible arrival (arrival-estimate.js) ----
const { orderBalancedDay } = require("../server/planner/day-composition-policy");
const {
  closureAtArrival, dayStartMinute, estimateEarliestArrivals, minimumStayMinutes,
} = require("../server/planner/arrival-estimate");

const knownHours = (...windows) => ({ status: "known", all_day: false,
  windows: windows.map(([opens, closes]) => ({ opens, closes })) });
const unknownHours = { status: "unknown", all_day: false, windows: [] };
const dayStop = (id, interest, hours, lat, lng) => ({ id, coveredPreferences: [interest], selectedDayHours: hours, lat, lng });
// Friday 17:00 local, a day that starts today.
const today = { date: "2026-12-11", nowLocalIso: "2026-12-11T17:00:00" };
const START = { lat: 50.0677, lng: 19.9492 };
function orderDay(stops, extra = {}) {
  return orderBalancedDay({ stops, geometry: { estimatedKm: 1 }, geometryFor: () => ({ estimatedKm: 1 }),
    chainKm: () => 1, preferences: [], mealContext: today, start: START, ...extra });
}

test("time model: earliest arrival = engine walking estimate + declared minimum stays", () => {
  assert.equal(dayStartMinute(today), 17 * 60);
  assert.equal(dayStartMinute({ date: "2026-12-12", nowLocalIso: "2026-12-11T17:00:00" }), null,
    "another date has no start, so nothing is estimated");
  assert.equal(minimumStayMinutes({ coveredPreferences: ["coffee"] }), 15);
  assert.equal(minimumStayMinutes({ coveredPreferences: ["museums"] }), 30);
  assert.equal(minimumStayMinutes({ coveredPreferences: [] }), 30, "an unclassified stop is a visit, not a pause");
  // ~0.5 km straight line -> 0.61 km walked -> 7 min; then 30 min stay + 7 min.
  const a = { lat: 50.0722, lng: 19.9492, coveredPreferences: ["food"] };
  const b = { lat: 50.0767, lng: 19.9492, coveredPreferences: ["museums"] };
  assert.deepEqual(estimateEarliestArrivals([a, b], { start: START, startMinute: 17 * 60 }), [1027, 1064]);
});

test("time model: only complete known hours that have ended prove a closure", () => {
  const gallery = dayStop("g", "museums", knownHours(["11:00", "18:00"]));
  assert.equal(closureAtArrival(gallery, 17 * 60 + 20), "unproven", "open long enough for the minimum stay");
  assert.equal(closureAtArrival(gallery, 17 * 60 + 40), "closed_on_arrival", "closes before a 30-minute visit ends");
  assert.equal(closureAtArrival(dayStop("u", "museums", unknownHours), 23 * 60), "unproven", "unknown is never closed");
  const lateBar = dayStop("late", "bars", knownHours(["20:00", "24:00"]));
  assert.equal(closureAtArrival(lateBar, { earliest: 17 * 60, latest: 20 * 60 + 10 }), "unproven",
    "the day may plausibly run late enough to find it open");
  assert.equal(closureAtArrival(lateBar, { earliest: 17 * 60, latest: 19 * 60 }), "opens_later",
    "opening after the latest plausible arrival is pacing, never a closure");
  assert.equal(closureAtArrival(dayStop("lunch", "food", knownHours(["11:00", "15:00"], ["18:00", "22:00"])),
    { earliest: 15 * 60, latest: 16 * 60 }), "opens_later", "its evening window is still to come");
  const partial = dayStop("p", "museums", { status: "known", all_day: false,
    windows: [{ opens: "10:00", closes: "12:00" }, { opens: "bad", closes: "23:00" }] });
  assert.equal(closureAtArrival(partial, 18 * 60), "unproven", "a dropped window could cover the arrival");
});

test("arrival order: a gallery closing at 18:00 is visited before the meal, not after it", () => {
  const food = dayStop("food", "food", knownHours(["12:00", "22:00"]), 50.0680, 19.9500);
  const park = dayStop("park", "green", knownHours(["06:00", "22:00"]), 50.0690, 19.9510);
  const gallery = dayStop("gallery", "museums", knownHours(["11:00", "18:00"]), 50.0700, 19.9520);
  const result = orderDay([food, park, gallery]);
  assert.equal(result.stops[0].id, "gallery", result.stops.map(stop => stop.id).join(","));
  assert.equal(result.stops.length, 3);
});

test("arrival order: a place closed in every order leaves the day unless the person chose it", () => {
  const food = dayStop("food", "food", knownHours(["12:00", "22:00"]), 50.0680, 19.9500);
  const shut = dayStop("shut", "museums", knownHours(["10:00", "16:00"]), 50.0690, 19.9510);
  const result = orderDay([food, shut]);
  assert.deepEqual(result.stops.map(stop => stop.id), ["food"]);
  assert.deepEqual(result.closedOnArrivalIds, ["shut"]);
  const pinned = orderDay([food, shut], { pinnedIds: ["shut"] });
  assert.ok(pinned.stops.some(stop => stop.id === "shut"), "a pin is the person's choice and stays");
});

test("arrival order: unknown hours and another date never move or remove a stop", () => {
  const food = dayStop("food", "food", knownHours(["12:00", "22:00"]), 50.0680, 19.9500);
  const mystery = dayStop("mystery", "museums", unknownHours, 50.0690, 19.9510);
  assert.deepEqual(orderDay([food, mystery]).stops.map(stop => stop.id), ["food", "mystery"]);
  const shut = dayStop("shut", "museums", knownHours(["10:00", "16:00"]), 50.0690, 19.9510);
  const tomorrow = orderDay([food, shut], { mealContext: { date: "2026-12-12", nowLocalIso: "2026-12-11T17:00:00" } });
  assert.deepEqual(tomorrow.stops.map(stop => stop.id), ["food", "shut"]);
});

// --- thin_supply judged on the pass the day uses, not the raw disc ----------
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createOpenDataLoader } = require("../server/place-candidates/open-data-loader");
const { createOsmExtractStore } = require("../server/place-candidates/osm-extract-store");
const { writeExtractStore } = require("../scripts/build-osm-extract");

const DISC_ANCHOR = { lat: 46, lng: 8 };
const DISC_COVERAGE = [{ outer: [[7.5, 45.6], [8.5, 45.6], [8.5, 46.4], [7.5, 46.4]], holes: [] }];
const metresNorth = (metres, eastM = 0) => ({
  lat: DISC_ANCHOR.lat + metres / 111_320,
  lon: DISC_ANCHOR.lng + eastM / (111_320 * Math.cos(DISC_ANCHOR.lat * Math.PI / 180)),
});
let nextId = 1;
const node = (tags, at) => ({ type: "node", id: nextId++, ...at, tags });
const noProvider = async () => { throw new Error("no live provider in this test"); };
function discLoader(elements, t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-first-thin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeExtractStore({ outDir: dir, region: "testland", dataTimestamp: "2026-11-23T00:00:00Z", elements, coverage: DISC_COVERAGE });
  return createOpenDataLoader({ localSource: createOsmExtractStore({ dir }), fetcher: noProvider });
}
// Thirty cafés, ten restaurants and six bars within 1 km: a varied pass.
const eatingAndDrinking = () => [
  ...Array.from({ length: 30 }, (_, i) => node({ name: `Kafé ${i}`, amenity: "cafe" }, metresNorth(100 + i * 25, 40))),
  ...Array.from({ length: 10 }, (_, i) => node({ name: `Krog ${i}`, amenity: "restaurant" }, metresNorth(150 + i * 60, -60))),
  ...Array.from({ length: 6 }, (_, i) => node({ name: `Bar ${i}`, amenity: "bar" }, metresNorth(200 + i * 80, 120))),
];

test("thin supply: a varied unfocused pass with no culture or nature may look wider", async (t) => {
  const rows = await discLoader([...eatingAndDrinking(),
    node({ name: "Fjärran museum", tourism: "museum" }, metresNorth(4200))], t)(
    { ...DISC_ANCHOR, requestedIntents: [], dayRhythm: "balanced" });
  assert.ok(new Set(rows.map(row => row.type)).size >= 3, "precondition: the pass is varied");
  assert.equal(rows.loader_metadata.expansion_trigger, "thin_supply",
    "a rich raw disc must not hide that nothing here can carry a visit");
});

test("thin supply: culture anywhere on the disc reaches the unfocused pass, so no wider look", async (t) => {
  const rows = await discLoader([...eatingAndDrinking(),
    node({ name: "Kantens galleri", tourism: "gallery" }, metresNorth(2700))], t)(
    { ...DISC_ANCHOR, requestedIntents: [], dayRhythm: "balanced" });
  assert.ok(rows.some(row => row.type === "gallery"), "balancing keeps the far gallery: no local cut loss");
  assert.equal(rows.loader_metadata.expansion_trigger, null);
});

test("thin supply: a focused pass with a rich relevant pool needs no more variety", async (t) => {
  const rows = await discLoader(eatingAndDrinking(), t)(
    { ...DISC_ANCHOR, requestedIntents: ["cafes"], dayRhythm: "balanced" });
  assert.ok(rows.filter(row => row.type === "cafe").length >= 12);
  assert.equal(rows.loader_metadata.expansion_trigger, null);
});

const { reachableInDay } = require("../server/planner/arrival-estimate");

test("reachable: a place whose hours end before a direct walk fits a minimum visit is not offered", () => {
  const near = { lat: 50.0680, lng: 19.9500 };
  const fact = hours => ({ id: "x", coveredPreferences: ["museums"], selectedDayHours: hours, ...near });
  assert.equal(reachableInDay(fact(knownHours(["10:00", "17:20"])), { start: START, mealContext: today }), false);
  assert.equal(reachableInDay(fact(knownHours(["10:00", "17:45"])), { start: START, mealContext: today }), true);
  assert.equal(reachableInDay(fact(knownHours(["20:00", "23:00"])), { start: START, mealContext: today }), true,
    "opening later today never excludes");
  assert.equal(reachableInDay(fact(unknownHours), { start: START, mealContext: today }), true);
  assert.equal(reachableInDay(fact(knownHours(["10:00", "17:20"])),
    { start: START, mealContext: { date: "2026-12-12", nowLocalIso: "2026-12-11T17:00:00" } }), true,
    "another date has no start");
});

