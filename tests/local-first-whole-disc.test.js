'use strict';

// "Lokalt först 1": where a local extract covers the disc, every mapped place
// in it reaches the existing client-side ranker. Before, each category group
// printed only its first ~limit*6/groups elements in ascending OSM id, so a
// place mapped recently (a high id) behind enough older ones of its kind was
// never seen, however near, open and independent it was. Live Overpass and
// walking-budget requests keep that bounded plan unchanged (a whole-disc live
// query timed out server-side; the budget frontier is quadratic in the disc),
// and so do uncovered places and deployments without an extract, keys included.
// These worlds are synthetic and offline.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createOpenDataLoader,
  resolveDefaultOpenDataLoader,
  buildOverpassQuery,
  mapOverpassResponse,
  budgetAwareRadiusKm,
  OSM_GROUP_ELEMENT_CEILING,
} = require('../server/place-candidates/open-data-loader');
const { createOsmExtractStore } = require('../server/place-candidates/osm-extract-store');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { publicSourceUrlsForRecords } = require('../server/place-candidates/source-url-evidence');
const { writeExtractStore } = require('../scripts/build-osm-extract');
const { resolveTrustedHelpers } = require('../server/planner/agnostic-route-output');
const { createOverpassEmulator, walkingBand } = require('./helpers/dense-centre-fixture');
const MAIN_BOUNDED = require('./fixtures/main-81dfaae0-bounded-overpass-queries.json');

const ANCHOR = { lat: 46, lng: 8 };
const ENDPOINT = 'https://emulated.invalid/api/interpreter';
const DEFAULT_LIMIT = 25;
// The bounded plan's fetch breadth for one anchor (min(limit*6, 150)).
const BOUNDED_BREADTH = 150;
const YOUNG_CAFE_ID = 9_100_000_000;
const YOUNG_CAFE = `osm-node-${YOUNG_CAFE_ID}`;
// A balanced day without interests at ANCHOR, keyed per query contract.
const BALANCED = { ...ANCHOR, requestedIntents: [], dayRhythm: 'balanced' };
const BALANCED_KEY = 'v10:46.000,8.000:r3:wnone:l25:munknown:iall:tnone:snone';
const TAGS = {
  cafe: ['amenity', 'cafe', 'node'],
  restaurant: ['amenity', 'restaurant', 'node'],
  bar: ['amenity', 'bar', 'node'],
  museum: ['tourism', 'museum', 'node'],
  park: ['leisure', 'park', 'way'],
};
const COVERAGE = [{ outer: [[7.5, 45.6], [8.5, 45.6], [8.5, 46.4], [7.5, 46.4]], holes: [] }];
const ELSEWHERE = [{ outer: [[20, 60], [21, 60], [21, 61], [20, 61]], holes: [] }];
const SCOUT_COVERAGE = [{ outer: [[13.0, 54.8], [15.3, 54.8], [15.3, 56.4], [13.0, 56.4]], holes: [] }];
const SCOUT_SCOPE = { kind: 'region', bounds: { south: 55.3, north: 55.9, west: 14, east: 14.3 } };
const SCOUT_PRIMARY = { lat: 55.6, lng: 14.15 };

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
const recordingFetcher = (fetcher, queries) => async (url, options) => {
  queries.push(decodeURIComponent(String(options.body).replace(/^data=/, '')));
  return fetcher(url, options);
};
const scoutAnchorsOf = query => [...new Set(query.match(/around:\d+,[-\d.]+,[-\d.]+/g))]
  .map(around => around.split(',')).map(([, lat, lng]) => ({ lat: Number(lat), lng: Number(lng) }));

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
function storeDir(elements, t, coverage = COVERAGE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-first-disc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeExtractStore({ outDir: dir, region: 'testland', dataTimestamp: '2026-11-23T00:00:00Z', elements, coverage });
  return dir;
}
// A real extract store on disk, recording every plan it is asked.
function storeFor(elements, t, coverage = COVERAGE) {
  const dir = storeDir(elements, t, coverage);
  const store = createOsmExtractStore({ dir });
  const plans = [];
  return { dir, plans, answer: (plan) => { plans.push(plan); return store.answer(plan); },
    covers: store.covers, acceptsSnapshot: store.acceptsSnapshot };
}
// A store that covers the disc but cannot read it (a damaged tile, an error).
function failingStoreFor(elements, t, failure = 'returns null') {
  const store = createOsmExtractStore({ dir: storeDir(elements, t) });
  const plans = [];
  return { plans, covers: store.covers, acceptsSnapshot: store.acceptsSnapshot, answer: (plan) => {
    plans.push(plan);
    if (failure === 'throws') throw new Error('tile hash mismatch');
    return null;
  } };
}
// A tiny store whose first group always prints its whole bound: the source-cut
// bookkeeping without building a 15,000-element disc.
function cutStore({ coversM = Number.POSITIVE_INFINITY, elementsFor = () => [], reachedFor = () => [0] } = {}) {
  const plans = [];
  return {
    plans,
    covers: (anchors, radiusM) => anchors.length > 0 && radiusM <= coversM,
    answer: (plan) => {
      plans.push(plan);
      if (plan.radiusM > coversM) return null;
      return { payload: { elements: elementsFor(plan) }, reached: reachedFor(plan),
        snapshot: { region: 'testland', data_timestamp: '2026-11-23T00:00:00.000Z' } };
    },
    acceptsSnapshot: () => true,
  };
}
// Every key a cache is asked about, in order.
function recordingCache(keys) {
  const cache = createSourceCache({ ttlMs: 60_000 });
  return {
    ...cache,
    get: (key, ...rest) => { keys.push(key); return cache.get(key, ...rest); },
    peek: (key) => { keys.push(key); return cache.peek(key); },
    inspect: (key) => { keys.push(key); return cache.inspect(key); },
    set: (key, value) => { keys.push(key); return cache.set(key, value); },
  };
}
const remarkFetcher = (remark, counter = { calls: 0 }, elements = []) => {
  const fetcher = async () => { counter.calls += 1; return { ok: true, json: async () => ({ elements, remark }) }; };
  return Object.assign(fetcher, { counter });
};
const noProvider = async () => assert.fail('a covered place never asks the provider');

