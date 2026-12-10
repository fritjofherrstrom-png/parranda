'use strict';

// Lokalt först 9: bounded whole-disc slots.
//
// A whole-disc read is synchronous CPU (the store filters the disc, the loader
// maps and balances it). Without a bound, a burst of cold loads at different
// places runs as one block and holds every timer, cache hit and health check
// until the whole burst is done. These tests use a real extract store on disk
// whose whole-disc answers are made slow on purpose, so the order of events is
// what is asserted, never a wall-clock budget.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const {
  createOpenDataLoader,
  OSM_GROUP_ELEMENT_CEILING,
} = require('../server/place-candidates/open-data-loader');
const { createOsmExtractStore } = require('../server/place-candidates/osm-extract-store');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { writeExtractStore } = require('../scripts/build-osm-extract');
const { walkingBand } = require('./helpers/dense-centre-fixture');

const ANCHOR = { lat: 46, lng: 8 };
const COVERAGE = [{ outer: [[7.5, 45.6], [8.5, 45.6], [8.5, 46.4], [7.5, 46.4]], holes: [] }];
const TAGS = {
  cafe: ['amenity', 'cafe', 'node'],
  restaurant: ['amenity', 'restaurant', 'node'],
  bar: ['amenity', 'bar', 'node'],
  museum: ['tourism', 'museum', 'node'],
  park: ['leisure', 'park', 'way'],
};
const OPEN = { opening_hours: 'Mo-Su 07:00-22:00' };
const YOUNG_BASE = 9_100_000_000;

const offset = (origin, northM, eastM) => ({
  lat: origin.lat + northM / 111_195,
  lng: origin.lng + eastM / (111_195 * Math.cos((origin.lat * Math.PI) / 180)),
});
// Eight places 8 km apart, every 3 km disc inside the extract's coverage.
const PLACES = Array.from({ length: 8 }, (_, i) =>
  offset(ANCHOR, ((i % 4) - 1.5) * 8000, (Math.floor(i / 4) - 0.5) * 8000));
const youngCafe = i => `osm-node-${YOUNG_BASE + i}`;
const request = i => ({ ...PLACES[i], requestedIntents: [] });

// Per place: 40 older cafés 0.6–1.4 km out fill the bounded café group; a café
// mapped yesterday 40 m away is seen only when the whole disc is read.
function towns() {
  const elements = [];
  PLACES.forEach((origin, t) => {
    const at = (northM, eastM) => offset(origin, northM, eastM);
    const add = (category, id, name, where) => {
      const [key, value, type] = TAGS[category];
      const tags = { name, [key]: value, ...OPEN };
      elements.push(type === 'node'
        ? { type, id, lat: where.lat, lon: where.lng, tags }
        : { type, id, center: { lat: where.lat, lon: where.lng }, tags });
    };
    for (let i = 0; i < 40; i += 1) {
      const bearing = (i / 40) * 2 * Math.PI;
      const metres = 600 + (i % 9) * 100;
      add('cafe', t * 10_000 + 1000 + i, `Kaffe ${t}-${i}`, at(Math.cos(bearing) * metres, Math.sin(bearing) * metres));
    }
    ['restaurant', 'bar', 'museum', 'park'].forEach((category, c) => {
      for (let i = 0; i < 4; i += 1) add(category, t * 10_000 + 200 + c * 10 + i, `${category} ${t}-${i}`, at(300 + i * 120, c * 150));
    });
    add('cafe', YOUNG_BASE + t, `Ny kaffebar ${t}`, at(40, 0));
  });
  return elements;
}

const busy = (ms) => { const end = performance.now() + ms; while (performance.now() < end) { /* CPU */ } };
let storeDirOnce = null;
function storeDir(t) {
  if (!storeDirOnce) {
    storeDirOnce = fs.mkdtempSync(path.join(os.tmpdir(), 'disc-slots-'));
    writeExtractStore({ outDir: storeDirOnce, region: 'testland', dataTimestamp: '2026-11-23T00:00:00Z',
      elements: towns(), coverage: COVERAGE });
    process.on('exit', () => fs.rmSync(storeDirOnce, { recursive: true, force: true }));
  }
  return storeDirOnce;
}
// A real store whose whole-disc answers cost `wholeMs` of CPU. `whole` and
// `bounded` count the plans it was asked.
function slowStore(t, { wholeMs = 40, answerWhole = null } = {}) {
  const store = createOsmExtractStore({ dir: storeDir(t) });
  const asked = { whole: 0, bounded: 0 };
  return {
    asked,
    covers: store.covers,
    acceptsSnapshot: store.acceptsSnapshot,
    answer: (plan) => {
      if (plan.perCategory === OSM_GROUP_ELEMENT_CEILING) {
        asked.whole += 1;
        busy(wholeMs);
        if (answerWhole) return answerWhole(plan, store);
      } else {
        asked.bounded += 1;
      }
      return store.answer(plan);
    },
  };
}
const noProvider = async () => assert.fail('a covered place never asks the provider');
const q4Keys = (cache, keys) => [...new Set(keys)].filter(key => key.startsWith('q4:') && cache.peek(key));
function recordingCache() {
  const cache = createSourceCache({ ttlMs: 60_000 });
  const keys = [];
  return {
    keys,
    cache: { ...cache, get: (key, ...rest) => { keys.push(key); return cache.get(key, ...rest); } },
    peek: (key) => cache.peek(key),
  };
}
// Resolves in order, recording when each named event happened.
function timeline() {
  const events = [];
  return { events, mark: name => events.push(name), at: name => events.indexOf(name) };
}

