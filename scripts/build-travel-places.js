#!/usr/bin/env node
'use strict';

// Writes the places travellers write about: config/travel-towns.json, the towns
// Parranda offers when a reader names an area too wide to walk, and
// config/travel-areas.json, the names of such areas ("Bali", "Kreta",
// "Italien"), so that a search finds the island and not a farm called the same.
// config/travel-sights.json holds what there is to see at those towns
// (scripts/travel-sights.js).
//
//   node scripts/build-travel-places.js <geonames-cities1000.v1.json>
//
// How much a place is written about is the number of Wikivoyage editions with
// an article on it, read from Wikidata (CC0) together with its names and the
// number of its outline on OpenStreetMap. Where a town lies, and that it is a
// town and not a ruin, a park or a quarter, comes from the register that
// scripts/build-place-gazetteer.js builds from GeoNames (CC BY 4.0). Every
// outline is looked up on the map once, fifty at a time, since a number the map
// no longer has would send the reader of "Mallorca" to a town instead. Takes
// about four minutes.
const fs = require('node:fs');
const path = require('node:path');
const { fold } = require('../server/place-candidates/place-gazetteer');
const { NEAR_KM, readSources, sightsNear, drawFinder } = require('./travel-sights');

const ENDPOINT = 'https://qlever.dev/api/wikidata';
const MAP_ENDPOINT = 'https://nominatim.openstreetmap.org/';
const MAP_BATCH = 50;
const MAP_PAUSE_MS = 3000;
const LEAST_GUIDES = 2;
const LEAST_AREA_GUIDES = 3;
// A town written about in this many languages is known everywhere, and more say
// little: Melilla has more than Madrid. Among those the larger goes first.
const KNOWN_EVERYWHERE = 15;
const SAME_TOWN_KM = 10;
// The source's own GeoNames id may name the municipality's middle.
const SAME_ID_KM = 30;
const QUERY = `
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX schema: <http://schema.org/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?item ?guides ?en ?sv ?coord (GROUP_CONCAT(DISTINCT ?cc; separator="|") AS ?countries)
  (GROUP_CONCAT(DISTINCT ?gn; separator="|") AS ?geonames) (GROUP_CONCAT(DISTINCT ?osm; separator="|") AS ?relations)
  (GROUP_CONCAT(DISTINCT ?type; separator="|") AS ?types) WHERE {
  { SELECT ?item (COUNT(DISTINCT ?site) AS ?guides) WHERE {
      ?article schema:about ?item ; schema:isPartOf ?site . ?site wikibase:wikiGroup "wikivoyage" . } GROUP BY ?item }
  FILTER(?guides >= ${LEAST_GUIDES})
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17/wdt:P297 ?cc } OPTIONAL { ?item wdt:P1566 ?gn } OPTIONAL { ?item wdt:P402 ?osm }
  OPTIONAL { ?item wdt:P31/rdfs:label ?type FILTER(LANG(?type)="en") }
  OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en)="en") } OPTIONAL { ?item rdfs:label ?sv FILTER(LANG(?sv)="sv") }
} GROUP BY ?item ?guides ?en ?sv ?coord`;

const words = (value) => fold(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const text = (cell) => (cell || '').replace(/@[\w-]+$/, '').replace(/^"|"$/g, '');

function countryName(code, language) {
  try { return new Intl.DisplayNames([language], { type: 'region', fallback: 'none' }).of(code)?.replace(/ SAR\b.*$/, '') || null; } catch { return null; }
}

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  return Math.hypot(x, (b.lat - a.lat) * rad) * 6371;
}

