'use strict';
// Live review, 24 Dec 2026: days planned for later had two lunches minutes
// apart, bars first in the morning, three cafés in a row and no clock times.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, record, rows } = require('./helpers/day-composition-fixtures');
const { orderBalancedDay } = require('../server/planner/day-composition-policy');

const names = day => day.stops.map(stop => stop.id).join(' > ');
const walks = day => day.stops.map((stop, index) => index ? 4 : 0);
const later = { date: '2026-10-22', nowLocalIso: null, laterDay: true, fullDay: false };
const stop = (id, type, lng, covered) => ({ id, kind: type, type, lat: 55.68, lng, coveredPreferences: covered });
const chainKm = stops => stops.slice(1).reduce((sum, s, i) => sum + Math.abs(s.lng - stops[i].lng) * 76, 0);
const order = (stops, preferences, extra = {}) => orderBalancedDay({ stops, geometry: { estimatedKm: chainKm(stops) },
  geometryFor: candidate => ({ estimatedKm: chainKm(candidate) }), chainKm, preferences, mealContext: later, ...extra });

test('a later day has one table, at lunch, and the page can put times on it', async () => {
  const { dayClock } = await import('../frontend/src/lib/day-clock.mjs');
  const records = [record('table-a', 'restaurant', 0), record('table-b', 'restaurant', 3), ...rows('museum', 'museum', 4, 1), record('view', 'viewpoint', 5)];
  const day = await compose(records, ['food', 'culture', 'views'], { dayRhythm: 'balanced' });
  assert.equal(day.stops.filter(s => s.type === 'restaurant').length, 1, names(day));
  assert.notEqual(day.stops[0].type, 'restaurant', names(day));
  const clock = dayClock({ stops: day.stops, walks: walks(day), date: '2026-10-22', now: '2026-10-16T10:00:00' });
  assert.ok(clock, names(day));
  const lunch = clock.times[day.stops.findIndex(s => s.type === 'restaurant')];
  assert.ok(lunch >= '11:30' && lunch <= '14:30', lunch);
});

test('a full later day has lunch and dinner, with free time before the dinner', async () => {
  const { dayClock, dayClockNote } = await import('../frontend/src/lib/day-clock.mjs');
  const stops = [stop('m', 'museum'), stop('a', 'restaurant'), stop('g', 'gallery'), stop('b', 'restaurant')];
  const clock = dayClock({ stops, walks: [0, 5, 5, 5], date: '2026-10-22', now: '2026-10-16T10:00:00' });
  assert.equal(clock.times[3], '18:00');
  assert.equal(clock.free, 3);
  assert.match(dayClockNote(clock, 'sv'), /Före stoppet 18:00 har du fri tid/);
});

test('a line that began at a bar is walked the other way', async () => {
  const { dayClock } = await import('../frontend/src/lib/day-clock.mjs');
  const line = [stop('wine', 'wine-bar', 12.57, ['bars']), stop('bar', 'bar', 12.573, ['bars']), stop('church', 'church', 12.576, ['museums']),
    stop('tower', 'tower', 12.58, ['museums']), stop('museum', 'museum', 12.584, ['museums'])];
  const result = order(line, ['culture', 'nightlife']);
  assert.deepEqual(result.stops.slice(-2).map(s => s.type).sort(), ['bar', 'wine-bar']);
  assert.ok(Math.abs(result.geometry.estimatedKm - chainKm(line)) < 1e-9);
  const clock = dayClock({ stops: result.stops, walks: [0, 4, 4, 4, 4], date: '2026-10-22', now: '2026-10-16T10:00:00' });
  assert.ok(clock.times[3] >= '17:00', clock.times.join());
});

test('cafés are breaks between other things, and two are enough', async () => {
  const result = order([stop('c1', 'cafe', 12.57, ['coffee']), stop('c2', 'cafe', 12.5702, ['coffee']), stop('s1', 'vintage-shop', 12.5704, ['second_hand']),
    stop('s2', 'vintage-shop', 12.5706, ['second_hand'])], ['fika', 'second_hand']);
  assert.ok(!result.stops.some((s, i) => i && s.type === 'cafe' && result.stops[i - 1].type === 'cafe'), result.stops.map(s => s.id).join());
  const day = await compose([...rows('cafe', 'cafe', 5), ...rows('shop', 'vintage-shop', 5, 2)], ['fika', 'second_hand'], { dayRhythm: 'balanced' });
  assert.ok(day.stops.filter(s => s.type === 'cafe').length <= 2, names(day));
  const only = await compose(rows('cafe', 'cafe', 5), ['fika'], { dayRhythm: 'balanced' });
  assert.ok(only.stops.length > 2, 'asked for nothing else, nothing is taken away');
});

test('a bakery is a snack: a day with food has a table when there is one', async () => {
  const records = [record('bakery', 'bakery', 0), ...rows('museum', 'museum', 4, 1), record('table', 'restaurant', 9)];
  const day = await compose(records, ['food', 'culture'], { dayRhythm: 'balanced' });
  assert.ok(day.stops.some(s => s.id === 'table'), names(day));
});
