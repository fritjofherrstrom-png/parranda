'use strict';
// Two different days that look alike: the map refused to answer, so every kind
// but the directory's restaurants is missing; or the map answered, and there is
// nothing else there. The first is read another way before the day is settled,
// the second is a shorter honest day. All places here are invented.
const assert = require('node:assert/strict');
const test = require('node:test');
const { composeOpenDataLoaders, createMapGraphSource, createOpenDataLoader } = require('../server/place-candidates/open-data-loader');
const { graphQuery, mapGraphPlaces, OSM_GRAPH_ENDPOINT } = require('../server/place-candidates/osm-graph-source');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { isHotFood } = require('../server/planner/mealtimes');
const { anchor, compose } = require('./helpers/day-composition-fixtures');

const PREFERENCES = ['food', 'culture', 'views'];
const KEY = 'https://www.openstreetmap.org/wiki/Key:';
const north = metres => anchor.lat + metres / 111320;
const show = stops => stops.map(stop => `${stop.type}:${stop.name || stop.label || stop.id}`).join(' → ') || '(no day)';

const directory = () => {
  const row = (id, type, metres) => ({ id: `overture-${id}`, name: id, type, lat: north(metres), lng: anchor.lng, tags: [],
    sources: [{ provider: 'overture', family: 'open_directory', tier: 'inferred', url: 'https://overturemaps.org/' }] });
  return [30, 100, 130, 180, 250, 270, 420, 510, 640].map((metres, index) => row(`Table ${index}`, 'restaurant', metres))
    .concat(row('Coffee', 'cafe', 90), row('Bar', 'bar', 230), row('Beach far away', 'beach', 4440));
};
const directorySource = rows => ({ eager: true, load: async () => rows(), readCached: () => rows() });

// What the planet graph prints: one row per object and tag, and its centre.
function graphAnswer(objects) {
  return { results: { bindings: objects.flatMap(({ type = 'node', id, metres, tags }) => Object.entries(tags).map(([key, value]) => ({
    o: { value: `https://www.openstreetmap.org/${type}/${id}` }, c: { value: `POINT(${anchor.lng} ${north(metres)})` },
    p: { value: KEY + key }, v: { value } }))) } };
}
const SIGHTS = [
  { id: 1, metres: 80, tags: { name: 'Town Museum', tourism: 'museum', 'name:en': 'Town Museum' } },
  { type: 'way', id: 2, metres: 220, tags: { name: 'Old Pier', man_made: 'pier' } },
  { id: 3, metres: 300, tags: { name: 'Lookout', tourism: 'viewpoint' } },
];
const ok = payload => ({ ok: true, status: 200, json: async () => payload });

// `map`: what Overpass does; `graph`: what the planet graph does, in turn.
function sources({ map, graph = [], clock = { now: 0 }, rows = directory, cache = null }) {
  const asked = { map: 0, graph: [] };
  const osm = createOpenDataLoader({ endpoint: 'https://map.invalid/', fetcher: async () => { asked.map += 1; return map(); } });
  const mapGraphSource = createMapGraphSource({ now: () => clock.now, cache, fetcher: async (url, { body }) => {
    assert.equal(url, OSM_GRAPH_ENDPOINT);
    asked.graph.push(new URLSearchParams(body).get('query'));
    return graph[Math.min(asked.graph.length, graph.length) - 1]();
  } });
  return { asked, loader: composeOpenDataLoaders(osm, null, directorySource(rows), null, { mapGraphSource }) };
}
const refused = () => ({ ok: false, status: 429, headers: { get: () => null } });
const request = { ...anchor, requestedIntents: PREFERENCES, dayRhythm: 'balanced' };
const dayFrom = (loader, options = {}) => compose([], PREFERENCES, { dayRhythm: 'balanced', openDataLoader: loader, ...options });
const reached = day => new Set(day.stops.flatMap(stop => [...stop.covered_preferences, ...stop.partial_preferences]));

