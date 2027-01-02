'use strict';
// Night markets, wherever they are. The map has no tag for them, so they are
// known by what they are called, in any language, or by when they are open.
// Every place here is invented.
const assert = require('node:assert/strict');
const test = require('node:test');
const { anchor, record, rows, compose } = require('./helpers/day-composition-fixtures');
const { nightMarketKind, weekdaysInName, heldThatEvening } = require('../server/place-candidates/night-market');
const { createOpenDataLoader, mapOsmElement } = require('../server/place-candidates/open-data-loader');
const { mapOsmMarketSchedule } = require('../server/pulse-sources/osm-market-event-provider');
const { isHotFood } = require('../server/planner/mealtimes');
const { mapPlannerReservoirToSourceCandidates } = require('../server/planner/agnostic-engine-compose');

const EVERY_EVENING = 'Mo-Su 17:00-23:00';
const DEFAULT = ['food', 'culture', 'views'];
const show = stops => stops.map(stop => `${stop.type}:${stop.id}`).join(' → ') || '(no day)';
const at = (north, east = 0) => ({ lat: anchor.lat + north / 111320, lng: anchor.lng + east / (111320 * Math.cos(anchor.lat * Math.PI / 180)) });
const kind = (name, openingHours = null) => nightMarketKind({ names: [name], openingHours });

// --- what one is -----------------------------------------------------------

test('a night market is known by its name, in any language', () => {
  for (const name of ['Harbour Night Market', 'Night Bazaar', 'Nattmarknaden', 'Streetfood Nachtmarkt', 'Marché nocturne', 'Mercado Nocturno',
    'Mercato Notturno', 'Pasar Malam Seri', 'Chợ đêm Bến', 'Ночной рынок', '中山夜市', '야시장', 'ナイトマーケット', 'ตลาดโต้รุ่ง', 'سوق ليلي']) {
    assert.equal(kind(name), 'night_market', name);
  }
  for (const name of ['Central Market', 'Північний ринок', 'Knight Market', 'Marché du Port', '中山市场', 'ตลาดสด']) assert.equal(kind(name), null, name);
});

test('or by its hours: from the afternoon and late into the evening', () => {
  assert.equal(kind('Thursday Square', 'Th 16:00-22:00'), 'evening_market');
  assert.equal(kind('Old Quay', 'Fr-Su 18:00-02:00'), 'evening_market');
  for (const [name, hours] of [['a day market', 'Mo-Sa 08:00-14:00'], ['an afternoon market', 'We 15:00-19:00'], ['one open all day', 'Mo-Su 08:00-23:00'],
    ['a wholesale market', 'Mo-Su 22:00-09:00'], ['always open', '24/7']]) assert.equal(kind(name, hours), null, name);
});

test('a name does not outweigh hours that deny it', () => {
  assert.equal(kind('后里夜市', 'Fr 06:00-10:00'), null);
  assert.equal(kind('Night Market', 'Sa 17:00-21:00'), 'night_market', 'an early one is still one');
});

test('a weekday in the name is the day it is held', () => {
  assert.deepEqual(weekdaysInName(['Friday Night Market']), [5]);
  assert.deepEqual(weekdaysInName(['Pasar Malam Selasa']), [2]);
  assert.deepEqual(weekdaysInName(['星期二、五夜市']), [2, 5]);
  assert.equal(weekdaysInName(['Harbour Night Market']), null);
  assert.equal(heldThatEvening({ names: ['Friday Night Market'] }, { weekday: 4 }), false);
  // Seasonal hours the reader does not understand are not a yes.
  assert.equal(heldThatEvening({ names: ['Night Market'], openingHours: 'Apr 24-Sep 20: Fr-Sa 19:00-00:00; weather permitting' }, { weekday: 5, date: '2026-10-16' }), false);
});

// --- what the map is asked -------------------------------------------------

const node = (id, tags, north = id * 10) => ({ type: 'node', id, ...(({ lat, lng }) => ({ lat, lon: lng }))(at(north)), tags });
const market = (id, name, hours, extra = {}) => node(id, { amenity: 'marketplace', name, ...(hours ? { opening_hours: hours } : {}), ...extra });

