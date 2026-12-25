"use strict";

const assert = require("node:assert/strict");
const { gzipSync } = require("node:zlib");
const test = require("node:test");
const { createPageFetcher, isRefusedHost } = require("../server/whats-on/page-fetcher");

// Pages by address; anything else is 404. Asked addresses are kept in order.
function web(pages, options = {}) {
  const asked = [];
  let time = 0;
  const waits = [];
  const fetcher = async (url, init) => {
    asked.push(url);
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers["User-Agent"], "ParrandaEvents/1.0");
    const page = pages[url];
    if (page instanceof Error) throw page;
    if (typeof page === "string") return new Response(page, { headers: { "content-type": "text/html" } });
    return page ? new Response(page.body ?? null, { status: page.status ?? 200, headers: page.headers }) : new Response(null, { status: 404 });
  };
  const { get } = createPageFetcher({ fetcher, now: () => time, sleep: async (ms) => { waits.push(ms); time += ms; }, ...options });
  return { asked, get, waits };
}

test("a page is read after the host's robots file, which is asked for once", async () => {
  const { asked, get } = web({ "https://a.example.org/x": "<p>x</p>", "https://a.example.org/y": "<p>y</p>" });
  assert.deepEqual(await get("http://a.example.org/x#top"), { status: "ok", url: "https://a.example.org/x", body: "<p>x</p>", contentType: "text/html" });
  await get("https://a.example.org/y");
  assert.deepEqual(asked, ["https://a.example.org/robots.txt", "https://a.example.org/x", "https://a.example.org/y"]);
});

test("what robots.txt closes is not read", async () => {
  const { asked, get } = web({ "https://a.example.org/robots.txt": { body: "User-agent: *\nDisallow: /private/", headers: { "content-type": "text/plain" } }, "https://a.example.org/private/x": "x", "https://a.example.org/x": "x" });
  assert.deepEqual(await get("https://a.example.org/private/x"), { status: "blocked", reason: "robots_disallowed" });
  assert.equal((await get("https://a.example.org/x")).status, "ok");
  assert.equal(asked.includes("https://a.example.org/private/x"), false);
});

test("an empty Disallow for one agent does not hand it the next group's rules", async () => {
  const robots = "User-agent: *\nDisallow:\n\nUser-agent: BadBot\nDisallow: /";
  const { get } = web({ "https://a.example.org/robots.txt": { body: robots, headers: { "content-type": "text/plain" } }, "https://a.example.org/x": "x" });
  assert.equal((await get("https://a.example.org/x")).status, "ok");
});

test("a robots file that cannot be served means no, but only for ten minutes", async () => {
  for (const status of [429, 503]) {
    let time = 0;
    const pages = { "https://a.example.org/robots.txt": { status }, "https://a.example.org/x": "x" };
    const { asked, get } = web(pages, { now: () => time });
    const unavailable = { status: "failed", reason: "robots_unavailable" };
    assert.deepEqual(await get("https://a.example.org/x"), unavailable);
    delete pages["https://a.example.org/robots.txt"];
    time = 9 * 60_000;
    assert.deepEqual(await get("https://a.example.org/x"), unavailable);
    assert.deepEqual(asked, ["https://a.example.org/robots.txt"], "the page itself is never asked for meanwhile");
    time = 11 * 60_000;
    assert.equal((await get("https://a.example.org/x")).status, "ok");
  }
});

test("a real robots file is remembered for half a day", async () => {
  let time = 0;
  const { asked, get } = web({ "https://a.example.org/robots.txt": { body: "User-agent: *\nDisallow: /", headers: { "content-type": "text/plain" } } }, { now: () => time });
  await get("https://a.example.org/x");
  time = 11 * 3_600_000;
  assert.equal((await get("https://a.example.org/x")).reason, "robots_disallowed");
  assert.equal(asked.length, 1);
});

