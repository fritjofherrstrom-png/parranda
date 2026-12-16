'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { buildApp } = require('../server/app');
const { createOperatorVisitEnricher } = require('../server/place-candidates/operator-visit-evidence');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { externalRecord } = require('./helpers/planner-reservoir-compare');

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const records = freeze(Array.from({ length: 3 }, (_, i) => ({
  ...externalRecord(`month-season-${i}`, `Season Museum ${i}`, 'museum', 55.6 + i * .001, 13, ['museum']),
  website: `https://season-museum-${i}.example/`,
})));
const sourcePage = row => `<html><head><title>${row.name} – Owner</title></head><body><main><h1>${row.name}</h1><h2>Opening hours</h2><h3>October-April</h3><p>Monday-Sunday ${row.id === records[0].id ? '11:00-16:00' : '18:00-23:00'}</p></main></body></html>`;

async function fixture(t, clock = '2026-10-01T18:30:00Z') {
  let collections = 0;
  const requests = [], writes = [];
  // Every intent gets exactly one frozen acquisition snapshot; hours replay
  // must never call this loader a second time for that intent.
  const loader = async () => { collections++; return records; };
  const hoursCache = createSourceCache();
  const set = hoursCache.set.bind(hoursCache);
  hoursCache.set = (key, value) => { writes.push({ key, value }); return set(key, value); };
  loader.enrich = createOperatorVisitEnricher({
    cache: createSourceCache(), hoursCache, now: () => Date.parse(clock),
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    fetcher: async url => {
      requests.push(url);
      const row = records.find(record => record.website === url);
      assert.ok(row, 'transport only serves trusted selected websites, never public payload URLs');
      return new Response(sourcePage(row), { headers: { 'Content-Type': 'text/html' } });
    },
  });
  const server = buildApp({ openDataLoader: loader, weatherProvider: async () => null,
    clock: () => new Date(clock),
    placeResolver: async () => [{ label: 'Fixture seasonal place', lat: 55.6, lng: 13,
      timezone: 'Europe/Stockholm', confidence: 'high', provenance: 'fixture' }],
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  return { requests, writes, get collections() { return collections; }, request: async date => {
    const before = collections;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/route-recommendations?lang=sv`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'respond-async' },
      body: JSON.stringify({ place: 'Fixture seasonal place', dates: [date], preferences: ['culture'],
        day_rhythm: 'full', distance_mode: 'no_limit', start: { type: 'auto' }, end: { type: 'auto' },
        home_base: { type: 'auto' }, experimental_agnostic_route_output: 1, include_external_candidates: 1,
        agnostic_engine_compose: 1, website: 'https://attacker.example/', opening_hours: '24/7' }),
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(collections - before, 1, 'one snapshot only, including source-hours recomposition');
    assert.equal(body.days[0].date, date);
    assert.equal(body.agnostic_route_output_experiment.walking_validation.valid, true);
    return body;
  } };
}
const route = body => body.days[0].primary_route;
const stops = body => route(body).main_stops;
const context = body => body.place_structure.district_day.areas.flatMap(area => area.stops);
function knownFact(stop, date, opens, closes) {
  assert.equal(stop.selected_day_hours?.status, 'known', stop.id);
  assert.equal(stop.selected_day_hours.date, date);
  assert.equal(stop.selected_day_hours.timezone, 'Europe/Stockholm');
  assert.deepEqual(stop.selected_day_hours.windows, [{ opens, closes }]);
  assert.equal(stop.selected_day_hours.source_url, records.find(row => row.id === stop.id).website);
  assert.equal(stop.open_now, undefined);
}

test('real HTTP excludes known daytime seasonal hours tonight, retains late hours, and reprojects cached source for tomorrow and summer', async t => {
  const f = await fixture(t);
  const tonight = await f.request('2026-10-01');
  assert.equal(route(tonight).anchored_to_local_time, true);
  assert.deepEqual(stops(tonight).map(stop => stop.id).sort(), [records[1].id, records[2].id]);
  knownFact(context(tonight).find(stop => stop.id === records[0].id), '2026-10-01', '11:00', '16:00');
  for (const stop of stops(tonight)) knownFact(stop, '2026-10-01', '18:00', '23:00');
  assert.equal(f.collections, 1);
  assert.equal(f.requests.length, 3);
  assert.equal(f.writes.length, 3);
  assert.ok(f.writes.every(({ value }) => value.rules?.[0]?.validity?.from === '10-01' &&
    value.rules[0].validity.through === '04-30'), 'cache stores source-scoped calendars, not date projections');

  const tomorrow = await f.request('2026-10-02');
  assert.deepEqual(stops(tomorrow).map(stop => stop.id).sort(), records.map(row => row.id));
  knownFact(stops(tomorrow).find(stop => stop.id === records[0].id), '2026-10-02', '11:00', '16:00');
  const summer = await f.request('2027-06-01');
  assert.deepEqual(stops(summer).map(stop => stop.id).sort(), records.map(row => row.id));
  assert.ok(stops(summer).every(stop => stop.selected_day_hours === undefined && stop.open_now === undefined),
    'outside the supported season there is no invented selected-day schedule');
  assert.equal(f.collections, 3, 'one acquisition per independent HTTP intent, never a replay acquisition');
  assert.equal(f.requests.length, 3, 'new selected dates only project the same cached source');
  assert.equal(f.writes.length, 3, 'projection never renews source observation');
  assert.deepEqual(records.map(row => row.selected_hours_calendar), [undefined, undefined, undefined], 'frozen supply remains unchanged');
});

test('real HTTP on a summer evening keeps unknown requested culture with its existing caveat', async t => {
  const f = await fixture(t, '2026-06-01T18:30:00Z');
  const summer = await f.request('2026-06-01');
  assert.deepEqual(stops(summer).map(stop => stop.id).sort(), records.map(row => row.id));
  assert.equal(route(summer).anchored_to_local_time, true);
  assert.deepEqual(route(summer).unconfirmed_tonight_preferences, ['museums']);
  assert.ok(route(summer).caveats.includes('picks_unconfirmed_tonight'));
  assert.ok(stops(summer).every(stop => stop.selected_day_hours === undefined && stop.open_now === undefined));
  assert.equal(f.collections, 1);
  assert.equal(f.requests.length, 3);
});
