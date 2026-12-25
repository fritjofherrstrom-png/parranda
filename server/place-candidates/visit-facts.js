'use strict';

/**
 * Practical facts a source states about one place, each with the source that
 * said it: `{ wheelchair: { value: 'limited', source: 'osm' } }`.
 *
 * One closed object, so every projection carries all of it or none. A value
 * outside the vocabulary is unknown, and unknown is left out: nothing here is
 * read from a name, a type or a silence. `no` for a diet is kept so that two
 * sources can disagree, and so that a table which says it has none is not
 * offered to someone who asked for it.
 */
const { FOOD_NEED_KEYS, foodNeedAnswer } = require('../../shared/food-needs.mjs');
const { normalizeSourcePriceLevel } = require('./place-details');

const DIET_VALUES = Object.freeze(['yes', 'only', 'no']);
const VISIT_FACT_VALUES = Object.freeze({
  wheelchair: Object.freeze(['yes', 'limited', 'no']),
  wheelchair_toilet: Object.freeze(['yes']),
  fee: Object.freeze(['yes', 'no']),
  reservation: Object.freeze(['required', 'recommended']),
  price: Object.freeze(['$', '$$', '$$$', '$$$$']),
  ...Object.fromEntries(FOOD_NEED_KEYS.map(key => [key, DIET_VALUES])),
});
const FOOD_PLACE_TYPES = new Set(['restaurant', 'street-food', 'cafe', 'bar']);

// A source is a plain name ("osm", "Visit Sweden"), never an address.
const sourceName = value => typeof value === 'string' && value.trim() && value.trim().length <= 80 &&
  !/[\u0000-\u001f\u007f]|^[a-z][a-z0-9+.-]*:|\/\//i.test(value.trim()) ? value.trim() : null;

function normalizeVisitFacts(facts) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return null;
  const out = {};
  for (const [key, values] of Object.entries(VISIT_FACT_VALUES)) {
    const fact = Object.hasOwn(facts, key) ? facts[key] : null;
    const source = sourceName(fact?.source);
    if (source && values.includes(fact.value)) out[key] = { value: fact.value, source };
  }
  return Object.keys(out).length ? out : null;
}

const stated = (values, source) => normalizeVisitFacts(Object.fromEntries(Object.entries(values)
  .map(([key, value]) => [key, { value: String(value ?? '').trim().toLowerCase(), source }])));

/** OpenStreetMap's own tags. */
const osmVisitFacts = tags => stated({
  wheelchair: tags?.wheelchair,
  wheelchair_toilet: tags?.['toilets:wheelchair'],
  fee: tags?.fee,
  reservation: tags?.reservation,
  ...Object.fromEntries(FOOD_NEED_KEYS.map(key => [key, tags?.[`diet:${key}`]])),
}, 'osm');

/** Overture's primary category says it for five kinds of restaurant. */
const OVERTURE_DIETS = new Map(FOOD_NEED_KEYS.map(key => [`${key}_restaurant`, key]));
const overtureVisitFacts = category => OVERTURE_DIETS.has(category)
  ? stated({ [OVERTURE_DIETS.get(category)]: 'yes' }, 'overture') : null;

/** The facts plus the price level the same source gives a place to eat or drink. */
function withSourcePrice(facts, { type, priceLevel, source }) {
  const price = FOOD_PLACE_TYPES.has(type) ? normalizeSourcePriceLevel(priceLevel) : null;
  return normalizeVisitFacts({ ...facts, ...(price ? { price: { value: price, source } } : {}) });
}

/**
 * One place, two sources. A field either of them states is kept with its
 * source; a field they state differently says nothing, also when a third
 * source repeats one of the answers (`disputed`). "Only vegan" and "has vegan"
 * agree that there is vegan food, so the weaker claim stands. The price is
 * not decided here: entity resolution already owns that disagreement.
 */
function mergeVisitFacts(left, right, disputed = new Set()) {
  const a = normalizeVisitFacts(left) || {}, b = normalizeVisitFacts(right) || {};
  const facts = {}, conflicts = [];
  for (const key of Object.keys(VISIT_FACT_VALUES)) {
    if (key === 'price') { if (a.price) facts.price = a.price; continue; }
    if (disputed.has(key)) continue;
    if (!a[key] || !b[key]) { if (a[key] || b[key]) facts[key] = a[key] || b[key]; continue; }
    if (a[key].value === b[key].value) facts[key] = a[key];
    else if (VISIT_FACT_VALUES[key] === DIET_VALUES && a[key].value !== 'no' && b[key].value !== 'no') {
      facts[key] = a[key].value === 'yes' ? a[key] : b[key];
    } else conflicts.push(key);
  }
  return { facts: normalizeVisitFacts(facts), conflicts };
}

/**
 * 0 when every need is stated; each unstated need adds 1. A table that states
 * a "no" to any of them cannot serve this reader, whatever else it has, and
 * comes after every table that says nothing.
 */
function foodNeedRank(facts, needs) {
  const answers = needs.map(need => foodNeedAnswer(facts, need));
  const denied = answers.filter(answer => answer === "denied").length;
  return denied ? needs.length + denied : answers.filter(answer => answer === "unstated").length;
}

module.exports = { VISIT_FACT_VALUES, normalizeVisitFacts, osmVisitFacts, overtureVisitFacts, withSourcePrice,
  mergeVisitFacts, foodNeedRank };
