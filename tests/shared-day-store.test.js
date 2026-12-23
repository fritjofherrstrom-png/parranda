'use strict';
require('./helpers/no-live-network');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const { dayStorage } = require('./helpers/published-day-storage');
const { createSharedDayStore } = require('../server/planner/shared-day-store');
const { createPublishedDayHandler, SHARES_PER_VISITOR } = require('../server/planner/published-day-http');
const HOUR = 3600000, START = Date.parse('2026-12-23T08:00:00.000Z');
const day = (name = 'a') => ({ intent: { date: '2026-12-23' }, result: { date: '2026-12-23', name } });
const at = ms => new Date(ms).toISOString();

async function setup(t, options = {}) {
  const directory = await dayStorage(t);
  if (!directory) return null;
  const time = { now: START };
  const open = () => createSharedDayStore({ directory, clock: () => time.now, ...options });
  return { directory, time, open, store: open(),
    files: space => fs.readdir(path.join(directory, space)).catch(() => []) };
}
const put = async (h, name) => { const saved = await h.store.put(day(name)); assert.equal(saved.state, 'ready'); return saved.snapshot; };

test('a finished day is readable at once for a day; sharing keeps the same bytes under the same ref for seven days', async t => {
  const h = await setup(t); if (!h) return;
  const { ref, created_at, expires_at } = await put(h);
  assert.deepEqual([created_at, expires_at], [at(START), at(START + 24 * HOUR)]);
  assert.deepEqual(await h.files('published-days-v1'), [], 'nothing is kept before Share');
  const before = (await h.store.read(ref)).body;
  h.time.now += 20 * HOUR;
  const kept = await h.store.keep(ref);
  assert.deepEqual(kept, { status: 200, body: { version: 1, state: 'ready', ref, created_at, expires_at: at(START + (20 + 168) * HOUR) } });
  h.time.now += 100 * HOUR;
  const after = (await h.open().read(ref)).body;
  assert.deepEqual({ ...after, expires_at: null }, { ...before, expires_at: null });
  assert.deepEqual((await h.store.keep(ref)).body, kept.body, 'sharing again never renews the expiry');
  h.time.now = Date.parse(kept.body.expires_at);
  assert.equal((await h.store.read(ref)).status, 410);
});

test('an unshared day lapses after a day and can no longer be kept', async t => {
  const h = await setup(t); if (!h) return;
  const { ref } = await put(h);
  h.time.now += 24 * HOUR;
  assert.equal((await h.store.keep(ref)).status, 410);
  assert.equal((await h.store.keep(ref)).status, 404);
  assert.equal((await h.store.keep('not-a-ref')).status, 400);
  assert.equal((await h.store.keep('b'.repeat(48))).status, 404);
  assert.deepEqual(await h.files('published-days-v1'), []);
});

test('unshared days push out only the oldest unshared day, never a shared one', async t => {
  const h = await setup(t, { finished: { maxEntries: 3 } }); if (!h) return;
  const shared = await put(h, 'shared');
  assert.equal((await h.store.keep(shared.ref)).status, 200);
  const rest = [];
  for (const name of ['b', 'c', 'd', 'e']) { h.time.now += 1000; rest.push(await put(h, name)); }
  assert.equal((await h.files('finished-days-v1')).length, 3);
  assert.equal((await h.store.read(shared.ref)).body.result.name, 'shared');
  assert.deepEqual(await Promise.all(rest.map(async s => (await h.store.read(s.ref)).status)), [404, 200, 200, 200]);
});

test('the byte bound also makes room, but one day larger than the whole space is refused without evicting any', async t => {
  const h = await setup(t, { finished: { maxTotalBytes: 900 } }); if (!h) return;
  const first = await put(h, 'x'.repeat(200)); h.time.now += 1000;
  const second = await put(h, 'y'.repeat(200)); h.time.now += 1000;
  const third = await put(h, 'z'.repeat(200));
  assert.deepEqual(await Promise.all([first, second, third].map(async s => (await h.store.read(s.ref)).status)), [404, 200, 200]);
  assert.equal((await h.store.put(day('w'.repeat(2000)))).state, 'unavailable');
  assert.equal((await h.store.read(third.ref)).status, 200);
});

test('a full space for shared days refuses the share but leaves the day readable', async t => {
  const h = await setup(t, { shared: { maxEntries: 1 } }); if (!h) return;
  const a = await put(h, 'a'), b = await put(h, 'b');
  assert.equal((await h.store.keep(a.ref)).status, 200);
  assert.deepEqual(await h.store.keep(b.ref), { status: 503, body: { error: 'day_share_unavailable' } });
  assert.equal((await h.store.read(b.ref)).status, 200);
});

test('two simultaneous presses keep one record', async t => {
  const h = await setup(t); if (!h) return;
  const { ref } = await put(h);
  const [one, two] = await Promise.all([h.store.keep(ref), h.store.keep(ref)]);
  assert.equal(one.status, 200); assert.deepEqual(one, two);
  assert.deepEqual(await h.files('published-days-v1'), [`${ref}.json`]);
});

test('POST shares one stored day without a body; a visitor has a daily limit that repeats do not use up', async t => {
  const kept = new Set();
  const store = { read: async () => ({ status: 200, body: {} }), async keep(ref, { admit }) {
    if (!kept.has(ref)) { if (!admit()) return { status: 429, body: { error: 'day_share_rate_limited' } }; kept.add(ref); }
    return { status: 200, body: { ref } };
  } };
  let now = START;
  const app = express(); app.use(express.json());
  app.use('/api/shared-days', createPublishedDayHandler(store, { now: () => now, env: {} }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = (ref, init = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/shared-days/${ref}`, { method: 'POST', ...init });
  const ref = i => String(i).padStart(48, '0');
  assert.equal((await call(ref(0), { headers: { 'content-type': 'application/json' }, body: '{"result":{}}' })).status, 400, 'an uploaded day is never accepted');
  assert.equal(kept.size, 0);
  for (let i = 0; i < SHARES_PER_VISITOR; i++) assert.equal((await call(ref(i))).status, 200);
  assert.equal((await call(ref(3))).status, 200, 'an already shared day costs nothing');
  now += 61000;
  const refused = await call(ref(999));
  assert.equal(refused.status, 429); assert.ok(Number(refused.headers.get('retry-after')) > 3600);
  assert.equal((await call(ref(3), { method: 'GET' })).status, 200, 'reading stays open');
  assert.equal((await call(ref(3), { method: 'DELETE' })).headers.get('allow'), 'GET, HEAD, POST');
});
