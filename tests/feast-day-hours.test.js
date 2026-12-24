'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSelectedDayHoursFact, evaluateOpeningHoursForWindow, feastDayAvailability, feastDayHours, normalizeSelectedDayHoursFact, planningWindows } =
  require('../server/place-candidates/opening-hours');
const { arrivalStatus, closureAtArrival, minimumStayMinutes } = require('../server/planner/arrival-estimate');
const { feastName, isFeastDay } = require('../shared/feast-days.mjs');

const EVE = '2026-12-24', thursday = { weekday: 4 };
const weekly = value => buildSelectedDayHoursFact(value, thursday);
const museum = { kind: 'museum', selectedDayHours: feastDayHours(weekly('Tu-Su 10:00-18:00'), EVE) };

test('the feast days are the same everywhere and nothing else is one', () => {
  for (const date of [EVE, '2027-12-25', '2026-12-26', '2026-12-31', '2027-01-01']) assert.ok(isFeastDay(date), date);
  for (const date of ['2026-12-23', '2026-12-27', '2027-01-02', '12-24', undefined]) assert.ok(!isFeastDay(date), date);
  assert.equal(feastName(EVE, 'sv'), 'Julafton');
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
