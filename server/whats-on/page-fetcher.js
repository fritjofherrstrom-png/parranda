"use strict";

/**
 * The one way out to the web for What's on.
 *
 * Every address, redirects included, must be public (checked by name here and
 * by resolved address in the default fetcher), allowed by the host's own
 * robots.txt, and not on a host whose terms refuse this use. A host is asked
 * one thing at a time, with a pause in between.
 */

const { gunzipSync, brotliDecompressSync, inflateSync } = require("node:zlib");
const { applyRobotsPolicy, isScoutablePublicUrl } = require("../pulse-sources/local-event-source-scout");
const { fetchPublicEventDocument } = require("../pulse-sources/public-event-document");

const USER_AGENT = "ParrandaEvents/1.0";
const PAGE_TIMEOUT_MS = 12_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 256 * 1024;
const HOST_PAUSE_MS = 1_000;
const MAX_REDIRECTS = 4;
const ROBOTS_TTL_MS = 12 * 60 * 60 * 1000;
// A robots file that could not be served closes the host, but only for a while.
const ROBOTS_RETRY_MS = 10 * 60 * 1000;
const MAX_REMEMBERED_HOSTS = 1_000;
const ACCEPT = "text/html, application/json, text/calendar, application/xml;q=0.9, */*;q=0.5";

// Sites whose terms or robots file refuse collection, and logged-in networks.
const REFUSED_HOSTS = /(^|\.)(eventbrite|songkick|ra|residentadvisor|meetup|lu|luma|allevents|facebook|fb|instagram|dice|feverup|eventim|bandsintown|viralagenda|timeout|tiktok|twitter|x|linkedin|youtube)\.(com|co|in|ma|de|fm|se|fr|es|it|pt|nl|pl|at|ch|dk|no|fi|org|net|co\.uk|com\.[a-z]{2})$/;

const hostOf = (url) => new URL(url).hostname.toLowerCase();

function isRefusedHost(url) {
  try { return REFUSED_HOSTS.test(hostOf(url)); } catch { return true; }
}

// The guarded fetcher speaks https only, and nearly every site does too.
function publicHttpsUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (url.protocol === "http:" || url.protocol === "webcal:") url.href = url.href.replace(/^\w+:/, "https:");
    url.hash = "";
    return url.protocol === "https:" && !url.port && isScoutablePublicUrl(url.href) ? url.href : null;
  } catch {
    return null;
  }
}

