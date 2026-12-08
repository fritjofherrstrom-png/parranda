'use strict';

// "Lokalt först 1": where a local extract covers the disc, every mapped place
// in it reaches the existing client-side ranker. Before, each category group
// printed only its first ~limit*6/groups elements in ascending OSM id, so a
// place mapped recently (a high id) behind enough older ones of its kind was
// never seen, however near, open and independent it was. Live Overpass and
// walking-budget requests keep that bounded plan unchanged (a whole-disc live
// query timed out server-side; the budget frontier is quadratic in the disc).
// These worlds are synthetic and offline.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createOpenDataLoader,
  buildOverpassQuery,
  mapOverpassResponse,
  budgetAwareRadiusKm,
  OSM_GROUP_ELEMENT_CEILING,
} = require('../server/place-candidates/open-data-loader');
const { createOsmExtractStore } = require('../server/place-candidates/osm-extract-store');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { writeExtractStore } = require('../scripts/build-osm-extract');
const { resolveTrustedHelpers } = require('../server/planner/agnostic-route-output');
const { createOverpassEmulator, walkingBand } = require('./helpers/dense-centre-fixture');

const ANCHOR = { lat: 46, lng: 8 };
const ENDPOINT = 'https://emulated.invalid/api/interpreter';
const DEFAULT_LIMIT = 25;
// The bounded plan's fetch breadth for one anchor (min(limit*6, 150)).
const BOUNDED_BREADTH = 150;
const YOUNG_CAFE_ID = 9_100_000_000;
const YOUNG_CAFE = `osm-node-${YOUNG_CAFE_ID}`;
const TAGS = {
  cafe: ['amenity', 'cafe', 'node'],
  restaurant: ['amenity', 'restaurant', 'node'],
  bar: ['amenity', 'bar', 'node'],
  museum: ['tourism', 'museum', 'node'],
  park: ['leisure', 'park', 'way'],
};
const COVERAGE = [{ outer: [[7.5, 45.6], [8.5, 45.6], [8.5, 46.4], [7.5, 46.4]], holes: [] }];

const offset = (origin, northM, eastM) => ({
  lat: origin.lat + northM / 111_195,
  lng: origin.lng + eastM / (111_195 * Math.cos((origin.lat * Math.PI) / 180)),
});
const place = (category, osmId, name, at, osmTags = {}) => ({ category, osmId, name, ...at, osmTags });
const OPEN = { opening_hours: 'Mo-Su 07:00-22:00' };
async function ask(fetcher, query) {
  const response = await fetcher(ENDPOINT, { body: `data=${encodeURIComponent(query)}` });
  return response.json();
}
const perCategoryOf = query => [...new Set([...query.matchAll(/out center (\d+);/g)].map(match => Number(match[1])))];

// 40 older cafés 0.6–1.4 km out, a varied older town around them, and one
// café mapped yesterday 40 m from the anchor: open, independent, nearest.
function town() {
  const places = [];
  for (let i = 0; i < 40; i += 1) {
    const bearing = (i / 40) * 2 * Math.PI;
    const metres = 600 + (i % 9) * 100;
    places.push(place('cafe', 1000 + i, `Kaffe ${i}`, offset(ANCHOR, Math.cos(bearing) * metres, Math.sin(bearing) * metres), OPEN));
  }
  ['restaurant', 'bar', 'museum', 'park'].forEach((category, c) => {
    for (let i = 0; i < 4; i += 1) places.push(place(category, 200 + c * 10 + i, `${category} ${i}`, offset(ANCHOR, 300 + i * 120, c * 150), OPEN));
  });
  places.push(place('cafe', YOUNG_CAFE_ID, 'Ny kaffebar', offset(ANCHOR, 40, 0), OPEN));
  return places;
}
function elementsOf(places) {
  return places.map(({ category, osmId, name, lat, lng, osmTags }) => {
    const [key, value, type] = TAGS[category];
    const tags = { name, [key]: value, ...osmTags };
    return type === 'node' ? { type, id: osmId, lat, lon: lng, tags } : { type, id: osmId, center: { lat, lon: lng }, tags };
  });
}
// A real extract store on disk, recording every plan it is asked.
function storeFor(elements, t, coverage = COVERAGE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-first-disc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeExtractStore({ outDir: dir, region: 'testland', dataTimestamp: '2026-11-23T00:00:00Z', elements, coverage });
  const store = createOsmExtractStore({ dir });
  const plans = [];
  return { plans, answer: (plan) => { plans.push(plan); return store.answer(plan); }, acceptsSnapshot: store.acceptsSnapshot };
}
const noProvider = async () => assert.fail('a covered place never asks the provider');

