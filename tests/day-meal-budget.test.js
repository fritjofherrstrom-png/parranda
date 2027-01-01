'use strict';
// A day never holds more meals than a person eats: a breakfast or a coffee, a
// lunch and a dinner. Found 1 Jan 2027: the map refused every question about a
// small old town, only a place directory answered, and the day became five
// restaurants in a row inside 400 m. All places here are invented.
const assert = require('node:assert/strict');
const test = require('node:test');
const { anchor, record, rows, compose } = require('./helpers/day-composition-fixtures');
const { isHotFood } = require('../server/planner/mealtimes');

const DEFAULT = ['food', 'culture', 'views'];
// Ten in the morning, the usual start: `date` in the helper is a later day.
const tables = stops => stops.filter(isHotFood);
const cafes = stops => stops.filter(stop => ['cafe', 'bakery'].includes(stop.type));
const show = stops => stops.map(stop => `${stop.type}:${stop.id}`).join(' → ') || '(no day)';

// What a place directory alone knows about a small old town: one source each,
// most of it somewhere to eat, and a beach too far away to walk to.
function directoryRow(id, type, north, east = 0) {
  return { id, name: id, type, lat: anchor.lat + north / 111320, lng: anchor.lng + east / (111320 * Math.cos(anchor.lat * Math.PI / 180)), tags: [],
    sources: [{ provider: 'overture', family: 'open_directory', tier: 'inferred', url: 'https://overturemaps.org/' }] };
}
const TABLES = [['r1', 30], ['r2', 100], ['r3', 130, 20], ['r4', 180, -20], ['r5', 250], ['r6', 270, 40], ['r7', 3490], ['r8', 4160]];
const oldTown = ({ coffee = true } = {}) => [
  ...TABLES.map(([id, north, east]) => directoryRow(id, 'restaurant', north, east)),
  ...(coffee ? [directoryRow('c1', 'cafe', 90, 30), directoryRow('c2', 'cafe', 150, -30), directoryRow('c3', 'cafe', 4290)] : []),
  directoryRow('b1', 'bar', 230), directoryRow('b2', 'bar', 4400),
  directoryRow('beach', 'beach', 4440),
];

for (const dayRhythm of ['calm', 'balanced', 'full', 'free']) {
  test(`only places to eat (${dayRhythm}): a coffee, a lunch and a dinner, not a row of restaurants`, async () => {
    const day = await compose(oldTown(), DEFAULT, { dayRhythm });
    assert.equal(tables(day.stops).length, 2, show(day.stops));
    assert.equal(cafes(day.stops).length, 1, show(day.stops));
    assert.equal(day.stops.length, 3, 'a shorter honest day, never a filled one');
    assert.ok(day.stops.every(stop => stop.provisional === true), 'the lower trust stays on every stop');
  });
}

test('without a café the day is the lunch and the dinner', async () => {
  const day = await compose(oldTown({ coffee: false }), DEFAULT, { dayRhythm: 'balanced' });
  assert.equal(day.stops.length, 2, show(day.stops));
  assert.equal(tables(day.stops).length, 2, show(day.stops));
});

test('the café comes before the table it is the breakfast of, never after dinner', async () => {
  const day = await compose(oldTown(), DEFAULT, { dayRhythm: 'balanced' });
  assert.notEqual(day.stops.at(-1).type, 'cafe', show(day.stops));
});

test('what the day lacks is still said', async () => {
  const day = await compose(oldTown(), DEFAULT, { dayRhythm: 'balanced' });
  const covered = new Set(day.stops.flatMap(stop => stop.covered_preferences));
  assert.ok(!covered.has('museums') && !covered.has('scenic'), 'a café is never passed off as culture or a view');
});

test('food alone is also eaten three times at most', async () => {
  for (const dayRhythm of ['calm', 'balanced', 'full']) {
    const day = await compose(oldTown(), ['food'], { dayRhythm });
    assert.equal(tables(day.stops).length, 2, show(day.stops));
    assert.ok(cafes(day.stops).length <= 1, show(day.stops));
  }
});

test('an evening with nothing but tables is not a third meal either', async () => {
  const day = await compose(oldTown(), DEFAULT, { dayRhythm: 'balanced', date: '2026-10-16', clock: () => new Date('2026-10-16T16:10:00Z') });
  assert.ok(tables(day.stops).length <= 2, show(day.stops));
  assert.equal(cafes(day.stops).length, 0, `no breakfast at six in the evening: ${show(day.stops)}`);
});

test('places the reader keeps stay, also when that is a third meal, and bring no fourth', async () => {
  const pins = ['r1', 'r2', 'r4'];
  const day = await compose(oldTown(), DEFAULT, { dayRhythm: 'full', pinnedStopIds: pins });
  for (const id of pins) assert.ok(day.stops.some(stop => stop.id === id), `${id} is kept: ${show(day.stops)}`);
  assert.equal(tables(day.stops).length, 3, show(day.stops));
});

test('one sight among the tables: it is in the day, and the meals stay two', async () => {
  const day = await compose([...oldTown(), record('museum', 'museum', 8)], DEFAULT, { dayRhythm: 'full' });
  assert.ok(day.stops.some(stop => stop.id === 'museum'), show(day.stops));
  assert.equal(tables(day.stops).length, 2, show(day.stops));
});

