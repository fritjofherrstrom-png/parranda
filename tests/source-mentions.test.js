'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseListings } = require('../server/place-mentions/wikivoyage-listings');
const { createWikivoyageStore } = require('../server/place-mentions/wikivoyage-store');
const { buildFromLines } = require('../scripts/build-wikivoyage-mentions');
const { bindToStop, addressesConflict, foldName } = require('../server/place-mentions/identity');
const {
  sourceMentionsForStop, hydrateSourceMentions, sourceMentionsMatchStop, resetSourceMentionAttestationForTests,
} = require('../server/place-mentions');
const { budget } = require('../server/planner/published-day-fields');
const { readSourceMentions } = require('../shared/source-mentions.mjs');

// Offline fixtures shaped like the real Gothenburg rows of the 2026-11-01
// English Wikivoyage dump and the place-media index. No network.
const MARITIMAN = { id: 'osm-node-508572909', label: 'Maritiman', type: 'museum', lat: 57.7094385, lng: 11.9604717,
  wikidata_id: 'Q3293750', place_details: { address: 'Packhusplatsen 12' },
  provenance: { attribution: [{ label: 'osm', url: 'https://www.openstreetmap.org/node/508572909' },
    { label: 'wikidata', url: 'https://www.wikidata.org/wiki/Q3293750' }] } };
const ROHSSKA = { id: 'osm-node-1852952439', label: 'Röhsska museet', type: 'museum', lat: 57.699984, lng: 11.9735149,
  place_details: { address: 'Vasagatan 39' },
  provenance: { attribution: [{ label: 'osm', url: 'https://www.openstreetmap.org/node/1852952439' }] } };
const record = (qid, label, lat, lng, about) => ({ v: 1, qid, checked_on: '2026-11-24',
  entity: { p31: ['Q33506'], labels: { en: label }, aliases: [], coord: { lat, lng } }, photo: null, subtitle: {}, about });
const placeMedia = { peek: qid => ({
  Q3293750: record('Q3293750', 'Maritiman', 57.7093, 11.9607, { en: { text: 'x', title: 'Maritiman', rev: 1367734485, lang: 'en' } }),
}[qid]) };

const WIKITEXT = `
==See==
* {{see | name=Maritiman | alt= | url=http://www.maritiman.se/en | lat=57.7093 | long=11.9607 | wikidata=Q3293750 | address=Packhuskajen 8½ | lastedit=2019-11-17 | content=The ''world's biggest'' floating museum {{IATA|GOT}} [[Gothenburg|here]]. }}
* {{see | name=The Röhsska Museum | lat=57.69995 | long=11.9735 | address=Vasagatan 37-39 | lastedit=2021-03-08 }}
* {{see | name=Röhsska museet | lat=57.69995 | long=11.9735 | address=Vasagatan 37-39 | lastedit=2021-03-08 }}
* {{listing | type=eat | name=Café Husaren | lat=57.6984 | long=11.9568 | wikidata= }}
* {{sleep | name=Hotel Never | lat=57.70 | long=11.96 }}
* {{see | name=No place at all }}
* {{see | name=Göteborgs konstmuseum | wikidata=Q1351283 }}
`;
const xml = (title, text) => ['<page>', `    <title>${title}</title>`, '    <ns>0</ns>', '    <revision>',
  `      <text bytes="1" xml:space="preserve">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</text>`,
  '    </revision>', '  </page>'].join('\n').split('\n');
const UPPSALA = '* {{see | name=Röhsska museet | lat=59.858 | long=17.639 | address=Vasagatan 39 }}\n* {{see | name=Maritiman | lat=57.7093 | long=11.9607 | wikidata=Q3293750 }}';

let store;
test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikivoyage-fixture-'));
  const out = path.join(dir, 'store');
  const lines = [...xml('Gothenburg', WIKITEXT), ...xml('Maritime history', UPPSALA),
    '<page>', '    <title>Göteborg</title>', '    <ns>0</ns>', '    <redirect title="Gothenburg" />', '<text>#REDIRECT</text>', '  </page>'];
  await buildFromLines(lines, { out, wiki: 'enwikivoyage', dumpDate: '2026-11-01' });
  store = createWikivoyageStore(out);
});
const ctx = extra => ({ lang: 'en', placeMedia, wikivoyage: store, ...extra });

