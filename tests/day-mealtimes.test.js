'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { orderBalancedDay, selectBalancedDay } = require('../server/planner/day-composition-policy');
const { createMealtimePolicy } = require('../server/planner/mealtimes');
const { compose, record, rows } = require('./helpers/day-composition-fixtures');

const DATE = '2026-12-23';
const at = time => ({ date: DATE, nowLocalIso: `${DATE}T${time}:00`, fullDay: false });
const stop = (id, type, lng, covered) => ({ id, kind: type, lat: 55.68, lng, coveredPreferences: covered });
const line = () => [
  stop('table', 'restaurant', 12.570, ['food']), stop('garden', 'garden', 12.575, ['green']),
  stop('museum', 'museum', 12.580, ['museums']), stop('fort', 'castle', 12.590, ['museums']), stop('statue', 'monument', 12.595, ['museums']),
];
const chainKm = stops => stops.slice(1).reduce((sum, s, i) => sum + Math.abs(s.lng - stops[i].lng) * 76, 0);
const order = (time, stops = line(), extra = {}) => orderBalancedDay({ stops, geometry: { estimatedKm: chainKm(stops) },
  geometryFor: candidate => ({ estimatedKm: chainKm(candidate) }), chainKm, preferences: ['food', 'culture'],
  mealContext: at(time), ...extra });

test('an afternoon start walks the same line the other way, so the table comes at dinner', () => {
  const result = order('16:20');
  assert.equal(result.stops.at(-1).id, 'table');
  assert.ok(Math.abs(result.geometry.estimatedKm - chainKm(line())) < 1e-9, 'not a metre further');
  assert.equal(result.stops[0].open_now, undefined);
});

test('a start at lunch or at dinner keeps the table first', () => {
  assert.equal(order('12:00').stops[0].id, 'table');
  assert.equal(order('18:30').stops[0].id, 'table');
});

test('without a trusted local time, or on an edited day, nothing is reordered for a meal', () => {
  assert.equal(order('16:20', line(), { mealContext: null }).stops[0].id, 'table');
  const dayEdit = { action: 'remove', preserve_retained: true, retained_candidate_ids: line().map(s => s.id) };
  assert.equal(order('16:20', line(), { dayEdit }).stops[0].id, 'table');
});

test('mealtime never buys a longer walk than the order guard allows', () => {
  const stops = [stop('table', 'restaurant', 12.570, ['food']), stop('museum', 'museum', 12.580, ['museums'])];
  const result = order('16:20', stops, { geometryFor: candidate => ({ estimatedKm: candidate[0].id === 'table' ? 1 : 3 }), geometry: { estimatedKm: 1 } });
  assert.equal(result.stops[0].id, 'table');
});

test('two tables in one mealtime count as one, and a stated hour is not second-guessed', () => {
  const two = [stop('a', 'restaurant', 12.57, ['food']), stop('b', 'restaurant', 12.571, ['food'])];
  assert.deepEqual(createMealtimePolicy(two, { mealContext: at('18:00') }).score(two), [-1, 0, 0]);
  const late = [stop('a', 'restaurant', 12.57, ['food']), { ...stop('m', 'museum', 12.571, ['museums']),
    selected_day_hours: { status: 'known', windows: [{ opens: '10:00', closes: '21:00' }] } }];
  assert.deepEqual(createMealtimePolicy(late, { mealContext: at('18:00') }).score(late), [0, 0, 0]);
});

test('no plate stands first at ten in the morning when a sight can', () => {
  const later = { date: '2026-12-30', laterDay: true, fullDay: false };
  const stops = [stop('kebab', 'street-food', 12.570, ['food']), stop('museum', 'museum', 12.575, ['museums']), stop('table', 'restaurant', 12.580, ['food']), stop('fort', 'castle', 12.585, ['museums'])];
  const day = order(null, stops, { mealContext: later }).stops.map(s => s.id);
  assert.ok(['museum', 'fort'].includes(day[0]), day.join());
  assert.equal(order('12:00', stops).stops.length, 4);
});

