'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOwnerCorrectionStore, withOwnerCorrections } = require('../server/planner/owner-corrections');
const { SOURCE_COMPLETION, SOURCE_SNAPSHOT } = require('../server/place-candidates/background-source');
const silent = { warn() {} };
function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-corrections-review-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, store: createOwnerCorrectionStore({ directory, logger: silent }) };
}
const hide = id => ({ event: 'add', action: 'hide', target: { id }, reason: 'review' });

for (const action of ['hide', 'set_type']) {
  test(`first ${action} while source pending applies to snapshots and completion`, async t => {
    const { store } = setup(t);
    const rows = [{ id: 'late-place', type: 'vintage-shop' }];
    const initial = [];
    let finish;
    Object.defineProperty(initial, SOURCE_COMPLETION, { value: new Promise(resolve => { finish = resolve; }) });
    Object.defineProperty(initial, SOURCE_SNAPSHOT, { value: () => rows });
    Object.defineProperty(initial, 'loader_metadata', { value: { pending: true } });
    const answer = await withOwnerCorrections(async () => initial, store)();
    store.append({ ...hide('late-place'), action, ...(action === 'set_type' ? { value: { osm: 'tourism=museum' } } : {}) });
    const expected = action === 'hide' ? [] : [{ id: 'late-place', type: 'museum', tags: ['kultur', 'museum'] }];
    finish(rows);
    assert.deepEqual(await answer[SOURCE_COMPLETION], expected);
    assert.deepEqual(answer[SOURCE_SNAPSHOT](), expected);
    assert.equal(Object.getOwnPropertyDescriptor(answer, 'loader_metadata').enumerable, false);
    assert.deepEqual(answer.loader_metadata, { pending: true });
  });
}

test('add and revoke beyond 50000 lines survive complete replay and reopening', t => {
  const { directory, store } = setup(t);
  const first = store.append(hide('early-place'));
  fs.appendFileSync(store.file, (JSON.stringify({ v: 1, event: 'revoke', id: 'c_abcdef', at: '2026-11-25T12:00:00Z' }) + '\n').repeat(49999));
  store.append(hide('late-place'));
  store.append({ event: 'revoke', id: first.id });
  for (const reader of [store, createOwnerCorrectionStore({ directory, logger: silent })]) {
    assert.equal(reader.current().hidden.has('early-place'), false);
    assert.equal(reader.current().hidden.has('late-place'), true);
    assert.deepEqual(reader.list().map(event => event.target.id), ['late-place']);
  }
});

test('more than 5000 active targets are all applied, not silently truncated', t => {
  const { directory, store } = setup(t);
  const lines = Array.from({ length: 5001 }, (_, index) => JSON.stringify({
    v: 1, ...hide(`place-${index}`), id: `c_${String(index).padStart(6, '0')}`, at: '2026-11-25T12:00:00Z',
  }));
  fs.writeFileSync(store.file, lines.join('\n') + '\n');
  assert.equal(store.current().hidden.size, 5001);
  assert.equal(createOwnerCorrectionStore({ directory, logger: silent }).current().hidden.has('place-5000'), true);
});