for (const [label, requestedIntents] of [['default (no interests)', []], ['focused cafes', ['cafes']]]) {
  test(`${label}: a covered disc reaches the ranker whole; the live plan is main's, byte for byte`, async (t) => {
    const places = town();
    const request = { ...ANCHOR, requestedIntents, dayRhythm: 'balanced' };
    const radiusM = 3000; // balanced rhythm, no walking band
    const { fetcher, stats } = createOverpassEmulator(places);

    // The bounded plan (main's query text) prints only the oldest cafés, so
    // the young one is never seen on live Overpass.
    const bounded = buildOverpassQuery({ ...ANCHOR, radiusM, limit: BOUNDED_BREADTH, focusedIntents: requestedIntents });
    assert.deepEqual(MAIN_BOUNDED.request, { ...ANCHOR, radiusM, limit: BOUNDED_BREADTH });
    assert.equal(bounded, MAIN_BOUNDED.queries[label], 'the bounded plan is main 81dfaae0\'s query text');
    const [boundedCut] = perCategoryOf(bounded);
    assert.ok(boundedCut < 40, `precondition: 40 older cafés fill the bounded ${boundedCut}-element group`);
    const queries = [];
    const live = await createOpenDataLoader({ endpoint: ENDPOINT, fetcher: recordingFetcher(fetcher, queries) })(request);
    assert.equal(queries[0], MAIN_BOUNDED.queries[label], 'live Overpass is asked main\'s bounded plan, byte for byte');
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

test('store coverage: covers() says exactly when answer() would read a region', async (t) => {
  const dir = storeDir(elementsOf(town()), t);
  const store = createOsmExtractStore({ dir });
  const plan = (anchors, radiusM) => ({ anchors, radiusM, perCategory: 5,
    groups: [{ selectors: [{ key: 'amenity', value: 'cafe' }], named: true }] });
  const edge = { lat: 46.39, lng: 8 }; // ~1.1 km inside the northern edge
  for (const [anchors, radiusM] of [[[ANCHOR], 3000], [[ANCHOR, { lat: 46.1, lng: 8.1 }], 3000], [[edge], 500],
    [[edge], 3000], [[ANCHOR, edge], 3000], [[], 3000], [[{ lat: NaN, lng: 8 }], 3000], [[ANCHOR], 0], [[{ lat: 60, lng: 20 }], 1000]]) {
    assert.equal(store.covers(anchors, radiusM), store.answer(plan(anchors, radiusM)) !== null,
      `${JSON.stringify(anchors)} at ${radiusM} m`);
  }
  assert.equal(store.covers([], 3000), false, 'no anchor covers nothing');
  assert.equal(store.covers([ANCHOR], 3000), true);
  const aged = createOsmExtractStore({ dir, maxAgeMs: 24 * 3600 * 1000, now: () => Date.parse('2027-01-01T00:00:00Z') });
  assert.equal(aged.covers([ANCHOR], 3000), false, 'an extract past its age limit covers nothing');
});

test('regional scout: a dense first anchor cannot crowd the second anchor out of a covered union', async (t) => {
  const places = [
    place('cafe', 5, 'Primary 1', offset(SCOUT_PRIMARY, 10, 0)),
    place('cafe', 6, 'Primary 2', offset(SCOUT_PRIMARY, 30, 0)),
  ];
  const { fetcher } = createOverpassEmulator(places);
  const queries = [];
  const request = { ...SCOUT_PRIMARY, requestedIntents: ['food', 'views'], anchorMode: 'place', spatialScope: SCOUT_SCOPE };
  await createOpenDataLoader({ fetcher: recordingFetcher(fetcher, queries), endpoint: ENDPOINT })(request);
  const scoutQuery = queries.find(query => new Set(query.match(/around:\d+,[-\d.]+,[-\d.]+/g)).size === 2);
  assert.ok(scoutQuery, 'precondition: a thin primary sends the two-anchor scout');
  assert.deepEqual(perCategoryOf(scoutQuery), [19], 'the live scout keeps the bounded plan');
  const [first, second] = scoutAnchorsOf(scoutQuery);

  // 180 older places around the first anchor; six newer ones around the second.
  for (let i = 0; i < 180; i += 1) {
    const bearing = (i / 180) * 2 * Math.PI;
    places.push(place(i % 3 ? 'cafe' : 'restaurant', 2000 + i, `First ${i}`,
      offset(first, Math.cos(bearing) * (100 + (i % 20) * 50), Math.sin(bearing) * (100 + (i % 20) * 50))));
  }
  for (let i = 0; i < 6; i += 1) {
    places.push(place(i % 2 ? 'cafe' : 'restaurant', 8_000_000_000 + i, `Second ${i}`, offset(second, 50 + i * 80, 0)));
  }
  const store = storeFor(elementsOf(places), t, SCOUT_COVERAGE);
  const records = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(request);
  const scout = records.loader_metadata.regional_scout;
  assert.equal(scout.attempted, true);
  assert.equal(scout.status, `loaded:${180 + 6}`, 'the scout reads both whole discs');
  // Clusters follow the scout's anchor order: the dense first disc is balanced
  // down to the limit, and the second keeps every one of its places.
  assert.deepEqual(scout.clusters.map(c => c.record_count), [DEFAULT_LIMIT, 6],
    'every place of the second disc reaches its own cluster');
});

test('regional scout: a walking-budget request\'s scout keeps the bounded plan', async (t) => {
  const places = [place('cafe', 5, 'Primary 1', offset(SCOUT_PRIMARY, 10, 0)), place('cafe', 6, 'Primary 2', offset(SCOUT_PRIMARY, 30, 0))];
  const request = { ...SCOUT_PRIMARY, requestedIntents: ['food', 'views'], anchorMode: 'place', spatialScope: SCOUT_SCOPE,
    walkingTargetBand: walkingBand(8) };
  const { fetcher } = createOverpassEmulator(places);
  const queries = [];
  await createOpenDataLoader({ endpoint: ENDPOINT, fetcher: recordingFetcher(fetcher, queries) })(request);
  const scoutQuery = queries.find(query => new Set(query.match(/around:\d+,[-\d.]+,[-\d.]+/g)).size === 2);
  assert.ok(scoutQuery, 'precondition: a band request with a thin primary sends the scout');
  const [first] = scoutAnchorsOf(scoutQuery);
  for (let i = 0; i < 60; i += 1) places.push(place(i % 2 ? 'cafe' : 'restaurant', 2000 + i, `First ${i}`, offset(first, 100 + i * 20, 0)));
  const store = storeFor(elementsOf(places), t, SCOUT_COVERAGE);
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(request);
  assert.equal(rows.loader_metadata.regional_scout.attempted, true, 'precondition: the scout ran');
  assert.ok(store.plans.some(plan => plan.anchors.length === 2), 'precondition: the store answered the scout');
  for (const plan of store.plans) {
    assert.ok(plan.perCategory < OSM_GROUP_ELEMENT_CEILING, `plan for ${plan.anchors.length} anchor(s) asked ${plan.perCategory}`);
  }
});

test('regional scout: a covered union over the source-evidence bound keeps its public source URLs', async (t) => {
  const anchors = [{ lat: 55.45, lng: 14.15 }, { lat: 55.75, lng: 14.15 }];
  const kinds = [['amenity', 'cafe'], ['amenity', 'restaurant'], ['amenity', 'bar'], ['tourism', 'museum'], ['tourism', 'gallery']];
  const elements = [{ type: 'node', id: 5, lat: SCOUT_PRIMARY.lat, lon: SCOUT_PRIMARY.lng, tags: { name: 'Primary 1', amenity: 'cafe' } }];
  let id = 1000;
  for (const anchor of anchors) {
    for (let i = 0; i < 2600; i += 1) {
      const bearing = (i / 2600) * 2 * Math.PI * 7;
      const metres = 50 + (i % 50) * 50;
      const at = offset(anchor, Math.cos(bearing) * metres, Math.sin(bearing) * metres);
      const [key, value] = kinds[i % kinds.length];
      id += 1;
      elements.push({ type: 'node', id, lat: at.lat, lon: at.lng, tags: { name: `P${id}`, [key]: value, website: `https://example.org/p${id}` } });
    }
  }
  // Viewpoints beside the second anchor only, mapped last: the day keeps the
  // cluster whose records sit past the first evidence slice of the union.
  for (let i = 0; i < 4; i += 1) {
    const at = offset(anchors[1], 120 + i * 40, 60);
    id += 1;
    elements.push({ type: 'node', id, lat: at.lat, lon: at.lng, tags: { name: `Utsikt ${i}`, tourism: 'viewpoint' } });
  }
  const store = storeFor(elements, t, SCOUT_COVERAGE);
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(
    { ...SCOUT_PRIMARY, requestedIntents: ['food', 'views'], anchorMode: 'place', spatialScope: SCOUT_SCOPE });
  const scout = rows.loader_metadata.regional_scout;
  assert.equal(scout.status, 'loaded:5204', 'precondition: the union is larger than one evidence context (4096)');
  assert.notEqual(scout.selected_anchor, 'primary', 'precondition: a regional cluster is the day');
  const unionPlan = store.plans.find(plan => plan.anchors.length === 2);
  const union = mapOverpassResponse(createOsmExtractStore({ dir: store.dir }).answer(unionPlan).payload,
    Number.POSITIVE_INFINITY, { origin: unionPlan.anchors[0] });
  const position = new Map(union.map((record, index) => [record.id, index]));
  assert.ok(rows.some(row => position.get(row.id) >= 4096), 'precondition: the day keeps records past the first slice');
  for (const row of rows) {
    assert.ok(publicSourceUrlsForRecords([row]).size > 0, `${row.id} carries its OSM source witness`);
  }
});

test('walking-budget requests keep the bounded plan, its cache key and its frontier input', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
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
  assert.equal(rows.loader_metadata.source_cut, undefined);
  assert.equal(warnings.mock.callCount(), 0, 'a bounded group that prints its share is the plan, not a source cut');
});

test('a walking-budget request keeps the same anchor\'s unbudgeted whole-disc answer as neighbour evidence', async (t) => {
  const store = storeFor(elementsOf(town()), t);
  const unbudgeted = { ...ANCHOR, requestedIntents: [] };
  const banded = { ...ANCHOR, requestedIntents: [], walkingTargetBand: walkingBand(8) };
  const cache = createSourceCache({ ttlMs: 60_000 });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, cache });
  await loader(unbudgeted);
  assert.ok(cache.peek(`q4:v8:46.000,8.000:r${budgetAwareRadiusKm(null)}:l25:munknown:iall:tnone:snone`),
    'precondition: the unbudgeted answer is the whole disc');
  const neighbour = loader.readNeighbouring(ANCHOR, banded);
  assert.ok(neighbour, 'in an outage or rescue, the banded request still finds it, as on main');
  assert.ok(neighbour.some(r => r.id === YOUNG_CAFE));

  // Rolled back, or without an extract: main's index keys, nothing else.
  for (const options of [{ localSource: store, wholeDisc: false }, {}]) {
    const keys = [];
    const { fetcher } = createOverpassEmulator(town());
    const bounded = createOpenDataLoader({ ...options, fetcher, endpoint: ENDPOINT, cache: recordingCache(keys) });
    await bounded(unbudgeted);
    assert.ok(bounded.readNeighbouring(ANCHOR, banded), 'the bounded unbudgeted answer is the neighbour, as on main');
    assert.equal(keys.some(key => key.startsWith('q4:')), false, keys.join(' '));
  }
});

