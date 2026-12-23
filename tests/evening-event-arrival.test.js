'use strict';
// Review, 23 Dec 2026: the evening's last stop was a concert that had ended
// before the day could get there. Both the engine and the response path weave
// events, so the refusal is checked on the published day.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildApp } = require('../server/app');
const { makeLoader, requestJson } = require('./helpers/planner-reservoir-compare');

const DATE = '2026-10-01';
const base = { lat: 55.6, lng: 13.0 };
const at = (north, east) => ({ lat: base.lat + north / 111320, lng: base.lng + east / (111320 * Math.cos(base.lat * Math.PI / 180)) });
const place = (id, type, north, east, extra = {}) => ({ id, name: `Source ${id}`, type, ...at(north, east), tags: [type],
  sources: [{ provider: 'osm', family: 'map', tier: 'inferred', url: `https://www.openstreetmap.org/node/${id}` }], ...extra });
const RECORDS = [place('museum', 'museum', 0, 0), place('gallery', 'museum', 60, 0),
  place('restaurant', 'restaurant', 200, 100, { opening_hours: 'Mo-Su 11:00-23:00' }),
  place('lift', 'viewpoint', -600, 300), place('hill', 'viewpoint', -1000, 1500)];
const concert = (extra = {}) => ({ id: 'concert', title: 'Evening concert', ...at(100, 0), starts_at: '2026-10-01T17:00:00Z',
  ends_at: '2026-10-01T18:00:00Z', timezone: 'Europe/Stockholm', timing_relevance: 'tonight', cultural_tier: 'cultural',
  salience_score: 9, source_label: 'Listing', source_url: 'https://example.org/concert', route_eligible: true, ...extra });

async function compose({ event = concert(), clock = '2026-10-01T16:28:00Z', timezone = 'Europe/Stockholm', extra = {} } = {}) {
  const server = buildApp({ openDataLoader: makeLoader(RECORDS), weatherProvider: async () => null, clock: () => new Date(clock),
    walkingRouter: null, walkingConfig: null,
    eventSupply: async () => ({ coverage: 'covered', feed: { id: 'f', label: 'Feed', license: 'CC-BY 4.0' }, tonight: [event].flat(), this_week: [] }),
    placeResolver: async () => [{ label: 'Fixture place', ...base, confidence: 'high', provenance: 'test_resolver',
      ...(timezone ? { timezone } : {}) }],
  }).listen(0);
  try {
    const response = await requestJson(server, { path: '/api/route-recommendations?lang=en', body: {
      place: 'Fixture place', dates: [DATE], preferences: ['food', 'culture', 'views'], day_rhythm: 'balanced',
      distance_mode: 'no_limit', start: { type: 'auto' }, end: { type: 'auto' }, home_base: { type: 'auto' },
      experimental_agnostic_route_output: 1, include_external_candidates: 1, agnostic_engine_compose: 1, ...extra } });
    assert.equal(response.status, 200);
    const stops = response.body.days[0]?.primary_route?.main_stops;
    assert.ok(stops, JSON.stringify(response.body).slice(0, 1500));
    return { body: response.body, stops, live: stops.find(stop => stop.is_live_event === true) };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('a concert over before the day gets there is a Live suggestion, not the last stop', async () => {
  const { body, stops, live } = await compose();
  assert.equal(live, undefined, stops.map(stop => stop.label).join(' > '));
  const withoutEnd = await compose({ event: concert({ ends_at: null }) });
  assert.deepEqual(stops.map(stop => stop.id), withoutEnd.stops.filter(stop => !stop.is_live_event).map(stop => stop.id),
    'the places are the same');
  assert.equal(body.live_events.tonight[0].id, 'concert');
  assert.equal(body.place_structure.district_day.evening_event.id, 'concert');
  assert.notEqual(body.place_structure.district_day.evening_event.woven_into_route, true);
});

test('a concert that lasts past the arrival, or states no end, is still the last stop', async () => {
  assert.ok((await compose({ event: concert({ ends_at: '2026-10-01T21:00:00Z' }) })).live);
  assert.ok((await compose({ event: concert({ ends_at: null }) })).live);
});

test('tomorrow and a day without a trusted clock are planned as before', async () => {
  assert.ok((await compose({ clock: '2026-09-30T16:28:00Z' })).live);
  assert.ok((await compose({ timezone: null })).live);
});

test('a kept concert stays and the stop says that the visit does not fit', async () => {
  const id = (await compose({ event: concert({ ends_at: null }) })).live.live_occurrence_id;
  assert.ok(id);
  const { live } = await compose({ extra: { live_event_choices: [{ occurrence_id: id, action: 'keep' }] } });
  assert.equal(live?.event_id, 'concert');
  assert.deepEqual(live.arrival_hours, { status: 'ended', opens: null, basis: 'planning_estimate' });
});

const removeStop = (stops, id) => {
  const kept = stops.map(stop => stop.id).filter(stop => stop !== id);
  return { day_edit: { version: 1, action: 'remove', candidate_id: id, retained_candidate_ids: kept, target_stop_count: kept.length,
    slot_index: stops.findIndex(stop => stop.id === id), replacement_preference: null, removed_candidate_ids: [id] } };
};

// The page sends every stop of the day it shows. Refusing the concert refused
// the whole edit, and later also the reload of an edited day.
test('removing a place later in the evening keeps the rest of the day, also a concert now too late', async () => {
  const event = concert({ ends_at: '2026-10-01T19:30:00Z' });
  const before = await compose({ event, clock: '2026-10-01T14:30:00Z' });
  assert.ok(before.live);
  const { body, stops, live } = await compose({ event, clock: '2026-10-01T18:15:00Z', extra: removeStop(before.stops, 'lift') });
  assert.equal(body.agnostic_route_output_experiment.day_edit.status, 'applied');
  assert.deepEqual(stops.map(stop => stop.id).sort(), before.stops.map(stop => stop.id).filter(id => id !== 'lift').sort());
  assert.equal(live.arrival_hours.status, 'ended');
});

test('an edit keeps the later concert that the day chose because the first is over', async () => {
  const jazz = extra => concert({ title: `Jazz concert ${extra.id}`, tags: ['music', 'concert'], ...extra });
  const event = [jazz({ id: 'early', ends_at: '2026-10-01T18:10:00Z' }),
    jazz({ id: 'late', starts_at: '2026-10-01T19:00:00Z', ends_at: '2026-10-01T22:30:00Z', salience_score: 8 })];
  const preferences = ['food', 'culture', 'views', 'live_music'];
  const before = await compose({ event, extra: { preferences } });
  assert.equal(before.live?.event_id, 'late');
  const { stops } = await compose({ event, extra: { preferences, ...removeStop(before.stops, 'gallery') } });
  assert.deepEqual(stops.map(stop => stop.id).sort(), before.stops.map(stop => stop.id).filter(id => id !== 'gallery').sort());
});
