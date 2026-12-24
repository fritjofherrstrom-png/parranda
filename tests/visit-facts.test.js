'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapOsmElement } = require('../server/place-candidates/open-data-loader');
const { mapOvertureRow } = require('../server/place-candidates/overture-source');
const { normalizeVisitFacts, foodNeedRank } = require('../server/place-candidates/visit-facts');
const { resolveCandidateIdentity } = require('../server/candidates/entity-resolution');
const { compose, record, rows } = require('./helpers/day-composition-fixtures');

const osm = (id, tags) => mapOsmElement({ type: 'node', id, lat: 55.6, lon: 13, tags: { name: 'Fixture Bistro', amenity: 'restaurant', ...tags } });
const fact = (value, source = 'osm') => ({ value, source });

test('OpenStreetMap facts are kept with their source, and only values in the vocabulary', () => {
  assert.deepEqual(osm(1, { wheelchair: 'limited', 'toilets:wheelchair': 'yes', fee: 'no', reservation: 'required',
    'diet:vegetarian': 'yes', 'diet:vegan': 'only', 'diet:gluten_free': 'no' }).visit_facts, {
    wheelchair: fact('limited'), wheelchair_toilet: fact('yes'), fee: fact('no'), reservation: fact('required'),
    vegetarian: fact('yes'), vegan: fact('only'), gluten_free: fact('no'),
  });
  // Anything else is unknown: a designated ramp, a fee in words, "yes" to a booking.
  assert.equal(osm(2, { wheelchair: 'designated', 'toilets:wheelchair': 'no', fee: '5 EUR', reservation: 'yes', 'diet:vegan': 'limited' }).visit_facts, undefined);
  assert.equal(osm(3, {}).visit_facts, undefined);
});

test('Overture’s diet restaurants state the diet; other kitchens state none', () => {
  const row = category => mapOvertureRow({ id: '11111111-1111-4111-8111-111111111111', name: 'Fixture', category,
    category_hierarchy: ['food_and_drink', 'restaurant', category], operating_status: 'open',
    licenses: ['CDLA-Permissive-2.0'], lat: 55.6, lng: 13, confidence: 0.95 });
  for (const diet of ['vegan', 'vegetarian', 'halal', 'kosher', 'gluten_free']) {
    const mapped = row(`${diet}_restaurant`);
    assert.ok(mapped, diet);
    assert.deepEqual(mapped.visit_facts, { [diet]: fact('yes', 'overture') });
  }
  const other = row('italian_restaurant');
  assert.ok(other);
  assert.equal(other.visit_facts, undefined);
});

test('the object is closed: unknown fields, values and address-like sources are dropped', () => {
  assert.deepEqual(normalizeVisitFacts({ wheelchair: fact('yes'), fee: fact('maybe'), wifi: fact('yes'),
    reservation: fact('required', 'https://example.test/x'), price: { value: '$$' } }), { wheelchair: fact('yes') });
  for (const nothing of [null, [], 'yes', {}, { wheelchair: 'yes' }]) assert.equal(normalizeVisitFacts(nothing), null);
});

test('two sources for one place: silence is filled, a contradiction says nothing, also after a third source', () => {
  const place = (id, visitFacts, extra = {}) => ({ id, label: 'Fixture Bistro', type: 'restaurant', lat: 55.6, lng: 13,
    candidate_origin: 'external_open', provider_id: id, source_family: id, source: { label: id }, trust: { freshness: 'fresh' }, visit_facts: visitFacts, ...extra });
  const merged = list => { const { candidates } = resolveCandidateIdentity(list); assert.equal(candidates.length, 1); return candidates[0]; };
  const a = place('a', { wheelchair: fact('yes'), vegan: fact('only'), fee: fact('no') });
  const b = place('b', { wheelchair: fact('no', 'b'), vegan: fact('yes', 'b'), reservation: fact('required', 'b') });
  const c = place('c', { wheelchair: fact('yes', 'c') });
  const two = merged([a, b]);
  assert.deepEqual(two.visit_facts, { fee: fact('no'), reservation: fact('required', 'b'), vegan: fact('yes', 'b') });
  assert.ok(two.reconciliation.conflicts.some(entry => entry.field === 'visit_facts.wheelchair'));
  for (const order of [[a, b, c], [c, b, a], [b, a, c], [a, c, b]]) assert.equal(merged(order).visit_facts.wheelchair, undefined);
  // The price follows the price decision entity resolution already makes.
  const priced = (id, level) => place(id, { price: fact(level, id) }, { source_price_level: level });
  assert.deepEqual(merged([place('a', null), priced('b', '$$')]).visit_facts, { price: fact('$$', 'b') });
  assert.equal(merged([priced('a', '$'), priced('b', '$$$')]).visit_facts, null);
});

