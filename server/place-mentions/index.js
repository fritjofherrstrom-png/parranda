'use strict';

// Source mentions (docs/SOURCE_MENTIONS.md): which independent publications
// mention or list a stop. Display and provenance only: nothing here changes
// which stops a day has or their order.
//
// A producer is { id, mentionsForStop(stop, context) } where mentionsForStop is
// pure, synchronous and local (no network at request time) and returns rows
// { publisher_id, publisher, kind, title, url, lang, license, attribution,
//   published_on, updated_on, checked_on, independence, sponsorship, via }
// for publications that mention THIS physical place. `via` says how identity
// was established ('qid' | 'name' | 'source_identity', see identity.js).
// context = { lang, placeMedia, wikivoyage }. This module adds producer_id and
// the physical binding, keeps one row per publisher (registry order wins),
// validates every row against the shared contract and caps the list.

const { isDeepStrictEqual } = require('node:util');
const { readSourceMentions, MAX_SOURCE_MENTIONS } = require('../../shared/source-mentions.mjs');
const { bindableStop } = require('./identity');
const { getWikivoyageStore } = require('./wikivoyage-store');

// Registry order is display and dedupe precedence: reviewed editorial first,
// then the encyclopedia, then the travel guide. New producers (local web
// mentions, event calendars) are appended here; nothing else changes.
const PRODUCERS = Object.freeze([
  require('./producers/reviewed-articles'),
  require('./producers/wikipedia'),
  require('./producers/wikivoyage'),
]);

function defaultContext(context = {}) {
  return {
    lang: context.lang === 'sv' ? 'sv' : 'en',
    placeMedia: Object.hasOwn(context, 'placeMedia') ? context.placeMedia : require('../place-media').getPlaceMedia(),
    wikivoyage: Object.hasOwn(context, 'wikivoyage') ? context.wikivoyage : getWikivoyageStore(),
  };
}

/** The stop's mentions from every registered producer, deduped by publisher. */
function sourceMentionsForStop(stop, context = {}, producers = PRODUCERS) {
  if (!bindableStop(stop)) return [];
  const ctx = defaultContext(context);
  const binding = { label: stop.label || stop.name, lat: stop.lat, lng: stop.lng };
  const rows = [], publishers = new Set(), urls = new Set();
  for (const producer of producers) {
    let produced;
    try { produced = producer.mentionsForStop(stop, ctx); } catch { produced = []; }
    for (const item of Array.isArray(produced) ? produced : []) {
      if (!item || publishers.has(item.publisher_id) || urls.has(item.url)) continue;
      const { via, ...fields } = item;
      const row = { producer_id: producer.id, ...fields, binding: { ...binding, via } };
      // A malformed row from one producer is dropped, never repaired.
      if (readSourceMentions([row], stop).length !== 1) continue;
      publishers.add(row.publisher_id); urls.add(row.url);
      rows.push(row);
      if (rows.length === MAX_SOURCE_MENTIONS) return rows;
    }
  }
  return rows;
}

// Lists this server produced, keyed by the stop's physical binding, so a day
// shared after a store refresh still verifies (as place media do). Bounded.
const attested = new Map();
const MAX_ATTESTED = 10000;
const bindingKey = stop => JSON.stringify([stop.label || stop.name, stop.lat, stop.lng]);
function attest(stop, rows) {
  const key = bindingKey(stop);
  const values = (attested.get(key) || []).filter(value => !isDeepStrictEqual(value, rows));
  attested.delete(key);
  attested.set(key, [structuredClone(rows), ...values].slice(0, 4));
  while (attested.size > MAX_ATTESTED) attested.delete(attested.keys().next().value);
}

/**
 * Sets stop.provenance.source_mentions on every bindable stop of the route.
 * Whatever arrived with the request is dropped first: mentions are server-owned.
 */
function hydrateSourceMentions(route, context = {}) {
  if (!route || !Array.isArray(route.main_stops)) return route;
  const ctx = defaultContext(context);
  route.main_stops = route.main_stops.map(stop => {
    if (!stop || typeof stop !== 'object') return stop;
    const provenance = stop.provenance && typeof stop.provenance === 'object' ? { ...stop.provenance } : null;
    if (provenance) delete provenance.source_mentions;
    const rows = sourceMentionsForStop(stop, ctx);
    if (!rows.length) return provenance ? { ...stop, provenance } : stop;
    attest(stop, rows);
    return { ...stop, provenance: { ...(provenance || {}), source_mentions: rows } };
  });
  return route;
}

/**
 * Whether `value` is exactly a list this server produces for this stop:
 * attested at hydration, or re-derived now in either reading language.
 */
function sourceMentionsMatchStop(stop, value, context = {}) {
  if (!Array.isArray(value) || !value.length || readSourceMentions(value, stop).length !== value.length) return false;
  if ((attested.get(bindingKey(stop)) || []).some(rows => isDeepStrictEqual(rows, value))) return true;
  return ['sv', 'en'].some(lang => isDeepStrictEqual(sourceMentionsForStop(stop, { ...context, lang }), value));
}

function resetSourceMentionAttestationForTests() { attested.clear(); }

module.exports = {
  PRODUCERS, sourceMentionsForStop, hydrateSourceMentions, sourceMentionsMatchStop, resetSourceMentionAttestationForTests,
};
