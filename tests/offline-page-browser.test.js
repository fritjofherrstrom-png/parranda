'use strict';
// Built UI + real server + real service worker. The day comes from controlled
// source rows; the network is taken away by stopping the server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const { buildApp } = require('../server/app');
const { mapOsmElement } = require('../server/place-candidates/open-data-loader');
const { mockStableWeatherFetch } = require('./helpers/planner-reservoir-compare');
const NOW = '2026-10-21T08:00:00Z', ANCHOR = { lat: 55.6, lng: 13 };

const rows = () => Array.from({ length: 8 }, (_, i) => mapOsmElement({ type: 'node', id: 700 + i,
  lat: ANCHOR.lat + i * .003, lon: ANCHOR.lng, tags: { name: `Harbour Museum ${i}`, tourism: 'museum',
    'addr:street': 'Quay', 'addr:housenumber': String(i + 1) } }));

async function setup(t, contextOptions = {}) {
  const originalFetch = global.fetch;
  global.fetch = mockStableWeatherFetch();
  const clock = Object.assign(() => new Date(NOW), { now: () => NOW });
  const server = buildApp({ openDataLoader: async () => rows(), eventSupply: null, placeSuggestions: null,
    sourceCatalog: null, reviewedPlaceSource: null, clock,
    placeResolver: async () => [{ ...ANCHOR, label: 'Fixture Area', confidence: 'high', provenance: { provider: 'controlled-resolver' } }],
    weatherProvider: async () => ({ condition: 'sun', maxTemp: 20,
      timezone_resolution: { timezone: 'Europe/Stockholm', timezone_source: 'weather_provider_auto', utc_offset_seconds: 7200 } }),
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  };
  t.after(async () => { await stop(); global.fetch = originalFetch; });
  const browser = await chromium.launch({ headless: true,
    ...(process.env.PARRANDA_TEST_CHROMIUM ? { executablePath: process.env.PARRANDA_TEST_CHROMIUM } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/Stockholm', ...contextOptions });
  await context.route(url => url.origin !== origin, route => route.abort());
  await context.addInitScript(epoch => {
    const NativeDate = window.Date;
    window.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [epoch])); }
      static now() { return epoch; }
    };
  }, Date.parse(NOW));
  return { page: await context.newPage(), origin, stop };
}

// waitForFunction does not wait for a promise's answer, so ask in turns.
async function kept(page, key) {
  for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
    if (await page.evaluate(async wanted => !!(await caches.match(wanted)), key)) return;
    await page.waitForTimeout(50);
  }
  assert.fail(`${key} was never kept`);
}
const storedPaths = page => page.evaluate(async () => {
  const paths = [];
  for (const name of await caches.keys()) {
    for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname + new URL(request.url).search);
  }
  return paths;
});
const stopRows = page => page.locator('button[aria-controls^="route-stop-panel"]');

test('a day built once opens again without a network, and no place or answer is written to the worker cache', { timeout: 60000 }, async t => {
  const { page, origin, stop } = await setup(t);
  await page.goto(`${origin}/anywhere?place=Fixture%20Area&lang=en&prefs=culture&day=1`);
  await stopRows(page).first().waitFor({ timeout: 25000 });
  const names = await stopRows(page).allInnerTexts();
  assert.ok(names.length >= 3);
  await kept(page, '/__page/anywhere?lang=en');
  const paths = await storedPaths(page);
  assert.ok(paths.every(entry => entry.startsWith('/_astro/') || entry.startsWith('/__page/')), paths.join('\n'));
  assert.doesNotMatch(paths.join('\n'), /Fixture|place=|\/api\//);

  await stop();
  await page.reload();
  await stopRows(page).first().waitFor({ timeout: 15000 });
  assert.deepEqual(await stopRows(page).allInnerTexts(), names);
});

test('the landing opens without a network in the language it was read in', { timeout: 40000 }, async t => {
  const { page, origin, stop } = await setup(t);
  await page.goto(`${origin}/?lang=sv`);
  const heading = await page.locator('h1').first().innerText();
  await kept(page, '/__page/?lang=sv');
  await stop();
  await page.goto(`${origin}/?lang=sv`);
  assert.equal(await page.locator('h1').first().innerText(), heading);
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('h1')).fontFamily), /Archivo/);
});