test('the map refused: the missing kinds are read from its planet graph, and the day has them', async () => {
  const { loader, asked } = sources({ map: refused, graph: [() => ok(graphAnswer(SIGHTS))] });
  const day = await dayFrom(loader);
  for (const name of ['Town Museum', 'Lookout']) assert.ok(day.stops.some(stop => (stop.name || stop.label) === name), show(day.stops));
  assert.deepEqual([...reached(day)].sort(), ['food', 'museums', 'scenic']);
  assert.equal(day.stops.filter(isHotFood).length <= 2, true, show(day.stops));
  assert.equal(asked.graph.length, 1, 'one question');
  assert.ok(!/"restaurant"/.test(asked.graph[0]) && /"museum"/.test(asked.graph[0]) && /"viewpoint"/.test(asked.graph[0]),
    'only the kinds that are missing are asked for');
  assert.ok(day.stops.every(stop => stop.provisional === true), 'a second reading is no second source');
});

test('the failed map read stays reported as failed', async () => {
  const { loader } = sources({ map: refused, graph: [() => ok(graphAnswer(SIGHTS))] });
  const rows = await loader(request);
  assert.equal(rows.loader_error, 'http_non_200');
  const museum = rows.find(row => row.name === 'Town Museum');
  assert.equal(museum.id, 'osm-node-1');
  assert.deepEqual(museum.sources.map(source => source.family), ['map']);
});

test('the map answered and the kinds do not exist: nothing more is asked, the day is short', async () => {
  const { loader, asked } = sources({ map: () => ok({ elements: [] }), graph: [() => { throw new Error('asked about a map that answered'); }] });
  const day = await dayFrom(loader);
  assert.ok(asked.map > 0);
  assert.equal(asked.graph.length, 0);
  assert.equal(day.stops.filter(isHotFood).length, 2, show(day.stops));
  assert.equal(day.stops.length, 3, show(day.stops));
  assert.equal((await loader(request)).loader_error, null);
});

test('both readings refused: still a coffee, a lunch and a dinner, and the failure is known', async () => {
  const { loader } = sources({ map: refused, graph: [refused] });
  const day = await dayFrom(loader);
  assert.equal(day.stops.length, 3, show(day.stops));
  assert.equal(day.stops.filter(isHotFood).length, 2, show(day.stops));
  assert.equal((await loader(request)).loader_error, 'provider_rate_limited', 'asked again at once, the map is left alone');
});

// The same two days through the real endpoint, as the page asks for them.
test('/api/route-recommendations: refused and absent kinds make two different days, and neither is a row of tables', async () => {
  const { buildApp } = require('../server/app');
  const { requestJson, mockStableWeatherFetch } = require('./helpers/planner-reservoir-compare');
  const original = global.fetch;
  global.fetch = mockStableWeatherFetch();
  const ask = async loader => {
    const server = buildApp({ openDataLoader: loader }).listen(0);
    try {
      const { body } = await requestJson(server, { path: '/api/route-recommendations?lang=sv&experimental_agnostic_route_output=1&agnostic_engine_compose=1',
        body: { city: 'atlantis-unknown-place', place: 'Atlantis', ...anchor, dates: ['2026-05-25'], preferences: PREFERENCES,
          distance_mode: 'no_limit', day_rhythm: 'balanced', include_external_candidates: 1 } });
      return { stops: body.days[0].primary_route.main_stops, error: body.agnostic_route_output_experiment.source_status.error };
    } finally { await new Promise(resolve => server.close(resolve)); }
  };
  try {
    const refusedDay = await ask(sources({ map: refused, graph: [() => ok(graphAnswer(SIGHTS))] }).loader);
    const absentDay = await ask(sources({ map: () => ok({ elements: [] }) }).loader);
    assert.ok(refusedDay.stops.some(stop => stop.type === 'museum') && refusedDay.stops.some(stop => stop.type === 'viewpoint'), show(refusedDay.stops));
    for (const { stops } of [refusedDay, absentDay]) assert.ok(stops.filter(isHotFood).length <= 2, show(stops));
    assert.equal(absentDay.stops.length, 3, show(absentDay.stops));
    assert.ok(refusedDay.error, 'the page can still say that a source failed');
    assert.equal(absentDay.error, null, 'and never says it of a map that answered');
  } finally { global.fetch = original; }
});