test('the rollback option (wholeDisc: false) asks the store only the bounded plan, under main\'s key', async (t) => {
  const store = storeFor(elementsOf(town()), t);
  const cache = createSourceCache({ ttlMs: 60_000 });
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider, wholeDisc: false, cache })(BALANCED);
  assert.equal(rows.some(r => r.id === YOUNG_CAFE), false);
  assert.ok(store.plans.length >= 1);
  assert.ok(store.plans.every(plan => plan.perCategory < OSM_GROUP_ELEMENT_CEILING));
  assert.ok(cache.peek(`q2:${BALANCED_KEY}`));
  assert.equal(cache.peek(`q4:${BALANCED_KEY}`), null);
});

test('PARRANDA_OSM_WHOLE_DISC: the default loader answers the whole disc unless the operator rolls it back', async (t) => {
  const dir = storeDir(elementsOf(town()), t);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('a covered place never asks the provider');
  t.after(() => { globalThis.fetch = realFetch; });
  for (const [flag, whole] of [[undefined, true], ['enabled', true], ['disabled', false], [' DISABLED ', false], ['off', false], ['0', false]]) {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-first-cache-'));
    t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
    const env = { PARRANDA_OPEN_DATA_LOADER: 'enabled', PARRANDA_OSM_EXTRACT_DIR: dir, PARRANDA_CACHE_DIR: cacheDir,
      ...(flag === undefined ? {} : { PARRANDA_OSM_WHOLE_DISC: flag }) };
    const rows = await resolveDefaultOpenDataLoader(env)(BALANCED);
    const label = `PARRANDA_OSM_WHOLE_DISC=${JSON.stringify(flag)}`;
    assert.equal(rows.some(r => r.id === YOUNG_CAFE), whole, label);
    const answers = fs.readdirSync(path.join(cacheDir, 'overpass')).filter(file => !/budgets|evidence/.test(file));
    assert.deepEqual(answers, [`${whole ? 'q4' : 'q2'}_${BALANCED_KEY.replace(/[:,]/g, '_')}.json`], label);
  }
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

  const below = await loaderFor(cafes(OSM_GROUP_ELEMENT_CEILING - 1))(BALANCED);
  assert.equal(below.loader_metadata.source_cut, undefined);
  assert.equal(warnings.mock.callCount(), 0);

  const atLoader = loaderFor(cafes(OSM_GROUP_ELEMENT_CEILING));
  const at = await atLoader(BALANCED);
  assert.equal(at.loader_metadata.expansion_trigger, 'thin_supply', 'precondition: one type asks the 5 km pass too');
  assert.equal(at.loader_metadata.selected_radius_km, 3, 'precondition: the day keeps the 3 km pass');
  assert.deepEqual(at.loader_metadata.source_cut,
    { bound: OSM_GROUP_ELEMENT_CEILING, groups: ['coffee'], order: 'osm_id_ascending', radius_km: 3 },
    'the cut of the pass the day keeps, not of the 5 km pass it dropped');
  const warned = warnings.mock.callCount();
  assert.ok(warned >= 1);
  const line = String(warnings.mock.calls[0].arguments[0]);
  assert.match(line, /~46\.0,8\.0 \(testland\)/, 'the warning names a ~11 km area and the extract region');
  assert.doesNotMatch(line, /Kaffe|46\.000/, 'never a place or the start position');
  await atLoader(BALANCED);
  assert.equal(warnings.mock.callCount(), warned, 'the same cut is reported once');

  // The bound reaches the public collection status the day is built from.
  const resolved = await resolveTrustedHelpers({ externalRequested: true, openDataLoader: atLoader,
    anchor: ANCHOR, dayRhythm: 'balanced' });
  assert.deepEqual(resolved.sourceStatus.collection.source_cut.groups, ['coffee']);
  assert.equal(resolved.sourceStatus.collection.source_cut.bound, OSM_GROUP_ELEMENT_CEILING);
});