test("private addresses and refused hosts are never asked, redirects included", async () => {
  const { asked, get } = web({
    "https://a.example.org/in": { status: 302, headers: { location: "http://127.0.0.1/admin" } },
    "https://a.example.org/meta": { status: 301, headers: { location: "http://169.254.169.254/latest" } },
    "https://a.example.org/fb": { status: 302, headers: { location: "https://www.facebook.com/events/1" } },
  });
  for (const url of ["http://localhost/x", "http://10.0.0.1/x", "file:///etc/passwd", "https://a.example.org/in", "https://a.example.org/meta"]) {
    assert.deepEqual(await get(url), { status: "blocked", reason: "address_not_public" }, url);
  }
  assert.deepEqual(await get("https://a.example.org/fb"), { status: "blocked", reason: "host_refused" });
  assert.ok(asked.every((url) => url.startsWith("https://a.example.org/")));
});

test("a redirect to another public host obeys that host's own robots file", async () => {
  const { get } = web({
    "https://a.example.org/x": { status: 301, headers: { location: "https://b.example.org/y" } },
    "https://b.example.org/robots.txt": { body: "User-agent: *\nDisallow: /", headers: { "content-type": "text/plain" } }, "https://b.example.org/y": "y",
  });
  assert.equal((await get("https://a.example.org/x")).reason, "robots_disallowed");
});

test("one host is asked one thing at a time with a pause in between", async () => {
  let open = 0;
  let most = 0;
  const { get } = createPageFetcher({
    sleep: async () => {},
    fetcher: async () => { open += 1; most = Math.max(most, open); await new Promise(setImmediate); open -= 1; return new Response("x"); },
  });
  await Promise.all(["x", "y", "z"].map((page) => get(`https://a.example.org/${page}`)));
  assert.equal(most, 1);
  const paced = web({ "https://a.example.org/x": "x", "https://a.example.org/y": "y" });
  await paced.get("https://a.example.org/x");
  await paced.get("https://a.example.org/y");
  assert.deepEqual(paced.waits, [1000]);
});

test("a refusal is respected, a fault may be tried later, and size is bounded", async () => {
  const { get } = web({
    "https://a.example.org/403": { status: 403 }, "https://a.example.org/500": { status: 500 },
    "https://a.example.org/loop": { status: 302, headers: { location: "/loop" } },
    "https://a.example.org/big": { body: "x".repeat(3 * 1024 * 1024 + 1) }, "https://b.example.org/robots.txt": new Error("down"),
  });
  assert.deepEqual(await get("https://a.example.org/403"), { status: "blocked", reason: "http_403" });
  assert.deepEqual(await get("https://a.example.org/500"), { status: "failed", reason: "http_500" });
  assert.deepEqual(await get("https://a.example.org/loop"), { status: "failed", reason: "redirect_loop" });
  assert.deepEqual(await get("https://a.example.org/big"), { status: "failed", reason: "page_too_large" });
  assert.deepEqual(await get("https://b.example.org/x"), { status: "failed", reason: "unreachable" });
});

test("packed pages and older encodings are read, a bomb is not", async () => {
  const headers = { "content-encoding": "gzip", "content-type": "text/html; charset=iso-8859-1" };
  const { get } = web({
    "https://a.example.org/old": { body: gzipSync(Buffer.from("Málaga", "latin1")), headers },
    "https://a.example.org/bomb": { body: gzipSync(Buffer.alloc(8 * 1024 * 1024)), headers },
  });
  assert.equal((await get("https://a.example.org/old")).body, "Málaga");
  assert.equal((await get("https://a.example.org/bomb")).reason, "page_too_large");
});

test("the list of refused hosts covers their country sites and nothing alike", () => {
  for (const host of ["www.eventbrite.co.uk", "ra.co", "lu.ma", "m.facebook.com", "www.meetup.com", "www.timeout.com", "www.eventim.de"]) assert.equal(isRefusedHost(`https://${host}/x`), true, host);
  for (const host of ["opera.example.org", "extra.com", "lula.com", "culture.lu"]) assert.equal(isRefusedHost(`https://${host}/x`), false, host);
});
