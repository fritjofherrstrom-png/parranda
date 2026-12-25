'use strict';
/** The real application over local HTTP; sources, clock and weather are injected. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildApp } = require('../server/app');
const { requestJson } = require('./helpers/planner-reservoir-compare');
const { compose, record } = require('./helpers/day-composition-fixtures');

const AT = { lat: 56.6, lng: 14 };
const DATES = ['2026-10-17', '2026-10-18', '2026-10-19', '2026-10-20'];
const place = (id, type, east, north, languages, extra = {}) => record(id, type, 0, { lat: AT.lat + north / 111, lng: AT.lng + east / 61,
  ...(languages ? { significance: { languages, source: 'wikipedia' } } : {}), ...extra });
// Four quarters, each with three known museums, two small ones and two tables.
const quarters = [[-1, 0], [1, 0], [0, 1.2], [0, -1.2]];
const town = () => quarters.flatMap(([east, north], q) => [
  ...[0, 1, 2].map(i => place(`known-${q}-${i}`, 'museum', east + i * 0.1, north, 60 - q - i * 15)),
  ...[0, 1].map(i => place(`small-${q}-${i}`, 'museum', east - 0.1 * (i + 1), north + 0.1)),
  ...[0, 1].map(i => place(`table-${q}-${i}`, 'restaurant', east + 0.05 * i, north - 0.1)),
]);

async function app(t, supply = town(), at = AT) {
  let loads = 0;
  const server = buildApp({
    openDataLoader: async () => { loads += 1; return structuredClone(typeof supply === 'function' ? supply(loads) : supply); },
    eventSupply: async () => [],
    weatherProvider: async () => ({ condition: 'sun', maxTemp: 18,
      timezone_resolution: { timezone: 'Europe/Stockholm', timezone_source: 'weather_provider_auto', utc_offset_seconds: 7200 } }),
    clock: () => new Date('2026-10-16T08:00:00Z'),
  }).listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const { buildAnywherePayload } = await import('../frontend/src/lib/anywhere-payload.mjs');
  return { loads: () => loads, ask: async (date, extra = {}) => requestJson(server, { path: '/api/route-recommendations?lang=en',
    body: { ...buildAnywherePayload({ coords: at, dates: [date], preferences: ['culture', 'food'], dayRhythm: 'balanced' }), ...extra } }) };
}
const stops = reply => reply.body.days[0].primary_route.main_stops;
const idsOf = reply => stops(reply).map(stop => stop.id);

test('a malformed trip is refused before any place is looked up', async t => {
  const { ask, loads } = await app(t);
  for (const trip_days of [[], [{ date: DATES[1] }], [{ date: DATES[0], x: 1 }], 'four days']) {
    const reply = await ask(DATES[0], { trip_days });
    assert.equal(reply.status, 400);
    assert.equal(reply.body.error, 'invalid_trip_days');
  }
  assert.equal(loads(), 0);
});

test('four days share the known sights, agree with the first answer and repeat no place', async t => {
  const { ask } = await app(t);
  const alone = await ask(DATES[0]);
  assert.equal('trip_plan' in alone.body, false, 'an ordinary day says nothing of a trip');
  let trip_days = DATES.map(date => ({ date }));
  const seen = [];
  let plan = null;
  for (const [index, date] of DATES.entries()) {
    const reply = await ask(date, { trip_days, ...(seen.length ? { visited_candidate_ids: seen } : {}) });
    assert.equal(reply.status, 200);
    if (!plan) {
      plan = reply.body.trip_plan.days;
      assert.equal(reply.body.trip_plan.version, 1);
      assert.deepEqual(plan.map(day => day.date), DATES);
      assert.equal(new Set(plan.flatMap(day => day.sight_ids)).size, 12);
      for (const day of plan) assert.equal(new Set(day.sight_ids.map(id => id.split('-')[1])).size, 1, 'one quarter a day');
    } else assert.deepEqual(reply.body.trip_plan.days, plan.slice(index), 'what the first answer said stands');
    const held = idsOf(reply);
    assert.equal(held.length, stops(alone).length, 'a day of a trip is as full as any other');
    assert.deepEqual(plan[index].sight_ids.filter(id => !held.includes(id)), [], 'the day holds its own sights');
    assert.ok(held.some(id => id.startsWith('table-')), 'and somewhere to eat, which was asked for');
    assert.deepEqual(held.filter(id => seen.includes(id)), []);
    seen.push(...held);
    trip_days = plan.slice(index + 1);
  }
});

test('the reader decides over the trip: a kept place comes along, a dismissed one does not', async t => {
  const { ask } = await app(t);
  const first = await ask(DATES[0], { trip_days: DATES.map(date => ({ date })) });
  const plan = first.body.trip_plan.days;
  const [mine, theirs] = [plan[0].sight_ids[0], plan[2].sight_ids[0]];
  const kept = await ask(DATES[0], { trip_days: plan, pinned_candidate_ids: [theirs], excluded_candidate_ids: [mine] });
  assert.ok(idsOf(kept).includes(theirs), 'also when another day was to have it');
  assert.ok(!idsOf(kept).includes(mine));
});

test('the day asks for its own sights, not only leaves the others alone', async t => {
  const { ask } = await app(t);
  const sight_ids = ['known-3-1', 'known-3-2'];
  assert.deepEqual(idsOf(await ask(DATES[0])).filter(id => sight_ids.includes(id)), [], 'an ordinary day goes elsewhere');
  assert.deepEqual(idsOf(await ask(DATES[0], { trip_days: [{ date: DATES[0], sight_ids }] })).filter(id => sight_ids.includes(id)).sort(), sight_ids);
});

test('a change to one day asks nothing of the trip', async t => {
  const { ask } = await app(t);
  const first = await ask(DATES[0], { trip_days: DATES.map(date => ({ date })) });
  const [gone, ...left] = idsOf(first);
  const reply = await ask(DATES[0], { trip_days: 'ignored', day_edit: { version: 1, action: 'remove', candidate_id: gone, retained_candidate_ids: left,
    target_stop_count: left.length, slot_index: 0, replacement_preference: null, removed_candidate_ids: [gone] } });
  assert.equal(reply.status, 200);
  assert.equal('trip_plan' in reply.body, false);
  assert.deepEqual(idsOf(reply).sort(), [...left].sort());
});

test('without a trip the chosen stops are what they were', async () => {
  const supply = town().map(row => ({ ...row, lat: row.lat - 1, lng: row.lng - 1 }));
  for (const preferences of [['culture', 'food'], ['culture'], [], ['food', 'culture', 'views']]) {
    const plain = await compose(supply, preferences), empty = await compose(supply, preferences, { tripSightIds: [] });
    assert.deepEqual(empty.route, plain.route);
  }
});

test('a wish never makes a day fuller, whatever was asked for', async () => {
  const supply = town().map(row => ({ ...row, lat: row.lat - 1, lng: row.lng - 1 }));
  const tripSightIds = ['known-2-0', 'known-2-1', 'known-2-2'];
  for (const preferences of [['culture', 'food'], ['culture'], ['culture', 'views'], ['food', 'culture', 'views']]) for (const dayRhythm of ['calm', 'balanced', 'full']) {
    const plain = await compose(supply, preferences, { dayRhythm }), wished = await compose(supply, preferences, { dayRhythm, tripSightIds });
    assert.equal(wished.stops.length, plain.stops.length, `${preferences} ${dayRhythm}`);
    assert.equal(wished.stops.some(stop => stop.type === 'restaurant'), plain.stops.some(stop => stop.type === 'restaurant'), `a table where there was one: ${preferences} ${dayRhythm}`);
    assert.ok(wished.stops.some(stop => tripSightIds.includes(stop.id)), `${preferences} ${dayRhythm}`);
  }
});

/** Every day of the trip as the page asks for it: what the days before hold, and the share the first answer gave. */
async function wholeTrip(ask, withTrip = true) {
  const days = [], seen = [];
  let trip_days = DATES.map(date => ({ date }));
  for (const [index, date] of DATES.entries()) {
    const reply = await ask(date, { ...(withTrip ? { trip_days } : {}), ...(seen.length ? { visited_candidate_ids: [...seen] } : {}) });
    days.push({ ids: idsOf(reply), again: idsOf(reply).filter(id => seen.includes(id)), plan: reply.body.trip_plan?.days });
    seen.push(...idsOf(reply));
    if (reply.body.trip_plan) trip_days = reply.body.trip_plan.days.slice(1);
    else trip_days = DATES.slice(index + 1).map(day => ({ date: day }));
  }
  return days;
}

