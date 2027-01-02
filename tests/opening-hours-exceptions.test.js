const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLocalDayAvailabilityWindow, buildSelectedDayHoursFact, evaluateOpeningHoursForWindow,
  isAlwaysClosedOpeningHours } = require('../server/place-candidates/opening-hours');

const on = (hours, date) => evaluateOpeningHoursForWindow(hours,
  buildLocalDayAvailabilityWindow({ requestedDate: date, nowLocalIso: '2026-12-01T09:00:00' })).status;
const [OPEN, CLOSED, UNKNOWN] = ['available_in_window', 'closed_for_window', 'unknown'];

test('a week with named dates is read on every other day', () => {
  const museum = 'Mo off; Tu-Su 10:00-18:00; Jan 01,06 off';
  assert.equal(on(museum, '2027-01-11'), CLOSED, 'an ordinary Monday');
  assert.equal(on(museum, '2027-01-12'), OPEN, 'a Tuesday');
  assert.equal(on(museum, '2027-01-06'), CLOSED, 'the named Wednesday');
  assert.equal(on(museum, '2027-01-07'), OPEN);
  assert.deepEqual(buildSelectedDayHoursFact(museum, { weekday: 2, date: '2027-01-12' }).windows, [{ opens: '10:00', closes: '18:00' }]);
});

test('ranges, months and a range over New Year name their dates', () => {
  assert.equal(on('Mo-Su 10:00-18:00; Dec 24-26 off', '2026-12-25'), CLOSED);
  assert.equal(on('Mo-Su 10:00-18:00; Dec 24-26 off', '2026-12-27'), OPEN);
  assert.equal(on('Mo-Su 10:00-18:00; Dec 24-Jan 01: closed', '2027-01-01'), CLOSED);
  assert.equal(on('Mo-Su 10:00-18:00; Dec 25,Jan 01 off', '2027-01-01'), CLOSED);
  assert.equal(on('Mo-Su 10:00-18:00; Dec 25,Jan 01 off', '2026-12-26'), OPEN);
  assert.equal(on('Mo-Su 10:00-18:00; Nov-Mar off', '2027-02-10'), CLOSED);
  assert.equal(on('Mo-Su 10:00-18:00; Nov-Mar off', '2027-04-01'), OPEN);
});

test('other hours on a named date are its own; a closure a later rule may undo stays unknown', () => {
  assert.equal(on('Mo-Su 10:00-18:00; Dec 24 10:00-14:00', '2026-12-24'), OPEN);
  assert.deepEqual(buildSelectedDayHoursFact('Mo-Su 10:00-18:00; Dec 24 10:00-14:00', { weekday: 4, date: '2026-12-24' }).windows, [{ opens: '10:00', closes: '14:00' }]);
  assert.equal(on('Mo-Su 10:00-18:00; Dec 24 10:00-14:00', '2026-12-23'), OPEN);
  assert.equal(on('Dec 25 off; Mo-Su 10:00-18:00', '2026-12-25'), UNKNOWN);
});

test('a night that began on a named date does not run on into the next', () => {
  assert.equal(on('Mo-Su 20:00-02:00; Dec 24 off', '2026-12-24'), OPEN, 'the night before still ends that morning');
  assert.deepEqual(buildSelectedDayHoursFact('Mo-Su 20:00-02:00; Dec 24 off', { weekday: 4, date: '2026-12-24' }).windows, [{ opens: '00:00', closes: '02:00' }]);
  assert.deepEqual(buildSelectedDayHoursFact('Mo-Su 20:00-02:00; Dec 24 off', { weekday: 5, date: '2026-12-25' }).windows, [{ opens: '20:00', closes: '24:00' }]);
  assert.deepEqual(buildSelectedDayHoursFact('Mo-Su 20:00-02:00; Dec 24 20:00-23:00', { weekday: 5, date: '2026-12-25' }).windows, [{ opens: '20:00', closes: '24:00' }]);
});

test('closed on public holidays leaves the week readable; holiday hours do not', () => {
  assert.equal(on('Tu-Su 10:00-18:00; Mo off; PH off', '2027-01-12'), OPEN);
  assert.equal(on('Tu-Su 10:00-18:00; Mo off; PH off', '2027-01-11'), CLOSED);
  assert.equal(on('Mo-Su 10:00-18:00; PH 12:00-16:00', '2027-01-12'), UNKNOWN);
});

test('without a date nothing is said, and any other rule still leaves it all unread', () => {
  const museum = 'Mo off; Tu-Su 10:00-18:00; Jan 01 off';
  assert.equal(evaluateOpeningHoursForWindow(museum, { weekday: 1 }).status, UNKNOWN);
  assert.equal(buildSelectedDayHoursFact(museum, { weekday: 1 }), null);
  assert.equal(buildSelectedDayHoursFact(museum, { weekday: 1, date: '2027-01-12' }), null, 'a weekday that is not the date\'s');
  for (const rule of ['easter off', 'Dec 24-Jan off', 'Foo 12 off', 'Jan 45 off', 'Apr-Foo Mo-Su 10:00-20:00', 'week 1-10 off', 'Jan 01 off "call"']) {
    assert.equal(on(`Mo-Su 10:00-18:00; ${rule}`, '2027-01-12'), UNKNOWN, rule);
  }
  assert.equal(on('Dec 25 off', '2026-12-25'), UNKNOWN, 'a date alone is no week');
});

test('dates with other hours do not make a place closed for good', () => {
  assert.equal(isAlwaysClosedOpeningHours('Mo-Su off'), true);
  assert.equal(isAlwaysClosedOpeningHours('Mo-Su off; Dec 24 10:00-14:00'), false);
});
