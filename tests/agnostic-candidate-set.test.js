const test = require("node:test");
const assert = require("node:assert/strict");

const { selectAgnosticCandidateSet } = require("../server/planner/agnostic-candidate-set");
const { selectBalancedDay } = require("../server/planner/day-composition-policy");

function candidate(id, {
  lat,
  lng,
  role,
  covered = [],
  partial = [],
  spine = false,
  chain = false,
  localFeelRank = chain ? 2 : 0,
  confidence = "medium",
  operationalRank = 0,
  type = role,
} = {}) {
  return {
    id,
    name: id,
    lat,
    lng,
    role,
    routeRoles: role ? [role] : [],
    coveredPreferences: covered,
    partialPreferences: partial,
    reservoirSpine: spine,
    chain,
    localFeelRank,
    operationalViabilityRank: operationalRank,
    type,
    trust: { confidence, human_verified: false },
  };
}

function ranked(item, score = 10) {
  return { item, score };
}

test("urban set deepens requested interests instead of adding an unrequested daypart", () => {
  const center = { lat: 59.3293, lng: 18.0686 };
  const food = candidate("food", { ...center, role: "food_anchor", covered: ["food"], spine: true });
  const culture = candidate("culture", { lat: 59.331, lng: 18.067, role: "culture_stop", covered: ["culture"], spine: true });
  const view = candidate("view", { lat: 59.332, lng: 18.069, role: "scenic_anchor", covered: ["scenic"], spine: true });
  const duplicateFood = candidate("food-2", { lat: 59.3305, lng: 18.068, role: "food_anchor", covered: ["food"] });
  const coffee = candidate("coffee", { lat: 59.3285, lng: 18.0675, role: "coffee_fika_stop" });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(food), ranked(culture), ranked(view), ranked(duplicateFood, 30), ranked(coffee, 5)],
    desiredCount: 4,
    requestedPreferences: ["food", "culture", "scenic"],
    start: center,
    shape: "loop",
    targetKm: 6,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["culture", "food", "food-2", "view"]);
  assert.equal(result.diagnostics.exact_preference_count, 3);
  assert.equal(result.diagnostics.spine_role_count, 3);
  assert.equal(result.diagnostics.daypart_count, 2);
});

test("whole-day selection compares UI aliases with canonical candidate-spine intents", () => {
  const anchor = { lat: 59.3293, lng: 18.0686 };
  const food = candidate("food", {
    lat: 59.3353,
    lng: 18.0686,
    role: "food_anchor",
    covered: ["food"],
    spine: true,
    type: "restaurant",
  });
  const museum = candidate("museum", {
    lat: 59.332,
    lng: 18.0686,
    role: "culture_stop",
    covered: ["museums"],
    spine: true,
    type: "museum",
  });
  const view = candidate("view", {
    ...anchor,
    role: "scenic_anchor",
    covered: ["scenic"],
    spine: true,
    type: "viewpoint",
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(food), ranked(museum), ranked(view)],
    desiredCount: 2,
    requestedPreferences: ["food", "culture", "views"],
    start: anchor,
    shape: "loop",
    targetKm: 4,
    allowExpansion: true,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["food", "museum", "view"]);
  assert.deepEqual(result.diagnostics.covered_preferences, ["food", "museums", "scenic"]);
  assert.deepEqual(result.diagnostics.missing_preferences, []);
  assert.equal(result.diagnostics.repair_applied, true);
  assert.ok(result.diagnostics.repair_reasons.includes("adds_requested_coverage"));
});

test("nightlife and fika aliases retain canonical bars and coffee representatives", () => {
  const anchor = { lat: 50.0755, lng: 14.4378 };
  const museum = candidate("museum", {
    ...anchor,
    role: "culture_stop",
    covered: ["museums"],
    spine: true,
    type: "museum",
  });
  const coffee = candidate("coffee", {
    lat: 50.078,
    lng: 14.44,
    role: "coffee_fika_stop",
    covered: ["coffee"],
    spine: true,
    type: "cafe",
  });
  const bar = candidate("bar", {
    lat: 50.08,
    lng: 14.442,
    role: "evening_bar_option",
    covered: ["bars"],
    spine: true,
    type: "bar",
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(museum, 30), ranked(coffee, 5), ranked(bar, 4)],
    desiredCount: 2,
    requestedPreferences: ["fika", "nightlife"],
    start: anchor,
    shape: "loop",
    targetKm: 4,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["bar", "coffee"]);
  assert.deepEqual(result.diagnostics.covered_preferences, ["coffee", "bars"]);
  assert.deepEqual(result.diagnostics.missing_preferences, []);
});