test('source_cut is carried by the first pass a composition keeps while the wider pass is outstanding', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const twoCafes = (plan) => [0, 1].map(i => ({ type: 'node', id: 10 + i, lat: plan.anchors[0].lat + i * 0.0003,
    lon: plan.anchors[0].lng, tags: { name: `Kaffe ${i}`, amenity: 'cafe' } }));
  // Covers the 3 km disc only: the 5 km pass is asked of a (slow) live mirror.
  const store = cutStore({ coversM: 3000, elementsFor: twoCafes });
  let release;
  const widerAnswered = new Promise(resolve => { release = resolve; });
  const fetcher = async () => { await widerAnswered; return { ok: true, json: async () => ({ elements: [] }) }; };
  const loader = createOpenDataLoader({ localSource: store, fetcher, endpoint: ENDPOINT });
  const pending = loader(BALANCED);
  // The first pass takes a few turns of the event loop (a whole-disc slot, and
  // a yield between the store's read and the mapping); the wider pass cannot
  // answer before `release()`.
  let progress = null;
  for (let turn = 0; turn < 20 && !progress; turn += 1) {
    await new Promise(resolve => setImmediate(resolve));
    progress = loader.readProgress(ANCHOR, BALANCED);
  }
  assert.ok(progress, 'precondition: the first pass is held while the wider pass is outstanding');
  assert.equal(progress.loader_metadata.selection_reason, 'expansion_outstanding');
  assert.equal(progress.loader_metadata.source_cut?.radius_km, 3);
  release();
  const rows = await pending;
  assert.equal(rows.loader_metadata.selected_radius_km, 3);
  assert.equal(rows.loader_metadata.source_cut.radius_km, 3);
});