test('through the engine: a day built in the afternoon ends at the table, one built at noon has it at lunch', async () => {
  const records = [record('table', 'restaurant', 0), ...rows('museum', 'museum', 3, 1), record('park', 'park', 5)];
  const day = clock => compose(records, ['food', 'culture'], { date: '2026-10-27', todayIsoDate: '2026-10-27', clock: () => new Date(clock) });
  const meal = output => output.stops.findIndex(stop => stop.type === 'restaurant');
  const afternoon = await day('2026-10-27T14:20:00Z'), noon = await day('2026-10-27T11:00:00Z');
  assert.equal(meal(afternoon), afternoon.stops.length - 1, afternoon.stops.map(s => s.id).join());
  assert.ok(meal(noon) <= 1, `lunch, not an afternoon table: ${noon.stops.map(s => s.id)}`);
  assert.equal(afternoon.route.estimated_km, noon.route.estimated_km);
});

const tables = () => [record('table-a', 'restaurant', 0), record('table-b', 'restaurant', 0.4), ...rows('museum', 'museum', 4, 1), record('park', 'park', 6)];
const meals = output => output.stops.map(stop => stop.type === 'restaurant');
const at27 = clock => ({ date: '2026-10-27', todayIsoDate: '2026-10-27', clock: () => new Date(clock) });

test('a day with only dinner ahead has one table', async () => {
  const output = await compose(tables(), ['food', 'culture'], at27('2026-10-27T14:20:00Z'));
  assert.equal(meals(output).filter(Boolean).length, 1, output.stops.map(s => s.id).join());
  assert.ok(output.stops.length >= 4, 'the second table gives way to another place, not to a shorter day');
});

test('a day that starts at 19:50 is an evening: a table at dinner time, a few places that are there, home before midnight', async () => {
  const pool = [...rows('museum', 'museum', 6), ...rows('bridge', 'bridge', 3, 1), ...rows('view', 'viewpoint', 3, 2), ...rows('table', 'restaurant', 4, 1)];
  const evening = await compose(pool, ['food', 'views'], at27('2026-10-27T18:50:00Z'));
  assert.equal(evening.stops.length, 3, evening.stops.map(s => s.id).join());
  assert.equal(evening.stops[0].type, 'restaurant');
  assert.equal(evening.stops.some(stop => stop.type === 'museum'), false);
  assert.ok(evening.stops.every(stop => stop.daypart === 'evening'));
  const tomorrow = await compose(pool, ['food', 'views'], { ...at27('2026-10-27T18:50:00Z'), date: '2026-10-28' });
  assert.ok(tomorrow.stops.length >= 5, 'another day keeps its full length');
});

test('an evening is never shorter than the picks, and only today has one', () => {
  const { eveningStopCap } = require('../server/planner/mealtimes');
  const at = (time, date = '2026-10-27') => ({ date, nowLocalIso: `2026-10-27T${time}:00` });
  assert.deepEqual(['17:59', '18:00', '19:00', '19:50', '21:30'].map(time => eveningStopCap(at(time))), [null, 6, 5, 3, 3]);
  assert.equal(eveningStopCap(at('21:30'), 5), 5);
  assert.equal(eveningStopCap(at('21:30', '2026-10-28')), null);
  assert.equal(eveningStopCap(null), null);
});

test('kitchens about to close make room for one that is open, instead of a day without a table', async () => {
  const closing = Array.from({ length: 8 }, (_, i) => record(`closing-${i}`, 'restaurant', i * 0.2, { opening_hours: 'Mo-Su 11:00-20:00' }));
  const open = record('open', 'restaurant', 9, { opening_hours: 'Mo-Su 11:00-23:00' });
  const day = await compose([...closing, open, ...rows('bridge', 'bridge', 3, 1), ...rows('view', 'viewpoint', 3, 2)],
    ['food', 'views'], at27('2026-10-27T18:50:00Z'));
  assert.deepEqual(day.stops.filter(stop => stop.type === 'restaurant').map(stop => stop.id), ['open']);
});

