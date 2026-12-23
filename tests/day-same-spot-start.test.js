'use strict';
// Review, 23 Dec 2026, on published days: a hotel's restaurant and bar filled
// two stops at one door although other places served the same interests, and a
// day from the visitor's own position began with a long walk to a second
// viewpoint.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildApp } = require('../server/app');
const { makeLoader, requestJson } = require('./helpers/planner-reservoir-compare');

const base = { lat: 55.6, lng: 13.0 };
const place = (id, type, north, east, extra = {}) => ({ id, name: `Source ${id}`, type, tags: [type],
  lat: base.lat + north / 111320, lng: base.lng + east / (111320 * Math.cos(base.lat * Math.PI / 180)),
  sources: [{ provider: 'osm', family: 'map', tier: 'inferred', url: `https://www.openstreetmap.org/node/${id}` }], ...extra });

async function compose(records, preferences, { ownPosition = false, extra = {} } = {}) {
  const server = buildApp({ openDataLoader: makeLoader(records), weatherProvider: async () => null,
    clock: () => new Date('2026-10-01T08:00:00Z'), walkingRouter: null, walkingConfig: null,
    placeResolver: async () => [{ label: 'Fixture place', ...base, confidence: 'high', provenance: 'test_resolver', timezone: 'Europe/Stockholm' }],
  }).listen(0);
  try {
    const response = await requestJson(server, { path: '/api/route-recommendations?lang=en', body: {
      ...(ownPosition ? { ...base, timezone: 'Europe/Stockholm' } : { place: 'Fixture place' }), dates: ['2026-10-02'], preferences,
      day_rhythm: 'balanced', distance_mode: 'no_limit', start: { type: 'auto' }, end: { type: 'auto' }, home_base: { type: 'auto' },
      experimental_agnostic_route_output: 1, include_external_candidates: 1, agnostic_engine_compose: 1, ...extra } });
    assert.equal(response.status, 200);
    const route = response.body.days[0]?.primary_route;
    assert.ok(route, JSON.stringify(response.body).slice(0, 1500));
    return { route, ids: route.main_stops.map(stop => stop.id) };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
const both = (ids, pair) => pair.every(id => ids.includes(id));

const HOTEL = [place('hotel-restaurant', 'restaurant', 0, 0), place('hotel-bar', 'bar', 2, 0)];
const NEARBY = [place('north-bar', 'bar', -600, 0), place('diner', 'restaurant', 300, 100),
  place('grill', 'restaurant', 350, -200), place('night-bar', 'bar', 250, -250), place('harbour-bar', 'bar', -250, 200)];

test('a restaurant and a bar at one door are not both stops when other places serve the day', async () => {
  const { ids, route } = await compose([...HOTEL, ...NEARBY], ['food', 'nightlife']);
  assert.equal(ids.length, 5);
  assert.ok(!both(ids, ['hotel-restaurant', 'hotel-bar']), `${ids}`);
  assert.ok(route.main_stops.some(stop => stop.type === 'restaurant') && route.main_stops.some(stop => stop.type === 'bar'));
});

test('one door still fills both stops when nothing else serves the interest, or both are kept', async () => {
  const thin = await compose([...HOTEL, place('diner', 'restaurant', 300, 100)], ['food', 'nightlife']);
  assert.ok(both(thin.ids, ['hotel-restaurant', 'hotel-bar']), `${thin.ids}`);
  const kept = await compose([...HOTEL, ...NEARBY], ['food', 'nightlife'],
    { extra: { pinned_candidate_ids: ['hotel-restaurant', 'hotel-bar'] } });
  assert.ok(both(kept.ids, ['hotel-restaurant', 'hotel-bar']), `${kept.ids}`);
});

const NEAR = [place('gallery', 'gallery', 0, -300), place('house', 'museum', -300, 100), place('grill', 'restaurant', 50, 100),
  place('bistro', 'restaurant', 300, -100), place('diner', 'restaurant', -150, -200), place('park', 'park', 500, -500)];
const TERRACE = place('terrace', 'viewpoint', -1300, -200);
const TOWER = place('tower', 'viewpoint', -1800, -500);
const INTERESTS = ['culture', 'food', 'views'];

test('from the visitor\'s own position a far second viewpoint loses to the nearer places', async () => {
  const { ids, route } = await compose([...NEAR, TERRACE, TOWER], INTERESTS, { ownPosition: true });
  assert.equal(ids.length, 5);
  assert.ok(ids.includes('terrace') && !ids.includes('tower'), `${ids}`);
  assert.ok(route.estimated_km < 5, `${route.estimated_km} km`);
});

test('the only viewpoint stays in the day however far it is', async () => {
  const { ids } = await compose([...NEAR, TOWER], INTERESTS, { ownPosition: true });
  assert.ok(ids.includes('tower'), `${ids}`);
});

test('a typed place keeps both viewpoints: nobody walks from its centre', async () => {
  const typed = await compose([...NEAR, TERRACE, TOWER], INTERESTS);
  assert.ok(both(typed.ids, ['terrace', 'tower']), `${typed.ids}`);
});