test("local independent candidate beats a marginally closer chain without a city name rule", () => {
  const anchor = { lat: 48.8566, lng: 2.3522 };
  const spine = candidate("museum", { ...anchor, role: "culture_stop", covered: ["culture"], spine: true });
  const chain = candidate("chain-coffee", {
    lat: 48.857,
    lng: 2.3524,
    role: "coffee_fika_stop", covered: ["coffee"],
    chain: true,
  });
  const independent = candidate("independent-coffee", {
    lat: 48.859,
    lng: 2.354,
    role: "coffee_fika_stop", covered: ["coffee"],
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(spine), ranked(chain, 25), ranked(independent, 5)],
    desiredCount: 2,
    requestedPreferences: ["culture", "fika"],
    start: anchor,
    shape: "loop",
    targetKm: 4,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["independent-coffee", "museum"]);
  assert.equal(result.diagnostics.chain_count, 0);
});

test("regional sparse set accepts a farther candidate when it adds genuinely missing requested coverage", () => {
  const anchor = { lat: 55.556, lng: 14.35 };
  const localFood = candidate("local-food", { ...anchor, role: "food_anchor", covered: ["food"], spine: true });
  const nearbyFood = candidate("nearby-food", { lat: 55.558, lng: 14.351, role: "food_anchor", covered: ["food"] });
  const regionalMarket = candidate("regional-market", {
    lat: 55.61,
    lng: 14.29,
    role: "market_stop",
    covered: ["markets"],
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(localFood), ranked(nearbyFood, 40), ranked(regionalMarket, 3)],
    desiredCount: 2,
    requestedPreferences: ["food", "markets"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["local-food", "regional-market"]);
  assert.equal(result.diagnostics.exact_preference_count, 2);
  assert.equal(result.diagnostics.within_budget, false, "the distance remains visible rather than being disguised");
});

test("equally relevant support stays compact around a different urban anchor", () => {
  const anchor = { lat: 50.0755, lng: 14.4378 };
  const spine = candidate("bar", { ...anchor, role: "evening_bar_option", covered: ["bars"], spine: true });
  const nearPark = candidate("near-park", { lat: 50.078, lng: 14.439, role: "green_walk_stop", covered: ["green"] });
  const farPark = candidate("far-park", { lat: 50.14, lng: 14.52, role: "green_walk_stop", covered: ["green"] });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(spine), ranked(farPark, 50), ranked(nearPark, 2)],
    desiredCount: 2,
    requestedPreferences: ["bars", "green"],
    start: anchor,
    shape: "loop",
    targetKm: 4,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["bar", "near-park"]);
  assert.equal(result.diagnostics.within_budget, true);
});

// Straight-line metres north of the anchor.
const north = (anchor, metres) => ({ lat: anchor.lat + metres / 111195, lng: anchor.lng });

test("without a walking target, places decide between days that are all an easy walk", () => {
  const anchor = { lat: 55.6867, lng: 12.5701 };
  const food = candidate("food", { ...anchor, role: "food_anchor", covered: ["food"], spine: true });
  const corner = candidate("corner-museum", { ...north(anchor, 100), role: "culture_stop", covered: ["culture"] });
  const better = candidate("better-museum", { ...north(anchor, 700), role: "culture_stop", covered: ["culture"] });
  const far = candidate("far-museum", { ...north(anchor, 2600), role: "culture_stop", covered: ["culture"] });
  const choose = (entries) => selectAgnosticCandidateSet({
    rankedCandidates: entries, desiredCount: 2, requestedPreferences: ["food", "culture"], start: anchor, shape: "loop",
  }).selected.map((entry) => entry.id).sort();

  assert.deepEqual(choose([ranked(food), ranked(corner, 2), ranked(better, 5)]), ["better-museum", "food"],
    "700 m is still an easy walk: the higher-ranked place wins over the nearer one");
  assert.deepEqual(choose([ranked(food), ranked(corner, 2), ranked(far, 50)]), ["corner-museum", "food"],
    "past an easy walk, rank alone never stretches the day");
});