// "Tromsø Municipality" and "Kelurahan Legian" are offices, and "Naxos Island"
// is more than its town. Kept where the register calls the town just that.
function townName(label, registered = null) {
  const name = String(label || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  const wider = /(?:^(?:province|municipality|metropolitan city|emirate|canton|kelurahan|desa|kecamatan|isles? of|county)\s)|(?:\s(?:municipality|regency|county|department|district|province|metropolitan area|islands?|kommun|län)$)|öarna$/i;
  return name && (!wider.test(name) || words(name) === words(registered || '')) ? name : null;
}

/**
 * One entry for each item; a place with two points comes as two rows. The
 * source answers in a new order every time, so nothing here may depend on it.
 */
function readItems(tsv) {
  const items = new Map();
  for (const line of String(tsv).split('\n').slice(1)) {
    const [uri, guides, en, sv, coord, countries, geonames, relations, types] = line.split('\t');
    const point = /POINT\(([-\d.]+) ([-\d.]+)\)/.exec(coord || '');
    if (!point) continue;
    const at = { lng: Number(point[1]), lat: Number(point[2]) };
    if (items.has(uri)) { items.get(uri).points.push(at); continue; }
    const list = (cell) => text(cell).split('|').filter(Boolean);
    items.set(uri, { points: [at], id: /Q\d+/.exec(uri)?.[0] || null, guides: Number(guides), en: text(en), sv: text(sv),
      countries: new Set(list(countries)), ids: new Set(list(geonames).map(Number)), relations: list(relations).sort((a, b) => a - b), types: list(types) });
  }
  const number = ({ id }) => Number(String(id).slice(1));
  return [...items.values()].map((item) => ({ ...item, points: item.points.sort((a, b) => a.lat - b.lat || a.lng - b.lng) }))
    .sort((a, b) => b.guides - a.guides || number(a) - number(b));
}

// The source says what a place is in hundreds of national terms ("federal
// subject of Russia", "ceremonial county of England"). These words sort them;
// a place that is also a town, a park or a lake is no area to choose a town in.
const ISLAND = /\b(?:island|archipelago|atoll|isle)s?\b(?! country)/i;
const COUNTRY = /\b(?:sovereign state|(?<!historical )country(?! subdivision)|dependent territory)\b/i;
const REGION = /\b(?:state|province|region|county|department|prefecture|oblast|krai|canton|voivodeship|republic|governorate|emirate|peninsula|territory|federal subject|autonomous community|autonomous city|collectivity|first-level administrative division|traditional geographic division)s?\b/i;
const NOT_AN_AREA = /\b(?:city|cities|town|municipality|commune|comune|village|settlement|populated place|borough|capital|seat|neighbou?rhood|quarter|park|reserve|protected area|airport|aerodrome|lake|river|mountain|metropolis|megacity|parish|port|station|former|extinct|ghost|organization|university|desert|wine)\b/i;
function areaKind(types) {
  if (types.some((type) => /^(?:sovereign state|country)$/i.test(type))) return 'country';
  if (types.some((type) => ISLAND.test(type))) return 'island';
  const known = types.filter((type) => !NOT_AN_AREA.test(type));
  if (known.some((type) => COUNTRY.test(type))) return 'country';
  return known.length === types.length && known.some((type) => REGION.test(type)) ? 'region' : null;
}

/**
 * The countries with a code of their own, which go by their everyday name
 * ("China") and whose towns the register knows by that code. Scotland shares
 * its code with the country it lies in: it is a `nation`.
 */
function wholeCountries(items, register) {
  const plain = (name) => words(String(name).replace(/&/g, ' and '));
  const named = new Map(register.countries.map((code) => [plain(countryName(code, 'en') || ''), code]));
  const whole = new Map(), taken = new Set();
  const countries = items.filter((item) => areaKind(item.types) === 'country');
  const take = (item, code) => {
    if (!code || taken.has(code) || whole.has(item)) return;
    whole.set(item, code);
    // Hong Kong the city is found under Hong Kong's code, not China's.
    item.countries.add(code);
    taken.add(code);
  };
  for (const item of countries) take(item, named.get(plain(item.en)));
  for (const item of countries) if (item.types.some((type) => /^sovereign state$/i.test(type)) && item.countries.size === 1) take(item, register.countries.find((code) => item.countries.has(code)));
  return whole;
}

/** The areas to find by name: with an outline to read, and no town of the same name at the same spot. */
function areasOf(items, register) {
  const find = townFinder(register), areas = new Map(), whole = wholeCountries(items, register);
  const countryNames = new Set([...whole.values()].map((code) => words(countryName(code, 'en'))));
  for (const item of items) {
    const own = whole.get(item), kind = own ? 'country' : areaKind(item.types);
    const outlines = item.relations.filter((id) => /^[1-9]\d{0,11}$/.test(id)).map(Number), [relation] = outlines;
    const within = [...item.countries].filter((code) => register.countries.includes(code));
    // Borneo and Crimea are named without a country: more than one is given for each.
    const country = own || (within.length === 1 ? within[0] : null);
    // A province and its historic namesake can share one outline; the name more is written under stands.
    if (item.guides < LEAST_AREA_GUIDES || !kind || !item.en || !relation || areas.has(relation)) continue;
    if (kind !== 'country' && find(item) !== null) continue;
    // The island of Ireland beside the country Ireland would be the same answer twice.
    if (!own && !country && countryNames.has(words(item.en))) continue;
    const en = own && countryName(own, 'en') || item.en, sv = own && countryName(own, 'sv') || item.sv;
    areas.set(relation, { id: item.id, en, sv: sv && words(sv) !== words(en) ? sv : null, kind: kind === 'country' && !own ? 'nation' : kind, country,
      lat: Number(item.points[0].lat.toFixed(3)), lng: Number(item.points[0].lng.toFixed(3)), guides: item.guides, relation, outlines,
      placed: own || item.countries.size > 0 || kind === 'country' });
  }
  return [...areas.values()];
}

/**
 * The areas whose outline the map has. One it lacks is searched for by name, and
 * taken when the map itself says it is the same item, else when it is an area of
 * just that name around the same point.
 * `lookup(numbers)` gives the map's rows, `search(area)` its rows for a name.
 */
const covers = ([south, north, west, east], { lat, lng }) => lat >= south && lat <= north && lng >= west && lng <= east;
function sameArea(area, rows) {
  const outlined = rows.filter((row) => row.osm_type === 'relation' && ['boundary', 'place'].includes(row.category));
  return outlined.find((row) => row.extratags?.wikidata === area.id) ||
    outlined.find((row) => words(row.name) === words(area.en) && covers((row.boundingbox || []).map(Number), area));
}
async function onTheMap(areas, { lookup, search }) {
  // An airport on an island of its own is still an airport.
  const isArea = (row) => ['boundary', 'place', 'natural'].includes(row?.category);
  const kept = [], rows = new Map(), numbers = [...new Set(areas.flatMap(({ outlines }) => outlines))];
  for (let at = 0; at < numbers.length; at += MAP_BATCH) {
    for (const row of await lookup(numbers.slice(at, at + MAP_BATCH))) rows.set(row.osm_id, row);
  }
  for (const area of areas) {
    const held = area.outlines.map((id) => rows.get(id)).filter(Boolean);
    const row = held.find(isArea) || (held.length ? null : sameArea(area, await search(area)));
    if (!isArea(row)) continue;
    // The source gives no country at all for the provinces of the Netherlands.
    kept.push({ ...area, relation: row.osm_id, country: area.placed ? area.country : row.address?.country_code?.toUpperCase() || null });
  }
  return kept;
}

function mapReader() {
  let last = 0;
  const read = async (path, parameters) => {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, last + MAP_PAUSE_MS - Date.now())));
    const response = await fetch(`${MAP_ENDPOINT}${path}?${new URLSearchParams({ format: 'jsonv2', ...parameters })}`,
      { headers: { 'User-Agent': 'ParrandaBot/1.0' }, signal: AbortSignal.timeout(30000) });
    last = Date.now();
    if (!response.ok) throw new Error(`The map: HTTP ${response.status}`);
    return response.json();
  };
  return {
    lookup: (relations) => read('lookup', { addressdetails: '1', osm_ids: relations.map((id) => `R${id}`).join(',') }),
    search: ({ en, country }) => read('search', { q: en, extratags: '1', addressdetails: '1', limit: '20', ...(country ? { countrycodes: country.toLowerCase() } : {}) }),
  };
}

