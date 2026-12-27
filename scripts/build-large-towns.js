#!/usr/bin/env node
'use strict';

// Writes config/large-towns.json: the world's towns of 100,000 people and more,
// which tell the events engine that a house or a listing is somewhere else.
//
//   node scripts/build-large-towns.js <geonames-cities1000.v1.json>
//
// The input is the register that scripts/build-place-gazetteer.js builds from
// GeoNames (CC BY 4.0, https://www.geonames.org/).
const fs = require('node:fs');
const path = require('node:path');

const LARGE = 100_000;
// What a town calls itself, where the register has its English name.
const AT_HOME = { Vienna: 'Wien', Munich: 'München', Nuremberg: 'Nürnberg', Cologne: 'Köln', Copenhagen: 'København', Lisbon: 'Lisboa', Rome: 'Roma', Milan: 'Milano', Turin: 'Torino', Florence: 'Firenze', Venice: 'Venezia', Naples: 'Napoli', Genoa: 'Genova', Prague: 'Praha', Warsaw: 'Warszawa', Brussels: 'Bruxelles', Geneva: 'Genève', Athens: 'Athina', Seville: 'Sevilla', Belgrade: 'Beograd', Bucharest: 'București', 'The Hague': 'Den Haag', Gothenburg: 'Göteborg', Helsinki: 'Helsingfors' };

function rowsOf(data) {
  const byCountry = {};
  for (const [at, name] of data.names.entries()) {
    // PPLX is a part of a town.
    if (data.population[at] < LARGE || data.codes[data.code[at]] === 'PPLX') continue;
    const country = data.countries[data.country[at]];
    (byCountry[country] ||= []).push([name, Number(data.lat[at].toFixed(1)), Number(data.lng[at].toFixed(1)), ...(AT_HOME[name] ? [AT_HOME[name]] : [])]);
  }
  return Object.fromEntries(Object.entries(byCountry).sort().map(([country, rows]) => [country, rows.sort((a, b) => a[0].localeCompare(b[0], 'en'))]));
}

if (require.main === module) {
  const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const towns = rowsOf(data);
  const source = { name: 'GeoNames', license: 'CC-BY-4.0', url: 'https://www.geonames.org/', built_at: data.source.built_at.slice(0, 10) };
  const lines = Object.entries(towns).map(([country, rows]) => `    ${JSON.stringify(country)}: ${JSON.stringify(rows)}`);
  fs.writeFileSync(path.join(__dirname, '..', 'config', 'large-towns.json'), `{\n  "source": ${JSON.stringify(source)},\n  "towns": {\n${lines.join(',\n')}\n  }\n}\n`);
}

module.exports = { rowsOf };
