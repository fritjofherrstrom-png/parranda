'use strict';
// Two ways an ordinary finished day lost its share link:
//  1. one Live row whose source address cannot be witnessed refused the whole day;
//  2. finished days nobody shared used up the weekly store for everyone else.
// The witness check itself is right and stays: such rows are left out and counted.
require('./helpers/file-deadline');
require('./helpers/no-live-network');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setup, request, originalBody, accepted } = require('./published-day-live-publication.test');
const { createSharedDayStore } = require('../server/planner/shared-day-store');
const { dayStorage } = require('./helpers/published-day-storage');
const { resolveDefaultEventSupply, collectAnchorEvents } = require('../server/place-candidates/agnostic-event-supply');
const { isPublicSourceDestination } = require('../server/lib/public-source-destination');
const { liveDestinationRetention } = require('../server/place-candidates/live-source-destination-evidence');
const { LIVE_COLLECTION_READ } = require('../server/planner/live-completion');

const DATE = '2026-09-26';
const NOW = `${DATE}T10:00:00.000Z`;
const ANCHOR = { lat: 41.9, lng: 12.49 };
const CONTEXT = { locality: 'Roma', county: 'Roma', region: 'Lazio', country: 'Italia', country_code: 'it' };
const CAPTURE = path.join(__dirname, 'fixtures', 'sitevision-2026-09-26');
const captured = JSON.parse(readFileSync(path.join(CAPTURE, 'manifest.json'), 'utf8')).sources.find(source => source.name === 'malmo');
const pages = new Map([captured.listing, ...captured.details].filter(page => page.file)
  .map(page => [page.url, readFileSync(path.join(CAPTURE, page.file), 'utf8')]));
// The reviewed municipal source on its real captured pages, placed over the
// harness anchor. Its public event pages are addressed as page.html?id=…&title=….
const MUNICIPAL = { ...require('../config/reviewed-event-feeds.json').find(feed => feed.endpoint === captured.listing.url), bbox: [12, 41, 13, 42] };
const COUNTRY = { isoCode: 'IT', officialLanguages: ['IT'], name: [{ language: 'IT', text: 'Italia' }] };
const HOLIDAY = { id: 'national', startDate: '2026-09-28', endDate: '2026-09-28', type: 'Public', name: [{ language: 'IT', text: 'Festa nazionale' }],
  regionalScope: 'National', temporalScope: 'FullDay', nationwide: true, subdivisions: [], groups: [], tags: [] };

async function transport(input) {
  const url = String(input);
  if (pages.has(url)) return { ok: true, status: 200, url, text: async () => pages.get(url) };
  if (url === 'https://openholidaysapi.org/Countries') return new Response(JSON.stringify([COUNTRY]));
  if (url.startsWith('https://openholidaysapi.org/Subdivisions?')) return new Response(JSON.stringify([{ code: 'IT-LA', name: [{ language: 'IT', text: 'Lazio' }] }]));
  if (url.startsWith('https://openholidaysapi.org/PublicHolidays?')) return new Response(JSON.stringify([HOLIDAY]));
  throw new Error('outside the capture'); // an organizer page that did not answer
}
function realSupply(feeds, extraEnv = {}, collected = () => {}) {
  return resolveDefaultEventSupply({ PARRANDA_AGNOSTIC_EVENTS: 'enabled', PARRANDA_EVENT_READER: 'disabled',
    PARRANDA_REQUEST_TIME_EVENT_DISCOVERY: 'disabled', PARRANDA_EVENT_FEEDS: JSON.stringify(feeds), ...extraEnv },
  { eventReader: null, requestTimeDiscovery: null, marketLoader: async () => [], venueResolver: async () => [],
    collectEvents: async options => { try { return await collectAnchorEvents({ ...options, fetcher: transport }); } finally { collected(); } } });
}
const rowsOf = live => [...live.tonight, ...live.this_week, ...(live.browse?.tonight?.more || []), ...(live.browse?.this_week?.more || [])];
const unproven = live => rowsOf(live).filter(row => !isPublicSourceDestination(row.source_url));