test('a timer and a cache hit are served during a burst of cold whole-disc loads', async (t) => {
  const { cache } = recordingCache();
  const store = slowStore(t, { wholeMs: 40 });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, cache, timeoutMs: 10_000,
    wholeDiscSlots: { concurrency: 1, maxQueue: 16, maxWaitMs: 10_000 } });
  await loader(request(0)); // warm: a later request for this place is a cache hit
  const wholeBefore = store.asked.whole;

  const { events, mark, at } = timeline();
  setTimeout(() => mark('timer'), 1);
  setTimeout(() => loader(request(0)).then(rows => mark(rows.some(r => r.id === youngCafe(0)) ? 'cache-hit' : 'bad-hit')), 5);
  const cold = [1, 2, 3, 4, 5, 6].map(i => loader(request(i)).then(rows => {
    mark(`cold-${i}`);
    return rows;
  }));
  const rows = await Promise.all(cold);

  rows.forEach((answer, k) => assert.ok(answer.some(r => r.id === youngCafe(k + 1)), `place ${k + 1} read whole`));
  assert.ok(store.asked.whole - wholeBefore >= 6, 'every cold place was read from its whole disc');
  const lastCold = Math.max(...[1, 2, 3, 4, 5, 6].map(i => at(`cold-${i}`)));
  assert.ok(at('timer') >= 0 && at('timer') < lastCold, `the timer waited for the whole burst: ${events.join(' ')}`);
  assert.ok(at('cache-hit') >= 0 && at('cache-hit') < lastCold, `the cache hit waited for the whole burst: ${events.join(' ')}`);
  assert.equal(loader.wholeDiscSlots.active(), 0);
  assert.equal(loader.wholeDiscSlots.waiting(), 0);
});

test('the queue is bounded: an overflow is served the bounded plan once, never stored as the whole disc', async (t) => {
  const { cache, keys, peek } = recordingCache();
  const store = slowStore(t, { wholeMs: 30 });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, cache, timeoutMs: 10_000,
    wholeDiscSlots: { concurrency: 1, maxQueue: 1, maxWaitMs: 10_000 } });
  const places = [1, 2, 3, 4, 5];
  const answers = await Promise.all(places.map(i => loader(request(i))));
  const whole = places.filter((i, k) => answers[k].some(r => r.id === youngCafe(i)));
  const shed = places.filter(i => !whole.includes(i));
  assert.ok(whole.length >= 1 && whole.length <= 2, `one slot and one queue place: whole ${whole.join(',')}`);
  assert.ok(shed.length >= 3, `the rest are served the bounded plan: ${shed.join(',')}`);
  answers.forEach((rows, k) => assert.ok(rows.length > 0, `place ${places[k]} is served`));
  assert.equal(loader.wholeDiscSlots.shed(), shed.length, 'each shed request was shed once: no retry');

  const stored = q4Keys({ peek }, keys);
  assert.equal(stored.length, whole.length, `only whole answers are stored under q4: ${stored.join(' ')}`);

  // Nothing was stored for a shed place: asked again with free slots, it is read whole.
  const again = await loader(request(shed[0]));
  assert.ok(again.some(r => r.id === youngCafe(shed[0])), 'a later request gets the whole disc');
  assert.equal(q4Keys({ peek }, keys).length, whole.length + 1);
});

test('a request waiting past the wait limit is served the bounded plan, not stored', async (t) => {
  const { cache, keys, peek } = recordingCache();
  const store = slowStore(t, { wholeMs: 60 });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, cache, timeoutMs: 10_000,
    wholeDiscSlots: { concurrency: 1, maxQueue: 8, maxWaitMs: 20 } });
  const answers = await Promise.all([1, 2, 3].map(i => loader(request(i))));
  assert.ok(answers[0].some(r => r.id === youngCafe(1)), 'the first place gets the slot');
  assert.ok(loader.wholeDiscSlots.shed() >= 1, 'a place that waited longer than 20 ms was shed');
  assert.equal(q4Keys({ peek }, keys).length, 3 - loader.wholeDiscSlots.shed());
  assert.equal(loader.wholeDiscSlots.waiting(), 0, 'a timed-out wait leaves no entry behind');
});

