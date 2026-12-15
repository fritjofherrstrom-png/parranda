"use strict";

/**
 * Route markers never sit under the map's own controls.
 *
 * On a phone the Planner's map is a strip about 190px tall with the map's zoom
 * bar in the top-left corner, the attribution along the bottom and the expand
 * button in the top-right corner. A fit that padded the day by one symmetric
 * margin put the day's outermost stop under a control: at 390px the woven Live
 * stop, which the engine appends last, was covered by the expand button and a
 * tap on its centre hit the button.
 *
 * This opens the real Planner in Chromium with synthetic days that reach each
 * corner, the Live stop last in every one, and checks every marker's visible
 * disc against the expand button, the zoom bar and the attribution at 320, 390
 * and 1280px: collapsed, expanded and collapsed again, since the day is fitted
 * again after each transition. A disc below the fold is scrolled into view
 * before its centre is hit-tested, and a centre that cannot be hit-tested
 * fails. The expanded map must show the day at least as close as the collapsed
 * one. Presentation only: the fixture's stops are drawn as given.
 *
 * /api/route-recommendations is answered inside the browser from a fixture and
 * every other host, map tiles included, is refused, so no provider or live
 * network runs.
 *
 * Needs Chromium: PARRANDA_TEST_CHROMIUM=<executable>, a Playwright-managed
 * browser (`npx playwright-core install chromium`), or Google Chrome, which
 * GitHub-hosted runners ship. Without one it skips locally and fails in CI.
 */

const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");

const { buildApp } = require("../server/app");

const FIXTURE_DATE = "2026-09-27";
const FIXED_NOW = new Date(`${FIXTURE_DATE}T10:00:00Z`);
const WIDTHS = [320, 390, 1280];
// The usual Tailwind transition is 150ms; allow it and the observed resize fit
// to settle before measuring. The delayed-transition regression below also
// exercises a transition that outlasts the former 400ms fallback.
const SETTLE_MS = 600;

const CHROMIUM_LAUNCHES = [
  process.env.PARRANDA_TEST_CHROMIUM && { executablePath: process.env.PARRANDA_TEST_CHROMIUM },
  {},
  { channel: "chrome" },
].filter(Boolean);

function stop(id, lat, lng) {
  return { id, label: `Stop ${id.toUpperCase()}`, lat, lng, type: "museum", daypart: "afternoon" };
}

// The woven evening event, as event-route-stop-weave appends it: last.
function liveStop(lat, lng) {
  return {
    id: "live-event-ev-quay",
    label: "Quay concert",
    lat,
    lng,
    daypart: "evening",
    is_live_event: true,
    event_id: "ev-quay",
    starts_at: `${FIXTURE_DATE}T17:00:00Z`,
    timezone: "Europe/Stockholm",
  };
}

// Days shaped to fill the map, so a fit that ignored the controls would put a
// stop in each corner they occupy.
const DAYS = {
  "north-east corner (the Live stop)": [
    stop("a", 55.5982, 12.9905),
    stop("b", 55.6005, 12.997),
    stop("c", 55.6021, 13.003),
    stop("d", 55.6036, 13.0085),
    liveStop(55.605, 13.0125),
  ],
  "north-west corner": [
    stop("a", 55.605, 12.9905),
    stop("b", 55.6036, 12.9945),
    stop("c", 55.6021, 13.0),
    stop("d", 55.6005, 13.006),
    liveStop(55.5982, 13.0125),
  ],
  "every corner": [
    stop("a", 55.5982, 12.9905),
    stop("b", 55.605, 12.9905),
    stop("c", 55.605, 13.0125),
    liveStop(55.5982, 13.0125),
  ],
  // The 2 km day that reproduced the fault: the Live stop is the north-east end.
  "diagonal, Live stop north-east": [
    stop("a", 55.595, 12.99),
    stop("b", 55.598, 12.998),
    stop("c", 55.601, 13.004),
    stop("d", 55.603, 13.01),
    liveStop(55.606, 13.018),
  ],
  // Two stops 80 m apart are drawn beside their coordinates, one of them
  // further into the north-east corner than its coordinate.
  "clustered north-east corner": [
    stop("a", 55.595, 12.99),
    stop("b", 55.598, 12.998),
    stop("c", 55.601, 13.004),
    stop("d", 55.6055, 13.0165),
    liveStop(55.6062, 13.0178),
  ],
};

