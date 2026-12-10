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
  arrivalStatus, closureAtArrival, dayStartMinute, estimateEarliestArrivals, minimumStayMinutes,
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
  assert.equal(closureAtArrival(lateBar, { earliest: 17 * 60 }), "opens_later",
    "a slower day might find it open, but a later arrival is never assumed; it is not a closure either");
  assert.equal(closureAtArrival(lateBar, 20 * 60 + 5), "unproven", "open when the day gets there");
  assert.equal(closureAtArrival(dayStop("lunch", "food", knownHours(["11:00", "15:00"], ["18:00", "22:00"])),
    { earliest: 15 * 60 }), "opens_later", "its evening window is still to come");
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

test("arrival rescue: a place closing at 18:00 is visited first even past the order guard, within its own access", () => {
  // In a line north of the start: food 0.1 km, park 0.5 km, gallery 0.9 km.
  // Walking them in line reaches the gallery after 18:00. Gallery first walks
  // 1.7 km instead of 0.9, past the 8 % / 0.25 km guard, but within 2 x 0.9 km.
  const north = km => START.lat + km / 111.32;
  const food = dayStop("food", "food", knownHours(["12:00", "22:00"]), north(0.1), START.lng);
  const park = dayStop("park", "green", knownHours(["06:00", "22:00"]), north(0.5), START.lng);
  const gallery = dayStop("gallery", "museums", knownHours(["11:00", "18:00"]), north(0.9), START.lng);
  const lineKm = list => list.reduce((sum, stop, index) => index ? sum + Math.abs(stop.lat - list[index - 1].lat) * 111.32 : sum, 0);
  const chainKm = list => lineKm(list.filter(stop => Number.isFinite(stop.lat)));
  const result = orderBalancedDay({ stops: [food, park, gallery], geometry: { estimatedKm: chainKm([START, food, park, gallery]) },
    geometryFor: list => ({ estimatedKm: chainKm([START, ...list]) }), chainKm, preferences: [], mealContext: today, start: START });
  assert.equal(result.stops[0].id, "gallery", result.stops.map(stop => stop.id).join(","));
  assert.equal(result.stops.length, 3, "nothing is dropped");
  assert.ok(result.arrivalRescueKm > 0.25, "the rescue order walks further than the guard alone allows");
  // Without a known closure the same geometry is left alone.
  const open = dayStop("gallery", "museums", knownHours(["11:00", "21:00"]), north(0.9), START.lng);
  const untouched = orderBalancedDay({ stops: [food, park, open], geometry: { estimatedKm: 0.9 },
    geometryFor: list => ({ estimatedKm: chainKm([START, ...list]) }), chainKm, preferences: [], mealContext: today, start: START });
  assert.deepEqual(untouched.stops.map(stop => stop.id), ["food", "park", "gallery"]);
});

test("arrival status: covers, unknown and a known conflict stay three separate answers", () => {
  const at = earliest => ({ earliest });
  const h = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  assert.deepEqual(arrivalStatus(dayStop("g", "museums", knownHours(["11:00", "18:00"])), at(h("17:10"))),
    { status: "covers", opens: null });
  assert.deepEqual(arrivalStatus(dayStop("u", "museums", unknownHours), at(h("23:00"))),
    { status: "unknown", opens: null }, "unknown hours are never closed and never open");
  assert.deepEqual(arrivalStatus(dayStop("e", "museums", knownHours(["10:00", "16:00"])), at(h("17:00"))),
    { status: "ended", opens: null });
  assert.deepEqual(arrivalStatus(dayStop("b", "bars", knownHours(["20:00", "24:00"])), at(h("17:00"))),
    { status: "opens_later", opens: "20:00" }, "three hours after the planned arrival is a conflict, not tempo");
  assert.deepEqual(arrivalStatus(dayStop("l", "food", knownHours(["12:30", "15:00"])), at(h("11:40"))),
    { status: "opens_later", opens: "12:30" }, "50 minutes is not absorbed as a slower pace: it is reported");
  assert.deepEqual(arrivalStatus(dayStop("w", "food", knownHours(["18:20", "23:00"])), at(h("17:55"))),
    { status: "wait", opens: "18:20" }, "a wait of at most 30 minutes is published with the opening time");
  const dinner = { ...dayStop("d", "food", knownHours(["17:00", "22:00"])), plannedMealDaypart: "evening" };
  assert.deepEqual(arrivalStatus(dinner, at(h("13:00"))), { status: "planned_later", opens: "17:00" },
    "the meal plan placed it in the evening, where a visit fits");
  const lunchPlannedForEvening = { ...dayStop("l", "food", knownHours(["12:00", "15:00"])), plannedMealDaypart: "evening" };
  assert.equal(arrivalStatus(lunchPlannedForEvening, at(h("09:00"))).status, "opens_later",
    "a planned daypart only resolves a window that fits inside it");
});

