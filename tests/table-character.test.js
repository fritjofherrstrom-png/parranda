'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { osmTable, overtureTable, normalizeTable, tableRank } = require('../server/place-candidates/table-character');
const { selectPlannerRoleCandidates } = require('../server/planner/role-selector');
const { mapOsmElement } = require('../server/place-candidates/open-data-loader');

const at = (cuisine, timezone) => tableRank(osmTable({ cuisine }), timezone);

test('the food of a place is local there and nowhere else', () => {
  assert.equal(at('portuguese', 'Europe/Lisbon'), 0);
  assert.equal(at('portuguese', 'Europe/Stockholm'), 2);
  assert.equal(at('chinese', 'Europe/Lisbon'), 2, 'a noodle bar in Porto comes after a table that says nothing');
  assert.equal(at('regional;chinese', 'Europe/Lisbon'), 0);
  assert.equal(at('regional', 'Europe/Oslo'), 0);
  assert.equal(tableRank(overtureTable('swedish_restaurant'), 'Europe/Stockholm'), 0);
  assert.equal(tableRank(overtureTable('danish_restaurant'), 'Europe/Copenhagen'), 0);
});

test('an everyday format is local only where it is from', () => {
  assert.equal(at('pizza', 'Europe/Rome'), 0);
  assert.equal(at('pizza', 'Europe/Stockholm'), 3);
  assert.equal(at('burger;steak_house', 'Europe/Copenhagen'), 3);
  assert.equal(tableRank(osmTable({ amenity: 'fast_food' }), 'Europe/Paris'), 3);
  assert.equal(tableRank(overtureTable('chicken_restaurant'), 'Europe/Paris'), 3);
});

test('silence stays silence', () => {
  assert.equal(osmTable({ amenity: 'restaurant' }), null);
  assert.equal(overtureTable('restaurant'), null);
  assert.equal(tableRank(null, 'Europe/Paris'), 1);
  assert.equal(at('portuguese', null), 1);
  assert.equal(normalizeTable({ countries: ['<x>', 'PT'], regional: 'yes' }), null);
});

test('a meal is the local kitchen first, and the everyday format last even with better facts', () => {
  const place = (id, name, cuisine, extra = {}) => mapOsmElement({ type: 'node', id, lat: 55.7 + id / 1e5, lon: 13.19,
    tags: { name, amenity: 'restaurant', ...(cuisine ? { cuisine } : {}), ...extra } });
  const dataset = [
    place(1, 'Longhorn', 'steak_house', { website: 'https://longhorn.example/', opening_hours: 'Mo-Su 11:00-23:00' }),
    place(2, 'Stället', null), place(3, 'Krogen', 'swedish'), place(4, 'Nudlar', 'chinese'),
  ];
  const food = helpers => selectPlannerRoleCandidates({ key: 'x', timezone: 'Europe/Stockholm', center: { lat: 55.7, lng: 13.19 }, todayIsoDate: () => '2027-01-09',
    getCatalog: () => [] }, { preferences: ['food'], include_external_candidates: 1, limitPerRole: 6 }, {
    external_provider: { dataset }, curated_candidates: [], experimentalAdmitCandidate: () => ({ allowed: true }), ...helpers,
  }).roles.find(role => role.role === 'food_anchor').candidates.map(candidate => [candidate.label, candidate.table_rank]);
  assert.deepEqual(food({ placeTimezone: 'Europe/Stockholm' }), [['Krogen', 0], ['Stället', 1], ['Nudlar', 2], ['Longhorn', 3]]);
  // The context's zone may be a default city's: without the place's own trusted
  // zone no national kitchen is called local.
  assert.deepEqual(food({}).find(([name]) => name === 'Krogen'), ['Krogen', 1]);
});

test("a falafel stand with stated hours does not carry the dinner past a kitchen of the place", () => {
  const { selectAgnosticCandidateSet } = require("../server/planner/agnostic-candidate-set");
  const table = (id, tableRank, reservoirSpine) => ({ item: { id, kind: "restaurant", lat: 55.6, lng: 13, routeRoles: ["food_anchor"], coveredPreferences: ["food"], tableRank, reservoirSpine }, score: 5 });
  const spine = entry => selectAgnosticCandidateSet({ rankedCandidates: [entry], desiredCount: 1, requestedPreferences: ["food"] }).diagnostics.spine_role_count;
  assert.deepEqual([table("everyday", 3, true), table("stated", 2, true), table("local", 0, false), table("silent", 1, false)].map(spine), [0, 1, 1, 0]);
});

test("a kitchen is at home whatever name its time zone goes by, and kebab is at home in Turkey", () => {
  const { osmTable, tableRank } = require("../server/place-candidates/table-character");
  for (const [cuisine, zone] of [["indian", "Asia/Kolkata"], ["indian", "Asia/Calcutta"], ["ukrainian", "Europe/Kyiv"], ["vietnamese", "Asia/Ho_Chi_Minh"],
    ["argentinian", "America/Argentina/Buenos_Aires"], ["burger", "America/Indiana/Indianapolis"], ["kebab", "Europe/Istanbul"], ["friture", "Europe/Brussels"]]) {
    assert.equal(tableRank(osmTable({ cuisine }), zone), 0, `${cuisine} in ${zone}`);
  }
  assert.equal(tableRank(osmTable({ cuisine: "kebab" }), "Europe/Stockholm"), 3);
});