function composedDay(stops) {
  return {
    days: [
      {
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
        },
        alternatives: [],
      },
    ],
    // With source-backed structure and settled Live, no silent re-ask follows.
    place_structure: {
      provenance: "agnostic_anchor",
      area_count: 1,
      district_day: {
        areas: [{ center: { lat: stops[0].lat, lng: stops[0].lng }, stops: [] }],
        legs: [],
        covered_intents: [],
        missing_intents: [],
      },
    },
    live_events: { coverage: "covered", tonight: [], this_week: [] },
    agnostic_route_output_experiment: { promotion: { promote: true, readiness: "promotable" } },
  };
}

// --- browser + server ---------------------------------------------------

let runtime;

function startRuntime() {
  runtime ??= (async () => {
    let chromium;
    try {
      ({ chromium } = require("playwright-core"));
    } catch (error) {
      return { unavailable: `playwright-core is not installed (${error.code || error.message})` };
    }
    const errors = [];
    let browser = null;
    for (const options of CHROMIUM_LAUNCHES) {
      try {
        browser = await chromium.launch(options);
        break;
      } catch (error) {
        errors.push(`${JSON.stringify(options)}: ${error.message.split("\n")[0]}`);
      }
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
  // CI must never lose this check silently.
  assert.ok(!process.env.CI, `the route map control check needs Chromium in CI: ${current.unavailable}`);
  t.skip(
    `${current.unavailable}; install Google Chrome, run \`npx playwright-core install chromium\`, or set PARRANDA_TEST_CHROMIUM`,
  );
  return null;
}

async function openDay({ browser, origin }, { width, stops }) {
  const context = await browser.newContext({
    viewport: { width, height: width >= 1024 ? 800 : 844 },
    deviceScaleFactor: 1,
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/route-recommendations") return route.fulfill({ json: composedDay(stops) });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "not part of this check" } });
    return route.continue();
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${origin}/anywhere?place=Testville&lang=sv`);
  // Phones draw the map in the day's header, between the picks line and the
  // facts; from 64rem the planner puts the same map beside the day, sticky, at
  // the window's height, with no expand control (there is nothing left to
  // expand into).
  const route = width >= 1024
    ? page.getByRole("complementary", { name: "Karta över dagen" })
    : page.locator("header [data-route-map]");
  // Every stop is on the map once: its own number, or in a group pin naming it.
  await page.waitForFunction((n) => {
    const numbers = [...document.querySelectorAll('header [data-route-map] .route-map-marker, aside[aria-label="Karta över dagen"] .route-map-marker')]
      .filter((element) => getComputedStyle(element).visibility !== "hidden")
      .flatMap((element) => element.textContent.trim().split(",").flatMap((part) => {
        const [a, b] = part.split("–").map(Number);
        return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a];
      })).sort((a, b) => a - b);
    return numbers.length === n && numbers.every((value, index) => value === index + 1);
  }, stops.length, { timeout: 15_000 });
  await route.getByText("Ritar kartan …").waitFor({ state: "detached" });
  // A new day's pins land (a short drop, then still); geometry is read at rest.
  await page.waitForFunction(() => !document.querySelector(".route-map-pin-land"));
  return { context, page, route, pageErrors };
}

// Runs in the page: every marker's visible disc (the 44px marker's ::before)
// against the map and each control, by geometry and by hit test. It may scroll
// the page.
function measureMap({ expandNames, sideMap = false }) {
  const frame = document.querySelector(
    sideMap ? 'aside[aria-label="Karta över dagen"] .maplibregl-map' : 'header [data-route-map] .maplibregl-map',
  ).parentElement;
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  const round = (b) => `x ${Math.round(b.left)}-${Math.round(b.right)}, y ${Math.round(b.top)}-${Math.round(b.bottom)}`;
  const map = box(frame.querySelector(".maplibregl-map"));
  // Found by its accessible name, whether that is a label or visible text.
  const expand = [...frame.querySelectorAll("button")].find((button) =>
    expandNames.includes((button.getAttribute("aria-label") || button.textContent || "").trim()),
  );
  // A phone's collapsed map is a still overview: it takes no zoom gesture and
  // shows no zoom bar (RouteMap `still`), so only Expand and the attribution
  // must stay clear of the stops there.
  const still = frame.closest("[data-route-map]")?.hasAttribute("data-still") || frame.hasAttribute("data-still");
  const controls = {
    ...(sideMap ? {} : { "the expand button": expand }),
    ...(still ? {} : { "the zoom bar": frame.querySelector(".maplibregl-ctrl-group") }),
    "the attribution": frame.querySelector(".maplibregl-ctrl-attrib"),
  };
  const problems = Object.entries(controls)
    .filter(([, element]) => !element || !(element.getBoundingClientRect().width > 0))
    .map(([name]) => `${name} is not on the map`);
  // Drawn discs only: a stop inside a group pin hides its own disc.
  const discs = [...frame.querySelectorAll(".route-map-marker")].filter((marker) => getComputedStyle(marker).visibility !== "hidden").map((marker) => {
    const rect = box(marker);
    const inset = parseFloat(getComputedStyle(marker, "::before").top) || 0;
    const disc = { left: rect.left + inset, top: rect.top + inset, right: rect.right - inset, bottom: rect.bottom - inset };
    const name = `marker ${marker.textContent.trim()} (${round({
      left: disc.left - map.left,
      top: disc.top - map.top,
      right: disc.right - map.left,
      bottom: disc.bottom - map.top,
    })})`;
    if (disc.left < map.left || disc.top < map.top || disc.right > map.right || disc.bottom > map.bottom) {
      problems.push(`${name} is cut off by the map edge`);
    }
    for (const [control, element] of Object.entries(controls)) {
      if (!element) continue;
      const covered = box(element);
      const overlapX = Math.min(disc.right, covered.right) - Math.max(disc.left, covered.left);
      const overlapY = Math.min(disc.bottom, covered.bottom) - Math.max(disc.top, covered.top);
      if (overlapX > 0 && overlapY > 0) {
        const share = Math.round((100 * overlapX * overlapY) / ((disc.right - disc.left) * (disc.bottom - disc.top)));
        problems.push(`${name} is ${share}% under ${control} (${round({
          left: covered.left - map.left,
          top: covered.top - map.top,
          right: covered.right - map.left,
          bottom: covered.bottom - map.top,
        })})`);
      }
    }
    return { marker, name, disc };
  });
  // A tap on each disc's centre, once all geometry above is read (scrolling
  // moves everything). elementFromPoint sees only the viewport, and the
  // expanded map reaches below the fold, so a disc that is not wholly inside
  // the viewport is scrolled to its middle first. "Wholly", not "centre
  // inside": elementFromPoint hit-tests whole pixels, so a centre in the last
  // fractional row (y 843.8 of 844) is outside it and returns null. A centre
  // that still cannot be hit-tested is a check that did not run: it fails.
  for (const { marker, name } of discs) {
    const centre = () => {
      const rect = marker.getBoundingClientRect();
      return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2, top: rect.top, bottom: rect.bottom };
    };
    let { x, y, top, bottom } = centre();
    if (top < 0 || bottom > innerHeight) {
      window.scrollBy(0, y - innerHeight / 2);
      ({ x, y } = centre());
    }
    const hit = x >= 0 && x < innerWidth && y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
    if (!hit) {
      problems.push(`${name}'s centre could not be hit-tested: it is outside the viewport`);
      continue;
    }
    const hitControl = Object.entries(controls).find(([, element]) => element && element.contains(hit));
    if (hitControl) problems.push(`a tap on ${name}'s centre hits ${hitControl[0]}`);
  }
  const xs = discs.map(({ disc }) => (disc.left + disc.right) / 2);
  const ys = discs.map(({ disc }) => (disc.top + disc.bottom) / 2);
  return {
    // Stops shown: one per own disc, every named stop per group disc.
    markers: discs.reduce((sum, { marker }) => sum + marker.textContent.trim().split(",").reduce((count, part) => {
      const [a, b] = part.split("–").map(Number);
      return count + (b ? b - a + 1 : 1);
    }, 0), 0),
    height: Math.round(map.bottom - map.top),
    // How large the day is drawn: the diagonal of the markers' extent.
    spread: Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)),
    problems,
  };
}

const { waitForRouteMapLayout } = require('./helpers/route-map-ready');
const EXPAND_NAMES = ["Förstora kartan", "Förminska kartan"];

test("map controls have a 44px touch target in the mobile overview and expanded map", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, route } = await openDay(current, { width: 320, stops: DAYS["diagonal, Live stop north-east"] });
  try {
    for (const expandName of EXPAND_NAMES) {
      await waitForRouteMapLayout(route);
      if (expandName === EXPAND_NAMES[1]) {
        const zoom = route.locator(".maplibregl-ctrl-top-left button");
        assert.deepEqual(await zoom.evaluateAll(buttons => buttons.map(button => ({
          name: button.getAttribute("aria-label"), title: button.title,
        }))), [
          { name: "Zooma in", title: "Zooma in" },
          { name: "Zooma ut", title: "Zooma ut" },
        ]);
      }
      const locate = route.getByRole("button", { name: "Visa min position", exact: true });
      const refit = route.getByRole("button", { name: "Återställ kartvyn", exact: true });
      const expand = route.getByRole("button", { name: expandName, exact: true });
      assert.equal((await expand.innerText()).trim(), "", "the expand action uses an icon with an accessible name");
      assert.equal(await refit.count(), expandName === EXPAND_NAMES[0] ? 0 : 1,
        "reset is available on the interactive map, without occupying the still overview");
      const controls = expandName === EXPAND_NAMES[0] ? [locate, expand] : [locate, refit, expand];
      for (const button of controls) {
        await button.scrollIntoViewIfNeeded();
        const covered = await button.evaluate(element => {
          const rect = element.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          const edge = 21.5; // Just inside each edge of a 44px square.
          return [[x - edge, y], [x + edge, y], [x, y - edge], [x, y + edge]]
            .every(([left, top]) => element.contains(document.elementFromPoint(left, top)));
        });
        assert.ok(covered, `in the ${expandName} state, ${await button.getAttribute("aria-label")} needs a 44px touch target`);
      }
      if (expandName === EXPAND_NAMES[0]) await expand.click();
    }
  } finally {
    await context.close();
  }
});

