'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildApp } = require('../server/app');
const { externalRecord, makeLoader, requestJson, mockStableWeatherFetch } = require('./helpers/planner-reservoir-compare');
const { createNominatimPlaceResolver } = require('../server/place-candidates/place-resolver');
const { createOsmExtractStore } = require('../server/place-candidates/osm-extract-store');
const { createRequestedPlaces, nameMatch, recordOf } = require('../server/place-candidates/requested-places');
const { writeExtractStore } = require('../scripts/build-osm-extract');
const { dayEditWithPlace, normalizeRequestedPlaceRefs, requestedPlaceRefs, normalizePlaceQuery } = require('../shared/requested-places.mjs');

const MADRID = { lat: 40.4155, lng: -3.7000 };
const DATE = '2026-05-25'; // a Monday

// The shape the map service answers with: position as text, tags split between
// the main class and extratags, the name in namedetails.
const row = (type, id, category, kind, name, lat, lon, extratags = {}) => ({
  osm_type: type, osm_id: id, category, type: kind, lat: String(lat), lon: String(lon), importance: 0.3,
  display_name: `${name}, Madrid`, name, namedetails: { name }, extratags,
});
const PRADO = row('relation', 7726080, 'tourism', 'museum', 'Museo del Prado', 40.4138, -3.6921, { wikidata: 'Q160112' });
const SQUARE = row('relation', 16657232, 'highway', 'pedestrian', 'Plaza Mayor', 40.4154, -3.7074, { place: 'square', wikidata: 'Q1123493' });
const CAFE = row('node', 26065697, 'amenity', 'cafe', 'Café Comercial', 40.4180, -3.7030);
const MONDAY_CLOSED = row('node', 501, 'amenity', 'cafe', 'Lunes Cerrado', 40.4160, -3.7010, { opening_hours: 'Tu-Su 09:00-18:00' });
const STREET = row('way', 502, 'highway', 'residential', 'Calle del Prado', 40.4150, -3.6990);
const FAR = row('node', 503, 'tourism', 'museum', 'Museo Lejano', 40.4900, -3.7000);
const BAKERY_CHAIN = row('node', 504, 'amenity', 'cafe', 'Cadena Café', 40.4161, -3.7015, { brand: 'Cadena', 'brand:wikidata': 'Q1' });
const ROWS = [PRADO, SQUARE, CAFE, MONDAY_CLOSED, STREET, FAR, BAKERY_CHAIN];

function mapService({ rows = ROWS, fail = false } = {}) {
  const calls = [];
  const fetcher = async address => {
    const url = new URL(address);
    calls.push(url);
    if (fail) return { ok: false, status: 500, headers: new Map() };
    if (url.pathname.endsWith('/lookup')) {
      const ids = url.searchParams.get('osm_ids').split(',');
      return { ok: true, json: async () => rows.filter(r => ids.includes(`${r.osm_type[0].toUpperCase()}${r.osm_id}`)) };
    }
    const query = url.searchParams.get('q').toLowerCase();
    return { ok: true, json: async () => rows.filter(r => r.name.toLowerCase().includes(query)) };
  };
  const placeCalls = () => calls.filter(url => !url.pathname.endsWith('/reverse'));
  return { calls, placeCalls, resolver: createNominatimPlaceResolver({ fetcher, minIntervalMs: 0 }) };
}

function supply() {
  const records = [];
  for (let i = 0; i < 6; i += 1) {
    const lat = MADRID.lat + (i % 3) * 0.0008;
    const lng = MADRID.lng + Math.floor(i / 3) * 0.0008;
    records.push(externalRecord(`food-${i}`, `Food ${i}`, 'restaurant', lat, lng, ['mat']));
    records.push(externalRecord(`cafe-${i}`, `Cafe ${i}`, 'cafe', lat + 0.0003, lng, ['fika']));
    records.push(externalRecord(`view-${i}`, `View ${i}`, 'viewpoint', lat, lng + 0.0003, ['utsikt']));
  }
  return records;
}

