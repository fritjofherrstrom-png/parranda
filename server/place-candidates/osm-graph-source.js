'use strict';

/**
 * The same map, read another way, for the kinds of places a failed map read
 * left out.
 *
 * Every kind of place comes in one Overpass question, so a refusal loses them
 * all at once. What is left is a place directory that knows restaurants and
 * little else, and a day of nothing but tables (1 Jan 2027). The OSM planet
 * graph the app already asks about well known sights (place-significance.js)
 * holds the same objects: this asks it for the requested kinds that are missing,
 * by the same tags, and maps the answer with the same rules.
 *
 *   - Asked only when the map read failed, or is still unanswered when the day
 *     has to be made, and a requested kind is missing. A map that answered
 *     and holds none of a kind is an answer, and is never asked about again.
 *   - The rows are ordinary map rows: one source, low trust, every gate ahead.
 *     The failed read stays reported as failed by the caller.
 *   - One public service with a budget per client. One question at a time, and
 *     a refusal is obeyed for as long as the service says (the Overpass gate).
 *   - Asked around the anchor rounded to about a hundred metres, as it is kept.
 *
 * Bounded, cached per place, fail-open. No network in tests: `fetcher` is injected.
 */

const { mapGraphObjects, KEY_PREFIX } = require('./place-significance');

const ENDPOINT = 'https://qlever.dev/api/osm-planet';
const USER_AGENT = 'Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)';
const OSM_GRAPH_CACHE_NAMESPACE = 'osm-graph-v1';
// The nearest of each interest. A dense centre holds more, all within a walk.
const PER_INTEREST = 40;
const TIMEOUT_MS = 9000;

const literal = value => JSON.stringify(String(value));
const rounded = value => Number(Number(value).toFixed(3));

// The distance to the stored shape comes first, alone: the service answers that
// from its spatial index. Centres and their order are worked out on what is left
// (the same question with the centre in the filter took twenty seconds).
function graphQuery({ lat, lng, radiusM, groups }) {
  const here = `"POINT(${lng} ${lat})"^^geo:wktLiteral`;
  const blocks = groups.map(selectors => `{ SELECT ?o ?c ?d WHERE { { SELECT DISTINCT ?o ?g WHERE { ${selectors
    .map(({ key, value, and }) => `{ ${[[key, value], ...Object.entries(and || {})]
      .map(([tag, wanted]) => `?o k:${tag} ${literal(wanted)} .`).join(' ')} }`).join(' UNION ')
    } ?o k:name ?n . ?o geo:hasGeometry/geo:asWKT ?g . FILTER(geof:metricDistance(?g, ${here}) <= ${radiusM}) } } ` +
    `BIND(geof:centroid(?g) AS ?c) BIND(geof:metricDistance(?c, ${here}) AS ?d) } ORDER BY ?d LIMIT ${PER_INTEREST} }`);
  return `PREFIX k: <${KEY_PREFIX}> PREFIX geo: <http://www.opengis.net/ont/geosparql#> ` +
    'PREFIX geof: <http://www.opengis.net/def/function/geosparql/> ' +
    `SELECT ?o ?c ?p ?v WHERE { { ${blocks.join(' UNION ')} } ?o ?p ?v . FILTER(STRSTARTS(STR(?p), "${KEY_PREFIX}")) }`;
}

// Rows → map elements as Overpass prints them, in the order they came.
function mapGraphPlaces(payload) {
  const centres = new Map();
  for (const row of Array.isArray(payload?.results?.bindings) ? payload.results.bindings : []) {
    const point = /^POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$/i.exec(row.c?.value || '');
    const id = /\/((?:node|way|relation)\/\d+)$/.exec(row.o?.value || '');
    if (point && id) centres.set(id[1], { lat: Number(point[2]), lon: Number(point[1]) });
  }
  return mapGraphObjects(payload).flatMap(object => {
    const centre = centres.get(`${object.type}/${object.id}`);
    return centre ? [{ ...object, ...centre }] : [];
  });
}

/**
 * `load({ lat, lng }, { intents, radiusKm })` → map rows, or none.
 *   - `selectorsFor(intent)`: the map tags that answer an interest.
 *   - `toRecords(elements, { origin, intents })`: the loader's own mapping.
 *   - `gate`: the loader's own provider gate (one question at a time; pauses).
 * A failure is an empty answer carrying `source_error`, and is never kept.
 */
function createOsmGraphSource({
  fetcher = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
  selectorsFor, toRecords, gate, cache = null, attest = rows => rows, timeoutMs = TIMEOUT_MS,
} = {}) {
  if (typeof fetcher !== 'function' || typeof selectorsFor !== 'function' || typeof toRecords !== 'function' || !gate) return null;
  const failed = reason => Object.defineProperty([], 'source_error', { value: reason, configurable: true });

  async function ask(query) {
    const paused = gate.pausedReason(ENDPOINT);
    if (paused) return { error: paused };
    if (!(await gate.acquire(ENDPOINT))) return { error: 'provider_slot_busy' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const pausedWhileWaiting = gate.pausedReason(ENDPOINT);
      if (pausedWhileWaiting) return { error: pausedWhileWaiting };
      const response = await fetcher(ENDPOINT, { method: 'POST', body: new URLSearchParams({ query }).toString(), signal: controller.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT, Accept: 'application/sparql-results+json' } });
      if (response?.ok !== true) {
        gate.observeStatus(ENDPOINT, response);
        return { error: 'http_non_200' };
      }
      const payload = await response.json();
      if (!Array.isArray(payload?.results?.bindings)) return { error: 'parse_error' };
      gate.observeSuccess(ENDPOINT);
      return { payload };
    } catch (error) {
      if (controller.signal.aborted) gate.observeQueryTimeout(ENDPOINT);
      else gate.observeError(ENDPOINT, error);
      return { error: controller.signal.aborted ? 'timeout_or_abort' : 'fetch_error' };
    } finally {
      clearTimeout(timer);
      gate.release(ENDPOINT);
    }
  }

  return {
    async load(anchor = {}, { intents = [], radiusKm = 2 } = {}) {
      const groups = [...new Set(intents)].sort().map(intent => [intent, selectorsFor(intent)]).filter(([, selectors]) => selectors?.length);
      if (!Number.isFinite(anchor.lat) || !Number.isFinite(anchor.lng) || !groups.length) return [];
      const origin = { lat: rounded(anchor.lat), lng: rounded(anchor.lng) };
      const radiusM = Math.round(radiusKm * 1000);
      const read = async () => {
        const { payload, error } = await ask(graphQuery({ ...origin, radiusM, groups: groups.map(([, selectors]) => selectors) }));
        return error ? failed(error) : [...toRecords(mapGraphPlaces(payload), { origin, intents: groups.map(([intent]) => intent) })];
      };
      const key = `${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}:r${radiusM}:i${groups.map(([intent]) => intent).join('.')}`;
      const rows = cache ? await cache.get(key, read, { shouldStore: value => Array.isArray(value) && !value.source_error }) : await read();
      return rows?.source_error ? rows : attest([...(Array.isArray(rows) ? rows : [])]);
    },
  };
}

module.exports = { createOsmGraphSource, graphQuery, mapGraphPlaces, OSM_GRAPH_CACHE_NAMESPACE, OSM_GRAPH_ENDPOINT: ENDPOINT };
