"use strict";

/**
 * "Something wrong with this place?" (PlaceReport.tsx) in the real Planner,
 * in Chromium, against the real owner routes and report store:
 *
 *   - on a server that takes reports, an open stop's place information ends
 *     with the link, even when the stop has no source line of its own;
 *   - the form asks what is wrong before it sends, Cancel gives the link its
 *     focus back, and a report lands in the queue with the place's id, name
 *     and source family, the kind, the hours and the comment, nothing else;
 *   - an OpenStreetMap place also offers its own page, to fix it for everyone;
 *   - on a server without the owner's corrections (the default) there is no
 *     link at all.
 *
 * /api/route-recommendations is answered from a fixture; the owner session and
 * the report go to the app itself; every other host is refused.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");

const { buildApp } = require("../server/app");
const { createOwnerCorrectionStore } = require("../server/planner/owner-corrections");
const { createOwnerAuth, hashOwnerKey } = require("../server/owner/owner-auth");
const { createPlaceReportStore } = require("../server/owner/place-reports");

const FIXTURE_DATE = "2026-09-27";
const FIXED_NOW = new Date(`${FIXTURE_DATE}T10:00:00Z`);
const STOPS = [
  { id: "osm-node-101", label: "Stop a", lat: 55.595, lng: 12.99, type: "museum" },
  { id: "osm-node-102", label: "Stop b", lat: 55.598, lng: 12.998, type: "park" },
  { id: "overture-5e2b1c0a-0000-4000-8000-000000000003", label: "Stop c", lat: 55.601, lng: 13.004, type: "cafe" },
];
const silent = { warn: () => {}, error: () => {}, info: () => {} };

function composedDay(stops) {
  return {
    days: [{
      date: FIXTURE_DATE,
      experimental_agnostic_route_applied: true,
      primary_route: {
        id: "__agnostic_compose__",
        main_stops: stops,
        estimated_km: 1.8,
        legs: [],
        map_route_points: [],
        map_path_points: stops.map(({ lat, lng }) => ({ lat, lng })),
        confidence: "low",
        geometry_source: "heuristic",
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

async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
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
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "place-report-"));
    const withReports = await listen(buildApp({
      ownerCorrections: createOwnerCorrectionStore({ directory, logger: silent }),
      ownerAuth: createOwnerAuth({ keyHash: hashOwnerKey("a local test key, long enough", { N: 1024 }), directory, logger: silent }),
      placeReports: createPlaceReportStore({ directory, logger: silent }),
    }));
    const withoutOwner = await listen(buildApp({
      ownerCorrections: createOwnerCorrectionStore({ directory: undefined, logger: silent }),
      ownerAuth: createOwnerAuth({ keyHash: null, directory: undefined, logger: silent }),
      placeReports: createPlaceReportStore({ directory: undefined, logger: silent }),
    }));
    return { browser, directory, withReports, withoutOwner };
  })();
  return runtime;
}

test.after(async () => {
  const current = await runtime;
  await current?.browser?.close();
  for (const side of [current?.withReports, current?.withoutOwner]) {
    if (!side) continue;
    side.server.closeAllConnections();
    await new Promise((resolve) => side.server.close(resolve));
  }
  if (current?.directory) fs.rmSync(current.directory, { recursive: true, force: true });
});

async function openRuntime(t) {
  const current = await startRuntime();
  if (!current.unavailable) return current;
  assert.ok(!process.env.CI, `the report check needs Chromium in CI: ${current.unavailable}`);
  t.skip(current.unavailable);
  return null;
}

async function openStop({ browser }, origin, index) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/route-recommendations") return route.fulfill({ json: composedDay(STOPS) });
    if (url.pathname === "/api/owner/session" || url.pathname === "/api/place-reports") return route.continue();
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "not part of this check" } });
    return route.continue();
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(FIXED_NOW);
  const session = page.waitForResponse((reply) => new URL(reply.url()).pathname === "/api/owner/session");
  await page.goto(`${origin}/anywhere?place=Testville&lang=sv`);
  await (await session).finished();
  const row = page.locator(`[aria-controls="route-stop-panel-${index}"]`);
  await row.click();
  const panel = page.locator(`#route-stop-panel-${index}`);
  await panel.waitFor();
  return { context, page, panel, pageErrors };
}

const readReports = (directory) => {
  const file = path.join(directory, "reports.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
};

test("a stop's place information ends with a report link that sends what is wrong, and only that", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, panel, pageErrors } = await openStop(current, current.withReports.origin, 1);
  try {
    // The fixture stop has no source line: the link alone opens the section.
    await panel.getByText("Om platsinformationen", { exact: true }).click();
    const link = panel.getByRole("button", { name: "Något fel med stället?", exact: true });
    await link.click();
    const form = panel.getByRole("form", { name: "Rapportera ett fel" });
    await form.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Har stängt för gott", "the first choice takes focus");
    // An OpenStreetMap place offers its own page.
    assert.equal(await form.getByRole("link", { name: /OpenStreetMap/ }).getAttribute("href"), "https://www.openstreetmap.org/node/102");
    // The bots' field is out of reach for people.
    const honeypot = form.locator('input[name="website"]');
    assert.equal(await honeypot.getAttribute("tabindex"), "-1");
    assert.equal(await honeypot.getAttribute("aria-hidden"), "true");

    // Cancel closes the form and gives the link its focus back.
    await form.getByRole("button", { name: "Avbryt", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Något fel med stället?");

    await link.click();
    // Nothing goes until it says what is wrong.
    await form.getByRole("button", { name: "Skicka", exact: true }).click();
    await form.getByRole("alert").filter({ hasText: "Välj vad som inte stämmer." }).waitFor();
    assert.deepEqual(readReports(current.directory), []);

    await form.getByRole("button", { name: "Fel öppettider", exact: true }).click();
    assert.equal(await form.getByRole("button", { name: "Fel öppettider", exact: true }).getAttribute("aria-pressed"), "true");
    await form.getByLabel("Rätt tider, om du vet dem").fill("tis–sön 10–17");
    await form.getByLabel("Något mer? (valfritt)").fill("Skylt på dörren");
    await form.getByRole("button", { name: "Skicka", exact: true }).click();
    const thanks = panel.getByRole("status").filter({ hasText: "Tack! Vi tittar på det." });
    await thanks.waitFor();
    assert.equal(await thanks.evaluate((node) => node === document.activeElement), true, "the thanks takes the focus the form had");

    const reports = readReports(current.directory);
    assert.equal(reports.length, 1);
    const { id, at, ...report } = reports[0];
    assert.match(id, /^r_/);
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.deepEqual(report, {
      v: 1, event: "report",
      target: { id: "osm-node-102", label: "Stop b", source: "osm" },
      kind: "wrong_hours", comment: "Skylt på dörren", hours: "tis–sön 10–17",
    }, "the place, what is wrong and the words given: nothing about the sender");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("a place outside OpenStreetMap has no OpenStreetMap link", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, panel, pageErrors } = await openStop(current, current.withReports.origin, 2);
  try {
    await panel.getByText("Om platsinformationen", { exact: true }).click();
    await panel.getByRole("button", { name: "Något fel med stället?", exact: true }).click();
    const form = panel.getByRole("form", { name: "Rapportera ett fel" });
    await form.waitFor();
    assert.equal(await form.getByRole("link", { name: /OpenStreetMap/ }).count(), 0);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("without the owner's corrections the day offers no report link", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, panel, pageErrors } = await openStop(current, current.withoutOwner.origin, 1);
  try {
    // The session answered (404); the panel has settled.
    await panel.getByRole("group", { name: "Ändra stopp" }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "Något fel med stället?" }).count(), 0);
    assert.equal(await panel.getByText("Om platsinformationen").count(), 0, "a stop with no source line has no section to open");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