async function load(elements, requestedIntents, options = {}) {
  const asked = [];
  const loader = createOpenDataLoader({ fetcher: async (url, { body }) => {
    asked.push(decodeURIComponent(String(body)).replace(/\+/g, ' '));
    return { ok: true, status: 200, json: async () => ({ elements }) };
  } });
  const places = await loader({ ...anchor, requestedIntents, dayRhythm: 'full', ...options });
  return { places: [...places], asked };
}
const TOWN = [
  ...Array.from({ length: 30 }, (_, i) => node(100 + i, { amenity: 'restaurant', name: `Table ${i}` }, i * 12)),
  ...Array.from({ length: 8 }, (_, i) => node(200 + i, { tourism: 'museum', name: `Museum ${i}` }, i * 15)),
  ...Array.from({ length: 5 }, (_, i) => node(300 + i, { tourism: 'viewpoint', name: `View ${i}` }, i * 20)),
];

const asksFor = query => query.split('"amenity"="marketplace"').length - 1;
test('a day with food looks for night markets among the markets of the map', async () => {
  const { places, asked } = await load([...TOWN, market(1, 'Harbour Night Market', EVERY_EVENING), market(2, 'Morning Market', 'Mo-Sa 07:00-13:00')], DEFAULT);
  const other = await load(TOWN, ['culture', 'views']);
  assert.equal(asked.length, other.asked.length, 'in the same question, never one of its own');
  assert.ok(asksFor(asked[0]) > asksFor(other.asked[0]), 'with room of their own, and only where somebody will eat');
  const markets = places.filter(({ type }) => type === 'night-market');
  assert.deepEqual(markets.map(({ name }) => name), ['Harbour Night Market'], 'a morning market is none');
  assert.equal(markets[0].place_details.kind, 'night_market');
});

test('the night markets take no room from the rest of the town', async () => {
  const many = Array.from({ length: 20 }, (_, i) => market(400 + i, `Night Market ${i}`, EVERY_EVENING));
  const before = (await load(TOWN, DEFAULT)).places.map(({ id }) => id);
  const after = (await load([...many, ...TOWN], DEFAULT)).places;
  assert.deepEqual(after.filter(({ type }) => type !== 'night-market').map(({ id }) => id), before);
  assert.equal(after.filter(({ type }) => type === 'night-market').length, 3);
});

test('asked for by themselves, they are still told from the other markets', async () => {
  const { places } = await load([market(1, 'Harbour Night Market'), market(2, 'Morning Market', 'Mo-Sa 07:00-13:00')], ['night_markets']);
  assert.deepEqual(places.map(({ name, type }) => [name, type]).sort(), [['Harbour Night Market', 'night-market'], ['Morning Market', 'market']]);
});

// --- the day ---------------------------------------------------------------

// 22 October 2026 is a Thursday.
const nightMarket = (hours = EVERY_EVENING, extra = {}) => record('night', 'night-market', 0, { name: 'Harbour Night Market', ...at(260),
  ...(hours ? { opening_hours: hours } : {}), place_details: { kind: 'night_market' }, ...extra });
const town = () => [...rows('museum', 'museum', 2), ...rows('view', 'viewpoint', 2, 4), ...rows('table', 'restaurant', 5, 8)];
const held = day => day.stops.filter(({ type }) => type === 'night-market');
const meals = day => day.stops.filter(isHotFood);

for (const dayRhythm of ['balanced', 'full', 'free']) {
  test(`dinner is at the night market that is open (${dayRhythm})`, async () => {
    const without = await compose(town(), DEFAULT, { dayRhythm });
    const day = await compose([...town(), nightMarket()], DEFAULT, { dayRhythm });
    assert.equal(held(day).length, 1, show(day.stops));
    assert.equal(day.stops.at(-1).type, 'night-market', `last, in the evening: ${show(day.stops)}`);
    assert.ok(meals(day).length <= 2, `no third meal: ${show(day.stops)}`);
    const sights = stops => stops.filter(({ type }) => ['museum', 'viewpoint'].includes(type)).map(({ id }) => id).sort();
    assert.deepEqual(sights(day.stops), sights(without.stops), 'the sights of the day stand');
  });
}

