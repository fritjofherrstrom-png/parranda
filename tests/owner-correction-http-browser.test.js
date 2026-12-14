"use strict";

/**
 * The owner's corrections in an open stop (OwnerCorrection.tsx and the
 * planner's correctStop), in Chromium, against the real owner routes and
 * corrections log:
 *
 *   - the signed-in owner gets Hide everywhere and Fix the type under the
 *     day's own edits, and no "Something wrong with this place?" (a report to
 *     themselves); a visitor gets the report link and no owner row;
 *   - Hide everywhere asks why before it writes, writes the place (id, name,
 *     source family, position) and the reason, then rebuilds the day like
 *     Replace; the receipt names the correction, and its Undo revokes it
 *     before it puts the previous day back, without asking for a new day;
 *   - Fix the type offers the loader's own kinds (not the one the place has),
 *     writes that kind's OpenStreetMap tag and rebuilds the stop the same way;
 *   - an Undo the server will not take (signed out meanwhile) keeps the day
 *     that matches the correction and says why.
 *
 * /api/route-recommendations is answered from a fixture: a Replace answers
 * with "Stop d" in the replaced stop's place. The owner session and the
 * corrections go to the app itself; every other host is refused.
 *
 * PARRANDA_REVIEW_SHOTS=<dir> also saves the screens a design review needs.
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

const TEST_KEY = "a local test key, long enough";
const FIXTURE_DATE = "2026-09-27";
const FIXED_NOW = new Date(`${FIXTURE_DATE}T10:00:00Z`);
const STOPS = [
  { id: "osm-node-101", label: "Stop a", lat: 55.595, lng: 12.99, type: "museum" },
  { id: "osm-node-102", label: "Stop b", lat: 55.598, lng: 12.998, type: "park" },
  { id: "overture-5e2b1c0a-0000-4000-8000-000000000003", label: "Stop c", lat: 55.601, lng: 13.004, type: "cafe" },
];
const STOP_D = { id: "osm-node-104", label: "Stop d", lat: 55.597, lng: 12.995, type: "gallery" };
const silent = { warn: () => {}, error: () => {}, info: () => {} };
const SHOTS = process.env.PARRANDA_REVIEW_SHOTS || null;

function composedDay(stops, edit = null) {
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
    agnostic_route_output_experiment: {
      promotion: { promote: true, readiness: "promotable" },
      ...(edit ? { day_edit: { status: "applied", ...edit } } : {}),
    },
  };
}

// The fixture's answer: a Replace puts Stop d where the replaced stop was.
function answer(body) {
  const edit = body?.day_edit;
  if (edit?.action !== "replace") return composedDay(STOPS);
  const stops = STOPS.map((stop) => (stop.id === edit.candidate_id ? STOP_D : stop));
  return composedDay(stops, { candidate_id: edit.candidate_id, replacement_candidate_id: STOP_D.id });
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
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "owner-correction-"));
    const app = await listen(buildApp({
      ownerCorrections: createOwnerCorrectionStore({ directory, logger: silent }),
      ownerAuth: createOwnerAuth({ keyHash: hashOwnerKey(TEST_KEY, { N: 1024 }), directory, logger: silent }),
      placeReports: createPlaceReportStore({ directory, logger: silent }),
    }));
    return { browser, directory, app };
  })();
  return runtime;
}

test.after(async () => {
  const current = await runtime;
  await current?.browser?.close();
  if (current?.app) {
    current.app.server.closeAllConnections();
    await new Promise((resolve) => current.app.server.close(resolve));
  }
  if (current?.directory) fs.rmSync(current.directory, { recursive: true, force: true });
});

async function openRuntime(t) {
  const current = await startRuntime();
  if (!current.unavailable) return current;
  assert.ok(!process.env.CI, `the owner check needs Chromium in CI: ${current.unavailable}`);
  t.skip(current.unavailable);
  return null;
}

const readLog = (directory) => {
  const file = path.join(directory, "corrections.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
};

async function openStop({ browser, app }, index, { owner = true, night = false } = {}) {
  const origin = app.origin;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const dayRequests = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/route-recommendations") {
      const body = route.request().postDataJSON();
      dayRequests.push(body);
      return route.fulfill({ json: answer(body) });
    }
    if (url.pathname.startsWith("/api/owner/") || url.pathname === "/api/place-reports") return route.continue();
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "not part of this check" } });
    return route.continue();
  });
  if (owner) {
    const signIn = await context.request.post(`${origin}/api/owner/session`, { data: { key: TEST_KEY }, headers: { Origin: origin } });
    assert.equal(signIn.status(), 200, "the test owner signs in");
  }
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(FIXED_NOW);
  const session = page.waitForResponse((reply) => new URL(reply.url()).pathname === "/api/owner/session");
  await page.goto(`${origin}/anywhere?place=Testville&lang=sv`);
  await (await session).finished();
  if (night) await page.getByRole("button", { name: "Kvällsläge", exact: true }).click();
  const panel = await openPanel(page, index);
  return { context, page, panel, pageErrors, dayRequests };
}

async function openPanel(page, index) {
  await page.locator(`[aria-controls="route-stop-panel-${index}"]`).click();
  const panel = page.locator(`#route-stop-panel-${index}`);
  await panel.waitFor();
  return panel;
}

const stopNames = (page) => page.locator("[aria-controls^='route-stop-panel-']").allInnerTexts();
async function shot(page, name, locator = null) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  if (locator) await locator.scrollIntoViewIfNeeded();
  // Past the controls' colour transitions: a settled frame, not one mid-fade.
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test("the owner hides a place everywhere: the day is rebuilt, and Undo takes the correction back first", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, panel, pageErrors, dayRequests } = await openStop(current, 1);
  try {
    const row = panel.getByRole("group", { name: "Rätta platsen för alla" });
    await row.waitFor();
    assert.equal(await panel.getByRole("button", { name: "Något fel med stället?" }).count(), 0, "the owner corrects; no report to themselves");
    await shot(page, "1-owner-row-390", row);

    // The opener comes before its form (whose Send has the same words).
    const hide = row.getByRole("button", { name: "Dölj överallt", exact: true }).first();
    await hide.click();
    assert.equal(await hide.getAttribute("aria-expanded"), "true");
    const form = panel.getByRole("form", { name: "Dölj överallt" });
    await form.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Inte ett ställe att besöka", "the first reason takes focus");

    // Cancel closes it and gives the opener its focus back.
    await form.getByRole("button", { name: "Avbryt", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Dölj överallt");
    await hide.click();

    // Nothing is written until it says why; "Annat" asks for the words.
    await form.getByRole("button", { name: "Dölj överallt", exact: true }).click();
    await form.getByRole("alert").filter({ hasText: "Välj varför." }).waitFor();
    await form.getByRole("button", { name: "Annat", exact: true }).click();
    await form.getByRole("button", { name: "Dölj överallt", exact: true }).click();
    await form.getByRole("alert").filter({ hasText: "Skriv varför." }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "INPUT", "the words' field takes focus");
    assert.deepEqual(readLog(current.directory), []);

    await form.getByRole("button", { name: "Inte ett ställe att besöka", exact: true }).click();
    await shot(page, "2-hide-form-390", form);
    const before = dayRequests.length;
    await form.getByRole("button", { name: "Dölj överallt", exact: true }).click();
    const receipt = page.getByRole("status").filter({ hasText: "Dold överallt:" });
    await receipt.waitFor();
    assert.match(await receipt.innerText(), /Dold överallt:\s*Stop b → Stop d/);
    assert.deepEqual(await stopNames(page).then((names) => names.some((name) => name.includes("Stop b"))), false, "the hidden place left the day");
    await shot(page, "3-hide-receipt-390", receipt);

    // Written first, then rebuilt like Replace.
    const log = readLog(current.directory);
    assert.equal(log.length, 1);
    const { id, at, ...added } = log[0];
    assert.match(id, /^c_/);
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.deepEqual(added, {
      v: 1, event: "add", action: "hide", value: null, reason: "Inte ett ställe att besöka",
      target: { id: "osm-node-102", source: "osm", label: "Stop b", lat: 55.598, lng: 12.998 },
    });
    const edits = dayRequests.slice(before).map((body) => body.day_edit).filter(Boolean);
    assert.equal(edits.length, 1, "one rebuild");
    assert.equal(edits[0].action, "replace");
    assert.equal(edits[0].candidate_id, "osm-node-102");

    // Undo: the correction is revoked, then the previous day comes back as it was.
    const requestsBeforeUndo = dayRequests.length;
    await page.getByRole("button", { name: "Ångra rättelsen och ändringen", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("[aria-controls^='route-stop-panel-']")]
      .some((row) => row.textContent?.includes("Stop b")));
    const after = readLog(current.directory);
    assert.equal(after.length, 2);
    assert.deepEqual({ event: after[1].event, id: after[1].id }, { event: "revoke", id });
    assert.equal(await page.getByRole("status").filter({ hasText: "Dold överallt:" }).count(), 0, "the receipt went with the change");
    // Past the adjustments' 400 ms debounce: still no new day asked for.
    await page.waitForTimeout(700);
    assert.equal(dayRequests.length, requestsBeforeUndo, "Undo puts the day back without asking for a new one");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("fixing the type offers the loader's kinds, writes that kind's tag and rebuilds the stop", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, panel, pageErrors } = await openStop(current, 0);
  const written = readLog(current.directory).length;
  try {
    await panel.getByRole("group", { name: "Rätta platsen för alla" }).getByRole("button", { name: "Rätta typen", exact: true }).click();
    const form = panel.getByRole("form", { name: "Rätta typen" });
    await form.waitFor();
    const choices = await form.getByRole("group").getByRole("button").allInnerTexts();
    assert.ok(!choices.includes("Museum"), "not the kind it already has");
    for (const kind of ["Restaurang", "Bar", "Galleri", "Second hand", "Park", "Strand"]) assert.ok(choices.includes(kind), kind);

    await form.getByRole("button", { name: "Spara typen", exact: true }).click();
    await form.getByRole("alert").filter({ hasText: "Välj vilken sorts ställe det är." }).waitFor();
    await form.getByRole("button", { name: "Bar", exact: true }).click();
    await shot(page, "4-type-form-390", form);
    await form.getByRole("button", { name: "Spara typen", exact: true }).click();
    const receipt = page.getByRole("status").filter({ hasText: "Rättad till bar:" });
    await receipt.waitFor();
    assert.match(await receipt.innerText(), /Rättad till bar:\s*Stop a → Stop d/);

    const log = readLog(current.directory).slice(written);
    assert.equal(log.length, 1);
    assert.equal(log[0].action, "set_type");
    assert.deepEqual(log[0].value, { osm: "amenity=bar" });
    assert.equal(log[0].reason, "Rätt typ: Bar", "no words given: the kind is the reason");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("an Undo the server will not take keeps the corrected day and says why", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, panel, pageErrors } = await openStop(current, 2, { night: true });
  const written = readLog(current.directory).length;
  try {
    await panel.getByRole("group", { name: "Rätta platsen för alla" }).getByRole("button", { name: "Dölj överallt", exact: true }).click();
    const form = panel.getByRole("form", { name: "Dölj överallt" });
    await form.getByRole("button", { name: "Har stängt för gott", exact: true }).click();
    await shot(page, "5-hide-form-night-390", form);
    await form.getByRole("button", { name: "Dölj överallt", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Dold överallt:" }).waitFor();

    // Signed out meanwhile: the revoke is refused, so nothing is put back.
    const origin = current.app.origin;
    await context.request.post(`${origin}/api/owner/session/end`, { headers: { Origin: origin } });
    await page.getByRole("button", { name: "Ångra rättelsen och ändringen", exact: true }).click();
    const refusal = page.getByRole("status").filter({ hasText: "Rättelsen kunde inte ångras" });
    await refusal.waitFor();
    assert.match(await refusal.innerText(), /inte inloggad som ägare/);
    assert.ok((await stopNames(page)).some((name) => name.includes("Stop d")), "the day that matches the correction stays");
    assert.ok(!(await stopNames(page)).some((name) => name.includes("Stop c")));
    const log = readLog(current.directory).slice(written);
    assert.deepEqual(log.map((event) => event.event), ["add"], "still in force");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("a visitor gets the report link and no owner row", { timeout: 120_000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, panel, pageErrors } = await openStop(current, 1, { owner: false });
  try {
    await panel.getByRole("group", { name: "Ändra stopp" }).waitFor();
    await panel.getByText("Om platsinformationen", { exact: true }).click();
    await panel.getByRole("button", { name: "Något fel med stället?", exact: true }).waitFor();
    assert.equal(await panel.getByRole("group", { name: "Rätta platsen för alla" }).count(), 0);
    assert.equal(await panel.getByRole("button", { name: "Dölj överallt" }).count(), 0);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
