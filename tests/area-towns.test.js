'use strict';

// "Bali" is a mountain lake in its middle. A whole island, region or country is
// answered with its towns. Real register, controlled map; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { buildApp } = require('../server/app');
const { askForTown } = require('../server/planner/area-town-choice');
const { isWideArea, townsInArea, townGuides, MAX_TOWNS } = require('../server/place-candidates/area-towns');
const { createNominatimPlaceResolver } = require('../server/place-candidates/place-resolver');
const { createPlaceSelectionStore } = require('../server/place-candidates/place-selection');
const { withKnownTowns } = require('../server/place-candidates/known-towns');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const { haversineKm } = require('../server/candidates/area-intelligence');
const { requestJson } = require('./helpers/planner-reservoir-compare');
const { BALI, baliMap } = require('./helpers/wide-area-map');

const scope = (kind, diagonal) => ({ source: 'fixture', kind, bounds: { south: 0, north: diagonal / 111.32, west: 0, east: 0.001 },
  width_km: 0.1, height_km: diagonal, diagonal_km: diagonal, collection_mode: diagonal <= 15 ? 'local_anchor' : diagonal <= 80 ? 'regional_bounded' : 'broad_anchor_only' });

test('an island or a region is too wide, and a town or a municipality searched whole is not', () => {
  assert.equal(isWideArea(scope('region', 200)), true);
  assert.equal(isWideArea(scope('unknown', 200)), true);
  assert.equal(isWideArea(scope('unknown', 40)), true, 'a small island has its towns too');
  assert.equal(isWideArea(scope('unknown', 9)), false);
  assert.equal(isWideArea(scope('region', 40)), false);
  assert.equal(isWideArea(scope('municipality', 40)), false);
  assert.equal(isWideArea(scope('settlement', 200)), false, 'a city as wide as its district is still that city');
  assert.equal(isWideArea(null), false);
});

test('the towns lie inside the outline, the most written about first and none beside another', () => {
  const towns = townsInArea({ rings: BALI });
  assert.deepEqual(towns.slice(0, 3).map(({ name }) => name), ['Denpasar', 'Ubud', 'Kuta']);
  assert.ok(towns.length <= MAX_TOWNS);
  assert.ok(towns.every(({ country }) => country === 'id'));
  assert.ok(towns.every((one, at) => towns.every((two, other) => other === at || haversineKm(one, two) >= 5)));
  const italy = townsInArea({ country: 'it' });
  assert.equal(italy.length, MAX_TOWNS);
  assert.ok(italy.some(({ name }) => name === 'Rome'));
  const around = [[11, 41], [14, 41], [14, 43], [11, 43], [11, 41]], hole = [[12.3, 41.7], [12.7, 41.7], [12.7, 42.1], [12.3, 42.1], [12.3, 41.7]];
  assert.ok(townsInArea({ rings: [around] }).some(({ name }) => name === 'Rome'), 'the small state inside a city does not take its place');
  assert.ok(!townsInArea({ rings: [around, hole] }).some(({ name }) => name === 'Rome'), 'what the outline leaves out is outside');
  assert.deepEqual(townsInArea({ rings: [[[-40, 30], [-39, 30], [-39, 31], [-40, 30]]] }), []);
  assert.deepEqual(townsInArea({}), []);
});

test('a town is known by its name and its place together', () => {
  const ubud = { lat: -8.507, lng: 115.263, country: 'id' };
  assert.ok(townGuides({ ...ubud, names: ['Ubud'] }) > 0);
  assert.equal(townGuides({ ...ubud, names: ['A farm outside Ubud'] }), 0);
  assert.equal(townGuides({ ...ubud, country: 'my', names: ['Ubud'] }), 0);
  assert.equal(townGuides({ ...ubud, lat: -7, names: ['Ubud'] }), 0);
});

function resolverOf(map) {
  return createNominatimPlaceResolver({ minIntervalMs: 0, fetcher: map.fetcher });
}

test('the outline is read once, and a failed reading is not kept', async () => {
  const map = baliMap(), resolver = resolverOf(map);
  const first = await resolver.lookupOutline('r1615621', { detailKm: 0.1 });
  assert.deepEqual(first, { status: 'ok', rings: BALI });
  await resolver.lookupOutline('r1615621', { detailKm: 0.1 });
  assert.equal(map.asked.length, 1);
  assert.equal(map.asked[0].searchParams.get('polygon_geojson'), '1');
  assert.equal((await resolver.lookupOutline('not a reference')).status, 'invalid');
  const failing = baliMap({ failOutline: 1 }), again = resolverOf(failing);
  assert.equal((await again.lookupOutline('r1615621')).status, 'unavailable');
});

