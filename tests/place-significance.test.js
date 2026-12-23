'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { createPlaceSignificanceSource, createCachedPlaceSignificanceSource, significanceRank, normalizeSignificance, kindOf } =
  require('../server/place-candidates/place-significance');
const { mapOsmElement, composeOpenDataLoaders } = require('../server/place-candidates/open-data-loader');
const { publicSourceUrlsForRecords, attestPublicPlaceRecords } = require('../server/place-candidates/source-url-evidence');
const { createExternalOpenProvider } = require('../server/place-candidates/external-open-provider');
const { resolveCandidateIdentity } = require('../server/candidates/entity-resolution');

const AT = { lat: 41.1496, lng: -8.611 };
const page = (qid, others) => ({ title: qid, langlinkscount: others, pageprops: { wikibase_item: qid } });
const entity = (qid, kinds, { ended = false, relation = null } = {}) => kinds.map(kind => ({
  item: { value: `http://www.wikidata.org/entity/${qid}` }, class: { value: `http://www.wikidata.org/entity/${kind}` },
  pt: { value: 'Point(-8.6112 41.1428)' }, ...(ended ? { ended: { value: '1900-01-01T00:00:00Z' } } : {}),
  ...(relation ? { r: { value: relation } } : {}),
}));
const object = (path, tags) => Object.entries(tags).map(([key, value]) => ({
  o: { value: `https://www.openstreetmap.org/${path}` }, p: { value: `https://www.openstreetmap.org/wiki/Key:${key}` }, v: { value },
}));

const ARTICLES = [page('Q1', 120), page('Q2', 21), page('Q3', 30), page('Q4', 7), page('Q5', 40), page('Q6', 25), page('Q7', 1), page('Q8', 50)];
const ENTITIES = [
  ...entity('Q1', ['Q1549591']), // the city itself
  ...entity('Q2', ['Q2977', 'Q210272'], { relation: '11' }), // a cathedral
  ...entity('Q3', ['Q14276458']), // "deck arch bridge": a kind this module has no words for
  ...entity('Q4', ['Q207694']), // an art museum
  ...entity('Q5', ['Q23413'], { ended: true }), // a castle that is gone
  ...entity('Q6', ['Q16970']), // a church no map object states
  ...entity('Q7', ['Q16970']),
  ...entity('Q8', ['Q3918', 'Q16560']), // a university in a palace
];
const OBJECTS = [
  ...object('relation/1', { name: 'Porto', wikidata: 'Q1', boundary: 'administrative' }),
  ...object('node/21', { name: 'Sé', wikidata: 'Q2', public_transport: 'platform' }),
  ...object('way/22', { name: 'Sé do Porto', wikidata: 'Q2', amenity: 'place_of_worship', religion: 'christian', opening_hours: 'Mo-Su 09:00-18:30' }),
  ...object('way/3', { name: 'Ponte Luiz I', wikidata: 'Q3', man_made: 'bridge' }),
  ...object('way/4', { name: 'Museu Soares\ndos Reis', wikidata: 'Q4', tourism: 'museum' }),
  ...object('way/5', { name: 'Castelo', wikidata: 'Q5', historic: 'castle' }),
  ...object('way/8', { name: 'Reitoria', wikidata: 'Q8', building: 'palace' }),
];

function services({ graph = true, articles = ARTICLES, calls = [] } = {}) {
  return async (url) => {
    calls.push(url);
    const json = value => ({ ok: true, json: async () => value });
    if (url.startsWith('https://en.wikipedia.org/')) return json({ query: { pages: articles } });
    if (url.startsWith('https://query.wikidata.org/')) return json({ results: { bindings: ENTITIES } });
    if (url.startsWith('https://qlever.')) {
      if (!graph) throw new Error('down');
      return json({ results: { bindings: OBJECTS } });
    }
    return json([{ osm_type: 'relation', osm_id: 11, category: 'amenity', type: 'place_of_worship', namedetails: { name: 'Sé do Porto' },
      extratags: { wikidata: 'Q2', religion: 'christian' } }]);
  };
}
const load = options => createPlaceSignificanceSource({ fetcher: services(options), mapElement: mapOsmElement })(AT);

test('a sight needs an article, a standing kind and a map object that states the same identity', async () => {
  const rows = await load();
  assert.deepEqual(rows.map(row => [row.id, row.name, row.type, row.significance.languages]), [
    ['osm-way-3', 'Ponte Luiz I', 'bridge', 31],
    ['osm-way-22', 'Sé do Porto', 'church', 22],
    ['osm-way-4', 'Museu Soares dos Reis', 'museum', 8],
  ]);
  // The city, the vanished castle, the unmapped church, the little-known one
  // and the university are all absent.
  for (const row of rows) assert.deepEqual(row.sources.map(source => source.family), ['map', 'open_knowledge']);
  assert.equal(rows[1].opening_hours, 'Mo-Su 09:00-18:30');
});