test('it is dinner and never lunch: a day with two tables keeps one of them for the lunch', async () => {
  const day = await compose([...rows('table', 'restaurant', 6), record('museum', 'museum', 7), nightMarket()], DEFAULT, { dayRhythm: 'full' });
  assert.equal(held(day).length, 1, show(day.stops));
  assert.equal(day.stops.filter(({ type }) => type === 'restaurant').length, 1, show(day.stops));
  assert.ok(day.stops.findIndex(({ type }) => type === 'restaurant') < day.stops.length - 1, show(day.stops));
});

test('a market that is closed that evening, or may be, is in no day by itself', async () => {
  for (const [why, place] of [
    ['another weekday', nightMarket('Fr-Sa 17:00-23:00')],
    ['another weekday in its name', nightMarket(null, { name: 'Friday Night Market' })],
    ['closed by the evening', nightMarket('Mo-Su 08:00-17:00')],
    ['hours nobody could read', nightMarket('summer evenings, weather permitting')],
    ['no hours at all', nightMarket(null)],
  ]) {
    const day = await compose([...town(), place], DEFAULT, { dayRhythm: 'full' });
    assert.equal(held(day).length, 0, `${why}: ${show(day.stops)}`);
  }
});

test('the weekday in its name is enough on that day', async () => {
  const day = await compose([...town(), nightMarket(null, { name: 'Thursday Night Market' })], DEFAULT, { dayRhythm: 'full' });
  assert.equal(held(day).length, 1, show(day.stops));
});

test('a night market too far to walk to, or after the day ends, stays out', async () => {
  const far = await compose([...town(), nightMarket(EVERY_EVENING, at(3600))], DEFAULT, { dayRhythm: 'full' });
  assert.equal(held(far).length, 0, show(far.stops));
  const short = await compose([...town(), nightMarket()], DEFAULT, { dayRhythm: 'full', dayWindow: { start: '10:00', end: '17:00' } });
  assert.equal(held(short).length, 0, show(short.stops));
});

// Ten past six in the evening of the same Thursday.
const tonight = { date: '2026-10-22', todayIsoDate: '2026-10-22', clock: () => new Date('2026-10-22T16:10:00Z') };

test('an evening has its dinner at the market, and one dinner only', async () => {
  for (const dayRhythm of ['calm', 'balanced', 'full']) {
    const places = [...town(), nightMarket('Mo-Su 17:00-22:00')];
    const evening = await compose(places, DEFAULT, { dayRhythm, ...tonight });
    assert.equal(held(evening).length, 1, `${dayRhythm}: ${show(evening.stops)}`);
    assert.equal(meals(evening).length, 1, `${dayRhythm}: ${show(evening.stops)}`);
  }
});

test('a free afternoon before the market is no reason to lose it', async () => {
  const day = await compose([...rows('table', 'restaurant', 3), ...rows('bar', 'bar', 4, 4), nightMarket()], ['food', 'nightlife'], { dayRhythm: 'calm' });
  assert.equal(held(day).length, 1, show(day.stops));
  const after = day.stops.slice(day.stops.findIndex(({ type }) => type === 'night-market') + 1);
  assert.ok(after.every(({ type }) => type === 'bar'), `only a bar follows it: ${show(day.stops)}`);
});

test('a day that wants no food gets no dinner', async () => {
  const day = await compose([...town(), nightMarket()], ['culture', 'views'], { dayRhythm: 'full' });
  assert.equal(held(day).length, 0, show(day.stops));
});

test('the table the reader keeps stays', async () => {
  const pins = ['table-0', 'table-1'];
  const day = await compose([...town(), nightMarket()], DEFAULT, { dayRhythm: 'full', pinnedStopIds: pins });
  for (const id of pins) assert.ok(day.stops.some(stop => stop.id === id), show(day.stops));
  assert.equal(held(day).length, 0, show(day.stops));
});

