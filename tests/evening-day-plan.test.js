const test = require('node:test');
const assert = require('node:assert/strict');
const { buildApp } = require('../server/app');
const { externalRecord, makeLoader, requestJson } = require('./helpers/planner-reservoir-compare');
const { buildRouteDaypartHonesty } = require('../server/planner/agnostic-route-output');

// Engine review, 25 Oct 2026: at 20:03 "today" in Göteborg kept a museum and a
// gallery whose hours were unknown, and the whole day read as "not anchored to
// now". An evening plan for today is planned for tonight: meals and views fit
// the evening, the reader's daytime picks stay in the plan, and the day says
// which picks' hours tonight are unconfirmed, the same way for one pick or
// several. Nothing is moved to another date.
const DATE = '2026-10-01'; // a Thursday
const base = { lat: 55.6, lng: 13.0 };
const EVENING = '2026-10-01T18:30:00Z'; // 20:30 in Stockholm
const AT_1830 = '2026-10-01T16:30:00Z';

const place = (id, type, tags, i, extra = {}) => ({
  ...externalRecord(id, `Source ${id}`, type, base.lat + i * 0.0012, base.lng + (i % 2) * 0.0008, tags), ...extra });
const day = (restaurantExtra = {}) => [
  place('museum', 'museum', ['museum'], 0),
  place('gallery', 'gallery', ['gallery'], 1),
  place('restaurant', 'restaurant', ['restaurant'], 2, restaurantExtra),
  place('bistro', 'restaurant', ['restaurant'], 3),
  place('lookout', 'viewpoint', ['viewpoint'], 4),
  place('statue', 'monument', ['monument'], 5),
];