test("arrival order: a conflict no order removes is published on the stop, never hidden", () => {
  const park = dayStop("park", "green", knownHours(["06:00", "22:00"]), 50.0680, 19.9500);
  const bar = dayStop("bar", "bars", knownHours(["20:00", "24:00"]), 50.0690, 19.9510);
  // No order reaches a bar opening at 20:00 from a 17:00 start: it stays, reported.
  const result = orderDay([bar, park]);
  const reported = result.stops.find(stop => stop.id === "bar");
  assert.equal(result.stops.length, 2, "opening later never removes a stop");
  assert.deepEqual(reported.arrivalHours, { status: "opens_later", opens: "20:00" });
  assert.equal(result.stops.find(stop => stop.id === "park").arrivalHours, undefined,
    "a stop whose hours cover the visit carries nothing extra");
  // Opening at 17:50: after the park (planned 17:34) it is a 16-minute wait;
  // first (planned 17:03) it would be 47 minutes, more than a marked wait.
  const bistro = dayStop("bistro", "food", knownHours(["17:50", "23:00"]), 50.0690, 19.9510);
  const placed = orderDay([bistro, park]);
  assert.deepEqual(placed.stops.map(stop => stop.id), ["park", "bistro"], "a later placement is preferred");
  assert.deepEqual(placed.stops[1].arrivalHours, { status: "wait", opens: "17:50" });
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


// --- Composition level: the arrival filter wired through the whole engine ---
const { compose, record, rows } = require("./helpers/day-composition-fixtures");
// Tuesday 27 Oct 2026, 16:00Z = 17:00 in Stockholm, a day that starts today.
const atFive = { dayRhythm: "balanced", date: "2026-10-27", todayIsoDate: "2026-10-27",
  clock: () => new Date("2026-10-27T16:00:00Z") };

test("composed day at 17:00: a museum closing 17:20 is not a stop, the one open until 21:00 is", async () => {
  const records = [
    record("closing-museum", "museum", 1, { opening_hours: "Mo-Su 10:00-17:20" }),
    record("late-museum", "museum", 14, { opening_hours: "Mo-Su 10:00-21:00" }),
    ...rows("kitchen", "restaurant", 3, 4),
  ];
  const { stops } = await compose(records, ["culture", "food"], atFive);
  const ids = stops.map(stop => stop.id);
  assert.ok(!ids.includes("closing-museum"), `closes before a 30-minute visit can end: ${ids.join(",")}`);
  assert.ok(ids.includes("late-museum"), ids.join(","));
});

test("composed day at 17:00 without preferences: a gallery closing 17:20 is not a stop", async () => {
  const records = [
    record("closing-gallery", "gallery", 1, { opening_hours: "Mo-Su 11:00-17:20" }),
    record("kitchen", "restaurant", 3, { opening_hours: "Mo-Su 12:00-23:00" }),
    record("green", "park", 6, { opening_hours: "Mo-Su 06:00-22:00" }),
    record("market", "marketplace", 9),
  ];
  const { stops } = await compose(records, [], atFive);
  const ids = stops.map(stop => stop.id);
  assert.ok(ids.length >= 2, ids.join(","));
  assert.ok(!ids.includes("closing-gallery"), ids.join(","));
});

test("composed day at 17:00: a kitchen opening at 20:00 is published as opening later, with no arrival time", async () => {
  const records = [
    record("green", "park", 2, { opening_hours: "Mo-Su 06:00-22:00" }),
    record("late-kitchen", "restaurant", 4, { opening_hours: "Mo-Su 20:00-24:00" }),
  ];
  const { stops } = await compose(records, ["food", "green"], atFive);
  const kitchen = stops.find(stop => stop.id === "late-kitchen");
  assert.ok(kitchen, stops.map(stop => stop.id).join(","));
  assert.deepEqual(kitchen.arrival_hours, { status: "opens_later", opens: "20:00", basis: "planning_estimate" });
  assert.equal(stops.find(stop => stop.id === "green").arrival_hours, undefined);
});

// --- Anchoring to now: a source fact outranks a kind's typical daypart ------
// Three kitchens fit 17:00 by their kind; a café and a garden usually fit the
// morning and midday. Their own hours say they are open for hours yet.
const kitchens = rows("kitchen", "restaurant", 3, 2).map(entry => ({ ...entry, opening_hours: "Mo-Su 12:00-23:00" }));
const lateCafe = record("late-cafe", "cafe", 8, { opening_hours: "Mo-Su 08:00-20:00" });
const garden = record("garden", "park", 11, { opening_hours: "Mo-Su 07:00-21:00" });
const quietCafe = record("quiet-cafe", "cafe", 8);

test("composed day at 17:00: places whose own hours are open now are not trimmed for their usual daypart", async () => {
  const { stops } = await compose([...kitchens, lateCafe, garden], [], atFive);
  const ids = stops.map(stop => stop.id);
  assert.ok(ids.includes("late-cafe") && ids.includes("garden"), `kept beside the kitchens: ${ids.join(",")}`);
});

test("composed day at 17:00: a café with unknown hours keeps the usual-daypart trim, it is not assumed open", async () => {
  const { stops } = await compose([...kitchens, quietCafe], [], atFive);
  assert.ok(!stops.some(stop => stop.id === "quiet-cafe"), stops.map(stop => stop.id).join(","));
});

test("composed day at 17:00: a place kept for its open hours never causes a trim on its own", async () => {
  // One kitchen alone is too little to anchor the day to now; the open
  // garden must not make it enough and so trim the café with unknown hours.
  const { stops } = await compose([kitchens[0], garden, quietCafe], [], atFive);
  assert.ok(stops.some(stop => stop.id === "quiet-cafe"), stops.map(stop => stop.id).join(","));
});
