'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlannerLifecycle, lifecycleLoader } = require('../server/planner/cold-lifecycle');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const never = () => new Promise(() => {});
const ok = async () => ({ status: 200, body: { days: [] } });

test('a build that never notices its deadline gives its slot back', async () => {
  const jobs = createPlannerLifecycle({ maxActive: 1, deadlineMs: 20, abandonGraceMs: 40 });
  assert.equal((await jobs.start(context => { context.warming(); return never(); })).status, 202);
  await pause(30);
  assert.equal((await jobs.start(ok)).status, 429, 'abandoned work keeps its slot for the grace period');
  await pause(60);
  assert.equal((await jobs.start(ok)).status, 200, 'one stuck build must not lock everyone out until a restart');
});

test('a visitor who leaves a stuck build does not take the slot along', async () => {
  const jobs = createPlannerLifecycle({ maxActive: 1, abandonGraceMs: 20 });
  const first = await jobs.start(context => { context.warming(); return never(); });
  jobs.cancel(first.body.planner_lifecycle.token);
  await pause(50);
  assert.equal((await jobs.start(ok)).status, 200);
});

test('a slot is returned once, even when abandoned work settles late', async () => {
  const jobs = createPlannerLifecycle({ maxActive: 1, abandonGraceMs: 10 });
  let settle;
  const first = await jobs.start(context => { context.warming(); return new Promise(resolve => { settle = resolve; }); });
  jobs.cancel(first.body.planner_lifecycle.token);
  await pause(30);
  assert.equal((await jobs.start(context => { context.warming(); return never(); })).status, 202);
  settle({ status: 200, body: {} });
  await pause(5);
  assert.equal((await jobs.start(ok)).status, 429, 'the late settlement must not free the next visitor\'s slot');
});

test('a held status read answers as soon as the day is ready', async () => {
  const jobs = createPlannerLifecycle();
  const first = await jobs.start(async context => { context.warming(); await pause(60); return { status: 200, body: { days: [1] } }; });
  const started = performance.now();
  const result = await jobs.readWhenSettled(first.body.planner_lifecycle.token, { holdMs: 2000 });
  assert.deepEqual(result, { status: 200, body: { days: [1] } });
  assert.ok(performance.now() - started < 1000);
});

test('a held status read is bounded, spends one poll, and ends when the reader leaves', async () => {
  const jobs = createPlannerLifecycle();
  const first = await jobs.start(context => { context.warming(); return never(); });
  const { token, max_polls: maxPolls } = first.body.planner_lifecycle;
  assert.equal((await jobs.readWhenSettled(token, { holdMs: 10 })).status, 202);
  const gone = new AbortController();
  const held = jobs.readWhenSettled(token, { holdMs: 60000, signal: gone.signal });
  gone.abort();
  assert.equal((await held).status, 202);
  for (let i = 2; i < maxPolls; i++) assert.equal(jobs.read(token).status, 202);
  assert.equal(jobs.read(token).body.error, 'supply_wait_expired');
  assert.equal((await jobs.readWhenSettled('fake', { holdMs: 60000 })).status, 410);
});

test('the pending frame names the stage and never moves backwards', async () => {
  const jobs = createPlannerLifecycle();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = await jobs.start(async context => {
    context.warming();
    await gate;
    const load = lifecycleLoader(async () => [], context);
    await load({ lat: 1, lng: 2 });
    return never();
  });
  const { token, stage } = first.body.planner_lifecycle;
  assert.equal(stage, 'finding_places');
  release();
  await pause(5);
  assert.equal(jobs.read(token).body.planner_lifecycle.stage, 'composing_day');
});