test('source_cut follows the cluster the day keeps: a regional cluster does not inherit the primary\'s cut', async (t) => {
  t.mock.method(console, 'warn', () => {});
  // The primary disc prints two cafés and reports a cut; the scout's first
  // anchor holds a varied, uncut town.
  const elementsFor = (plan) => {
    const [anchor] = plan.anchors;
    if (plan.anchors.length === 1) {
      return [0, 1].map(i => ({ type: 'node', id: 10 + i, lat: anchor.lat + i * 0.0003, lon: anchor.lng,
        tags: { name: `Kaffe ${i}`, amenity: 'cafe' } }));
    }
    return Array.from({ length: 12 }, (_, i) => {
      const at = offset(anchor, 100 + i * 60, 0);
      const tags = i % 2 ? { name: `Krog ${i}`, amenity: 'restaurant' } : { name: `Utsikt ${i}`, tourism: 'viewpoint' };
      return { type: 'node', id: 500 + i, lat: at.lat, lon: at.lng, tags };
    });
  };
  const store = cutStore({ elementsFor, reachedFor: plan => (plan.anchors.length === 1 ? [0] : []) });
  const rows = await createOpenDataLoader({ localSource: store, fetcher: noProvider })(
    { ...SCOUT_PRIMARY, requestedIntents: ['food', 'views'], anchorMode: 'place', spatialScope: SCOUT_SCOPE });
  const scout = rows.loader_metadata.regional_scout;
  assert.equal(scout.attempted, true, 'precondition: a thin primary sends the scout');
  assert.notEqual(scout.selected_anchor, 'primary', 'precondition: a regional cluster is the day');
  assert.equal(rows.loader_metadata.source_cut, undefined, 'the kept cluster was read whole');
});

