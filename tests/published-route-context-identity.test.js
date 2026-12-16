'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
// RED uses the current identity projection (no reconciliation yet), not a mock result.
const { reconcilePublishedRouteContext: reconcile } = require('../server/planner/published-route-context-identity');
// Minimal synthetic regression based ONLY on the documented public source fields.
const route = { id: 'osm-way-396133930', label: 'Gotlands konstmuseum', wikidata_id: 'Q10507692', lat: 57.63942415, lng: 18.293629550000002 };
const alias = { id: 'wikidata-Q10507692', name: 'Gotland art museum', lat: 57.63943418, lng: 18.29359432, commitment_eligible: false };
const structure = (...stops) => ({ provenance: 'agnostic_anchor', area_count: 1, district_day: { areas: [{ stop_ids: stops.map(s => s?.id), stops }] } });
const published = (...stops) => ({ days: [{ primary_route: { main_stops: stops } }] });
const row = (value) => value.district_day.areas[0].stops[0];
test('proven museum alias is metadata-linked; unchanged frontend keeps the co-located independent venue', async () => {
  const venue = { id: 'osm-node-777', name: 'Independent courtyard cafe', lat: alias.lat, lng: alias.lng };
  const original = structure(alias, venue), before = structuredClone(original), result = published(route);
  const output = reconcile(original, result);
  assert.equal(row(output).candidate_id, route.id);
  assert.deepEqual(row(output), { ...alias, candidate_id: route.id });
  assert.deepEqual(original, before);
  assert.deepEqual(result, published(route));
  assert.equal(output.district_day.areas[0].stops[1], venue);
  const { buildRouteContextSuggestions } = await import('../frontend/src/lib/route-context-view.mjs');
  assert.deepEqual(buildRouteContextSuggestions([route], output.district_day.areas).map(s => s.id), [venue.id]);
  const { budget } = require('../server/planner/published-day-fields');
  const restored = JSON.parse(JSON.stringify(budget({ publicSourceUrls: new Set() }).copy('Candidate', row(output))));
  assert.deepEqual(restored, row(output));
});
test('exact server-owned shared identity also links without inventing Q evidence', () => {
  const item = { ...alias, id: 'source-alias', place_id: route.id };
  assert.equal(row(reconcile(structure(item), published({ ...route, wikidata_id: undefined }))).candidate_id, route.id);
});
const attribution = (...urls) => ({ attribution: urls.map(url => ({ provider_id: 'wikidata', source_family: 'open_knowledge', url })) });
test('attributed server source identity links without media hydration', () => {
  const stop = { ...route, wikidata_id: undefined, provenance: attribution('https://www.wikidata.org/wiki/Q10507692') };
  assert.equal(row(reconcile(structure(alias), published(stop))).candidate_id, route.id);
});
test('conflicting attributed source Qids refuse linkage, even with an explicit Q match', () => {
  for (const urls of [['https://www.wikidata.org/wiki/Q99'], ['https://www.wikidata.org/wiki/Q10507692', 'https://www.wikidata.org/wiki/Q99']]) {
    const input = structure(alias);
    assert.equal(reconcile(input, published({ ...route, provenance: attribution(...urls) })), input);
  }
});
for (const url of ['https://www.wikidata.org.evil.test/wiki/Q10507692', 'https://www.wikidata.org@evil.test/wiki/Q10507692', 'https://evil.test/wiki/Q10507692', 'https://www.wikidata.org/wiki/Q0', 'https://www.wikidata.org/wiki/Q010507692']) test('unrecognized source attribution cannot attest identity: ' + url, () => {
  const input = structure(alias);
  assert.equal(reconcile(input, published({ ...route, wikidata_id: undefined, provenance: attribution(url) })), input);
});
const negatives = [
  ['conflicting Q fields', { ...alias, wikidata_id: 'Q99' }, route],
  ['conflicting route Q fields', alias, { ...route, place_id: 'wikidata-Q99' }],
  ['conflicting candidate identity', { ...alias, candidate_id: 'already-another-entity' }, route],
  ['malformed explicit Q', { ...alias, wikidata_id: 'Q0' }, route],
  ['unanchored Q syntax', { ...alias, id: 'prefix-wikidata-Q10507692' }, route],
  ['Q leading zero', { ...alias, id: 'wikidata-Q010507692' }, route],
  ['same name and coords alone', { ...alias, id: 'other', name: route.label }, { ...route, wikidata_id: undefined }],
  ['co-located unrelated institution', { ...alias, id: 'wikidata-Q20751277' }, route],
  ['far shared Q', { ...alias, lat: 58 }, route],
  ['conflicting Q despite exact id', { ...alias, place_id: route.id, wikidata_id: 'Q99' }, route],
  ['conflicting OSM source identity', { ...alias, place_id: 'osm-way-999' }, route],
  ['conflicting route OSM ids', alias, { ...route, place_id: 'osm-node-222' }],
  ['conflicting candidate OSM ids against a Wikidata route', { ...alias, id: 'osm-way-111', place_id: 'osm-node-222', wikidata_id: route.wikidata_id }, { ...route, id: 'wikidata-Q10507692' }],
];
for (const value of [NaN, Infinity, -Infinity, null, undefined, '57.64', 91]) negatives.push(['invalid latitude ' + String(value), { ...alias, lat: value }, route]);
for (const value of [NaN, Infinity, null, '18.29', 181]) negatives.push(['invalid longitude ' + String(value), { ...alias, lng: value }, route]);
negatives.push(['invalid route geography', alias, { ...route, lng: Infinity }]);
for (const [name, candidate, stop] of negatives) test('refuses ' + name, () => {
  const input = structure(candidate);
  assert.deepEqual(reconcile(input, published(stop)), input);
});
test('several matching distinct published route identities are ambiguous', () => {
  const input = structure(alias);
  assert.deepEqual(reconcile(input, published(route, { ...route, id: 'osm-node-222' })), input);
});
test('empty/manual-empty route never links, and unrelated/malformed structures survive', () => {
  for (const result of [{}, published(), { days: [{ manual_empty_day: true, primary_route: { main_stops: [] } }] }]) {
    const input = structure(alias); assert.equal(reconcile(input, result), input);
  }
  for (const input of [null, {}, { district_day: {} }, structure(null)]) assert.deepEqual(reconcile(input, published(route)), input);
});
