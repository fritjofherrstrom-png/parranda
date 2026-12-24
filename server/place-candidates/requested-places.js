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
const { osmReadableNames } = require('../../shared/readable-name.mjs');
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
function nameMatch(names, query) {
  const asked = fold(query);
  if (!asked) return null;
  const words = asked.split(' ');
  const grades = names.map(fold).filter(Boolean).map(name => {
    const own = name.split(' ');
    return name === asked ? 0 : words.every(word => own.includes(word)) ? 1
      : words.every(word => own.some(part => part.startsWith(word))) ? 2 : null;
  }).filter(grade => grade !== null);
  return grades.length ? Math.min(...grades) : null;
}

const namesOf = record => [record.name, ...Object.values(record.readable_name || {}), ...(record.source_name_aliases || [])];
const namesOfObject = ({ tags = {} }) => [tags.name, tags.alt_name, tags.official_name, ...Object.values(osmReadableNames(tags) || {})];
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
  async function search({ query, near, radiusKm }) {
    const found = new Map();
    const add = records => {
      for (const record of correct(records.filter(Boolean))) {
        const distance = distanceKm(near, record);
        const match = nameMatch(namesOf(record), query);
        if (match === null || distance > radiusKm || record.operational_status === 'inactive' || found.has(record.id)) continue;
        found.set(record.id, { record, distance, match });
      }
    };
    add([...remembered.values()]);
    add(localObjects(near, radiusKm).filter(object => nameMatch(namesOfObject(object), query) !== null).map(recordOf));
    const answer = await ask('searchObjects', query, { near, radiusKm });
    add(answer.objects.map(recordOf));
    const places = [...found.values()]
      .sort((a, b) => a.match - b.match || isKnown(b.record) - isKnown(a.record) || a.distance - b.distance ||
        a.record.id.localeCompare(b.record.id))
      // A museum and the building it is in are two objects on the map and one place to go.
      .filter(({ record }, index, all) => !all.slice(0, index).some(({ record: first }) =>
        fold(first.name) === fold(record.name) && first.type === record.type && distanceKm(first, record) <= SAME_PLACE_KM))
      .slice(0, MAX_RESULTS)
      .map(({ record, distance }) => ({ place_ref: placeRefForCandidateId(record.id), name: record.name, type: record.type,
        ...(record.readable_name ? { readable_name: record.readable_name } : {}),
        distance_km: Math.round(distance * 10) / 10 }));
    return { status: answer.status === 'ok' ? 'ready' : places.length ? 'partial' : 'unavailable', places };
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