for (const [label, requestedIntents] of [['default (no interests)', []], ['focused cafes', ['cafes']]]) {
  test(`${label}: a covered disc reaches the ranker whole; the live plan is unchanged`, async (t) => {
    const places = town();
    const request = { ...ANCHOR, requestedIntents, dayRhythm: 'balanced' };
    const radiusM = 3000; // balanced rhythm, no walking band
    const { fetcher, stats } = createOverpassEmulator(places);

    // The bounded plan (main's query text) prints only the oldest cafés, so
    // the young one is never seen on live Overpass.
    const bounded = buildOverpassQuery({ ...ANCHOR, radiusM, limit: BOUNDED_BREADTH, focusedIntents: requestedIntents });
    const [boundedCut] = perCategoryOf(bounded);
    assert.ok(boundedCut < 40, `precondition: 40 older cafés fill the bounded ${boundedCut}-element group`);
    const queries = [];
    const live = await createOpenDataLoader({ endpoint: ENDPOINT, fetcher: async (url, options) => {
      queries.push(decodeURIComponent(String(options.body).replace(/^data=/, '')));
      return fetcher(url, options);
    } })(request);
    assert.equal(queries[0], bounded, 'live Overpass is asked the bounded plan, byte for byte');
    assert.equal(live.some(r => r.id === YOUNG_CAFE), false, 'the live id cut still hides it (known limit)');

    // Extract path: the whole disc, no provider call, and the unchanged ranker keeps it.
    const store = storeFor(elementsOf(places), t);
    const local = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(request);
    assert.ok(local.some(r => r.id === YOUNG_CAFE), 'the young café is a loader candidate');
    assert.equal(store.plans[0].perCategory, OSM_GROUP_ELEMENT_CEILING);
    assert.equal(store.plans[0].groups.every(group => group.named), true);
    assert.equal(local.loader_metadata.source_cut, undefined, 'no safety bound bit');

    // Parity: the same whole-disc plan asked of Overpass prints the same disc.
    const calls = stats.calls;
    const whole = buildOverpassQuery({ ...ANCHOR, radiusM, focusedIntents: requestedIntents, wholeDisc: true });
    assert.deepEqual(perCategoryOf(whole), [OSM_GROUP_ELEMENT_CEILING]);
    const overpassRecords = mapOverpassResponse(await ask(fetcher, whole), DEFAULT_LIMIT,
      { origin: ANCHOR, requestedIntents });
    assert.deepEqual(local.map(r => r.id), overpassRecords.map(r => r.id), 'extract and Overpass keep identical candidates');
    assert.equal(stats.calls, calls + 1);
  });
}

