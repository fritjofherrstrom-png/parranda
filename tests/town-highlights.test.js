'use strict';

// The real registers; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { townsInArea } = require('../server/place-candidates/area-towns');
const { townHighlights } = require('../server/place-candidates/town-highlights');
const { haversineKm } = require('../server/candidates/area-intelligence');
const register = require('../config/travel-sights.json');
const { BALI } = require('./helpers/wide-area-map');

function toldIn(area, language = 'en') {
  const towns = townsInArea(area), told = townHighlights(towns, language);
  return Object.fromEntries(towns.map(({ name }, at) => [name, told[at]]));
}

test('Ubud and Kuta are told apart', () => {
  const bali = toldIn({ rings: BALI });
  assert.ok(bali.Ubud.sights.includes('Goa Gajah'));
  assert.ok(!bali.Ubud.draws.includes('beach'));
  assert.deepEqual(bali.Kuta.draws, ['beach', 'surf', 'night']);
});

test('a place is told once, at the town it lies nearest, and no town gets a long list', () => {
  for (const area of [{ rings: BALI }, { country: 'it' }, { country: 'th' }]) {
    const towns = townsInArea(area), places = [];
    townHighlights(towns, 'en').forEach(({ draws, sights }, at) => {
      assert.ok(draws.length + sights.length <= 4);
      for (const name of sights) {
        // Venice and Genoa each have a Doge's Palace, so the name is not enough.
        const place = register.sights.find(([own, lat, lng]) => own === name && haversineKm({ lat, lng }, towns[at]) <= register.near_km);
        assert.ok(place, name);
        places.push(place);
        const km = (town) => haversineKm({ lat: place[1], lng: place[2] }, town);
        assert.ok(towns.every((other) => km(other) >= km(towns[at])), name);
      }
    });
    assert.equal(new Set(places).size, places.length);
  }
});

test('a park and the statue in it are not told as two places', () => {
  const { sights } = toldIn({ rings: BALI }).Jimbaran;
  assert.ok(sights.includes('Uluwatu Temple'));
  assert.equal(sights.filter((name) => name.startsWith('Garuda Wisnu Kencana')).length, 1);
});

test('a Swedish reader gets the Swedish names', () => {
  assert.ok(toldIn({ country: 'it' }, 'sv').Rome.sights.includes('Peterskyrkan'));
  assert.ok(toldIn({ country: 'it' }, 'en').Rome.sights.includes("St. Peter's Basilica"));
});

test('a town nobody wrote about is offered without a word', () => {
  assert.deepEqual(townHighlights([{ name: 'Nowhere', lat: -48, lng: -123 }], 'en'), [{ draws: [], sights: [] }]);
  assert.deepEqual(townHighlights([], 'en'), []);
});
