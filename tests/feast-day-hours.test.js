'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSelectedDayHoursFact, evaluateOpeningHoursForWindow, feastDayAvailability, feastDayHours, normalizeSelectedDayHoursFact, planningWindows } =
  require('../server/place-candidates/opening-hours');
const { arrivalStatus, closureAtArrival, minimumStayMinutes } = require('../server/planner/arrival-estimate');
const { FEAST_COUNTRIES, feastName, isFeastDay } = require('../shared/feast-days.mjs');

const EVE = '2026-12-24', thursday = { weekday: 4 };
const weekly = value => buildSelectedDayHoursFact(value, thursday);
const museum = { kind: 'museum', selectedDayHours: feastDayHours(weekly('Tu-Su 10:00-18:00'), EVE) };

test('the feast days are the same everywhere and nothing else is one', () => {
  for (const date of [EVE, '2027-12-25', '2026-12-26', '2026-12-31', '2027-01-01']) assert.ok(isFeastDay(date), date);
  for (const date of ['2026-12-23', '2026-12-27', '2027-01-02', '12-24', undefined]) assert.ok(!isFeastDay(date), date);
  assert.equal(feastName(EVE, 'sv'), 'Julafton');
});

test('a country\'s own holidays are feast days there and nowhere else', () => {
  // Dates checked against public holiday calendars for 2026-2028.
  for (const [date, country, name] of [
    ['2027-03-26', 'se', 'Långfredagen'], ['2027-03-28', 'FR', 'Påskdagen'], ['2027-06-25', 'SE', 'Midsommarafton'], ['2027-11-06', 'SE', 'Alla helgons dag'],
    ['2027-07-14', 'FR', 'Nationaldagen'], ['2027-05-03', 'GR', 'Annandag påsk'], ['2028-04-17', 'GR', 'Annandag påsk'], ['2027-03-15', 'GR', 'Rena måndagen'],
    ['2027-11-25', 'US', 'Thanksgiving'], ['2025-04-26', 'NL', 'Kungens dag'], ['2027-05-31', 'GB', 'Allmän helgdag'], ['2027-02-06', 'KR', 'Månnyåret'],
    ['2027-03-10', 'TR', 'Eid al-fitr'], ['2026-09-21', 'IL', 'Jom kippur'], ['2027-01-07', 'RO', 'Allmän helgdag'], ['2027-01-07', 'RS', 'Ortodox juldag'],
  ]) assert.equal(feastName(date, 'sv', country), name, `${date} ${country}`);
  for (const [date, country] of [['2027-07-14', 'SE'], ['2027-07-14', null], ['2027-07-14', undefined], ['2027-05-03', 'FR'], ['2027-05-18', 'SE'],
    ['2027-03-26', 'IT'], ['2027-02-30', 'SE'], ['2027-07-14', 'constructor'], ['2027-07-14', 7]]) assert.ok(!isFeastDay(date, country), `${date} ${country}`);
});

test('Christmas is an ordinary working day in some countries, the new year is not', () => {
  assert.ok(!isFeastDay('2026-12-25', 'JP') && !isFeastDay('2026-12-24', 'TR'));
  assert.ok(isFeastDay('2027-01-02', 'JP') && isFeastDay('2026-12-31', 'JP') && isFeastDay('2026-12-25', 'KR'));
});

test('no country has so many feast days that ordinary hours stop meaning anything', () => {
  for (const country of FEAST_COUNTRIES) {
    let days = 0;
    for (let time = Date.UTC(2027, 0, 1); time < Date.UTC(2028, 0, 1); time += 86400000) days += isFeastDay(new Date(time).toISOString().slice(0, 10), country);
    assert.ok(days >= 4 && days <= 24, `${country}: ${days}`);
  }
});

test('a weekly schedule is no answer for Christmas Eve, but says the ordinary hours', () => {
  assert.deepEqual(normalizeSelectedDayHoursFact(museum.selectedDayHours), { status: 'unknown', all_day: false, windows: [],
    ordinary_status: 'known', ordinary_windows: [{ opens: '10:00', closes: '18:00' }], uncertainty: 'holiday_exceptions' });
  const ordinary = weekly('Tu-Su 10:00-18:00');
  assert.equal(feastDayHours(ordinary, '2026-12-23'), ordinary, 'the day before is an ordinary day');
});

test('always open and closed that weekday stay as the source says', () => {
  for (const value of ['24/7', 'Mo-We 10:00-18:00; Th-Su off']) assert.equal(feastDayHours(weekly(value), EVE).status, value === '24/7' ? 'known' : 'closed');
});

