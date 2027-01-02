'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { createPlaceSignificanceSource, createCachedPlaceSignificanceSource, significanceRank, normalizeSignificance, kindOf, mapArticles } =
  require('../server/place-candidates/place-significance');
const { mapOsmElement, composeOpenDataLoaders, createMapGraphGate, createMapGraphSource, createOpenDataLoader } = require('../server/place-candidates/open-data-loader');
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
  const looked = [];
  const rows = await createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: services({ graph: false, calls }),
    lookup: async ids => { looked.push(ids); return (await services()('https://lookup.example/')).json(); } })(AT);
  assert.deepEqual(rows.map(row => row.id), ['osm-relation-11']);
  assert.deepEqual(looked, [['R11']]);
  assert.equal(rows.partial, true);
  // Without the shared queue the lookup service is not asked at all.
  assert.equal((await load({ graph: false, calls })).source_error, 'fetch_error');
  assert.equal(calls.some(url => url.includes('nominatim')), false);
});

// The same objects as the map server prints them.
const SERVER_OBJECTS = [...OBJECTS.reduce((byId, row) => {
  const [type, id] = row.o.value.split('/').slice(-2);
  const element = byId.get(row.o.value) || { type, id: Number(id), tags: {} };
  element.tags[row.p.value.split('Key:')[1]] = row.v.value;
  return byId.set(row.o.value, element);
}, new Map()).values()];

test('when the map graph refuses, the map server is asked for the same identities and the day loses nothing', async () => {
  const asked = [], looked = [];
  const whole = await load();
  const rows = await createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: services({ graph: false }),
    askMap: async query => { asked.push(query); return { elements: [...SERVER_OBJECTS, { type: 'area', id: 1 }, null] }; },
    lookup: async ids => { looked.push(ids); return []; } })(AT);
  assert.deepEqual(rows, whole);
  // The whole answer, so it is kept like one; and the last way is not needed.
  assert.equal(rows.partial, undefined);
  assert.deepEqual(looked, []);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^\[out:json\]\[timeout:9\];nwr\["wikidata"~"\^\(Q1\|Q8\|Q5\|Q3\|Q6\|Q2\|Q4\)\$"\]\(around:3000,41\.1496,-8\.6110\);out tags qt;$/);
});

test('a graph that answers is enough; one that is slow does not hold the day', async () => {
  const asked = [];
  const askMap = async query => { asked.push(query); return { elements: SERVER_OBJECTS }; };
  assert.equal((await createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: services(), askMap })(AT)).length, 3);
  assert.deepEqual(asked, []);
  const slow = async (url, options) => url.startsWith('https://qlever.')
    ? new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')))) : services()(url);
  const rows = await createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: slow, askMap, secondAskMs: 5, stepTimeoutMs: 200 })(AT);
  assert.deepEqual([rows.length, asked.length], [3, 1]);
  // Both ways silent: the few objects the entities link to, used for a while only.
  const few = await createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: services({ graph: false }), askMap: async () => null,
    lookup: async () => (await services()('https://lookup.example/')).json() })(AT);
  assert.deepEqual([few.map(row => row.id), few.partial], [['osm-relation-11'], true]);
});

test('a refusal from the map graph is obeyed by every question to it', async () => {
  let clock = 1_000_000;
  const gate = createMapGraphGate({ now: () => clock, maxWaitMs: 50 });
  const graphCalls = [];
  const refusing = async url => {
    if (!url.startsWith('https://qlever.')) return services()(url);
    graphCalls.push(url);
    return { ok: false, status: 429, headers: { get: name => (name === 'retry-after' ? '600' : null) } };
  };
  const sights = createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: refusing, graphGate: gate, askMap: async () => ({ elements: SERVER_OBJECTS }) });
  assert.equal((await sights(AT)).length, 3);
  assert.equal((await sights(AT)).length, 3);
  assert.equal(graphCalls.length, 1, 'not asked again before the pause is over');
  const kinds = createMapGraphSource({ gate, now: () => clock, fetcher: refusing });
  assert.ok((await kinds.load(AT, { intents: ['museums'], radiusKm: 2 })).source_error);
  assert.equal(graphCalls.length, 1, 'the other question to the same service waits too');
  clock += 601_000;
  await sights(AT);
  assert.equal(graphCalls.length, 2);
});

test('the loader answers another question through its own servers and gate', async () => {
  const urls = [];
  const loader = createOpenDataLoader({ endpoints: ['https://one.example/', 'https://two.example/'], fetcher: async (url, { body }) => {
    urls.push([url, decodeURIComponent(body)]);
    return url.includes('one.') ? { ok: false, status: 429, headers: { get: () => '60' } } : { ok: true, json: async () => ({ elements: [] }) };
  } });
  assert.deepEqual(await loader.askMap('out;'), { elements: [] });
  assert.deepEqual(await loader.askMap('out;'), { elements: [] });
  assert.deepEqual(urls, [['https://one.example/', 'data=out;'], ['https://two.example/', 'data=out;'], ['https://two.example/', 'data=out;']]);
});

