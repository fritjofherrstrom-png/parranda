import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPlanner } from './helpers/planner-harness.mjs';

async function landing(lang = 'en') {
  const h = await mountPlanner({ entry: 'components/LandingHero.tsx', url: `http://localhost/?lang=${lang}` });
  const asked = [];
  Object.defineProperty(h.window.navigator, 'geolocation', { configurable: true,
    value: { getCurrentPosition: (ok, fail) => asked.push({ ok, fail }) } });
  const button = () => [...h.document.querySelectorAll('button')].find(node => /my location|Getting location|där du är|Hämtar position/.test(node.textContent));
  return { h, asked, button, tap: () => h.act(() => button().click()) };
}

for (const code of [2, 3]) test(`a position that could not be found (code ${code}) is not called blocked`, async () => {
  const { h, asked, tap } = await landing();
  try {
    await tap();
    await h.act(() => asked[0].fail({ code }));
    assert.match(h.text(), /Couldn't find your location\. Try again, or type a city or place\./);
    assert.doesNotMatch(h.text(), /blocked/);
    await tap();
    assert.equal(asked.length, 2, 'the same button asks again');
  } finally { await h.unmount(); }
});

test('a refused permission still says blocked, in both languages', async () => {
  for (const [lang, text] of [['en', /Location was blocked/], ['sv', /Positionen blockerades/]]) {
    const { h, asked, tap } = await landing(lang);
    try {
      await tap();
      await h.act(() => asked[0].fail({ code: 1 }));
      assert.match(h.text(), text);
    } finally { await h.unmount(); }
  }
});

test('coming back to a page kept by the browser gives the location button back', async () => {
  const { h, asked, button, tap } = await landing();
  try {
    await tap();
    assert.match(button().textContent, /Getting location/);
    const event = new h.window.Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: true });
    await h.act(() => h.window.dispatchEvent(event));
    assert.match(button().textContent, /Start from my location/);
    await tap();
    assert.equal(asked.length, 2);
  } finally { await h.unmount(); }
});
