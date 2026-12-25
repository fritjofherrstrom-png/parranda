'use strict';

/**
 * "Add a place you want to see": a place the reader names, which the day's own
 * supply may not hold.
 *
 * A request carries map references only (shared/requested-places.mjs). Name,
 * position, kind and hours are read here, from the loaded supply, the local map
 * extract or the shared map lookup, so a payload can point at a real place and
 * say nothing about it. The place then goes through the same admission, reach,
 * opening-hour and walking gates as any other; asking for it changes which
 * places are considered, never what is believed about them.
 *
 * Nothing disappears in silence. A read that failed is remembered, and the day
 * says so instead of "no such place".
 */

const { candidateIdForPlaceRef, placeRefForCandidateId } = require('../../shared/requested-places.mjs');
const { SOURCE_COMPLETION } = require('./background-source');
const { findOsmMapping, mapOsmElement } = require('./open-data-loader');
const { KINDS, kindOf } = require('./place-significance');
const { attestPublicPlaceRecords, publicSourceUrlsForRecords } = require('./source-url-evidence');
const { relayLoaderRecords } = require('../planner/owner-corrections');
const { distanceKm } = require('../planner/candidate-reach-policy');
const { PIN_REFUSAL_REASONS } = require('../planner/pin-refusal-reasons');

const MAX_RESULTS = 6;
const LOCAL_RADIUS_KM = 5;
const SAME_PLACE_KM = 0.3;
const LOOKUP_WAIT_MS = 7000;
const MAX_REMEMBERED = 4000;

// One map object as a place of this day: the loader's own mapping, else the
// wider kinds a sight may have (a church, a square). Null: not a place to visit.
// A square or a tower joins a day by itself only when it is widely known; asked
// for, it needs no fame, only a part to play: the built sights of the culture part.
function recordOf(object) {
  const tags = object?.tags;
  if (!tags) return null;
  const kind = findOsmMapping(tags) ? null : kindOf([], tags);
  if (!kind) return mapOsmElement(object);
  const { tags: kindTags, classic } = KINDS[kind];
  return mapOsmElement(object, { type: kind, tags: classic ? [...kindTags, 'arkitektur'] : kindTags });
}

const fold = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// 0 the exact name, 1 every word asked for is a word of the name, 2 each begins
// one ("comer" in "Café Comercial"). Anything looser is not that place.
// The city the day is in says where, not what ("Prado Madrid"), like an article.
function nameMatch(names, query, placeNames = []) {
  const asked = fold(query);
  if (!asked) return null;
  const where = new Set(['the', ...placeNames.flatMap(name => fold(name).split(' '))]);
  const all = asked.split(' '), telling = all.filter(word => !where.has(word));
  const words = telling.length ? telling : all;
  const grades = names.map(fold).filter(Boolean).map(name => {
    const own = name.split(' ');
    return name === asked ? 0 : words.every(word => own.includes(word)) ? 1
      : words.every(word => own.some(part => part.startsWith(word))) ? 2 : null;
  }).filter(grade => grade !== null);
  return grades.length ? Math.min(...grades) : null;
}

const namesOf = record => [record.name, ...Object.values(record.readable_name || {}), ...(record.source_name_aliases || [])];
// Every name the map gives the place: a reader may know the Prado by its English
// name, and MoMA by its short one.
const NAME_KEY = /^(?:name(?::[a-z]{2,3}(?:[-_][a-z]+)?)?|int_name|alt_name|short_name|official_name|loc_name)$/i;
const namesOfObject = object => Object.entries(object?.tags || {})
  .flatMap(([key, value]) => (NAME_KEY.test(key) && typeof value === 'string' ? value.split(';') : []));
const isKnown = record => Boolean(record.significance) || (record.sources || []).some(source => source.provider === 'wikidata');

// What hangs on a loader (enrich, readCached, ...) keeps working on its stand-in.
function standInFor(loader, wrapped) {
  for (const key of Reflect.ownKeys(loader)) {
    if (!['length', 'name', 'prototype'].includes(key)) Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(loader, key));
  }
  if (typeof loader.enrichSelected === 'function') wrapped.enrichSelected = (...args) => loader.enrichSelected(...args);
  return wrapped;
}