/** The register's town for an item: its own id, else its name close by in the same country. */
function townFinder(register) {
  const names = new Map(), cells = new Map(), byId = new Map(register.ids.map((id, row) => [id, row]));
  register.keys.split('\n').forEach((key, at) => {
    const row = register.key_rows[at] < 0 ? -register.key_rows[at] - 1 : register.key_rows[at];
    if (!names.has(row)) names.set(row, new Set());
    names.get(row).add(words(key));
  });
  const isTown = (row) => register.codes[register.code[row]] !== 'PPLX';
  const point = (row) => ({ lat: register.lat[row], lng: register.lng[row] });
  const cell = (lat, lng) => `${Math.floor(lat * 5)},${Math.floor(lng * 5)}`;
  for (let row = 0; row < register.count; row++) {
    if (!isTown(row)) continue;
    const key = cell(register.lat[row], register.lng[row]);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(row);
  }
  // An island can be placed both in its middle and in its town: either will do.
  const kmTo = (item, row) => Math.min(...item.points.map((at) => distanceKm(at, point(row))));
  return (item) => {
    for (const id of [...item.ids].sort((a, b) => a - b)) {
      const row = byId.get(id);
      if (row !== undefined && isTown(row) && kmTo(item, row) <= SAME_ID_KM) return row;
    }
    const wanted = new Set([item.en, item.sv, townName(item.en), townName(item.sv)].filter(Boolean).map(words));
    let best = null;
    for (const { lat, lng } of item.points) for (let north = -1; north <= 1; north++) for (let east = -1; east <= 1; east++) {
      for (const row of cells.get(cell(lat + north / 5, lng + east / 5)) || []) {
        if (item.countries.size && !item.countries.has(register.countries[register.country[row]])) continue;
        const km = kmTo(item, row);
        if (km > SAME_TOWN_KM || best && km >= best.km || ![...wanted].some((name) => names.get(row).has(name))) continue;
        best = { row, km };
      }
    }
    return best ? best.row : null;
  };
}