test('in a town with few museums the days before are left alone as well as without a trip', async t => {
  for (const museums of [8, 12]) {
    const supply = [...Array.from({ length: museums }, (_, i) => place(`mus-${i}`, 'museum', (i % 4) * 0.25, Math.floor(i / 4) * 0.25, 60 - i)),
      ...Array.from({ length: 12 }, (_, i) => place(`table-${i}`, 'restaurant', (i % 4) * 0.25 + 0.05, Math.floor(i / 4) * 0.25))];
    const { ask } = await app(t, supply);
    const alone = await wholeTrip(ask, false), together = await wholeTrip(ask);
    const again = days => days.slice(0, 3).reduce((sum, day) => sum + day.again.length, 0);
    assert.ok(again(together) <= again(alone), `${museums} museums: ${JSON.stringify([together, alone].map(days => days.map(day => day.again)))}`);
  }
});

test('nothing is settled for the trip while its known sights are still on their way', async t => {
  const { ask } = await app(t, loads => town().map(row => loads > 1 ? row : { ...row, significance: undefined }));
  const first = await ask(DATES[0], { trip_days: DATES.map(date => ({ date })) });
  assert.equal(first.status, 200);
  assert.equal('trip_plan' in first.body, false);
});

test("a table that states the reader's food need goes before the day's sights", async () => {
  const at = (id, type, east, north, extra = {}) => record(id, type, 0, { lat: 55.6 + north / 111, lng: 13 + east / 63, ...extra });
  const open = { opening_hours: 'Mo-Su 10:00-22:00' };
  let compared = 0;
  for (const west of [-0.6, -0.8, -1, -1.2]) for (const east of [0.6, 0.9, 1.2]) {
    const supply = [...[0, 1, 2].map(i => at(`sight-${i}`, 'museum', east + i * 0.1, 0, { significance: { languages: 60, source: 'wikipedia' } })),
      ...[0, 1, 2, 3].map(i => at(`small-${i}`, 'museum', west + i * 0.1, 0.1)),
      ...[0, 1, 2].map(i => at(`table-${i}`, 'restaurant', east + i * 0.05, -0.1, open)),
      at('vegan', 'restaurant', west, 0, { ...open, visit_facts: { vegan: { value: 'yes', source: 'osm' } } })];
    const options = { foodNeeds: ['vegan'], dayRhythm: 'balanced' };
    const held = async tripSightIds => (await compose(supply, ['culture', 'food'], { ...options, tripSightIds })).stops.some(stop => stop.id === 'vegan');
    if (!await held([])) continue;
    compared += 1;
    assert.ok(await held(['sight-0', 'sight-1', 'sight-2']), `${west} ${east}`);
  }
  assert.ok(compared > 0);
});