test("two stops at one address lose to the same day with a stop of its own", () => {
  const anchor = { lat: 40.7113, lng: -74.0066 };
  const hotelBar = candidate("hotel-bar", { ...anchor, role: "evening_bar_option", covered: ["bars"], spine: true });
  const hotelRestaurant = candidate("hotel-restaurant", { ...north(anchor, 10), role: "food_anchor", covered: ["food"] });
  const restaurant = candidate("restaurant", { ...north(anchor, 300), role: "food_anchor", covered: ["food"] });
  const select = (entries) => selectAgnosticCandidateSet({
    rankedCandidates: entries, desiredCount: 2, requestedPreferences: ["bars", "food"], start: anchor, shape: "loop" });

  const chosen = select([ranked(hotelBar), ranked(hotelRestaurant, 50), ranked(restaurant, 2)]);
  assert.deepEqual(chosen.selected.map((entry) => entry.id).sort(), ["hotel-bar", "restaurant"]);
  assert.equal(chosen.diagnostics.same_spot_pairs, 0);

  const only = select([ranked(hotelBar), ranked(hotelRestaurant)]);
  assert.equal(only.selected.length, 2, "a preference, not a filter: thin supply keeps both");
  assert.equal(only.diagnostics.same_spot_pairs, 1);
});

test("an equally covering day without two stops at one address wins over one more core role", () => {
  const anchor = { lat: 40.7113, lng: -74.0066 };
  const restaurant = (id, metres, spine = false) =>
    candidate(id, { ...north(anchor, metres), role: "food_anchor", covered: ["food"], spine });
  const bar = (id, metres, spine = false) =>
    candidate(id, { ...north(anchor, metres), role: "evening_bar_option", covered: ["bars"], spine });
  const pool = [ranked(restaurant("hotel-restaurant", 0, true)), ranked(bar("hotel-bar", 2, true)),
    ranked(restaurant("diner", 200)), ranked(bar("pub", 300))];
  const choose = (extra = {}, entries = pool) => selectBalancedDay({ rankedCandidates: entries, preferences: ["food", "nightlife"],
    selected: entries.slice(0, 2).map((entry) => entry.item), start: anchor, shape: "loop", ...extra }).map((entry) => entry.id).sort();

  const chosen = choose();
  assert.ok(!(chosen.includes("hotel-restaurant") && chosen.includes("hotel-bar")), `${chosen}`);
  assert.equal(chosen.length, 2);
  assert.deepEqual(choose({}, pool.slice(0, 2)), ["hotel-bar", "hotel-restaurant"], "nothing else: both stay");
  assert.deepEqual(choose({ pinnedIds: ["hotel-restaurant", "hotel-bar"] }), ["hotel-bar", "hotel-restaurant"], "kept places stay");
});

test("one address is accepted when only that pair serves an interest, even partly", () => {
  const anchor = { lat: 55.6, lng: 13 };
  const cafe = candidate("park-cafe", { ...anchor, role: "coffee_fika_stop", covered: ["coffee"], spine: true });
  const park = candidate("park", { ...north(anchor, 20), role: "scenic_anchor", partial: ["scenic"], spine: true });
  const diner = candidate("diner", { ...north(anchor, 200), role: "food_anchor", covered: ["food"], spine: true });
  const grill = candidate("grill", { ...north(anchor, 300), role: "food_anchor", covered: ["food"] });
  const entries = [cafe, park, diner, grill].map((item) => ranked(item));
  const chosen = selectBalancedDay({ rankedCandidates: entries, preferences: ["food", "fika", "views"],
    selected: [cafe, park, diner], start: anchor, shape: "loop" }).map((entry) => entry.id).sort();
  assert.deepEqual(chosen, ["diner", "park", "park-cafe"]);
});

