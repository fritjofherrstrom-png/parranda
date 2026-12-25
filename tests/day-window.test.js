'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDayWindow } = require('../shared/day-window.mjs');
const { buildApp } = require('../server/app');
const { record, rows, anchor } = require('./helpers/day-composition-fixtures');
const { requestJson } = require('./helpers/planner-reservoir-compare');

const TODAY = '2026-10-27', NOW = '2026-10-27T11:45:00Z', LATER = '2026-11-05';
const HOURS = { opening_hours: 'Mo-Su 10:00-22:00' };
const records = [record('table-a', 'restaurant', 1, { opening_hours: 'Mo-Su 11:00-23:00' }),
  record('table-b', 'restaurant', 9, { opening_hours: 'Mo-Su 11:00-23:00' }),
  ...rows('shop', 'vintage-shop', 5).map(row => ({ ...row, ...HOURS })), ...rows('park', 'park', 5, 6)];

async function plan({ date = TODAY, window, timezone = 'Europe/Stockholm', rhythm = 'full', app = {}, extra = {} } = {}) {
  const server = buildApp({ openDataLoader: async () => structuredClone(records), sourceCatalog: null,
    reviewedPlaceSource: null, eventSupply: null, placeSuggestions: null, weatherProvider: async () => null,
    placeResolver: async () => [{ label: 'Fixture place', ...anchor, confidence: 'high', provenance: 'test_resolver',
      ...(timezone ? { timezone } : {}) }],
    clock: Object.assign(() => new Date(NOW), { now: () => NOW }), ...app }).listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  try {
    const response = await requestJson(server, { path: '/api/route-recommendations?lang=en', body: {
      place: 'Fixture place', dates: [date], preferences: ['food', 'second_hand', 'green'], day_rhythm: rhythm,
      distance_mode: 'no_limit', experimental_agnostic_route_output: 1, include_external_candidates: 1, agnostic_engine_compose: 1,
      ...(window === undefined ? {} : { day_window: window }), ...extra } });
    return { status: response.status, body: response.body, stops: response.body.days?.[0]?.primary_route?.main_stops || [],
      time: response.body.agnostic_route_output_experiment?.context?.time };
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test('a window is two real clock times at least an hour apart, or nothing', () => {
  assert.deepEqual(normalizeDayWindow({ start: '10:00', end: '14:30' }), { start: '10:00', end: '14:30' });
  assert.deepEqual(normalizeDayWindow({ end: '14:30' }), { start: null, end: '14:30' });
  for (const bad of [null, [], 'x', {}, { start: null, end: null }, { start: '9:00' }, { start: '24:00' }, { start: '05:00' },
    { start: '14:00', end: '14:30' }, { start: '14:00', end: '10:00' }, { start: '10:00', until: '12:00' }, { end: '06:30' }]) {
    assert.equal(normalizeDayWindow(bad), null, JSON.stringify(bad));
  }
});

test('a window that cannot be read is refused, never planned as a whole day', async () => {
  const { status, body } = await plan({ window: { start: '14:00', end: '10:00' } });
  assert.equal(status, 400);
  assert.equal(body.error, 'invalid_day_window');
});

test('a train at two gives a day later on fewer stops, and the open day stays as it was', async () => {
  const open = await plan({ date: LATER });
  const short = await plan({ date: LATER, window: { start: '10:00', end: '13:00' } });
  assert.ok(open.stops.length >= 5, `${open.stops.length}`);
  assert.ok(short.stops.length >= 2 && short.stops.length <= 3, short.stops.map(stop => stop.id).join(' > '));
  assert.ok(short.stops.filter(stop => stop.type === 'restaurant').length <= 1, 'one meal before leaving');
  assert.equal(open.time.plan_start, undefined);
  assert.deepEqual([short.time.plan_date, short.time.plan_start, short.time.plan_end], [LATER, '10:00', '13:00']);
  assert.equal(short.time.requested_date_is_today, false);
  assert.equal(short.time.now.slice(0, 10), TODAY, 'the clock is never rewritten');
});

test('an evening on another day is planned as an evening', async () => {
  const { stops } = await plan({ date: LATER, window: { start: '18:30', end: null } });
  assert.ok(stops.length <= 5, `${stops.length}`);
  assert.equal(stops.filter(stop => stop.type === 'restaurant').length, 1);
});

test('today a start that has passed gives way to now, and one ahead is used', async () => {
  assert.equal((await plan({ window: { start: '09:00', end: null } })).time.plan_start, undefined);
  assert.equal((await plan({ window: { start: '16:00', end: null } })).time.plan_start, '16:00');
  assert.equal((await plan({ window: { start: null, end: '11:00' } })).time.plan_end, undefined, 'an end that has passed is no end');
  assert.equal((await plan({ window: { start: null, end: '11:00' } })).time.plan_end_passed, '11:00', 'and the page is told');
  assert.equal((await plan({ window: { start: null, end: '18:00' } })).time.plan_end_passed, undefined);
});

test('an end alone shortens a later day, and nobody is said to start at a time they never gave', async () => {
  const open = await plan({ date: LATER });
  const { time, stops } = await plan({ date: LATER, window: { start: null, end: '14:00' } });
  assert.deepEqual([time.plan_start, time.plan_date, time.plan_end], [undefined, undefined, '14:00']);
  assert.ok(stops.length >= 2 && stops.length < open.stops.length, `${stops.length} of ${open.stops.length}`);
  for (const stop of stops) assert.equal(stop.arrival_hours, undefined, 'no arrival is judged from a guessed start');
});

test('a bar that opens too late for the train leaves, and the lunch and the museums stay', async () => {
  const evening = { opening_hours: 'Mo-Su 16:00-01:00' };
  const bars = [...rows('table', 'restaurant', 5, 1), ...rows('museum', 'museum', 5, 2).map(row => ({ ...row, opening_hours: 'Mo-Su 10:00-18:00' })),
    ...rows('bar', 'bar', 4, 5).map(row => ({ ...row, ...evening }))];
  const { stops } = await plan({ date: LATER, window: { start: '10:00', end: '17:00' }, rhythm: 'balanced',
    app: { openDataLoader: async () => structuredClone(bars) }, extra: { preferences: ['food', 'culture', 'bars'] } });
  assert.ok(stops.length >= 4, `the bar's room goes to something open: ${stops.map(stop => stop.id).join(' > ')}`);
  assert.deepEqual(['restaurant', 'museum', 'bar'].map(type => stops.some(stop => stop.type === type)), [true, true, false], stops.map(stop => stop.id).join(' > '));
});

test('the day the server ends in time also ends in time on the page', async () => {
  const { dayClock } = await import('../frontend/src/lib/day-clock.mjs');
  for (const window of [{ start: '10:00', end: '14:00' }, { start: '12:00', end: '18:00' }, { start: null, end: '15:00' }, { start: null, end: '13:00' }, { start: null, end: '12:00' }]) {
    const { stops, time, body } = await plan({ date: LATER, window });
    const route = body.days[0].primary_route;
    const legs = route.legs.slice(-(stops.length - 1)).map(leg => leg.estimated_walk_minutes);
    const clock = dayClock({ stops, walks: [0, ...legs], date: LATER, now: time.now, planStart: time.plan_start, planEnd: time.plan_end });
    assert.ok(clock, JSON.stringify(window));
    assert.equal(clock.over, false, `${JSON.stringify(window)}: done ${clock.done} with ${stops.map(stop => stop.type)}`);
  }
});

test('a pinned place stays even when the window is short', async () => {
  const all = (await plan({ date: LATER })).stops.map(stop => stop.id).slice(0, 4);
  const { stops } = await plan({ date: LATER, window: { start: '10:00', end: '12:00' }, extra: { pinned_candidate_ids: all } });
  for (const id of all) assert.ok(stops.some(stop => stop.id === id), `${id} in ${stops.map(stop => stop.id)}`);
});

test('a date beyond the forecast still has the place\'s own zone when the server can read it off the map', async () => {
  const without = await plan({ date: LATER, timezone: null });
  assert.equal(without.time.timezone_known, false);
  const { time } = await plan({ date: LATER, timezone: null, app: { timezoneOfCoordinates: () => 'Europe/Stockholm' } });
  assert.deepEqual([time.timezone_known, time.timezone, time.timezone_trust], [true, 'Europe/Stockholm', 'coordinate_boundary']);
  assert.equal(time.now, '2026-10-27T12:45:00');
});