test('the listing parser keeps See/Do/Buy/Eat/Drink listings with a point or a Wikidata id, nothing else', () => {
  const rows = parseListings(WIKITEXT);
  assert.deepEqual(rows.map(row => row.name), ['Maritiman', 'The Röhsska Museum', 'Röhsska museet', 'Café Husaren', 'Göteborgs konstmuseum']);
  const maritiman = rows[0];
  assert.equal(maritiman.qid, 'Q3293750');
  assert.equal(maritiman.lastedit, '2019-11-17');
  assert.equal(maritiman.address, 'Packhuskajen 8½');
  assert.equal(rows[3].type, 'eat', '{{listing|type=eat}} is an Eat listing');
  assert.equal(rows[4].lat, null, 'a Wikidata-only listing keeps no invented point');
});

test('the offline store answers by tile and by Wikidata id, and drops redirects', () => {
  assert.equal(store.lang, 'en');
  assert.equal(store.dumpDate, '2026-11-01');
  const near = store.listingsNear(57.7094, 11.9605);
  assert.ok(near.some(row => row.name === 'Maritiman' && row.article === 'Gothenburg'));
  assert.ok(near.every(row => row.article !== 'Göteborg'), 'a redirect page is not an article');
  assert.deepEqual(store.listingsForQid('Q1351283').map(row => row.name), ['Göteborgs konstmuseum']);
  assert.equal(store.articleUrl('Gothenburg/Central'), 'https://en.wikivoyage.org/wiki/Gothenburg/Central');
});

test('identity: a verified Wikidata id or an exact name nearby binds; everything else does not', () => {
  const source = { names: ['Maritiman'], lat: 57.7093, lng: 11.9607, qid: 'Q3293750', address: 'Packhuskajen 8½' };
  assert.equal(bindToStop(MARITIMAN, source, { verifiedQid: 'Q3293750' }), 'qid', 'verified id wins over an OSM/Wikivoyage address difference');
  assert.equal(bindToStop(MARITIMAN, { ...source, address: 'Packhuskajen 8' }, {}), null, 'unverified: the conflicting street vetoes the name match');
  assert.equal(bindToStop(MARITIMAN, source, {}), 'name', 'an unreadable house number ("8½") never vetoes');
  assert.equal(bindToStop(MARITIMAN, { ...source, qid: 'Q1' }, { verifiedQid: 'Q3293750' }), null, 'a different Wikidata id is never the same place');
  assert.equal(bindToStop(MARITIMAN, { ...source, qid: null, address: null }, {}), 'name');
  assert.equal(bindToStop(MARITIMAN, { ...source, qid: null, address: null, lat: 57.712 }, {}), null, 'a namesake 300 m away is not this place');
  assert.equal(bindToStop(MARITIMAN, { ...source, qid: null, address: null, names: ['Maritime Museum'] }, {}), null, 'a similar name is not the same name');
  assert.equal(bindToStop({ ...MARITIMAN, is_live_event: true }, source, { verifiedQid: 'Q3293750' }), null, 'live events get no mentions');
  assert.equal(bindToStop(MARITIMAN, { ...source, lat: 58.5 }, { verifiedQid: 'Q3293750' }), null, 'a verified id far from its own listing point is refused');
  assert.equal(bindToStop(MARITIMAN, { names: ['Maritiman'], qid: null }, {}), null, 'a name without a point never binds');
  assert.equal(addressesConflict('Vasagatan 39', 'Vasagatan 37-39'), false, 'a house-number range covering the number agrees');
  assert.equal(addressesConflict('Vasagatan 41', 'Vasagatan 37-39'), true);
  assert.equal(addressesConflict('Via dei Giubbonari 21', '21 Via dei Giubbonari'), false);
  assert.equal(addressesConflict('Haga Nygata', 'Vasagatan 39'), false, 'an unreadable address never vetoes');
  assert.equal(foldName('The Röhsska Museum'), 'rohsska museum');
});