test('source cuts are reported once per ~11 km area, and only the most recent 256 are remembered', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const loader = createOpenDataLoader({ localSource: cutStore(), fetcher: noProvider });
  const at = (i, north = 0) => ({ lat: 40 + i * 0.1 + north, lng: 8, requestedIntents: [], dayRhythm: 'balanced' });
  await loader(at(0));
  const perArea = warnings.mock.callCount();
  assert.ok(perArea >= 1, 'precondition: a cut is reported');
  assert.match(String(warnings.mock.calls[0].arguments[0]), /of ~40\.0,8\.0 \(testland\)/);
  await loader(at(0, 0.04));
  assert.equal(warnings.mock.callCount(), perArea, 'the same ~11 km area is not reported again');
  for (let i = 1; i <= 256; i += 1) await loader(at(i));
  const before = warnings.mock.callCount();
  await loader(at(0));
  assert.equal(warnings.mock.callCount(), before + perArea, 'the oldest reports were forgotten: the set is bounded');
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

test('an uncovered place keeps main\'s key; once an extract covers it, the whole disc is read, never the live answer', async (t) => {
  const places = town();
  const { fetcher, stats } = createOverpassEmulator(places);
  const cache = createSourceCache({ ttlMs: 60_000 });
  const elsewhere = storeFor(elementsOf(places), t, ELSEWHERE);
  const live = await createOpenDataLoader({ localSource: elsewhere, fetcher, endpoint: ENDPOINT, cache })(BALANCED);
  assert.equal(live.some(r => r.id === YOUNG_CAFE), false, 'precondition: the live id cut');
  assert.ok(elsewhere.plans.every(plan => plan.perCategory < OSM_GROUP_ELEMENT_CEILING), 'an uncovered place is asked the bounded plan');
  assert.ok(cache.peek(`q2:${BALANCED_KEY}`), 'an uncovered place keeps main\'s key');
  assert.equal(cache.peek(`q4:${BALANCED_KEY}`), null);
  const calls = stats.calls;
  await createOpenDataLoader({ localSource: elsewhere, fetcher, endpoint: ENDPOINT, cache })(BALANCED);
  assert.equal(stats.calls, calls, 'its fresh main-era answer is still a cache hit');

  // The extract now covers the place (a new region and a restart), same cache.
  const store = storeFor(elementsOf(places), t);
  const covered = await createOpenDataLoader({ localSource: store, fetcher: noProvider, cache })(BALANCED);
  assert.ok(store.plans.length >= 1, 'the store is read: the bounded answer is not replayed');
  assert.ok(covered.some(r => r.id === YOUNG_CAFE));
  assert.ok(cache.peek(`q4:${BALANCED_KEY}`));

  // Without any extract, every key is main's.
  const keys = [];
  await createOpenDataLoader({ fetcher, endpoint: ENDPOINT, cache: recordingCache(keys) })(BALANCED);
  assert.ok(keys.includes(`q2:${BALANCED_KEY}`));
  assert.equal(keys.some(key => key.startsWith('q4:')), false, keys.join(' '));
});

for (const failure of ['returns null', 'throws']) {
  test(`a covering store that ${failure} is answered live, but that answer is never stored as the whole disc`, async (t) => {
    const places = town();
    const { fetcher } = createOverpassEmulator(places);
    const cache = createSourceCache({ ttlMs: 60_000 });
    const broken = failingStoreFor(elementsOf(places), t, failure);
    const live = await createOpenDataLoader({ localSource: broken, fetcher, endpoint: ENDPOINT, cache })(BALANCED);
    assert.equal(broken.plans[0]?.perCategory, OSM_GROUP_ELEMENT_CEILING, 'precondition: the store was asked the whole disc');
    assert.ok(live.length > 0, 'the request is still answered');
    assert.equal(live.some(r => r.id === YOUNG_CAFE), false, 'precondition: a bounded live answer');
    assert.equal(cache.peek(`q4:${BALANCED_KEY}`), null, 'not stored under q4');
    assert.equal(cache.peek(`q4:v10-budgets:46.000,8.000:l25:munknown:iall:snone`), null, 'nor offered as neighbour evidence');

    // The store reads again (a repaired region and a restart), same cache.
    const store = storeFor(elementsOf(places), t);
    const repaired = await createOpenDataLoader({ localSource: store, fetcher: noProvider, cache })(BALANCED);
    assert.ok(store.plans.length >= 1, 'the whole disc is read, not the live answer replayed');
    assert.ok(repaired.some(r => r.id === YOUNG_CAFE));
  });
}

test('an Overpass runtime-error remark is a failed query, never a cached empty disc, and pauses the mirror', async () => {
  const fetcher = remarkFetcher('runtime error: Query timed out in "query" at line 1 after 27 seconds.');
  const cache = createSourceCache({ ttlMs: 60_000 });
  let clock = Date.now();
  const loader = createOpenDataLoader({ fetcher, endpoint: ENDPOINT, cache, staleIfErrorMs: 60 * 60_000, now: () => clock });

  const first = await loader(BALANCED);
  assert.match(first.loader_status, /^error/);
  assert.equal(first.loader_error, 'provider_runtime_error');
  assert.equal(fetcher.counter.calls, 1, 'no sparse-supply expansion after a failed query');
  const paused = await loader(BALANCED);
  assert.equal(paused.loader_error, 'provider_timed_out', 'the gate was told, as for a query timeout');
  assert.equal(fetcher.counter.calls, 1, 'a mirror that timed out is paused');
  clock += 61_000;
  await loader(BALANCED);
  assert.equal(fetcher.counter.calls, 2, 'the failure was not cached as an empty disc');

  // Main's previous contract answer for an uncovered place stays the outage fallback.
  cache.set(BALANCED_KEY, { records: [{ id: 'kept-row', lat: ANCHOR.lat, lng: ANCHOR.lng }], status: 'loaded:1', error: null, metadata: null });
  clock += 61_000;
  const fallback = await loader(BALANCED);
  assert.deepEqual(fallback.map(row => row.id), ['kept-row']);
  assert.equal(fallback.loader_error, 'stale_cache_refresh_failed');
});

test('only a remark that starts with "runtime error" fails a query; time, memory and quota pause the mirror', async () => {
  const oom = remarkFetcher('  runtime error: Query run out of memory using about 2048 MB of RAM.');
  const loaderOf = fetcher => createOpenDataLoader({ fetcher, endpoint: ENDPOINT });
  assert.equal((await loaderOf(oom)(BALANCED)).loader_error, 'provider_runtime_error');
  assert.equal((await loaderOf(oom)(BALANCED)).loader_error, 'provider_runtime_error', 'a fresh loader asks again');
  const oomLoader = loaderOf(oom);
  await oomLoader(BALANCED);
  const calls = oom.counter.calls;
  assert.equal((await oomLoader(BALANCED)).loader_error, 'provider_timed_out', 'out of memory pauses the mirror');
  assert.equal(oom.counter.calls, calls);

  const other = remarkFetcher('runtime error: open64: 2 No such file or directory /osm3s_v0.7.55_osm_base Dispatcher_Client::1');
  const otherLoader = loaderOf(other);
  assert.equal((await otherLoader(BALANCED)).loader_error, 'provider_runtime_error');
  await otherLoader(BALANCED);
  assert.equal(other.counter.calls, 2, 'another runtime error fails the query without pausing the mirror');

  // The dispatcher's quota refusal backs the mirror off as an HTTP 429 does.
  const quota = remarkFetcher('runtime error: open64: 0 Success /osm3s_v0.7.55_osm_base Dispatcher_Client::request_read_and_idx::rate_limited. Please check /api/status for the quota of your IP address.');
  const quotaLoader = loaderOf(quota);
  assert.equal((await quotaLoader(BALANCED)).loader_error, 'provider_runtime_error');
  assert.equal((await quotaLoader(BALANCED)).loader_error, 'provider_rate_limited');
  assert.equal(quota.counter.calls, 1, 'a rate-limited mirror is not asked again during its backoff');

  // A remark that only mentions the words is not a failed query.
  const cafe = { type: 'node', id: 7, lat: ANCHOR.lat, lon: ANCHOR.lng, tags: { name: 'Kafé', amenity: 'cafe' } };
  const benign = remarkFetcher('note: nothing here timed out or ran out of memory', undefined, [cafe]);
  const rows = await loaderOf(benign)(BALANCED);
  assert.equal(rows.loader_error, null);
  assert.deepEqual(rows.map(row => row.id), ['osm-node-7']);
});

test('a covered request whose store fails and whose mirror fails falls back to its newest previous answer', async (t) => {
  for (const [requestedIntents, seeded, expected] of [
    [['waterside'], ['q3:', 'q2:'], 'q3:'], [['waterside'], ['q2:'], 'q2:'],
    [[], ['q2:', ''], 'q2:'], [[], [''], 'bare:'],
  ]) {
    const intents = requestedIntents.join('.') || 'all';
    const key = `v10:46.000,8.000:r3:wnone:l25:munknown:i${intents}:tnone:snone`;
    const cache = createSourceCache({ ttlMs: 60_000 });
    for (const prefix of seeded) {
      cache.set(`${prefix}${key}`, { records: [{ id: `${prefix || 'bare:'}row`, lat: ANCHOR.lat, lng: ANCHOR.lng }],
        status: 'loaded:1', error: null, metadata: null });
    }
    const broken = failingStoreFor(elementsOf(town()), t);
    const fetcher = remarkFetcher('runtime error: Query timed out in "query" at line 1 after 27 seconds.');
    const rows = await createOpenDataLoader({ localSource: broken, fetcher, endpoint: ENDPOINT, cache, staleIfErrorMs: 60 * 60_000 })(
      { ...ANCHOR, requestedIntents, dayRhythm: 'balanced' });
    assert.ok(broken.plans.length >= 1, 'precondition: the request is a covered (q4) one');
    assert.equal(fetcher.counter.calls, 1);
    assert.deepEqual(rows.map(row => row.id), [`${expected}row`], `${intents} with ${seeded.map(p => p || 'bare').join('+')}: newest previous contract first`);
    assert.equal(rows.loader_error, 'stale_cache_refresh_failed');
    assert.equal(cache.peek(`q4:${key}`), null);
  }
});

test('cache identity: bounded requests keep main\'s keys; whole-disc requests fall back newest first', async () => {
  // The bounded lists are main 81dfaae0's (traced from a git archive of main),
  // plus the two read-only q4 index peeks that exist only where an extract is
  // configured. Per request: its own key, the index keys its neighbour lookup
  // peeks, and the previous-contract keys an outage falls back to, in order.
  const at = '46.000,8.000';
  const bandKey = (intents) => `v8:${at}:r2:l25:munknown:i${intents}:t8:snone`;
  const discKey = (intents) => `v10:${at}:r3:wnone:l25:munknown:i${intents}:tnone:snone`;
  const index = (contract, version, intents) => [
    `${contract}:${version}-budgets:${at}:l25:munknown:i${intents}:snone`, `${contract}:${version}-evidence:${at}:l25:munknown:snone`];
  const cases = [
    ['bounded, plain', { ...ANCHOR, requestedIntents: [], walkingTargetBand: walkingBand(8) }, `q2:${bandKey('all')}`,
      [...index('q2', 'v8', 'all'), index('q3', 'v8', 'all')[1], ...index('q4', 'v8', 'all')], [bandKey('all')]],
    ['bounded, revised', { ...ANCHOR, requestedIntents: ['waterside'], walkingTargetBand: walkingBand(8) }, `q3:${bandKey('waterside')}`,
      [...index('q3', 'v8', 'waterside'), ...index('q2', 'v8', 'waterside'), ...index('q4', 'v8', 'waterside')],
      [`q2:${bandKey('waterside')}`]],
    ['whole disc, plain', BALANCED, `q4:${discKey('all')}`,
      [...index('q4', 'v10', 'all'), ...index('q3', 'v10', 'all'), ...index('q2', 'v10', 'all')],
      [`q2:${discKey('all')}`, discKey('all')]],
    ['whole disc, revised', { ...ANCHOR, requestedIntents: ['waterside'], dayRhythm: 'balanced' }, `q4:${discKey('waterside')}`,
      [...index('q4', 'v10', 'waterside'), ...index('q3', 'v10', 'waterside'), ...index('q2', 'v10', 'waterside')],
      [`q3:${discKey('waterside')}`, `q2:${discKey('waterside')}`]],
  ];
  // Covers every disc and reads none, with the provider offline: an outage.
  const failing = { covers: (anchors) => anchors.length > 0, answer: () => null, acceptsSnapshot: () => true };
  for (const [label, request, ownKey, peeks, fallbacks] of cases) {
    const keys = [];
    const loader = createOpenDataLoader({ localSource: failing, endpoint: ENDPOINT, cache: recordingCache(keys),
      fetcher: async () => { throw new Error('offline'); }, staleIfErrorMs: 60 * 60_000 });
    loader.readNeighbouring(ANCHOR, request);
    assert.deepEqual(keys.splice(0), peeks, `${label}: neighbour index keys`);
    await loader(request);
    assert.deepEqual(keys, [ownKey, ...fallbacks], `${label}: own key, then previous contracts newest first`);
  }
});

test('a whole-disc request never takes its own pre-deploy answer as neighbour evidence', async (t) => {
  const store = storeFor(elementsOf(town()), t);
  const cache = createSourceCache({ ttlMs: 60_000 });
  // A main-era (q2, id-cut) answer of this very request, indexed for its budgets.
  cache.set(`q2:${BALANCED_KEY}`, { records: [{ id: 'old-cut-row', lat: ANCHOR.lat, lng: ANCHOR.lng }], status: 'loaded:1', error: null, metadata: null });
  cache.set('q2:v10-budgets:46.000,8.000:l25:munknown:iall:snone', [{ key: `q2:${BALANCED_KEY}`, target_km: null, radius_km: 3 }]);
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, cache });
  assert.equal(loader.readNeighbouring(ANCHOR, BALANCED), null, 'its own previous contract is fallback, not a neighbour');
});