const FACTS = { wheelchair: fact('limited'), reservation: fact('required'), vegetarian: fact('yes') };
const edit = (candidate_id, retained, extra = {}) => ({ version: 1, action: 'replace', candidate_id,
  retained_candidate_ids: retained, target_stop_count: retained.length + 1, slot_index: 0,
  replacement_preference: 'food', removed_candidate_ids: [candidate_id], ...extra });

test('every stop of a composed day, and of an edited one, still carries what its source stated', async () => {
  const stated = (prefix, type) => rows(prefix, type, 5).map(row => ({ ...row, visit_facts: FACTS }));
  const records = [...stated('table', 'restaurant'), ...stated('museum', 'museum')];
  const day = await compose(records, ['food', 'culture']);
  assert.ok(day.stops.length >= 4);
  for (const stop of day.stops) assert.deepEqual(stop.visit_facts, FACTS, stop.id);
  const meal = day.stops.find(stop => stop.type === 'restaurant');
  const kept = day.stops.filter(stop => stop !== meal).map(stop => stop.id);
  const edited = await compose(records, ['food', 'culture'], { dayEdit: edit(meal.id, kept) });
  assert.equal(edited.experiment.day_edit.status, 'applied');
  for (const stop of edited.stops) assert.deepEqual(stop.visit_facts, FACTS, stop.id);
});

test('the price level a food place’s source gives reaches the stop, with the source', async () => {
  const priced = rows('table', 'restaurant', 5).map(row => ({ ...row, source_price_level: '$$',
    sources: [{ ...row.sources[0], label: 'Fixture Guide' }, row.sources[1]] }));
  const day = await compose([...priced, ...rows('museum', 'museum', 5).map(row => ({ ...row, source_price_level: '$$' }))], ['food', 'culture']);
  const facts = type => day.stops.filter(stop => stop.type === type).map(stop => stop.visit_facts);
  assert.ok(facts('restaurant').length && facts('museum').length);
  for (const value of facts('restaurant')) assert.deepEqual(value, { price: fact('$$', 'Fixture Guide') });
  for (const value of facts('museum')) assert.equal(value, undefined);
});

// Six better documented tables, and one farther off that states what the reader eats.
const supply = (veganFacts = { vegan: fact('yes') }) => [
  ...rows('table', 'restaurant', 6).map(row => ({ ...row, opening_hours: 'Mo-Su 10:00-22:00' })),
  record('stated', 'restaurant', 30, { visit_facts: veganFacts }),
  ...rows('museum', 'museum', 5),
];
const ids = output => output.stops.map(stop => stop.id);
const mealIds = output => output.stops.filter(stop => stop.type === 'restaurant').map(stop => stop.id);

test('a food need leads the meal to a table that states it, and changes nothing else', async () => {
  const plain = await compose(supply(), ['food', 'culture'], { dayRhythm: 'balanced' });
  assert.ok(mealIds(plain).length > 0 && !mealIds(plain).includes('stated'), 'without the need the nearer tables win');
  for (const need of ['vegan', 'vegetarian']) {
    const asked = await compose(supply(), ['food', 'culture'], { dayRhythm: 'balanced', foodNeeds: [need] });
    assert.ok(mealIds(asked).includes('stated'), need);
    assert.equal(asked.stops.length, plain.stops.length);
    assert.equal(mealIds(asked).length, mealIds(plain).length, 'never a meal more or less');
    assert.deepEqual(asked.experiment.food_needs, [need]);
  }
  assert.equal(plain.experiment.food_needs, undefined);
});