test('whole-disc plan: unnamed features never take a group slot on either path', async (t) => {
  const named = elementsOf(town());
  const unnamed = Array.from({ length: 30 }, (_, i) => ({ type: 'way', id: 10 + i,
    center: { lat: ANCHOR.lat + i * 0.0001, lon: ANCHOR.lng }, tags: { leisure: 'park' } }));
  const whole = buildOverpassQuery({ ...ANCHOR, radiusM: 1500, wholeDisc: true });
  assert.equal((whole.match(/\(around:/g) || []).length, (whole.match(/\["name"\]\(around:/g) || []).length,
    'every whole-disc selector carries the name filter');
  const bounded = buildOverpassQuery({ ...ANCHOR, radiusM: 1500, limit: BOUNDED_BREADTH });
  assert.ok(bounded.includes('node["amenity"="cafe"](around:1500,46,8);'), 'the bounded plan is unchanged');
  const store = storeFor([...named, ...unnamed], t);
  const answered = store.answer({ anchors: [ANCHOR], radiusM: 1500, perCategory: OSM_GROUP_ELEMENT_CEILING,
    groups: [{ selectors: [{ key: 'leisure', value: 'park' }], named: true }] });
  assert.equal(answered.payload.elements.every(e => e.tags.name), true);
  assert.deepEqual(answered.reached, [], 'a group below its bound is not reported');
  const capped = store.answer({ anchors: [ANCHOR], radiusM: 1500, perCategory: 3,
    groups: [{ selectors: [{ key: 'tourism', value: 'museum' }], named: true },
      { selectors: [{ key: 'amenity', value: 'nightclub' }], named: true }] });
  assert.deepEqual(capped.reached, [0], 'the store counts each group as it prints it');
});

test('regional scout: a dense first anchor cannot crowd the second anchor out of a covered union', async (t) => {
  const scope = { kind: 'region', bounds: { south: 55.3, north: 55.9, west: 14, east: 14.3 } };
  const primary = { lat: 55.6, lng: 14.15 };
  const places = [
    place('cafe', 5, 'Primary 1', offset(primary, 10, 0)),
    place('cafe', 6, 'Primary 2', offset(primary, 30, 0)),
  ];
  const { fetcher } = createOverpassEmulator(places);
  const queries = [];
  const recording = async (url, options) => {
    queries.push(decodeURIComponent(String(options.body).replace(/^data=/, '')));
    return fetcher(url, options);
  };
  const request = { ...primary, requestedIntents: ['food', 'views'], anchorMode: 'place', spatialScope: scope };
  await createOpenDataLoader({ fetcher: recording, endpoint: ENDPOINT })(request);
  const scoutQuery = queries.find(query => new Set(query.match(/around:\d+,[-\d.]+,[-\d.]+/g)).size === 2);
  assert.ok(scoutQuery, 'precondition: a thin primary sends the two-anchor scout');
  assert.deepEqual(perCategoryOf(scoutQuery), [19], 'the live scout keeps the bounded plan');
  const [first, second] = [...new Set(scoutQuery.match(/around:\d+,[-\d.]+,[-\d.]+/g))]
    .map(around => around.split(',')).map(([, lat, lng]) => ({ lat: Number(lat), lng: Number(lng) }));

  // 180 older places around the first anchor; six newer ones around the second.
  for (let i = 0; i < 180; i += 1) {
    const bearing = (i / 180) * 2 * Math.PI;
    places.push(place(i % 3 ? 'cafe' : 'restaurant', 2000 + i, `First ${i}`,
      offset(first, Math.cos(bearing) * (100 + (i % 20) * 50), Math.sin(bearing) * (100 + (i % 20) * 50))));
  }
  for (let i = 0; i < 6; i += 1) {
    places.push(place(i % 2 ? 'cafe' : 'restaurant', 8_000_000_000 + i, `Second ${i}`, offset(second, 50 + i * 80, 0)));
  }
  const store = storeFor(elementsOf(places), t,
    [{ outer: [[13.0, 54.8], [15.3, 54.8], [15.3, 56.4], [13.0, 56.4]], holes: [] }]);
  const records = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(request);
  const scout = records.loader_metadata.regional_scout;
  assert.equal(scout.attempted, true);
  assert.equal(scout.status, `loaded:${180 + 6}`, 'the scout reads both whole discs');
  // Clusters follow the scout's anchor order: the dense first disc is balanced
  // down to the limit, and the second keeps every one of its places.
  assert.deepEqual(scout.clusters.map(c => c.record_count), [DEFAULT_LIMIT, 6],
    'every place of the second disc reaches its own cluster');
});

test('walking-budget requests keep the bounded plan, its cache key and its frontier input', async (t) => {
  const store = storeFor(elementsOf(town()), t);
  const cache = createSourceCache({ ttlMs: 60_000 });
  const band = walkingBand(8);
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider, cache })(
    { ...ANCHOR, requestedIntents: [], walkingTargetBand: band });
  assert.ok(rows.length > 0);
  assert.ok(store.plans.length >= 1);
  for (const plan of store.plans) {
    assert.ok(plan.perCategory < 40, `bounded group size ${plan.perCategory}: the quadratic frontier never sees the whole disc`);
  }
  assert.equal(rows.some(r => r.id === YOUNG_CAFE), false, 'unchanged from main until a sub-quadratic frontier exists');
  const key = `q2:v8:46.000,8.000:r${budgetAwareRadiusKm(band)}:l25:munknown:iall:t8:snone`;
  assert.ok(cache.peek(key), `bounded requests keep their main-era key ${key}`);
});

