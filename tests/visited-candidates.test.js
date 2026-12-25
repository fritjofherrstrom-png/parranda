'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVisitedCandidateIds, preferringUnvisited } = require('../server/planner/visited-candidates');
const { compose, record, rows } = require('./helpers/day-composition-fixtures');

const ids = records => records.map(r => r.id);

test('a second day leaves out places already planned, unless too few of their kind are left', async () => {
  const museums = rows('museum', 'museum', 6);
  const loader = async () => Object.assign([...museums, record('only-table', 'restaurant', 7)], { loader_status: 'ok' });
  const kept = await preferringUnvisited(loader, ['museum-0', 'museum-1', 'only-table'])();
  assert.deepEqual(ids(kept), ['museum-2', 'museum-3', 'museum-4', 'museum-5', 'only-table']);
  assert.equal(kept.loader_status, 'ok');
  assert.equal((await preferringUnvisited(loader, ['museum-0', 'museum-1', 'museum-2'])()).length, 4, 'three others match the three already seen');
  assert.equal((await preferringUnvisited(loader, ['museum-0', 'museum-1', 'museum-2', 'museum-3'])()).length, 7, 'two others do not replace four');
  assert.equal(preferringUnvisited(loader, []), loader);
});

test('two days in the same place share nothing they need not share', async () => {
  const records = [...rows('museum', 'museum', 9), ...rows('table', 'restaurant', 6, 2), ...rows('park', 'park', 2, 5)];
  const first = await compose(records, ['culture', 'food'], { dayRhythm: 'balanced' });
  const load = preferringUnvisited(async () => structuredClone(records), ids(first.stops));
  const second = await compose(records, ['culture', 'food'], { dayRhythm: 'balanced', openDataLoader: load });
  assert.equal(second.stops.length, first.stops.length);
  assert.deepEqual(ids(second.stops).filter(id => ids(first.stops).includes(id)), []);
});

test('one place from two sources is one place: seen once is seen, and it is no other place to go', async () => {
  const at = (id, index, extra) => record(id, 'museum', index, { name: `Museum ${index}`, ...extra });
  const wiki = index => ({ sources: [{ provider: 'wikidata', family: 'open_knowledge', tier: 'inferred', url: `https://www.wikidata.org/wiki/Q${index + 1}` }] });
  const osm = index => ({ sources: [{ provider: 'osm', family: 'map', tier: 'inferred', url: `https://www.openstreetmap.org/node/${index}` }, ...wiki(index).sources] });
  const twins = count => Array.from({ length: count }, (_, i) => [at(`osm-node-${i}`, i, osm(i)), at(`wikidata-Q${i + 1}`, i, { ...wiki(i), name: `Musée ${i}` })]).flat();
  const seen = ['osm-node-0', 'osm-node-1', 'osm-node-2'];
  assert.deepEqual(ids(await preferringUnvisited(async () => twins(3), seen)()), ids(twins(3)), 'their own twins are no other museums');
  assert.deepEqual(ids(await preferringUnvisited(async () => twins(7), seen)()), ids(twins(7).slice(6)), 'the twins leave with them');
  const closed = Array.from({ length: 4 }, (_, i) => at(`shut-${i}`, i + 5, { operational_status: 'inactive' }));
  assert.equal((await preferringUnvisited(async () => [...twins(3), ...closed], seen)()).length, 10, 'closed museums are no choice');
});

test('a place seen from the city catalog is not offered again from the map', async () => {
  const catalog = { id: 'bunkers', label: 'Bunkers del Carmel', type: 'museum', lat: 55.6, lng: 13 };
  const twin = record('osm-node-9', 'museum', 0, { name: 'Búnkers del Carmel' });
  const kept = await preferringUnvisited(async () => [twin, ...rows('museum', 'museum', 6, 5)], ['bunkers'], [], [catalog])();
  assert.ok(!ids(kept).includes('osm-node-9'));
});

test("a city's only castle gives way to its other sights, and to nothing where there are few", async () => {
  const castle = record('osm-castle', 'castle', 0);
  const sights = count => ['church', 'monument', 'square', 'temple'].slice(0, count).map((type, at) => record(`osm-${type}`, type, at + 1));
  assert.ok(!ids(await preferringUnvisited(async () => [castle, ...sights(4)], ['osm-castle'])()).includes('osm-castle'));
  assert.ok(ids(await preferringUnvisited(async () => [castle, ...sights(3)], ['osm-castle'])()).includes('osm-castle'));
});

test('a place the reader asks for stays, also when another day has it under another id', async () => {
  const others = rows('museum', 'museum', 6, 5);
  const mine = record('osm-way-1', 'museum', 0, { name: 'Museo del Prado' }), twin = record('overture-prado', 'museum', 0, { name: 'Museo del Prado', sources: [] });
  const loader = async () => [mine, twin, ...others];
  assert.ok(ids(await preferringUnvisited(loader, ['overture-prado'], ['osm-way-1'])()).includes('osm-way-1'));
  assert.ok(!ids(await preferringUnvisited(loader, ['overture-prado'])()).includes('osm-way-1'));
});

test('only ids are read, and only so many', () => {
  assert.deepEqual(parseVisitedCandidateIds(['a-1', 'a-1', '<b>', 4, null]), ['a-1']);
  assert.equal(parseVisitedCandidateIds(Array.from({ length: 500 }, (_, i) => `p-${i}`)).length, 120);
  assert.deepEqual(parseVisitedCandidateIds('a-1'), []);
});
