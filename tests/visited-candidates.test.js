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
  assert.equal((await preferringUnvisited(loader, ['museum-0', 'museum-1', 'museum-2'])()).length, 7, 'three others are not a choice');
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

test('only ids are read, and only so many', () => {
  assert.deepEqual(parseVisitedCandidateIds(['a-1', 'a-1', '<b>', 4, null]), ['a-1']);
  assert.equal(parseVisitedCandidateIds(Array.from({ length: 500 }, (_, i) => `p-${i}`)).length, 120);
  assert.deepEqual(parseVisitedCandidateIds('a-1'), []);
});
