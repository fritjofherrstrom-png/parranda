import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fetchPlannerLifecycle } from '../src/lib/planner-lifecycle.mjs';

const require = createRequire(import.meta.url);
const { createPlannerLifecycle } = require('../../server/planner/cold-lifecycle.js');
const json = result => new Response(JSON.stringify(result.body), {
  status: result.status, headers: { 'content-type': 'application/json' },
});

// Controlled proxy fault, real client + original server execution. No providers.
// Matches the observed public boundary: accepted 202, HTML 502 on status, then ready.
test('an HTML gateway failure while polling preserves the original server plan instead of cancelling and replaying intent', async t => {
  const jobs = createPlannerLifecycle();
  const calls = [];
  let resolveWork;
  const work = new Promise(resolve => { resolveWork = resolve; });
  let starts = 0;
  let token;
  let clock = 0;
  let interval = 0;
  let polls = 0;
  let cancellations = 0;
  t.after(() => { resolveWork(); if (token) jobs.cancel(token); });
  const answer = { days: [{ date: '2026-11-28', primary_route: { main_stops: [{ id: 'source-place', label: 'Controlled source place' }] } }] };

  const result = await fetchPlannerLifecycle('/api/route-recommendations', {
    payload: { place: 'Controlled place', dates: ['2026-11-28'], preferences: ['culture'], day_rhythm: 'balanced' },
    signal: new AbortController().signal,
    now: () => clock,
    wait: async ms => { clock += ms; },
    fetcher: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, method: init.method, keys: Object.keys(body) });
      if (url === '/api/route-recommendations') {
        const started = await jobs.start(async context => {
          starts++;
          context.warming();
          await work;
          context.signal.throwIfAborted();
          return { status: 200, body: answer };
        });
        token = started.body.planner_lifecycle.token;
        interval = started.body.planner_lifecycle.retry_after_ms;
        return json(started);
      }
      assert.equal(url, '/api/planner-status');
      assert.equal(body.token === token, true, 'status and cancellation stay on the original server capability');
      if (init.method === 'DELETE') {
        cancellations++;
        jobs.cancel(token);
        return new Response(null, { status: 204 });
      }
      polls++;
      if (polls === 1) return new Response('<!doctype html><title>Bad Gateway</title>', {
        status: 502, headers: { 'content-type': 'text/html; charset=UTF-8' },
      });
      resolveWork();
      await new Promise(resolve => setImmediate(resolve));
      return json(jobs.read(token));
    },
  });

  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, answer);
  assert.equal(starts, 1, 'one original source/composition execution');
  assert.equal(calls.filter(call => call.url === '/api/route-recommendations').length, 1, 'never replay the initial plan');
  assert.equal(polls, 2);
  assert.equal(cancellations, 0, 'transient status-read failure must not abandon healthy work');
  assert.ok(calls.slice(1).every(call => call.keys.length === 1 && call.keys[0] === 'token'), 'polling carries no replacement intent');
  assert.ok(interval >= 1000);
  assert.equal(clock, 2 * interval, 'reuse existing polling interval, not a new lifecycle budget');
});

const testToken = 'b'.repeat(48);
const pending = (overrides = {}) => json({ status: 202, body: { planner_lifecycle: {
  version: 1, state: 'warm_pending', token: testToken, remaining_ms: 50000,
  retry_after_ms: 3000, max_polls: 20, ...overrides,
} } });
const gateway = (type = 'text/html', status = 502) => new Response('Bad Gateway', {
  status, headers: { 'content-type': type },
});

function controlled({ readStatus, initial = () => pending(), wait } = {}) {
  const controller = new AbortController();
  const counts = { plans: 0, polls: 0, cancelled: 0, clock: 0 };
  return {
    controller, counts,
    run: () => fetchPlannerLifecycle('/api/route-recommendations', {
      payload: { place: 'Controlled place' }, signal: controller.signal,
      now: () => counts.clock,
      wait: async ms => { counts.clock += ms; await wait?.(counts, controller); },
      fetcher: async (url, init) => {
        if (url === '/api/route-recommendations') { counts.plans++; return initial(); }
        assert.equal(url, '/api/planner-status');
        assert.equal(JSON.parse(init.body).token === testToken, true);
        if (init.method === 'DELETE') { counts.cancelled++; return new Response(null, { status: 204 }); }
        counts.polls++;
        return readStatus(counts);
      },
    }),
  };
}