/** `drawsOf(town)` says what the map has much of there, in a few words. */
function townsOf(items, register, drawsOf = () => []) {
  const find = townFinder(register), found = new Map();
  for (const item of items) {
    const row = find(item);
    if (row === null) continue;
    const held = found.get(row) || { guides: 0, en: null, sv: null };
    const en = townName(item.en, register.names[row]), sv = townName(item.sv, register.names[row]), better = item.guides > held.guides;
    // The same town can come as the town, its municipality and its island.
    found.set(row, { guides: Math.max(held.guides, item.guides),
      en: (better && en) || held.en || en, sv: (better && sv) || held.sv || sv });
  }
  const byCountry = {};
  const rank = ({ guides }) => Math.min(guides, KNOWN_EVERYWHERE);
  const order = [...found].sort(([a, one], [b, two]) => rank(two) - rank(one) || register.population[b] - register.population[a] || register.ids[a] - register.ids[b]);
  for (const [row, { guides, en, sv }] of order) {
    const name = en || register.names[row];
    // A Swedish name only where Swedish has one of its own: Florens, Köpenhamn.
    const own = sv && words(sv) !== words(name) && !` ${words(sv)} `.includes(` ${words(name)} `) ? sv : null;
    const lat = Number(register.lat[row].toFixed(4)), lng = Number(register.lng[row].toFixed(4));
    const draws = drawsOf({ lat, lng, population: register.population[row] }).join(' ');
    (byCountry[register.countries[register.country[row]]] ||= []).push([name, lat, lng, guides, ...(own || draws ? [own] : []), ...(draws ? [draws] : [])]);
  }
  return Object.fromEntries(Object.entries(byCountry).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const sightRow = ({ en, lat, lng, weight, sv }) => [en, Number(lat.toFixed(4)), Number(lng.toFixed(4)), Math.round(weight), ...(sv ? [sv] : [])];
const areaRow = ({ en, kind, country, lat, lng, guides, relation, sv }) => [en, kind, country, lat, lng, guides, relation, ...(sv ? [sv] : [])];

function write(name, body) {
  const out = path.join(__dirname, '..', 'config', name);
  fs.writeFileSync(out, body);
  return `${(fs.statSync(out).size / 1e3).toFixed(0)} kB`;
}

async function readSource() {
  const response = await fetch(ENDPOINT, { method: 'POST', body: new URLSearchParams({ query: QUERY }),
    headers: { 'User-Agent': 'ParrandaBot/1.0', Accept: 'text/tab-separated-values' }, signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Wikidata: HTTP ${response.status}`);
  return response.text();
}

async function main() {
  const register = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const items = readItems(await readSource()), named = areasOf(items, register);
  const [areas, sources] = await Promise.all([onTheMap(named, mapReader()), readSources()]);
  const towns = townsOf(items, register, drawFinder(sources.points, sources.bySea));
  const sights = sightsNear(Object.values(towns).flat().map(([name, lat, lng, , sv]) => ({ lat, lng, names: [name, sv].filter(Boolean) })), sources.sights);
  console.log(save({ towns, areas, sights }, register));
}

function save({ towns, areas, sights }, register) {
  const rows = Object.values(towns).flat(), count = rows.length, drawn = rows.filter(([, , , , , draws]) => draws).length;
  if (count < 10000 || areas.length < 500 || sights.length < 10000 || drawn < 1000) {
    throw new Error(`Only ${count} towns (${drawn} with something the map has much of), ${areas.length} areas and ${sights.length} sights; refusing to replace the files.`);
  }
  const wikidata = { name: 'Wikidata', license: 'CC0-1.0', url: 'https://www.wikidata.org/', built_at: new Date().toISOString().slice(0, 10) };
  const geonames = { name: 'GeoNames', license: 'CC-BY-4.0', url: 'https://www.geonames.org/', built_at: register.source.built_at.slice(0, 10) };
  const map = { name: 'OpenStreetMap', license: 'ODbL-1.0', url: 'https://www.openstreetmap.org/copyright', built_at: wikidata.built_at };
  const lines = Object.entries(towns).map(([country, rows]) => `    ${JSON.stringify(country)}: ${JSON.stringify(rows)}`);
  const townSize = write('travel-towns.json', `{\n  "source": ${JSON.stringify({ places: geonames, guides: wikidata, draws: map })},\n  "known_everywhere": ${KNOWN_EVERYWHERE},\n  "columns": ["name", "lat", "lng", "guides", "name_sv", "draws"],\n  "towns": {\n${lines.join(',\n')}\n  }\n}\n`);
  const areaSize = write('travel-areas.json', `{\n  "source": ${JSON.stringify({ areas: wikidata })},\n  "columns": ["name", "kind", "country", "lat", "lng", "guides", "osm_relation", "name_sv"],\n  "areas": [\n${areas.map((area) => `    ${JSON.stringify(areaRow(area))}`).join(',\n')}\n  ]\n}\n`);
  const sightSize = write('travel-sights.json', `{\n  "source": ${JSON.stringify({ sights: wikidata, to_visit: map })},\n  "near_km": ${NEAR_KM},\n  "columns": ["name", "lat", "lng", "weight", "name_sv"],\n  "sights": [\n${sights.map((sight) => `    ${JSON.stringify(sightRow(sight))}`).join(',\n')}\n  ]\n}\n`);
  return `${count} towns in ${Object.keys(towns).length} countries (${townSize}), ${areas.length} areas (${areaSize}), ${sights.length} sights (${sightSize})`;
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });

module.exports = { readSource, readItems, townsOf, areasOf, townName, onTheMap, save };
