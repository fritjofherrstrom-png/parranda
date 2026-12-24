'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSelectedPlaceHoursCalendar } = require('../server/place-candidates/selected-place-html-hours');
const { CALENDAR_CONTRACT, selectedHoursCalendarKey, projectSelectedHoursCalendar } = require('../server/place-candidates/opening-hours-calendar');

const record = { id: 'season-house', name: 'Season House', type: 'museum', website: 'https://owner.example/season-house' };
const page = body => `<html><head><title>Season House – Owner</title></head><body><main><h1>Season House</h1><h2>Opening hours</h2>${body}</main></body></html>`;
const week = '<p>Monday-Sunday 11:00-16:00</p>';
const content = body => parseSelectedPlaceHoursCalendar(page(body), record, { sourceUrl: record.website });
function day(body, date) {
  const facts = content(body);
  return projectSelectedHoursCalendar(facts && { ...facts, contract: CALENDAR_CONTRACT,
    identity_key: selectedHoursCalendarKey(record), observed_at: '2026-10-01T08:00:00.000Z' },
  { date, timezone: 'Europe/Stockholm' });
}
function known(body, date) {
  const result = day(body, date);
  assert.equal(result.status, 'known', date);
  assert.deepEqual(result.selected_day_hours.windows, [{ opens: '11:00', closes: '16:00' }], date);
  assert.equal(result.selected_day_hours.source_url, record.website);
}
function unknown(body, date) {
  const result = day(body, date);
  assert.equal(result.status, 'unknown', date);
  assert.equal(result.eligible, true, 'unknown is not evidence of closure');
  assert.equal(result.selected_day_hours, undefined, 'no invented selected-day fact');
}

for (const [label, tag] of [['October-April', 'p'], ['Oktober–april', 'h3']]) {
  test(`${label} scopes explicit weekdays across the year, including both month boundaries`, () => {
    const body = `<${tag}>${label}</${tag}>` + week;
    assert.deepEqual(content(body)?.rules[0].validity, { kind: 'annual', from: '10-01', through: '04-30' });
    for (const date of ['2026-10-01', '2026-12-30', '2027-01-02', '2027-04-30', '2028-02-29']) known(body, date);
    for (const date of ['2026-12-31', '2027-01-01']) unknown(body, date);
    for (const date of ['2026-09-30', '2027-05-01', '2027-09-30']) unknown(body, date);
  });
}
for (const label of ['May-September', 'Maj—september']) {
  test(`${label} is limited to inclusive same-year whole months`, () => {
    const body = `<p>${label}</p>` + week;
    assert.deepEqual(content(body)?.rules[0].validity, { kind: 'annual', from: '05-01', through: '09-30' });
    for (const date of ['2027-05-01', '2027-09-30']) known(body, date);
    for (const date of ['2027-04-30', '2027-10-01']) unknown(body, date);
  });
}
for (const label of ['January-February', 'November–februari']) {
  test(`${label} includes the actual February end in common and leap years`, () => {
    const body = `<h3>${label}</h3>` + week;
    assert.equal(content(body)?.rules[0].validity.through, '02-29');
    for (const date of ['2027-02-28', '2028-02-28', '2028-02-29']) known(body, date);
    for (const date of ['2027-03-01', '2028-03-01']) unknown(body, date);
  });
}
test('partial seasonal weekdays neither invent missing weekdays nor leak into another season', () => {
  const body = '<p>October-April</p><p>Monday 11:00-16:00</p>';
  known(body, '2026-10-05');
  unknown(body, '2026-10-06');
  unknown(body, '2027-06-07');
});
test('separate month-only seasons retain their respective windows', () => {
  const body = '<h3>October-April</h3>' + week + '<h3>May-September</h3><p>Monday-Sunday 18:00-23:00</p>';
  known(body, '2027-04-30');
  assert.deepEqual(day(body, '2027-05-01').selected_day_hours?.windows, [{ opens: '18:00', closes: '23:00' }]);
});
for (const label of ['Usually October-April', 'October-April except school breaks', 'October through April', 'October', 'Från oktober']) {
  test(`unsupported month condition remains unknown: ${label}`, () => {
    const body = `<p>${label}</p>` + week;
    for (const date of ['2026-10-01', '2027-06-01']) unknown(body, date);
  });
}
for (const label of ['1oktober–30april', '1October-30April', 'oktober2026-april2027', 'October2026-April2027']) {
  for (const date of ['2026-12-01', '2027-06-01']) {
    test(`unsupported numeric month condition remains unknown: ${label} on ${date}`, () => {
      unknown(`<p>${label}</p>` + week, date);
    });
  }
}
test('a month condition in an unsupported container cannot disappear and lend all-year hours', () => {
  unknown('<div>October-April</div>' + week, '2027-06-01');
});
test('a qualified period cannot disappear inside unresolved late-weekday prose', () => {
  const body = week + '<h3>Late hours</h3><p>Tuesday</p><p>Usually October-April</p>';
  unknown(body, '2026-10-01'); // Thursday is outside the late-hours weekday caveat.
});
test('month-only season plus bare hours does not infer a week', () => {
  const body = '<h3>October-April</h3><p>11:00-16:00</p>';
  assert.equal(content(body), null);
  unknown(body, '2026-10-01');
});
test('existing numbered annual and absolute period grammar stays intact', () => {
  const annual = '<p>15 October - 15 April</p>' + week;
  known(annual, '2026-10-15');
  unknown(annual, '2026-10-14');
  known(annual, '2027-04-15');
  unknown(annual, '2027-04-16');
  const absolute = '<p>1 October 2026 - 30 April 2027</p>' + week;
  known(absolute, '2027-04-30');
  unknown(absolute, '2027-10-01');
});
