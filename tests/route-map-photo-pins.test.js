'use strict';
// Photo pins in the real RouteMap, React, MapLibre and production Tailwind in
// Chromium (the same isolated harness as route-map-legibility). Every stop is a
// numbered station; only the open stop with a vetted photo opens into a larger
// pin holding it, with its number on a tab and its name clear of it. A photo
// that fails, a stop without one and a live event stay plain stations.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright-core');
const root = path.resolve(__dirname, '..');
const frontend = path.join(root, 'frontend');
const HYDRATED = require(path.join(frontend, 'tests/fixtures/place-media/hydrated-stops.json'));
// A 1x1 PNG served as the photo; the broken stop's image answers 404.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const clone = value => JSON.parse(JSON.stringify(value));
const SHOWN = HYDRATED.medelhavsmuseet_sv.media.media_id;
const BROKEN = HYDRATED.rohsska_sv.media.media_id;
const at = ([lat, lng]) => ({ lat, lng });
const coords = [[55.595, 12.99], [55.598, 12.998], [55.601, 13.004], [55.603, 13.01]];
const stops = [
  { ...clone(HYDRATED.medelhavsmuseet_sv), id: '1', label: 'Stop 1', ...at(coords[0]) },
  { id: '2', label: 'Stop 2', ...at(coords[1]) },
  { ...clone(HYDRATED.rohsska_sv), id: '3', label: 'Stop 3', ...at(coords[2]) },
  { ...clone(HYDRATED.medelhavsmuseet_en), id: '4', label: 'Stop 4', is_live_event: true, ...at(coords[3]) },
];