async function finishedDay(t, feeds, context = CONTEXT) {
  const stored = [];
  const h = await setup(t, { put: async value => {
    stored.push(value);
    return { state: 'ready', snapshot: { version: 1, ref: 'a'.repeat(48), created_at: NOW, expires_at: '2026-10-03T10:00:00.000Z' } };
  }, appOptions: { clock: Object.assign(() => new Date(NOW), { now: () => NOW }), eventSupply: realSupply(feeds),
    placeResolver: async () => [{ label: 'Roma, Italia', ...ANCHOR, confidence: 'high', provenance: 'offline_fixture',
      timezone: 'Europe/Rome', osm_class: 'place', osm_ref: 'relation/41485', admin_context: context }] } });
  const original = await request(h.server, { body: originalBody(DATE) });
  accepted(original.body);
  const token = original.body.live_completion?.token;
  if (!token) return { body: original.body, stored };
  let reply;
  for (let i = 0; i < 200; i++) {
    reply = await request(h.server, { url: '/api/planner-live-completion', body: { token } });
    if (reply.status !== 202) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(reply.status, 200);
  return { body: reply.body, stored };
}
function sharedWithoutUnprovenRows({ body, stored }) {
  assert.equal(body.day_snapshot?.state, 'ready', 'an ordinary finished day must be shareable');
  assert.equal(stored.length, 1);
  const saved = JSON.stringify(stored[0]), live = body.live_events, shared = stored[0].result.live_events;
  const omitted = new Set(unproven(live).map(row => row.id)).size;
  assert.ok(omitted > 0);
  assert.equal(body.day_snapshot.omitted_live_event_count, omitted, 'the sender is told');
  assert.equal(shared.omitted_event_count, omitted, 'the recipient is told');
  assert.deepEqual(rowsOf(shared).map(row => row.id), rowsOf(live).filter(row => !unproven(live).includes(row)).map(row => row.id), 'every proven row stays');
  for (const key of ['tonight', 'this_week']) assert.equal(shared.browse[key].ranked_event_count, live.browse[key].ranked_event_count);
  for (const row of unproven(body.live_events)) {
    assert.ok(!saved.includes(JSON.stringify(row.source_url)), 'an unproven address never enters the shared copy');
    assert.ok(!saved.includes(JSON.stringify(row.title)), 'an unproven row never enters the shared copy');
  }
}

test('a day without such rows is shared whole and says nothing about missing ones', async t => {
  const day = await finishedDay(t, [], null);
  assert.deepEqual(rowsOf(day.body.live_events), []);
  assert.equal(day.body.day_snapshot?.state, 'ready');
  assert.equal(day.body.day_snapshot.omitted_live_event_count, undefined);
  assert.equal(day.stored[0].result.live_events.omitted_event_count, undefined);
});

test('a day whose only Live rows are a public holiday can still be shared', async t => {
  const day = await finishedDay(t, []);
  assert.deepEqual([...new Set(rowsOf(day.body.live_events).map(row => row.title))], ['Festa nazionale']);
  assert.equal(unproven(day.body.live_events).length, rowsOf(day.body.live_events).length);
  sharedWithoutUnprovenRows(day);
});

test('a day with municipal event pages addressed by query can still be shared', async t => {
  const day = await finishedDay(t, [MUNICIPAL]);
  const municipal = rowsOf(day.body.live_events).filter(row => row.source_provider_id === MUNICIPAL.id);
  assert.ok(municipal.some(row => /\?id=/.test(row.source_url)), 'the captured query-addressed pages reached Live');
  sharedWithoutUnprovenRows(day);
});

test('these rows never had a witness; the disk cache returns exactly the claims it was given', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ordinary-day-witness-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const args = { anchor: ANCHOR, placeContext: CONTEXT, now: NOW, selectedDate: DATE, preferences: ['culture'] };
  let done; const settled = new Promise(resolve => { done = resolve; });
  const pending = await realSupply([MUNICIPAL], { PARRANDA_CACHE_DIR: directory }, () => done())(args);
  await settled;
  let fresh = pending[LIVE_COLLECTION_READ]();
  for (let i = 0; fresh.pending && i < 200; i++) { await new Promise(resolve => setTimeout(resolve, 10)); fresh = pending[LIVE_COLLECTION_READ](); }
  const original = liveDestinationRetention(fresh).claims;
  // A second process-like supply: new objects, no collector, the same disk.
  const replay = resolveDefaultEventSupply({ PARRANDA_AGNOSTIC_EVENTS: 'enabled', PARRANDA_EVENT_READER: 'disabled',
    PARRANDA_REQUEST_TIME_EVENT_DISCOVERY: 'disabled', PARRANDA_EVENT_FEEDS: JSON.stringify([MUNICIPAL]), PARRANDA_CACHE_DIR: directory },
  { eventReader: null, requestTimeDiscovery: null, marketLoader: async () => [], venueResolver: async () => [],
    collectEvents: () => { throw new Error('no acquisition'); } });
  let cached;
  for (let i = 0; i < 200; i++) { cached = await replay(args); if (!cached.pending) break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.ok(!cached.pending, 'answered from disk');
  assert.deepEqual(liveDestinationRetention(cached).claims, original, 'nothing is lost through the cache');
  assert.ok(original.some(claim => claim.input === null));
  for (const claim of original) if (claim.input) assert.ok(isPublicSourceDestination(claim.input.loc));
});

test('a query address stays without publication authority', () => {
  for (const url of [captured.details[0].url, 'https://openholidaysapi.org/PublicHolidays?countryIsoCode=SE&validFrom=2026-12-22&validTo=2026-12-31',
    'https://events.example.org/programme/concert?ticket=private']) assert.equal(isPublicSourceDestination(url), false);
});

test('finished days nobody shared leave room for the visitor who does share', async t => {
  const directory = await dayStorage(t);
  if (!directory) return;
  const clock = () => Date.parse(NOW), maxEntries = 3; // shipped: 256 in each space
  const store = createSharedDayStore({ directory, clock, finished: { maxEntries }, shared: { maxEntries } });
  const h = await setup(t, { appOptions: { clock: Object.assign(() => new Date(NOW), { now: () => NOW }), eventSupply: null, publishedDayStore: store } });
  const plan = async () => { const day = await request(h.server, { body: originalBody(DATE) }); accepted(day.body); return day.body.day_snapshot; };
  for (let visitor = 0; visitor < maxEntries * 2; visitor++) assert.equal((await plan()).state, 'ready');
  assert.deepEqual(await fs.readdir(directory), ['finished-days-v1'], 'unshared days never touch the space for shared days');
  const mine = await plan();
  const shared = await request(h.server, { url: `/api/shared-days/${mine.ref}` });
  assert.equal(shared.status, 200);
  assert.deepEqual([shared.body.ref, shared.body.expires_at], [mine.ref, '2026-10-03T10:00:00.000Z']);
  for (let visitor = 0; visitor < maxEntries * 2; visitor++) await plan();
  const read = await request(h.server, { method: 'GET', url: `/api/shared-days/${mine.ref}` });
  assert.equal(read.status, 200, 'the sent link outlives everybody else\'s days');
});

test('a day that rests on an unproven event is still refused', () => {
  const { liveForSharing } = require('../server/planner/published-live-rows');
  const row = { id: 'event', source_provider_id: 'calendar', live_occurrence_id: 'live:whole', occurrences: [{ id: 'child', live_occurrence_id: 'live:child' }] };
  const live = { tonight: [row], this_week: [] };
  const day = stop => ({ days: [{ primary_route: { main_stops: [{ id: 'museum' }, ...(stop ? [stop] : [])] } }], live_events: live });
  const free = liveForSharing(day(), { liveEventChoices: [] });
  assert.deepEqual([free.omitted, free.live.tonight, live.tonight], [1, [], [row]], 'an unused row is left out of the copy only');
  for (const id of ['event', 'child']) assert.equal(liveForSharing(day({ id: 'stop', event_id: id }), {}), null, 'a stop');
  for (const id of ['live:whole', 'live:child']) {
    assert.equal(liveForSharing(day({ id: 'stop', live_occurrence_id: id }), {}), null, 'a stop');
    const evening = facts => ({ ...day(), place_structure: { district_day: { evening_event: { live_occurrence_id: id, ...facts } } } });
    assert.equal(liveForSharing(evening({ woven_into_route: true }), {}), null, 'the evening event the route goes to');
    assert.equal(liveForSharing(evening(), {}).changes.place_structure.district_day.evening_event, null, 'a tip beside the day is left out with its row');
    assert.equal(liveForSharing(day(), { liveEventChoices: [{ occurrence_id: id, action: 'remove' }] }), null, 'a choice the visitor made');
  }
});