test('the map a day is made from goes first: the other question waits its turn and joins no long queue', async () => {
  const order = [], open = [];
  const loader = createOpenDataLoader({ endpoint: 'https://one.example/', timeoutMs: 500, fetcher: (_url, { body }) => new Promise(resolve => {
    order.push(decodeURIComponent(body).includes('nwr["wikidata"') ? 'sights' : 'map');
    open.push(() => resolve({ ok: true, json: async () => ({ elements: [] }) }));
  }) });
  const turn = () => new Promise(resolve => setTimeout(resolve, 75));
  let ready = false;
  const day = loader(AT).then(() => { ready = true; });
  await turn();
  const asks = Array.from({ length: 6 }, () => loader.askMap('nwr["wikidata"~"^(Q1)$"];'));
  await turn();
  assert.deepEqual(order, ['map']);
  // An empty answer makes the day look further out at once, before anyone else.
  while (!ready) { open.shift()?.(); await new Promise(resolve => setTimeout(resolve, 5)); }
  await day;
  assert.ok(order.length > 1 && order.every(kind => kind === 'map'), order.join());
  const maps = order.length;
  for (let i = 0; i < 4; i += 1) { await turn(); assert.equal(open.length, 1, 'one at a time'); open.shift()(); }
  assert.deepEqual((await Promise.all(asks)).map(Boolean), [true, true, true, true, false, false]);
  assert.deepEqual(order.slice(maps), ['sights', 'sights', 'sights', 'sights']);
});

test('a Thai, Lao or Khmer wat is a temple by its class alone', () => {
  assert.equal(kindOf(['Q427287'], {}), 'temple');
});

test('the lookup waits in the same queue as every place search and honours its cooldown', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const { createSharedMapLookup } = require('../server/place-candidates/place-resolver');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'parranda-lookup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(createSharedMapLookup({ env: {}, fetcher: async () => {} }), null);
  const urls = [];
  let status = 200;
  const lookup = createSharedMapLookup({ maxWaitMs: 1500, env: { PARRANDA_CACHE_DIR: dir, PARRANDA_PLACE_LOOKUP_ENDPOINT: 'https://lookup.example/ask' },
    fetcher: async url => { urls.push(url); return { ok: status === 200, status, headers: { get: () => '60' }, json: async () => ['row'] }; } });
  assert.deepEqual(await lookup(['R11', 'W2']), ['row']);
  assert.match(urls[0], /^https:\/\/lookup\.example\/ask\?.*osm_ids=R11%2CW2$/);
  status = 429;
  assert.equal(await lookup(['R11']), null);
  await assert.rejects(lookup(['R11']), /shared_rate_gate_busy/);
  assert.equal(urls.length, 2, 'the asked-for pause is kept');
});

test('a business inside a sight never stands in for the sight', async () => {
  const wikidata = 'Q100';
  const castle = object('way/1', { name: 'Castelo Real', wikidata, historic: 'castle' });
  const cellar = object('node/2', { name: 'Restaurante do Castelo', wikidata, amenity: 'restaurant', opening_hours: 'Mo-Su 18:00-23:00', website: 'https://r.example' });
  const answer = objects => createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: async url => ({ ok: true, json: async () =>
    url.startsWith('https://en.wikipedia.org/') ? { query: { pages: [page(wikidata, 40)] } }
      : { results: { bindings: url.startsWith('https://query.wikidata.org/') ? entity(wikidata, ['Q23413']) : objects } } }) })(AT);
  assert.deepEqual((await answer([...cellar, ...castle])).map(row => row.name), ['Castelo Real']);
  assert.deepEqual(await answer(cellar), []);
});

test('an answer that lacks a part is used now, asked for again later and never kept', async () => {
  const many = [...ARTICLES, ...Array.from({ length: 500 }, (_, index) => page(`Q${9000 + index}`, 0))];
  let articleCalls = 0, down = true, clock = 0;
  const kept = new Map();
  const cache = { peek: key => kept.get(key) || null, async get(key, producer, { shouldStore }) {
    const rows = await producer(); if (shouldStore(rows)) kept.set(key, rows); return rows; } };
  const fetcher = async url => {
    if (url.startsWith('https://en.wikipedia.org/') && articleCalls++ % 5 > 0 && down) return { ok: true, json: async () => ({ error: { code: 'ratelimited' } }) };
    return services({ articles: many })(url);
  };
  const source = createCachedPlaceSignificanceSource({ cache, now: () => clock, partialMs: 1000, source: createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher }) });
  assert.equal((await source.load(AT)).length > 0, true);
  assert.equal(kept.size, 0);
  assert.equal((await source.load(AT)).length > 0, true);
  assert.equal(articleCalls, 5, 'the held answer is reused for a while');
  down = false; clock = 1001;
  await source.load(AT);
  assert.equal(kept.size, 1);
  const refused = createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher: async () => ({ ok: true, json: async () => ({ error: { code: 'search_backend' } }) }) });
  assert.equal((await refused(AT)).source_error, 'fetch_error');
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