test('an unconfirmed day keeps the place, and an ended ordinary day still closes it', () => {
  const available = window => feastDayAvailability(evaluateOpeningHoursForWindow('Tu-Su 10:00-18:00', { ...thursday, ...window }), weekly('Tu-Su 10:00-18:00'), EVE);
  assert.deepEqual([available({}).eligible, available({}).status], [true, 'unknown']);
  assert.equal(available({ startMinute: 18 * 60 + 5 }).eligible, false);
});

test('half a source is refused; only a schedule that names none passes without one', () => {
  assert.equal(normalizeSelectedDayHoursFact({ ...museum.selectedDayHours, date: EVE }), null);
  assert.equal(normalizeSelectedDayHoursFact({ ...museum.selectedDayHours, uncertainty: 'unresolved_conditions' }), null);
});

test('the plan stays inside the ordinary hours and never calls the place open', () => {
  assert.deepEqual(planningWindows(museum.selectedDayHours), [{ opens: '10:00', closes: '18:00' }]);
  assert.equal(arrivalStatus(museum, 14 * 60).status, 'unknown');
  assert.equal(closureAtArrival(museum, 17 * 60 + 25), 'closed_on_arrival', 'no museum visit in 35 minutes');
  assert.equal(closureAtArrival({ ...museum, kind: 'church' }, 17 * 60 + 25), 'unproven');
  assert.equal(minimumStayMinutes(museum), 45);
});

// --- The day itself, built on a feast day -----------------------------------

const { compose, record, rows } = require('./helpers/day-composition-fixtures');
const eve = clock => ({ date: '2026-12-24', todayIsoDate: '2026-12-24', clock: () => new Date(clock) });
const open = (list, opening_hours) => list.map(place => ({ ...place, opening_hours }));

test('an afternoon on Christmas Eve keeps its time: no stop is placed in the morning', async () => {
  const pool = [...open(rows('cafe', 'cafe', 4), 'Mo-Su 10:00-22:00'), ...open(rows('museum', 'museum', 4, 2), 'Mo-Su 10:00-22:00')];
  const day = await compose(pool, ['coffee', 'culture'], eve('2026-12-24T14:00:00Z'));
  assert.ok(day.stops.length >= 3);
  assert.deepEqual(day.stops.filter(stop => ['morning', 'midday'].includes(stop.daypart)).map(stop => stop.id), []);
  assert.ok(day.stops.every(stop => stop.selected_day_hours?.status !== 'known'), 'the ordinary week is never the day\'s own hours');
});

test('Good Friday is unconfirmed in Stockholm and an ordinary Friday where nobody knows the country', async () => {
  const pool = open([...rows('museum', 'museum', 4), ...rows('cafe', 'cafe', 3, 2)], 'Mo-Su 10:00-20:00');
  const friday = { date: '2027-03-26', todayIsoDate: '2027-03-26', clock: () => new Date('2027-03-26T08:00:00Z') };
  const statuses = output => [...new Set(output.stops.map(stop => stop.selected_day_hours?.status))];
  assert.deepEqual(statuses(await compose(pool, ['culture'], { ...friday, countryCode: 'se' })), ['unknown']);
  assert.deepEqual(statuses(await compose(pool, ['culture'], friday)), ['known']);
});

test('a kitchen that ordinarily closes at three is not Christmas Eve\'s dinner', () => {
  const { createMealOrderPolicy } = require('../server/planner/meal-ordering');
  const table = (id, opens, closes) => ({ id, kind: 'restaurant', type: 'restaurant', lat: 55.6, lng: 13, coveredPreferences: ['food'],
    selectedDayHours: { status: 'unknown', all_day: false, windows: [], ordinary_status: 'known', ordinary_windows: [{ opens, closes }], uncertainty: 'holiday_exceptions' } });
  const lunch = table('lunch', '11:00', '15:00'), dinner = table('dinner', '17:00', '23:00');
  const park = { id: 'park', type: 'park', coveredPreferences: ['green'] };
  const policy = createMealOrderPolicy([lunch, park, dinner], { date: '2026-12-24', nowLocalIso: '2026-12-24T12:15:00', fullDay: true });
  assert.deepEqual(policy.score([lunch, park, dinner]), [1, 1, 0], 'lunch now, dinner later, neither confirmed');
  assert.deepEqual(policy.score([dinner, park, lunch]), [0, 0, 0]);
});
