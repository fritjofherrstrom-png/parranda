'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { orderBalancedDay } = require('../server/planner/day-composition-policy');
const { createMealtimePolicy } = require('../server/planner/mealtimes');
const { compose, record, rows } = require('./helpers/day-composition-fixtures');

const DATE = '2026-12-23';
const at = time => ({ date: DATE, nowLocalIso: `${DATE}T${time}:00`, fullDay: false });
const stop = (id, type, lng, covered) => ({ id, kind: type, lat: 55.68, lng, coveredPreferences: covered });
const line = () => [
  stop('table', 'restaurant', 12.570, ['food']), stop('garden', 'garden', 12.575, ['green']),
  stop('museum', 'museum', 12.580, ['museums']), stop('fort', 'castle', 12.590, ['museums']), stop('statue', 'monument', 12.595, ['museums']),
];
const chainKm = stops => stops.slice(1).reduce((sum, s, i) => sum + Math.abs(s.lng - stops[i].lng) * 76, 0);
const order = (time, stops = line(), extra = {}) => orderBalancedDay({ stops, geometry: { estimatedKm: chainKm(stops) },
  geometryFor: candidate => ({ estimatedKm: chainKm(candidate) }), chainKm, preferences: ['food', 'culture'],
  mealContext: at(time), ...extra });

test('an afternoon start walks the same line the other way, so the table comes at dinner', () => {
  const result = order('16:20');
  assert.equal(result.stops.at(-1).id, 'table');
  assert.ok(Math.abs(result.geometry.estimatedKm - chainKm(line())) < 1e-9, 'not a metre further');
  assert.equal(result.stops[0].open_now, undefined);
});

test('a start at lunch or at dinner keeps the table first', () => {
  assert.equal(order('12:00').stops[0].id, 'table');
  assert.equal(order('18:30').stops[0].id, 'table');
});

test('without a trusted local time, or on an edited day, nothing is reordered for a meal', () => {
  assert.equal(order('16:20', line(), { mealContext: null }).stops[0].id, 'table');
  const dayEdit = { action: 'remove', preserve_retained: true, retained_candidate_ids: line().map(s => s.id) };
  assert.equal(order('16:20', line(), { dayEdit }).stops[0].id, 'table');
});

test('mealtime never buys a longer walk than the order guard allows', () => {
  const stops = [stop('table', 'restaurant', 12.570, ['food']), stop('museum', 'museum', 12.580, ['museums'])];
  const result = order('16:20', stops, { geometryFor: candidate => ({ estimatedKm: candidate[0].id === 'table' ? 1 : 3 }), geometry: { estimatedKm: 1 } });
  assert.equal(result.stops[0].id, 'table');
});

test('two tables in one mealtime count as one, and a stated hour is not second-guessed', () => {
  const two = [stop('a', 'restaurant', 12.57, ['food']), stop('b', 'restaurant', 12.571, ['food'])];
  assert.deepEqual(createMealtimePolicy(two, { mealContext: at('18:00') }).score(two), [-1, 0]);
  const late = [stop('a', 'restaurant', 12.57, ['food']), { ...stop('m', 'museum', 12.571, ['museums']),
    selected_day_hours: { status: 'known', windows: [{ opens: '10:00', closes: '21:00' }] } }];
  assert.deepEqual(createMealtimePolicy(late, { mealContext: at('18:00') }).score(late), [0, 0]);
});

test('through the engine: a day built in the afternoon ends at the table, one built at noon has it at lunch', async () => {
  const records = [record('table', 'restaurant', 0), ...rows('museum', 'museum', 3, 1), record('park', 'park', 5)];
  const day = clock => compose(records, ['food', 'culture'], { date: '2026-10-27', todayIsoDate: '2026-10-27', clock: () => new Date(clock) });
  const meal = output => output.stops.findIndex(stop => stop.type === 'restaurant');
  const afternoon = await day('2026-10-27T14:20:00Z'), noon = await day('2026-10-27T11:00:00Z');
  assert.equal(meal(afternoon), afternoon.stops.length - 1, afternoon.stops.map(s => s.id).join());
  assert.ok(meal(noon) <= 1, `lunch, not an afternoon table: ${noon.stops.map(s => s.id)}`);
  assert.equal(afternoon.route.estimated_km, noon.route.estimated_km);
});

const tables = () => [record('table-a', 'restaurant', 0), record('table-b', 'restaurant', 0.4), ...rows('museum', 'museum', 4, 1), record('park', 'park', 6)];
const meals = output => output.stops.map(stop => stop.type === 'restaurant');
const at27 = clock => ({ date: '2026-10-27', todayIsoDate: '2026-10-27', clock: () => new Date(clock) });

test('a day with only dinner ahead has one table', async () => {
  const output = await compose(tables(), ['food', 'culture'], at27('2026-10-27T14:20:00Z'));
  assert.equal(meals(output).filter(Boolean).length, 1, output.stops.map(s => s.id).join());
  assert.ok(output.stops.length >= 4, 'the second table gives way to another place, not to a shorter day');
});