test("where a city has its own catalog, the share-out speaks of its places by the catalog's names", async t => {
  const { cityConfigs } = require('../server/cities');
  const { nearbyCuratedSupply } = require('../server/planner/nearby-curated-supply');
  const at = { lat: 41.8986, lng: 12.4769 };
  const catalog = nearbyCuratedSupply({ configs: cityConfigs, anchor: at }).filter(row => row.type === 'museum' || row.type === 'church').slice(0, 14);
  assert.ok(catalog.length >= 6);
  const twins = catalog.map((row, i) => record(`osm-${row.id}`, row.type, 0, { name: row.name || row.label, lat: row.lat, lng: row.lng, significance: { languages: 60 - i, source: 'wikipedia' } }));
  const { ask } = await app(t, twins, at);
  const days = await wholeTrip(ask);
  const plan = days[0].plan;
  const shared = plan.flatMap(day => day.sight_ids);
  assert.ok(shared.length >= 6);
  assert.deepEqual(shared.filter(id => id.startsWith('osm-')), []);
  const own = days.reduce((sum, day, i) => sum + day.ids.filter(id => plan[i].sight_ids.includes(id)).length, 0);
  assert.ok(own * 2 >= shared.length, `${own} of ${shared.length} sights on their own day`);
  const closed = plan.flatMap(day => { const open = new Set(nearbyCuratedSupply({ configs: cityConfigs, anchor: at, date: day.date }).map(row => row.id)); return day.sight_ids.filter(id => !open.has(id)); });
  assert.deepEqual(closed, [], 'none on a weekday the catalog says it is closed');
});

test("one place is one place, under the map's name and the catalog's", async t => {
  const { cityConfigs } = require('../server/cities');
  const { nearbyCuratedSupply } = require('../server/planner/nearby-curated-supply');
  const at = { lat: 41.8986, lng: 12.4769 };
  const all = nearbyCuratedSupply({ configs: cityConfigs, anchor: at });
  const twin = (row, extra = {}) => record(`osm-${row.id}`, row.type, 0, { name: row.name || row.label, lat: row.lat, lng: row.lng, ...extra });
  const catalog = all.filter(row => row.type === 'museum' || row.type === 'church').slice(0, 14);
  const others = Array.from({ length: 6 }, (_, i) => record(`museum-${i}`, 'museum', 0, { lat: at.lat + i * 0.0008, lng: at.lng + 0.001 }));
  const { ask } = await app(t, [...catalog.map((row, i) => twin(row, { significance: { languages: 60 - i, source: 'wikipedia' } })), ...others], at);
  const names = id => [id, `osm-${id}`];
  const holds = (reply, id) => idsOf(reply).filter(other => names(id).includes(other));
  // Seen on Sunday, and closed on Monday: not offered as the map's museum instead.
  const open = date => new Set(nearbyCuratedSupply({ configs: cityConfigs, anchor: at, date }).map(row => row.id));
  const shut = catalog.filter(row => row.type === 'museum' && !open(DATES[2]).has(row.id));
  assert.ok(shut.length);
  for (const { id } of shut) for (const extra of [{}, { trip_days: DATES.slice(2).map(date => ({ date })) }]) {
    assert.deepEqual(holds(await ask(DATES[2], { ...extra, visited_candidate_ids: [id] }), id), [], `${id} ${Object.keys(extra)}`);
  }
  // Used or dismissed as the map's place, and still in the plan as the catalog's.
  for (const { id } of catalog.filter(row => open(DATES[1]).has(row.id)).slice(0, 6)) for (const field of ['visited_candidate_ids', 'excluded_candidate_ids']) {
    const trip_days = [{ date: DATES[1], sight_ids: [id] }, { date: DATES[2], sight_ids: [] }];
    assert.deepEqual(holds(await ask(DATES[1], { trip_days, [field]: [`osm-${id}`] }), id), [], `${id} ${field}`);
  }
});