test('a covered day whose wider pass leaves the extract is still stored as the whole disc, marked as partly live', async (t) => {
  // One café by the anchor; a varied block 4 km south. The extract's northern
  // edge is 3.5 km out, so the 3 km disc is covered and the 5 km one is not.
  const places = [place('cafe', YOUNG_CAFE_ID, 'Ny kaffebar', offset(ANCHOR, 40, 0))];
  const south = offset(ANCHOR, -4000, 0);
  for (let i = 0; i < 30; i += 1) {
    places.push(place(['restaurant', 'bar', 'museum', 'park', 'cafe'][i % 5], 5000 + i, `Söder ${i}`,
      offset(south, (i % 6) * 60, Math.floor(i / 6) * 60)));
  }
  const edge = offset(ANCHOR, 3500, 0).lat;
  const store = storeFor(elementsOf(places), t, [{ outer: [[7.5, 45.6], [8.5, 45.6], [8.5, edge], [7.5, edge]], holes: [] }]);
  assert.equal(store.covers([ANCHOR], 3000), true, 'precondition: the request\'s own disc is covered');
  assert.equal(store.covers([ANCHOR], 5000), false, 'precondition: the wider disc is not');
  const queries = [];
  const { fetcher } = createOverpassEmulator(places);
  const cache = createSourceCache({ ttlMs: 60_000 });
  const rows = await createOpenDataLoader({ localSource: store, fetcher: recordingFetcher(fetcher, queries), endpoint: ENDPOINT, cache })(BALANCED);
  assert.equal(rows.loader_metadata.selected_radius_km, 5, 'precondition: the wider pass is the day');
  assert.equal(queries.length, 1, 'only the uncovered wider pass asks the provider');
  assert.ok(perCategoryOf(queries[0]).every(n => n < OSM_GROUP_ELEMENT_CEILING), 'live keeps the bounded plan');
  const stored = cache.peek(`q4:${BALANCED_KEY}`);
  assert.ok(stored, 'a pass outside coverage is not a store failure: the day is stored under q4');
  assert.equal(stored.metadata.map_snapshot.includes_live_answer, true);
});