test('the wait limit never exceeds the loader\'s own provider timeout', async (t) => {
  const store = slowStore(t, { wholeMs: 80 });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, timeoutMs: 50,
    wholeDiscSlots: { concurrency: 1, maxQueue: 8, maxWaitMs: 60_000 } });
  await Promise.all([1, 2, 3].map(i => loader(request(i))));
  assert.ok(loader.wholeDiscSlots.shed() >= 1, 'a 60 s slot wait is capped at the 50 ms provider timeout');
});

test('an error inside a whole-disc read releases its slot', async (t) => {
  let fail = true;
  const store = slowStore(t, { wholeMs: 5, answerWhole: (plan, real) => {
    const answer = real.answer(plan);
    if (!fail) return answer;
    fail = false;
    // A payload the mapper cannot read: the error escapes the store's own guard.
    return { ...answer, payload: { elements: [new Proxy({}, { get() { throw new Error('unreadable element'); } })] } };
  } });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, timeoutMs: 10_000,
    wholeDiscSlots: { concurrency: 1, maxQueue: 8, maxWaitMs: 10_000 } });
  await assert.rejects(loader(request(1)), /unreadable element/);
  assert.equal(loader.wholeDiscSlots.active(), 0, 'the failed read gave its slot back');
  const next = await loader(request(2));
  assert.ok(next.some(r => r.id === youngCafe(2)), 'the next place gets the slot and its whole disc');
  assert.equal(loader.wholeDiscSlots.shed(), 0);
});

test('a live provider call after a failed store read never holds a whole-disc slot', async (t) => {
  // Place 1's store read fails (covered, unreadable): it falls back to live
  // Overpass, which answers slowly. Place 2 must not wait for that call.
  const store = slowStore(t, { wholeMs: 5, answerWhole: (plan, real) =>
    plan.anchors.some(a => Math.abs(a.lat - PLACES[1].lat) < 1e-6) ? null : real.answer(plan) });
  const { events, mark, at } = timeline();
  let releaseLive;
  const liveGate = new Promise(resolve => { releaseLive = resolve; });
  const fetcher = async () => {
    mark('live-asked');
    await liveGate;
    return { ok: true, json: async () => ({ elements: [] }) };
  };
  const loader = createOpenDataLoader({ localSource: store, fetcher, endpoint: 'https://emulated.invalid/api/interpreter',
    timeoutMs: 10_000, wholeDiscSlots: { concurrency: 1, maxQueue: 8, maxWaitMs: 10_000 } });
  const first = loader(request(1)).then(() => mark('place-1'));
  await new Promise(resolve => setTimeout(resolve, 20));
  const second = loader(request(2)).then(rows => { mark('place-2'); return rows; });
  const rows = await second;
  releaseLive();
  await first;
  assert.ok(rows.some(r => r.id === youngCafe(2)));
  assert.ok(at('live-asked') >= 0 && at('place-2') < at('place-1'), `the live call held the slot: ${events.join(' ')}`);
});

test('walking-budget, live and rolled-back requests never take a whole-disc slot', async (t) => {
  const store = slowStore(t, { wholeMs: 30 });
  const loader = createOpenDataLoader({ localSource: store, fetcher: noProvider, timeoutMs: 10_000,
    wholeDiscSlots: { concurrency: 1, maxQueue: 8, maxWaitMs: 10_000 } });
  const { events, mark, at } = timeline();
  const cold = [1, 2, 3, 4].map(i => loader(request(i)).then(() => mark(`cold-${i}`)));
  const banded = loader({ ...request(5), walkingTargetBand: walkingBand(8) }).then(rows => { mark('banded'); return rows; });
  await Promise.all([...cold, banded]);
  assert.ok((await banded).length > 0);
  assert.ok(at('banded') < at('cold-2'), `a walking-budget request waited in the whole-disc queue: ${events.join(' ')}`);

  // Rolled back (wholeDisc: false) and live-only loaders ask bounded plans and never queue.
  for (const options of [{ localSource: slowStore(t), wholeDisc: false, fetcher: noProvider },
    { fetcher: async () => ({ ok: true, json: async () => ({ elements: [] }) }), endpoint: 'https://emulated.invalid/api/interpreter' }]) {
    const other = createOpenDataLoader({ ...options, timeoutMs: 10_000, wholeDiscSlots: { concurrency: 1, maxQueue: 0, maxWaitMs: 0 } });
    const answers = await Promise.all([1, 2, 3].map(i => other(request(i))));
    assert.equal(answers.length, 3);
    assert.equal(other.wholeDiscSlots.shed(), 0, 'a zero-length queue sheds nothing that never asked for a slot');
  }
});