test('a bridge counts as culture only when it is widely known', async () => {
  const known = await load();
  assert.ok(known[0].tags.includes('klassiker'));
  const lesser = await load({ articles: [page('Q3', 9)] });
  assert.deepEqual(lesser.map(row => [row.name, row.tags.includes('klassiker')]), [['Ponte Luiz I', false]]);
});

test('without the map graph the entities\' own map links are looked up instead', async () => {
  const calls = [];
  const rows = await load({ graph: false, calls });
  assert.deepEqual(rows.map(row => row.id), ['osm-relation-11']);
  assert.match(calls.at(-1), /osm_ids=R11/);
});

test('a dense centre is read in quarters, a small place with one call', async () => {
  const many = Array.from({ length: 500 }, (_, index) => page(`Q${9000 + index}`, 0));
  const calls = [];
  await load({ articles: many, calls });
  assert.equal(calls.filter(url => url.includes('en.wikipedia.org')).length, 5);
  const quiet = [];
  assert.deepEqual(await load({ articles: [], calls: quiet }), []);
  assert.equal(quiet.length, 1);
});

test('a failure is silent, is not cached and rests the services', async () => {
  let calls = 0, clock = 0;
  const kept = new Map();
  const cache = { peek: key => kept.get(key) || null, async get(key, producer, { shouldStore }) {
    const rows = await producer(); if (shouldStore(rows)) kept.set(key, rows); return rows; } };
  const source = createCachedPlaceSignificanceSource({ cache, now: () => clock, pauseMs: 1000,
    source: createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: async () => { calls += 1; throw new Error('down'); } }) });
  assert.deepEqual(await source.load(AT), []);
  assert.deepEqual(await source.load(AT), []);
  assert.equal(calls, 1);
  assert.equal(kept.size, 0);
  clock = 1001;
  await source.load(AT);
  assert.equal(calls, 2);
});

test('a slow answer never holds the day, and is there for the next view', async () => {
  let finish;
  const kept = new Map();
  const cache = { peek: key => kept.get(key) || null, async get(key, producer) { const rows = await producer(); kept.set(key, rows); return rows; } };
  const source = createCachedPlaceSignificanceSource({ cache, waitMs: 5, source: () => new Promise(resolve => { finish = resolve; }) });
  assert.deepEqual(await source.load(AT), []);
  finish([{ id: 'osm-way-1' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await source.load(AT)).map(row => row.id), ['osm-way-1']);
});

test('the composed loader carries the sights beside the map, with their public addresses attested', async () => {
  const sights = attestPublicPlaceRecords(await load(), 'osm');
  const loader = composeOpenDataLoaders(async () => [], null, null, null, {
    significanceSource: { eager: true, primaryRescue: false, joinsRescue: true, readCached: () => [], load: async () => sights } });
  const rows = await loader(AT);
  assert.deepEqual(rows.map(row => row.name), ['Ponte Luiz I', 'Sé do Porto', 'Museu Soares dos Reis']);
  assert.ok(publicSourceUrlsForRecords(rows).has('https://www.openstreetmap.org/way/3'));
});

test('significance belongs to the place, whichever source keeps its identity', async () => {
  const [bridge] = await load({ articles: [page('Q3', 30)] });
  const directory = { ...bridge, id: 'osm-node-1', tags: ['landmark'], significance: undefined };
  const candidates = createExternalOpenProvider({ key: 'x' }, { dataset: [directory, bridge] }).listCandidates();
  const { candidates: merged } = resolveCandidateIdentity(candidates);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].significance, { languages: 31, source: 'wikipedia' });
  assert.ok(merged[0].tags.includes('klassiker'));
});

test('the steps are wide and the published value is closed', () => {
  assert.deepEqual([3, 7, 8, 19, 20, 44, 45, 158].map(value => significanceRank(value)), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual(normalizeSignificance({ languages: 22, source: 'x', note: '<b>' }), { languages: 22, source: 'wikipedia' });
  for (const bad of [null, {}, { languages: '22' }, { languages: 0 }, { languages: 9999 }, { languages: 2.5 }]) {
    assert.equal(normalizeSignificance(bad), null);
  }
});

test('an unknown kind is dropped, never guessed', () => {
  assert.equal(kindOf(['Q99999999'], { building: 'yes', name: 'Old Palace Museum' }), null);
  assert.equal(kindOf(['Q23413', 'Q33506'], { tourism: 'museum' }), 'castle');
  assert.equal(kindOf(['Q16970', 'Q19860854'], { amenity: 'place_of_worship' }), null);
});
