import test from 'node:test';
import assert from 'node:assert/strict';
import { townOffer } from '../src/lib/town-offer.mjs';

const sv = (swedish) => swedish, en = (_, english) => english;

test('a town is told in one line: what there is much of, then the places by name', () => {
  const town = { draws: ['beach', 'night'], sights: ['Goa Gajah', 'Ubud Palace'] };
  assert.equal(townOffer(town, sv), 'Strand, nattliv, Goa Gajah, Ubud Palace');
  assert.equal(townOffer(town, en), 'Beach, nightlife, Goa Gajah, Ubud Palace');
  assert.equal(townOffer({ sights: ['Goa Gajah'] }, sv), 'Goa Gajah');
});

test('nothing known is nothing said, and an unknown word is left out', () => {
  assert.equal(townOffer({ draws: [], sights: [] }, sv), '');
  assert.equal(townOffer(undefined, sv), '');
  assert.equal(townOffer({ draws: ['toString', 'golf', 'ski'], sights: [null, ''] }, sv), 'Skidåkning');
});
