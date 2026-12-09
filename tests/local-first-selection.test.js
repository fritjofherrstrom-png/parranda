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