test('PARRANDA_OSM_WHOLE_DISC=disabled rolls every request back to the bounded plan', async (t) => {
  const store = storeFor(elementsOf(town()), t);
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider, wholeDisc: false })(
    { ...ANCHOR, requestedIntents: [], dayRhythm: 'balanced' });
  assert.equal(rows.some(r => r.id === YOUNG_CAFE), false);
  assert.ok(store.plans.every(plan => plan.perCategory < OSM_GROUP_ELEMENT_CEILING));
});

test('a single interest in a dense covered disc is not thin supply: one pass, no wasted 5 km read', async (t) => {
  const places = town();
  for (let i = 0; i < 60; i += 1) {
    places.push(place('cafe', 3000 + i, `Kafé ${i}`, offset(ANCHOR, 200 + i * 15, -200), OPEN));
  }
  const store = storeFor(elementsOf(places), t);
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(
    { ...ANCHOR, requestedIntents: ['cafes'], dayRhythm: 'balanced' });
  assert.equal(rows.length, DEFAULT_LIMIT);
  assert.ok(new Set(rows.map(r => r.type)).size < 3, 'precondition: the balanced pass keeps one type');
  assert.equal(rows.loader_metadata.expansion_trigger, null, 'the disc holds a varied day: no thin_supply pass');
  assert.equal(store.plans.length, 1, 'one source read');
});

test('a group that reaches the safety ceiling is reported, once, and never silently cut', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const cafes = (count) => Array.from({ length: count }, (_, i) => ({ type: 'node', id: 1 + i,
    lat: ANCHOR.lat + ((i % 100) - 50) * 0.00005, lon: ANCHOR.lng + (Math.floor(i / 100) - 75) * 0.00005,
    tags: { name: `Kaffe ${i}`, amenity: 'cafe' } }));
  const loaderFor = (elements) => createOpenDataLoader({ localSource: storeFor(elements, t), fetcher: noProvider });
  const request = { ...ANCHOR, requestedIntents: [], dayRhythm: 'balanced' };

  const below = await loaderFor(cafes(OSM_GROUP_ELEMENT_CEILING - 1))(request);
  assert.equal(below.loader_metadata.source_cut, undefined);
  assert.equal(warnings.mock.callCount(), 0);

  const atLoader = loaderFor(cafes(OSM_GROUP_ELEMENT_CEILING));
  const at = await atLoader(request);
  assert.deepEqual({ ...at.loader_metadata.source_cut, radius_km: undefined },
    { bound: OSM_GROUP_ELEMENT_CEILING, groups: ['coffee'], order: 'osm_id_ascending', radius_km: undefined });
  assert.ok([3, 5].includes(at.loader_metadata.source_cut.radius_km));
  const warned = warnings.mock.callCount();
  assert.ok(warned >= 1);
  assert.doesNotMatch(String(warnings.mock.calls[0].arguments[0]), /Kaffe/, 'the warning names the anchor bucket only');
  await atLoader(request);
  assert.equal(warnings.mock.callCount(), warned, 'the same cut is reported once');

  // The bound reaches the public collection status the day is built from.
  const resolved = await resolveTrustedHelpers({ externalRequested: true, openDataLoader: atLoader,
    anchor: ANCHOR, dayRhythm: 'balanced' });
  assert.deepEqual(resolved.sourceStatus.collection.source_cut.groups, ['coffee']);
  assert.equal(resolved.sourceStatus.collection.source_cut.bound, OSM_GROUP_ELEMENT_CEILING);
});

