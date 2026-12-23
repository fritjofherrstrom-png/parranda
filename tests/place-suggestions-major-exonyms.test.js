'use strict';
// A major city typed by its name in another language. The offline register only
// says which city such a name means; identity and coordinates stay Photon's.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGazetteer, createGazetteerSearch, createLazyGazetteer } = require('../server/place-candidates/place-gazetteer');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const { captures } = require('./fixtures/photon-swedish-exonyms-20261223.json');

// Rows in the GeoNames `geoname` column order.
const row = (id, name, alternates, lat, lng, code, country, population) =>
  [id, name, name, alternates, lat, lng, 'P', code, country, '', '', '', '', '', population, '', '', '', ''].join('\t');
const CITIES = [
  row(2618425, 'Copenhagen', 'Köpenhamn,København', 55.67594, 12.56553, 'PPLC', 'DK', 1153615),
  row(264371, 'Athens', 'Aten,Αθήνα', 37.98376, 23.72784, 'PPLC', 'GR', 643452),
  row(3176959, 'Florence', 'Florens,Firenze', 43.77925, 11.24626, 'PPLA', 'IT', 349296),
  row(3169070, 'Rome', 'Rom,Roma', 41.89193, 12.51133, 'PPLC', 'IT', 2318895),
  row(2800866, 'Brussels', 'Bryssel,Bruxelles,Brussel', 50.85045, 4.34878, 'PPLC', 'BE', 1019022),
  row(1850147, 'Tokyo', 'Tokio,東京都', 35.6895, 139.69171, 'PPLC', 'JP', 9733276),
  row(1, 'York', '', 53.95763, -1.08271, 'PPLA2', 'GB', 153717),
  row(2, 'Toronto', 'York', 43.70011, -79.4163, 'PPLA', 'CA', 2794356),
  row(3, 'Smallham', 'Oldham', 52, 1, 'PPL', 'GB', 9000),
  row(2747373, 'The Hague', 'Den Haag,Haga', 52.07667, 4.29861, 'PPLG', 'NL', 474292),
  row(890299, 'Harare', 'Salisbury', -17.82772, 31.05337, 'PPLC', 'ZW', 1542813),
  row(2537763, 'Salé', 'Sala', 34.0531, -6.79846, 'PPL', 'MA', 890403),
  row(3530597, 'Mexico City', 'Mexico,Ciudad de México', 19.42847, -99.12766, 'PPLC', 'MX', 12294193),
].join('\n');
const register = () => createGazetteerSearch(buildGazetteer({ citiesTsv: CITIES }));
const without = (page, id) => ({ features: page.features.filter(feature => feature.properties.osm_id !== id) });
function replay(pages, offlinePlaces = register()) {
  const calls = [];
  const suggest = createPlaceSuggestions({ offlinePlaces, minIntervalMs: 0, fetcher: async url => {
    const params = new URL(url).searchParams;
    const call = [params.get('q'), params.get('lang')];
    calls.push(call);
    return { ok: true, json: async () => pages(...call) };
  } });
  return { calls, suggest };
}
const recorded = (query, language) => captures[query][language || 'default'];
const refs = choices => choices.map(choice => choice.candidate.osm_ref);

for (const [query, ref, title] of [
  ['Köpenhamn', 'node/13707878', 'København'], ['Aten', 'node/441183', 'Athens'], ['Florens', 'relation/42602', 'Firenze'],
  ['Rom', 'relation/41485', 'Roma'], ['Bryssel', 'relation/58274', 'Bruxelles - Brussel'],
]) test(`${query} leads with the major city Photon returned, before places that only share the spelling`, async () => {
  const { calls, suggest } = replay((asked, language) => recorded(asked, language));
  const { status, choices } = await suggest(query, { language: 'sv' });
  assert.equal(status, 'ready');
  assert.deepEqual([choices[0].candidate.osm_ref, choices[0].title], [ref, title]);
  assert.equal(choices[0].candidate.provenance, 'photon_osm');
  assert.equal(calls.length, 2);
  if (['Köpenhamn', 'Aten', 'Rom'].includes(query)) assert.ok(choices.slice(1).some(choice => choice.title === query), 'a small place of that name stays selectable');
});

test('a city missing from its exonym page is asked for once by the register name, and stays an OSM place', async () => {
  const { calls, suggest } = replay((asked, language) => asked === 'Aten' ? without(captures.Aten.default, 441183) : captures.Athens[language]);
  const { choices } = await suggest('Aten', { language: 'sv' });
  assert.deepEqual(calls, [['Aten', null], ['Athens', 'en']]);
  const [athens] = choices;
  assert.deepEqual([athens.title, athens.candidate.osm_ref, athens.candidate.provenance], ['Athens', 'node/441183', 'photon_osm']);
  assert.deepEqual([athens.candidate.lat, athens.candidate.lng], [37.9755648, 23.7348324], 'coordinates are OSM’s, not the register’s');
  assert.ok(choices.slice(1).every(choice => choice.title !== 'Athens'), 'other places called Athens were not asked for');
  assert.ok(choices.some(choice => choice.title === 'Aten'));
});

test('an exonym with no page of its own still finds the city', async () => {
  const { calls, suggest } = replay((asked, language) => asked === 'Bryssel' ? { features: [] } : captures.Brussels[language]);
  assert.deepEqual(refs((await suggest('Bryssel', { language: 'sv' })).choices), ['relation/58274']);
  assert.equal(calls.length, 2);
});

