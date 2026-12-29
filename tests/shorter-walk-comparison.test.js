'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { record, compose } = require('./helpers/day-composition-fixtures');
const { routeWalkingPath } = require('../server/walking-router');
const { normalizeDayEdit } = require('../shared/planner-intent.mjs');

const edit = { version: 1, action: 'replace', candidate_id: 'original', retained_candidate_ids: ['kept'],
  slot_index: 1, target_stop_count: 2, replacement_preference: 'culture', removed_candidate_ids: [] };
const limited = { ...edit, walk_limit_minutes: 5 };
const supply = () => [record('kept', 'viewpoint', 70), record('first', 'church', 0),
  record('nearby', 'church', 65), record('another', 'church', 22), record('original', 'museum', 36)];

async function compare(dayEdit, { trial, firstMinutes, records = supply(), ...rest } = {}) {
  const calls = [];
  const output = await compose(records, ['culture', 'views'], {
    dayEdit, anchorMode: 'place', dayWindow: { start: '16:00', end: '17:00' },
    walkingRouter: async (points, options) => {
      calls.push(points.map(point => point.label));
      const walk = await routeWalkingPath(points, options);
      if (firstMinutes && calls.length === 1) walk.legs[0].estimated_walk_minutes = firstMinutes;
      return calls.length === 2 && trial ? trial(walk) : walk;
    }, ...rest,
  });
  return { ...output, calls, ids: output.stops.map(stop => stop.id) };
}

test('the ceiling belongs only to a two-place swap and invalid ceilings refuse the whole edit', () => {
  assert.deepEqual(normalizeDayEdit(edit), edit);
  assert.deepEqual(normalizeDayEdit(limited), limited);
  assert.equal(normalizeDayEdit({ ...edit, walk_limit_minutes: 0 }).walk_limit_minutes, 0);
  for (const bad of [null, false, -1, 1.5, '5', NaN, Infinity, 1441])
    assert.equal(normalizeDayEdit({ ...edit, walk_limit_minutes: bad }), null);
  for (const bad of [{ action: 'remove', target_stop_count: 1 }, { slot_index: 2 }, { preserve_retained: false },
    { retained_candidate_ids: ['kept', 'other'], target_stop_count: 3 }])
    assert.equal(normalizeDayEdit({ ...limited, ...bad }), null);
});

test('one additional walk can keep a pin and the same intent while meeting the requested minutes', async () => {
  const result = await compare(limited, { pinnedStopIds: ['kept'] });
  assert.deepEqual(result.calls, [['kept', 'another'], ['kept', 'nearby']]);
  assert.deepEqual(result.ids, ['kept', 'nearby']);
  assert.deepEqual(result.experiment.day_edit.result_candidate_ids, result.ids);
  assert.equal(result.experiment.day_edit.replacement_candidate_id, 'nearby');
  assert.equal(result.route.legs.length, 1);
  assert.ok(result.route.legs[0].estimated_walk_minutes <= 5);
  assert.equal(result.route.legs[0].to_label, 'nearby');
});

test('without a limit or at the exact limit, only the ordinary route is measured', async () => {
  for (const request of [edit, { ...edit, walk_limit_minutes: 12 }]) {
    const result = await compare(request);
    assert.deepEqual(result.ids, ['kept', 'another']);
    assert.deepEqual(result.calls, [result.ids]);
    assert.equal(result.route.legs[0].estimated_walk_minutes, 12);
  }
});

for (const [why, trial] of [
  ['routing fails', () => { throw new Error('offline'); }],
  ['actual walk exceeds the limit', walk => {
    walk.legs[0].estimated_walk_minutes = 6;
    return walk;
  }],
]) test('preserve the original proposal and its walk if ' + why, async () => {
  const result = await compare(limited, { trial });
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.ids, ['kept', 'another']);
  assert.equal(result.route.legs[0].estimated_walk_minutes, 12);
  assert.equal(result.experiment.day_edit.replacement_candidate_id, 'another');
});

for (const minutes of [20, 21]) test('strict finish with ' + minutes + ' minutes on foot', async () => {
  const result = await compare({ ...edit, walk_limit_minutes: 23 }, { firstMinutes: 25,
    trial: walk => { walk.legs[0].estimated_walk_minutes = minutes; return walk; } });
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.ids, ['kept', minutes === 20 ? 'nearby' : 'another']);
  assert.equal(result.route.legs[0].estimated_walk_minutes, minutes === 20 ? 20 : 25);
});

test('a nearby place below the ordinary cutoff can earn the swap, but a closed or dismissed one cannot', async () => {
  const records = [...supply(), ...Array.from({ length: 10 }, (_, i) => record('other-' + i, 'church', i + 10)),
    record('z-closed', 'church', 69, { opening_hours: 'Mo-Su off' }),
    record('z-dismissed', 'church', 68), record('z-near', 'church', 67)];
  const result = await compare({ ...limited, removed_candidate_ids: ['z-dismissed'] }, { records });
  assert.deepEqual(result.ids, ['kept', 'z-near']);
  assert.equal(result.calls.length, 2);
  assert.equal(JSON.stringify(result.experiment).includes('walking_swap_candidates'), false);
});

test('the first slot is replaceable too and the retained stop stays second', async () => {
  const result = await compare({ ...limited, slot_index: 0 });
  assert.deepEqual(result.ids, ['nearby', 'kept']);
  assert.deepEqual(result.calls, [['another', 'kept'], ['nearby', 'kept']]);
});

test('a refused pin stops the comparison and never triggers a retry without the pin', async () => {
  const result = await compare(limited, { pinnedStopIds: ['missing'] });
  assert.equal(result.experiment.day_edit.status, 'refused');
  assert.equal(result.calls.length, 0);
});

test('no alternative can repair a failed initial route validation', async () => {
  let attempts = 0;
  const result = await compare(limited, { walkingRouter: async () => { attempts++; throw new Error('offline'); } });
  assert.equal(attempts, 1);
  assert.equal(result.experiment.day_edit.status, 'refused');
  assert.equal(result.experiment.day_edit.reason, 'walking_validation_failed');
  assert.deepEqual(result.ids, []);
});

test('refuse a downgrade to a different walking source, even inside the limit', async () => {
  const result = await compare(limited, { trial: walk => ({ ...walk, source: 'other', fallbackUsed: true }) });
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.ids, ['kept', 'another']);
  assert.equal(result.route.legs[0].estimated_walk_minutes, 12);
});

test('do not broaden the comparison beyond a place and an explicit time window', async () => {
  for (const options of [{ dayWindow: null }, { dayWindow: { start: '16:00' } }, { anchorMode: 'coordinates' }]) {
    const result = await compare(limited, options);
    assert.deepEqual(result.ids, ['kept', 'another']);
    assert.equal(result.calls.length, 1);
  }
});

test('never route a dismissed place or a visit that alone takes longer than the window', async () => {
  const records = supply().filter(record => record.id !== 'first');
  const result = await compare({ ...limited, removed_candidate_ids: ['nearby'] }, { records });
  assert.deepEqual(result.ids, ['kept', 'another']);
  assert.equal(result.calls.length, 1);
});