test("near the visitor's own position a far repeat of an interest loses, a far only place does not", () => {
  const anchor = { lat: 51.5246, lng: -0.0794 };
  const view = (id, metres) => candidate(id, { ...north(anchor, metres), role: "scenic_anchor", covered: ["scenic"] });
  const museum = (id, metres) => candidate(id, { ...north(anchor, metres), role: "culture_stop", covered: ["culture"] });
  const choose = (items, extra = {}) => {
    const result = selectAgnosticCandidateSet({ rankedCandidates: items.map((item) => ranked(item)), desiredCount: 4,
      requestedPreferences: ["culture", "views"], start: anchor, shape: "loop", nearOrigin: true, ...extra });
    return { ids: result.selected.map((entry) => entry.id).sort(), repeats: result.diagnostics.far_repeat_count };
  };
  const [near, far] = [view("near-view", 400), view("far-view", 2300)];
  const museums = [museum("museum", 300), museum("house", 500), museum("hall", 600)];

  assert.deepEqual(choose([near, far, ...museums]).ids, ["hall", "house", "museum", "near-view"]);
  assert.deepEqual(choose([near, far, ...museums], { nearOrigin: false }).ids.filter((id) => id.endsWith("view")), ["far-view", "near-view"]);
  assert.ok(choose([far, ...museums]).ids.includes("far-view"), "the only view is worth the walk");
  assert.equal(choose([near, far, museums[0]]).ids.length, 3, "a preference, never a filter");
  assert.equal(choose([near, far, museums[0]]).repeats, 1);
  assert.equal(choose([near, far, museums[0]], { targetKm: 6 }).repeats, 0, "a chosen walking distance decides for itself");
  assert.equal(choose([near, far, museums[0]], { nearOrigin: false }).repeats, 0, "a typed place is not where the visitor stands");
});

test("skipping far museums never fills the day with a third restaurant", () => {
  const start = { lat: 55.6, lng: 13 };
  const items = [...[100, 400, 700, 1000].map((metres, index) =>
    candidate(`eat-${index}`, { ...north(start, metres), role: "food_anchor", covered: ["food"] })),
  ...[600, 1800, 2100].map((metres, index) =>
    candidate(`museum-${index}`, { ...north(start, metres), role: "culture_stop", covered: ["culture"] }))];
  const context = { rankedCandidates: items.map((item) => ranked(item)), start, shape: "loop", nearOrigin: true };
  const { selected } = selectAgnosticCandidateSet({ ...context, desiredCount: 5, requestedPreferences: ["food", "culture"] });
  const day = selectBalancedDay({ ...context, selected, preferences: ["food", "culture"] }).map((entry) => entry.id);
  assert.equal(day.length, 5);
  assert.equal(day.filter((id) => id.startsWith("eat")).length, 2, `${day}`);
});

test("leaving out far repeats never makes the walk longer", () => {
  const start = { lat: 55.6, lng: 13 };
  const at = (metresNorth, metresEast) => ({ lat: start.lat + metresNorth / 111195, lng: start.lng + metresEast / 62822 });
  const shops = [0, 90, 180].map((east, index) => candidate(`shop-${index}`, { ...at(1700, east), role: "vintage_second_hand_option", covered: ["second_hand"] }));
  const eats = [[1500, 0], [1400, 100], [0, 1400], [-1400, 0]].map(([n, e], index) => candidate(`eat-${index}`, { ...at(n, e), role: "food_anchor", covered: ["food"] }));
  const context = { rankedCandidates: [...shops, ...eats].map((item) => ranked(item)), start, shape: "loop" };
  const preferences = ["food", "second_hand"];
  for (const [label, choose] of [
    ["set", (nearOrigin) => selectAgnosticCandidateSet({ ...context, nearOrigin, desiredCount: 4, requestedPreferences: preferences }).selected],
    ["balanced day", (nearOrigin) => selectBalancedDay({ ...context, nearOrigin, selected: [...shops.slice(0, 2), ...eats.slice(0, 2)], preferences })],
  ]) {
    const walk = (selected) => selectAgnosticCandidateSet({ rankedCandidates: selected.map((item) => ranked(item)),
      desiredCount: 4, requestedPreferences: preferences, start, shape: "loop" }).diagnostics.estimated_km;
    const [own, typed] = [choose(true), choose(false)];
    assert.ok(walk(own) <= walk(typed), `${label}: ${walk(own)} km for ${own.map((item) => item.id)}, ${walk(typed)} km for ${typed.map((item) => item.id)}`);
  }
});

