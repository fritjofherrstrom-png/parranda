'use strict';

// What there is at a town, read from the answers of Wikidata and the map in
// the shape they come in. Invented places; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sightKinds, readSights, sightsNear, readPoints, seaFinder, drawFinder } = require('../scripts/travel-sights');

const item = (id) => `<http://www.wikidata.org/entity/Q${id}>`;
const table = (...rows) => ['?head', ...rows.map((cells) => cells.join('\t'))].join('\n');
const sight = (id, wikis, types, { lat = 10, lng = 20, ended = 0, closed = 0 } = {}) => [item(id), wikis, `"POINT(${lng} ${lat})"^^<wkt>`, `"${types}"`, ended, closed];
const read = (sights, { names = sights.map(([id]) => [id, `"The ${/Q\d+/.exec(id)[0]}"@en`]), titles = [], visits = [] } = {}) =>
  readSights({ sights: table(...sights), names: table(...names), titles: table(...titles), visits: table(...visits.map((id) => [`"Q${id}"`])) });
const ids = (sights) => sights.map(({ id }) => id);

test('the kinds people go to see are told from stations, towns and what is gone', () => {
  const kind = (id, label) => [item(id), `"${label}"@en`, 9];
  assert.deepEqual(sightKinds(table(kind(9, 'show cave'), kind(1, 'Balinese temple'), kind(2, 'railway station'), kind(3, 'former church building'),
    kind(4, 'art museum'), kind(5, 'village'), kind(6, 'château'), kind(7, 'street circuit'))), ['Q1', 'Q4', 'Q6', 'Q9']);
});

test('a place counts for what it is, and for half when the map does not mark it as one to visit', () => {
  const sights = read([sight(1, 20, 'church building'), sight(2, 15, 'beach'), sight(3, 12, 'church building'), sight(4, 3, 'church building')], { visits: [3] });
  assert.deepEqual(sights.map(({ id, weight }) => [id, weight]), [['Q2', 15], ['Q3', 12], ['Q1', 10]], 'and one hardly written about is left out');
});

test('a library, a station or something gone is no sight, unless the map sends visitors there', () => {
  const rows = [sight(1, 40, 'library|cultural property'), sight(2, 40, 'church building', { ended: 1 }), sight(3, 40, 'archaeological site|ancient city', { ended: 1 }),
    sight(4, 40, 'museum|organization'), sight(5, 40, 'museum', { closed: 1 }), sight(6, 40, 'beach|town'), sight(7, 40, 'archaeological site|human settlement'), sight(8, 40, 'cultural property|old town'),
    sight(9, 40, 'museum|proposed building or structure'), sight(10, 40, 'secularized monastery|architectural ensemble', { closed: 1 })];
  assert.deepEqual(ids(read(rows)), ['Q3', 'Q7', 'Q8', 'Q10']);
  assert.deepEqual(ids(read(rows, { visits: [1, 2, 4, 5, 6] })).sort(), ['Q1', 'Q10', 'Q2', 'Q3', 'Q4', 'Q7', 'Q8'], 'a closed museum stays closed, and a town is a town');
});

test('a place goes by a name that fits a list, in Swedish where there is one', () => {
  const names = [[item(1), '"piazza delle Erbe"@en'], [item(2), '"St. Peter\'s Basilica"@en'], [item(2), '"Peterskyrkan (Rom)"@sv'],
    [item(3), '"Basilica and Expiatory Church of the Holy Family"@en'], [item(3), '"Sagrada Família"@sv'], [item(4), '"Castell de Bellver"@mul'], [item(5), '"Namnlös"@de'], [item(6), '"La Quebrada, Mexico"@en']];
  const named = read([1, 2, 3, 4, 5, 6].map((id) => sight(id, 30 - id, 'museum')), { names });
  assert.deepEqual(named.map(({ en, sv }) => [en, sv]), [['Piazza delle Erbe', null], ["St. Peter's Basilica", 'Peterskyrkan'], ['Sagrada Família', null], ['Castell de Bellver', null], ['La Quebrada', null]]);
});

test('what an article is called goes before what the source calls the place', () => {
  const names = [[item(1), '"Pura Luhur"@en'], [item(2), '"Phra Borom Maha Ratcha Wang"@en'], [item(3), '"La Seu"@en']];
  const titles = [[item(1), '"Uluwatu Temple"@en'], [item(2), '"Grand Palace"@en'], [item(2), '"Stora palatset (Bangkok)"@sv'],
    [item(3), '"The Cathedral of Santa Maria of Palma and All That Belongs to It"@en']];
  const named = read([1, 2, 3].map((id) => sight(id, 30 - id, 'temple')), { names, titles });
  assert.deepEqual(named.map(({ en, sv }) => [en, sv]), [['Uluwatu Temple', null], ['Grand Palace', 'Stora palatset'], ['La Seu', null]]);
});

