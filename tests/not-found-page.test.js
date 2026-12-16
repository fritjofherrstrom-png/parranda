"use strict";

/**
 * Audit 15 Dec (P2.11): an address Parranda does not have was answered with the
 * bare words "Not found". The server now sends the built 404 page
 * (frontend/src/pages/404.astro, sv/404.astro) with a 404 status, in the
 * requested language; file names, non-GET requests and /api/ keep their bare
 * answers, and so does a build without the page.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { buildApp } = require("../server/app");

async function withServer(options, run) {
  const server = buildApp({ openDataLoader: null, placeResolver: null, eventSupply: null, reviewedPlaceSource: null, ...options }).listen(0);
  const call = (requestPath, method = "GET") => new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: server.address().port, path: requestPath, method }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"] || "", body }));
    });
    req.on("error", reject);
    req.end();
  });
  try { await run(call); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test("an unknown page address gets the app's 404 page in the requested language", () => withServer({}, async (call) => {
  for (const [requestPath, lang, title, heading, home] of [
    ["/xyzzy", "en", "Parranda — page not found", "No stop here", "/?lang=en"],
    ["/xyzzy?lang=en", "en", "Parranda — page not found", "No stop here", "/?lang=en"],
    ["/xyzzy?lang=sv", "sv", "Parranda — sidan finns inte", "Inget stopp här", "/?lang=sv"],
    ["/barcelona/nonsense?lang=sv", "sv", "Parranda — sidan finns inte", "Inget stopp här", "/?lang=sv"],
  ]) {
    const res = await call(requestPath);
    assert.equal(res.status, 404, requestPath);
    assert.match(res.type, /^text\/html/, requestPath);
    assert.match(res.body, new RegExp(`<html lang="${lang}"`), requestPath);
    assert.ok(res.body.includes(`<title>${title}</title>`), requestPath);
    assert.match(res.body, new RegExp(`<h1[^>]*>${heading}`), requestPath);
    // The way on is the landing, in the same language.
    assert.ok(res.body.includes(`href="${home}"`), requestPath);
  }
}));

test("file names, other methods and the API keep their bare 404 answers", () => withServer({}, async (call) => {
  for (const [requestPath, method] of [["/landing.js", "GET"], ["/barcelona/missing.css?lang=sv", "GET"], ["/xyzzy", "POST"]]) {
    const res = await call(requestPath, method);
    assert.equal(res.status, 404, `${method} ${requestPath}`);
    assert.equal(res.body, "Not found", `${method} ${requestPath}`);
  }
  const api = await call("/api/nothing-here");
  assert.equal(api.status, 404);
  assert.deepEqual(JSON.parse(api.body), { error: "Not found" });
}));

test("a build without the 404 page still answers 404 in plain text", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "parranda-no-404-"));
  try {
    await withServer({ anywhereV2Dir: empty }, async (call) => {
      const res = await call("/xyzzy?lang=sv");
      assert.equal(res.status, 404);
      assert.equal(res.body, "Not found");
    });
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("a build with only the English 404 page serves it for Swedish too, marked Swedish", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parranda-en-404-"));
  try {
    fs.writeFileSync(path.join(dir, "404.html"), '<!DOCTYPE html><html lang="en"><head><title>404</title></head><body><h1>No stop here</h1></body></html>');
    await withServer({ anywhereV2Dir: dir }, async (call) => {
      const res = await call("/xyzzy?lang=sv");
      assert.equal(res.status, 404);
      assert.match(res.body, /<html lang="sv"/);
      assert.match(res.body, /<h1>No stop here<\/h1>/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
