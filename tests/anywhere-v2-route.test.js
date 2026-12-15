"use strict";

/**
 * /anywhere route ownership after the old-stack retirement
 * (docs/FRONTEND_MIGRATION_CONTRACT.md "Retired surfaces"): the new frontend is
 * the SOLE owner — no flags, no fallback shell. A missing build fails loudly
 * (503) for planner intent, never silently serves a wrong page. No-intent
 * /anywhere and /labs/anywhere redirect directly home; legacy intent survives.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { buildApp } = require("../server/app");

function get(server, requestPath) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port, path: requestPath }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on("error", reject);
  });
}

function makeDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parranda-anywhere-dist-"));
  fs.mkdirSync(path.join(dir, "anywhere"), { recursive: true });
  fs.mkdirSync(path.join(dir, "_astro"), { recursive: true });
  fs.writeFileSync(path.join(dir, "anywhere", "index.html"), '<!doctype html><html lang="en"><body>NEW-FRONTEND-ANYWHERE</body></html>');
  fs.writeFileSync(path.join(dir, "_astro", "app.js"), "console.log('island');");
  return dir;
}

async function withServer(options, run) {
  const server = buildApp(options).listen(0);
  try {
    await run(server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("/anywhere serves the new frontend unconditionally — no flag, request-time lang honored", async () => {
  const dist = makeDist();
  try {
    await withServer({ anywhereV2Dir: dist }, async (server) => {
      const page = await get(server, "/anywhere?place=Lyon&lang=sv");
      assert.equal(page.status, 200);
      assert.match(page.body, /NEW-FRONTEND-ANYWHERE/);
      assert.match(page.body, /<html lang="sv">/);

      const asset = await get(server, "/_astro/app.js");
      assert.equal(asset.status, 200);
      assert.match(asset.body, /island/);

      const defaultLang = await get(server, "/anywhere?place=Lyon");
      assert.match(defaultLang.body, /<html lang="en">/, "EN default per the language contract");
      const invalidLang = await get(server, "/anywhere?place=Lyon&lang=fr");
      assert.match(invalidLang.body, /<html lang="en">/, "unknown lang falls back to EN");
    });
  } finally {
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

test("/anywhere?lang=sv serves the Swedish build, so the server HTML is Swedish before React loads", async () => {
  // Audit 15 Dec (P2.5): `lang="sv"` on the tag, but "Parranda — any city" in the title.
  const dist = makeDist();
  fs.mkdirSync(path.join(dist, "sv", "anywhere"), { recursive: true });
  fs.writeFileSync(path.join(dist, "sv", "anywhere", "index.html"),
    '<!doctype html><html lang="sv"><head><title>Parranda — planera plats</title></head><body>SV-ANYWHERE</body></html>');
  try {
    await withServer({ anywhereV2Dir: dist }, async (server) => {
      const swedish = await get(server, "/anywhere?place=Lyon&lang=sv");
      assert.equal(swedish.status, 200);
      assert.match(swedish.body, /SV-ANYWHERE/);
      assert.match(swedish.body, /<html lang="sv">/);
      assert.match(swedish.body, /<title>Parranda — planera plats<\/title>/);

      for (const query of ["&lang=en", "", "&lang=fr"]) {
        const english = await get(server, `/anywhere?place=Lyon${query}`);
        assert.match(english.body, /NEW-FRONTEND-ANYWHERE/, `English build for "${query}"`);
        assert.match(english.body, /<html lang="en">/);
      }
    });
  } finally {
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

test("/labs/anywhere preserves planner intent and sends bare entry directly home", async () => {
  const dist = makeDist();
  try {
    await withServer({ anywhereV2Dir: dist }, async (server) => {
      const labs = await get(server, "/labs/anywhere?place=Lyon&planner=open&lang=sv");
      assert.equal(labs.status, 302);
      assert.equal(labs.headers.location, "/anywhere?place=Lyon&planner=open&lang=sv");

      const bare = await get(server, "/labs/anywhere");
      assert.equal(bare.status, 302);
      assert.equal(bare.headers.location, "/?lang=en");
    });
  } finally {
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

test("a missing build fails LOUDLY (503) — never a silently wrong page", async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "parranda-anywhere-empty-"));
  try {
    await withServer({ anywhereV2Dir: emptyDir }, async (server) => {
      const page = await get(server, "/anywhere?place=Lyon");
      assert.equal(page.status, 503);
      assert.match(page.body, /Frontend build missing/);
      assert.doesNotMatch(page.body, /__PARRANDA_CITY__/, "no city-shell masquerading as the planner");
    });
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
