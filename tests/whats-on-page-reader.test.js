"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createPageReader } = require("../server/whats-on/page-reader");

const PAGE = { url: "https://town.example.org/x", contentType: "text/html", language: "en", timezone: "Europe/Stockholm", today: "2026-12-25",
  body: '<script type="application/ld+json">{"@type":"Event","name":"Jazz","startDate":"2026-12-27","url":"/jazz"}</script>' };

test("pages are read on another thread with the reader's own result", async () => {
  const { readPage, datedUrl } = createPageReader();
  const [one, two, dated] = await Promise.all([readPage(PAGE), readPage({ ...PAGE, body: "" }), datedUrl({ url: "https://town.example.org/x?date=2026-12-25", body: "", from: "2026-12-27", to: "2026-12-27" })]);
  assert.deepEqual([one.events[0].title, two.events.length, dated], ["Jazz", 0, "https://town.example.org/x?date=2026-12-27"]);
});

test("a page that never ends is given up and the next one is read", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "whats-on-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "worker.js");
  fs.writeFileSync(file, `require("node:worker_threads").parentPort.on("message", ({ id, input }) => { if (input === "stuck") for (;;); if (input === "crash") process.exit(1); require("node:worker_threads").parentPort.postMessage(input === "bad" ? { id, error: "bad page" } : { id, result: input }); });`);
  const { readPage } = createPageReader({ file, taskMs: 400 });
  const results = await Promise.allSettled(["stuck", "bad", "crash", "fine"].map(readPage));
  assert.deepEqual(results.map((row) => row.reason?.message || row.value), ["page_reader_timeout", "bad page", "page_reader_stopped", "fine"]);
});
