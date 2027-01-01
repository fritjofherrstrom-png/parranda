'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readItems, townsOf, areasOf, townName, onTheMap } = require('../scripts/build-travel-places');

// The shape scripts/build-place-gazetteer.js writes, with five invented places.
const places = [
  { id: 1, name: 'Hamnstad', names: ['hamnstad', 'porto'], code: 'PPL', lat: 10, lng: 20, country: 'SE', population: 9000 },
  { id: 2, name: 'Bergby', names: ['bergby'], code: 'PPL', lat: 10.5, lng: 20.5, country: 'SE', population: 500 },
  { id: 3, name: 'Gamla kvarteret', names: ['gamla kvarteret'], code: 'PPLX', lat: 10.01, lng: 20.01, country: 'SE', population: 800 },
  { id: 4, name: 'Bergby', names: ['bergby'], code: 'PPL', lat: 40, lng: 50, country: 'NO', population: 700 },
  { id: 5, name: 'Lilla Ö', names: ['lilla o'], code: 'PPL', lat: 12, lng: 22, country: 'SE', population: 60 },
];
const register = {
  source: { built_at: '2027-01-01T00:00:00Z' }, count: places.length, codes: ['PPL', 'PPLX'], countries: ['SE', 'NO'],
  ids: places.map(({ id }) => id), names: places.map(({ name }) => name), lat: places.map(({ lat }) => lat), lng: places.map(({ lng }) => lng),
  code: places.map(({ code }) => ['PPL', 'PPLX'].indexOf(code)), country: places.map(({ country }) => ['SE', 'NO'].indexOf(country)),
  population: places.map(({ population }) => population),
  keys: places.flatMap(({ names }) => names).join('\n'), key_rows: places.flatMap(({ names }, row) => names.map(() => row)),
};
const row = (id, guides, en, sv, lat, lng, countries, geonames, relations, types) => [
  `<http://www.wikidata.org/entity/Q${id}>`, guides, en && `"${en}"@en`, sv && `"${sv}"@sv`, `POINT(${lng} ${lat})`, `"${countries}"`, `"${geonames}"`, `"${relations}"`, `"${types}"`].join('\t');
const answer = (...rows) => readItems(['?item\t?guides\t?en\t?sv\t?coord\t?countries\t?geonames\t?relations\t?types', ...rows].join('\n'));

test('a town is what the register calls a town, by its number or by its name close by', () => {
  const towns = townsOf(answer(
    row(1, 7, 'Porto', 'Hamnstad', 10.001, 20.001, 'SE', '1', '', 'city'),
    row(1, 7, 'Porto', 'Hamnstad', 10.3, 20.3, 'SE', '1', '', 'city'),
    row(2, 9, 'Bergby Municipality', '', 10.52, 20.5, 'SE', '2', '', 'municipality'),
    row(3, 9, 'Bergby', '', 10.5, 20.5, 'NO', '', '', 'town'),
    row(4, 5, 'Gamla kvarteret', '', 10.01, 20.01, 'SE', '3', '', 'quarter'),
    row(5, 4, 'Ruin Hill', '', 10.5, 20.5, 'SE', '', '', 'archaeological site'),
    row(6, 4, 'Bergby', '', 11.5, 20.5, 'SE', '', '', 'town'),
  ), register);
  assert.deepEqual(towns, { SE: [['Bergby', 10.5, 20.5, 9], ['Porto', 10, 20, 7, 'Hamnstad']] },
    'most guides first; a quarter, a ruin, a town in another country and one a hundred kilometres off are not towns here');
});

test('towns known everywhere stand by size, the others by how much is written', () => {
  const order = (...guides) => townsOf(answer(...[['1', 'Hamnstad', 10, 20], ['2', 'Bergby', 10.5, 20.5], ['5', 'Lilla Ö', 12, 22]].map(([id, name, lat, lng], at) =>
    row(id, guides[at], name, '', lat, lng, 'SE', id, '', 'town'))), register).SE.map(([name]) => name);
  assert.deepEqual(order(15, 27, 14), ['Hamnstad', 'Bergby', 'Lilla Ö']);
  assert.deepEqual(order(3, 4, 5), ['Lilla Ö', 'Bergby', 'Hamnstad']);
});

test('the same answer in another order builds the same lists', () => {
  const rows = (relations) => [
    row(30, 9, 'Lilla Ö', '', 12.4, 22.9, 'SE', '', '110', 'island'), row(30, 9, 'Lilla Ö', '', 12, 22, 'SE', '', '110', 'island'),
    row(31, 9, 'Storö', '', 13, 23, 'SE', '', relations, 'island'), row(31, 9, 'Storö', '', 13.2, 23.2, 'SE', '', relations, 'island'),
    row(32, 5, 'Hamnstad', '', 10, 20, 'SE', '1', '', 'town'), row(33, 5, 'Porto', '', 10, 20, 'SE', '1', '', 'town'),
  ];
  const built = (given) => { const items = answer(...given); return [townsOf(items, register), areasOf(items, register)]; };
  const [towns, areas] = built(rows('112|111'));
  assert.deepEqual(built(rows('111|112').reverse()), [towns, areas]);
  assert.deepEqual(towns.SE.map(([name]) => name), ['Lilla Ö', 'Hamnstad'], 'an island placed in its middle and in its town is the town');
  assert.deepEqual(areas.map(({ en, relation }) => [en, relation]), [['Storö', 111]], 'and the area known longest on the map is read');
});

