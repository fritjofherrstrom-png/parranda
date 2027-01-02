'use strict';
// Hours that hold for part of the year, as the map writes them: a garden's
// summer, a market's autumn, a Christmas market. Read for the chosen date.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLocalDayAvailabilityWindow, buildSelectedDayHoursFact, evaluateOpeningHoursForWindow, isAlwaysClosedOpeningHours } = require('../server/place-candidates/opening-hours');

const weekdayOf = date => new Date(`${date}T12:00:00Z`).getUTCDay();
const on = (hours, date) => {
  const fact = buildSelectedDayHoursFact(hours, { weekday: weekdayOf(date), date });
  const { status } = evaluateOpeningHoursForWindow(hours, buildLocalDayAvailabilityWindow({ requestedDate: date, nowLocalIso: '2026-01-01T09:00:00' }));
  const said = !fact ? 'unknown' : fact.windows.map(({ opens, closes }) => `${opens}-${closes}`).join(',') || 'closed';
  assert.equal(status, { unknown: 'unknown', closed: 'closed_for_window' }[said] || 'available_in_window', `${hours} ${date}: both answers agree`);
  return said;
};
const week = (hours, monday) => Array.from({ length: 7 }, (_, day) => on(hours, new Date(Date.parse(`${monday}T12:00:00Z`) + day * 864e5).toISOString().slice(0, 10)));

// 13 July 2026 and 11 January 2027 are Mondays.
const [SUMMER, WINTER] = ['2026-07-13', '2027-01-11'];
const all = said => Array(7).fill(said);

test('each part of the year has its own week', () => {
  const garden = 'May-Sep Mo-Su 10:00-20:00; Oct-Apr Sa-Su 11:00-16:00';
  assert.deepEqual(week(garden, SUMMER), all('10:00-20:00'));
  assert.deepEqual(week(garden, WINTER), [...Array(5).fill('closed'), '11:00-16:00', '11:00-16:00']);
  assert.equal(on(garden, '2026-09-30'), '10:00-20:00', 'the last day of a month that ends a season');
  assert.equal(on(garden, '2026-10-01'), 'closed', 'a Thursday in October');
  for (const same of ['May-Sep: Mo-Su 10:00-20:00; Oct-Apr: Sa-Su 11:00-16:00', 'May - Sep Mo-Su 10:00 - 20:00, Oct-Apr Sa,Su 11:00-16:00', 'May-Sep 10:00-20:00; Oct-Apr:Sa-Su 11:00-16:00']) {
    assert.deepEqual([week(same, SUMMER), week(same, WINTER)], [week(garden, SUMMER), week(garden, WINTER)], same);
  }
});

test('a season may begin and end on a date, and run over New Year', () => {
  const market = 'Apr 24-Sep 20: Fr-Sa 19:00-00:00';
  assert.equal(on(market, '2026-04-24'), '19:00-24:00', 'the first Friday');
  assert.equal(on(market, '2026-09-19'), '19:00-24:00', 'the last Saturday');
  assert.equal(on(market, '2026-07-15'), 'closed', 'a Wednesday in the season');
  const rink = 'Nov 15-Mar 01 Mo-Su 10:00-22:00; Mar 02-Nov 14 off';
  assert.deepEqual(['2026-11-15', '2026-12-30', '2027-01-02', '2027-03-01'].map(date => on(rink, date)), Array(4).fill('10:00-22:00'));
  assert.deepEqual(['2026-11-14', '2027-03-02'].map(date => on(rink, date)), ['closed', 'closed']);
});

test('outside the seasons it names a place is closed only when the text says so', () => {
  assert.equal(on('May-Oct Sa 09:30-12:30', '2027-01-16'), 'unknown');
  assert.equal(on('May-Oct Sa 09:30-12:30; Nov-Apr off', '2027-01-16'), 'closed');
  assert.equal(on('Jan-Apr off; May-Nov Sa 08:00-12:00; Dec off', '2026-12-05'), 'closed');
  assert.equal(on('May-Sep Mo-Su 10:00-20:00; Jan Mo off', '2027-01-12'), 'unknown', 'a closed Monday says nothing about the Tuesday');
});

test('an ordinary week gives way to the hours of a season or a date', () => {
  const baths = 'Mo-Su 10:00-18:00; Jun-Aug 09:00-21:00; Dec 24,31 10:00-14:00; Jan 01 off';
  assert.deepEqual(['2026-05-31', '2026-06-01', '2026-12-24', '2026-12-31', '2027-01-01'].map(date => on(baths, date)),
    ['10:00-18:00', '09:00-21:00', '10:00-14:00', '10:00-14:00', 'closed']);
  const market = 'Th 08:00-12:30; Fr 16:00-20:00; Nov-Mar Fr 16:00-19:30';
  assert.deepEqual([on(market, '2027-01-14'), on(market, '2027-01-15'), on(market, '2026-07-17')], ['08:00-12:30', '16:00-19:30', '16:00-20:00']);
  assert.equal(on('Jun-Sep Mo-Fr 06:00-14:00; Jun-Sep Tu,Th off', '2026-07-14'), 'closed');
});

