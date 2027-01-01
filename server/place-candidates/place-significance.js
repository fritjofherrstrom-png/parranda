'use strict';

/**
 * Significant places around an anchor.
 *
 * The map and the directories know what exists nearby; neither says which of
 * those places people travel to see. A day in Porto could therefore hold a coin
 * museum and no cathedral. This source adds that one missing fact.
 *
 *   Wikipedia  which places near here have an article, in how many languages
 *   Wikidata   what each one is, and whether it still stands
 *   OSM        the map object that carries the same Wikidata identity
 *
 * The map is asked through its planet graph, which gives each client a budget of
 * query time, and when that is spent (or slow) through the map server itself, by
 * the same identities. The lookup of the few objects Wikidata links to is the
 * last way: in Siena it knows neither the cathedral nor the Campo, in Chiang Mai
 * no temple (1 Jan 2027).
 *
 * What it may claim, and nothing more:
 *   - `significance.languages` is a count of Wikipedia languages. It says a
 *     place is widely written about, never that it is good, open or worth it.
 *   - A row is published only when a mapped OSM object states the identity
 *     itself, so an encyclopedia entry alone never becomes a stop.
 *   - Settlements, districts, institutions, stations, events and anything
 *     ended, demolished or in ruins as a former thing are not places to visit
 *     here. An unknown kind is dropped, never guessed from its name.
 *   - Small places have few articles. There this source is silent and the day is
 *     composed exactly as without it.
 *
 * Bounded, cached per place, fail-open. No network in tests: `fetcher` is injected.
 */

const WIKIPEDIA_ENDPOINT = 'https://en.wikipedia.org/w/api.php';
const WIKIDATA_QUERY_ENDPOINT = 'https://query.wikidata.org/sparql';
const OSM_QUERY_ENDPOINT = 'https://qlever.dev/api/osm-planet';
const USER_AGENT = 'Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)';
const SIGNIFICANCE_CACHE_NAMESPACE = 'place-significance-v3';
const RADIUS_M = 2500;
const RING_M = 1300;
const ARTICLE_LIMIT = 500;
const CANDIDATE_LIMIT = 100;
const OUTPUT_LIMIT = 56;
// In Rome the forty most written about places within reach leave out every
// church in Trastevere. Half of each list belongs to what is close by, so the
// quarter the traveller named, or stands in, is known too.
const CLOSE_BY_KM = 1;
const MIN_LANGUAGES = 4;
const STEP_TIMEOUT_MS = 9000;
const SPARQL_JSON = 'application/sparql-results+json';
const LOOKUP_LIMIT = 50;
const MAX_LANGUAGES = 400;

// Languages → rank. The steps are wide on purpose: the exact count is noise,
// the order of magnitude is not.
const SIGNIFICANCE_STEPS = [[45, 3], [20, 2], [8, 1]];
function significanceRank(value) {
  const languages = Number.isFinite(value) ? value : normalizeSignificance(value)?.languages;
  return SIGNIFICANCE_STEPS.find(([minimum]) => languages >= minimum)?.[1] || 0;
}

function normalizeSignificance(value) {
  const languages = value && typeof value === 'object' ? value.languages : null;
  return Number.isInteger(languages) && languages > 0 && languages <= MAX_LANGUAGES
    ? { languages, source: 'wikipedia' } : null;
}