// The shared robots reader glues an agent line to the next group when only an
// empty "Disallow:" or a "Crawl-delay" stands between them. A rule that can
// match nothing keeps the groups apart without changing what they say.
function separateRobotsGroups(raw) {
  return String(raw).replace(/^[ \t]*(?:disallow[ \t]*:[ \t]*(?:#.*)?|crawl-delay[ \t]*:.*)$/gim, "Disallow: /.no-such-path-for-parranda");
}

async function readBytes(response, maxBytes) {
  const chunks = [];
  let size = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  const bytes = Buffer.from(typeof response.arrayBuffer === "function" ? await response.arrayBuffer() : await response.text());
  return bytes.length <= maxBytes ? bytes : null;
}

function unpack(bytes, encoding, maxOutputLength) {
  const kind = String(encoding || "").trim().toLowerCase();
  if (kind === "gzip" || kind === "x-gzip") return gunzipSync(bytes, { maxOutputLength });
  if (kind === "br") return brotliDecompressSync(bytes, { maxOutputLength });
  if (kind === "deflate") return inflateSync(bytes, { maxOutputLength });
  return bytes;
}

// Older sites still write Shift_JIS or ISO-8859-1 and say so in the header or
// in the first lines of the page.
function decode(bytes, contentType) {
  const head = bytes.subarray(0, 2048).toString("latin1");
  const label = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType || "")?.[1] ||
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || /^<\?xml[^>]+encoding=["']([\w-]+)/i.exec(head)?.[1] || "utf-8";
  try { return new TextDecoder(label).decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}

function createPageFetcher({
  fetcher = fetchPublicEventDocument,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  hostPauseMs = HOST_PAUSE_MS,
  timeoutMs = PAGE_TIMEOUT_MS,
} = {}) {
  const hosts = new Map(); // host -> { turn: Promise, readyAt }
  const robots = new Map(); // origin -> { raw, refusal, at }

  async function inTurn(url, work) {
    const host = hostOf(url);
    const state = hosts.get(host) || { turn: Promise.resolve(), readyAt: 0 };
    hosts.delete(host);
    hosts.set(host, state);
    while (hosts.size > MAX_REMEMBERED_HOSTS) hosts.delete(hosts.keys().next().value);
    const run = state.turn.then(async () => {
      const wait = state.readyAt - now();
      if (wait > 0) await sleep(wait);
      try { return await work(); } finally { state.readyAt = now() + hostPauseMs; }
    });
    state.turn = run.catch(() => {});
    return run;
  }

  async function request(url, { signal, accept = ACCEPT, maxBytes = MAX_PAGE_BYTES } = {}) {
    const limit = AbortSignal.timeout(timeoutMs);
    const response = await fetcher(url, {
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: accept, "Accept-Encoding": "gzip, br" },
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const status = Number(response?.status) || 0;
    const header = (name) => response.headers?.get?.(name) || null;
    if (status >= 300 && status < 400) {
      await response.body?.cancel?.().catch(() => {});
      return { status, location: header("location") };
    }
    if (status < 200 || status >= 300) {
      await response.body?.cancel?.().catch(() => {});
      return { status };
    }
    const packed = await readBytes(response, maxBytes);
    if (!packed) return { status, tooLarge: true };
    const contentType = header("content-type") || "";
    return { status, contentType, body: decode(unpack(packed, header("content-encoding"), maxBytes), contentType) };
  }

  async function robotsFor(origin, signal) {
    const known = robots.get(origin);
    if (known && now() - known.at < (known.refusal === "robots_unavailable" ? ROBOTS_RETRY_MS : ROBOTS_TTL_MS)) return known;
    let url = `${origin}/robots.txt`;
    let rule = null;
    for (let hop = 0; hop <= MAX_REDIRECTS && !rule; hop += 1) {
      const reply = await request(url, { signal, accept: "text/plain", maxBytes: MAX_ROBOTS_BYTES });
      if (reply.status >= 300 && reply.status < 400) {
        const next = publicHttpsUrl(reply.location, url);
        // A file that lives on another host is not this host's policy.
        if (!next || hostOf(next) !== hostOf(url)) rule = { refusal: null };
        else url = next;
      } else if (reply.status >= 200 && reply.status < 300 && !reply.tooLarge) {
        rule = /<html|<!doctype/i.test(reply.body.slice(0, 500)) ? { refusal: null } : { raw: separateRobotsGroups(reply.body) };
      } else if (reply.status >= 400 && reply.status < 500 && reply.status !== 429) {
        rule = { refusal: null }; // the host has no robots file
      } else {
        rule = { refusal: reply.tooLarge ? "robots_disallowed" : "robots_unavailable" };
      }
    }
    rule = { ...(rule || { refusal: "robots_disallowed" }), at: now() };
    robots.delete(origin);
    robots.set(origin, rule);
    while (robots.size > MAX_REMEMBERED_HOSTS) robots.delete(robots.keys().next().value);
    return rule;
  }

  // Why this address may not be read, or null.
  async function refusalOf(url, signal) {
    const { origin, pathname, search } = new URL(url);
    const rule = await robotsFor(origin, signal);
    if (rule.raw === undefined) return rule.refusal;
    return applyRobotsPolicy(rule.raw, pathname + search, USER_AGENT).status === "disallowed" ? "robots_disallowed" : null;
  }

  /**
   * Never throws. status "ok" carries body, contentType and the final url;
   * "blocked" means the host does not want this read; "failed" may be retried.
   */
  async function get(address, { signal, accept } = {}) {
    let url = publicHttpsUrl(address);
    const seen = new Set();
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (!url) return { status: "blocked", reason: "address_not_public" };
        if (isRefusedHost(url)) return { status: "blocked", reason: "host_refused" };
        if (seen.has(url)) return { status: "failed", reason: "redirect_loop" };
        seen.add(url);
        const current = url;
        const reply = await inTurn(current, async () => {
          signal?.throwIfAborted();
          const refusal = await refusalOf(current, signal);
          return refusal ? { refusal } : request(current, { signal, accept });
        });
        if (reply.refusal) return { status: reply.refusal === "robots_unavailable" ? "failed" : "blocked", reason: reply.refusal };
        if (reply.status >= 300 && reply.status < 400) { url = publicHttpsUrl(reply.location, url); continue; }
        if (reply.tooLarge) return { status: "failed", reason: "page_too_large" };
        if (reply.body !== undefined) return { status: "ok", url, body: reply.body, contentType: reply.contentType };
        // A refusal is respected as such; nothing is tried around it.
        const refused = [401, 402, 403, 407, 429, 451].includes(reply.status);
        return { status: refused ? "blocked" : "failed", reason: `http_${reply.status}` };
      }
      return { status: "failed", reason: "too_many_redirects" };
    } catch (error) {
      if (error?.code === "ERR_BUFFER_TOO_LARGE") return { status: "failed", reason: "page_too_large" };
      return { status: "failed", reason: ["AbortError", "TimeoutError"].includes(error?.name) ? "timeout" : "unreachable" };
    }
  }

  return { get };
}

module.exports = { USER_AGENT, createPageFetcher, isRefusedHost, publicHttpsUrl, separateRobotsGroups };
