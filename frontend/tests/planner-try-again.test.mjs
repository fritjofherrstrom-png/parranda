import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPlanner } from './helpers/planner-harness.mjs';

const reference = '0123456789abcdef'.repeat(3);
const button = (h, name) => [...h.container.querySelectorAll('button')].find(node => node.textContent.trim() === name);
const tap = (h, node) => h.act(() => node.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
const reads = h => h.fetchMock.calls.filter(call => call.url === `/api/shared-days/${reference}`);

for (const [name, fail] of [
  ['a dropped connection', (h, call) => h.act(() => call.rejectResponse(new Error('offline')))],
  ['a gateway error', (h, call) => h.fetchMock.respond(call, { error: 'bad_gateway' }, 502)],
  ['a busy server', (h, call) => h.fetchMock.respond(call, { error: 'day_snapshot_busy', retry_after_seconds: 1 }, 429)],
]) test(`${name} does not call a shared day invalid; the same link can be read again`, async () => {
  const h = await mountPlanner({ url: `http://localhost/anywhere?snapshot=${reference}&lang=en` });
  try {
    await fail(h, reads(h)[0]);
    assert.match(h.text(), /couldn't be read right now/);
    assert.doesNotMatch(h.text(), /invalid or expired/);
    await h.clock.advance(6000);
    assert.equal(h.fetchMock.calls.length, 1, 'nothing is asked for without a tap');
    await tap(h, button(h, 'Try again'));
    assert.equal(reads(h).length, 2);
    assert.match(h.text(), /Reading the shared day/);
    await h.fetchMock.respond(reads(h)[1], { error: 'day_snapshot_expired' }, 410);
    assert.match(h.text(), /invalid or expired/);
    assert.equal(button(h, 'Try again'), undefined, 'an answered link offers no pointless retry');
  } finally { await h.unmount(); }
});

test('leaving during the read and coming back offers the same read again', async () => {
  const h = await mountPlanner({ url: `http://localhost/anywhere?snapshot=${reference}&lang=sv` });
  try {
    await h.act(() => h.window.dispatchEvent(new h.window.Event('pagehide')));
    const event = new h.window.Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: true });
    await h.act(() => h.window.dispatchEvent(event));
    assert.match(h.text(), /kunde inte läsas just nu/);
    await tap(h, button(h, 'Försök igen'));
    assert.equal(reads(h).length, 2);
  } finally { await h.unmount(); }
});

test('a busy or pausing server offers a way to ask again, for the same day', async () => {
  for (const [body, wait] of [[{ error: 'busy', retry_after_seconds: 5 }, 0], [{ error: 'rate_limited', retry_after_seconds: 12 }, 12000]]) {
    const h = await mountPlanner({ url: 'http://localhost/anywhere?place=Testville&day=1&lang=en' });
    try {
      const builds = () => h.fetchMock.calls.filter(call => call.url.startsWith('/api/route-recommendations'));
      await h.clock.advance(500);
      await h.fetchMock.respond(builds()[0], body, 429);
      await h.clock.advance(50);
      if (wait) {
        await tap(h, button(h, 'Try again'));
        await h.clock.advance(500);
        assert.equal(builds().length, 1, 'the pause the server asked for is kept');
        await h.clock.advance(wait);
      }
      await tap(h, button(h, 'Try again'));
      await h.clock.advance(500);
      assert.equal(builds().length, 2);
      assert.deepEqual(builds()[1].body.dates, builds()[0].body.dates);
    } finally { await h.unmount(); }
  }
});

test('the map code is fetched while a day takes time to build, and not for a day that is ready at once', async () => {
  for (const [wait, expected] of [[1500, true], [300, false]]) {
    const h = await mountPlanner({ url: 'http://localhost/anywhere?place=Testville&day=1&lang=en' });
    try {
      let asked = false;
      // The preload reads this once, before anything else.
      Object.defineProperty(h.window.navigator, 'connection', { configurable: true, get: () => { asked = true; return { saveData: true }; } });
      await h.clock.advance(wait);
      const build = h.fetchMock.calls.find(call => call.url.startsWith('/api/route-recommendations'));
      await h.fetchMock.respond(build, { days: [] });
      await h.clock.advance(2000);
      assert.equal(asked, expected);
    } finally { await h.unmount(); }
  }
});
