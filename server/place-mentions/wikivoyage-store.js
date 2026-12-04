'use strict';

// Read side of the offline Wikivoyage listing store built by
// scripts/build-wikivoyage-mentions.js (docs/SOURCE_MENTIONS.md). Local files
// only: no request ever reaches Wikivoyage. Tiles load lazily, are checked
// against the manifest hash and kept in a small LRU.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const WIKIVOYAGE_FORMAT = 'parranda-wikivoyage-listings-v1';
const TILE_KEY = /^-?\d{1,3}_-?\d{1,3}$/;
const BUCKET_KEY = /^\d\d$/;
const QID = /^Q[1-9]\d{0,11}$/;
const WIKI = /^([a-z]{2,3})wikivoyage$/;
const CACHE_LIMIT = 48;

const tileKey = (lat, lng) => `${Math.floor(lat)}_${Math.floor(lng)}`;
const qidBucket = qid => String(Number(String(qid).slice(1)) % 100).padStart(2, '0');

/** MediaWiki-style article path: spaces become underscores, `/` and `:` stay readable. */
function articleUrl(lang, title) {
  const encoded = encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':')
    .replace(/%2C/g, ',').replace(/%28/g, '(').replace(/%29/g, ')');
  return `https://${lang}.wikivoyage.org/wiki/${encoded}`;
}

function row(compact) {
  const [article, type, name, alt, qid, lat, lng, address, lastedit] = compact;
  return { article, type, name, alt: Array.isArray(alt) ? alt : [], qid, lat, lng, address, lastedit };
}

function createWikivoyageStore(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const wiki = WIKI.exec(manifest?.wiki || '');
  if (manifest?.format !== WIKIVOYAGE_FORMAT || !wiki || !/^\d{4}-\d\d-\d\d$/.test(manifest.dump_date || '') ||
      !manifest.tiles || typeof manifest.tiles !== 'object' || !manifest.qid || typeof manifest.qid !== 'object') {
    throw new Error('not a Wikivoyage listing store');
  }
  const lang = wiki[1];
  const cache = new Map();
  const health = { tile_loads: 0, tile_failures: 0 };
  function load(kind, key, entry) {
    const id = `${kind}/${key}`;
    if (cache.has(id)) { const value = cache.get(id); cache.delete(id); cache.set(id, value); return value; }
    let value = null;
    try {
      const raw = fs.readFileSync(path.join(dir, kind, `${key}.json`));
      if (createHash('sha256').update(raw).digest('hex') !== entry.sha256) throw new Error('hash');
      value = JSON.parse(raw.toString('utf8'));
      health.tile_loads++;
    } catch {
      health.tile_failures++;
      value = null; // a broken tile answers nothing, never a guess
    }
    cache.set(id, value);
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return value;
  }
  return {
    lang,
    dumpDate: manifest.dump_date,
    license: manifest.license,
    articleUrl: title => articleUrl(lang, title),
    /** Listings with coordinates in the 1° tiles touching a box of `pad` degrees around the point. */
    listingsNear(lat, lng, pad = 0.01) {
      if (![lat, lng].every(Number.isFinite)) return [];
      const keys = new Set();
      for (const y of [lat - pad, lat + pad]) for (const x of [lng - pad, lng + pad]) keys.add(tileKey(y, x));
      const out = [];
      for (const key of keys) {
        if (!TILE_KEY.test(key) || !Object.hasOwn(manifest.tiles, key)) continue;
        const rows = load('tiles', key, manifest.tiles[key]);
        if (Array.isArray(rows)) for (const compact of rows) out.push(row(compact));
      }
      return out;
    },
    /** Listings that carry this Wikidata id but no coordinates. */
    listingsForQid(qid) {
      if (!QID.test(qid || '')) return [];
      const key = qidBucket(qid);
      if (!BUCKET_KEY.test(key) || !Object.hasOwn(manifest.qid, key)) return [];
      const bucket = load('qid', key, manifest.qid[key]);
      return bucket && Array.isArray(bucket[qid]) ? bucket[qid].map(row) : [];
    },
    health: () => ({ ...health, cached: cache.size }),
  };
}

let singleton;
let override;
/** The store named by PARRANDA_WIKIVOYAGE_DIR, or null (feature off) when unset or unreadable. */
function getWikivoyageStore() {
  if (override !== undefined) return override;
  if (singleton !== undefined) return singleton;
  const dir = process.env.PARRANDA_WIKIVOYAGE_DIR;
  try { singleton = dir ? createWikivoyageStore(dir) : null; } catch { singleton = null; }
  return singleton;
}
function setWikivoyageStoreForTests(store) { override = store === undefined ? undefined : store; }

module.exports = {
  WIKIVOYAGE_FORMAT, tileKey, qidBucket, articleUrl, createWikivoyageStore, getWikivoyageStore, setWikivoyageStoreForTests,
};
