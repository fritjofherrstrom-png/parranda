'use strict';
// Live review, 24 Dec 2026: a day in Kyoto or Thessaloniki was a list of names
// a Swedish or English reader could not read, say or recognise.
const test = require('node:test');
const assert = require('node:assert/strict');
const { osmReadableNames, normalizeReadableNames, stopTitle } = require('../shared/readable-name.mjs');
const { mapOsmElement } = require('../server/place-candidates/open-data-loader');
const { compose, record, rows } = require('./helpers/day-composition-fixtures');

test('only a source name in another script is given a readable one, and only as the source says it', () => {
  assert.deepEqual(osmReadableNames({ name: '清水寺', 'name:en': 'Kiyomizu-dera', 'name:sv': 'Kiyomizu-dera' }), { sv: 'Kiyomizu-dera', en: 'Kiyomizu-dera' });
  assert.deepEqual(osmReadableNames({ name: '錦市場', 'name:ja-Latn': 'Nishiki Ichiba' }), { en: 'Nishiki Ichiba' });
  assert.equal(osmReadableNames({ name: 'Praça do Comércio', 'name:en': 'Commerce Square' }), null);
  assert.equal(osmReadableNames({ name: '清水寺', 'name:en': '清水寺' }), null);
  assert.equal(osmReadableNames({ name: '清水寺' }), null);
  assert.equal(normalizeReadableNames({ en: 'https://example.com' }, '清水寺'), null);
  assert.equal(mapOsmElement({ type: 'node', id: 1, lat: 35, lon: 135, tags: { name: '清水寺', 'name:en': 'Kiyomizu-dera', tourism: 'museum' } }).readable_name.en, 'Kiyomizu-dera');
});

test('the title follows the reader, and the local name is never lost', () => {
  const stop = { label: 'Λευκός Πύργος', readable_name: { sv: 'Vita tornet', en: 'White Tower' } };
  assert.deepEqual(stopTitle(stop, 'sv'), { title: 'Vita tornet', local: 'Λευκός Πύργος' });
  assert.deepEqual(stopTitle(stop, 'en'), { title: 'White Tower', local: 'Λευκός Πύργος' });
  assert.deepEqual(stopTitle({ label: 'Λευκός Πύργος', readable_name: { sv: 'Vita tornet' } }, 'en'), { title: 'Λευκός Πύργος', local: null });
  assert.deepEqual(stopTitle({ label: 'Tate', readable_name: { en: 'Other' } }, 'en'), { title: 'Tate', local: null });
});

test('through the engine the name reaches the stop and the local name stays its label', async () => {
  const day = await compose([record('temple', 'museum', 0, { name: '清水寺', readable_name: { en: 'Kiyomizu-dera' } }), ...rows('museum', 'museum', 3, 1)], ['culture']);
  const stop = day.stops.find(s => s.id === 'temple');
  assert.equal(stop.label, '清水寺');
  assert.deepEqual(stop.readable_name, { en: 'Kiyomizu-dera' });
});

test('Wikidata gives the names too, where the map does not answer', () => {
  const { mapWikidataBinding, buildWikidataQuery } = require('../server/place-candidates/wikidata-source');
  const literal = value => ({ type: 'literal', value });
  const row = { item: { value: 'http://www.wikidata.org/entity/Q221716' }, itemLabel: literal('清水寺'), lat: literal('34.99'), lng: literal('135.78'),
    classRoot: { value: 'http://www.wikidata.org/entity/Q33506' }, nameEn: literal('Kiyomizu-dera') };
  assert.deepEqual(mapWikidataBinding(row).readable_name, { en: 'Kiyomizu-dera' });
  assert.equal(mapWikidataBinding({ ...row, itemLabel: literal('Tate Modern') }).readable_name, undefined);
  assert.match(buildWikidataQuery({ lat: 35, lng: 135, radiusKm: 2, limit: 10, labelLangs: ['ja', 'en'] }), /LANG\(\?nameEn\) = "en"/);
});
