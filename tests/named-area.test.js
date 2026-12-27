"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { areaFirst, kmOutside, namedAreaOf } = require("../server/planner/named-area");
const { normalizeNominatimSpatialScope, sanitizeTrustedSpatialScope } = require("../server/place-candidates/spatial-scope");

// A quarter west of a river that runs from the north-west to the south-east:
// its box also holds the other bank.
const QUARTER = {
  addresstype: "quarter", boundingbox: ["41.880", "41.900", "12.455", "12.480"],
  geojson: { type: "Polygon", coordinates: [[[12.455, 41.880], [12.480, 41.880], [12.455, 41.900], [12.455, 41.880]]] },
};
const inside = { lat: 41.886, lng: 12.462 };
const otherBank = { lat: 41.897, lng: 12.477 };

test("an area is its drawn outline, not the box around it", () => {
  const scope = normalizeNominatimSpatialScope(QUARTER);
  const area = namedAreaOf(scope);
  assert.equal(kmOutside(area, inside), 0);
  assert.ok(kmOutside(area, otherBank) > 0.8, String(kmOutside(area, otherBank)));
  assert.equal(kmOutside(namedAreaOf({ ...scope, outline: undefined }), otherBank), 0, "without an outline the box has to do");
  assert.deepEqual(sanitizeTrustedSpatialScope(scope).outline, scope.outline, "it survives being stored");
  assert.equal(sanitizeTrustedSpatialScope({ ...scope, outline: [[["x", 1]]] }).outline, undefined);
});

test("a long outline is thinned and a whole city carries none", () => {
  const ring = Array.from({ length: 900 }, (_x, i) => [12.46 + 0.01 * Math.cos((i / 899) * 2 * Math.PI), 41.89 + 0.01 * Math.sin((i / 899) * 2 * Math.PI)]);
  const scope = normalizeNominatimSpatialScope({ ...QUARTER, geojson: { type: "MultiPolygon", coordinates: [[ring], [QUARTER.geojson.coordinates[0]]] } });
  assert.ok(scope.outline.flat().length <= 240);
  assert.equal(kmOutside(namedAreaOf(scope), { lat: 41.89, lng: 12.46 }), 0);
  const city = normalizeNominatimSpatialScope({ ...QUARTER, addresstype: "city", boundingbox: ["41.6", "42.1", "12.2", "12.8"] });
  assert.equal(city.outline, undefined);
  assert.equal(namedAreaOf(city), null);
});

test("a quarter known only as a point is what lies around it; a house or a region is no area", () => {
  const point = namedAreaOf({ kind: "district", bounds: { south: 48.8667, north: 48.9067, west: 2.3216, east: 2.3616 } });
  assert.equal(kmOutside(point, { lat: 48.888, lng: 2.3408 }), 0);
  assert.ok(kmOutside(point, { lat: 48.8661, lng: 2.3547 }) > 1);
  assert.equal(namedAreaOf({ kind: "unknown", bounds: { south: 59.3179, north: 59.318, west: 18.0846, east: 18.0847 } }), null);
  assert.equal(namedAreaOf({ kind: "region", bounds: { south: 41.88, north: 41.9, west: 12.45, east: 12.48 } }), null);
  assert.equal(namedAreaOf(null), null);
});

test("what lies in the area leads, but a world-known sight next door beats an unknown one", () => {
  const area = namedAreaOf(normalizeNominatimSpatialScope(QUARTER));
  const entry = (id, place, extra = {}) => ({ candidate: { id, ...place }, covered: true, ...extra });
  const near = { lat: 41.8925, lng: 12.4695 }; // a few hundred metres past the edge
  const ids = (rows, options) => areaFirst(rows, area, { covers: (row) => row.covered, isFallback: (row) => row.last === true, ...options }).map((row) => row.candidate.id);
  const sights = [entry("far-famous", otherBank, { significance_rank: 3 }), entry("next-door-famous", near, { significance_rank: 3 }),
    entry("known-inside", inside, { significance_rank: 2 }), entry("unknown-inside", inside), entry("adjacent", inside, { covered: false, significance_rank: 3 }), entry("chain", inside, { last: true })];
  assert.deepEqual(ids(sights, { sights: true }), ["known-inside", "next-door-famous", "unknown-inside", "far-famous", "adjacent", "chain"].filter(Boolean));
  assert.deepEqual(ids([entry("table-outside", near), entry("table-inside", inside)], {}), ["table-inside", "table-outside"]);
  assert.deepEqual(areaFirst(sights, null, { sights: true }), sights, "nothing named, nothing moved");
});
