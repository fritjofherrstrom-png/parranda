#!/usr/bin/env node
"use strict";

// Builds the offline Wikivoyage listing store for source mentions
// (docs/SOURCE_MENTIONS.md, "Wikivoyage").
//
//   node scripts/build-wikivoyage-mentions.js --dump <enwikivoyage-YYYYMMDD-pages-articles.xml.bz2> --out <dir> [--sha1 <hex>]
//
// Reads a Wikimedia pages-articles dump (bzip2, via the system `bzcat`), keeps
// the See/Do/Buy/Eat/Drink listings of every article (namespace 0, no
// redirects) and writes <out>/manifest.json, <out>/tiles/<lat>_<lng>.json
// (listings with coordinates, 1° tiles) and <out>/qid/<nn>.json (listings that
// have a Wikidata id but no coordinates). Files are written to a temporary
// directory and swapped in with one rename. Point PARRANDA_WIKIVOYAGE_DIR at
// <out> and restart the server. Nothing here runs at request time.

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { parseListings } = require("../server/place-mentions/wikivoyage-listings");
const { WIKIVOYAGE_FORMAT, tileKey, qidBucket } = require("../server/place-mentions/wikivoyage-store");

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  return out;
}

function unescapeXml(text) {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&amp;/g, "&");
}

/** Streams pages: { title, ns, redirect, text } from a pages-articles XML line stream. */
async function* pages(lines) {
  let page = null, inText = false, text = [];
  for await (const line of lines) {
    if (!page) { if (line.includes("<page>")) page = { title: null, ns: null, redirect: false, text: "" }; continue; }
    if (inText) {
      const end = line.indexOf("</text>");
      if (end === -1) { text.push(line); continue; }
      text.push(line.slice(0, end)); inText = false; page.text = unescapeXml(text.join("\n")); text = [];
      continue;
    }
    let m;
    if (page.title === null && (m = line.match(/<title>(.*)<\/title>/))) page.title = unescapeXml(m[1]);
    else if (page.ns === null && (m = line.match(/<ns>(\d+)<\/ns>/))) page.ns = Number(m[1]);
    else if (line.includes("<redirect")) page.redirect = true;
    else if ((m = line.match(/<text[^>]*?(\/?)>(.*)$/))) {
      if (m[1] === "/") continue;
      const rest = m[2];
      const end = rest.indexOf("</text>");
      if (end !== -1) page.text = unescapeXml(rest.slice(0, end));
      else { inText = true; text = [rest]; }
    } else if (line.includes("</page>")) { yield page; page = null; }
  }
}

function writeJson(file, value) {
  const raw = Buffer.from(JSON.stringify(value));
  fs.writeFileSync(file, raw);
  return { sha256: createHash("sha256").update(raw).digest("hex"), bytes: raw.length };
}

async function build({ dump, out, sha1, wiki, dumpDate, log = console.error }) {
  const proc = spawn("bzcat", [dump], { stdio: ["ignore", "pipe", "inherit"] });
  const lines = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const closed = new Promise(resolve => proc.on("close", resolve));
  const manifest = await buildFromLines(lines, { out, sha1, wiki, dumpDate, log });
  const code = await closed;
  if (code !== 0) throw new Error(`bzcat exited with ${code}`);
  return manifest;
}

/** Builds the store from any async/sync iterable of dump lines (tests pass an array). */
async function buildFromLines(lines, { out, sha1 = null, wiki, dumpDate, log = () => {} }) {
  const tiles = new Map(), buckets = new Map();
  const stats = { pages: 0, articles: 0, articles_with_listings: 0, listings: 0, with_point: 0, qid_only: 0 };
  for await (const page of pages(lines)) {
    stats.pages++;
    if (page.ns !== 0 || page.redirect || !page.title) continue;
    stats.articles++;
    const listings = parseListings(page.text);
    if (listings.length) stats.articles_with_listings++;
    for (const row of listings) {
      stats.listings++;
      // Compact row: article, type, name, alt, qid, lat, lng, address, lastedit.
      const compact = [page.title, row.type, row.name, row.alt, row.qid, row.lat, row.lng, row.address, row.lastedit];
      if (row.lat !== null) {
        stats.with_point++;
        const key = tileKey(row.lat, row.lng);
        if (!tiles.has(key)) tiles.set(key, []);
        tiles.get(key).push(compact);
      } else {
        stats.qid_only++;
        const key = qidBucket(row.qid);
        if (!buckets.has(key)) buckets.set(key, {});
        (buckets.get(key)[row.qid] ||= []).push(compact);
      }
    }
    if (stats.pages % 20000 === 0) log(`… ${stats.pages} pages, ${stats.listings} listings`);
  }

  const tmp = `${out}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, "tiles"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "qid"), { recursive: true });
  const manifest = {
    format: WIKIVOYAGE_FORMAT, wiki, dump_date: dumpDate, dump_sha1: sha1 || null,
    license: "CC-BY-SA-4.0", built_at: new Date().toISOString(), stats, tiles: {}, qid: {},
  };
  for (const [key, rows] of [...tiles].sort()) {
    manifest.tiles[key] = { ...writeJson(path.join(tmp, "tiles", `${key}.json`), rows), count: rows.length };
  }
  for (const [key, rows] of [...buckets].sort()) {
    manifest.qid[key] = { ...writeJson(path.join(tmp, "qid", `${key}.json`), rows), count: Object.keys(rows).length };
  }
  writeJson(path.join(tmp, "manifest.json"), manifest);
  const old = `${out}.old-${process.pid}`;
  if (fs.existsSync(out)) fs.renameSync(out, old);
  fs.renameSync(tmp, out);
  fs.rmSync(old, { recursive: true, force: true });
  log(JSON.stringify(stats));
  return manifest;
}

if (require.main === module) {
  const opts = args(process.argv.slice(2));
  if (!opts.dump || !opts.out) {
    console.error("usage: build-wikivoyage-mentions.js --dump <xx>wikivoyage-YYYYMMDD-pages-articles.xml.bz2 --out <dir> [--sha1 <hex>]");
    process.exit(2);
  }
  const base = path.basename(opts.dump);
  const named = base.match(/^([a-z]{2,3})wikivoyage-(\d{8}|latest)-pages-articles\.xml\.bz2$/);
  if (!named) { console.error("dump file name must be <lang>wikivoyage-<YYYYMMDD>-pages-articles.xml.bz2"); process.exit(2); }
  const dumpDate = opts.date || (named[2] !== "latest" ? `${named[2].slice(0, 4)}-${named[2].slice(4, 6)}-${named[2].slice(6)}` : null);
  if (!dumpDate) { console.error("pass --date YYYY-MM-DD for a -latest- file"); process.exit(2); }
  build({ dump: opts.dump, out: path.resolve(opts.out), sha1: typeof opts.sha1 === "string" ? opts.sha1 : null,
    wiki: `${named[1]}wikivoyage`, dumpDate })
    .catch(error => { console.error(error); process.exit(1); });
}

module.exports = { build, buildFromLines, pages, unescapeXml };
