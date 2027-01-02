'use strict';

// The map search leaves islands out and knows areas by local and English names,
// so "Kreta" and "Italien" gave farms. Real registers, controlled map search.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const { areasNamed, areaOf } = require('../server/place-candidates/area-names');

const feature = (name, type, [lat, lng], id, extra = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] },
  properties: { name, type, country: 'Country', countrycode: 'XX', osm_key: 'place', osm_value: type === 'city' ? 'village' : type, osm_type: 'R', osm_id: id, ...extra } });
const suggest = (features) => createPlaceSuggestions({ minIntervalMs: 0, gazetteer: null,
  fetcher: async () => (features ? { ok: true, json: async () => ({ features }) } : { ok: false, status: 503 }) });
const shown = async (features, query, language = 'sv') => (await suggest(features)(query, { language })).choices.map(({ title, kind, context }) => [title, kind, context]);

test('an island or a country goes before the farms that share its name', async () => {
  const farms = (name) => [feature(name, 'city', [59, 15], 1), feature(name, 'city', [48, 16], 2)];
  for (const [query, title, kind, context] of [['Kreta', 'Kreta', 'island', 'Grekland'], ['Italien', 'Italien', 'country', ''], ['mallorca', 'Mallorca', 'island', 'Spanien'], ['Crete', 'Kreta', 'island', 'Grekland']]) {
    const rows = await shown(farms(query), query);
    assert.deepEqual(rows[0], [title, kind, context], query);
    assert.equal(rows.length, 3, 'the places of that name stay');
  }
  assert.deepEqual((await shown(farms('Crete'), 'Crete', 'en'))[0], ['Crete', 'island', 'Greece']);
});

test('a town that is written about itself keeps its place before the area', async () => {
  const york = await shown([feature('New York', 'city', [40.713, -74.006], 175905, { countrycode: 'US', country: 'United States' }),
    feature('New York', 'state', [43, -75], 175906, { countrycode: 'US', country: 'United States' })], 'New York', 'en');
  assert.deepEqual(york.map(([, kind]) => kind), ['settlement', 'region'], 'the map\'s own row for the state is not doubled');
});

test('a city that is its own country comes before the country, however it is spelt', async () => {
  const city = feature('Hong Kong', 'city', [22.279, 114.163], 913111, { countrycode: 'HK', country: 'Hong Kong' });
  assert.deepEqual(await shown([city], 'Hongkong'), [['Hong Kong', 'settlement', 'Hongkong'], ['Hongkong', 'country', '']]);
});

test('a country and its state of the same name are two answers, the country first', async () => {
  assert.deepEqual((await shown([], 'Mexiko')).map(([title, kind]) => [title, kind]), [['Mexiko', 'country'], ['Mexiko', 'region']]);
});

test('the map\'s own row for the area is moved up, not repeated', async () => {
  const out = await suggest([feature('Bali', 'city', [22.6, 88.3], 7), feature('Bali', 'state', [-8.2, 115.2], 1615621, { countrycode: 'ID', country: 'Indonesia', extent: [114.4, -7.5, 115.8, -9] })])('Bali', { language: 'en' });
  assert.deepEqual(out.choices.map(({ candidate }) => candidate.osm_ref), ['relation/1615621', 'relation/7']);
  assert.ok(out.choices[0].candidate.spatial_scope, 'with the bounds the map gave it');
});

test('a half-written name offers a well-known area, never first and never beside a place called just that', async () => {
  const names = async (...given) => (await shown(...given)).map(([title]) => title);
  assert.deepEqual(await names([feature('Mallorcan Farm', 'city', [50, 10], 1)], 'Mallor'), ['Mallorcan Farm', 'Mallorca']);
  assert.deepEqual(await names([feature('Wash', 'city', [50, 10], 1)], 'wash', 'en'), ['Wash']);
  assert.deepEqual(await names([feature('Ma', 'city', [50, 10], 1)], 'Ma'), []);
});

test('without the map an area still answers to its full name, and only then', async () => {
  const out = await suggest(null)('Kreta', { language: 'sv' });
  assert.deepEqual([out.status, out.choices.map(({ title }) => title)], ['ready', ['Kreta']]);
  assert.deepEqual(await suggest(null)('Kret', { language: 'sv' }).then(({ status, choices }) => [status, choices]), ['unavailable', []]);
  assert.equal((await suggest(null)('Nowhere in particular')).status, 'unavailable');
  const gone = new AbortController();
  gone.abort();
  assert.deepEqual((await suggest(null)('Kreta', { signal: gone.signal })).choices, [], 'a search that was left is not answered');
});

test('an area is a name and the number of its outline: no bounds, no class, and its source named', () => {
  const [bali] = areasNamed('Bali', { language: 'sv' });
  assert.deepEqual([bali.query, bali.candidate.osm_ref, bali.candidate.attribution, bali.candidate.license], ['Bali, Indonesien', 'relation/1615621', 'Wikidata', 'CC0-1.0']);
  assert.equal(bali.candidate.spatial_scope, undefined);
  assert.equal(bali.candidate.osm_class, undefined, 'so the map is asked where it lies once it is chosen');
  assert.deepEqual(areasNamed('Borneo', { language: 'en' })[0].context, '', 'three countries share it');
  assert.deepEqual(areasNamed('Georgia', { language: 'en' }).map(({ kind, context }) => [kind, context]), [['country', ''], ['region', 'United States']]);
  assert.deepEqual(areaOf('relation/453129', 'sv'), { title: 'Kreta', whole: false, country: 'gr' });
  assert.deepEqual(['relation/50046', 'relation/51701', 'relation/58446'].map((ref) => areaOf(ref, 'sv')), [{ title: 'Danmark', whole: true, country: 'dk' },
    { title: 'Schweiz', whole: true, country: 'ch' }, { title: 'Skottland', whole: false, country: 'gb' }], 'Scotland is not all of its country');
  assert.equal(areaOf('relation/1', 'sv'), null);
  for (const query of ['', ' ', 'Xy', 'Nowhere in particular']) assert.deepEqual(areasNamed(query), []);
});