test('a register name is not enough: the answer must be a settlement of that name, country and position', async () => {
  const city = captures.Athens.en.features.find(feature => feature.properties.osm_id === 441183);
  for (const change of [
    feature => { feature.properties.countrycode = 'IT'; },
    feature => { feature.geometry.coordinates = [23.73, 39]; },
    feature => { feature.properties.name = 'Piraeus'; },
    feature => { feature.properties.type = 'county'; },
  ]) {
    const altered = structuredClone(city);
    change(altered);
    const { suggest } = replay((asked) => asked === 'Aten' ? without(captures.Aten.default, 441183) : { features: [altered] });
    const { status, choices } = await suggest('Aten', { language: 'sv' });
    assert.equal(status, 'ready');
    assert.ok(!refs(choices).includes('node/441183'));
  }
});

test('without a loaded register, and after a failed second page, the native page stands', async () => {
  const page = without(captures.Aten.default, 441183);
  const cold = createLazyGazetteer('/hung', { readFile: () => new Promise(() => {}) });
  for (const offlinePlaces of [null, cold]) {
    const { calls, suggest } = replay((asked, language) => language ? captures.Aten.en : page, offlinePlaces);
    const { choices } = await suggest('Aten', {});
    assert.deepEqual(calls, [['Aten', null], ['Aten', 'en']]);
    assert.equal(choices[0].title, 'Aten');
  }
  const { suggest } = replay((asked, language) => { if (language) throw new Error('offline'); return page; });
  const { status, choices } = await suggest('Aten', {});
  assert.equal(status, 'ready');
  assert.equal(choices[0].title, 'Atena', 'provider order, as before');
});

test('the register answers only for an exact name of a major place, its own name before another’s former name', () => {
  const { exactMajor } = register();
  assert.equal(exactMajor('köpenhamn').name, 'Copenhagen');
  assert.equal(exactMajor('Tokio').name, 'Tokyo');
  assert.equal(exactMajor('York').population, 153717, 'Toronto was once called York');
  for (const query of ['Köpenham', 'Oldham', 'Smallham', 'Nowhere', '']) assert.equal(exactMajor(query), null, query);
});

const place = (id, name, countrycode, [lat, lng], type, osm_value, osm_key = 'place') => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] },
  properties: { osm_type: 'N', osm_id: id, name, countrycode, country: countrycode, type, osm_key, osm_value } });
const HAGUE = place(10, 'Den Haag', 'NL', [52.0799, 4.3113], 'city', 'city');

test('a city, town, country or city district keeps its own name against a larger city’s foreign or former one', async () => {
  for (const [query, own, other] of [
    ['Salisbury', place(1, 'Salisbury', 'GB', [51.069, -1.796], 'city', 'city'), place(11, 'Harare', 'ZW', [-17.83, 31.045], 'city', 'city')],
    ['Sala', place(1, 'Sala', 'SE', [59.921, 16.606], 'city', 'town'), place(12, 'Salé', 'MA', [34.045, -6.815], 'city', 'city')],
    ['Mexico', place(1, 'México', 'MX', [23.6, -102.5], 'country', 'country'), place(13, 'Ciudad de México', 'MX', [19.4326, -99.1332], 'city', 'city')],
    ['Haga', place(1, 'Haga', 'SE', [59.36, 18.03], 'district', 'administrative', 'boundary'), HAGUE],
    ['Haga', place(1, 'Haga', 'SE', [57.698, 11.955], 'district', 'suburb'), HAGUE],
  ]) {
    const hamlet = place(2, query, 'NO', [59.3, 10.8], 'locality', 'farm');
    const absent = replay(asked => ({ features: asked === query ? [hamlet, own] : [other] }));
    const without = replay(asked => ({ features: asked === query ? [hamlet, own] : [other] }), null);
    assert.deepEqual(refs((await absent.suggest(query, {})).choices), refs((await without.suggest(query, {})).choices), `${query}: nothing is added`);
    assert.ok(absent.calls.every(([asked]) => asked === query), `${query}: the second page is not spent on the other city`);
    const present = replay(() => ({ features: [hamlet, own, other] }));
    assert.deepEqual(refs((await present.suggest(query, {})).choices), [1, other.properties.osm_id, 2].map(id => `node/${id}`), `${query}: offered second`);
  }
});

test('a village, hamlet or farm of that name still gives way to the city', async () => {
  for (const kind of [['city', 'village'], ['district', 'hamlet'], ['district', 'village'], ['locality', 'farm']]) {
    const { calls, suggest } = replay(asked => ({ features: asked === 'Haga' ? [place(1, 'Haga', 'NO', [59.3, 10.8], ...kind)] : [place(10, 'The Hague', 'NL', [52.0799, 4.3113], 'city', 'city')] }));
    assert.deepEqual(refs((await suggest('Haga', {})).choices), ['node/10', 'node/1']);
    assert.deepEqual(calls, [['Haga', null], ['The Hague', 'en']]);
  }
});

for (const failure of ['refused', 'dropped']) test(`a ${failure} second page does not hide the major city the first page already held`, async () => {
  const suggest = createPlaceSuggestions({ offlinePlaces: register(), minIntervalMs: 0, fetcher: async url => {
    if (new URL(url).searchParams.get('lang')) {
      if (failure === 'refused') return { ok: false, status: 429 };
      throw new Error('socket closed');
    }
    return { ok: true, json: async () => captures['Köpenhamn'].default };
  } });
  const { status, choices } = await suggest('Köpenhamn', { language: 'sv' });
  assert.equal(status, 'ready');
  assert.equal(choices[0].candidate.osm_ref, 'node/13707878');
  assert.equal(choices.length, 5);
});