test('only the open stop shows its photo, in a larger pin; closed photo stops, failures, plain stops and live events are stations', { timeout: 180000 }, async t => {
  const temp = await fs.mkdtemp(path.join(frontend, '.map-photo-'));
  let browser, server;
  try {
    const entry = path.join(temp, 'entry.tsx');
    await fs.writeFile(entry, `import React from 'react'; import {createRoot} from 'react-dom/client'; import RouteMap from '../src/components/planner/RouteMap';
function Harness(){const [stops,setStops]=React.useState([]);const [selected,setSelected]=React.useState(null);window.setDay=setStops;window.setSelected=setSelected;return <section aria-label="Rutten"><RouteMap hasPrimaryRoute={true} routeStops={stops} primaryRoute={{map_path_points:stops}} areas={[]} routeContextSuggestions={[]} showContext={false} sketch={true} selectedStopIndex={selected} heightClass="h-[420px]" t={(sv)=>sv}/></section>} createRoot(document.getElementById('root')).render(<Harness/>);`);
    const esbuild = require(path.join(frontend, 'node_modules/esbuild'));
    await esbuild.build({ entryPoints: [path.join(frontend, 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs')], bundle: true, outfile: path.join(temp, 'maplibre-worker.js'), format: 'esm', logLevel: 'silent' });
    const workerUrl = { name: 'worker-url', setup(build) { build.onResolve({ filter: /\?worker&url$/ }, () => ({ path: 'worker-url', namespace: 'worker-url' })); build.onLoad({ filter: /.*/, namespace: 'worker-url' }, () => ({ contents: 'export default "/maplibre-worker.js"', loader: 'js' })); } };
    await esbuild.build({ entryPoints: [entry], bundle: true, outdir: temp, format: 'iife', jsx: 'automatic', loader: { '.png': 'dataurl' }, plugins: [workerUrl], logLevel: 'silent' });
    await fs.writeFile(path.join(temp, 'input.css'), `@import ${JSON.stringify(path.join(frontend, 'src/styles/tokens.css'))};\n@import ${JSON.stringify(path.join(frontend, 'src/styles/tailwind.css'))};\n@source not ${JSON.stringify(path.join(frontend, 'src'))};\n@source ${JSON.stringify(entry)};\n@source ${JSON.stringify(path.join(frontend, 'src/components/planner/RouteMap.tsx'))};\n`);
    execFileSync(process.execPath, [path.join(frontend, 'node_modules/@tailwindcss/cli/dist/index.mjs'), '-i', path.join(temp, 'input.css'), '-o', path.join(temp, 'tailwind.css')], { cwd: frontend, stdio: 'pipe' });
    const media = [];
    server = http.createServer(async (req, res) => {
      const photo = /^\/media\/c\/([0-9a-f]{40})\/(\d+)$/.exec(req.url);
      if (photo) {
        media.push(req.url);
        if (photo[1] === SHOWN && photo[2] === '250') { res.setHeader('Content-Type', 'image/png'); res.end(PNG); return; }
        res.statusCode = 404; res.end(); return;
      }
      try {
        const file = req.url === '/' ? null : path.join(temp, path.basename(req.url));
        res.setHeader('Content-Type', req.url.endsWith('.js') ? 'application/javascript' : req.url.endsWith('.css') ? 'text/css' : 'text/html');
        res.end(file ? await fs.readFile(file) : '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/entry.css"><link rel="stylesheet" href="/tailwind.css"><div id="root" style="margin:12px"></div><script src="/entry.js"></script>');
      } catch { res.statusCode = 404; res.end(); }
    }).listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const launches = [process.env.PARRANDA_TEST_CHROMIUM && { executablePath: process.env.PARRANDA_TEST_CHROMIUM }, {}, { channel: 'chrome' }].filter(Boolean);
    const launchErrors = [];
    for (const candidate of launches) {
      try { browser = await chromium.launch({ ...candidate, headless: true, timeout: 15000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] }); break; }
      catch (error) { launchErrors.push(error.message.split('\n')[0]); }
    }
    if (!browser) {
      if (process.env.CI) throw new Error(`Real Chromium is required in CI: ${launchErrors.join(' | ')}`);
      t.skip('Chromium unavailable; set PARRANDA_TEST_CHROMIUM to run the real map acceptance'); return;
    }
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const foreign = []; // images asked for anywhere but our own origin
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      // The basemap is fetched from its provider (aborted here); no image may be.
      if (route.request().resourceType() === 'image') foreign.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForFunction(() => window.setDay, null, { timeout: 10000 });
    await page.evaluate(day => window.setDay(day), stops);
    // The good photo is shown; the broken one has given up and left a station.
    await page.waitForFunction(() => {
      const discs = [...document.querySelectorAll('.route-map-marker')].filter(e => !e.classList.contains('route-map-marker--group'));
      return discs.length === 4 && discs[0].getAttribute('data-photo') === 'shown' && !discs[2].querySelector('img');
    }, null, { timeout: 15000 });

    const pinState = () => page.evaluate(() => [...document.querySelectorAll('.route-map-marker')]
      .filter(e => !e.classList.contains('route-map-marker--group'))
      .map(e => {
        const img = e.querySelector('img');
        const tab = e.querySelector('.route-map-marker-number');
        const box = e.getBoundingClientRect();
        const x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
        const before = getComputedStyle(e, '::before');
        return {
          number: e.textContent, photo: e.classList.contains('route-map-marker--photo'), event: e.classList.contains('route-map-marker--event'),
          src: img?.getAttribute('src') ?? null, alt: img?.getAttribute('alt') ?? null, loaded: img ? img.naturalWidth > 0 : false,
          shown: img ? getComputedStyle(img).opacity : null, inset: before.top, ring: before.borderTopColor, fill: before.backgroundColor,
          tab: tab ? (r => ({ text: tab.textContent, position: getComputedStyle(tab).position, background: getComputedStyle(tab).backgroundColor, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }))(tab.getBoundingClientRect()) : null,
          x, y,
          centreHits: document.elementFromPoint(x, y)?.closest('.route-map-marker')?.textContent ?? null,
        };
      }));
    const terracotta = await page.evaluate(() => `rgb(${getComputedStyle(document.documentElement).getPropertyValue('--p-color-terracotta').trim().split(/\s+/).join(', ')})`);
    // The harness hands RouteMap a new route on every render, so a selection
    // rebuilds the pins: wait for the rebuilt set (four stations, the good
    // photo loaded, the broken one given up) with this stop open and the
    // photo's fade finished.
    const settled = (open, opacity) => page.waitForFunction(([i, o]) => {
      const discs = [...document.querySelectorAll('.route-map-marker')].filter(e => !e.classList.contains('route-map-marker--group'));
      if (discs.length !== 4 || discs[0].getAttribute('data-photo') !== 'shown' || discs[2].querySelector('img')) return false;
      if (discs[i].closest('.route-map-marker-shell').getAttribute('data-route-selected') !== 'true') return false;
      return getComputedStyle(discs[0].querySelector('img')).opacity === o;
    }, [open, opacity], { timeout: 5000 });

    // Nothing open: every pin is a numbered 30px station, the photo stop too,
    // its number in the middle like the others, its image loaded but unseen.
    let pins = await pinState();
    assert.equal(pins[0].photo, true);
    assert.equal(pins[0].src, `/media/c/${SHOWN}/250`, 'the row tile\'s own image, loaded once for both');
    assert.equal(pins[0].alt, '');
    assert.equal(pins[0].loaded, true);
    assert.deepEqual([pins[0].shown, pins[0].inset, pins[0].number, pins[0].tab.position], ['0', '7px', '1', 'static']);
    assert.equal(pins[0].centreHits, '1');
    // 2: no photo; 3: its photo failed, so no image at all; 4: a live event never shows media.
    assert.deepEqual([pins[1].photo, pins[1].src, pins[1].tab, pins[1].inset, pins[1].number], [false, null, null, '7px', '2']);
    assert.deepEqual([pins[2].photo, pins[2].src, pins[2].tab, pins[2].inset, pins[2].number], [false, null, null, '7px', '3']);
    assert.deepEqual([pins[3].event, pins[3].photo, pins[3].src, pins[3].number], [true, false, null, '4']);
    // Images come only from our own media route, at the tile width.
    assert.deepEqual(foreign, []);
    assert.deepEqual([...new Set(media)].sort(), [`/media/c/${BROKEN}/250`, `/media/c/${SHOWN}/250`].sort());

    // Stop 1 open: a 52px pin, terracotta ring, the photo shown, the number on
    // a terracotta tab on the ring. The photo takes no tap: the pin does.
    await page.evaluate(() => window.setSelected(0));
    await settled(0, '1');
    pins = await pinState();
    assert.deepEqual([pins[0].inset, pins[0].ring, pins[0].shown, pins[0].number], ['-4px', terracotta, '1', '1']);
    assert.deepEqual([pins[0].tab.position, pins[0].tab.background], ['absolute', terracotta]);
    const onRing = Math.hypot(pins[0].tab.x - pins[0].x, pins[0].tab.y - pins[0].y);
    assert.ok(onRing > 20 && onRing < 28, `the tab sits on the ring (${onRing.toFixed(1)}px from the centre)`);
    assert.equal(pins[0].centreHits, '1');
    // The others are unchanged stations.
    assert.deepEqual(pins.slice(1).map(p => p.inset), ['7px', '7px', '7px']);
    // Its name, opened from the pin, sits clear of the wider pin.
    await page.mouse.click(pins[0].x, pins[0].y);
    await page.waitForFunction(() => [...document.querySelectorAll('.route-map-tooltip')].some(e => e.textContent === 'Stop 1'), null, { timeout: 3000 });
    const tip = await page.evaluate(() => { const e = document.querySelector('.route-map-tooltip'); const r = e.getBoundingClientRect(); return { wide: e.classList.contains('route-map-tooltip--wide'), left: r.left, right: r.right }; });
    assert.equal(tip.wide, true);
    assert.ok(tip.left >= pins[0].x + 26 || tip.right <= pins[0].x - 26, 'the name does not cover the open photo pin');

    // Stop 2 open: the photo closes away; stop 2 is the plain warm station.
    await page.evaluate(() => window.setSelected(1));
    await settled(1, '0');
    pins = await pinState();
    assert.deepEqual([pins[0].inset, pins[0].shown, pins[0].tab.position], ['7px', '0', 'static']);
    assert.deepEqual([pins[1].inset, pins[1].fill], ['7px', terracotta]);
    // Stop 3 open: its photo failed, so it opens as the plain warm station, never an empty ring.
    await page.evaluate(() => window.setSelected(2));
    await settled(2, '0');
    pins = await pinState();
    assert.deepEqual([pins[2].inset, pins[2].fill, pins[2].src], ['7px', terracotta, null]);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server?.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
