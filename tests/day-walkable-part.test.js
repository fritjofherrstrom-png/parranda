'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { anchor, record, compose } = require('./helpers/day-composition-fixtures');
const { candidatesOfWalkablePart } = require('../server/planner/walkable-part');

// Two shores 2.4 km apart as the crow flies and 14.7 km apart on foot: near
// enough to choose from, too far to walk between.
const STRAIT = anchor.lat + 0.011;
const shore = (prefix, lat, types) => types.map((type, index) => record(`${prefix}-${type}-${index}`, type, 0,
  { lat: lat + index * 0.0012, lng: anchor.lng + (index % 2) * 0.002 }));
const near = () => shore('near', anchor.lat, ['museum', 'restaurant', 'viewpoint', 'cafe']);
const far = () => shore('far', anchor.lat + 0.0216, ['gallery', 'museum', 'restaurant', 'viewpoint', 'church']);
const sides = stops => [...new Set(stops.map(stop => stop.id.split('-')[0]))];

function straitRouter(calls, { estimateAfter = Infinity } = {}) {
  return async points => {
    calls.push(points.length);
    const estimated = calls.length > estimateAfter;
    const legs = points.slice(1).map((point, index) => {
      const from = points[index];
      const crosses = (from.lat < STRAIT) !== (point.lat < STRAIT);
      const km = crosses ? 14.7 : Number((Math.hypot((point.lat - from.lat) * 111, (point.lng - from.lng) * 63) * 1.2).toFixed(1));
      return { from_label: from.label, to_label: point.label, distance_km: km, estimated_walk_minutes: Math.round(km * 12) };
    });
    return { source: estimated ? 'heuristic' : 'osrm', mode: 'walking', fallbackUsed: estimated,
      estimatedKm: Number(legs.reduce((sum, leg) => sum + leg.distance_km, 0).toFixed(1)), legs,
      pathPoints: points.map(({ lat, lng }) => ({ lat, lng })) };
  };
}
const STREETS = { walkingConfig: { defaultProvider: 'osrm', transportMode: 'foot' } };
const PICKS = ['food', 'culture', 'views'];

test('a day across a strait nobody walks around becomes a day on the side where the traveller is', async () => {
  const calls = [];
  const day = await compose([...near(), ...far()], PICKS, { ...STREETS, walkingRouter: straitRouter(calls) });
  assert.ok(calls.length >= 2, 'the first day was measured and refused');
  assert.ok(day.stops.length >= 3, day.stops.map(stop => stop.id).join());
  assert.deepEqual(sides(day.stops), ['near']);
  assert.equal(day.experiment.eligibility.eligible, true);
  assert.ok(day.route.longest_leg_km <= 6 && day.route.geometry_source === 'osrm', 'on its own measured walk');
});

test('a place the traveller holds on to decides the side', async () => {
  const pinned = far()[0].id;
  const from = anchorMode => compose([...near(), ...far()], PICKS,
    { ...STREETS, anchorMode, placeLabel: 'Two Shores', walkingRouter: straitRouter([]), pinnedStopIds: [pinned] });
  const named = await from('place');
  assert.ok(named.stops.some(stop => stop.id === pinned), named.stops.map(stop => stop.id).join());
  assert.deepEqual(sides(named.stops), ['far']);
  // A day from where the traveller stands begins and ends there. The place they
  // hold on to is then too far, and is not quietly left out.
  assert.equal((await from('coordinates')).stops.length, 0);
});

test('a measured refusal is never answered with an estimate', async () => {
  const calls = [];
  const day = await compose([...near(), ...far()], PICKS,
    { ...STREETS, walkingRouter: straitRouter(calls, { estimateAfter: 1 }) });
  assert.ok(calls.length >= 2);
  assert.equal(day.stops.length, 0);
  assert.ok(day.experiment.walking_validation.blockers.includes('walking_budget_exceeded') ||
    day.experiment.walking_validation.blockers.includes('walking_leg_budget_exceeded'));
});

test('the day is cut where the walk breaks', () => {
  const point = (id, km) => ({ id, lat: km / 111, lng: 0 });
  const points = [point('a', 0), point('b', 1), point('c', 4), point('d', 5)];
  const candidates = [...points, point('near-b', 1.4), point('near-c', 3.6)];
  const origin = { lat: 0, lng: 0 };
  const refused = (legs_km, blocker = 'walking_leg_budget_exceeded') =>
    ({ valid: false, blockers: [blocker], checks: { max_leg_budget_km: 6 }, legs_km });
  const ids = options => candidatesOfWalkablePart({ points, candidates, origin, ...options })?.map(({ id }) => id) ?? null;

  assert.deepEqual(ids({ walking: refused([1, 12, 1]) }), ['a', 'b', 'near-b'], 'the side of the start');
  assert.deepEqual(ids({ walking: refused([1, 12, 1]), pins: ['d'] }), ['c', 'd', 'near-c'], 'the side of the pin');
  assert.equal(ids({ walking: refused([1, 12, 1]), pins: ['a', 'd'] }), null, 'pins on both sides: nothing to choose');
  assert.deepEqual(ids({ walking: refused([5, 5.5, 5], 'walking_budget_exceeded') }), ['a', 'b', 'near-b'],
    'too long in all breaks at the longest leg');
  // A tower alone on the cliff above the start, and the village below it.
  const cliff = { points: [point('tower', 0), point('b', 0.5), point('c', 1)], walking: refused([9, 1]) };
  assert.deepEqual(ids({ ...cliff, candidates: cliff.points }), ['b', 'c'], 'one place is no day: the next part is');
  assert.equal(ids({ ...cliff, candidates: cliff.points, startsAtOrigin: true }), null, 'unless the day starts up there');
  assert.equal(ids({ walking: { ...refused([1, 12, 1]), blockers: ['walking_route_unavailable'] } }), null,
    'a walk nobody could measure says nothing about sides');
  assert.equal(ids({ walking: { ...refused([1, 12, 1]), legs_km: undefined } }), null);
});