test('what is close by keeps half the list, however famous the rest of the city is', () => {
  const at = (row, lat) => ({ ...row, coordinates: [{ lat, lon: AT.lng }] });
  const famous = Array.from({ length: 150 }, (_, index) => at(page(`Q${1000 + index}`, 100), AT.lat + 0.02));
  const near = Array.from({ length: 30 }, (_, index) => at(page(`Q${5000 + index}`, 12), AT.lat + 0.003));
  const kept = [...mapArticles({ query: { pages: [...famous, ...near] } }, AT).keys()];
  assert.equal(kept.length, 100);
  assert.equal(kept.filter(id => id.startsWith('Q50')).length, 30);
  assert.ok(kept[0].startsWith('Q1'), 'the most written about still comes first');
  assert.equal([...mapArticles({ query: { pages: [...famous, ...near] } }).keys()].filter(id => id.startsWith('Q50')).length, 0);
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
  // A place of our own list is as well known as anyone else's, in its own words.
  const listed = candidates.map(row => (row.significance ? row : { ...row, city_pack_owned: true }));
  const [own] = resolveCandidateIdentity(listed).candidates;
  assert.equal(own.significance.languages, 31);
  assert.equal(own.tags.includes('klassiker'), false);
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

test('a sight buys a detour in proportion to how far people travel for it', async () => {
  const { compose } = require('./helpers/day-composition-fixtures');
  const { record } = require('./helpers/day-composition-fixtures');
  const at = (id, type, dLat, dLng, extra) => ({ ...record(id, type), lat: 55.6 + dLat, lng: 13 + dLng, ...extra });
  const near = () => [...Array.from({ length: 6 }, (_, i) => at(`museum-${i}`, 'museum', 0.001 * i - 0.002, 0.002 * (i % 3))),
    ...Array.from({ length: 3 }, (_, i) => at(`park-${i}`, 'park', 0.0012 * i, -0.002)),
    at('table-1', 'restaurant', 0.002, 0.003), at('table-2', 'restaurant', -0.002, 0.004), at('cafe', 'cafe', 0.003, 0)];
  const day = (languages, dLat, options = {}) => compose([...near(), at('far', 'museum', dLat, 0, { significance: { languages, source: 'wikipedia' } })],
    ['culture', 'food', 'green'], { dayRhythm: 'calm', ...options });
  const has = result => result.stops.some(stop => stop.id === 'far');
  const lesser = await day(9, -0.018);
  assert.equal(has(lesser), false, lesser.stops.map(stop => stop.id).join());
  assert.ok(lesser.route.estimated_km < 2.5);
  assert.equal(has(await day(120, -0.009)), true, 'a famous sight a kilometre away is worth it');
  const short = await day(9, -0.0216, { distanceMode: undefined, dayRhythm: undefined, walkingKmTarget: 4 });
  assert.ok(short.route, 'a day with a walking target is never lost to a sight outside it');
});

test('one place that fails rests alone; a second failure in a row rests them all', async () => {
  let clock = 0; const asked = [];
  const cache = { peek: () => null, get: async (_key, producer) => producer() };
  const failed = () => Object.defineProperty([], 'source_error', { value: 'fetch_error' });
  const source = createCachedPlaceSignificanceSource({ cache, now: () => clock, pauseMs: 1000, source: async ({ lat }) => { asked.push(lat); return failed(); } });
  for (const lat of [1, 1, 2, 3]) await source.load({ lat, lng: 1 });
  assert.deepEqual(asked, [1, 2]);
  clock = 1001;
  await source.load({ lat: 3, lng: 1 });
  assert.deepEqual(asked, [1, 2, 3]);
});

test('a question left hanging is asked once more, and a late answer still joins the day', async () => {
  let first = true;
  const answer = services();
  const fetcher = async (url, options) => {
    if (!first || !url.startsWith('https://en.wikipedia.org/')) return answer(url);
    first = false;
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  };
  const rows = await createPlaceSignificanceSource({ mapElement: mapOsmElement, fetcher, secondAskMs: 5, stepTimeoutMs: 200 })(AT);
  assert.ok(rows.length > 0);

  let arrived = false;
  const map = [{ id: 'osm-way-90', name: 'Map place', type: 'cafe', ...AT, tags: [] }];
  const loader = composeOpenDataLoaders(async () => { await new Promise(resolve => setTimeout(resolve, 20)); arrived = true; return map; }, null, null, null,
    { significanceSource: { eager: true, primaryRescue: false, joinsRescue: true, load: async () => [], readCached: () => arrived ? rows : [] } });
  assert.ok((await loader({ ...AT })).some(row => row.significance?.languages === 22));
});