// Parranda type → the shared intent vocabulary's own tags. `classic` kinds are
// seen in passing (a bridge, a square): only a widely known one is a reason of
// its own to go there, and only then does it count as culture.
const KINDS = {
  church: { tags: ['kultur', 'arkitektur'] },
  mosque: { tags: ['kultur', 'arkitektur'] },
  synagogue: { tags: ['kultur', 'arkitektur'] },
  temple: { tags: ['kultur', 'arkitektur'] },
  palace: { tags: ['kultur', 'arkitektur', 'landmark'] },
  castle: { tags: ['kultur', 'historic', 'landmark'] },
  'historic-site': { tags: ['kultur', 'historic', 'landmark'] },
  'town-hall': { tags: ['arkitektur', 'landmark'] },
  theatre: { tags: ['kultur', 'arkitektur'] },
  bookshop: { tags: ['kultur'] },
  museum: { tags: ['kultur', 'museum'] },
  gallery: { tags: ['kultur'] },
  park: { tags: ['park', 'green'] },
  garden: { tags: ['garden', 'green'] },
  viewpoint: { tags: ['utsikt'] },
  market: { tags: ['market'] },
  bridge: { tags: ['landmark'], classic: true },
  square: { tags: ['landmark'], classic: true },
  tower: { tags: ['landmark'], classic: true },
  monument: { tags: ['landmark'], classic: true },
  fountain: { tags: ['landmark'], classic: true },
  lighthouse: { tags: ['landmark'], classic: true },
  cemetery: { tags: ['landmark'], classic: true },
  landmark: { tags: ['landmark'], classic: true },
};
const CLASSIC_RANK = 2;

// Direct Wikidata classes (P31) in order of preference: a castle that is also a
// museum is a castle to whoever stands in front of it. Every id was checked
// against its English label.
const CLASS_KINDS = Object.entries({
  castle: 'Q23413 Q57831 Q57821 Q1785071 Q751876',
  palace: 'Q16560 Q53536964 Q2651004 Q15848826',
  museum: 'Q33506 Q207694 Q17431399 Q3329412 Q16735822 Q24699794 Q866133 Q2772772 Q12104174 Q756102 Q2087181 Q588140',
  gallery: 'Q1007870',
  church: 'Q16970 Q2977 Q56242215 Q56242235 Q120560 Q317557 Q1088552 Q56395672 Q108325 Q44613 Q160742 Q1128397 Q163687',
  mosque: 'Q32815 Q1454820 Q71974',
  synagogue: 'Q34627',
  temple: 'Q5393308 Q845945 Q44539 Q842402 Q427287',
  garden: 'Q167346 Q1107656',
  park: 'Q22698 Q22746 Q194195',
  market: 'Q2080521 Q219760 Q330284',
  theatre: 'Q153562 Q24354 Q1060829',
  bookshop: 'Q200764',
  bridge: 'Q12280 Q537127 Q158438 Q1068842 Q3397526 Q12570',
  'town-hall': 'Q25550691 Q7138926',
  lighthouse: 'Q39715',
  tower: 'Q1440300 Q200334 Q12518',
  'historic-site': 'Q839954 Q21752084 Q867143 Q267596 Q19757 Q7362268 Q14752696 Q82117 Q143912 Q162875 Q109607',
  monument: 'Q4989906 Q1930585 Q179700 Q5003624 Q860861',
  fountain: 'Q483453',
  square: 'Q174782',
  cemetery: 'Q39614',
}).flatMap(([kind, ids]) => ids.split(' ').map(id => [id, kind]));
const KIND_BY_CLASS = new Map(CLASS_KINDS);
const CLASS_ORDER = new Map(CLASS_KINDS.map(([id], index) => [id, index]));

// One of these settles it whatever else the entity is said to be. The former
// castle and the demolished abbey keep their articles.
const VETO_CLASSES = new Set(('Q19860854 Q15893266 Q56556915 Q17715832 ' + // destroyed, former, demolished, castle ruin
  'Q3918 Q875538 Q38723 Q2385804 Q3914 Q383092 ' + // universities, colleges, schools
  'Q55488 Q18543139 Q55485 Q55491 Q928830 Q22808403 Q27686 Q23442').split(' ')); // stations, hotel, island