const resolution = (overrides = {}) => ({
  anchor: { lat: -8.2, lng: 115.19 }, placeContext: { region: 'Bali', country: 'Indonesia', country_code: 'id' }, spatialScope: scope('region', 200),
  intake: { mode: 'place', query: 'Bali', status: 'resolved', blockers: [], resolved: { label: 'Bali, Indonesien', place_ref: 'r1615621' } }, ...overrides,
});

test('every town offered is a signed choice, named in the language of the page', async () => {
  const placeSelectionStore = createPlaceSelectionStore({ secret: Buffer.alloc(32, 7) });
  const options = { placeResolver: resolverOf(baliMap()), placeSelectionStore, language: 'sv' };
  const { anchor, intake } = await askForTown(resolution(), options);
  assert.equal(anchor, null);
  assert.deepEqual([intake.status, intake.blockers, intake.area], ['unresolved', ['place_area_too_wide'], { label: 'Bali' }]);
  assert.equal(intake.candidates_considered, intake.candidates.length);
  const ubud = intake.candidates.find(({ title }) => title === 'Ubud');
  assert.equal(ubud.query, 'Ubud, Bali, Indonesien');
  assert.ok(ubud.sights.includes('Goa Gajah') && Array.isArray(ubud.draws), 'with what there is');
  const receipt = placeSelectionStore.read(ubud.selection_id);
  assert.deepEqual([receipt.label, receipt.lat, receipt.lng], [ubud.query, ubud.lat, ubud.lng]);

  const scotland = resolution({ placeContext: { country: 'United Kingdom', country_code: 'gb' },
    intake: { ...resolution().intake, resolved: { label: 'Skottland', place_ref: 'r58446' } } });
  const north = [[[-7.5, 55.3], [-2, 55.9], [-1, 60], [-7.5, 59], [-7.5, 55.3]]];
  const nation = await askForTown(scotland, { ...options, placeResolver: { lookupOutline: async () => ({ status: 'ok', rings: north }) } });
  assert.deepEqual(nation.intake.candidates.slice(0, 2).map(({ query }) => query), ['Glasgow, Skottland, Storbritannien', 'Edinburgh, Skottland, Storbritannien'],
    'a country in another one has its own towns, not London');

  const council = resolution({ placeContext: { region: 'Canarias', country: 'España', country_code: 'es' },
    intake: { ...resolution().intake, resolved: { label: 'Cabildo Insular de Lanzarote, España', place_ref: 'r3253929' } } });
  const around = [[[-14, 28.7], [-13.3, 28.7], [-13.3, 29.3], [-14, 29.3], [-14, 28.7]]];
  const island = await askForTown(council, { ...options, placeResolver: { lookupOutline: async () => ({ status: 'ok', rings: around }) } });
  assert.equal(island.intake.area.label, 'Lanzarote', 'the island, not the council the map names');
  assert.ok(island.intake.candidates.every(({ query }) => query.endsWith(', Lanzarote, Spanien')));

  const country = (language) => askForTown(resolution({ placeContext: { country: 'Italien', country_code: 'it' },
    intake: { ...resolution().intake, resolved: { label: 'Italien', place_ref: 'r365331' } } }), { ...options, placeResolver: null, language });
  const titles = async (language) => (await country(language)).intake.candidates.map(({ title }) => title);
  assert.ok((await titles('sv')).includes('Florens'));
  assert.ok((await titles('en')).includes('Florence'), 'a country needs no outline: the register knows each town\'s country');
});