test('a week after a season may belong to it or to the whole year, and is read only where both say the same', () => {
  const halls = 'Apr-Sep: Mo-Sa 05:00-19:00; Su 05:00-14:00; Oct-Mar Mo-Sa 06:00-17:00; Su 06:00-14:00';
  assert.equal(on(halls, '2026-07-18'), '05:00-19:00');
  assert.equal(on(halls, '2026-07-19'), 'unknown', 'five o\'clock or six');
  assert.equal(on(halls, '2027-01-17'), '06:00-14:00');
  const market = 'May-Oct: Tu 10:00-18:00; We 10:00-18:00; Sa 08:00-16:00';
  assert.deepEqual([on(market, '2026-07-15'), on(market, '2026-07-16')], ['10:00-18:00', 'closed']);
  assert.equal(on(market, '2027-01-13'), 'unknown', 'not open on Wednesdays in winter for certain');
  const museum = 'Oct-May: Tu-Su 10:00-16:00; Jun-Sep: Tu-Su 13:00-19:00; Mo off';
  assert.deepEqual([on(museum, SUMMER), on(museum, WINTER)], ['closed', 'closed']);
  assert.equal(on('Apr-Oct: Mo-Su 10:00-20:00; Nov-Mar: Tu-Su 10:00-17:00; Mo off', SUMMER), 'unknown');
});

test('a rule that undoes a narrower one before it is not trusted on those days', () => {
  assert.equal(on('Dec 25 off; Jun-Dec Mo-Su 10:00-18:00', '2026-12-25'), 'unknown');
  assert.equal(on('Dec 25 off; Jun-Dec Mo-Su 10:00-18:00', '2026-12-28'), '10:00-18:00');
  assert.equal(on('Jun-Aug 10:00-20:00; Mo-Su 10:00-18:00', SUMMER), 'unknown');
  assert.equal(on('Mo off; Tu-Su 10:00-18:00; Jun-Aug 10:00-20:00', SUMMER), 'unknown', 'perhaps still closed on Mondays');
  assert.equal(on('Mo off; Tu-Su 10:00-18:00; Jun-Aug 10:00-20:00', '2026-07-14'), '10:00-20:00');
  assert.equal(on('Dec 05-18: Su-Fr 11:30-21:30, Fr-Sa 11:30-22:00', '2026-12-11'), 'unknown', 'two closing times for the Friday');
});

test('a night in the season runs on into the morning, and not out of a closed one', () => {
  const night = 'May-Sep Fr-Sa 20:00-02:00; Oct-Apr off';
  assert.deepEqual(week(night, SUMMER), ['closed', 'closed', 'closed', 'closed', '20:00-24:00', '00:00-02:00,20:00-24:00', '00:00-02:00']);
  assert.equal(on('May-Sep Mo-Su 20:00-02:00; Oct-Apr Mo-Su 18:00-23:00', '2026-10-01'), '00:00-02:00,18:00-23:00');
  assert.equal(on('May-Sep Mo-Su 20:00-02:00', '2026-05-01'), '20:00-24:00', 'nothing is said of the night before the season');
});

test('public holidays keep a closed day open to question, and nothing else', () => {
  const museum = 'Apr-Oct Tu-Su,PH 10:00-17:00; Nov-Mar Sa-Su 10:00-16:00; PH off';
  assert.equal(on(museum, '2026-07-14'), '10:00-17:00');
  assert.equal(on(museum, SUMMER), 'unknown', 'the Monday may be a holiday');
  assert.equal(on(museum, WINTER), 'closed');
});

test('what is not fully understood leaves the whole text unread', () => {
  for (const rule of ['May-Sep Mo-Su 10:00-sunset', 'May-Sep Su[1] 10:00-16:00', 'May-Sep Mo-Su 10:00+', 'May-Sep Mo-Su 10:00-18:00 "by appointment"', '2026 May-Sep Mo-Su 10:00-18:00',
    'week 20-40 Mo-Su 10:00-18:00', 'May-Foo Mo-Su 10:00-18:00', 'May 32-Sep Mo-Su 10:00-18:00', 'easter-Oct Mo-Su 10:00-18:00', 'May-Sep SH 10:00-18:00', 'May-Sep Mo-Su 10:00-18:00 || "ask"', 'May-Sep']) {
    assert.equal(on(rule, SUMMER), 'unknown', rule);
    assert.equal(on(`Oct-Apr Mo-Su 10:00-16:00; ${rule}`, WINTER), 'unknown', `with a rule that is understood: ${rule}`);
  }
});

test('without the date, or with another weekday than the date\'s, nothing is said', () => {
  const garden = 'May-Sep Mo-Su 10:00-20:00; Oct-Apr off';
  assert.equal(buildSelectedDayHoursFact(garden, { weekday: 1 }), null);
  assert.equal(buildSelectedDayHoursFact(garden, { weekday: 2, date: SUMMER }), null);
  assert.equal(evaluateOpeningHoursForWindow(garden, { weekday: 1 }).status, 'unknown');
  assert.equal(isAlwaysClosedOpeningHours('May-Sep Mo-Su off; Oct-Apr Mo-Su 10:00-16:00'), false);
});
