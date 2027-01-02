'use strict';

// Built UI -> real HTTP handlers -> real place search and resolver. Only the
// map's answers are controlled (tests/helpers/wide-area-map.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const { buildApp } = require('../server/app');
const { createNominatimPlaceResolver } = require('../server/place-candidates/place-resolver');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const { baliMap } = require('./helpers/wide-area-map');

let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
    ...(process.env.PARRANDA_TEST_CHROMIUM ? { executablePath: process.env.PARRANDA_TEST_CHROMIUM } : {}) });
});
test.after(() => browser?.close());

test('a reader who picks Bali is asked for a town, and the town they pick is planned', { timeout: 30000 }, async (t) => {
  const map = baliMap();
  const server = buildApp({ openDataLoader: null, eventSupply: null, sourceCatalog: null, reviewedPlaceSource: null, weatherProvider: async () => null,
    placeResolver: createNominatimPlaceResolver({ minIntervalMs: 0, fetcher: map.fetcher }),
    placeSuggestions: createPlaceSuggestions({ minIntervalMs: 0, fetcher: async () => ({ ok: true, json: async () => ({ features: [] }) }) }) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  await context.route((url) => url.origin !== origin, (route) => route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lang=sv`);
  await page.waitForFunction(() => !document.querySelector('[role=combobox]')?.closest('astro-island')?.hasAttribute('ssr'));
  await page.getByRole('combobox').fill('Bali');
  const option = page.getByRole('option').filter({ hasText: 'Indonesien' });
  await option.waitFor();
  assert.ok(await page.getByRole('link', { name: 'Wikidata' }).isVisible(), 'the source of the name is credited');
  await option.click();
  await page.getByRole('button', { name: 'Bygg min dag', exact: true }).click();

  const choice = page.getByRole('region', { name: 'Välj ort' });
  await choice.getByText('Bali är för stort för en dag till fots. Var vill du vara?').waitFor();
  assert.equal(await page.getByRole('heading', { level: 1 }).innerText().then((text) => text.toLowerCase()), 'bali');
  const rows = choice.getByRole('listitem').getByRole('button');
  const first = await rows.count();
  assert.equal(first, 8);
  assert.match(await rows.filter({ hasText: 'Ubud' }).innerText(), /Goa Gajah/, 'each town says what there is');
  assert.match(await rows.filter({ hasText: 'Kuta' }).innerText(), /Strand, surf, nattliv/);
  assert.ok(await choice.getByRole('link', { name: 'Wikidata' }).isVisible(), 'and where that comes from');
  const layout = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(layout[0] <= layout[1], 'nothing runs out of the phone');
  await choice.getByRole('button', { name: /^Visa \d+ orter till$/ }).click();
  assert.ok(await rows.count() > first);
  assert.ok(await rows.nth(first).evaluate((row) => row === document.activeElement), 'the keyboard goes on at the first new town');

  const planned = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/route-recommendations');
  await rows.filter({ hasText: 'Ubud' }).click();
  const payload = (await planned).postDataJSON();
  assert.equal(payload.place, 'Ubud, Bali, Indonesien');
  assert.ok(payload.place_selection, 'with the signed choice, so the town is not searched for again');
  assert.equal(payload.place_ref, undefined, 'and without the island it was chosen in');
  await choice.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});
