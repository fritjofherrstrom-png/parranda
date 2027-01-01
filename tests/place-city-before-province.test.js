'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createNominatimPlaceResolver } = require('../server/place-candidates/place-resolver');
const { captures } = require('./fixtures/nominatim-city-and-province-20270101.json');

// Real answers from the map, 1 January 2027. `city` is what it says when asked
// for the city of that name.
function resolverOf(answer, asked = []) {
  return createNominatimPlaceResolver({ minIntervalMs: 0, fetcher: async (raw) => {
    const url = new URL(raw);
    const forCity = url.searchParams.get('featureType') === 'city';
    asked.push(url.pathname === '/lookup' ? 'lookup' : forCity ? 'city' : 'search');
    const rows = answer[asked.at(-1)] || [];
    if (rows instanceof Error) throw rows;
    return { ok: true, status: 200, json: async () => structuredClone(rows) };
  } });
}
const answers = (candidates) => candidates.filter(({ confidence }) => confidence === 'medium');
async function resolved(name, language = 'sv', edit = (rows) => rows) {
  const asked = [];
  const capture = structuredClone(captures[name][language]);
  const found = answers(await resolverOf(edit(capture), asked)(name, { language }));
  return { asked, found: found.map(({ name: title, osm_ref }) => [title, osm_ref]), labels: found.map(({ label }) => label) };
}

test('a name shared by a city and its province is the city, under the name people use', async () => {
  const expected = {
    Ayutthaya: ['Ayutthaya', 'relation/10839539'],
    'Chiang Mai': ['Chiang Mai', 'relation/18271830'],
    Granada: ['Granada', 'relation/344685'],
    Hue: ['Huế', 'node/369487099'],
    Kanchanaburi: ['Kanchanaburi', 'node/301331954'],
    Kyoto: ['Kyoto', 'relation/357794'],
    Salzburg: ['Salzburg', 'relation/86538'],
    Siena: ['Siena', 'relation/42398'],
  };
  for (const [name, answer] of Object.entries(expected)) {
    const { asked, found, labels } = await resolved(name);
    assert.deepEqual(found, [answer], name);
    assert.equal(labels[0].split(',')[0], answer[0], name);
    assert.deepEqual(asked, ['search'], `${name}: one question is enough`);
  }
});

test('a province that stands alone in the answer gives way to its own town', async () => {
  for (const language of ['sv', 'en']) {
    const { asked, found } = await resolved('Krabi', language);
    assert.deepEqual(found, [['Krabi', 'node/14247095946']], language);
    assert.deepEqual(asked, ['search', 'city'], language);
  }
});

test('the office of a city is not its title in English either', async () => {
  const { found, labels } = await resolved('Chiang Mai', 'en');
  assert.deepEqual(found, [['Chiang Mai', 'relation/18271830']]);
  assert.equal(labels[0].split(',')[0], 'Chiang Mai');
});

test('the province stays when no town of its name is surely the one', async () => {
  const province = [['Krabi (provins)', 'relation/1908779']];
  const town = captures.Krabi.sv.city[0];
  const cities = {
    'there is none': [],
    'it is called something else': [{ ...town, name: 'อ่าวนาง', namedetails: { name: 'อ่าวนาง', 'name:en': 'Ao Nang' } }],
    'it lies outside the province': [{ ...town, lat: '13.75', lon: '100.5' }],
    'its address names another province': [{ ...town, address: { ...town.address, province: 'Phang Nga' },
      display_name: 'Krabi, Phang Nga, Thailand' }],
    'it is only a village': [{ ...town, addresstype: 'village', type: 'village' }],
    'there are two': [town, { ...town, osm_id: 7, lat: '8.3', lon: '99.1' }],
  };
  for (const [why, city] of Object.entries(cities)) {
    assert.deepEqual((await resolved('Krabi', 'sv', (rows) => ({ ...rows, city }))).found, province, why);
  }
});

test('a failed second question leaves the province, and is asked again next time', async () => {
  const asked = [];
  const answer = { search: captures.Krabi.sv.search, city: new Error('down') };
  const resolver = resolverOf(answer, asked);
  const first = await resolver.resolveWithStatus('Krabi', { language: 'sv' });
  assert.equal(first.status, 'ok');
  assert.deepEqual(answers(first.candidates).map(({ osm_ref }) => osm_ref), ['relation/1908779']);
  answer.city = captures.Krabi.sv.city;
  for (let again = 0; again < 2; again += 1) {
    assert.deepEqual(answers(await resolver('Krabi', { language: 'sv' })).map(({ osm_ref }) => osm_ref), ['node/14247095946']);
  }
  assert.deepEqual(asked, ['search', 'city', 'search', 'city'], 'the half answer was not kept, the whole one is');
});

test('a province named on purpose, and an event address, are not questioned', async () => {
  const asked = [];
  const resolver = resolverOf({ search: captures.Krabi.sv.search.slice(0, 1) }, asked);
  await resolver('Krabi, Thailand', { language: 'sv' });
  await resolver('Krabi', { language: 'sv', purpose: 'event_venue' });
  assert.ok(!asked.includes('city'), asked.join());
});

test('a link to the city carries its everyday name too', async () => {
  const [city] = captures['Chiang Mai'].sv.search;
  const answer = await resolverOf({ lookup: [city] }).lookupRef('r18271830', { language: 'sv' });
  assert.equal(answer.candidate?.name, 'Chiang Mai');
  assert.equal(answer.candidate.label.split(',')[0], 'Chiang Mai');
});

test('only the name inside the long name may take its place', async () => {
  const [city] = captures['Chiang Mai'].sv.search;
  const title = async (row) => (await resolverOf({ lookup: [{ ...city, ...row }] }).lookupRef('r18271830', { language: 'sv' })).candidate.name;
  const named = (namedetails) => ({ namedetails: { name: city.name, ...namedetails } });
  assert.equal(await title(named({ 'name:en': 'Bangkok', 'short_name:en': 'BKK' })), 'Bangkok', 'an abbreviation is no name');
  assert.equal(await title(named({ 'name:en': 'Khon Kaen City Municipality', '_place_name:en': 'Kaen Nakhon' })),
    'Khon Kaen City Municipality', 'another name is another place');
  assert.equal(await title({ name: 'Frankfurt am Main', namedetails: { name: 'Frankfurt am Main', 'short_name:en': 'Frankfurt' } }),
    'Frankfurt am Main', 'a Latin name keeps its own form');
  assert.equal(await title({ name: 'City of Edinburgh', namedetails: { name: 'City of Edinburgh', _place_name: 'Edinburgh' } }), 'Edinburgh');
  assert.equal(await title({ addresstype: 'county', ...named({ 'name:en': 'Mueang Chiang Mai District', 'short_name:en': 'Chiang Mai' }) }),
    'Mueang Chiang Mai District', 'a district is told apart from its town');
});
