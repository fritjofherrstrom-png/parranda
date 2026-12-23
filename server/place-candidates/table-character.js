'use strict';

/**
 * What a source itself says a restaurant cooks, reduced to one question a
 * traveller asks: is this the food of this place?
 *
 * Read only from the source's own category (OSM `cuisine`/`amenity`, Overture's
 * primary taxonomy label), never from a name. It says nothing about quality.
 *   regional   the map says the kitchen is regional, local or traditional
 *   countries  national kitchens it names, as ISO codes
 *   everyday   a format found on every street in every city
 */
const NATIONAL = Object.entries({
  se: 'swedish', dk: 'danish smørrebrød', no: 'norwegian', fi: 'finnish', is: 'icelandic', gb: 'british english scottish welsh',
  ie: 'irish', fr: 'french breton lyonnaise alsatian brasserie bouchon', be: 'belgian flemish friture fries', nl: 'dutch', de: 'german bavarian swabian franconian',
  at: 'austrian viennese', ch: 'swiss', it: 'italian roman sicilian neapolitan venetian tuscan pizza italian_pizza trattoria pasta',
  es: 'spanish basque catalan galician tapas andalusian', pt: 'portuguese', gr: 'greek cretan', mt: 'maltese', tr: 'turkish kebab doner doner_kebab',
  pl: 'polish', cz: 'czech', sk: 'slovak slovakian', hu: 'hungarian', si: 'slovenian', hr: 'croatian dalmatian', rs: 'serbian',
  ba: 'bosnian', ro: 'romanian', bg: 'bulgarian', ua: 'ukrainian', ee: 'estonian', lv: 'latvian', lt: 'lithuanian', ge: 'georgian',
  us: 'american burger steak_house texmex barbecue', mx: 'mexican taco', ar: 'argentinian argentine', pe: 'peruvian', br: 'brazilian',
  jp: 'japanese sushi ramen soba udon', cn: 'chinese cantonese sichuan', kr: 'korean', th: 'thai', vn: 'vietnamese', in: 'indian',
  id: 'indonesian', my: 'malaysian', ma: 'moroccan', eg: 'egyptian', lb: 'lebanese', il: 'israeli',
}).flatMap(([code, words]) => words.split(' ').map(word => [word, code]));
const COUNTRY_BY_KITCHEN = new Map(NATIONAL);
const REGIONAL = new Set(['regional', 'local', 'traditional', 'nordic', 'scandinavian']);
const EVERYDAY = new Set(['burger', 'chicken', 'fried_chicken', 'chicken_wings', 'wings', 'kebab', 'doner', 'doner_kebab', 'hot_dog', 'sandwich',
  'fries', 'friture', 'american', 'steak_house', 'steakhouse', 'pizza', 'italian_pizza', 'fast_food', 'texmex', 'buffet', 'cafeteria',
  'cheesesteak', 'food_court', 'bar_and_grill', 'wrap', 'donut']);
// Only the kitchens that cook it as their own keep an everyday format local.
const ISO = /^[a-z]{2}$/;

function describe(words) {
  const tokens = [...new Set(words.map(word => String(word || '').trim().toLowerCase().replace(/[\s-]+/g, '_')).filter(Boolean))].slice(0, 12);
  if (!tokens.length) return null;
  return normalizeTable({ regional: tokens.some(token => REGIONAL.has(token)),
    countries: tokens.map(token => COUNTRY_BY_KITCHEN.get(token)).filter(Boolean),
    everyday: tokens.some(token => EVERYDAY.has(token)) });
}

const osmTable = tags => describe([...String(tags?.cuisine || '').split(/[;,]/), ...(tags?.amenity === 'fast_food' ? ['fast_food'] : [])]);
const overtureTable = category => describe([String(category || '').replace(/_restaurant$/, '')]);

function normalizeTable(value) {
  if (!value || typeof value !== 'object') return null;
  const countries = [...new Set((Array.isArray(value.countries) ? value.countries : []).filter(code => ISO.test(code)))].sort().slice(0, 4);
  const table = { regional: value.regional === true, countries, everyday: value.everyday === true };
  return table.regional || table.everyday || countries.length ? table : null;
}

// One zone has several names (Asia/Kolkata, Asia/Calcutta), and lists and
// resolvers do not agree on which. Both sides are read under one of them.
const canonical = new Map();
function canonicalZone(zone) {
  if (!canonical.has(zone)) {
    let name = zone;
    try { name = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { /* an unknown name stands for itself */ }
    if (canonical.size > 600) canonical.clear();
    canonical.set(zone, name);
  }
  return canonical.get(zone);
}

const zones = new Map();
function zonesOf(country) {
  if (!zones.has(country)) {
    let list = [];
    try {
      const locale = new Intl.Locale(`und-${country.toUpperCase()}`);
      list = locale.getTimeZones?.() || locale.timeZones || [];
    } catch { list = []; }
    zones.set(country, new Set(list.map(canonicalZone)));
  }
  return zones.get(country);
}

/** 0 the food of this place, 1 nothing said either way, 2 another country's
 *  kitchen (known only with a trusted zone), 3 an everyday format. */
const EVERYDAY_RANK = 3;
function tableRank(value, timezone) {
  const table = normalizeTable(value);
  if (!table) return 1;
  const home = Boolean(timezone) && table.countries.some(country => zonesOf(country).has(canonicalZone(timezone)));
  if (table.everyday && !home) return EVERYDAY_RANK;
  if (table.regional || home) return 0;
  return timezone && table.countries.length ? 2 : 1;
}

module.exports = { osmTable, overtureTable, normalizeTable, tableRank, EVERYDAY_RANK };