// The map's own tags, read only when no class above is known (a "truss arch
// bridge" is a bridge on the map).
const MAP_KINDS = [
  ['tourism', 'museum', 'museum'], ['tourism', 'gallery', 'gallery'], ['tourism', 'viewpoint', 'viewpoint'],
  ['amenity', 'place_of_worship', tags => ({ muslim: 'mosque', jewish: 'synagogue', buddhist: 'temple', hindu: 'temple',
    shinto: 'temple', christian: 'church' })[tags.religion]],
  ['amenity', 'theatre', 'theatre'], ['amenity', 'concert_hall', 'theatre'], 
  ['amenity', 'townhall', 'town-hall'], ['amenity', 'marketplace', 'market'], ['amenity', 'fountain', 'fountain'],
  ['historic', 'castle', 'castle'], ['historic', 'fort', 'castle'], ['historic', 'palace', 'palace'],
  ['historic', 'monument', 'monument'], ['historic', 'memorial', 'monument'], ['historic', 'city_gate', 'historic-site'],
  ['historic', 'archaeological_site', 'historic-site'], ['historic', 'church', 'church'], ['historic', 'monastery', 'church'],
  ['historic', 'heritage', 'historic-site'], ['historic', 'ruins', 'historic-site'],
  ['building', 'palace', 'palace'], ['building', 'cathedral', 'church'],
  ['man_made', 'bridge', 'bridge'], ['man_made', 'tower', 'tower'], ['man_made', 'lighthouse', 'lighthouse'],
  ['leisure', 'garden', 'garden'], ['leisure', 'park', 'park'], ['place', 'square', 'square'],
  ['tourism', 'attraction', 'landmark'],
];
const RUINED = new Set(['demolished', 'razed', 'removed', 'disused', 'abandoned']);

function kindOf(classes, tags) {
  if (classes.some(id => VETO_CLASSES.has(id))) return null;
  const known = classes.filter(id => KIND_BY_CLASS.has(id)).sort((a, b) => CLASS_ORDER.get(a) - CLASS_ORDER.get(b))[0];
  if (known) return KIND_BY_CLASS.get(known);
  for (const [key, value, kind] of MAP_KINDS) {
    if (tags[key] === value) {
      const result = typeof kind === 'function' ? kind(tags) : kind;
      if (result) return result;
    }
  }
  return null;
}

const isQid = value => typeof value === 'string' && /^Q[1-9]\d{0,19}$/.test(value);
const lastPart = value => String(value || '').split('/').pop();

/** The first `limit` rows, half of them from what is close by, in the order given. */
function withCloseBy(rows, limit, isCloseBy) {
  if (rows.length <= limit) return rows;
  const kept = new Set(rows.slice(0, Math.ceil(limit / 2)));
  for (const row of rows) if (kept.size < limit && isCloseBy(row)) kept.add(row);
  for (const row of rows) if (kept.size < limit) kept.add(row);
  return rows.filter(row => kept.has(row));
}

function kmBetween(a, b) {
  const north = (b.lat - a.lat) * 111.2, east = (b.lng - a.lng) * 111.2 * Math.cos(a.lat * Math.PI / 180);
  return Math.hypot(north, east);
}

function mapArticles(payload, anchor = null) {
  const pages = Array.isArray(payload?.query?.pages) ? payload.query.pages : [];
  const best = new Map();
  const closeBy = new Set();
  for (const page of pages) {
    const qid = page?.pageprops?.wikibase_item;
    // The article itself is one language; the API counts the others.
    const languages = 1 + (Number.isInteger(page?.langlinkscount) ? page.langlinkscount : 0);
    if (isQid(qid) && languages >= MIN_LANGUAGES && languages <= MAX_LANGUAGES &&
        languages > (best.get(qid) || 0)) best.set(qid, languages);
    const at = page?.coordinates?.[0];
    if (anchor && Number.isFinite(at?.lat) && Number.isFinite(at?.lon) && kmBetween(anchor, { lat: at.lat, lng: at.lon }) <= CLOSE_BY_KM) closeBy.add(qid);
  }
  return new Map(withCloseBy([...best].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), CANDIDATE_LIMIT, ([qid]) => closeBy.has(qid)));
}