test("avoiding two stops at one address costs neither the chosen walk nor a third restaurant", () => {
  const start = { lat: 55.6, lng: 13 };
  const eat = (id, metres) => candidate(id, { ...north(start, metres), role: "food_anchor", covered: ["food"] });
  const choose = (items, preferences, selected, extra = {}) => selectBalancedDay({ rankedCandidates: items.map((item) => ranked(item)),
    selected: items.slice(0, selected), preferences, start, shape: "loop", ...extra });

  const bar = (id, metres) => candidate(id, { ...north(start, metres), role: "evening_bar_option", covered: ["bars"] });
  const day = choose([eat("diner", 0), bar("diner-bar", 10), bar("pub", 900), eat("grill", 1000)], ["food", "nightlife"], 3, { targetKm: 2 });
  assert.equal(selectAgnosticCandidateSet({ rankedCandidates: day.map((item) => ranked(item)), desiredCount: 3,
    requestedPreferences: ["food", "nightlife"], start, shape: "loop", targetKm: 2 }).diagnostics.within_budget, true, `${day.map((item) => item.id)}`);

  const museum = (id, metres) => candidate(id, { ...north(start, metres), role: "culture_stop", covered: ["museums"] });
  const mixed = choose([eat("eat-0", 0), eat("eat-1", 500), museum("museum-0", 250), museum("museum-1", 290), eat("eat-2", -80)], ["food", "culture"], 4);
  assert.equal(mixed.filter((item) => item.id.startsWith("eat")).length, 2, `${mixed.map((item) => item.id)}`);
});

test("selection is deterministic across candidate input order and never mutates inputs", () => {
  const anchor = { lat: 41.9028, lng: 12.4964 };
  const entries = [
    ranked(candidate("a", { ...anchor, role: "food_anchor", covered: ["food"], spine: true })),
    ranked(candidate("b", { lat: 41.904, lng: 12.497, role: "culture_stop" })),
    ranked(candidate("c", { lat: 41.905, lng: 12.498, role: "culture_stop" })),
  ];
  const before = structuredClone(entries);
  const first = selectAgnosticCandidateSet({
    rankedCandidates: entries,
    desiredCount: 2,
    requestedPreferences: ["food"],
    start: anchor,
    targetKm: 4,
  });
  const second = selectAgnosticCandidateSet({
    rankedCandidates: [...entries].reverse(),
    desiredCount: 2,
    requestedPreferences: ["food"],
    start: anchor,
    targetKm: 4,
  });

  assert.deepEqual(first.selected.map((entry) => entry.id).sort(), second.selected.map((entry) => entry.id).sort());
  assert.deepEqual(entries, before);
});

test("a requested preference keeps a representative inside the bounded evaluation pool", () => {
  const anchor = { lat: 52.52, lng: 13.405 };
  const food = Array.from({ length: 12 }, (_, index) =>
    ranked(
      candidate(`food-${index}`, {
        lat: anchor.lat + index * 0.0002,
        lng: anchor.lng,
        role: "food_anchor",
        covered: ["food"],
        type: "restaurant",
      }),
      100 - index,
    ),
  );
  const view = ranked(
    candidate("view", {
      lat: anchor.lat + 0.002,
      lng: anchor.lng + 0.002,
      role: "scenic_anchor",
      covered: ["scenic"],
      type: "viewpoint",
    }),
    1,
  );

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [...food, view],
    desiredCount: 4,
    requestedPreferences: ["food", "scenic"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
  });

  assert.ok(result.selected.some((entry) => entry.id === "view"));
  assert.deepEqual(result.diagnostics.covered_preferences, ["food", "scenic"]);
  assert.deepEqual(result.diagnostics.missing_preferences, []);
});