test('an office or an island is not the name of its town', () => {
  assert.equal(townName('Tromsø Municipality'), null);
  assert.equal(townName('Naxos Island'), null);
  assert.equal(townName('Isles of Scilly'), null);
  assert.equal(townName('Scillyöarna'), null);
  assert.equal(townName('County Armagh'), null);
  assert.equal(townName('Victoria (British Columbia)'), 'Victoria');
  assert.equal(townName('Rhode Island', 'Rhode Island'), 'Rhode Island');
});

test('an area is a country, an island or a region with an outline, and never a town', () => {
  const areas = areasOf(answer(
    row(10, 20, 'Kingdom of Sweden', 'Konungariket Sverige', 10, 20, 'SE', '', '100', 'sovereign state|kingdom'),
    row(11, 8, 'Norrland', '', 11, 21, 'SE', '', '101', 'province'),
    row(12, 6, 'Storö', 'Den stora ön', 13, 23, 'SE', '', '102', 'island'),
    row(13, 6, 'Two Shores', '', 14, 24, 'SE|NO', '', '103', 'island'),
    row(14, 6, 'Hamnstad', '', 10, 20, 'SE', '1', '104', 'island'),
    row(15, 6, 'Big Lake Province', '', 10, 25, 'SE', '', '105', 'province|lake'),
    row(16, 6, 'No Outline', '', 10, 26, 'SE', '', '', 'island'),
    row(17, 2, 'Hardly Known', '', 10, 27, 'SE', '', '106', 'island'),
    row(18, 5, 'Norrland of old', '', 11, 21, 'SE', '', '101', 'province'),
    row(19, 5, 'Once United', '', 15, 25, 'SE|SU', '', '107', 'region'),
    row(20, 9, 'Highlands', '', 16, 26, 'SE', '', '108', 'constituent country of Sweden'),
    row(21, 4, 'Lower Shire', '', 17, 27, 'SE', '', '109', 'first-level administrative country subdivision in Sweden|province'),
  ), register);
  assert.deepEqual(areas.map(({ en, sv, kind, country, guides, relation }) => [en, sv, kind, country, guides, relation]), [
    ['Sweden', 'Sverige', 'country', 'SE', 20, 100],
    ['Highlands', null, 'nation', 'SE', 9, 108],
    ['Norrland', null, 'region', 'SE', 8, 101],
    ['Storö', 'Den stora ön', 'island', 'SE', 6, 102],
    ['Two Shores', null, 'island', null, 6, 103],
    ['Once United', null, 'region', 'SE', 5, 107],
    ['Lower Shire', null, 'region', 'SE', 4, 109],
  ], 'an area in two countries names neither, and a country that is gone does not count');
});

test('only an area whose outline the map has is kept, and a lost number is found again', async () => {
  const area = (id, en, relation, at = 10, ...more) => ({ id, en, relation, outlines: [relation, ...more], lat: at, lng: at, country: 'SE', placed: id !== 'Q1' });
  const box = ['9', '11', '9', '11'], found = {
    Moved: [{ osm_type: 'relation', osm_id: 90, category: 'boundary', name: 'Moved', boundingbox: box }, { osm_type: 'relation', osm_id: 20, category: 'place', name: 'Flyttad', extratags: { wikidata: 'Q2' } }],
    Namesake: [{ osm_type: 'relation', osm_id: 30, category: 'boundary', name: 'Namesake', boundingbox: box }],
    Elsewhere: [{ osm_type: 'relation', osm_id: 40, category: 'boundary', name: 'Elsewhere', boundingbox: box }, { osm_type: 'way', osm_id: 41, category: 'place', name: 'Elsewhere', extratags: { wikidata: 'Q4' } }],
  };
  const asked = [];
  const kept = await onTheMap([area('Q1', 'Known', 1), area('Q2', 'Moved', 2), area('Q3', 'Namesake', 3), area('Q4', 'Elsewhere', 4, 50), area('Q5', 'Airport Island', 5), area('Q6', 'Renumbered', 6, 10, 7)], {
    lookup: async (relations) => relations.filter((id) => [1, 5, 7].includes(id)).map((id) => ({ osm_id: id, category: id === 5 ? 'aeroway' : 'boundary', address: { country_code: 'no' } })),
    search: async ({ en }) => { asked.push(en); return found[en] || []; },
  });
  assert.deepEqual(kept.map(({ en, relation, country }) => [en, relation, country]), [['Known', 1, 'NO'], ['Moved', 20, 'SE'], ['Namesake', 30, 'SE'], ['Renumbered', 7, 'SE']],
    'the map says which country only where the source does not');
  assert.deepEqual(asked, ['Moved', 'Namesake', 'Elsewhere'], 'an outline the map has is not searched for');
});
