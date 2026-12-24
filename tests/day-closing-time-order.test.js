'use strict';
// Which place gives way when a day cannot reach them all before closing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { orderBalancedDay } = require('../server/planner/day-composition-policy');
const { createMealtimePolicy } = require('../server/planner/mealtimes');
const { compose, record } = require('./helpers/day-composition-fixtures');

const DATE = '2026-12-10', START = { lat: 55.68, lng: 12.57 };
const place = (id, type, step, opens, closes, extra = {}) => ({ id, kind: type, type, lat: 55.68, lng: 12.57 + step * 0.0005,
  ...(opens ? { selectedDayHours: { status: 'known', all_day: false, windows: [{ opens, closes }] } } : {}), ...extra });
const chainKm = stops => stops.slice(1).reduce((sum, stop, i) => sum + Math.abs(stop.lng - stops[i].lng) * 76, 0);
// Every order is as short as the next, so only time decides.
const order = (time, stops, preferences, extra = {}) => orderBalancedDay({ stops, geometry: { estimatedKm: 1 },
  geometryFor: () => ({ estimatedKm: 1 }), chainKm: list => Math.min(chainKm(list), 0.2), preferences, start: START,
  mealContext: { date: DATE, nowLocalIso: `${DATE}T${time}:00`, fullDay: false }, ...extra });
const ids = day => day.stops.map(stop => stop.id);

test('a place the reader chose is visited before it closes, not after one nobody asked for', () => {
  const stops = [place('chosen', 'restaurant', 1, '11:00', '16:00'), place('bar-a', 'bar', 2, '11:00', '16:00'),
    place('bar-b', 'bar', 3, '10:00', '17:00'), place('bar-c', 'bar', 4), place('bar-d', 'bar', 5)];
  const day = order('15:20', stops, ['nightlife', 'food'], { pinnedIds: ['chosen'] });
  assert.equal(day.stops[0].id, 'chosen', ids(day).join());
  assert.equal(day.stops[0].arrivalHours, undefined);
});

test('of two places that cannot both be reached, the last one for an interest stays', () => {
  const stops = [place('gallery', 'gallery', 1, '10:00', '17:00'), place('museum', 'museum', 2, '10:00', '18:00'),
    place('bridge', 'bridge', 3, '17:00', '23:00'), place('church', 'church', 4, '17:00', '23:00'),
    place('second-hand', 'vintage-shop', 5, '10:00', '17:00')];
  const day = order('16:00', stops, ['second_hand', 'culture']);
  assert.ok(ids(day).includes('second-hand') && ids(day).includes('museum'), ids(day).join());
});

test('a short wait is better than leaving a library out', () => {
  const stops = [place('museum', 'museum', 1, '10:00', '20:00'), place('cafe', 'cafe', 2, '11:00', '16:00'),
    place('library', 'library', 3, '10:00', '17:00'), place('table', 'restaurant', 4, '17:00', '23:00')];
  const day = order('15:15', stops, ['culture', 'second_hand']);
  assert.equal(day.stops.length, 4, ids(day).join());
});

for (const type of ['museum', 'gallery', 'library']) test(`a ${type} that is the day's only culture stays, however late`, () => {
  const stops = [place('table', 'restaurant', 1), place('bar', 'bar', 2), place('park', 'park', 3), place('bar-2', 'bar', 4),
    place('culture', type, 5, '10:00', '20:00')];
  // Only the given order is short enough.
  const fixed = { chainKm: list => list.every((stop, i) => stop === stops[i]) ? 0.2 : 3 };
  assert.ok(ids(order('17:05', stops, ['culture', 'nightlife', 'food'], fixed)).includes('culture'));
});

test('an order is not changed for a short visit that no other order gives more time', async () => {
  const hours = opening_hours => ({ opening_hours });
  const pool = [record('library', 'library', 1, hours('Mo-Su 12:00-15:00')), record('museum', 'museum', 3, hours('Mo-Su 11:00-16:00')),
    record('shop', 'vintage-shop', 5, hours('Mo-Su 11:00-16:00')), record('cafe', 'cafe', 7, hours('Mo-Su 11:00-16:00'))];
  const day = await compose(pool, ['second_hand', 'coffee', 'culture'], { date: '2026-10-27', todayIsoDate: '2026-10-27',
    clock: () => new Date('2026-10-27T12:35:00Z') });
  assert.equal(day.stops.length, 4);
  assert.ok(day.stops.every(stop => stop.arrival_hours?.status !== 'ended'));
});

for (const date of ['2026-12-10', '2026-12-24']) test(`a replacement for a late opening is never a museum already closing (${date})`, async () => {
  const at = (id, type, lat, opening_hours) => ({ ...record(id, type), lat, opening_hours });
  const day10 = 'Mo-Su 10:00-18:00', table = 'Mo-Su 11:00-22:00';
  const pool = [at('m0', 'museum', 55.60030, day10), at('m1', 'museum', 55.60090, 'Mo-Su 18:00-22:00'), at('m2', 'museum', 55.60285, day10),
    at('m3', 'museum', 55.60465, day10), at('m4', 'museum', 55.60000, 'Mo-Su 10:00-17:00'),
    at('t0', 'restaurant', 55.60375, table), at('t1', 'restaurant', 55.60495, table), at('c0', 'cafe', 55.60675, 'Mo-Su 09:00-19:00')];
  const day = await compose(pool, ['food', 'culture', 'coffee'], { date, todayIsoDate: date, clock: () => new Date(`${date}T12:00:00Z`) });
  assert.ok(day.stops.length > 3);
  const policy = createMealtimePolicy(day.stops, { start: { lat: 55.6, lng: 13 }, mealContext: { date, nowLocalIso: `${date}T13:00:00` } });
  assert.deepEqual(policy.tooLate(day.stops).map(stop => stop.id), []);
});

test('a place the reader chose is never lost with the only other stop', () => {
  const stops = [place('chosen', 'museum', 1, '10:00', '17:20'), place('shop', 'vintage-shop', 2, '10:00', '17:00')];
  const day = order('16:30', stops, ['second_hand', 'nightlife'], { pinnedIds: ['chosen'] });
  assert.deepEqual(ids(day), ['chosen', 'shop']);
  assert.equal(day.stops[1].arrivalHours?.status, 'ended');
  assert.equal(order('16:30', stops, ['second_hand', 'nightlife']).stops.length, 1, 'without a pin the closed one leaves');
});

test('a museum may cost its own short detour to be reached in time', () => {
  const stops = [place('museum', 'museum', 1, '10:00', '17:00'), place('library', 'library', 1.2, '10:00', '17:00'), place('park', 'park', 3), place('bridge', 'bridge', 5)];
  const walk = list => list[0].lat === START.lat && list.length === 2 ? 0.3 : list[0].id === 'museum' ? 1 : 1.4;
  const day = order('15:12', stops, ['culture', 'views'], { chainKm: walk, geometryFor: list => ({ estimatedKm: walk(list) }) });
  assert.equal(day.stops.length, 4, ids(day).join());
  assert.equal(day.stops[0].id, 'library');
});