test("walking target is a fit band, so equally useful days do not collapse to the shortest set", () => {
  const anchor = { lat: 59.3293, lng: 18.0686 };
  const food = candidate("food", {
    ...anchor,
    role: "food_anchor",
    covered: ["food"],
    spine: true,
    type: "restaurant",
  });
  const scenic = candidate("scenic", {
    lat: 59.337,
    lng: 18.0686,
    role: "scenic_anchor",
    covered: ["scenic"],
    spine: true,
    type: "viewpoint",
  });
  const nearCulture = candidate("near-culture", {
    lat: 59.332,
    lng: 18.0705,
    role: "culture_stop",
    covered: ["culture"],
    type: "museum",
  });
  const fullerCulture = candidate("fuller-culture", {
    lat: 59.3293,
    lng: 18.092,
    role: "culture_stop",
    covered: ["culture"],
    type: "museum",
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(food), ranked(scenic), ranked(nearCulture, 50), ranked(fullerCulture, 5)],
    desiredCount: 3,
    requestedPreferences: ["food", "culture", "scenic"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
  });

  assert.ok(result.selected.some((entry) => entry.id === "fuller-culture"));
  assert.ok(!result.selected.some((entry) => entry.id === "near-culture"));
  assert.equal(result.diagnostics.within_target_band, true);
  assert.ok(result.diagnostics.estimated_km >= result.diagnostics.target_floor_km);
});

test("an equally useful independent family beats a duplicate family with a higher individual score", () => {
  const anchor = { lat: 50.0755, lng: 14.4378 };
  const food = candidate("food", {
    ...anchor,
    role: "food_anchor",
    covered: ["food"],
    spine: true,
    type: "restaurant",
  });
  const museum = candidate("museum", {
    lat: 50.078,
    lng: 14.439,
    role: "culture_stop",
    covered: ["culture"],
    type: "museum",
  });
  const duplicateMuseum = candidate("museum-2", {
    lat: 50.079,
    lng: 14.44,
    role: "culture_stop",
    covered: ["culture"],
    type: "museum",
  });
  const gallery = candidate("gallery", {
    lat: 50.079,
    lng: 14.44,
    role: "culture_stop",
    covered: ["culture"],
    type: "gallery",
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(food), ranked(museum), ranked(duplicateMuseum, 50), ranked(gallery, 5)],
    desiredCount: 3,
    requestedPreferences: ["food", "culture"],
    start: anchor,
    targetKm: 4,
  });

  assert.ok(result.selected.some((entry) => entry.id === "gallery"));
  assert.ok(!result.selected.some((entry) => entry.id === "museum-2"));
  assert.equal(result.diagnostics.duplicate_family_count, 0);
});