test('without an answer about the area the day is planned as before', async () => {
  const placeSelectionStore = createPlaceSelectionStore({ secret: Buffer.alloc(32, 7) });
  const placeResolver = resolverOf(baliMap());
  const same = async (given, options) => assert.equal(await askForTown(given, { placeResolver, placeSelectionStore, ...options }), given);
  await same(resolution({ spatialScope: scope('settlement', 30) }));
  await same(resolution({ intake: { ...resolution().intake, mode: 'coordinates' } }));
  await same({ anchor: null, intake: { mode: 'place' }, placeContext: null, spatialScope: null });
  await same(resolution(), { placeSelectionStore: null });
  await same(resolution(), { placeResolver: null });
  await same(resolution(), { placeResolver: resolverOf(baliMap({ failOutline: 9 })) });
  await same(resolution(), { placeResolver: { lookupOutline: async () => { throw new Error('offline'); } } });
  await same(resolution(), { placeResolver: { lookupOutline: async () => ({ status: 'ok', rings: [[[-40, 30], [-39, 30], [-39, 31], [-40, 30]]] }) } });
});

test('the link to a chosen town finds the same town again when the map has no single answer', async () => {
  const at = (lat, lng, confidence = 'medium') => ({ label: 'x', lat, lng, confidence });
  const of = (candidates, outline = { status: 'ok', rings: BALI }) => withKnownTowns(Object.assign(async () => candidates, { lookupOutline: async () => outline }));
  const found = async (resolver, query, language = 'sv') => (await resolver.resolveWithStatus(query, { language })).candidates;
  const offered = townsInArea({ rings: BALI }).find(({ name }) => name === 'Ubud');
  const [ubud] = await found(of([at(-8.5, 115.26), at(-8.51, 115.27)]), 'Ubud, Bali, Indonesien');
  assert.deepEqual([ubud.label, ubud.lat, ubud.lng], ['Ubud, Bali, Indonesien', offered.lat, offered.lng]);
  assert.equal((await found(of([]), 'Florens, Italien'))[0].label, 'Florens, Italien');
  assert.equal((await found(of([]), 'Florence, Italy', 'en'))[0].label, 'Florence, Italy');

  const single = [at(1, 2)], several = [at(48.4, -123.4), at(10, 10)];
  assert.deepEqual(await found(of(single), 'Ubud, Bali, Indonesien'), single, 'one answer from the map stands');
  assert.deepEqual(await found(of(several), 'Victoria, Kanada'), several, 'a name several places share is still asked about');
  for (const query of ['Ubud', 'Ubud, Bali', 'Ubud, Java, Indonesien', 'Ubud, Bali, Malaysia', 'Bar Ubud, Bali, Indonesien', 'Ubud, , Indonesien', '', null]) {
    assert.deepEqual(await found(of([], query?.includes('Java') ? { status: 'ok', rings: [[[106, -8], [114, -8], [114, -6], [106, -8]]] } : undefined), query), [], String(query));
  }
  assert.deepEqual(await found(of([], { status: 'unavailable', rings: [] }), 'Ubud, Bali, Indonesien'), [], 'not placed without the outline');
});

async function serve(t, options) {
  const server = buildApp({ openDataLoader: null, eventSupply: null, sourceCatalog: null, reviewedPlaceSource: null, weatherProvider: async () => null, ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return server;
}

test('Bali found in the search, chosen, and answered with towns that can be chosen in turn', async (t) => {
  const map = baliMap();
  const server = await serve(t, { placeResolver: resolverOf(map), placeSuggestions: createPlaceSuggestions({ minIntervalMs: 0, fetcher: async () => ({ ok: true, json: async () => ({ features: [] }) }) }) });
  const found = (await requestJson(server, { path: '/api/place-suggestions?lang=sv', body: { query: 'Bali' } })).body.choices[0];
  assert.deepEqual([found.title, found.context, found.place_ref], ['Bali', 'Indonesien', 'r1615621']);
  const day = async (choice) => (await requestJson(server, { path: '/api/route-recommendations?lang=sv', body: {
    place: choice.query, place_selection: choice.selection_id, ...(choice.place_ref ? { place_ref: choice.place_ref } : {}),
    dates: ['2027-01-03'], day_rhythm: 'balanced', experimental_agnostic_route_output: 1 } })).body.agnostic_route_output_experiment.intake;
  const asked = await day(found);
  assert.deepEqual(asked.blockers, ['place_area_too_wide']);
  const before = map.asked.length;
  const ubud = await day(asked.candidates.find(({ title }) => title === 'Ubud'));
  assert.equal(ubud.status, 'resolved');
  assert.equal(ubud.resolved.label, 'Ubud, Bali, Indonesien');
  assert.equal(map.asked.length, before, 'the chosen town is not looked up again');
});