test('a point on Mars is not on the map, and two points are one place in any order', () => {
  const mars = [item(1), 20, `"${item(111)} Point(1 2)"^^<wkt>`, '"volcano"', 0, 0];
  const twice = [sight(2, 20, 'museum', { lat: 11 }), sight(2, 20, 'museum', { lat: 10 })];
  const first = read([mars, ...twice]);
  assert.deepEqual(first.map(({ id, lat }) => [id, lat]), [['Q2', 10]]);
  assert.deepEqual(read([...twice].reverse()), first);
});

test('a town keeps what lies near it, and not the beach that only repeats its name', () => {
  const near = [sight(1, 30, 'museum'), sight(2, 30, 'beach'), sight(3, 30, 'temple'), sight(4, 30, 'museum', { lat: 10.2 }), sight(5, 30, 'beach')];
  const names = [[item(1), '"Town Museum"@en'], [item(2), '"Pantai Kuta"@en'], [item(3), '"Kuta"@en'], [item(4), '"Far Away"@en'], [item(5), '"Long Beach"@en']];
  const kept = sightsNear([{ lat: 10, lng: 20, names: ['Kuta'] }], read(near, { names }));
  assert.deepEqual(kept.map(({ en }) => en), ['Long Beach', 'Town Museum']);
  const many = Array.from({ length: 40 }, (_, at) => sight(at + 1, 50 - at, 'museum'));
  assert.deepEqual(ids(sightsNear([{ lat: 10, lng: 20, names: ['Kuta'] }], read(many))), Array.from({ length: 10 }, (_, at) => `Q${at + 1}`));
});

const points = (count, { name = '', lat = 10, lng = 20 } = {}) => readPoints(table(...Array.from({ length: count }, (_, at) => [`<node/${at}>`, name && `"${name}"`, `"POINT(${lng + at * 0.003} ${lat})"^^<wkt>`])));
const shore = seaFinder(table(['', ''], ['100.0', '199.0']));
const map = (found, bySea = shore) => drawFinder(Object.fromEntries(['beach', 'surf', 'surfNamed', 'dive', 'ski', 'spring', 'wine', 'club', 'bar', 'pub'].map((kind) => [kind, found[kind] || []])), bySea);
const town = (population) => ({ lat: 10, lng: 20, population });

test('what the map has much of is counted against the size of the town', () => {
  const beach = points(4, { name: 'Long Beach' });
  assert.deepEqual(map({ beach, surf: points(4), dive: points(4), club: points(6), bar: points(8), pub: points(8) })(town(20000)), ['beach', 'surf', 'dive', 'night']);
  assert.deepEqual(map({ beach, surf: points(4), dive: points(4), club: points(6), bar: points(8), pub: points(8) })(town(2000000)), ['beach'], 'four dive shops make no capital a dive resort');
  assert.deepEqual(map({ ski: points(12), spring: points(3), wine: points(6) })(town(5000)), ['ski', 'spring', 'wine']);
  assert.deepEqual(map({ dive: points(4), surf: points(4) })(town(20000)), [], 'a dive shop far from any beach sells to travellers elsewhere');
  assert.deepEqual(map({ beach: points(4) })(town(9000000)), [], 'nor is a nameless bank of a river in a city a beach');
  assert.deepEqual(map({ ski: points(50), club: points(50) })(town(0)), [], 'nothing is said where the size is unknown');
});

test('a beach by the sea is one in any city, and by a river only where it is what there is', () => {
  const beach = points(2, { name: 'Town Beach' }), inland = () => false;
  assert.deepEqual(map({ beach })(town(900000)), ['beach']);
  assert.deepEqual(map({ beach }, inland)(town(900000)), []);
  assert.deepEqual(map({ beach, surf: points(4), dive: points(4) }, inland)(town(9000)), ['beach'], 'and a lake has no surf');
  assert.ok(shore({ lat: 10.15, lng: 19.85 }) && !shore({ lat: 10.35, lng: 20 }));
});

test('one surf school drawn four times is one, and a kite school is another sport', () => {
  const same = (name) => Array.from({ length: 4 }, () => ({ lat: 10, lng: 20, name }));
  const beach = points(2, { name: 'Long Beach' });
  assert.deepEqual(map({ beach, surfNamed: same('Wave Surf School') })(town(5000)), ['beach']);
  assert.deepEqual(map({ beach, surfNamed: points(4, { name: 'Kitesurf & Surf' }) })(town(5000)), ['beach']);
  assert.deepEqual(map({ beach, surfNamed: points(4, { name: 'Wave Surf School' }) })(town(5000)), ['beach', 'surf']);
});
