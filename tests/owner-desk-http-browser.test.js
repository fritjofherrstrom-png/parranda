"use strict";

/**
 * The owner's desk at /owner (frontend/src/components/OwnerDesk.tsx), in
 * Chromium, against the real owner routes, reports queue and corrections log:
 *
 *   - the page runs under its strict policy (no inline script refused) and
 *     asks for the key; a wrong key is refused, the right one opens the desk;
 *   - the reports arrive grouped by place and kind, most-reported first, with
 *     what reporters wrote; "Hide everywhere" starts on the reason the report
 *     points at, writes the correction and closes the reports as corrected;
 *     "Dismiss" closes a group as dismissed and keeps it in the log;
 *   - a correction can be undone (revoked) and put back (a new add with the
 *     same place, action and reason), from the same button;
 *   - a session that ends meanwhile turns the desk back into the sign-in.
 *
 * Every host but the app is refused. PARRANDA_REVIEW_SHOTS=<dir> also saves
 * the screens a design review needs.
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
const FLAT_SERVICE = { id: "overture-537a9f68-f791-4e64-9b01-5b66db7aab08", label: "Flat Service", source: "overture" };
const CAFE = { id: "osm-node-201", label: "Kafé Linnea", source: "osm" };
const PARK = { id: "osm-node-202", label: "Pildammsparken", source: "osm" };
const silent = { warn: () => {}, error: () => {}, info: () => {} };
const SHOTS = process.env.PARRANDA_REVIEW_SHOTS || null;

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
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "owner-desk-"));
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

const readLog = (directory, name) => {
  const file = path.join(directory, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
};

async function openDesk({ browser, app }, { owner = false, viewport = { width: 390, height: 844 } } = {}) {
  const origin = app.origin;
  const context = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1 });
  await context.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  if (owner) {
    const signIn = await context.request.post(`${origin}/api/owner/session`, { data: { key: TEST_KEY }, headers: { Origin: origin } });
    assert.equal(signIn.status(), 200, "the test owner signs in");
  }
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
  await page.goto(`${origin}/owner?lang=sv`);
  return { context, page, problems };
}

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.jpg`), type: "jpeg", quality: 85, fullPage: true });
}

async function report(origin, target, kind, extra = {}) {
  const reply = await fetch(`${origin}/api/place-reports`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ target, kind, ...extra }),
  });
  assert.equal(reply.status, 202);
}

test("the desk signs in under its strict policy, works through reports, and undoes and redoes a correction", { timeout: 120000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { directory, app } = current;
  await report(app.origin, FLAT_SERVICE, "closed", { comment: "Det är en fastighetsförvaltare, inget att besöka." });
  await report(app.origin, FLAT_SERVICE, "closed");
  await report(app.origin, CAFE, "wrong_hours", { hours: "tis–lör 10–18" });
  await report(app.origin, PARK, "other", { comment: "Dubblett av parken bredvid" });

  const { context, page, problems } = await openDesk(current);
  try {
    const head = await page.request.get(`${app.origin}/owner`);
    assert.match(head.headers()["content-security-policy"], /script-src 'self' 'sha256-/);
    assert.doesNotMatch(head.headers()["content-security-policy"].split(";")[1], /unsafe-inline/);

    // Signing in: the form exists only once the island runs, so its presence
    // also proves the policy let the page's own scripts through.
    const key = page.getByLabel("Ägarnyckel");
    await key.waitFor();
    assert.equal(await page.evaluate(() => document.querySelector('meta[name="robots"]')?.content), "noindex, nofollow");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("type")), "password", "the key field takes the focus");
    await shot(page, "1-sign-in");
    await key.fill("not the key");
    await page.getByRole("button", { name: "Logga in" }).click();
    await page.getByText("Nyckeln stämmer inte.").waitFor();
    assert.equal(await key.inputValue(), "", "a refused key does not stay in the field");
    await key.fill(`${TEST_KEY} `); // a pasted key keeps a stray space
    await page.getByRole("button", { name: "Logga in" }).click();
    const heading = page.getByRole("heading", { level: 1, name: "Ägarläge" });
    await page.getByRole("button", { name: /Rapporter/ }).waitFor();
    assert.equal(await heading.evaluate((node) => node === document.activeElement), true, "the desk's heading takes the focus");

    // The queue: grouped, the most-reported place first, the reporters' words.
    const reportsTab = page.getByRole("button", { name: /Rapporter/ });
    assert.equal(await reportsTab.getAttribute("aria-pressed"), "true", "the desk opens on the waiting reports");
    assert.match(await reportsTab.innerText(), /3/);
    const names = await page.locator("section[aria-label='Rapporter'] h2").allInnerTexts();
    assert.deepEqual(names, ["Flat Service", "Pildammsparken", "Kafé Linnea"], "two reports first, then the latest");
    const flat = page.locator("li", { has: page.getByRole("heading", { name: "Flat Service" }) });
    assert.match(await flat.innerText(), /Har stängt för gott/);
    assert.match(await flat.innerText(), /2 rapporter/);
    assert.match(await flat.innerText(), /fastighetsförvaltare/);
    const cafe = page.locator("li", { has: page.getByRole("heading", { name: "Kafé Linnea" }) });
    assert.match(await cafe.innerText(), /Föreslagna tider: tis–lör 10–18/);
    assert.match(await cafe.innerText(), /Öppettider går inte att rätta härifrån än/);
    assert.ok(await cafe.getByRole("link", { name: /Öppna i OpenStreetMap/ }).count(), "an OSM place links to its source");
    await shot(page, "2-reports");

    // Hide everywhere starts on the reason the report gives.
    await flat.getByRole("button", { name: "Dölj överallt" }).click();
    const closed = flat.getByRole("button", { name: "Har stängt för gott" });
    assert.equal(await closed.getAttribute("aria-pressed"), "true", "the report's reason is chosen");
    assert.match(await flat.innerText(), /Rapporterna stängs, och du kan ångra rättelsen under Rättelser/);
    await shot(page, "3-report-to-correction");
    await flat.getByRole("form").getByRole("button", { name: "Dölj överallt" }).click();
    const receipt = page.getByRole("status");
    await page.getByText("Dold överallt: Flat Service. 2 rapporter är stängda.").waitFor();
    assert.equal(await receipt.evaluate((node) => node === document.activeElement), true, "the receipt takes the focus of the row that left");
    assert.equal(await page.getByRole("heading", { name: "Flat Service" }).count(), 0);
    const hide = readLog(directory, "corrections.jsonl").find((event) => event.event === "add");
    assert.equal(hide.action, "hide");
    assert.equal(hide.target.id, FLAT_SERVICE.id);
    assert.equal(hide.reason, "Har stängt för gott");
    const corrected = readLog(directory, "reports.jsonl").find((event) => event.event === "resolve");
    assert.equal(corrected.resolution, "corrected");
    assert.equal(corrected.correction_id, hide.id);
    assert.equal(corrected.ids.length, 2);

    // Dismiss closes a group and keeps it in the log.
    const park = page.locator("li", { has: page.getByRole("heading", { name: "Pildammsparken" }) });
    await park.getByRole("button", { name: "Avfärda" }).click();
    await page.getByText("Avfärdade 1 rapport om Pildammsparken. De finns kvar i loggen.").waitFor();
    const dismissed = readLog(directory, "reports.jsonl").filter((event) => event.event === "resolve" && event.resolution === "dismissed");
    assert.equal(dismissed.length, 1);
    assert.equal(readLog(directory, "reports.jsonl").filter((event) => event.event === "report").length, 4, "nothing is erased");

    // Corrections: undo, then put back, from the same button.
    await page.getByRole("button", { name: /Rättelser/ }).click();
    const row = page.locator("section[aria-label='Rättelser'] li", { has: page.getByRole("heading", { name: "Flat Service" }) });
    assert.match(await row.innerText(), /Dold överallt/);
    assert.match(await row.innerText(), /”Har stängt för gott”/);
    await shot(page, "4-corrections");
    const undo = row.getByRole("button", { name: "Ångra rättelsen av Flat Service" });
    await undo.click();
    const redo = row.getByRole("button", { name: "Gör om rättelsen av Flat Service" });
    await redo.waitFor();
    assert.equal(await redo.evaluate((node) => node === document.activeElement), true, "the focus stays on the button");
    assert.match(await row.innerText(), /Ångrad. Stället kan komma med i dagar igen./);
    const revoke = readLog(directory, "corrections.jsonl").find((event) => event.event === "revoke");
    assert.equal(revoke.id, hide.id);
    await shot(page, "5-undone");
    await redo.click();
    await row.getByRole("button", { name: "Ångra rättelsen av Flat Service" }).waitFor();
    await page.getByText("Dold överallt igen: Flat Service.").waitFor();
    const adds = readLog(directory, "corrections.jsonl").filter((event) => event.event === "add");
    assert.equal(adds.length, 2);
    assert.notEqual(adds[1].id, hide.id);
    assert.deepEqual({ ...adds[1], id: null, at: null }, { ...hide, id: null, at: null }, "the same correction, written again");

    // Night, for the design review.
    if (SHOTS) {
      await page.getByRole("button", { name: /Rapporter/ }).click();
      await page.getByRole("button", { name: "Kvällsläge" }).click();
      await shot(page, "6-reports-night");
    }
    assert.deepEqual(problems.filter((text) => !/status of 401/.test(text)), [], "no script, policy or page error");
  } finally {
    await context.close();
  }
});

test("a session that ends meanwhile turns the desk back into the sign-in, and Sign out says so", { timeout: 60000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page, problems } = await openDesk(current, { owner: true });
  try {
    await page.getByRole("heading", { level: 1, name: "Ägarläge" }).waitFor();
    await page.getByText("Inloggad på den här enheten i 30 dagar.").waitFor();
    await context.clearCookies();
    await page.getByRole("button", { name: /Rättelser/ }).click();
    const undo = page.getByRole("button", { name: /^Ångra rättelsen av / }).first();
    if (await undo.count()) {
      await undo.click();
      await page.getByText("Du är inte inloggad längre. Logga in igen med ägarnyckeln.").waitFor();
    }
    // Sign in again from the page, then sign out.
    if (!(await page.getByLabel("Ägarnyckel").count())) await page.reload();
    await page.getByLabel("Ägarnyckel").fill(TEST_KEY);
    await page.getByRole("button", { name: "Logga in" }).click();
    await page.getByRole("button", { name: "Logga ut" }).click();
    await page.getByText("Du är utloggad på den här enheten.").waitFor();
    const session = await page.evaluate(() => fetch("/api/owner/session").then((reply) => reply.json()));
    assert.equal(session.owner, false);
    assert.deepEqual(problems.filter((text) => !/status of 401/.test(text)), [], "no script, policy or page error");
  } finally {
    await context.close();
  }
});

test("the desk on a wide screen keeps one readable column", { timeout: 60000 }, async (t) => {
  const current = await openRuntime(t);
  if (!current) return;
  const { context, page } = await openDesk(current, { owner: true, viewport: { width: 1280, height: 900 } });
  try {
    await page.getByRole("heading", { level: 1, name: "Ägarläge" }).waitFor();
    const width = await page.locator("main").evaluate((node) => node.getBoundingClientRect().width);
    assert.ok(width <= 672, `the column stays readable (${width}px)`);
    await shot(page, "7-wide");
  } finally {
    await context.close();
  }
});