function mapEntities(payload) {
  const entities = new Map();
  for (const row of Array.isArray(payload?.results?.bindings) ? payload.results.bindings : []) {
    const qid = lastPart(row.item?.value);
    if (!isQid(qid)) continue;
    const entity = entities.get(qid) || { classes: new Set(), ended: false, lat: null, lng: null, links: new Set() };
    const kind = lastPart(row.class?.value);
    if (isQid(kind)) entity.classes.add(kind);
    if (row.ended) entity.ended = true;
    const point = /^Point\((-?[\d.]+) (-?[\d.]+)\)$/i.exec(row.pt?.value || '');
    if (point && entity.lat === null) Object.assign(entity, { lng: Number(point[1]), lat: Number(point[2]) });
    for (const [key, letter] of [['r', 'R'], ['w', 'W'], ['n', 'N']]) {
      if (/^[1-9]\d{0,14}$/.test(row[key]?.value || '')) entity.links.add(letter + row[key].value);
    }
    entities.set(qid, entity);
  }
  return entities;
}

const KEY_PREFIX = 'https://www.openstreetmap.org/wiki/Key:';
function mapGraphObjects(payload) {
  const objects = new Map();
  for (const row of Array.isArray(payload?.results?.bindings) ? payload.results.bindings : []) {
    const match = /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/([1-9]\d*)$/.exec(row.o?.value || '');
    const key = row.p?.value || '';
    if (!match || !key.startsWith(KEY_PREFIX) || typeof row.v?.value !== 'string') continue;
    const id = `${match[1]}/${match[2]}`;
    const object = objects.get(id) || { type: match[1], id: Number(match[2]), tags: {} };
    object.tags[key.slice(KEY_PREFIX.length)] = row.v.value;
    objects.set(id, object);
  }
  return [...objects.values()];
}

function mapLookupObjects(payload) {
  return (Array.isArray(payload) ? payload : []).flatMap(row => {
    if (!['node', 'way', 'relation'].includes(row?.osm_type) || !Number.isInteger(row.osm_id)) return [];
    return [{ type: row.osm_type, id: row.osm_id, tags: {
      ...(row.extratags && typeof row.extratags === 'object' ? row.extratags : {}),
      ...(typeof row.category === 'string' ? { [row.category]: row.type } : {}),
      // The names a reader may read, beside the one on the sign.
      ...Object.fromEntries(['name', 'name:en', 'name:sv', 'int_name', 'alt_name', 'short_name', 'official_name', 'loc_name'].flatMap(key =>
        typeof row.namedetails?.[key] === 'string' ? [[key, row.namedetails[key]]] : [])),
    } }];
  });
}

// Several map objects may carry one identity (the building, its square, a bus
// stop named after it, the restaurant in its cellar). A business inside a sight
// is not the sight. Take the object that is the same kind of place, then the
// one that describes a place to visit best.
const INSIDE = { amenity: /^(restaurant|cafe|bar|pub|fast_food|ice_cream|food_court|biergarten|nightclub|parking.*|bicycle_.*|toilets|bank|atm|pharmacy|post_office|car_.*|charging_station|taxi)$/,
  tourism: /^(hotel|hostel|guest_house|apartment|motel|information)$/ };
const isBusinessInside = tags => Boolean(tags.shop || tags.office) || Object.entries(INSIDE).some(([key, values]) => values.test(tags[key] || ''));
function bestObject(objects, kind = null) {
  const agrees = tags => { const own = kindOf([], tags); return own && own === kind ? 2 : own ? 1 : 0; };
  const score = ({ type, tags }) => (['tourism', 'amenity', 'historic', 'leisure', 'man_made'].some(key => tags[key]) ? 8 : 0) +
    (tags.opening_hours ? 4 : 0) + (tags.website || tags['contact:website'] ? 2 : 0) + (type === 'node' ? 0 : 1);
  return objects
    .filter(({ tags }) => tags.name && (kindOf([], tags) || !isBusinessInside(tags)) && !tags.boundary && !tags.railway && !tags.public_transport && !tags.highway?.includes('bus') &&
      !Object.keys(tags).some(key => RUINED.has(key.split(':', 1)[0]) && tags[key] !== 'no'))
    .sort((a, b) => agrees(b.tags) - agrees(a.tags) || score(b) - score(a) || a.type.localeCompare(b.type) || a.id - b.id)[0] || null;
}