// The hit test itself, at the edge that failed in CI (run 37232695990): a
// marker whose centre lies in the viewport's last fractional pixel row. The
// day's layout decides where the map falls, so the page is nudged until marker
// 1's centre sits 0.2px above the fold, exactly; the check must still reach it.
test("a marker centred in the viewport's last fractional pixel row is still hit-tested", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page } = await openDay(current, { width: 390, stops: DAYS["diagonal, Live stop north-east"] });
  try {
    const centreY = () => page.evaluate(() => {
      const rect = [...document.querySelectorAll('header [data-route-map] .route-map-marker')].find((element) => getComputedStyle(element).visibility !== "hidden").getBoundingClientRect();
      return { y: (rect.top + rect.bottom) / 2, innerHeight, scrollY };
    });
    const start = await centreY();
    assert.equal(start.scrollY, 0);
    // Move the whole day down (or up) by the difference, keeping layout intact.
    const shift = start.innerHeight - 0.2 - start.y;
    await page.addStyleTag({ content: `main { position: relative; top: ${shift}px; }` });
    const placed = await centreY();
    assert.ok(placed.y < placed.innerHeight && placed.y > placed.innerHeight - 1, `marker 1 centre at ${placed.y} of ${placed.innerHeight}`);
    const measured = await page.evaluate(measureMap, { expandNames: EXPAND_NAMES });
    assert.deepEqual(measured.problems.filter((p) => /could not be hit-tested/.test(p)), []);
  } finally {
    await context.close();
  }
});

