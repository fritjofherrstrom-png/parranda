'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { allocateTripSights } = require('../server/planner/trip-allocation');
const { fromNow, localNow, parseTripDays } = require('../server/planner/trip-days');

const anchor = { lat: 55.6, lng: 13 };
// Two neighbourhoods about 2 km apart, and languages that say how known a sight is.
const sight = (id, east, north, languages, extra = {}) => ({ id, name: id, type: 'museum', tags: [], lat: 55.6 + north / 111, lng: 13 + east / 63,
  sources: [{ provider: 'osm', family: 'map', tier: 'inferred', url: `https://www.openstreetmap.org/node/${id}` }],
  significance: { languages, source: 'wikipedia' }, ...extra });
const days = (count, extra = []) => Array.from({ length: count }, (_, i) => ({ date: `2027-01-${String(15 + i).padStart(2, '0')}`, ...extra[i] }));
const share = (records, options = {}) => allocateTripSights({ records, anchor, days: days(3), preferences: ['culture'], ...options });
const west = ['w1', 'w2', 'w3'].map((id, i) => sight(id, -1, i * 0.1, 30 - i));
const east = ['e1', 'e2', 'e3'].map((id, i) => sight(id, 1, i * 0.1, 29 - i));
const north = ['n1', 'n2', 'n3'].map((id, i) => sight(id, 0, 1.5 + i * 0.1, 28 - i));
const groups = plan => plan.map(day => day.sight_ids.map(id => id[0]).sort().join(''));

test('sights near each other get the same day, whatever order they arrive in', () => {
  const all = [...west, ...east, ...north];
  const plan = share(all);
  assert.deepEqual(groups(plan).sort(), ['eee', 'nnn', 'www']);
  assert.deepEqual(share([...all].reverse()), plan);
  assert.deepEqual(share([all[4], all[0], all[8], all[2], all[6], all[1], all[7], all[3], all[5]]), plan);
});

test('a day keeps no sight that is closed on it, and unknown hours keep none away', () => {
  // 2027-01-18 is a Monday.
  const trip = [{ date: '2027-01-16' }, { date: '2027-01-17' }, { date: '2027-01-18' }];
  const closed = [...west, ...east, ...north].map(record => record.id[0] === 'n' ? record : { ...record, opening_hours: 'Mo off; Tu-Su 10:00-18:00; Jan 01 off' });
  const plan = share(closed, { days: trip });
  assert.deepEqual(plan[2].sight_ids.map(id => id[0]).filter(id => id !== 'n'), []);
  assert.equal(plan[2].sight_ids.length, 3, 'the ones whose hours nobody states');
  const shut = share([sight('never', 0, 0, 60, { opening_hours: 'Mo-Su off' }), ...west], { days: trip });
  assert.ok(!shut.flatMap(day => day.sight_ids).includes('never'));
});

test('a short day is asked for less, and a very short one for nothing', () => {
  const many = Array.from({ length: 14 }, (_, i) => sight(`s${String(i).padStart(2, '0')}`, (i % 5) * 0.2, (i % 3) * 0.2, 40 - i));
  const count = options => share(many, options).map(day => day.sight_ids.length);
  assert.deepEqual(count(), [3, 3, 3]);
  assert.deepEqual(count({ dayRhythm: 'calm' }), [0, 0, 0], 'a calm trip is planned day by day');
  assert.deepEqual(count({ days: days(3, [{ startMinute: 15 * 60 }, {}, { endMinute: 12 * 60 }]) }), [2, 3, 0]);
});

test('one place under two ids, a dismissed one and one that already has a day are not given a day', () => {
  const twin = sight('overture-w1', -1, 0, 30, { name: 'w1' });
  const plan = share([...west, twin, ...east], { excludedIds: ['e1'], heldIds: ['w2'] }).flatMap(day => day.sight_ids);
  assert.deepEqual([...plan].sort(), ['e2', 'e3', 'w1', 'w3'].map(id => id === 'w1' && plan.includes('overture-w1') ? 'overture-w1' : id).sort());
  assert.ok(!share([...west, twin], { heldIds: ['w1'] }).flatMap(day => day.sight_ids).includes('overture-w1'), 'nor its twin');
});