test('a full food-first day at 14:35 keeps lunch now and dinner later', async () => {
  const pool = [record('table-a', 'restaurant', 0), record('table-b', 'restaurant', 8), record('table-c', 'restaurant', 12), ...rows('museum', 'museum', 4, 2), record('cafe', 'cafe', 7)];
  const day = await compose(pool, ['food', 'culture'], { ...at27('2026-10-27T13:35:00Z'), preferencePriority: ['food'], dayRhythm: 'full' });
  assert.equal(meals(day).filter(Boolean).length, 2, day.stops.map(s => s.id).join());
  assert.deepEqual([meals(day)[0], meals(day).at(-1)], [true, true]);
});

// Christmas Eve in Copenhagen: the museum was reached at 17:25 and closes at 18.
const hours = (opens, closes, status = 'known') => ({ selectedDayHours: status === 'known'
  ? { status, all_day: false, windows: [{ opens, closes }] }
  : { status, all_day: false, windows: [], ordinary_status: 'known', ordinary_windows: [{ opens, closes }], uncertainty: 'holiday_exceptions' } });

for (const status of ['known', 'unknown']) {
  test(`a museum is seen before the table when it would be reached at its closing door (${status} hours)`, () => {
    const stops = [{ ...stop('first', 'museum', 12.570, ['museums']), ...hours('10:00', '17:00', status) }, stop('table', 'restaurant', 12.574, ['food']),
      { ...stop('second', 'museum', 12.574, ['museums']), ...hours('10:00', '18:00', status) }, stop('statue', 'monument', 12.578, ['museums'])];
    const result = order('15:10', stops);
    const place = id => result.stops.findIndex(s => s.id === id);
    assert.ok(result.stops.length === 4 && place('first') < place('table') && place('second') < place('table'));
    assert.equal(createMealtimePolicy(stops, { mealContext: at('15:10') }).cutShort(stops), 1);
    assert.equal(createMealtimePolicy(stops, { mealContext: at('15:10') }).cutShort(result.stops), 0);
  });
}

test('a day with room for every visit keeps its order', () => {
  const stops = [{ ...stop('first', 'museum', 12.570, ['museums']), ...hours('10:00', '20:00') }, stop('garden', 'garden', 12.575, ['green']),
    { ...stop('second', 'museum', 12.580, ['museums']), ...hours('10:00', '20:00') }];
  assert.deepEqual(order('10:00', stops).stops.map(s => s.id), ['first', 'garden', 'second']);
});

test('a museum no order reaches with time to go in leaves the day, unless the reader kept it', () => {
  const stops = ['a', 'b', 'c'].map((id, i) => ({ ...stop(id, 'museum', 12.570 + i * .002, ['museums']), ...hours('10:00', '18:00', 'unknown') }));
  const day = [...stops, stop('table', 'restaurant', 12.576, ['food'])];
  const result = order('15:20', day);
  assert.equal(result.stops.length, 3);
  assert.equal(result.closedOnArrivalIds.length, 1);
  assert.equal(order('15:20', day, { pinnedIds: ['a', 'b', 'c'] }).stops.length, 4);
  assert.equal(order('12:00', day).stops.length, 4, 'an earlier start has room for all three');
});

test('the only place for something the reader asked for stays, however late', () => {
  const day = [stop('m1', 'museum', 12.570, ['museums']), { ...stop('archive', 'library', 12.571, ['green']), ...hours('10:00', '16:50') },
    stop('m2', 'museum', 12.572, ['museums']), stop('table', 'restaurant', 12.573, ['food'])];
  // No other order is short enough, so the archive is reached 16:35.
  const fixed = { geometry: { estimatedKm: 1 }, geometryFor: c => ({ estimatedKm: c[0].id === 'm1' && c.at(-1).id === 'table' ? 1 : 3 }) };
  const ids = preferences => order('15:20', day, { ...fixed, preferences }).stops.map(s => s.id);
  assert.ok(ids(['food', 'culture', 'green']).includes('archive'));
  assert.ok(!ids(['food', 'culture']).includes('archive'));
});