function composeSights({ articles, entities, objects, mapElement, anchor = null }) {
  const byIdentity = new Map();
  for (const object of objects) {
    const qid = object.tags?.wikidata;
    if (isQid(qid)) byIdentity.set(qid, [...(byIdentity.get(qid) || []), object]);
  }
  const rows = [];
  for (const [qid, languages] of articles) {
    const entity = entities.get(qid);
    const object = entity ? bestObject(byIdentity.get(qid) || [], kindOf([...entity.classes], {})) : null;
    if (!entity || entity.ended || entity.lat === null || !object) continue;
    const type = kindOf([...entity.classes], object.tags);
    if (!type) continue;
    const { tags, classic } = KINDS[type];
    const row = mapElement({ ...object, lat: entity.lat, lon: entity.lng }, {
      type, tags: classic && significanceRank(languages) >= CLASSIC_RANK ? [...tags, 'klassiker'] : tags,
    });
    if (row) rows.push({ ...row, significance: { languages, source: 'wikipedia' } });
  }
  return withCloseBy(rows, OUTPUT_LIMIT, row => anchor !== null && kmBetween(anchor, row) <= CLOSE_BY_KM);
}

// The same question to the map server: objects near here that state one of these
// identities. Wider than the articles' own circle, for a park or a wall.
const IDENTITY_RADIUS_M = RADIUS_M + 500;
const identityQuery = (ids, { lat, lng }) => '[out:json][timeout:9];' +
  `nwr["wikidata"~"^(${ids.filter(isQid).join('|')})$"](around:${IDENTITY_RADIUS_M},${lat.toFixed(4)},${lng.toFixed(4)});out tags qt;`;
function mapServerObjects(payload) {
  return payload.elements.flatMap(element => {
    const { type, id, tags } = element || {};
    return ['node', 'way', 'relation'].includes(type) && Number.isInteger(id) && tags && typeof tags === 'object' ? [{ type, id, tags }] : [];
  });
}

const values = ids => ids.map(id => `wd:${id}`).join(' ');
const entityQuery = ids => `SELECT ?item ?class ?ended ?pt ?r ?w ?n WHERE { VALUES ?item { ${values(ids)} } ?item wdt:P31 ?class ; wdt:P625 ?pt . ` +
  'OPTIONAL { ?item wdt:P576 ?ended } OPTIONAL { ?item wdt:P402 ?r } OPTIONAL { ?item wdt:P10689 ?w } OPTIONAL { ?item wdt:P11693 ?n } }';
const mapQuery = ids => 'PREFIX key: <https://osm2rdf.cs.uni-freiburg.de/rdf/key#> PREFIX wd: <http://www.wikidata.org/entity/> ' +
  `SELECT ?o ?p ?v WHERE { VALUES ?item { ${values(ids)} } ?o key:wikidata ?item . ?o ?p ?v }`;