test('one source is enough to be asked first, also where more interests share the day', async () => {
  const records = [...supply().map(row => (row.id === 'stated' ? { ...row, sources: row.sources.slice(0, 1) } : row)), ...rows('cafe', 'cafe', 4)];
  const day = await compose(records, ['food', 'fika', 'culture'], { dayRhythm: 'balanced', foodNeeds: ['vegan'] });
  assert.ok(mealIds(day).includes('stated'));
});

test('the set of stops takes the table that states the need, for as many meals as it had', () => {
  const { selectBalancedDay } = require('../server/planner/day-composition-policy');
  const item = (id, kind, role, intent, extra) => ({ score: 5, item: { id, kind, type: kind, lat: 55.6, lng: 13, routeRoles: [role], coveredPreferences: [intent], ...extra } });
  const near = item('near', 'restaurant', 'food_anchor', 'food', { foodNeedRank: 1, tableRank: 0, reservoirSpine: true });
  const museum = item('museum', 'museum', 'culture_anchor', 'culture');
  const choose = rank => selectBalancedDay({ rankedCandidates: [near, museum, item('stated', 'restaurant', 'food_anchor', 'food', { foodNeedRank: rank })],
    selected: [near.item, museum.item], preferences: ['food', 'culture'] }).map(({ id }) => id).sort();
  assert.deepEqual(choose(1), ['museum', 'near']);
  assert.deepEqual(choose(0), ['museum', 'stated']);
});

test('when no table states the need the day is the same day, and a table that says no comes last', async () => {
  const records = supply(null);
  const plain = await compose(records, ['food', 'culture'], { dayRhythm: 'balanced' });
  const asked = await compose(records, ['food', 'culture'], { dayRhythm: 'balanced', foodNeeds: ['kosher'] });
  assert.deepEqual(ids(asked), ids(plain));
  const first = mealIds(plain)[0];
  const denied = await compose(records.map(row => (row.id === first ? { ...row, visit_facts: { kosher: fact('no') } } : row)),
    ['food', 'culture'], { dayRhythm: 'balanced', foodNeeds: ['kosher'] });
  assert.equal(mealIds(denied).length, mealIds(plain).length);
  assert.ok(!mealIds(denied).includes(first));
});

test('a kept table stays although another states the need, and a day without a food pick gains no meal', async () => {
  const kept = await compose(supply(), ['food', 'culture'], { dayRhythm: 'balanced', foodNeeds: ['vegan'], pinnedStopIds: ['table-3'] });
  assert.ok(ids(kept).includes('table-3'));
  const before = await compose(supply(), ['culture'], { dayRhythm: 'balanced' });
  const after = await compose(supply(), ['culture'], { dayRhythm: 'balanced', foodNeeds: ['vegan'] });
  assert.equal(mealIds(after).length, mealIds(before).length);
  assert.equal(after.stops.length, before.stops.length);
});

test('a replacement for a meal is the table that states the need', async () => {
  const retained = ['museum-0', 'museum-1'];
  const replaced = async options => (await compose(supply(), ['food', 'culture'], { dayEdit: edit('table-0', retained), ...options }))
    .stops.find(stop => !retained.includes(stop.id))?.id;
  assert.notEqual(await replaced({}), 'stated');
  assert.equal(await replaced({ foodNeeds: ['vegan'] }), 'stated');
});

test('a table that states the need does not pull the meal out of the walking day', async () => {
  // About 11 km away: outside any walking reach.
  const far = [...supply(null).filter(row => row.id !== 'stated'), { ...record('far', 'restaurant', 0, { visit_facts: { vegan: fact('yes') } }), lat: 55.7 }];
  const day = await compose(far, ['food', 'culture'], { dayRhythm: 'balanced', foodNeeds: ['vegan'] });
  assert.ok(mealIds(day).length > 0 && !mealIds(day).includes('far'));
});

test("a table that says no to one need comes after every table that says nothing", () => {
  const needs = ["vegetarian", "gluten_free"];
  const mixed = foodNeedRank({ vegetarian: fact("yes"), gluten_free: fact("no") }, needs);
  assert.ok(mixed > foodNeedRank({}, needs));
  assert.ok(foodNeedRank({ vegetarian: fact("no"), gluten_free: fact("no") }, needs) > mixed);
  assert.equal(foodNeedRank({ vegetarian: fact("yes"), gluten_free: fact("yes") }, needs), 0);
});
