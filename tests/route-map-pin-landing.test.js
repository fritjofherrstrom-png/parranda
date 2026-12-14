"use strict";

/**
 * A new route's pins land on the map (RouteMap.tsx `land`, tailwind.css
 * `.route-map-pin-land`), in the real Planner, in Chromium:
 *
 *   - a new day: every stop's pin lands, in the route's order, a shortening
 *     beat apart (0, 43, 79, 108 ms), falling and fading in;
 *   - the same day drawn again (here: its walking path arriving with a
 *     rebuild) lands nothing: the pins already standing hold still;
 *   - one stop replaced: only that stop's pin lands, at once;
 *   - reduced motion: the pins only fade in, nothing moves.
 *
 * Every landing is recorded where the class is added, so the check does not
 * depend on catching a 360 ms animation mid-flight. /api/route-recommendations
 * is answered from fixtures; every other host is refused (no tiles load).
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
// Stop c replaced by a place the map has not shown.
const REPLACED = STOPS.map((stop) => (stop.id === "c" ? { id: "e", label: "Stop e", lat: 55.6, lng: 13.016, type: "gallery" } : stop));

function composedDay(stops, walking) {
  return {
    days: [{
      date: FIXTURE_DATE,
      experimental_agnostic_route_applied: true,
      primary_route: {
        id: "__agnostic_compose__",
        main_stops: stops,
        estimated_km: 2.4,
        legs: [],
        map_route_points: [],
        map_path_points: stops.map(({ lat, lng }) => ({ lat, lng })),
        confidence: "low",
        ...(walking ? {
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
  assert.ok(!process.env.CI, `the pin landing check needs Chromium in CI: ${current.unavailable}`);
  t.skip(current.unavailable);
  return null;
}

async function openDay({ browser, origin }, replies, { reducedMotion = "no-preference" } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, reducedMotion });
  let composes = 0;
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/route-recommendations") {
      const reply = replies[Math.min(composes, replies.length - 1)];
      composes += 1;
      return route.fulfill({ json: reply });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "not part of this check" } });
    return route.continue();
  });
  await context.addInitScript(() => {
    try { localStorage.setItem("parranda:theme", "day"); } catch {}
    // Every pin that is told to land, once, as it is told: its label, its
    // beat, whether it is a group pin, and the animations its style runs. A
    // group pin gets the class before it joins the map, so pins arriving
    // with it are read as they arrive.
    window.__landed = [];
    const seen = new WeakSet();
    const record = (node) => {
      if (seen.has(node)) return;
      seen.add(node);
      window.__landed.push({
        label: node.textContent,
        delay: node.style.getPropertyValue("--p-pin-delay"),
        group: node.classList.contains("route-map-marker--group"),
        animation: getComputedStyle(node).animationName,
      });
    };
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.target.classList?.contains("route-map-pin-land")) record(mutation.target);
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches(".route-map-pin-land")) record(node);
          node.querySelectorAll(".route-map-pin-land").forEach(record);
        }
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${origin}/anywhere?place=Testville&lang=sv`);
  const map = page.locator("header [data-map-overview]");
  await map.locator(".route-map-marker").first().waitFor();
  await waitForRouteMapLayout(map);
  const landed = async () => {
    await page.waitForTimeout(50);
    return page.evaluate(() => window.__landed.map((entry) => ({ ...entry })));
  };
  const forget = () => page.evaluate(() => { window.__landed = []; });
  return { context, page, map, pageErrors, landed, forget, composes: () => composes };
}

async function rebuild(page, map, rhythm, composesNow, before) {
  const adjust = page.getByRole("button", { name: "Justera", exact: true });
  if (await adjust.isVisible()) await adjust.click();
  await page.getByRole("button", { name: rhythm, exact: true }).click();
  const deadline = Date.now() + 15_000;
  while (composesNow() <= before && Date.now() < deadline) await page.waitForTimeout(50);
  assert.ok(composesNow() > before, `choosing ${rhythm} rebuilds the day`);
  await page.waitForTimeout(300);
  await waitForRouteMapLayout(map);
}

test("a new day's pins land in order; the same day redrawn holds still; a replaced stop lands alone", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const replies = [composedDay(STOPS, false), composedDay(STOPS, true), composedDay(REPLACED, true)];
  const { context, page, map, pageErrors, landed, forget, composes } = await openDay(current, replies);
  try {
    const first = (await landed()).filter((entry) => !entry.group);
    assert.deepEqual(first.map(({ label, delay }) => [label, delay]),
      [["1", "0ms"], ["2", "43ms"], ["3", "79ms"], ["4", "108ms"]], "every pin lands, in the route's order, a shortening beat apart");
    for (const entry of first) assert.match(entry.animation, /parranda-pin-fade.*parranda-pin-drop/, "it falls and fades in");
    // A group pin drawn with the new day lands with its first member.
    for (const entry of (await landed()).filter((item) => item.group)) {
      const firstMember = Number(entry.label.split(/[–,]/)[0]);
      assert.equal(entry.delay, first[firstMember - 1].delay, `group ${entry.label} lands with stop ${firstMember}`);
    }
    // Landed, the class is gone: a map shown again does not drop its pins twice.
    assert.equal(await map.locator(".route-map-pin-land").count(), 0);

    await forget();
    // Mark the pins standing now, so the check knows the map really drew its
    // pins again (new elements) rather than leaving them in place.
    await map.evaluate((frame) => frame.querySelectorAll(".route-map-marker").forEach((node) => { node.dataset.before = ""; }));
    await rebuild(page, map, "Lugn", composes, 1);
    await page.waitForFunction(() => !document.querySelector("header [data-map-overview] .route-map-marker[data-before]")
      && document.querySelectorAll("header [data-map-overview] .route-map-marker").length > 0, null, { timeout: 15_000 });
    assert.deepEqual(await landed(), [], "the same stops drawn again (now with their walking path) land nothing");

    await forget();
    await rebuild(page, map, "Fylld", composes, 2);
    await page.getByRole("region", { name: "Rutten" }).getByText("Stop e").waitFor();
    const replaced = await landed();
    assert.deepEqual(replaced.filter((entry) => !entry.group).map(({ label, delay }) => [label, delay]),
      [["3", "0ms"]], "only the replaced stop's pin lands, at once");
    for (const entry of replaced.filter((item) => item.group)) assert.equal(entry.delay, "0ms");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("a landing cut short by a hidden map does not replay when the map is shown again", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, map, pageErrors, composes } = await openDay(current, [composedDay(STOPS, true), composedDay(REPLACED, true)]);
  try {
    // Hide the map while the replaced stop is mid-drop (its animation running).
    await map.evaluate((frame) => {
      new MutationObserver((mutations, observer) => {
        if (!frame.querySelector(".route-map-pin-land")) return;
        observer.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.__runningWhenHidden = frame.getAnimations({ subtree: true })
            .some((animation) => /parranda-pin/.test(animation.animationName || "") && animation.playState === "running");
          frame.style.display = "none";
          window.__hiddenMidLanding = true;
        }));
      }).observe(frame, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    });
    await rebuild(page, map, "Fylld", composes, 1);
    await page.waitForFunction(() => window.__hiddenMidLanding === true);
    assert.equal(await page.evaluate(() => window.__runningWhenHidden), true, "the map was hidden mid-drop");
    // animationcancel arrives with the next style update: wait for it, not a fixed time.
    const ended = await page.waitForFunction(() => !document.querySelector("header [data-map-overview] .route-map-pin-land"), null, { timeout: 5_000 })
      .then(() => true, () => false);
    assert.equal(ended, true, "the cut-short landing ends with the hidden map");
    await map.evaluate((frame) => { frame.style.display = ""; });
    await page.waitForTimeout(100);
    const replaying = await map.evaluate((frame) => frame.getAnimations({ subtree: true })
      .filter((animation) => /parranda-pin/.test(animation.animationName || "")).length);
    assert.equal(replaying, 0, "shown again, its pins stand still");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("with reduced motion the pins only fade in", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, pageErrors, landed } = await openDay(current, [composedDay(STOPS, false)], { reducedMotion: "reduce" });
  try {
    const first = (await landed()).filter((entry) => !entry.group);
    assert.equal(first.length, STOPS.length);
    for (const entry of first) assert.equal(entry.animation, "parranda-pin-fade", "a fade, no fall");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
