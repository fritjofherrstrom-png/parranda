'use strict';
require('./helpers/no-live-network');
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAgnosticWalkingOrder } = require('../server/planner/agnostic-route-walking-validation');
const { createBoundedWalkingRouter } = require('../server/walking-runtime');
const { areaPointsOf } = require('../server/planner/area-places');

const config = { defaultProvider: 'osrm', transportMode: 'foot', osrmBaseUrl: 'https://walk.example/' };
const table = { label: 'Table', type: 'restaurant', lat: 55.68475, lng: 12.56996 };
const grounds = { label: 'Gated grounds', type: 'theme-park', lat: 55.673611, lng: 12.568333 };
// The street outside lies `metres` north of the point in the middle of the grounds.
const walk = async (stop, metres, areaPoints = areaPointsOf([table, stop])) => {
  const street = [stop.lng, stop.lat + metres / 111195];
  const walkingRouter = createBoundedWalkingRouter(config, { fetchImpl: async () => new Response(JSON.stringify({ code: 'Ok',
    routes: [{ distance: 1300, duration: 960, legs: [{ distance: 1300, duration: 960 }],
      geometry: { type: 'LineString', coordinates: [[table.lng, table.lat], street] } }],
    waypoints: [{ location: [table.lng, table.lat], distance: 0 }, { location: street, distance: metres }] })) });
  return validateAgnosticWalkingOrder({ stops: [table, stop], walkingRouter, walkingConfig: { ...config, areaPoints } });
};

test('a walk to gated grounds ends at the street outside, and the rest is counted but not drawn', async () => {
  const { valid, result } = await walk(grounds, 130);
  assert.equal(valid, true);
  assert.deepEqual([result.source, result.mode, result.fallbackUsed], ['osrm', 'walking', false]);
  assert.equal(result.estimatedKm, 1.5, '1.3 km of street and 0.16 km inside');
  assert.equal(result.legs[0].estimated_walk_minutes, 18);
  assert.notEqual(result.pathPoints.at(-1).lat, grounds.lat);
});

test('a door, an unknown place and distant grounds still get no such walk', async () => {
  assert.equal((await walk({ ...grounds, type: 'restaurant' }, 130)).result.fallbackUsed, true);
  assert.equal((await walk(grounds, 130, new Set())).result.fallbackUsed, true);
  assert.equal((await walk(grounds, 350)).result.fallbackUsed, true);
});

test('a place close to its street keeps the measured distance', async () => {
  assert.equal((await walk(grounds, 60)).result.estimatedKm, 1.3);
});
