'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOperatorVisitEnricher } = require('../server/place-candidates/operator-visit-evidence');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { parseSelectedPlaceHoursCalendar } = require('../server/place-candidates/selected-place-html-hours');
const { CALENDAR_CONTRACT, selectedHoursCalendarKey, normalizeSelectedHoursCalendar,
  projectSelectedHoursCalendar } = require('../server/place-candidates/opening-hours-calendar');

const row = { id: 'season-cache', name: 'Season Cache Museum', type: 'museum', website: 'https://season-cache.example/' };
const now = () => Date.parse('2026-10-01T08:00:00Z');
const page = seasonal => `<html><head><title>${row.name}</title></head><body><main><h1>${row.name}</h1><h2>Opening hours</h2>${seasonal ? '<p>October-April</p>' : ''}<p>Monday-Sunday 11:00-16:00</p></main></body></html>`;
const legacyKey = createHash('sha256').update(JSON.stringify([CALENDAR_CONTRACT, selectedHoursCalendarKey(row)])).digest('hex');
function oldYearRoundFact() {
  const fact = { ...parseSelectedPlaceHoursCalendar(page(false), row, { sourceUrl: row.website }),
    contract: CALENDAR_CONTRACT, identity_key: selectedHoursCalendarKey(row), observed_at: new Date(now()).toISOString() };
  assert.ok(normalizeSelectedHoursCalendar(fact, { record: row, now: now() }), 'legacy fixture is otherwise valid and fresh');
  assert.equal(projectSelectedHoursCalendar(fact, { date: '2027-06-01', timezone: 'Europe/Stockholm' }).status, 'known');
  return fact;
}
for (const mode of ['warm memory', 'persistent restart']) {
  test(`pre-revision all-year HTML calendar is not reused from ${mode}`, async t => {
    const dir = mode === 'persistent restart' ? fs.mkdtempSync(path.join(os.tmpdir(), 'parranda-season-revision-')) : null;
    if (dir) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const options = { namespace: 'selected-place-hours-v1', now, dir };
    let hoursCache = createSourceCache(options);
    const oldFact = oldYearRoundFact();
    hoursCache.set(legacyKey, oldFact);
    if (dir) hoursCache = createSourceCache(options);
    assert.deepEqual(hoursCache.peek(legacyKey), oldFact, 'old persisted evidence is actually available');
    let calls = 0;
    const factory = createOperatorVisitEnricher({ cache: createSourceCache(), hoursCache, now,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async () => { calls++; return new Response(page(true), { headers: { 'Content-Type': 'text/html' } }); },
    });
    const read = async date => (await factory.forRequest().enrichSelected([row], { selectedIds: [row.id], date }))[0];
    const summer = await read('2027-06-01');
    assert.equal(projectSelectedHoursCalendar(summer.selected_hours_calendar, { date: '2027-06-01', timezone: 'Europe/Stockholm' }).status, 'unknown', 'old unscoped hours cannot leak through the cache');
    assert.equal(calls, 1, 'a bounded fresh read replaces the outdated interpretation');
    const winter = await read('2026-12-01');
    assert.equal(projectSelectedHoursCalendar(winter.selected_hours_calendar, { date: '2026-12-01', timezone: 'Europe/Stockholm' }).status, 'known');
    assert.equal(calls, 1, 'newly parsed calendar still caches normally across dates');
    assert.deepEqual(hoursCache.peek(legacyKey), oldFact, 'migration ignores old facts without deleting or renewing them');
  });
}

test('failed refresh cannot fall back to pre-revision all-year HTML facts', async () => {
  const hoursCache = createSourceCache({ now });
  hoursCache.set(legacyKey, oldYearRoundFact());
  let calls = 0;
  const factory = createOperatorVisitEnricher({ cache: createSourceCache(), hoursCache, now,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    fetcher: async () => { calls++; throw new Error('injected source unavailable'); },
  });
  const [result] = await factory.forRequest().enrichSelected([row], { selectedIds: [row.id], date: '2027-06-01' });
  assert.equal(result.selected_hours_calendar, undefined);
  assert.equal(result.opening_hours, undefined);
  assert.equal(calls, 1);
});