test('two days, or a town with no widely known places, are planned as before', () => {
  assert.deepEqual(allocateTripSights({ records: [...west, ...east], anchor, days: days(2), preferences: ['culture'] }).map(day => day.sight_ids), [[], []]);
  assert.deepEqual(share([sight('small', 0, 0, 3)]).map(day => day.sight_ids), [[], [], []]);
  assert.deepEqual(share([sight('far', 9, 0, 80)]).map(day => day.sight_ids), [[], [], []]);
  assert.deepEqual(share([...west], { preferences: ['food'] }).map(day => day.sight_ids), [[], [], []], 'nor one nobody asked for');
});

test('a trip is understood whole or refused', () => {
  const ok = [{ date: '2027-01-15', day_window: { start: '15:00', end: null } }, { date: '2027-01-16', sight_ids: ['a-1'] }];
  assert.deepEqual(parseTripDays(ok, '2027-01-15'), [{ date: '2027-01-15', startMinute: 900 }, { date: '2027-01-16', sight_ids: ['a-1'] }]);
  const bad = [null, {}, [], 'x', [{ date: '2027-02-31' }], [{ date: '2027-01-16' }, { date: '2027-01-15' }], [{ date: '2027-01-15' }, { date: '2027-01-15' }],
    [{ date: '2027-01-15', note: 'x' }], [{ date: '2027-01-15', day_window: { start: '25:00' } }], [{ date: '2027-01-15', sight_ids: ['a', 'b', 'c', 'd'] }],
    [{ date: '2027-01-15', sight_ids: ['<b>'] }], [{ date: '2027-01-15', sight_ids: 'a' }], [{ date: '2027-01-16' }],
    Array.from({ length: 9 }, (_, i) => ({ date: `2027-01-${15 + i}` }))];
  for (const value of bad) assert.equal(parseTripDays(value, '2027-01-15'), null, JSON.stringify(value));
});

test('a day that has begun has only what is left of it, at the place itself', () => {
  assert.deepEqual(localNow('2027-01-15T10:30:00Z', 'Asia/Tokyo'), { date: '2027-01-15', minute: 19 * 60 + 30 });
  assert.equal(localNow('2027-01-15T10:30:00Z', null), null);
  assert.equal(localNow('2027-01-15T10:30:00Z', 'No/Where'), null);
  const trip = [{ date: '2027-01-15', startMinute: 600 }, { date: '2027-01-16' }];
  assert.deepEqual(fromNow(trip, { date: '2027-01-15', minute: 900 }), [{ date: '2027-01-15', startMinute: 900 }, { date: '2027-01-16' }]);
  assert.deepEqual(fromNow(trip, null), trip);
});

test('an evening is not given a museum that states no hours, and what was dismissed has no other name', () => {
  const evening = { days: days(3, [{ startMinute: 17 * 60 }]) };
  assert.deepEqual(share([...west, ...east], evening)[0].sight_ids, []);
  assert.ok(share(west.map(record => ({ ...record, opening_hours: 'Mo-Su 10:00-22:00' })), evening)[0].sight_ids.length > 0);
  const catalog = [{ ...west[0], id: 'c1' }];
  const named = share([...west, ...east], { catalog }).flatMap(day => day.sight_ids);
  assert.ok(named.includes('c1') && !named.includes('w1'));
  assert.ok(!share([...west, ...east], { catalog, excludedIds: ['c1'] }).flatMap(day => day.sight_ids).some(id => id === 'c1' || id === 'w1'));
});

test('two records that are one place in the catalog are one sight', () => {
  const named = (id, north) => ({ ...west[0], id, name: 'Saint Cecilia', lat: west[0].lat + north });
  const catalog = [{ ...named('cecilia', 0) }];
  const ids = share([named('north', 0.0012), named('south', -0.0012), ...west.slice(1), ...east], { catalog }).flatMap(day => day.sight_ids);
  assert.equal(ids.filter(id => id === 'cecilia').length, 1);
  assert.equal(new Set(ids).size, ids.length);
});