for (const width of WIDTHS) {
  test(`route markers stay clear of the map controls at ${width}px, collapsed and expanded`, { timeout: 180_000 }, async (t) => {
    const current = await openRuntime(t);
    if (!current) return;
    const problems = [];
    const sideMap = width >= 1024;
    for (const [dayName, stops] of Object.entries(DAYS)) {
      const { context, page, route, pageErrors } = await openDay(current, { width, stops });
      try {
        const states = {};
        for (const state of sideMap ? ["collapsed"] : ["collapsed", "expanded", "collapsed again"]) {
          if (state !== "collapsed") {
            await route.getByRole("button", { name: state === "expanded" ? "Förstora kartan" : "Förminska kartan" }).click();
            await page.waitForTimeout(SETTLE_MS);
          }
          await waitForRouteMapLayout(route);
          const measured = await page.evaluate(measureMap, { expandNames: EXPAND_NAMES, sideMap });
          states[state] = measured;
          const where = `${dayName} at ${width}px, ${state}`;
          if (measured.markers !== stops.length) problems.push(`${where}: ${measured.markers} of ${stops.length} markers drawn`);
          problems.push(...measured.problems.map((problem) => `${where}: ${problem}`));
        }
        if (sideMap) {
          if (pageErrors.length) problems.push(`${dayName} at ${width}px: the Planner threw: ${pageErrors.join("; ")}`);
          continue;
        }
        const { collapsed, expanded } = states;
        const collapsedAgain = states["collapsed again"];
        if (!(expanded.height > collapsed.height)) {
          problems.push(`${dayName} at ${width}px: the map did not grow (${collapsed.height}px → ${expanded.height}px)`);
        }
        if (expanded.spread < collapsed.spread - 1) {
          problems.push(
            `${dayName} at ${width}px: expanding drew the day smaller (${Math.round(collapsed.spread)}px → ${Math.round(expanded.spread)}px)`,
          );
        }
        // The fit itself is restored: a wrong fit is a quarter zoom step, about
        // 19% of the spread. Pins near a control may nudge by up to half their
        // radius (11px) differently as the controls settle; the places do not.
        if (Math.abs(collapsedAgain.spread - collapsed.spread) > 12) {
          problems.push(
            `${dayName} at ${width}px: collapsing again did not return to the collapsed fit ` +
              `(${Math.round(collapsed.spread)}px → ${Math.round(collapsedAgain.spread)}px)`,
          );
        }
        if (pageErrors.length) problems.push(`${dayName} at ${width}px: the Planner threw: ${pageErrors.join("; ")}`);
      } finally {
        await context.close();
      }
    }
    assert.deepEqual(problems, [], `route markers under the map's controls:\n${problems.join("\n")}`);
  });
}