test('an order that reaches every museum in time is chosen before one that leaves a museum out', () => {
  const day = [{ ...stop('a', 'museum', 12.570, ['museums']), ...hours('10:00', '17:00') }, { ...stop('b', 'museum', 12.574, ['museums']), ...hours('10:00', '16:00') },
    { ...stop('c', 'museum', 12.572, ['museums']), ...hours('10:00', '16:00') }, { ...stop('table', 'restaurant', 12.576, ['food']), ...hours('11:00', '17:00') }];
  const result = order('13:00', day);
  assert.equal(result.stops.length, 4, result.stops.map(s => s.id).join());
});

test('a museum that publishes no hours is not left for after seven in the evening', () => {
  const stops = [stop('table', 'restaurant', 12.570, ['food']), stop('m1', 'museum', 12.571, ['museums']), stop('m2', 'museum', 12.572, ['museums']),
    stop('m3', 'museum', 12.573, ['museums']), stop('m4', 'museum', 12.574, ['museums'])];
  const policy = createMealtimePolicy(stops, { mealContext: at('15:10') });
  assert.ok(policy.atNight(stops).length > 0);
  const result = order('15:10', stops);
  assert.deepEqual(policy.atNight(result.stops), []);
  assert.ok(result.stops.length >= 3 && result.stops.some(s => s.id === 'table'));
  assert.equal(order('10:00', stops).stops.length, 5, 'a morning has room for all of them');
});

test('the reader\'s own late museum stays, and so does the only one', () => {
  const evening = [stop('table', 'restaurant', 12.570, ['food']), stop('view', 'viewpoint', 12.571, ['scenic']), stop('bridge', 'bridge', 12.572, ['scenic']), stop('museum', 'museum', 12.573, ['museums'])];
  assert.ok(order('19:30', evening).stops.some(s => s.id === 'museum'), 'nothing else covers culture');
});

test('a wine bar comes after the sights and beside the dinner, not five hours into an empty afternoon', () => {
  // Trastevere as it was: 09:55 a bridge, 17:00 the bar, 18:00 a church, 18:30 the table.
  const day = [stop('villa', 'landmark', 12.570, ['museums']), stop('bridge', 'bridge', 12.575, ['museums']),
    stop('bar', 'wine-bar', 12.579, ['food']), stop('church', 'church', 12.580, ['museums']), stop('table', 'restaurant', 12.582, ['food'])];
  const result = order('10:00', day, { mealContext: { laterDay: true } });
  const at = id => result.stops.findIndex(({ id: own }) => own === id);
  assert.ok(at('church') < at('bar'), result.stops.map(({ id }) => id).join(' > '));
  assert.ok(result.geometry.estimatedKm <= chainKm(day) + 0.25, 'inside the order guard');
});

test('a day over by the afternoon takes a table or a sight before a bar that opens at five, unless bars were asked for', () => {
  const pool = [stop('museum', 'museum', 12.570, ['museums']), stop('gallery', 'gallery', 12.572, ['museums']), stop('table', 'restaurant', 12.574, ['food']),
    stop('bar', 'wine-bar', 12.576, ['food', 'bars']), stop('square', 'square', 12.577, ['museums'])]
    .map((item, at) => ({ item, score: item.id === 'bar' ? 9 : 5 - at / 10 }));
  const choose = preferences => selectBalancedDay({ rankedCandidates: pool, selected: pool.slice(0, 4).map(({ item }) => item), preferences,
    mealContext: { laterDay: true } }).map(({ id }) => id);
  assert.ok(!choose(['food', 'culture']).includes('bar'));
  assert.ok(choose(['food', 'culture', 'nightlife']).includes('bar'));
});