function createRequestedPlaces({ localPlaces = null, placeResolver = null, correct = rows => rows, lookupWaitMs = LOOKUP_WAIT_MS } = {}) {
  // The latest map places any day loaded, so that a search can answer from them
  // when the map service cannot. Newest last; the oldest fall out.
  const remembered = new Map();
  const remember = records => {
    for (const record of Array.isArray(records) ? records : []) {
      if (!placeRefForCandidateId(record?.id) || !Number.isFinite(record.lat) || !Number.isFinite(record.lng)) continue;
      remembered.delete(record.id);
      remembered.set(record.id, record);
      if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
    }
  };

  function observe(loader) {
    if (typeof loader !== 'function') return loader;
    const observed = async (...args) => {
      const records = await loader(...args);
      remember(records);
      if (records?.[SOURCE_COMPLETION]) Promise.resolve(records[SOURCE_COMPLETION]).then(remember, () => {});
      return records;
    };
    return standInFor(loader, observed);
  }

  const localObjects = (point, radiusKm) => {
    try { return localPlaces?.near?.(point, Math.min(radiusKm, LOCAL_RADIUS_KM) * 1000) || []; } catch { return []; }
  };

  // Bounded: the day and the reader wait for one read, never for a queue.
  async function ask(method, ...args) {
    if (typeof placeResolver?.[method] !== 'function') return { status: 'unavailable', objects: [] };
    let timer;
    try {
      return await Promise.race([placeResolver[method](...args),
        new Promise(resolve => { timer = setTimeout(() => resolve({ status: 'unavailable', objects: [] }), lookupWaitMs); })]);
    } catch { return { status: 'unavailable', objects: [] }; } finally { clearTimeout(timer); }
  }

  /** Places by name within the day's reach, best match first. */
  async function search({ query, near, radiusKm, placeNames = [] }) {
    const found = new Map();
    const similar = new Map();
    const add = (records, names = new Map()) => {
      for (const record of correct(records.filter(Boolean))) {
        const distance = distanceKm(near, record);
        if (distance > radiusKm || record.operational_status === 'inactive' || found.has(record.id)) continue;
        const match = nameMatch([...namesOf(record), ...(names.get(record.id) || [])], query, placeNames);
        if (match !== null) found.set(record.id, { record, distance, match });
        else if (names.size) similar.set(record.id, { record, distance, match: 3 });
      }
    };
    const addObjects = objects => {
      const names = new Map(objects.map(object => [`osm-${object?.type}-${object?.id}`, namesOfObject(object)]));
      add(objects.map(recordOf), names);
    };
    add([...remembered.values()]);
    addObjects(localObjects(near, radiusKm).filter(object => nameMatch(namesOfObject(object), query, placeNames) !== null));
    const answer = await ask('searchObjects', query, { near, radiusKm });
    addObjects(answer.objects);
    // The map found something by a name this cannot read off it: offered as
    // that, never as "no such place".
    const close = !found.size && similar.size > 0;
    const places = [...(close ? similar : found).values()]
      .sort((a, b) => a.match - b.match || isKnown(b.record) - isKnown(a.record) || a.distance - b.distance ||
        a.record.id.localeCompare(b.record.id))
      // A museum and the building it is in are two objects on the map and one place to go.
      .filter(({ record }, index, all) => !all.slice(0, index).some(({ record: first }) =>
        fold(first.name) === fold(record.name) && first.type === record.type && distanceKm(first, record) <= SAME_PLACE_KM))
      .slice(0, MAX_RESULTS)
      .map(({ record, distance }) => ({ place_ref: placeRefForCandidateId(record.id), name: record.name, type: record.type,
        ...(record.readable_name ? { readable_name: record.readable_name } : {}),
        distance_km: Math.round(distance * 10) / 10 }));
    return { status: close ? 'similar' : answer.status === 'ok' ? 'ready' : places.length ? 'partial' : 'unavailable', places };
  }

  /** One day's requested places, read at most once however often it loads. */
  function forRequest(refs) {
    const wanted = new Map(refs.map(ref => [candidateIdForPlaceRef(ref), ref]));
    const found = new Map();
    const failed = new Set();
    const reads = new Map();

    async function read(ids, point) {
      const missing = new Set(ids);
      const take = objects => {
        for (const object of objects) {
          const id = `osm-${object?.type}-${object?.id}`;
          if (!missing.has(id)) continue;
          missing.delete(id);
          const record = recordOf(object);
          if (record) found.set(id, attestPublicPlaceRecords([{ ...record, requested_identity: true }], 'osm')[0]);
        }
      };
      take(localObjects(point, LOCAL_RADIUS_KM));
      if (!missing.size) return;
      const answer = await ask('lookupObjects', [...missing].map(id => wanted.get(id)));
      take(answer.objects);
      if (answer.status !== 'ok') for (const id of missing) failed.add(id);
    }

    // The place keeps the identity it was asked for by, also when another
    // source's record of the same place would otherwise lend its own.
    const mark = record => {
      if (!wanted.has(record?.id)) return record;
      const copy = { ...record, requested_identity: true };
      if (publicSourceUrlsForRecords([record]).size) attestPublicPlaceRecords([copy], 'osm');
      return copy;
    };
    const join = records => {
      if (!Array.isArray(records)) return records;
      const loaded = new Set(records.map(record => record?.id));
      const extra = correct([...found].filter(([id]) => !loaded.has(id)).map(([, record]) => record));
      return relayLoaderRecords(records, [...records.map(mark), ...extra], join);
    };

    function wrap(loader) {
      if (typeof loader !== 'function' || !wanted.size) return loader;
      const load = async (request, ...rest) => {
        const records = await loader(request, ...rest);
        if (!Array.isArray(records)) return records;
        const loaded = new Set(records.map(record => record?.id));
        const missing = [...wanted.keys()].filter(id => !loaded.has(id));
        const key = missing.join();
        if (missing.length && !reads.has(key)) reads.set(key, read(missing, request));
        await reads.get(key);
        return join(records);
      };
      return standInFor(loader, load);
    }

    // Only a failed read is worth more than the day's own verdict.
    const explain = refusals => (Array.isArray(refusals) ? refusals : []).map(entry =>
      failed.has(entry.id) && !found.has(entry.id) ? { ...entry, reason: PIN_REFUSAL_REASONS.LOOKUP_FAILED } : entry);
    return { ids: [...wanted.keys()], wrap, explain };
  }

  return { observe, search, forRequest };
}

module.exports = { createRequestedPlaces, nameMatch, recordOf };