test('answers balanced from the old id cut are never replayed as fresh whole-disc answers', async (t) => {
  for (const [requestedIntents, previous] of [[[], 'q2:'], [['waterside'], 'q3:']]) {
    const intents = requestedIntents.join('.') || 'all';
    const oldKey = `${previous}v10:46.000,8.000:r3:wnone:l25:munknown:i${intents}:tnone:snone`;
    const cache = createSourceCache({ ttlMs: 60_000 });
    cache.set(oldKey, { records: [{ id: 'old-cut-row', lat: ANCHOR.lat, lng: ANCHOR.lng }], status: 'loaded:1', error: null, metadata: null });
    const store = storeFor(elementsOf(town()), t);
    const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, cache });
    const rows = await loader({ ...ANCHOR, requestedIntents, dayRhythm: 'balanced' });
    assert.ok(store.plans.length >= 1, `${oldKey} is not this contract's answer`);
    assert.equal(rows.some(row => row.id === 'old-cut-row'), false);
    assert.equal(cache.peek(oldKey).records[0].id, 'old-cut-row', 'the old answer stays as outage fallback, untouched');

    // Rolled back to the bounded plan, the same request reads its own key.
    const before = store.plans.length;
    const replay = await createOpenDataLoader({ localSource: store, fetcher: noProvider, cache, wholeDisc: false })(
      { ...ANCHOR, requestedIntents, dayRhythm: 'balanced' });
    assert.deepEqual(replay.map(row => row.id), ['old-cut-row']);
    assert.equal(store.plans.length, before);
  }
});

test('an Overpass runtime-error remark is a failed query, never a cached empty disc', async () => {
  const timedOut = { elements: [], remark: 'runtime error: Query timed out in "query" at line 1 after 27 seconds.' };
  let calls = 0;
  const fetcher = async () => { calls += 1; return { ok: true, json: async () => timedOut }; };
  const cache = createSourceCache({ ttlMs: 60_000 });
  const request = { ...ANCHOR, requestedIntents: [], dayRhythm: 'balanced' };
  const loader = createOpenDataLoader({ fetcher, endpoint: ENDPOINT, cache, staleIfErrorMs: 60_000 });

  const first = await loader(request);
  assert.match(first.loader_status, /^error/);
  assert.equal(first.loader_error, 'provider_runtime_error');
  assert.equal(calls, 1, 'no sparse-supply expansion after a failed query');
  await loader(request);
  assert.equal(calls, 2, 'the failure was not cached as an empty disc');

  // A previous contract's positive answer stays the outage fallback.
  cache.set('q2:v10:46.000,8.000:r3:wnone:l25:munknown:iall:tnone:snone',
    { records: [{ id: 'kept-row', lat: ANCHOR.lat, lng: ANCHOR.lng }], status: 'loaded:1', error: null, metadata: null });
  const fallback = await loader(request);
  assert.deepEqual(fallback.map(row => row.id), ['kept-row']);
  assert.equal(fallback.loader_error, 'stale_cache_refresh_failed');
});
