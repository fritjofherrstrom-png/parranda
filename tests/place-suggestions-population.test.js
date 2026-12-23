'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGazetteer, createGazetteerSearch, createLazyGazetteer } = require('../server/place-candidates/place-gazetteer');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const row = (id, name, lat, population, country = 'SE') => [id, name, name, '', lat, 13, 'P', 'PPL', country, '', '', '', '', '', population, '', '', '', ''].join('\t');
const register = () => createGazetteerSearch(buildGazetteer({ citiesTsv: [row(1, 'Same', 55, 1000), row(2, 'Same', 56, 900000), row(3, 'Sameburg', 57, 2000000)].join('\n') }));
const feature = (id, name, lat, countrycode = 'SE') => ({ geometry: { type: 'Point', coordinates: [13, lat] }, properties: { name, countrycode, country: countrycode, type: 'city', osm_key: 'place', osm_value: 'city', osm_type: 'N', osm_id: id } });
async function suggest(features, offlinePlaces = register()) {
 return createPlaceSuggestions({ offlinePlaces, minIntervalMs: 0, fetcher: async () => ({ ok: true, json: async () => ({ features }) }) })('Same');
}
for (const matchingNames of [false, true]) test(`hung register read cannot block healthy ${matchingNames ? 'matching-name' : 'canonical'} answer or next Photon query`, async t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 let reads = 0, degradedCalls = 0;
 const lazy = createLazyGazetteer('/hung', { readFile: () => { reads++; return new Promise(() => {}); } });
 const offlinePlaces = (...args) => { degradedCalls++; return lazy(...args); };
 offlinePlaces.populationFor = lazy.populationFor;
 const calls = [];
 const suggestions = createPlaceSuggestions({ offlinePlaces, minIntervalMs: 0, fetcher: async url => {
  const params = new URL(url).searchParams;
  calls.push([params.get('q'), params.get('lang')]);
  return { ok: true, json: async () => ({ features: [feature(10, matchingNames && !params.get('lang') ? 'サメ' : 'Same', 55)] }) };
 } });
 let first;
 suggestions('Same').then(value => { first = value; });
 await new Promise(setImmediate); // Drain promise work, without advancing the deadline.
 assert.equal(reads, 1, 'population enrichment starts the lazy read');
 assert.equal(first?.status, 'ready', 'healthy answer returns without waiting for the register or deadline');
 assert.equal(first.choices[0].title, 'Same');
 assert.equal(first.choices[0].context.includes('サメ'), matchingNames, 'the native name stays beside the name the reader can read');
 assert.equal(first.choices[0].candidate.osm_ref, 'node/10');
 let next;
 suggestions('Sameb').then(value => { next = value; });
 await new Promise(setImmediate);
 assert.equal(next?.status, 'ready', 'the provider queue is released while the read remains hung');
 assert.ok(calls.some(([query]) => query === 'Sameb'), 'the next query actually reaches Photon');
 t.mock.timers.tick(5000);
 await new Promise(setImmediate);
 assert.equal(degradedCalls, 0, 'a healthy provider response never falls through to the hung register');
 assert.equal(reads, 1, 'the pending read is reused, not retried');
});
test('healthy equal-name choices use gazetteer population before the visible cut, without replacing identity', async () => {
 const out = await suggest([feature(10, 'Same', 55), feature(11, 'Same', 54), feature(12, 'Same', 53), feature(13, 'Same', 52), feature(14, 'Same', 51), feature(20, 'Same', 56), feature(30, 'Sameburg', 57)]);
 assert.deepEqual(out.choices.map(c => c.candidate.osm_ref), ['node/20', 'node/10', 'node/11', 'node/12', 'node/13']);
 const relevant = await suggest([feature(10, 'Same', 55), feature(30, 'Sameburg', 57)]);
 assert.equal(relevant.choices[0].candidate.osm_ref, 'node/10', 'a larger prefix never beats an exact name');
 assert.ok(out.choices.every(c => c.candidate.provenance === 'photon_osm' && !('population' in c.candidate)));
});
test('population requires matching country, name and nearby coordinates; unavailable lookup preserves order', async () => {
 for (const features of [[feature(10, 'Same', 55), feature(20, 'Same', 56, 'NO')], [feature(10, 'Same', 55), feature(20, 'Same', 60)]]) {
  assert.equal((await suggest(features)).choices[0].candidate.osm_ref, 'node/10');
 }
 const features = [feature(10, 'Same', 55), feature(20, 'Same', 56)];
 const ambiguous = createGazetteerSearch(buildGazetteer({ citiesTsv: [row(1, 'Same', 55, 1000), row(2, 'Same', 56, 900000), row(3, 'Same', 56.001, 800000)].join('\n') }));
 assert.equal((await suggest(features, ambiguous)).choices[0].candidate.osm_ref, 'node/10', 'an ambiguous nearby join supplies no population');
 const lazy = createLazyGazetteer('/fixture', { readFile: async () => JSON.stringify(buildGazetteer({ citiesTsv: [row(1, 'Same', 55, 1000), row(2, 'Same', 56, 900000)].join('\n') })) });
 const choice = { kind: 'settlement', title: 'Same', candidate: { lat: 56, lng: 13, admin_context: { country_code: 'SE' } } };
 assert.equal(lazy.populationFor(choice), 0, 'a cold register supplies no population without waiting for its file');
 await new Promise(setImmediate);
 assert.equal(lazy.populationFor(choice), 900000, 'a loaded register supplies population synchronously');
 assert.equal((await suggest(features, lazy)).choices[0].candidate.osm_ref, 'node/20', 'the ready production lazy register enriches ranking too');
 const missing = createLazyGazetteer('/missing', { readFile: async () => { throw new Error('missing'); } });
 assert.equal((await suggest(features, missing)).choices[0].candidate.osm_ref, 'node/10');
 assert.equal((await suggest(features, null)).choices[0].candidate.osm_ref, 'node/10');
});
for (const language of ['en', 'sv']) test(`population uses provider-backed exonym identity, not a translation guess (${language})`, async () => {
 const offlinePlaces = register();
 const suggestions = (sameIdentity) => createPlaceSuggestions({ offlinePlaces, minIntervalMs: 0, fetcher: async url => {
  const english = new URL(url).searchParams.get('lang') === 'en';
  return { ok: true, json: async () => ({ features: [feature(10, 'Same', 55), feature(english && !sameIdentity ? 999 : 20, english ? 'Same' : 'サメ', 56)] }) };
 } });
 const joined = await suggestions(true)('Same', { language });
 assert.equal(joined.choices[0].candidate.osm_ref, 'node/20');
 assert.equal(joined.choices[0].title, 'Same', 'a Latin query reads the verified Latin name');
 assert.match(joined.choices[0].context, /サメ/, 'the native name stays visible');
 assert.equal(joined.choices[0].candidate.provenance, 'photon_osm');
 const unrelated = await suggestions(false)('Same', { language });
 assert.equal(unrelated.choices[0].candidate.osm_ref, 'node/10', 'an English label on another OSM identity is not evidence');
});
test('one lazy read: cold answer does not wait; warm next query and same-query retry use register', async () => {
 let release, reads = 0, calls = 0;
 const lazy = createLazyGazetteer('/fixture', { readFile: () => { reads++; return new Promise(resolve => { release = resolve; }); } });
 const suggestions = createPlaceSuggestions({ offlinePlaces: lazy, minIntervalMs: 0, fetcher: async () => {
  calls++; return { ok: true, json: async () => ({ features: [feature(10, 'Same', 55), feature(20, 'Same', 56)] }) };
 } });
 assert.equal((await suggestions('Same')).choices[0].candidate.osm_ref, 'node/10');
 release(JSON.stringify(buildGazetteer({ citiesTsv: [row(1, 'Same', 55, 1000), row(2, 'Same', 56, 900000)].join('\n') })));
 await new Promise(setImmediate);
 assert.equal((await suggestions('Same', { language: 'sv' })).choices[0].candidate.osm_ref, 'node/20');
 assert.equal((await suggestions('Same')).choices[0].candidate.osm_ref, 'node/20', 'newly available enrichment is used on the next actual query');
 assert.equal(reads, 1); assert.equal(calls, 3);
});