test('a refusal is obeyed: the graph is left alone for a minute, then asked again', async () => {
  const clock = { now: 1_000_000 };
  const { loader, asked } = sources({ map: refused, graph: [refused, () => ok(graphAnswer(SIGHTS))], clock });
  await loader(request);
  await loader(request);
  assert.equal(asked.graph.length, 1);
  clock.now += 61_000;
  const rows = await loader(request);
  assert.equal(asked.graph.length, 2);
  assert.ok(rows.some(row => row.name === 'Town Museum'));
});

test('kinds the first circle lacks are asked for once more, as far as the map is ever asked', async () => {
  const far = [{ id: 9, metres: 3600, tags: { name: 'Far Lookout', tourism: 'viewpoint' } }];
  const { loader, asked } = sources({ map: refused, graph: [() => ok(graphAnswer(SIGHTS.slice(0, 1))), () => ok(graphAnswer(far))] });
  const rows = await loader(request);
  assert.equal(asked.graph.length, 2);
  assert.match(asked.graph[0], /<= 2000\)/);
  assert.match(asked.graph[1], /<= 5000\)/);
  assert.ok(!/"museum"/.test(asked.graph[1]), 'the museum was found');
  assert.ok(rows.some(row => row.name === 'Far Lookout'));
});

test('a directory that already holds every kind is not asked around', async () => {
  const whole = () => [...directory(), ...[['Hall', 'museum', 60], ['Hill', 'viewpoint', 140]].map(([name, type, metres]) =>
    ({ id: `overture-${name}`, name, type, lat: north(metres), lng: anchor.lng, tags: [],
      sources: [{ provider: 'overture', family: 'open_directory', tier: 'inferred', url: 'https://overturemaps.org/' }] }))];
  const { loader, asked } = sources({ map: refused, graph: [() => ok(graphAnswer(SIGHTS))], rows: whole });
  await loader(request);
  assert.equal(asked.graph.length, 0);
});

test('a map still unanswered when the day has to be made counts as missing too', async () => {
  const asked = [];
  const mapGraphSource = createMapGraphSource({ fetcher: async (_url, { body }) => { asked.push(body); return ok(graphAnswer(SIGHTS)); } });
  const loader = composeOpenDataLoaders(() => new Promise(() => {}), null, directorySource(directory), null, { mapGraphSource, primaryWaitMs: 20 });
  const rows = await loader(request);
  assert.equal(asked.length, 1);
  assert.ok(rows.some(row => row.name === 'Lookout'));
});

test('an answer is kept for the place, a failure never is', async () => {
  const cache = createSourceCache({ namespace: 'osm-graph-test' });
  const clock = { now: 0 };
  const { loader, asked } = sources({ map: refused, clock, cache, graph: [refused, () => ok(graphAnswer(SIGHTS))] });
  await loader(request);
  clock.now += 61_000;
  await loader(request);
  await loader(request);
  assert.equal(asked.graph.length, 2);
});

test('the answer is read strictly: a place needs a name, a centre and a tag the map rules know', () => {
  const payload = graphAnswer([...SIGHTS, { id: 4, metres: 10, tags: { tourism: 'museum' } }, { id: 5, metres: 10, tags: { name: 'Post', amenity: 'post_office' } }]);
  payload.results.bindings.push({ o: { value: 'https://www.openstreetmap.org/node/6' }, p: { value: `${KEY}name` }, v: { value: 'Nowhere' } });
  assert.deepEqual(mapGraphPlaces(payload).map(element => `${element.type}/${element.id}`), ['node/1', 'way/2', 'node/3', 'node/4', 'node/5']);
  assert.deepEqual(mapGraphPlaces(null), []);
  assert.deepEqual(mapGraphPlaces({ results: { bindings: [{}] } }), []);
});

test('a qualified tag is asked for as the map rules state it', () => {
  const query = graphQuery({ lat: 1, lng: 2, radiusM: 500, groups: [[{ key: 'shop', value: 'clothes', and: { second_hand: 'only' } }]] });
  assert.match(query, /\?o k:shop "clothes" \. \?o k:second_hand "only" \./);
  assert.match(query, /POINT\(2 1\)/);
});