test('only covers() === true opens the whole disc', async (t) => {
  for (const verdict of [1, 'yes', {}]) {
    const real = storeFor(elementsOf(town()), t);
    const store = { ...real, covers: () => verdict };
    const cache = createSourceCache({ ttlMs: 60_000 });
    await createOpenDataLoader({ localSource: store, fetcher: noProvider, cache })(BALANCED);
    assert.ok(real.plans.length >= 1 && real.plans.every(plan => plan.perCategory < OSM_GROUP_ELEMENT_CEILING),
      `covers() -> ${JSON.stringify(verdict)} keeps the bounded plan`);
    assert.ok(cache.peek(`q2:${BALANCED_KEY}`));
    assert.equal(cache.peek(`q4:${BALANCED_KEY}`), null);
  }
});

test('a region that crosses its age limit after the decision is a failed store read for the request\'s own disc', async (t) => {
  const places = town();
  const dir = storeDir(elementsOf(places), t);
  const limitMs = 24 * 3600 * 1000;
  let clock = Date.parse('2026-11-23T00:00:00Z') + limitMs - 1; // the last millisecond inside the limit
  const ageing = createOsmExtractStore({ dir, maxAgeMs: limitMs, now: () => clock });
  const plans = [];
  const store = { acceptsSnapshot: ageing.acceptsSnapshot,
    covers: (anchors, radiusM) => { const covered = ageing.covers(anchors, radiusM); clock += 5; return covered; },
    answer: (plan) => { plans.push(plan); return ageing.answer(plan); } };
  const { fetcher } = createOverpassEmulator(places);
  const cache = createSourceCache({ ttlMs: 60_000 });
  const rows = await createOpenDataLoader({ localSource: store, fetcher, endpoint: ENDPOINT, cache })(BALANCED);
  assert.equal(plans[0]?.perCategory, OSM_GROUP_ELEMENT_CEILING, 'precondition: decided covered, asked the whole disc');
  assert.ok(rows.length > 0 && !rows.some(r => r.id === YOUNG_CAFE), 'precondition: answered live, bounded');
  assert.equal(cache.peek(`q4:${BALANCED_KEY}`), null, 'the bounded live answer is not stored as the whole disc');
});