test('producers: Wikipedia from the verified record, Wikivoyage from the dump, one row per publisher', () => {
  const rows = sourceMentionsForStop(MARITIMAN, ctx());
  assert.deepEqual(rows.map(row => [row.producer_id, row.publisher, row.kind, row.title, row.binding.via]), [
    ['wikipedia', 'Wikipedia', 'encyclopedia', 'Maritiman', 'qid'],
    ['wikivoyage', 'Wikivoyage', 'travel_guide', 'Gothenburg', 'qid'],
  ], 'the city guide wins over a topical article that lists the same place');
  assert.equal(rows[0].url, 'https://en.wikipedia.org/wiki/Maritiman');
  assert.equal(rows[1].url, 'https://en.wikivoyage.org/wiki/Gothenburg');
  assert.equal(rows[1].updated_on, '2019-11-17');
  assert.equal(rows[1].checked_on, '2026-11-01');
  assert.equal(rows[1].license, 'CC-BY-SA-4.0');
  assert.deepEqual(rows[0].binding, { label: 'Maritiman', lat: MARITIMAN.lat, lng: MARITIMAN.lng, via: 'qid' });
  for (const row of rows) assert.equal(row.independence, 'unknown');
  assert.deepEqual(readSourceMentions(rows, MARITIMAN), rows);
});

test('a name-bound listing needs the exact name nearby; the Uppsala namesake never transfers', () => {
  const rows = sourceMentionsForStop(ROHSSKA, ctx());
  assert.deepEqual(rows.map(row => [row.publisher, row.title, row.binding.via]), [['Wikivoyage', 'Gothenburg', 'name']]);
  const uppsala = { ...ROHSSKA, lat: 59.8581, lng: 17.6391, place_details: { address: 'Vasagatan 39' } };
  assert.deepEqual(sourceMentionsForStop(uppsala, ctx()).map(row => row.title), ['Maritime history'],
    'only the listing at this point binds');
  assert.deepEqual(sourceMentionsForStop({ ...ROHSSKA, place_details: { address: 'Kungsgatan 1' } }, ctx()), [],
    'a conflicting street address vetoes a name-only match');
});

test('map registries are never mentions, and features off means no rows', () => {
  const bare = { ...MARITIMAN, wikidata_id: undefined };
  assert.deepEqual(sourceMentionsForStop(bare, ctx({ wikivoyage: null })), [], 'OSM and Wikidata attribution alone count for nothing');
  assert.deepEqual(sourceMentionsForStop(MARITIMAN, ctx({ placeMedia: null, wikivoyage: null })), []);
  assert.deepEqual(sourceMentionsForStop({ ...MARITIMAN, is_structural: true }, ctx()), []);
});

test('hydration replaces request-supplied mentions with the server producers', () => {
  resetSourceMentionAttestationForTests();
  const forged = { ...MARITIMAN, provenance: { ...MARITIMAN.provenance,
    source_mentions: [{ publisher: 'Invented', url: 'https://attacker.example/praise' }] } };
  const route = { main_stops: [forged, { ...ROHSSKA, label: 'Nowhere Café', lat: 10, lng: 10 }] };
  hydrateSourceMentions(route, ctx());
  assert.deepEqual(route.main_stops[0].provenance.source_mentions.map(row => row.publisher), ['Wikipedia', 'Wikivoyage']);
  assert.equal(Object.hasOwn(route.main_stops[1].provenance, 'source_mentions'), false, 'no mention means no field, never an empty claim');
});