test('coffee asked for may be had twice, beside the lunch and the dinner', async () => {
  const day = await compose(oldTown(), ['food', 'coffee', 'culture'], { dayRhythm: 'full' });
  assert.equal(tables(day.stops).length, 2, show(day.stops));
  assert.equal(cafes(day.stops).length, 2, show(day.stops));
});

test('the two tables are a lunch and a dinner by their own hours, also on a later day', async () => {
  const lunches = Array.from({ length: 5 }, (_, index) => ({ ...directoryRow(`lunch-${index}`, 'restaurant', 30 + index * 20), opening_hours: 'Mo-Su 11:00-15:00' }));
  const day = await compose([...lunches, { ...directoryRow('z-dinner', 'restaurant', 200), opening_hours: 'Mo-Su 17:30-23:00' }], DEFAULT, { dayRhythm: 'balanced' });
  assert.equal(day.stops.length, 2, show(day.stops));
  assert.equal(day.stops.at(-1).id, 'z-dinner', show(day.stops));
  // Today at noon the dinner is not open yet. It waits; a second lunch does not take its place.
  const today = await compose([...lunches, { ...directoryRow('z-dinner', 'restaurant', 200), opening_hours: 'Mo-Su 17:30-23:00' }], DEFAULT,
    { dayRhythm: 'balanced', date: '2026-10-16', clock: () => new Date('2026-10-16T10:00:00Z') });
  assert.equal(today.stops.at(-1).id, 'z-dinner', show(today.stops));
});

test('where there is no table at all, cafés are the meals: three, not a row of six', async () => {
  const day = await compose(rows('cafe', 'cafe', 8), ['food'], { dayRhythm: 'full' });
  assert.equal(cafes(day.stops).length, 3, show(day.stops));
  assert.equal(day.stops.length, 3, show(day.stops));
});

test('somebody who asked for coffee alone still gets a day of cafés', async () => {
  const day = await compose(rows('cafe', 'cafe', 8), ['coffee'], { dayRhythm: 'full' });
  assert.equal(day.stops.length, 6, show(day.stops));
});

test('a rich town keeps its full day: nothing is trimmed when the meals already fit', async () => {
  const rich = [...rows('rest', 'restaurant', 6), ...rows('museum', 'museum', 6, 10), ...rows('view', 'viewpoint', 6, 20)];
  for (const [dayRhythm, count] of [['calm', 4], ['balanced', 5], ['full', 6]]) {
    for (const preferences of [DEFAULT, ['food', 'culture']]) {
      const day = await compose(rich, preferences, { dayRhythm, preferencePriority: ['food'] });
      assert.equal(day.stops.length, count, `${dayRhythm}: ${show(day.stops)}`);
      assert.ok(tables(day.stops).length <= 2, show(day.stops));
    }
  }
});

test('a food day in a dense centre has its coffee: tables alone never fill the whole map answer', async () => {
  const { createOpenDataLoader } = require('../server/place-candidates/open-data-loader');
  const element = (id, tags, at) => ({ type: 'node', id, lat: 55.6 + at * 0.0002, lon: 13, tags: { name: `Place ${id}`, ...tags } });
  const tables = Array.from({ length: 60 }, (_, index) => element(1000 + index, { amenity: 'restaurant' }, index));
  const cafes = Array.from({ length: 10 }, (_, index) => element(2000 + index, { amenity: 'cafe' }, index + 5));
  const load = (elements, requestedIntents) => createOpenDataLoader({ fetcher: async () => ({ ok: true, json: async () => ({ elements }) }) })(
    { lat: 55.6, lng: 13, requestedIntents, dayRhythm: 'balanced', anchorMode: 'coordinates' });
  const rows = await load([...tables, ...cafes], ['food']);
  assert.equal(rows.length, 25, 'the cut is no larger');
  assert.deepEqual(rows.filter(row => row.type === 'cafe').map(row => row.id), ['osm-node-2000'], 'the nearest one');
  assert.equal((await load(tables, ['food'])).filter(row => row.type === 'restaurant').length, 25, 'and nothing is given up where there is none');
  const museums = Array.from({ length: 60 }, (_, index) => element(3000 + index, { tourism: 'museum' }, index));
  assert.ok((await load([...museums, ...cafes], ['culture'])).every(row => row.type === 'museum'), 'nobody asked for food');
});

test('an evening with one dinner sees the museum of unknown hours first: the dinner can wait an hour', async () => {
  const evening = { dayRhythm: 'balanced', date: '2026-10-16', clock: () => new Date('2026-10-16T16:15:00Z'), preferencePriority: ['food'] };
  const day = await compose([...Array.from({ length: 5 }, (_, index) => directoryRow(`r${index}`, 'restaurant', 30 + index * 20)),
    directoryRow('museum', 'museum', 200), directoryRow('view', 'viewpoint', 260)], DEFAULT, evening);
  const types = day.stops.map(stop => stop.type);
  assert.equal(types.filter(type => type === 'restaurant').length, 1, show(day.stops));
  assert.ok(types.indexOf('museum') >= 0 && types.indexOf('museum') < types.indexOf('restaurant'), show(day.stops));
});