async function withApp(options, run) {
  const original = global.fetch;
  global.fetch = mockStableWeatherFetch();
  const server = buildApp({ openDataLoader: makeLoader(supply()), reviewedPlaceSource: null, sourceCatalog: null,
    eventSupply: null, placeSuggestions: null, ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { return await run(server); } finally {
    await new Promise(resolve => server.close(resolve));
    global.fetch = original;
  }
}
const LOCAL_TIME = { clock: { now: () => `${DATE}T07:00:00.000Z` }, weatherProvider: async () => ({ condition: 'sun', maxTemp: 20,
  timezone_resolution: { timezone: 'Europe/Madrid', timezone_source: 'weather_provider_auto', utc_offset_seconds: 7200 } }) };
const compose = (server, extra = {}) => requestJson(server, {
  path: '/api/route-recommendations?lang=en&experimental_agnostic_route_output=1&agnostic_engine_compose=1',
  body: { place: 'Madrid', dates: [DATE], ...MADRID, preferences: ['food', 'fika', 'views'], day_rhythm: 'balanced',
    distance_mode: 'no_limit', include_external_candidates: 1, ...extra },
});
const find = (server, query, extra = {}) => requestJson(server, {
  path: '/api/day-place-search?lang=en', body: { query, ...MADRID, ...extra },
});
const stops = answer => answer.body.days?.[0]?.primary_route?.main_stops ?? [];
const verdict = answer => answer.body.agnostic_route_output_experiment.pinned_candidates;

test('the reference grammar is closed, bounded and derived from the places a day keeps', () => {
  assert.deepEqual(normalizeRequestedPlaceRefs(['r7726080', 'n1']), ['r7726080', 'n1']);
  for (const bad of ['r1', {}, ['x1'], ['n0'], ['n1', 'n1'], [{ ref: 'n1' }], ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'], ['n1\n']]) {
    assert.equal(normalizeRequestedPlaceRefs(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(requestedPlaceRefs(['overture-abc', 'osm-way-12', 'osm-node-3', 'osm-way-12']), ['w12', 'n3']);
  assert.equal(normalizePlaceQuery('  Museo   del Prado '), 'Museo del Prado');
  assert.equal(normalizePlaceQuery('x'), null);
  assert.equal(normalizePlaceQuery('x'.repeat(81)), null);
});

test('a name matches by its words, and nothing looser', () => {
  assert.equal(nameMatch(['Café Comercial'], 'cafe comercial'), 0);
  assert.equal(nameMatch(['Museo Nacional del Prado'], 'prado'), 1);
  assert.equal(nameMatch(['Museo Nacional del Prado'], 'nac prado'), 2);
  assert.equal(nameMatch(['Restaurante Comprado'], 'prado'), null);
});

test('"Prado" in Madrid finds the museum and leaves out the street', () => withApp({ placeResolver: mapService().resolver }, async server => {
  const { status, body } = await find(server, 'Prado');
  assert.equal(status, 200);
  assert.equal(body.status, 'ready');
  assert.deepEqual(body.places, [{ place_ref: 'r7726080', name: 'Museo del Prado', type: 'museum', distance_km: 0.7 }]);
}));

test('a café is found by its exact name, a square by its kind, and a nonsense word finds nothing', () => {
  const map = mapService();
  return withApp({ placeResolver: map.resolver }, async server => {
    assert.equal((await find(server, 'café comercial')).body.places[0].place_ref, 'n26065697');
    assert.equal((await find(server, 'Plaza Mayor')).body.places[0].type, 'square');
    const nothing = (await find(server, 'xqzvblorp')).body;
    assert.deepEqual(nothing, { status: 'ready', places: [] });
    assert.equal(map.placeCalls().length, 3, 'one lookup per submitted search');
    assert.equal(map.placeCalls()[0].searchParams.get('bounded'), '1');
  });
});

test('a place is found by any name the map gives it, with or without the city', async () => {
  const named = (id, name, names) => ({ ...row('way', id, 'tourism', 'museum', name, 40.4140, -3.6990), namedetails: { name, ...names } });
  const rows = [named(1, 'Museo Nacional del Prado', { 'name:en': 'Prado Museum', 'name:sv': 'Pradomuseet' }), named(2, 'Museum of Modern Art', { short_name: 'MoMA' }),
    named(3, 'Elizabeth Tower', { alt_name: 'Clock Tower;Big Ben' })];
  const search = (query, only) => createRequestedPlaces({ placeResolver: createNominatimPlaceResolver({ minIntervalMs: 0,
    fetcher: async () => ({ ok: true, json: async () => [only] }) }) }).search({ query, near: MADRID, radiusKm: 3, placeNames: ['Madrid', 'Madrid, Spanien'] });
  for (const [query, at] of [['Prado Museum', 0], ['pradomuseet', 0], ['the Prado', 0], ['Prado Madrid', 0], ['moma', 1], ['Big Ben', 2]]) {
    const { status, places } = await search(query, rows[at]);
    assert.deepEqual([status, places[0]?.place_ref], ['ready', `w${at + 1}`], query);
  }
  const unread = await search('Muzeum Prado', rows[0]);
  assert.deepEqual([unread.status, unread.places[0]?.name], ['similar', 'Museo Nacional del Prado'], 'offered as a guess, not denied');
});

test('one place drawn twice on the map is offered once, and a namesake elsewhere stays', async () => {
  const temple = (id, lat) => row('way', id, 'tourism', 'museum', 'Templo de Debod', lat, -3.7178);
  const places = createRequestedPlaces({ placeResolver: mapService({ rows: [temple(1, 40.4240), temple(2, 40.4249), temple(3, 40.4310)] }).resolver });
  const found = await places.search({ query: 'templo de debod', near: MADRID, radiusKm: 4 });
  assert.deepEqual(found.places.map(place => place.place_ref), ['w1', 'w3']);
});

test('a place is found by the name the reader can read, and answers with both', async () => {
  const TEMPLE = { ...row('way', 77, 'tourism', 'attraction', '清水寺', 40.4140, -3.6990, { historic: 'monument' }), };
  TEMPLE.namedetails = { name: '清水寺', 'name:en': 'Kiyomizu-dera' };
  const places = createRequestedPlaces({ placeResolver: createNominatimPlaceResolver({ minIntervalMs: 0,
    fetcher: async () => ({ ok: true, json: async () => [TEMPLE] }) }) });
  const { places: [found] } = await places.search({ query: 'kiyomizu', near: MADRID, radiusKm: 3 });
  assert.deepEqual([found?.name, found?.readable_name], ['清水寺', { en: 'Kiyomizu-dera' }]);
});

test('a search says when the map did not answer, and still offers what the day has loaded', async () => {
  const loaded = { ...externalRecord('osm-node-77', 'Mercado Viejo', 'market', MADRID.lat, MADRID.lng, ['market']) };
  await withApp({ placeResolver: mapService({ fail: true }).resolver, openDataLoader: makeLoader([...supply(), loaded]) }, async server => {
    assert.deepEqual((await find(server, 'Mercado')).body, { status: 'unavailable', places: [] });
    await compose(server);
    const after = (await find(server, 'Mercado')).body;
    assert.equal(after.status, 'partial');
    assert.equal(after.places[0].place_ref, 'n77');
    assert.equal((await find(server, '?')).status, 400);
  });
});

test('places outside the day\'s reach are not offered', () => withApp({ placeResolver: mapService().resolver }, async server => {
  assert.deepEqual((await find(server, 'Lejano')).body.places, []);
}));

test('a requested place the day never loaded becomes a stop with the map\'s own facts', () => {
  const map = mapService();
  return withApp({ placeResolver: map.resolver }, async server => {
    assert.ok(!stops(await compose(server)).some(stop => stop.id === 'osm-relation-7726080'));
    const day = await compose(server, { requested_place_refs: ['r7726080'],
      requested_places: [{ place_ref: 'r7726080', name: 'Forged', lat: 1, lng: 1 }] });
    const stop = stops(day).find(entry => entry.id === 'osm-relation-7726080');
    assert.ok(stop, JSON.stringify(verdict(day)));
    assert.equal(stop.label, 'Museo del Prado');
    assert.equal(stop.type, 'museum');
    assert.equal(stop.lat, 40.4138);
    assert.ok(stops(day).length > 1, 'the rest of the day is composed around it');
    assert.equal(verdict(day).honored_count, 1);
    assert.equal(JSON.stringify(day.body).includes('Forged'), false);
    assert.equal(map.calls.filter(url => url.pathname.endsWith('/lookup')).length, 1, 'one read, however often the day loads');
  });
});

test('every kind a sight can have is admitted when asked for', () => {
  const { KINDS } = require('../server/place-candidates/place-significance');
  const tagsFor = { church: ['amenity', 'place_of_worship', { religion: 'christian' }], square: ['place', 'square'], bridge: ['man_made', 'bridge'],
    'town-hall': ['amenity', 'townhall'], theatre: ['amenity', 'theatre'], monument: ['historic', 'monument'], fountain: ['amenity', 'fountain'],
    tower: ['man_made', 'tower'], lighthouse: ['man_made', 'lighthouse'], palace: ['historic', 'palace'], 'historic-site': ['historic', 'ruins'],
    landmark: ['tourism', 'attraction'] };
  const rows = Object.entries(tagsFor).map(([kind, [key, value, extra]], index) =>
    row('way', 900 + index, key, value, `Sitio ${kind}`, 40.4163, -3.7012, extra));
  return withApp({ placeResolver: mapService({ rows }).resolver }, async server => {
    for (const [index, kind] of Object.keys(tagsFor).entries()) {
      assert.ok(KINDS[kind]);
      const day = await compose(server, { requested_place_refs: [`w${900 + index}`] });
      assert.equal(stops(day).find(stop => stop.id === `osm-way-${900 + index}`)?.type, kind, `${kind}: ${JSON.stringify(verdict(day))}`);
    }
  });
});

test('a chain the reader asks for by name is kept, and unknown hours stay unknown', () => withApp({ placeResolver: mapService().resolver }, async server => {
  const day = await compose(server, { requested_place_refs: ['n504'] });
  const stop = stops(day).find(entry => entry.id === 'osm-node-504');
  assert.ok(stop, JSON.stringify(verdict(day)));
  assert.equal(stop.selected_day_hours, undefined);
}));

test('too far, closed that day and an unread map are each said as what they are', async () => {
  await withApp({ placeResolver: mapService().resolver, ...LOCAL_TIME }, async server => {
    const far = await compose(server, { requested_place_refs: ['n503', 'n501'] });
    assert.deepEqual(verdict(far).unhonored, [{ id: 'osm-node-503', reason: 'too_far' }, { id: 'osm-node-501', reason: 'closed_for_day' }]);
    const tuesday = await compose(server, { requested_place_refs: ['n501'], dates: ['2026-05-26'] });
    assert.equal(verdict(tuesday).honored_count, 1, 'open the day after');
    assert.ok(stops(far).length > 1, 'the day itself is still there');
  });
  await withApp({ placeResolver: mapService({ fail: true }).resolver }, async server => {
    const unread = await compose(server, { requested_place_refs: ['r7726080'] });
    assert.deepEqual(verdict(unread).unhonored, [{ id: 'osm-relation-7726080', reason: 'lookup_failed' }]);
    assert.ok(stops(unread).length > 1);
    const gone = await withApp({ placeResolver: mapService({ rows: [] }).resolver }, other => compose(other, { requested_place_refs: ['r7726080'] }));
    assert.deepEqual(verdict(gone).unhonored, [{ id: 'osm-relation-7726080', reason: 'unknown_candidate' }]);
  });
});

test('an invalid or excluded reference never reaches the map', () => {
  const map = mapService();
  return withApp({ placeResolver: map.resolver }, async server => {
    assert.equal((await compose(server, { requested_place_refs: ['Prado'] })).status, 400);
    assert.equal((await compose(server, { requested_place_refs: 'r7726080' })).status, 400);
    const day = await compose(server, { requested_place_refs: ['r7726080'], excluded_candidate_ids: ['osm-relation-7726080'] });
    assert.equal(stops(day).some(stop => stop.id === 'osm-relation-7726080'), false);
    assert.equal(map.placeCalls().length, 0);
  });
});

test('a twin from another source lends its evidence, not its identity', () => {
  const twin = { ...externalRecord('overture-twin', 'Museo del Prado', 'museum', 40.4138, -3.6921, ['kultur']), sources: [
    { provider: 'overture', family: 'open_directory', tier: 'inferred', url: 'https://overturemaps.org/' },
    { provider: 'wikidata', family: 'open_knowledge', tier: 'inferred', url: 'https://www.wikidata.org/wiki/Q160112' },
    { provider: 'visit', family: 'official', tier: 'inferred', url: 'https://example.org/prado' }] };
  return withApp({ placeResolver: mapService().resolver, openDataLoader: makeLoader([...supply(), twin]) }, async server => {
    const day = await compose(server, { requested_place_refs: ['r7726080'] });
    assert.deepEqual(stops(day).filter(stop => stop.label === 'Museo del Prado').map(stop => stop.id), ['osm-relation-7726080']);
    assert.equal(verdict(day).honored_count, 1);
  });
});

test('the local map extract answers without asking the map service', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-place-'));
  try {
    writeExtractStore({ outDir: dir, region: 'testland', dataTimestamp: '2026-11-14T21:20:00Z',
      coverage: [{ outer: [[-4, 40.2], [-3.4, 40.2], [-3.4, 40.6], [-4, 40.6]], holes: [] }],
      elements: [{ type: 'node', id: 9, lat: MADRID.lat, lon: MADRID.lng, tags: { name: 'Bar Ejemplo', amenity: 'bar' } }] });
    const localPlaces = createOsmExtractStore({ dir });
    const map = mapService({ fail: true });
    const places = createRequestedPlaces({ localPlaces, placeResolver: map.resolver });
    const day = places.forRequest(['n9']);
    const records = await day.wrap(async () => [])({ ...MADRID });
    assert.deepEqual(records.map(record => [record.id, record.requested_identity]), [['osm-node-9', true]]);
    assert.equal(map.calls.length, 0);
    assert.deepEqual(await places.search({ query: 'ejemplo', near: MADRID, radiusKm: 3 }),
      { status: 'partial', places: [{ place_ref: 'n9', name: 'Bar Ejemplo', type: 'bar', distance_km: 0 }] });
    assert.equal(localPlaces.near({ lat: 10, lng: 10 }, 1000), null, 'uncovered is not the same as empty');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('late rows keep the loader\'s own record of a requested place, and a hidden place stays hidden', async () => {
  const { SOURCE_COMPLETION } = require('../server/place-candidates/background-source');
  const places = createRequestedPlaces({ placeResolver: mapService().resolver, correct: rows => rows.filter(entry => entry.id !== 'osm-node-26065697') });
  const first = Object.assign([], { loader_status: 'loaded:0' });
  first[SOURCE_COMPLETION] = Promise.resolve([{ ...recordOf({ type: 'relation', id: 7726080, lat: 40.4138, lon: -3.6921,
    tags: { name: 'Loaded Prado', tourism: 'museum' } }) }]);
  const records = await places.forRequest(['r7726080', 'n26065697']).wrap(async () => first)({ ...MADRID });
  assert.equal(records.loader_status, 'loaded:0');
  assert.deepEqual(records.map(record => record.name), ['Museo del Prado']);
  assert.deepEqual((await records[SOURCE_COMPLETION]).map(record => record.name), ['Loaded Prado']);
});

test('a shared day carries the requested place as a kept one, and its reference is derived again on opening', async () => {
  const { attestPublicPlaceRecords } = require('../server/place-candidates/source-url-evidence');
  const { mapOsmElement } = require('../server/place-candidates/open-data-loader');
  const { createPublishedDayStore } = require('../server/planner/published-day-store');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'own-place-share-'));
  const kinds = [{ amenity: 'restaurant' }, { amenity: 'cafe' }, { tourism: 'viewpoint' }];
  const records = attestPublicPlaceRecords(supply().map((entry, index) => mapOsmElement({ type: 'node', id: 100 + index, lat: entry.lat, lon: entry.lng,
    tags: { name: entry.name, wikidata: `Q${100 + index}`, ...kinds[index % 3] } })), 'osm');
  const map = mapService();
  const madrid = Object.assign(async () => [{ label: 'Madrid, España', ...MADRID, confidence: 'high', provenance: 'offline_fixture',
    timezone: 'Europe/Madrid', osm_class: 'place', osm_ref: 'relation/5326784' }],
  { lookupObjects: map.resolver.lookupObjects, searchObjects: map.resolver.searchObjects });
  try {
    await withApp({ placeResolver: madrid, openDataLoader: async () => records, placeSelectionStore: { issue: () => null, read: () => null },
      publishedDayStore: createPublishedDayStore({ directory, clock: () => Date.parse(`${DATE}T07:00:00Z`) }), ...LOCAL_TIME }, async server => {
      const day = await requestJson(server, {
        path: '/api/route-recommendations?lang=en&experimental_agnostic_route_output=1&agnostic_engine_compose=1&include_day_snapshot=1',
        body: { place: 'Madrid', dates: [DATE], preferences: ['food', 'fika', 'views'], day_rhythm: 'balanced', include_external_candidates: 1,
          pinned_candidate_ids: ['osm-relation-7726080'], requested_place_refs: ['r7726080'] },
      });
      assert.ok(stops(day).some(stop => stop.id === 'osm-relation-7726080'), JSON.stringify(verdict(day)));
      assert.equal(day.body.day_snapshot?.state, 'ready');
      const read = await requestJson(server, { method: 'GET', path: `/api/shared-days/${day.body.day_snapshot.ref}` });
      assert.deepEqual(read.body.intent.pinnedCandidateIds, ['osm-relation-7726080']);
      assert.deepEqual(requestedPlaceRefs(read.body.intent.pinnedCandidateIds), ['r7726080']);
    });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a place asked for after a stop was removed joins the shorter day, and the removed stop stays out', () =>
  withApp({ placeResolver: mapService().resolver, ...LOCAL_TIME }, async server => {
    const ids = stops(await compose(server)).map(stop => stop.id);
    assert.ok(ids.length >= 3, `precondition: a day with stops (${ids})`);
    const removed = ids[1];
    const edit = { version: 1, action: 'remove', candidate_id: removed, retained_candidate_ids: ids.filter(id => id !== removed),
      target_stop_count: ids.length - 1, slot_index: 1, replacement_preference: null, removed_candidate_ids: [removed], preserve_retained: false };
    const answer = await compose(server, { day_edit: dayEditWithPlace(edit, 'osm-relation-7726080'),
      requested_place_refs: ['r7726080'], pinned_candidate_ids: ['osm-relation-7726080'] });
    const after = stops(answer).map(stop => stop.id);
    assert.ok(after.includes('osm-relation-7726080'), `the asked-for place is a stop (${after})`);
    assert.equal(after.includes(removed), false);
  }));
