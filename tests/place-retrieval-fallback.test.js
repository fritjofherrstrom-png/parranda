'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const { buildGazetteer, createGazetteerSearch, createLazyGazetteer } = require('../server/place-candidates/place-gazetteer');
const feature = (id, name, lat, extra = {}) => ({ geometry: { type: 'Point', coordinates: [13, lat] }, properties: { name, countrycode: 'SE', country: 'SE', type: 'city', osm_key: 'place', osm_value: 'town', osm_type: 'N', osm_id: id, ...extra } });
const page = () => Array.from({ length: 20 }, (_, i) => feature(i + 1, 'Velora', 30 + i));
const row = (id, lat, country = 'SE') => [id, 'Velora', 'Velora', '', lat, 13, 'P', 'PPL', country, '', '', '', '', '', 900000, '', '', '', ''].join('\t');
const register = (rows = [row(100, 60)]) => createGazetteerSearch(buildGazetteer({ citiesTsv: rows.join('\n') }));
async function run(canonical, english, offlinePlaces = register(), query = 'Velora') {
 const calls = [];
 const result = await createPlaceSuggestions({ offlinePlaces, minIntervalMs: 0, fetcher: async url => {
  const params = new URL(url).searchParams; calls.push(params);
  return { ok: true, json: async () => ({ features: params.get('lang') ? english : canonical }) };
 } })(query);
 assert.equal(calls.length, canonical.length ? 2 : 1);
 assert.ok(calls.every(p => p.get('limit') === '20'));
 return result;
}
test('saturated homonym page retrieves absent corroborated English-owned identity', async () => {
 const result = await run(page(), [feature(100, 'Velora', 60)]);
 assert.equal(result.choices[0].candidate.osm_ref, 'node/100');
 assert.equal(result.choices[0].title, 'Velora');
 assert.equal(result.choices[0].candidate.provenance, 'photon_osm');
 assert.equal(result.choices[0].candidate.lat, 60);
});
test('nonmajor boundary settlement shows its verified Latin name beside the native one and ranks by it', async () => {
 const native = feature(100, '原名', 60, { osm_key: 'boundary' });
 const result = await run([feature(1, 'Velora', 30), native], [feature(100, 'Velora', 60, { osm_key: 'boundary' })]);
 assert.equal(result.choices[0].title, 'Velora');
 assert.match(result.choices[0].context, /原名/);
 assert.equal(result.choices[0].candidate.osm_ref, 'node/100');
});
for (const mode of ['absent', 'hung', 'missing', 'ambiguous', 'wrong-country']) test(`${mode} register cannot admit a new English identity`, async () => {
 let offline;
 if (mode === 'hung') offline = createLazyGazetteer('/fixture-hung', { readFile: () => new Promise(() => {}) });
 if (mode === 'missing') offline = createLazyGazetteer('/fixture-missing', { readFile: async () => { throw Error('missing'); } });
 if (mode === 'ambiguous') offline = register([row(100, 60), row(101, 60.001)]);
 if (mode === 'wrong-country') offline = register([row(100, 60, 'NO')]);
 const result = await run(page(), [feature(100, 'Velora', 60)], offline || null);
 assert.ok(result.choices.every(c => c.candidate.osm_ref !== 'node/100'));
});
for (const mismatch of [{ osm_key: 'boundary' }, { type: 'state' }, { countrycode: 'NO' }, { countrycode: '' }, { lat: 61 }]) test(`seen OSM ref cannot bypass mismatch ${JSON.stringify(mismatch)}`, async () => {
 const canonical = page(); canonical[0] = feature(100, '原名', 60);
 const { lat = 60, ...extra } = mismatch;
 const result = await run(canonical, [feature(100, 'Velora', lat, extra)]);
 const existing = result.choices.find(c => c.candidate.osm_ref === 'node/100');
 assert.equal(existing, undefined, 'mismatched English identity must neither alias nor reintroduce the fuzzy native row');
});
test('different ref within 150m cannot mask a canonical identity', async () => {
 const canonical = page(); canonical[0] = feature(99, '原名', 60.0005);
 const result = await run(canonical, [feature(100, 'Velora', 60)]);
 assert.ok(result.choices.every(c => c.candidate.osm_ref !== 'node/100'));
});
test('irrelevant English names are not admitted even with corroboration', async () => {
 const result = await run(page(), [feature(100, 'Unrelated', 60)], { populationFor: () => 900000 });
 assert.ok(result.choices.every(c => c.candidate.osm_ref !== 'node/100'));
});
test('unsaturated canonical page never admits an absent English identity', async () => {
 const result = await run([feature(1, '原名', 30)], [feature(100, 'Velora', 60)]);
 assert.equal(result.choices.length, 1);
 assert.equal(result.choices[0].title, '原名');
});
test('healthy empty stays empty without English lookup', async () => {
 assert.deepEqual((await run([], [feature(100, 'Velora', 60)])).choices, []);
});