test("the expanded map shows a phone's day closer than the collapsed one", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, route } = await openDay(current, { width: 320, stops: DAYS["diagonal, Live stop north-east"] });
  try {
    const collapsed = await page.evaluate(measureMap, { expandNames: EXPAND_NAMES });
    await route.getByRole("button", { name: "Förstora kartan" }).click();
    await page.waitForTimeout(SETTLE_MS);
    const expanded = await page.evaluate(measureMap, { expandNames: EXPAND_NAMES });
    // The larger collapsed map already fits more of the day. Expansion still
    // adds usable height and zooms in, until the phone's width limits the fit.
    assert.ok(expanded.height >= collapsed.height * 2, 'expansion doubles the usable map height');
    assert.ok(
      expanded.spread > collapsed.spread * 1.25,
      `expected the day drawn larger once expanded: ${Math.round(collapsed.spread)}px → ${Math.round(expanded.spread)}px`,
    );
  } finally {
    await context.close();
  }
});

test("a delayed shrink refits to the rendered mobile size after the old timer bound", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const stops = DAYS["north-east corner (the Live stop)"];
  const { context, page, route } = await openDay(current, { width: 320, stops });
  try {
    await page.evaluate(() => {
      document.querySelector('header [data-route-map] .maplibregl-map').parentElement.style.transitionDuration = "1200ms";
    });
    await waitForRouteMapLayout(route);
    const original = await page.evaluate(measureMap, { expandNames: EXPAND_NAMES });
    for (const name of ["Förstora kartan", "Förminska kartan"]) {
      await route.getByRole("button", { name }).click();
      // Controlled CSS duration, not a wait for provider completion. This must
      // expose the former timer fitting before the final rendered height.
      await page.waitForTimeout(1600);
      const measured = await page.evaluate(measureMap, { expandNames: EXPAND_NAMES });
      assert.equal(measured.markers, stops.length);
      assert.deepEqual(measured.problems, [], name);
      if (name === "Förminska kartan") {
        assert.equal(measured.height, original.height);
        assert.ok(Math.abs(measured.spread - original.spread) <= 1, "shrinking restores the complete collapsed fit");
      }
    }
  } finally {
    await context.close();
  }
});
