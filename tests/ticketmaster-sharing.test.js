'use strict';
require('./helpers/no-live-network');
const test = require('node:test');
const assert = require('node:assert/strict');
const { collectAnchorEvents, resolveDefaultEventSupply } = require('../server/place-candidates/agnostic-event-supply');
const { shapeCollectedLiveEvents } = require('../server/place-candidates/live-event-query');
const { publicLiveSourceUrls } = require('../server/place-candidates/live-source-destination-evidence');
const { isPublicSourceDestination } = require('../server/lib/public-source-destination');
const { LIVE_COLLECTION_READ } = require('../server/planner/live-completion');
const { setup, request, originalBody, accepted } = require('./published-day-live-publication.test');

const date = '2026-12-30';
const now = date + 'T10:00:00Z';
const page = 'https://www.ticketmaster.de/event/evening-show-tickets/849416774';
const localized = page + '?language=en-us';
const referred = 'https://www.universe.com/events/evening-show-tickets-KZYTNR?ref=ticketmaster';
const collect = (url, options = {}) => collectAnchorEvents({
  anchor: { lat: 41.9, lng: 12.49 }, now, selectedDate: date, preferences: ['culture'],
  globalKey: 'fixture', registry: [], ...options,
  fetcher: async () => ({ status: 200, ok: true, json: async () => ({ _embedded: { events: [{
    id: 'performance-1', name: 'Evening show', url,
    dates: { start: { dateTime: date + 'T19:00:00Z' }, timezone: 'Europe/Rome', status: { code: 'onsale' } },
    classifications: [{ segment: { name: 'Arts & Theatre' } }],
    _embedded: { venues: [{ name: 'City Hall', location: { latitude: '41.903', longitude: '12.493' } }] },
  }] } }) }),
});

function supplyWithDiscovery(env = {}, collectEvents = options => collect(localized, options)) {
  return resolveDefaultEventSupply({ PARRANDA_AGNOSTIC_EVENTS: 'enabled', PARRANDA_TICKETMASTER_KEY: 'fixture',
    PARRANDA_EVENT_READER: 'disabled', PARRANDA_REQUEST_TIME_EVENT_DISCOVERY: 'disabled', PARRANDA_EVENT_FEEDS: '[]', ...env },
  { eventReader: null, requestTimeDiscovery: null, collectEvents });
}

test('a Ticketmaster evening stop survives exact day sharing with its original language link', async t => {
  const eventSupply = supplyWithDiscovery();
  const saved = [];
  const h = await setup(t, { appOptions: { eventSupply, clock: Object.assign(() => new Date(now), { now: () => now }) },
    put: async value => {
      saved.push(value);
      return { state: 'ready', snapshot: { ref: 'a'.repeat(48), created_at: now, expires_at: '2027-01-06T10:00:00Z' } };
    } });
  const body = originalBody(date);
  const first = await request(h.server, { body });
  accepted(first.body);
  if (first.body.live_completion) {
    const reply = await request(h.server, { url: '/api/planner-live-completion', body: { token: first.body.live_completion.token } });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.day_snapshot?.state, 'ready');
    assert.equal(saved[0].result.live_events.tonight[0].source_url, localized);
  }
  const { body: day } = await request(h.server, { body });
  const stops = value => value.days[0].primary_route.main_stops;
  assert.ok(stops(day).some(s => s.is_live_event && s.source.url === localized));
  assert.equal(day.day_snapshot?.state, 'ready');
  assert.deepEqual(stops(saved.at(-1).result).map(s => [s.id, s.source.url]), stops(day).map(s => [s.id, s.source.url]));
});

test('only the configured provider can attest its fixed public event links', async () => {
  for (const url of [referred, ...['at','de','dk','pl','se'].map(cc => localized.replace('.de/', '.' + cc + '/'))]) {
    const live = shapeCollectedLiveEvents(await collect(url));
    assert.equal(live.tonight[0].source_url, url);
    assert.equal(isPublicSourceDestination(url), false);
    assert.deepEqual(publicLiveSourceUrls(live), new Set([url]));
    assert.equal(publicLiveSourceUrls(structuredClone(live)), null);
  }
});

test('other queries, domains and paths stay unproven even from the real provider', async () => {
  for (const url of [localized + '&ticket=private', localized + '\n', localized + '#session', localized + '&language=en-us',
    page + '?language=secret', page + '?ref=ticketmaster', localized.replace('.de/', '.de.example.org/'),
    localized.replace('/event/', '/checkout/'), localized.replace('evening-show-tickets', 'login'),
    referred + '&ticket=private', referred.replace('universe.com', 'other.org'), referred.replace('events/', 'private/')]) {
    const live = shapeCollectedLiveEvents(await collect(url));
    assert.ok(live.tonight.length);
    assert.equal(publicLiveSourceUrls(live), null, url);
  }
});

test('owned cache revalidates the original language link without a new collection', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-day-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const env = { PARRANDA_CACHE_DIR: directory };
  const args = { anchor: { lat: 41.9, lng: 12.49 }, now, selectedDate: date, preferences: ['culture'] };
  const pending = await supplyWithDiscovery(env)(args);
  await new Promise(resolve => setImmediate(resolve));
  const proof = value => publicLiveSourceUrls(shapeCollectedLiveEvents(value));
  assert.deepEqual(proof(pending[LIVE_COLLECTION_READ]()), new Set([localized]));
  let attempts = 0;
  const restarted = supplyWithDiscovery(env, async () => { attempts++; throw new Error('unexpected acquisition'); });
  assert.deepEqual(proof(await restarted(args)), new Set([localized]));
  assert.equal(attempts, 0);
});