test('a dedupe keeps one row per publisher and drops a malformed producer row', () => {
  const producers = [
    { id: 'one', mentionsForStop: () => [{ publisher_id: 'pub', publisher: 'Pub', kind: 'local_editorial', title: 'A', url: 'https://pub.se/a',
      lang: 'sv', license: null, attribution: null, published_on: '2026-01-02', updated_on: null, checked_on: '2026-11-30',
      independence: 'unknown', sponsorship: 'unknown', via: 'name' }] },
    { id: 'two', mentionsForStop: () => [
      { publisher_id: 'pub', publisher: 'Pub', kind: 'local_editorial', title: 'B', url: 'https://pub.se/b', lang: 'sv', license: null,
        attribution: null, published_on: null, updated_on: null, checked_on: '2026-11-30', independence: 'unknown', sponsorship: 'unknown', via: 'name' },
      { publisher_id: 'bad', publisher: 'Bad', kind: 'rating_site', title: 'C', url: 'http://bad.se/c', lang: null, license: null,
        attribution: null, published_on: null, updated_on: null, checked_on: '2026-11-30', independence: 'unknown', sponsorship: 'unknown', via: 'name' }] },
    { id: 'three', mentionsForStop: () => { throw new Error('a broken producer never fails a day'); } },
  ];
  const rows = sourceMentionsForStop(MARITIMAN, ctx(), producers);
  assert.deepEqual(rows.map(row => [row.producer_id, row.title]), [['one', 'A']]);
});

function hydrated() {
  resetSourceMentionAttestationForTests();
  const route = { main_stops: [structuredClone(MARITIMAN)] };
  hydrateSourceMentions(route, ctx());
  return route.main_stops[0];
}
const project = (stop, urls = new Set(stop.provenance.attribution.map(row => row.url))) =>
  budget({ publicSourceUrls: urls }).copy('Stop', stop);

test('the public projector keeps the exact mentions and refuses any change to them', () => {
  const stop = hydrated();
  const witnesses = new Set(stop.provenance.attribution.map(row => row.url));
  const projected = project(stop, witnesses);
  assert.deepEqual(projected.provenance.source_mentions, stop.provenance.source_mentions);
  assert.equal(witnesses.size, 2, 'mention URLs never enlarge the source witness bag');
  const roundTrip = JSON.parse(JSON.stringify(projected));
  assert.deepEqual(readSourceMentions(roundTrip.provenance.source_mentions, roundTrip), stop.provenance.source_mentions,
    'a saved day reads back exactly');
  for (const [name, mutate] of [
    ['an invented publisher URL', s => { s.provenance.source_mentions[0].url = 'https://en.wikipedia.org/wiki/Praise'; }],
    ['a changed title', s => { s.provenance.source_mentions[1].title = 'Best museums ever'; }],
    ['an extra row', s => { s.provenance.source_mentions.push({ ...s.provenance.source_mentions[1], publisher_id: 'other', url: 'https://other.se/x' }); }],
    ['a stronger binding claim', s => { s.provenance.source_mentions[1].binding.via = 'source_identity'; }],
    ['another place', s => { s.label = 'Another museum'; s.provenance.source_mentions.forEach(row => { row.binding.label = s.label; }); }],
    ['an endorsement kind', s => { s.provenance.source_mentions[0].kind = 'recommended'; }],
    ['a known independence claim', s => { s.provenance.source_mentions[0].independence = 'independent'; }],
  ]) {
    const forged = structuredClone(stop); mutate(forged);
    assert.throws(() => project(forged), undefined, name);
  }
});

test('a share made after a restart re-derives the same rows; without them the stop stays portable', () => {
  const stop = hydrated();
  resetSourceMentionAttestationForTests();
  const { setWikivoyageStoreForTests } = require('../server/place-mentions/wikivoyage-store');
  const { setPlaceMediaForTests } = require('../server/place-media');
  setWikivoyageStoreForTests(store); setPlaceMediaForTests(placeMedia);
  try {
    assert.equal(sourceMentionsMatchStop(stop, stop.provenance.source_mentions), true);
    assert.deepEqual(project(stop).provenance.source_mentions, stop.provenance.source_mentions);
  } finally { setWikivoyageStoreForTests(undefined); setPlaceMediaForTests(null); }
  const plain = structuredClone(stop); delete plain.provenance.source_mentions;
  assert.equal(project(plain).provenance.source_mentions, undefined);
});