async function compose({ preferences, records = day(), date = DATE, clock = EVENING, extra = {} }) {
  const server = buildApp({
    openDataLoader: makeLoader(records),
    weatherProvider: async () => null,
    clock: () => new Date(clock),
    placeResolver: async () => [{ label: 'Fixture place', ...base, confidence: 'high', provenance: 'test_resolver',
      timezone: 'Europe/Stockholm' }],
  }).listen(0);
  try {
    const response = await requestJson(server, { path: '/api/route-recommendations?lang=sv', body: {
      place: 'Fixture place', dates: [date], preferences, day_rhythm: 'balanced', leg_pacing: 'balanced',
      distance_mode: 'no_limit', start: { type: 'auto' }, end: { type: 'auto' }, home_base: { type: 'auto' },
      experimental_agnostic_route_output: 1, include_external_candidates: 1, agnostic_engine_compose: 1, ...extra,
    } });
    assert.equal(response.status, 200);
    const route = response.body.days[0]?.primary_route;
    assert.ok(route, JSON.stringify(response.body).slice(0, 2000));
    return route;
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
const summary = route => JSON.stringify({ stops: route.main_stops.map(s => `${s.id}:${s.role}:${s.daypart}`),
  anchored: route.anchored_to_local_time, unconfirmed: route.unconfirmed_tonight_preferences, caveats: route.caveats });

test('at 20:30 food, culture and views stay in tonight\'s plan and culture is named as unconfirmed', async () => {
  const route = await compose({ preferences: ['food', 'culture', 'views'] });
  const roles = route.main_stops.map(stop => stop.role);
  assert.ok(roles.includes('culture_stop') && roles.includes('food_anchor') && roles.includes('scenic_anchor'), summary(route));
  assert.ok(route.main_stops.every(stop => stop.daypart === 'evening'), summary(route));
  assert.equal(route.anchored_to_local_time, true);
  assert.deepEqual(route.unconfirmed_tonight_preferences, ['museums']);
  assert.ok(route.caveats.includes('picks_unconfirmed_tonight'), summary(route));
  assert.ok(!route.caveats.includes('daypart_arc_precedes_local_time'), summary(route));
  assert.equal(route.deferred_preferences, undefined, 'no pick is moved to another date');
});

test('culture alone at 20:30 is explained the same way', async () => {
  const route = await compose({ preferences: ['culture'] });
  assert.ok(route.main_stops.length >= 2 && route.main_stops.every(stop => stop.role === 'culture_stop'), summary(route));
  assert.equal(route.anchored_to_local_time, true);
  assert.deepEqual(route.unconfirmed_tonight_preferences, ['museums']);
  assert.ok(route.caveats.includes('picks_unconfirmed_tonight'), summary(route));
  assert.ok(!route.caveats.includes('daypart_arc_precedes_local_time'), summary(route));
});

test('dinner and a view at 20:30 name no unconfirmed pick', async () => {
  const route = await compose({ preferences: ['food', 'views'] });
  assert.equal(route.anchored_to_local_time, true, summary(route));
  assert.equal(route.unconfirmed_tonight_preferences, undefined, summary(route));
  assert.ok(!route.caveats.includes('picks_unconfirmed_tonight'), summary(route));
});

test('a restaurant whose own hours end before tonight is not planned for tonight', async () => {
  const route = await compose({ preferences: ['food', 'culture', 'views'], records: day({ opening_hours: 'Th 11:00-15:00' }) });
  const ids = route.main_stops.map(stop => stop.id);
  assert.ok(!ids.includes('restaurant'), summary(route));
  assert.ok(ids.includes('bistro'), summary(route));
  assert.equal(route.anchored_to_local_time, true);
});

// Review, 23 Dec 2026: the note vanished when the area also had an open place
// for the pick that the day did not use. Only the shown stops can answer it.
const FIKA_AND_SHOPS = [place('cafe', 'cafe', ['cafe'], 0), place('shop', 'vintage-shop', ['vintage-shop'], 1),
  place('flea', 'vintage-shop', ['vintage-shop'], 2)];
const away = (id, type, metres, opening_hours) => ({ ...place(id, type, [type], 0), lat: base.lat + metres / 111320, opening_hours });

test('open places the day does not use never remove the unconfirmed note', async () => {
  const alone = await compose({ preferences: ['fika', 'second_hand'], records: FIKA_AND_SHOPS, clock: AT_1830 });
  const beside = await compose({ preferences: ['fika', 'second_hand'], clock: AT_1830, records: [...FIKA_AND_SHOPS,
    away('closing-cafe', 'cafe', 1500, 'Mo-Su 09:00-19:00'), away('closing-shop', 'vintage-shop', -1500, 'Mo-Su 09:00-19:00')] });
  assert.deepEqual(beside.main_stops.map(stop => stop.id), alone.main_stops.map(stop => stop.id), summary(beside));
  assert.deepEqual(alone.unconfirmed_tonight_preferences, ['coffee', 'second_hand']);
  assert.deepEqual(beside.unconfirmed_tonight_preferences, ['coffee', 'second_hand']);
  assert.ok(beside.caveats.includes('picks_unconfirmed_tonight'), summary(beside));
});

test('an open museum the day does not use never confirms the museums it shows', async () => {
  const route = await compose({ preferences: ['culture'], clock: AT_1830, records: [...day().slice(0, 2),
    place('house', 'museum', ['museum'], 2), place('hall', 'museum', ['museum'], 3), place('annex', 'museum', ['museum'], 4),
    away('open-museum', 'museum', 2000, 'Th 11:00-21:00')] });
  assert.ok(!route.main_stops.some(stop => stop.id === 'open-museum'), summary(route));
  assert.deepEqual(route.unconfirmed_tonight_preferences, ['museums'], summary(route));
});

test('a shown stop with known hours tonight confirms its own pick and no other', async () => {
  const route = await compose({ preferences: ['fika', 'culture'], records: [
    place('cafe', 'cafe', ['cafe'], 0, { opening_hours: 'Mo-Su 08:00-22:00' }), place('museum', 'museum', ['museum'], 1),
    place('gallery', 'gallery', ['gallery'], 2)], clock: AT_1830 });
  assert.ok(route.main_stops.some(stop => stop.id === 'cafe'), summary(route));
  assert.deepEqual(route.unconfirmed_tonight_preferences, ['museums'], summary(route));
});

test('a kept museum that closes before the visit fits does not confirm the pick', async () => {
  const route = await compose({ preferences: ['food', 'culture'], records: [place('eat', 'restaurant', ['restaurant'], 0),
    place('grill', 'restaurant', ['restaurant'], 1), place('house', 'museum', ['museum'], 2),
    place('closing', 'museum', ['museum'], 3, { opening_hours: 'Mo-Su 10:00-20:45' })], extra: { pinned_candidate_ids: ['closing'] } });
  assert.equal(route.main_stops.find(stop => stop.id === 'closing')?.arrival_hours?.status, 'ended', summary(route));
  assert.deepEqual(route.unconfirmed_tonight_preferences, ['museums'], summary(route));
});

test('tomorrow, planned in the evening, keeps its full day', async () => {
  const route = await compose({ preferences: ['food', 'culture', 'views'], date: '2026-10-02' });
  assert.ok(route.main_stops.some(stop => stop.role === 'culture_stop'), summary(route));
  assert.equal(route.unconfirmed_tonight_preferences, undefined);
  assert.ok(!route.caveats.includes('picks_unconfirmed_tonight'), summary(route));
});

test('only an anchored evening names its unconfirmed picks', () => {
  const anchored = buildRouteDaypartHonesty({ daypartArc: [], currentTimeBand: 'evening', anchoredToLocalTime: true,
    unconfirmedTonightPreferences: ['museums', 'museums'] });
  assert.deepEqual(anchored.unconfirmed_tonight_preferences, ['museums']);
  assert.deepEqual(anchored.caveats, ['day_anchored_to_current_time', 'picks_unconfirmed_tonight']);
  const unanchored = buildRouteDaypartHonesty({ daypartArc: [], currentTimeBand: 'evening', unconfirmedTonightPreferences: ['museums'] });
  assert.equal(unanchored.unconfirmed_tonight_preferences, undefined);
  assert.ok(!unanchored.caveats.includes('picks_unconfirmed_tonight'));
});