test('asked for, one without stated hours is in the day, still last', async () => {
  const day = await compose([...town(), nightMarket(null)], ['night_markets', 'culture'], { dayRhythm: 'full' });
  assert.equal(held(day).length, 1, show(day.stops));
  assert.equal(day.stops.at(-1).type, 'night-market', show(day.stops));
  assert.ok(held(day)[0].covered_preferences.includes('night_markets'));
});

test('asked for where there are many, they leave the sights and the tables their room', () => {
  // Twelve places are weighed for a day, and it has one evening. Six markets in
  // turn with the rest left four sights, and the near ones were not among them.
  const row = (type, east, interest) => Array.from({ length: 6 }, (_, i) => ({ candidate_id: `${type}-${i}`, label: `${type} ${i}`, type,
    coordinates: at(i * 40, east), candidate_status: 'filled', confidence: 'high', planner_usable: true, covered_preferences: [interest],
    provenance: { source_tier: 'inferred', attribution: [{ label: 'Source', url: `https://source.example/${type}-${i}` }] } }));
  const offered = requestedIntents => {
    const roles = [['culture_stop', 'stop', row('museum', 0, 'museums')], ['food_anchor', 'anchor', row('restaurant', 60, 'food')],
      ['evening_market_option', 'option', row('night-market', 120, 'night_markets')]]
      .map(([role, slot, candidates]) => ({ role, slot, requested: true, candidates }));
    const selected = roles.map(({ role, candidates: [first] }) => ({ role, candidate_id: first.candidate_id, coordinates: first.coordinates }));
    const list = mapPlannerReservoirToSourceCandidates({ selected, plannerRoles: { requested_preferences: requestedIntents, roles }, requestedIntents, dayRhythm: 'full' });
    return ['museum', 'restaurant', 'night-market'].map(type => list.filter(({ id }) => id.startsWith(type)).length);
  };
  assert.deepEqual(offered(['night_markets', 'food', 'museums']), [5, 5, 2], 'one market for the day, and one to change it for');
});

test('asked for, one that is closed that evening is still not in the day', async () => {
  const day = await compose([...town(), nightMarket('Fr-Sa 17:00-23:00')], ['night_markets', 'culture'], { dayRhythm: 'full' });
  assert.equal(held(day).length, 0, show(day.stops));
});

test('a town without night markets has the day it had, and nothing new is said about it', async () => {
  const day = await compose(town(), DEFAULT, { dayRhythm: 'full' });
  assert.ok(!JSON.stringify(day.result).includes('evening_market'));
});

// --- the page's clock ------------------------------------------------------

test('the page comes to the market at dinner time, or when it opens', async () => {
  const { dayClock } = await import('../shared/day-clock.mjs');
  const stops = hours => [{ type: 'museum' }, { type: 'restaurant', daypart: 'midday' }, { type: 'night-market', daypart: 'evening',
    selected_day_hours: { status: 'known', date: '2026-10-22', windows: [{ opens: hours[0], closes: hours[1] }] } }];
  const times = hours => dayClock({ stops: stops(hours), walks: [0, 5, 5], date: '2026-10-22', now: '2026-10-16T10:00:00' })?.times;
  assert.equal(times(['16:00', '23:00'])?.at(-1), '18:00', 'not at four, straight after lunch');
  assert.equal(times(['19:30', '24:00'])?.at(-1), '19:30');
});

// --- Live ------------------------------------------------------------------

const live = hours => mapOsmMarketSchedule(mapOsmElement(market(7, 'Harbour Night Market', hours)), { reference: '2026-10-19', anchor });

test('Live shows a weekly night market, also one that closes after midnight', () => {
  const [late, ...more] = live('Th-Sa 18:00-01:00');
  assert.equal(more.length, 0);
  assert.deepEqual([late.time_window.local_start, late.time_window.local_end], ['18:00', '01:00']);
  assert.deepEqual(late.time_window.dates, ['2026-10-22', '2026-10-23', '2026-10-24']);
  assert.deepEqual(live('Fr 18:00-24:00').map(row => [row.time_window.local_start, row.time_window.local_end, row.time_window.dates]),
    [['18:00', '00:00', ['2026-10-23']]]);
  assert.equal(live('Mo-Su 18:00-01:00').length, 0, 'one that is always there is a place, not an event');
});