/** `async ({lat,lng,signal}) → rows`, or null without a fetcher. Never throws. */
function createPlaceSignificanceSource({
  fetcher = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
  mapElement,
  // The planet graph's gate, shared with every other question to it: a refusal
  // is obeyed for as long as the service says, whoever was refused.
  graphGate = null,
  // `async query → payload|null` through the loader's own map servers and gate.
  askMap = null,
  // `async ids → rows|null` through the queue every other call to that service
  // waits in. Without it the fallback is not asked.
  lookup = null,
  stepTimeoutMs = STEP_TIMEOUT_MS,
  secondAskMs = 2500,
} = {}) {
  if (typeof fetcher !== 'function' || typeof mapElement !== 'function') return null;
  const read = async (endpoint, params, signal, accept = 'application/json', gate = null) => {
    if (gate && (gate.pausedReason(endpoint) || !(await gate.acquire(endpoint)))) return null;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, stepTimeoutMs);
    try {
      // The service may have asked for a pause while this waited for its turn.
      if (signal?.aborted || gate?.pausedReason(endpoint)) return null;
      const response = await fetcher(`${endpoint}?${new URLSearchParams(params)}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: accept }, signal: controller.signal });
      const body = response?.ok === true ? await response.json() : null;
      if (response?.ok === true) gate?.observeSuccess(endpoint); else gate?.observeStatus(endpoint, response);
      // The article service reports many failures as an ordinary answer.
      return body?.error ? null : body;
    } catch (error) {
      if (!signal?.aborted) {
        if (controller.signal.aborted) gate?.observeQueryTimeout(endpoint); else gate?.observeError(endpoint, error);
      }
      return null;
    } finally {
      gate?.release(endpoint);
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  };
  // The first question about a place is sometimes left hanging while the same
  // question asked again is answered at once. One more try, first answer wins;
  // a refusal is an answer and is not asked again.
  const askAgain = ask => new Promise(resolve => {
    let open = 1;
    const done = answer => {
      open -= 1;
      if (!answer && open) return;
      clearTimeout(timer);
      resolve(answer);
    };
    const timer = setTimeout(() => { open += 1; ask().then(done); }, secondAskMs);
    ask().then(done);
  });
  // The map objects that state these identities, or null when nobody answered.
  // The map server is asked as soon as the graph has refused, or is slow.
  const identified = (ids, at, signal) => new Promise(resolve => {
    let open = 1, asked = false;
    const done = objects => {
      open -= 1;
      if (objects) { clearTimeout(timer); resolve(objects); return; }
      askServer();
      if (!open) resolve(null);
    };
    const askServer = () => {
      clearTimeout(timer);
      if (asked || typeof askMap !== 'function' || signal?.aborted) return;
      asked = true;
      open += 1;
      Promise.resolve().then(() => askMap(identityQuery(ids, at))).catch(() => null)
        .then(payload => done(Array.isArray(payload?.elements) ? mapServerObjects(payload) : null));
    };
    const timer = setTimeout(askServer, secondAskMs);
    read(OSM_QUERY_ENDPOINT, { query: mapQuery(ids) }, signal, SPARQL_JSON, graphGate)
      .then(graph => done(Array.isArray(graph?.results?.bindings) ? mapGraphObjects(graph) : null));
  });
  // Good enough for this day, but not the whole answer: never kept for long.
  const partial = rows => Object.defineProperty(rows, 'partial', { value: true });
  const failed = () => Object.defineProperty([], 'source_error', { value: 'fetch_error' });
  return async function loadSignificantPlaces({ lat, lng, signal } = {}) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    const near = (atLat, atLng, radius) => askAgain(() => read(WIKIPEDIA_ENDPOINT, { action: 'query', format: 'json', formatversion: '2',
      generator: 'geosearch', ggscoord: `${atLat.toFixed(4)}|${atLng.toFixed(4)}`, ggsradius: String(radius),
      ggslimit: String(ARTICLE_LIMIT), prop: 'pageprops|langlinkscount|coordinates', colimit: 'max', ppprop: 'wikibase_item' }, signal));
    const found = await near(lat, lng, RADIUS_M);
    if (!found) return failed();
    const pages = found.query?.pages || [];
    let whole = true;
    if (pages.length >= ARTICLE_LIMIT) {
      // A dense centre: the nearest 500 articles end a few streets away. Ask
      // the four quarters of the same circle too; one that fails is left out.
      const dLat = RING_M / 111320, dLng = dLat / Math.max(0.2, Math.cos(lat * Math.PI / 180));
      const ring = await Promise.all([[dLat, 0], [-dLat, 0], [0, dLng], [0, -dLng]]
        .map(([north, east]) => near(lat + north, lng + east, RADIUS_M - RING_M)));
      for (const part of ring) pages.push(...(part?.query?.pages || []));
      whole = ring.every(Boolean);
    }
    const articles = mapArticles({ query: { pages } }, { lat, lng });
    const ids = [...articles.keys()];
    if (!ids.length) return whole ? [] : failed();
    const [entityRows, mapped] = await Promise.all([
      read(WIKIDATA_QUERY_ENDPOINT, { format: 'json', query: entityQuery(ids) }, signal, SPARQL_JSON),
      identified(ids, { lat, lng }, signal),
    ]);
    if (!entityRows) return failed();
    const entities = mapEntities(entityRows);
    let objects = mapped;
    if (!objects) {
      // Neither way to the map answered. Ask its own lookup for the objects the
      // entities point at; it answers the identity, for the few that do.
      const links = ids.flatMap(id => [...(entities.get(id)?.links || [])].slice(0, 1)).slice(0, LOOKUP_LIMIT);
      const looked = links.length && typeof lookup === 'function' ? await lookup(links, { signal }).catch(() => null) : null;
      if (!looked) return failed();
      whole = false;
      objects = mapLookupObjects(looked);
    }
    const rows = composeSights({ articles, entities, objects, mapElement, anchor: { lat, lng } });
    return whole ? rows : partial(rows);
  };
}

/**
 * The composer's view of the source: one bounded read per place, started with
 * the map read. A request waits at most `waitMs`; a slower answer keeps running,
 * is cached, and is there for the next view. After a failure the place is left
 * alone for a moment, and after two in a row every place is; an answer that lacks a part is used for a while and
 * then asked for again.
 */
function createCachedPlaceSignificanceSource({ source, cache, attest = rows => rows, prepare = null, waitMs = 6000, pauseMs = 20000,
  partialMs = 10 * 60_000, now = Date.now } = {}) {
  if (typeof source !== 'function' || typeof cache?.get !== 'function') return null;
  const keyFor = ({ lat, lng }) => `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const located = anchor => Number.isFinite(anchor?.lat) && Number.isFinite(anchor?.lng);
  let pausedUntil = 0, failures = 0;
  // Told as soon as the sights are known, while the day is still being built.
  const announce = rows => {
    if (rows.length && typeof prepare === 'function') try { prepare(rows); } catch { /* never the day's problem */ }
    return rows;
  };
  const brief = new Map();
  const readCached = (anchor = {}) => {
    if (!located(anchor)) return [];
    const held = brief.get(keyFor(anchor));
    const rows = held && held.until > now() ? held.rows : cache.peek?.(keyFor(anchor));
    return Array.isArray(rows) ? attest(rows) : [];
  };
  return {
    eager: true,
    primaryRescue: false,
    // A directory may answer for a slow map before this read is done. It is
    // allowed the rest of its own short wait there too.
    joinsRescue: true,
    readCached,
    async load(anchor = {}) {
      if (!located(anchor)) return [];
      const held = readCached(anchor);
      if (held.length || now() < pausedUntil || brief.get(keyFor(anchor))?.until > now()) return announce(held);
      const { lat, lng } = anchor;
      const work = cache.get(keyFor(anchor), () => source({ lat, lng }), { shouldStore: rows => Array.isArray(rows) && !rows.source_error && !rows.partial })
        .then(rows => {
          if (rows?.partial || rows?.source_error) {
            brief.delete(keyFor(anchor));
            brief.set(keyFor(anchor), { rows: [...rows], until: now() + (rows.partial ? partialMs : pauseMs) });
            if (brief.size > 60) brief.delete(brief.keys().next().value);
          }
          failures = rows?.source_error ? failures + 1 : 0;
          if (failures > 1) pausedUntil = now() + pauseMs;
          return Array.isArray(rows) ? announce(attest([...rows])) : [];
        }).catch(() => []);
      let timer;
      const late = new Promise(resolve => { timer = setTimeout(() => resolve([]), waitMs); });
      try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
    },
  };
}

module.exports = { KEY_PREFIX, createCachedPlaceSignificanceSource, createPlaceSignificanceSource, normalizeSignificance, significanceRank, composeSights, mapArticles,
  mapEntities, mapGraphObjects, mapLookupObjects, kindOf, KINDS, SIGNIFICANCE_CACHE_NAMESPACE };
