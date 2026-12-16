"use strict";

/**
 * The map renderer (MapLibre over OpenFreeMap vector tiles) in the real
 * Planner, in Chromium, for the three things a raster map never had to do:
 *
 *   - follow the theme: switching day/night recolours the drawn map in place —
 *     the background turns to the new paper, every marker stays, the view does
 *     not jump and the day is not composed again;
 *   - survive the tile provider being down: every non-page host is refused
 *     here, so the basemap never loads; the stops still draw over plain paper
 *     and the status line only mentions a route when walking geometry exists;
 *   - survive a browser that cannot draw it (no WebGL2): the map is replaced
 *     by one line, the day's stops and its Maps route stay usable, nothing
 *     throws and nothing retries.
 *
 * /api/route-recommendations is answered from a fixture. Not evidence of a
 * real phone, iOS Safari or a real GPU.
 */

const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");

const { buildApp } = require("../server/app");
const { waitForRouteMapLayout } = require("./helpers/route-map-ready");

const FIXTURE_DATE = "2026-09-27";
const FIXED_NOW = new Date(`${FIXTURE_DATE}T10:00:00Z`);
const STOPS = [
  { id: "a", label: "Stop a", lat: 55.595, lng: 12.99, type: "museum" },
  { id: "b", label: "Stop b", lat: 55.598, lng: 12.998, type: "park" },
  { id: "c", label: "Stop c", lat: 55.601, lng: 13.004, type: "cafe" },
  { id: "d", label: "Stop d", lat: 55.603, lng: 13.01, type: "restaurant" },
];
// The map's own paper, read from the basemap palette so a palette change
// (the day map went from warm #E8E2D7 to neutral #F2F1EE) moves this with it.
async function mapPaper() {
  const { BASEMAP_PALETTES } = await import("../frontend/src/lib/route-map-style.mjs");
  const rgb = (hex) => [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  return { day: rgb(BASEMAP_PALETTES.day.paper), night: rgb(BASEMAP_PALETTES.night.paper) };
}

function composedDay(confirmedWalking) {
  return {
    days: [{
      date: FIXTURE_DATE,
      experimental_agnostic_route_applied: true,
      primary_route: {
        id: "__agnostic_compose__",
        main_stops: STOPS,
        estimated_km: 2.4,
        legs: [],
        map_route_points: [],
        map_path_points: STOPS.map(({ lat, lng }) => ({ lat, lng })),
        confidence: "low",
        ...(confirmedWalking ? {
          geometry_source: "osrm",
          geometry_mode: "walking",
          geometry_attribution: {
            label: "FOSSGIS",
            url: "https://routing.openstreetmap.de/about.html",
            fixMapUrl: "https://www.openstreetmap.org/fixthemap",
          },
        } : { geometry_source: "heuristic" }),
      },
      alternatives: [],
    }],
    place_structure: {
      provenance: "agnostic_anchor",
      area_count: 1,
      district_day: { areas: [{ center: { lat: 55.6, lng: 13 }, stops: [] }], legs: [], covered_intents: [], missing_intents: [] },
    },
    live_events: { coverage: "covered", tonight: [], this_week: [] },
    agnostic_route_output_experiment: { promotion: { promote: true, readiness: "promotable" } },
  };
}

let runtime;
function startRuntime() {
  runtime ??= (async () => {
    let chromium;
    try {
      ({ chromium } = require("playwright-core"));
    } catch (error) {
      return { unavailable: `playwright-core is not installed (${error.code || error.message})` };
    }
    let browser = null;
    const errors = [];
    for (const options of [process.env.PARRANDA_TEST_CHROMIUM && { executablePath: process.env.PARRANDA_TEST_CHROMIUM }, {}, { channel: "chrome" }].filter(Boolean)) {
      try { browser = await chromium.launch(options); break; } catch (error) { errors.push(error.message.split("\n")[0]); }
    }
    if (!browser) return { unavailable: `no Chromium could be launched (${errors.join("; ")})` };
    const server = buildApp().listen(0, "127.0.0.1");
    await once(server, "listening");
    return { browser, server, origin: `http://127.0.0.1:${server.address().port}` };
  })();
  return runtime;
}

test.after(async () => {
  const current = await runtime;
  await current?.browser?.close();
  if (current?.server) {
    current.server.closeAllConnections();
    await new Promise((resolve) => current.server.close(resolve));
  }
});

async function openRuntime(t) {
  const current = await startRuntime();
  if (!current.unavailable) return current;
  assert.ok(!process.env.CI, `the map renderer check needs Chromium in CI: ${current.unavailable}`);
  t.skip(current.unavailable);
  return null;
}

async function openDay({ browser, origin }, { theme = "day", noWebGL2 = false, confirmedWalking = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  let composes = 0;
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/route-recommendations") { composes += 1; return route.fulfill({ json: composedDay(confirmedWalking) }); }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "not part of this check" } });
    return route.continue();
  });
  await context.addInitScript(({ theme, noWebGL2 }) => {
    try { localStorage.setItem("parranda:theme", theme); } catch {}
    if (noWebGL2) {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return kind === "webgl2" ? null : original.call(this, kind, ...rest);
      };
    }
  }, { theme, noWebGL2 });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${origin}/anywhere?place=Testville&lang=sv`);
  const route = page.getByRole("region", { name: "Rutten" });
  // On a phone the map stands in the day's header, above the stops; its
  // status lines (no tiles, no WebGL2) sit with it.
  const map = page.locator("header [data-map-overview]");
  return { context, page, route, map, pageErrors, composes: () => composes };
}

// The rendered colour of the map's own canvas at a point with no stop, line or
// control: the basemap's background layer (no tiles load here).
async function backgroundAt(page) {
  const canvas = page.locator('header [data-map-overview] canvas.maplibregl-canvas');
  // Bring the map fully into view before reading a pixel of it.
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const shot = await page.screenshot({ clip: { x: box.x + box.width - 60, y: box.y + box.height / 2, width: 4, height: 4 } });
  // A 4×4 PNG of one flat colour: decode its first pixel with the browser.
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 4; canvas.height = 4;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return [...context.getImageData(1, 1, 1, 1).data.slice(0, 3)];
  }, shot.toString("base64"));
}

const near = (actual, expected) => actual.every((value, i) => Math.abs(value - expected[i]) <= 3);

async function visibleStopPins(map) {
  const markers = map.locator(".route-map-marker:visible");
  await markers.first().waitFor();
  await waitForRouteMapLayout(map);
  const pins = await markers.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { label: element.textContent, x: Math.round(box.left), y: Math.round(box.top) };
  }));
  // The map can display a single stop number or a group such as "1–3,5".
  const numbers = pins.flatMap(({ label }) => label.split(",").flatMap((part) => {
    const [first, last = first] = part.split("–").map(Number);
    return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
  }));
  assert.deepEqual(numbers.sort((a, b) => a - b), STOPS.map((_, index) => index + 1), "every stop is visible once");
  return pins;
}

test("a theme switch recolours the drawn map without redrawing the day", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const PAPER = await mapPaper();
  assert.notDeepEqual(PAPER.day, PAPER.night, "day and night papers differ, so the switch is visible");
  const { context, page, map, pageErrors, composes } = await openDay(current, { theme: "day" });
  try {
    const before = await visibleStopPins(map);
    await map.getByText("Ritar kartan …").waitFor({ state: "detached" });
    await page.waitForTimeout(400);
    const dayPaper = await backgroundAt(page);
    assert.ok(near(dayPaper, PAPER.day), `day background ${dayPaper}`);
    const composed = composes();

    await page.getByRole("button", { name: "Kvällsläge" }).click();
    await page.waitForTimeout(400);
    const nightPaper = await backgroundAt(page);
    assert.ok(near(nightPaper, PAPER.night), `night background ${nightPaper}`);
    const after = await visibleStopPins(map);
    assert.deepEqual(after, before, "every marker stays where it was");
    assert.equal(composes(), composed, "the day is not composed again");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

for (const [confirmedWalking, visibleContent] of [[true, "rutten och stoppen"], [false, "stoppen"]]) {
  test(`with the tile provider down the map reports ${confirmedWalking ? "route and stops" : "stops only"}`, { timeout: 120_000 }, async (t) => {
    const current = await openRuntime(t);
    if (!current) return;
    const { context, map, pageErrors } = await openDay(current, { confirmedWalking });
    try {
      const status = map.getByRole("status").filter({ hasText: "Kartbakgrunden kunde inte hämtas" });
      await status.waitFor();
      await visibleStopPins(map);
      assert.equal(await status.innerText(), `Kartbakgrunden kunde inte hämtas — ${visibleContent} visas ändå.`);
      // The basemap's credit stays even without tiles. Only an actual walking
      // line earns the separate router credit inside the same attribution.
      const attribution = map.locator(".maplibregl-ctrl-attrib");
      assert.match(await attribution.innerText(), /OpenStreetMap/);
      assert.equal(await attribution.getByRole("link", { name: "FOSSGIS", exact: true }).count(), confirmedWalking ? 1 : 0);
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });
}

// Audit 15 Dec, P2.8: pins without a line read as a map that failed, and that
// no path was drawn was said only inside the closed "About this day and map".
for (const confirmedWalking of [false, true]) {
  test(`a drawn map ${confirmedWalking ? "with a walking path shows no missing-path caption" : "without a walking path says so on the map, in the controls' row, over no stop"}`, { timeout: 120_000 }, async (t) => {
    const current = await openRuntime(t);
    if (!current) return;
    const { context, map, pageErrors } = await openDay(current, { confirmedWalking });
    try {
      await visibleStopPins(map);
      const note = map.locator("[data-map-path-note]");
      if (confirmedWalking) {
        assert.equal(await note.count(), 0, "a drawn walking line needs no caption");
      } else {
        assert.equal(await note.innerText(), "Ingen gångväg ritad");
        const layout = await map.evaluate((root) => {
          const frame = root.querySelector("[data-route-map]").getBoundingClientRect();
          const pill = root.querySelector("[data-map-path-note] p").getBoundingClientRect();
          const buttons = [...root.querySelectorAll("[data-map-control]:not([data-map-path-note]) button")].map((b) => b.getBoundingClientRect());
          const markers = [...root.querySelectorAll(".route-map-marker")].map((m) => m.getBoundingClientRect());
          return {
            inside: pill.left >= frame.left && pill.right <= frame.right && pill.top >= frame.top && pill.bottom <= frame.bottom,
            lines: root.querySelector("[data-map-path-note] p").getClientRects().length,
            centreOffset: (pill.top + pill.bottom) / 2 - (buttons[0].top + buttons[0].bottom) / 2,
            gapToButtons: Math.min(...buttons.map((b) => b.left)) - pill.right,
            covered: markers.filter((m) => m.left < pill.right && m.right > pill.left && m.top < pill.bottom && m.bottom > pill.top).length,
          };
        });
        assert.ok(layout.inside, "the caption is on the map, not a line between the map and the day");
        assert.equal(layout.lines, 1, "one line at 390px");
        assert.ok(Math.abs(layout.centreOffset) <= 1, `centred on the controls' row (${layout.centreOffset})`);
        assert.ok(layout.gapToButtons >= 8, `clear of the controls (${layout.gapToButtons})`);
        assert.equal(layout.covered, 0, "no stop is set under the caption");
      }
      // On a drawn map the line under the frame never returns.
      assert.equal(await map.getByText("Stoppöversikt · gångväg saknas").count(), 0);
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });
}

test("without WebGL2 the map is one line and the day stays whole", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, route, map, pageErrors, composes } = await openDay(current, { noWebGL2: true });
  try {
    await map.getByRole("status").filter({ hasText: "Kartan kan inte visas i den här webbläsaren" }).waitFor();
    assert.equal(await map.locator(".maplibregl-map, .route-map-marker").count(), 0, "no half-drawn map");
    assert.equal(await map.getByText("Ritar kartan …").count(), 0, "no endless loader");
    for (const stop of STOPS) assert.equal(await route.getByRole("button", { name: new RegExp(stop.label) }).count(), 1, `${stop.label} is listed`);
    assert.ok(await page.getByRole("link", { name: /Öppna rutten i Maps/ }).count(), "the Maps route is offered");
    const composed = composes();
    await page.waitForTimeout(1500);
    assert.equal(composes(), composed, "nothing retries");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