test('a plain-text 502 status read also keeps the original intent and polling interval', async () => {
  const h = controlled({ readStatus: counts => counts.polls === 1 ? gateway('text/plain; charset=UTF-8') : json({ status: 200, body: { days: ['ready'] } }) });
  const result = await h.run();
  assert.deepEqual(result.body, { days: ['ready'] });
  assert.deepEqual(h.counts, { plans: 1, polls: 2, cancelled: 0, clock: 6000 });
});

for (const [status, error] of [[502, 'application_failure'], [503, 'supply_wait_expired'], [410, 'planner_request_expired'], [429, 'busy']]) {
  test(`authoritative JSON ${status} ${error} stays terminal, never a new status retry`, async () => {
    const h = controlled({ readStatus: () => json({ status, body: { error, days: [] } }) });
    const result = await h.run();
    assert.equal(result.response.status, status);
    assert.equal(result.body.error, error);
    assert.equal(h.counts.plans, 1);
    assert.equal(h.counts.polls, 1);
    assert.equal(h.counts.cancelled, 0);
  });
}

for (const status of [502, 503, 504]) test(`an initial HTML ${status} never replays an unacknowledged plan`, async () => {
  const h = controlled({ initial: () => gateway('text/html', status), readStatus: () => assert.fail('there is no accepted token') });
  await assert.rejects(h.run(), SyntaxError);
  assert.deepEqual(h.counts, { plans: 1, polls: 0, cancelled: 0, clock: 0 });
});

for (const status of [500, 503, 504]) test(`non-502 HTML ${status} is outside this narrow recovery and remains terminal`, async () => {
  const h = controlled({ readStatus: () => gateway('text/html', status) });
  await assert.rejects(h.run(), SyntaxError);
  assert.deepEqual(h.counts, { plans: 1, polls: 1, cancelled: 1, clock: 3000 });
});

test('gateway failures consume the existing poll cap and cancel once, with no resubmission', async () => {
  const h = controlled({ initial: () => pending({ max_polls: 2 }), readStatus: () => gateway() });
  await assert.rejects(h.run(), /supply_wait_expired/);
  assert.deepEqual(h.counts, { plans: 1, polls: 2, cancelled: 1, clock: 6000 });
});

test('stale pending metadata after gateways cannot renew the original deadline', async () => {
  const h = controlled({ initial: () => pending({ remaining_ms: 5000 }), readStatus: () => gateway() });
  await assert.rejects(h.run(), /supply_wait_expired/);
  assert.deepEqual(h.counts, { plans: 1, polls: 2, cancelled: 1, clock: 4500 });
});

test('changing intent during gateway recovery still cancels the original job exactly once', async () => {
  const h = controlled({ readStatus: () => gateway(), wait: (counts, controller) => { if (counts.polls === 1) controller.abort(); } });
  await assert.rejects(h.run());
  assert.equal(h.controller.signal.aborted, true);
  assert.deepEqual(h.counts, { plans: 1, polls: 1, cancelled: 1, clock: 6000 });
});

test('a changed server token after gateway recovery is rejected instead of switching jobs', async () => {
  const h = controlled({ readStatus: counts => counts.polls === 1 ? gateway() : pending({ token: 'c'.repeat(48) }) });
  await assert.rejects(h.run(), /invalid_planner_lifecycle/);
  assert.deepEqual(h.counts, { plans: 1, polls: 2, cancelled: 1, clock: 6000 });
});

test('a malformed success body after recovery remains an error, never another retry', async () => {
  const h = controlled({ readStatus: counts => counts.polls === 1 ? gateway() : new Response('not-json', { status: 200 }) });
  await assert.rejects(h.run(), SyntaxError);
  assert.deepEqual(h.counts, { plans: 1, polls: 2, cancelled: 1, clock: 6000 });
});