test('the browser bar follows the theme the page shows, also after the switch', { timeout: 40000 }, async t => {
  const { page, origin } = await setup(t);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${origin}/?lang=en`);
  const colours = () => page.locator('meta[name="theme-color"]').evaluateAll(metas => metas.map(meta => [meta.content, meta.media]));
  assert.deepEqual(await colours(), [['#FFFFFF', ''], ['#FFFFFF', '']], 'day page on a phone in dark mode');
  await page.getByRole('button', { name: 'Night mode' }).click();
  await page.waitForFunction(() => document.querySelector('meta[name="theme-color"]').content === '#111012');
  assert.deepEqual(await colours(), [['#111012', ''], ['#111012', '']]);
});

test('a dropped map download is named as such and can be tried again', { timeout: 60000 }, async t => {
  const { page, origin } = await setup(t, { serviceWorkers: 'block' });
  let refuse = true;
  await page.route(/\/_astro\/maplibre-gl\.[^/]+\.js/, route =>
    // The first address stays refused: that is what a browser that remembers
    // failed modules answers until the page is reloaded.
    refuse || !new URL(route.request().url()).search ? route.abort() : route.continue());
  await page.goto(`${origin}/anywhere?place=Fixture%20Area&lang=en&prefs=culture&day=1`);
  await page.getByText("The map couldn't be loaded.", { exact: false }).waitFor({ timeout: 25000 });
  assert.equal(await page.getByText("can't be shown in this browser", { exact: false }).count(), 0);
  refuse = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.locator('.route-map-marker:visible').first().waitFor({ timeout: 15000 });
  assert.equal(await page.getByText("The map couldn't be loaded.", { exact: false }).count(), 0);
});

test('one landing submission opens a day in place, revisits it and reloads it offline', { timeout: 60000 }, async t => {
  const { page, origin, stop } = await setup(t);
  let documents = 0, plans = 0;
  page.on('request', request => {
    if (request.resourceType() === 'document' && request.frame() === page.mainFrame()) documents++;
    if (new URL(request.url()).pathname === '/api/route-recommendations') plans++;
  });
  await page.goto(`${origin}/?lang=en`);
  await kept(page, '/__page/?lang=en');
  const field = page.getByRole('combobox', { name: 'Type a city or place' });
  await field.fill('Fixture Area');
  await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
  assert.equal(plans, 0);
  await page.getByRole('button', { name: 'Build my day', exact: true }).click();
  await stopRows(page).first().waitFor({ timeout: 25000 });
  const names = await stopRows(page).allInnerTexts();
  assert.ok(names.length >= 2);
  assert.equal(new URL(page.url()).pathname, '/anywhere');
  await kept(page, '/__page/anywhere?lang=en');
  assert.doesNotMatch((await storedPaths(page)).join('\n'), /Fixture|place=|\/api\//);
  await page.getByRole('link', { name: 'Change place', exact: true }).click();
  await field.waitFor({ timeout: 5000 });
  assert.equal(await field.inputValue(), 'Fixture Area');
  assert.equal(await page.getByRole('button', { name: 'Tomorrow', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.goForward();
  await stopRows(page).first().waitFor({ timeout: 5000 });
  assert.deepEqual(await stopRows(page).allInnerTexts(), names);
  assert.equal(documents, 1, 'one document covers search, day, Back and Forward');
  assert.equal(plans, 1, 'Forward uses the same accepted answer');
  await stop();
  await page.reload();
  await stopRows(page).first().waitFor({ timeout: 15000 });
  assert.deepEqual(await stopRows(page).allInnerTexts(), names);
});