test("day-value repair adds a distinct useful stop when the fixed set under-fills the walking band", () => {
  const anchor = { lat: 48.8566, lng: 2.3522 };
  const food = candidate("food", {
    ...anchor,
    role: "food_anchor",
    covered: ["food"],
    spine: true,
    type: "restaurant",
  });
  const culture = candidate("culture", {
    lat: 48.861,
    lng: 2.353,
    role: "culture_stop",
    covered: ["culture"],
    spine: true,
    type: "museum",
  });
  const view = candidate("view", {
    lat: 48.858,
    lng: 2.361,
    role: "scenic_anchor",
    covered: ["scenic"],
    spine: true,
    type: "viewpoint",
  });
  const independentCoffee = candidate("coffee", {
    lat: 48.8536,
    lng: 2.3522,
    role: "coffee_fika_stop",
    type: "cafe",
    partial: ["food"],
  });

  const result = selectAgnosticCandidateSet({
    rankedCandidates: [ranked(food), ranked(culture), ranked(view), ranked(independentCoffee, 4)],
    desiredCount: 3,
    requestedPreferences: ["food", "culture", "scenic"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
    allowExpansion: true,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["coffee", "culture", "food", "view"]);
  assert.equal(result.diagnostics.repair_applied, true);
  assert.equal(result.diagnostics.base_candidate_count, 3);
  assert.equal(result.diagnostics.selected_candidate_count, 4);
  assert.ok(result.diagnostics.repair_reasons.includes("adds_daypart"));
  assert.ok(result.diagnostics.repair_reasons.includes("uses_walking_target"));
  assert.equal(result.diagnostics.within_budget, true);
});

test("day-value repair does not add an over-budget candidate", () => {
  const anchor = { lat: 41.9028, lng: 12.4964 };
  const entries = [
    ranked(candidate("food", { ...anchor, role: "food_anchor", covered: ["food"], spine: true, type: "restaurant" })),
    ranked(candidate("culture", { lat: 41.906, lng: 12.498, role: "culture_stop", covered: ["culture"], spine: true, type: "museum" })),
    ranked(candidate("view", { lat: 41.904, lng: 12.502, role: "scenic_anchor", covered: ["scenic"], spine: true, type: "viewpoint" })),
    ranked(candidate("far-coffee", { lat: 42.03, lng: 12.62, role: "coffee_fika_stop", type: "cafe" }), 50),
  ];

  const result = selectAgnosticCandidateSet({
    rankedCandidates: entries,
    desiredCount: 3,
    requestedPreferences: ["food", "culture", "scenic"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
    allowExpansion: true,
  });

  assert.equal(result.selected.length, 3);
  assert.equal(result.diagnostics.repair_applied, false);
  assert.ok(!result.selected.some((entry) => entry.id === "far-coffee"));
});

test("day-value repair may add one independent second hit for a requested preference", () => {
  const anchor = { lat: 59.3293, lng: 18.0686 };
  const entries = [
    ranked(candidate("food", { ...anchor, role: "food_anchor", covered: ["food"], spine: true, type: "restaurant" })),
    ranked(candidate("culture", { lat: 59.333, lng: 18.069, role: "culture_stop", covered: ["culture"], spine: true, type: "museum" })),
    ranked(candidate("view", { lat: 59.33, lng: 18.078, role: "scenic_anchor", covered: ["scenic"], spine: true, type: "viewpoint" })),
    ranked(candidate("independent-museum", { lat: 59.3243, lng: 18.0686, role: "culture_stop", covered: ["culture"], type: "museum" }), 5),
  ];

  const result = selectAgnosticCandidateSet({
    rankedCandidates: entries,
    desiredCount: 3,
    requestedPreferences: ["food", "culture", "scenic"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
    allowExpansion: true,
  });

  assert.equal(result.selected.length, 4);
  assert.ok(result.selected.some((entry) => entry.id === "independent-museum"));
  assert.ok(result.diagnostics.repair_reasons.includes("adds_requested_depth"));
  assert.ok(result.diagnostics.repair_reasons.includes("uses_walking_target"));
  assert.equal(result.diagnostics.chain_count, 0);
});

test("day-value repair will not stretch a day with chain or duplicate filler", () => {
  const anchor = { lat: 52.52, lng: 13.405 };
  const entries = [
    ranked(candidate("food", { ...anchor, role: "food_anchor", covered: ["food"], spine: true, type: "restaurant" })),
    ranked(candidate("culture", { lat: 52.524, lng: 13.406, role: "culture_stop", covered: ["culture"], spine: true, type: "museum" })),
    ranked(candidate("view", { lat: 52.521, lng: 13.414, role: "scenic_anchor", covered: ["scenic"], spine: true, type: "viewpoint" })),
    ranked(candidate("chain-food", { lat: 52.508, lng: 13.42, role: "food_anchor", chain: true, type: "restaurant" }), 40),
    ranked(candidate("duplicate-museum", { lat: 52.507, lng: 13.419, role: "culture_stop", type: "museum" }), 30),
  ];

  const result = selectAgnosticCandidateSet({
    rankedCandidates: entries,
    desiredCount: 3,
    requestedPreferences: ["food", "culture", "scenic"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
    allowExpansion: true,
  });

  assert.equal(result.selected.length, 3);
  assert.equal(result.diagnostics.repair_applied, false);
  assert.equal(result.diagnostics.chain_count, 0);
  assert.equal(result.diagnostics.duplicate_family_count, 0);
});

test("day-value repair cannot turn a coherent base into a backtracking daypart route", () => {
  const anchor = { lat: 59.3293, lng: 18.0686 };
  const entries = [
    ranked(candidate("view", { ...anchor, role: "scenic_anchor", covered: ["scenic"], spine: true, type: "viewpoint" })),
    ranked(candidate("food", { lat: anchor.lat, lng: anchor.lng + 0.01, role: "food_anchor", covered: ["food"], spine: true, type: "restaurant" })),
    ranked(candidate("bar", { lat: anchor.lat, lng: anchor.lng + 0.02, role: "evening_bar_option", covered: ["bars"], spine: true, type: "bar" })),
    ranked(candidate("backtracking-coffee", { lat: anchor.lat, lng: anchor.lng + 0.019, role: "coffee_fika_stop", type: "cafe" }), 5),
  ];

  const result = selectAgnosticCandidateSet({
    rankedCandidates: entries,
    desiredCount: 3,
    requestedPreferences: ["scenic", "food", "bars"],
    start: anchor,
    shape: "loop",
    targetKm: 6,
    allowExpansion: true,
  });

  assert.deepEqual(result.selected.map((entry) => entry.id).sort(), ["bar", "food", "view"]);
  assert.equal(result.diagnostics.repair_applied, false);
  assert.equal(result.diagnostics.daypart_walkable, true);
});

test("the sight everybody comes for is not traded for several lesser ones", () => {
  const place = (id, type, dLat, dLng, languages = 0) => ({ score: 10, item: { ...candidate(id, { lat: 55.6 + dLat, lng: 13 + dLng }), type, coveredPreferences: type === "restaurant" ? ["food"] : ["museums"],
    ...(languages ? { significance: { languages, source: "wikipedia" } } : {}) } });
  const pool = [place("table", "restaurant", 0, 0), place("castle", "castle", 0.003, 0, 29), place("palace", "palace", 0, 0.004, 33), place("shrine", "temple", 0.003, 0.004, 27),
    place("temple", "temple", -0.009, 0.002, 78), place("plain", "museum", 0.001, 0.001)];
  const { selected } = selectAgnosticCandidateSet({ rankedCandidates: pool, desiredCount: 4, requestedPreferences: ["culture", "food"], start: { lat: 55.6, lng: 13 } });
  assert.ok(selected.some(item => item.id === "temple"), selected.map(item => item.id).join());
  assert.ok(selected.some(item => item.id === "table"));
});

test("a three-stop evening does not walk an extra kilometre for one more of the same", () => {
  const place = (id, dLat, dLng, covered, partial = []) => ({ score: 10, item: { ...candidate(id, { lat: 55.6 + dLat, lng: 13 + dLng, role: covered[0] === "food" ? "food_anchor" : partial.length ? "scenic_anchor" : "culture_stop", covered, partial }) } });
  const pool = [place("table", 0, 0, ["food"]), place("hall", 0.003, 0.002, ["museums"]), place("garden", 0.002, 0.004, [], ["scenic"]),
    place("statue", 0.018, 0.02, ["museums"], ["scenic"]), place("opera", 0.012, 0.024, ["museums"])];
  const { selected } = selectAgnosticCandidateSet({ rankedCandidates: pool, desiredCount: 3, requestedPreferences: ["food", "culture", "views"], start: { lat: 55.6, lng: 13 } });
  assert.deepEqual(selected.map(item => item.id).sort(), ["garden", "hall", "table"]);
});

test("not even a world sight turns a three-stop evening into a hike, and a full day still goes there", () => {
  const place = (id, dLat, dLng, covered, partial, languages) => ({ score: 10, item: { ...candidate(id, { lat: 55.6 + dLat, lng: 13 + dLng, role: covered[0] === "food" ? "food_anchor" : partial.length ? "scenic_anchor" : "culture_stop", covered, partial }),
    ...(languages ? { significance: { languages, source: "wikipedia" } } : {}) } });
  const pool = [place("table", 0, 0, ["food"], []), place("hall", 0.004, 0.003, ["museums"], [], 21), place("garden", 0.003, 0.006, [], ["scenic"], 39),
    place("statue", 0.02, 0.018, ["museums"], ["scenic"], 82), place("museum", 0.006, 0.001, ["museums"], []), place("bar", 0.002, 0.004, ["food"], [])];
  const pick = desiredCount => selectAgnosticCandidateSet({ rankedCandidates: pool, desiredCount, requestedPreferences: ["food", "culture", "views"], start: { lat: 55.6, lng: 13 } }).selected.map(item => item.id);
  assert.deepEqual(pick(3).filter(id => !["table", "bar"].includes(id)).sort(), ["garden", "hall"]);
  assert.ok(pick(5).includes("statue"));
});
