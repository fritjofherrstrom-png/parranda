#!/usr/bin/env node
"use strict";

// Offline A/B rig for the "Lokalt först" PRs. It composes real days through
// the default product path (POST /api/route-recommendations with the /anywhere
// frontend's own payload) for two checkouts, A and B, with identical inputs, a
// fixed clock and local map data only. It asks no live provider: the map comes
// from extract-store regions on disk, Overpass points at a closed loopback
// port (an uncovered disc fails closed at once), walking is the built-in
// estimate (never OSRM), weather is a constant stub and there is no event,
// resolver or reviewed source.
//
//   node --require ./tests/helpers/no-live-network.js scripts/measure-local-first-ab.js run \
//     --a <checkout A> --b <checkout B> --store <extract dir> --mainstream <mainstream.json> --out <dir> \
//     [--frozen <dir>]
//
// `run` composes 60 days per side (3 places x 10 seeded starts within 1.5 km
// of the centre x Saturday 11:00 and Friday 17:00 local, default preferences
// and rhythm). It runs each side twice in fresh processes to prove
// determinism, and writes per-pair JSON, summary.json, summary.sv.md, and a
// counterbalanced blind packet (blind/<place>/, one time per start, file names
// seeded random tokens, a README for raters). The token-to-pair key is kept
// outside the packet, in blind-key/KEY.json, and nowhere else. A place where
// one side repeats one stop on nearly every day is left out of the packet: it
// cannot be blinded.
//
// Frozen label sets (--frozen, default <out>/../frozen) are written only if
// absent. A present frozen file is never rewritten: `run` checks it against
// SHA256SUMS and stops before composing anything on a mismatch, a listed file
// that is missing, or a present file that is not listed. The days are scored
// with the frozen mainstream set read back from disk. To freeze anew, point
// --frozen at a fresh directory. Other subcommands:
//   verify        check a frozen dir against its SHA256SUMS, read-only; exits 1
//                 on a mismatch, a missing listed file or an unlisted *.json.
//                 With --store and --mainstream it also recomputes each set and
//                 fails when a frozen file no longer reproduces byte for byte:
//                 --frozen <dir> [--store <dir> --mainstream <file>]
//   freeze        what `run` does to the frozen dir, without composing days;
//                 also adopts a present but unlisted set into SHA256SUMS, only
//                 when the rig reproduces it byte for byte. It never rewrites a
//                 present file or an existing SHA256SUMS line:
//                 --frozen <dir> --store <dir> --mainstream <file>
//   side          one side only: --repo --store --out <file>
//   capture-store turn one saved Overpass capture into a store region:
//                 --repo --capture <json> --out <dir> --region <name> --lat --lng --cover-m
//
// Every output records the checkout's HEAD, whether its tree was dirty, a hash
// of its uncommitted diff (whole and server/ only), the store path and its
// region manifests, and the node version.
//
// A checkout without node_modules (a bare worktree) is run with NODE_PATH set
// to this checkout's node_modules; it is never modified (git is asked with
// --no-optional-locks, so not even its index is refreshed).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const PLACES = Object.freeze({
  goteborg: { label: "Göteborg", lat: 57.7068, lng: 11.9673, timezone: "Europe/Stockholm", utcOffsetHours: 1 },
  krakow: { label: "Kraków", lat: 50.0614, lng: 19.9372, timezone: "Europe/Warsaw", utcOffsetHours: 1 },
  oaxaca: { label: "Oaxaca de Juárez", lat: 17.0617, lng: -96.7259, timezone: "America/Mexico_City", utcOffsetHours: -6 },
});
// The next weekend after 2026-12-08.
const TIMES = Object.freeze([
  { key: "sat-1100", label: "lördag 11:00", date: "2026-12-12", minute: 11 * 60 },
  { key: "fri-1700", label: "fredag 17:00", date: "2026-12-11", minute: 17 * 60 },
]);
const SEED = 20261208;
const STARTS_PER_PLACE = 10;
const START_DISC_KM = 1.5;
// The engine emits leg walking minutes but no arrival times. Arrival is
// estimated as request time + walking minutes + this stay per earlier stop.
const RIG_STAY_MINUTES = 45;
const HELDOUT_PER_PLACE = 50;
const HELDOUT_DISC_M = 3000; // the default (balanced) first-pass aperture
// A stop name on at least this share of one side's blind days at a place, and
// on none of the other side's, tells a rater which side is which.
const GIVEAWAY_SHARE = 0.8;
const BLIND_TOKEN_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const FROZEN_SUMS = "SHA256SUMS";

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
const round = (value, digits) => Number(value.toFixed(digits));
function distanceKm(a, b) {
  const k = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * k) / 2) ** 2 +
    Math.cos(a.lat * k) * Math.cos(b.lat * k) * Math.sin(((b.lng - a.lng) * k) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
const sha256 = (value) => crypto.createHash("sha256")
  .update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");
const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const share = (part, whole) => (whole ? round(part / whole, 3) : null);
const hhmm = (minute) => `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

// The same inputs for both sides: seeded starts uniform in the start disc.
function plannedDays() {
  const rng = mulberry32(SEED);
  const days = [];
  for (const [placeKey, place] of Object.entries(PLACES)) {
    for (let index = 0; index < STARTS_PER_PLACE; index += 1) {
      const radiusKm = START_DISC_KM * Math.sqrt(rng());
      const bearing = 2 * Math.PI * rng();
      const lat = round(place.lat + (radiusKm * Math.cos(bearing)) / 111.195, 5);
      const lng = round(place.lng + (radiusKm * Math.sin(bearing)) / (111.195 * Math.cos((place.lat * Math.PI) / 180)), 5);
      for (const time of TIMES) {
        const localMs = Date.parse(`${time.date}T00:00:00.000Z`) + time.minute * 60_000;
        days.push({
          pair: `pair-${String(days.length + 1).padStart(2, "0")}`,
          place: placeKey, start_index: index + 1, start: { lat, lng },
          start_km_from_centre: round(distanceKm(place, { lat, lng }), 2),
          time: time.key, time_label: time.label, date: time.date, local_minute: time.minute,
          now: new Date(localMs - place.utcOffsetHours * 3_600_000).toISOString(),
        });
      }
    }
  }
  return days;
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1], i += 1;
    else out._.push(argv[i]);
  }
  return out;
}

// --- one side, in its own process --------------------------------------------

async function runSide({ repo, store, out, limit = Infinity }) {
  const req = require("node:module").createRequire(path.join(repo, "package.json"));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-first-ab-cache-"));
  for (const key of Object.keys(process.env)) if (key.startsWith("PARRANDA_")) delete process.env[key];
  Object.assign(process.env, {
    PARRANDA_OPEN_DATA_LOADER: "enabled",
    PARRANDA_CACHE_DIR: cacheDir,
    PARRANDA_OSM_EXTRACT_DIR: store,
    PARRANDA_OVERPASS_ENDPOINTS: "http://127.0.0.1:9/api/interpreter",
  });
  // Observe what the map source handed the loader, per anchor bucket: this is
  // the whole input of the side's ranker. Patched before anything that
  // destructures it at load (the loader does) is required.
  const storeModule = req(path.join(repo, "server/place-candidates/osm-extract-store.js"));
  const answers = new Map();
  const perCategoryCaps = new Set();
  const bucket = (anchor) => `${anchor.lat.toFixed(3)},${anchor.lng.toFixed(3)}`;
  const createStore = storeModule.createOsmExtractStore;
  storeModule.createOsmExtractStore = (options) => {
    const created = createStore(options);
    if (!created) return created;
    const answer = created.answer;
    created.answer = (plan) => {
      const answered = answer(plan);
      const key = (plan.anchors || []).map(bucket).join("|");
      const entry = answers.get(key) || { calls: [], records: new Map() };
      const records = [];
      for (const element of answered?.payload?.elements || []) {
        const record = mapOsmElement(element);
        if (!record || records.some((item) => item.id === record.id)) continue;
        records.push(record);
        const tags = element.tags || {};
        entry.records.set(record.id, { chain: record.chain === true, type: record.type,
          prominent: Boolean(tags.wikidata || tags.wikipedia || tags.heritage) });
      }
      const byCategory = {};
      for (const record of records) {
        const category = TYPE_CATEGORY[record.type] || "other";
        byCategory[category] = (byCategory[category] || 0) + 1;
      }
      perCategoryCaps.add(plan.perCategory);
      entry.calls.push({ radius_m: plan.radiusM, anchors: (plan.anchors || []).length, answered: Boolean(answered),
        per_category_cap: plan.perCategory, elements: answered?.payload?.elements?.length ?? null,
        mapped: records.length, mapped_by_category: byCategory });
      answers.set(key, entry);
      return answered;
    };
    return created;
  };
  const { mapOsmElement } = req(path.join(repo, "server/place-candidates/open-data-loader.js"));
  const { TYPE_CATEGORY } = req(path.join(repo, "server/place-candidates/day-capacity.js"));
  const { buildApp } = req(path.join(repo, "server/app.js"));
  const { buildAnywherePayload } = await import(path.join(repo, "frontend/src/lib/anywhere-payload.mjs"));

  const results = [];
  for (const day of plannedDays().slice(0, limit)) {
    const place = PLACES[day.place];
    const server = buildApp({
      placeResolver: null, placeSuggestions: null, eventSupply: null, reviewedPlaceSource: null,
      sourceCatalog: null, walkingRouter: null, walkingConfig: null,
      weatherProvider: async () => ({ condition: "cloudy", source: "controlled", stale: false,
        timezone_resolution: { timezone: place.timezone } }),
      clock: { now: () => day.now },
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const body = buildAnywherePayload({ coords: day.start, dates: [day.date] });
    const started = performance.now();
    const response = await post(server.address().port, body);
    const ms = Math.round(performance.now() - started);
    await new Promise((resolve) => server.close(resolve));
    const route = response.body?.days?.[0]?.primary_route || null;
    const experiment = response.body?.agnostic_route_output_experiment || {};
    const seen = answers.get(bucket(day.start)) || { calls: [], records: new Map() };
    let minute = day.local_minute;
    const stops = (route?.main_stops || []).map((stop, index) => {
      minute += Number(route.legs?.[index]?.estimated_walk_minutes) || 0;
      if (index > 0) minute += RIG_STAY_MINUTES;
      const record = seen.records.get(stop.id) || null;
      return {
        id: stop.id, name: stop.label, type: stop.type, role: stop.role || null,
        km_from_start: Number.isFinite(stop.lat) ? round(distanceKm(day.start, stop), 2) : null,
        estimated_arrival: hhmm(minute), selected_day_hours: stop.selected_day_hours || null,
        hours_at_arrival: hoursAt(stop.selected_day_hours, minute),
        // The product's own published arrival status (B since round 3), as given.
        arrival_hours: stop.arrival_hours || null,
        chain: record ? record.chain : null, prominent: record ? record.prominent : null,
        seen_by_this_side: Boolean(record),
        osm: /^osm-(node|way|relation)-(\d+)$/.exec(stop.id)?.slice(1, 3) || null,
      };
    });
    results.push({
      pair: day.pair, status: response.status, ms, stop_count: stops.length,
      estimated_km: route?.estimated_km ?? null, routing_source: route?.routing_source ?? null,
      source_status: experiment.source_status?.status ?? null,
      collection: experiment.source_status?.collection ?? null,
      stops, map_answers: seen.calls, map_ids_seen: [...seen.records.keys()],
    });
    process.stderr.write(`${day.pair} ${day.place} #${day.start_index} ${day.time} ${response.status} ${ms}ms ` +
      `stops=${stops.length} km=${route?.estimated_km ?? "-"}\n`);
  }
  fs.writeFileSync(out, JSON.stringify({ repo, store, sha: gitSha(repo), tree: treeState(repo),
    store_state: storeState(store), node: process.version, seed: SEED,
    walking: "built-in estimate (walkingRouter null, no OSRM)",
    provenance: { loader: req.resolve(path.join(repo, "server/place-candidates/open-data-loader.js")),
      store_module: req.resolve(path.join(repo, "server/place-candidates/osm-extract-store.js")),
      per_category_caps_asked: [...perCategoryCaps].sort((x, y) => x - y) },
    results }, null, 1));
  fs.rmSync(cacheDir, { recursive: true, force: true });
  // Background refreshes and timers of the app must not keep a side alive.
  process.exit(0);
}

function post(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const request = http.request({ hostname: "127.0.0.1", port, path: "/api/route-recommendations?lang=en", method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, (response) => {
      let raw = "";
      response.on("data", (chunk) => { raw += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: raw ? JSON.parse(raw) : null }));
    });
    request.on("error", reject);
    request.end(data);
  });
}

// Whether the stop's own selected-day hours cover the estimated arrival.
function hoursAt(hours, minute) {
  if (!hours || hours.status !== "known") return hours?.status === "closed" ? "closed_that_day" : "unknown";
  if (hours.all_day) return "open";
  const toMinute = (value) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ""));
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  for (const window of hours.windows || []) {
    const opens = toMinute(window.opens);
    let closes = toMinute(window.closes);
    if (opens === null || closes === null) continue;
    if (closes <= opens) closes += 24 * 60;
    if (minute >= opens && minute < closes) return "open";
  }
  return "closed_at_arrival";
}

// Read-only git: --no-optional-locks keeps `status` from refreshing the index.
function git(repo, ...argv) {
  return spawnSync("git", ["--no-optional-locks", "-C", repo, ...argv],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout || "";
}

function gitSha(repo) {
  const dirty = git(repo, "status", "--porcelain").trim();
  return `${git(repo, "rev-parse", "HEAD").trim()}${dirty ? "+dirty" : ""}`;
}

// What exactly was measured: HEAD plus the uncommitted state, hashed.
function treeState(repo) {
  const changed = git(repo, "status", "--porcelain").split("\n").filter(Boolean);
  const diff = git(repo, "diff", "HEAD", "--binary");
  const serverDiff = git(repo, "diff", "HEAD", "--binary", "--", "server");
  const untracked = git(repo, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)
    .map((file) => ({ path: file, sha256: sha256(fs.readFileSync(path.join(repo, file))) }));
  return { head: git(repo, "rev-parse", "HEAD").trim(), dirty: changed.length > 0, changed,
    diff_head_sha256: diff ? sha256(diff) : null, server_diff_head_sha256: serverDiff ? sha256(serverDiff) : null, untracked };
}

// The store's regions as the run found them (manifest hashes, not tiles).
function storeState(store) {
  const regions = fs.existsSync(store) ? fs.readdirSync(store).sort() : [];
  return { path: store, regions: regions.flatMap((region) => {
    const manifest = path.join(store, region, "manifest.json");
    if (!fs.existsSync(manifest)) return [];
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
    return [{ region, data_timestamp: parsed.data_timestamp || null, manifest_sha256: sha256(fs.readFileSync(manifest)) }];
  }) };
}

// --- orchestration -------------------------------------------------------------

function spawnSide(here, repo, store, out) {
  const env = { ...process.env };
  if (!fs.existsSync(path.join(repo, "node_modules"))) env.NODE_PATH = path.join(here, "node_modules");
  const result = spawnSync(process.execPath, [
    "--require", path.join(here, "tests/helpers/no-live-network.js"), __filename,
    "side", "--repo", repo, "--store", store, "--out", out,
  ], { env, stdio: ["ignore", "inherit", "pipe"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(`${out}.log`, result.stderr || "");
  if (result.status !== 0) throw new Error(`side ${repo} failed (${result.status}); see ${out}.log`);
  return JSON.parse(fs.readFileSync(out, "utf8"));
}

function normalizeName(value) {
  return String(value || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).join(" ");
}
// The discovery research's matcher (evidence/open-data/scripts/common.py), frozen.
const GENERIC = new Set(("the a an la el los las le de del di da do y i och and und et of bar cafe kafe kawiarnia restaurant " +
  "restauracja restaurante pub museum muzeum museo mercado market hala kosciol templo church kyrka hotel taverna bistro " +
  "brasserie cafeteria cocina casa house store shop sklep tienda galeria gallery galleri").split(" "));
const tokens = (value) => new Set(normalizeName(value).split(" ").filter((token) => token.length >= 3 && !GENERIC.has(token)));
function inMainstream(names, name) {
  const n = normalizeName(name);
  const t = tokens(name);
  if (!n) return false;
  return names.some((candidate) => {
    const mn = normalizeName(candidate);
    const mt = tokens(candidate);
    if (n === mn) return true;
    if (mn.length >= 5 && n.length >= 5 && (mn.includes(n) || n.includes(mn))) return true;
    if (t.size && mt.size) {
      const shared = [...t].filter((token) => mt.has(token)).length;
      return shared / new Set([...t, ...mt]).size >= 0.6;
    }
    return false;
  });
}

// mainstream-v2 = the v1 matcher plus reviewed overrides, found by the rig
// review of 2026-12-08 (not an exhaustive audit). Measurement only.
const MAINSTREAM_OVERRIDES = Object.freeze({
  krakow: {
    aliases: [["Podziemia Rynku", "Rynek Podziemny"], ["Pracownia i Muzeum Witrażu", "Muzeum Witrażu w Krakowie"]],
    not_same: [],
  },
  oaxaca: {
    aliases: [],
    // The list entry is the cathedral; a restaurant named after it is not it.
    not_same: [["Catedral", "Catedral Restaurante Bar"]],
  },
  goteborg: { aliases: [], not_same: [] },
});
function inMainstreamV2(placeKey, names, name) {
  const overrides = MAINSTREAM_OVERRIDES[placeKey] || { aliases: [], not_same: [] };
  const n = normalizeName(name);
  if (overrides.aliases.some(([listed, alias]) => normalizeName(alias) === n && names.includes(listed))) return true;
  const blocked = new Set(overrides.not_same.filter(([, stop]) => normalizeName(stop) === n).map(([listed]) => listed));
  return inMainstream(names.filter((listed) => !blocked.has(listed)), name);
}

// The frozen sets as this rig computes them from its inputs, as file texts.
// Nothing is written here. mainstream-v1 is the superseded first version (no
// overrides); it is still produced so a frozen copy can be checked against it.
function computeFrozen({ here, store, mainstreamFile }) {
  const source = fs.readFileSync(mainstreamFile, "utf8");
  const parsed = JSON.parse(source);
  const mainstreamV1 = { version: "mainstream-v1", frozen_at: "2026-12-08", source_file: mainstreamFile,
    source_sha256: sha256(source), sources: parsed._sources || null,
    matcher: "normalised exact, >=5-char containment, or >=0.6 Jaccard on >=3-char non-generic tokens (discovery common.py)",
    places: {} };
  const mainstream = { version: "mainstream-v2", frozen_at: "2026-12-08", source_file: mainstreamFile,
    source_sha256: sha256(source), sources: parsed._sources || null,
    matcher: "normalised exact, >=5-char containment, or >=0.6 Jaccard on >=3-char non-generic tokens (discovery common.py), " +
      "plus the reviewed overrides below (aliases match; not_same never matches)",
    overrides: MAINSTREAM_OVERRIDES, supersedes: "mainstream-v1 (same list and matcher, no overrides)",
    places: {} };
  for (const place of Object.keys(PLACES)) {
    mainstreamV1.places[place] = { names: parsed[place], count: parsed[place].length, sha256: sha256(parsed[place]) };
    mainstream.places[place] = { names: parsed[place], count: parsed[place].length, sha256: sha256(parsed[place]) };
  }
  const { OSM_TAG_MAP, mapOsmElement, OSM_GROUP_ELEMENT_CEILING } = require(path.join(here, "server/place-candidates/open-data-loader.js"));
  const { TYPE_CATEGORY } = require(path.join(here, "server/place-candidates/day-capacity.js"));
  const { createOsmExtractStore } = require(path.join(here, "server/place-candidates/osm-extract-store.js"));
  const extract = createOsmExtractStore({ dir: store });
  const groups = new Map();
  for (const { key, value, and, type } of OSM_TAG_MAP) {
    const category = TYPE_CATEGORY[type] || "other";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push({ key, value, and });
  }
  const heldout = { version: "heldout-v1", frozen_at: "2026-12-08", seed: SEED, disc_m: HELDOUT_DISC_M, per_place: HELDOUT_PER_PLACE,
    method: "every mapped place in the disc around the centre (extract store, named only), deduped by id; " +
      "categories allocated by largest remainder with at least 1 per non-empty category; seeded shuffle per category",
    places: {} };
  for (const [placeKey, place] of Object.entries(PLACES)) {
    const answered = extract.answer({ anchors: [place], radiusM: HELDOUT_DISC_M, perCategory: OSM_GROUP_ELEMENT_CEILING,
      groups: [...groups.values()].map((selectors) => ({ selectors, named: true })) });
    if (!answered) throw new Error(`store does not cover ${placeKey}`);
    const byCategory = new Map();
    const seen = new Set();
    for (const element of answered.payload.elements) {
      const record = mapOsmElement(element);
      if (!record || seen.has(record.id)) continue;
      seen.add(record.id);
      const category = TYPE_CATEGORY[record.type] || "other";
      if (!byCategory.has(category)) byCategory.set(category, []);
      byCategory.get(category).push({ id: record.id, name: record.name, type: record.type, category,
        lat: round(record.lat, 6), lng: round(record.lng, 6), osm_url: record.sources?.[0]?.url || null,
        opening_hours: record.opening_hours || null, chain: record.chain === true,
        mainstream: inMainstreamV2(placeKey, parsed[placeKey], record.name) });
    }
    const categories = [...byCategory.keys()].sort();
    const total = seen.size;
    const quota = new Map(categories.map((category) => [category, Math.min(byCategory.get(category).length, 1)]));
    let left = HELDOUT_PER_PLACE - [...quota.values()].reduce((sum, value) => sum + value, 0);
    const exact = categories.map((category) => ({ category, want: (byCategory.get(category).length / total) * left }));
    for (const item of exact) {
      const add = Math.min(Math.floor(item.want), byCategory.get(item.category).length - quota.get(item.category));
      quota.set(item.category, quota.get(item.category) + add);
    }
    left = HELDOUT_PER_PLACE - [...quota.values()].reduce((sum, value) => sum + value, 0);
    for (const item of exact.sort((a, b) => (b.want % 1) - (a.want % 1) || a.category.localeCompare(b.category))) {
      if (left <= 0) break;
      if (quota.get(item.category) < byCategory.get(item.category).length) {
        quota.set(item.category, quota.get(item.category) + 1);
        left -= 1;
      }
    }
    const rng = mulberry32(SEED ^ placeKey.length);
    const candidates = [];
    for (const category of categories) {
      const pool = [...byCategory.get(category)].sort((a, b) => a.id.localeCompare(b.id));
      for (let i = pool.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      candidates.push(...pool.slice(0, quota.get(category)));
    }
    heldout.places[placeKey] = { centre: { lat: place.lat, lng: place.lng }, snapshot: answered.snapshot,
      disc_population: total, population_by_category: Object.fromEntries(categories.map((c) => [c, byCategory.get(c).length])),
      candidates, sha256: sha256(candidates) };
  }
  // Unbranded multi-site places: the same normalised name at two or more ids
  // of a food, coffee, bar or shop kind within 4.5 km of the centre (the union
  // of every start's 3 km disc). Brand tags alone miss them.
  const nameSites = {};
  for (const [placeKey, place] of Object.entries(PLACES)) {
    const answered = extract.answer({ anchors: [place], radiusM: 4500, perCategory: OSM_GROUP_ELEMENT_CEILING,
      groups: [...groups.values()].map((selectors) => ({ selectors, named: true })) });
    const ids = new Map();
    for (const element of answered?.payload?.elements || []) {
      const record = mapOsmElement(element);
      if (!record || !["food", "coffee", "bars", "vintage", "market"].includes(TYPE_CATEGORY[record.type])) continue;
      const name = normalizeName(record.name);
      if (!ids.has(name)) ids.set(name, new Set());
      ids.get(name).add(record.id);
    }
    nameSites[placeKey] = Object.fromEntries([...ids].filter(([, set]) => set.size >= 2).map(([name, set]) => [name, set.size]));
  }
  const texts = {};
  for (const [name, value] of [["mainstream-v1.json", mainstreamV1], ["mainstream-v2.json", mainstream], ["heldout-v1.json", heldout]]) {
    texts[name] = `${JSON.stringify(value, null, 1)}\n`;
  }
  return { texts, nameSites };
}

function readSums(frozenDir) {
  const file = path.join(frozenDir, FROZEN_SUMS);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!match) throw new Error(`${file}: unreadable line ${JSON.stringify(line)}`);
    return { hash: match[1], name: match[2] };
  });
}

// Read-only look at a frozen dir. `texts` (optional) are the rig's own
// recomputation; a present file then also says whether it still reproduces.
function frozenState(frozenDir, texts = null) {
  const sums = readSums(frozenDir);
  const present = fs.existsSync(frozenDir) ? fs.readdirSync(frozenDir).filter((name) => name.endsWith(".json")).sort() : [];
  const files = {};
  const problems = [];
  for (const { hash, name } of sums || []) {
    const file = path.join(frozenDir, name);
    if (!fs.existsSync(file)) {
      files[name] = { listed: hash, present: false };
      problems.push(`${name}: listed in ${FROZEN_SUMS} but missing`);
      continue;
    }
    const actual = sha256(fs.readFileSync(file));
    files[name] = { listed: hash, present: true, sha256: actual };
    if (actual !== hash) problems.push(`${name}: sha256 ${actual} does not match ${FROZEN_SUMS} ${hash}`);
  }
  for (const name of present) {
    if (!files[name]) files[name] = { listed: null, present: true, sha256: sha256(fs.readFileSync(path.join(frozenDir, name))) };
  }
  for (const [name, text] of Object.entries(texts || {})) {
    if (!files[name]) files[name] = { listed: null, present: false };
    if (files[name].present) files[name].reproduces = fs.readFileSync(path.join(frozenDir, name), "utf8") === text;
  }
  return { dir: frozenDir, sums: Boolean(sums), files, problems };
}

// Writes only what is absent; never rewrites a present file or an existing
// SHA256SUMS line. `adopt` (the freeze subcommand) may add a present, unlisted
// file to SHA256SUMS when this rig reproduces it byte for byte.
function ensureFrozen({ frozenDir, texts, adopt = false }) {
  const state = frozenState(frozenDir, texts);
  const problems = [...state.problems];
  const adopted = [];
  for (const [name, file] of Object.entries(state.files)) {
    if (!file.present || file.listed) continue;
    if (adopt && file.reproduces === true) adopted.push(name);
    else problems.push(`${name}: present but not in ${FROZEN_SUMS}` +
      (adopt ? " and the rig does not reproduce it; move it away" : "; adopt it with `freeze` (only if it reproduces) or move it away"));
  }
  if (problems.length) {
    throw new Error(`frozen dir ${frozenDir} refused, nothing written:\n  ${problems.join("\n  ")}`);
  }
  fs.mkdirSync(frozenDir, { recursive: true });
  const written = [];
  for (const [name, text] of Object.entries(texts)) {
    if (state.files[name]?.present) continue;
    fs.writeFileSync(path.join(frozenDir, name), text, { flag: "wx" });
    written.push(name);
  }
  const append = [...adopted, ...written];
  if (append.length) {
    const sumsFile = path.join(frozenDir, FROZEN_SUMS);
    const existing = fs.existsSync(sumsFile) ? fs.readFileSync(sumsFile, "utf8") : "";
    fs.appendFileSync(sumsFile, (existing && !existing.endsWith("\n") ? "\n" : "") +
      append.map((name) => `${sha256(fs.readFileSync(path.join(frozenDir, name)))}  ${name}\n`).join(""));
  }
  const after = frozenState(frozenDir, texts);
  if (after.problems.length) throw new Error(`frozen dir ${frozenDir} inconsistent after write:\n  ${after.problems.join("\n  ")}`);
  return { ...after, written, adopted };
}

// Stop names that give a side away at one place: on at least GIVEAWAY_SHARE
// of that side's days and on none of the other side's.
function giveaways(placeDays, A, B) {
  const found = [];
  for (const [side, mine, other] of [["A", A, B], ["B", B, A]]) {
    const count = new Map();
    const label = new Map();
    const otherNames = new Set();
    for (const day of placeDays) {
      for (const stop of mine.get(day.pair).stops) label.set(normalizeName(stop.name), stop.name);
      for (const name of new Set(mine.get(day.pair).stops.map((stop) => normalizeName(stop.name)))) count.set(name, (count.get(name) || 0) + 1);
      for (const stop of other.get(day.pair).stops) otherNames.add(normalizeName(stop.name));
    }
    for (const [name, n] of count) {
      if (n / placeDays.length >= GIVEAWAY_SHARE && !otherNames.has(name)) {
        found.push({ side, stop: label.get(name), days: n, of: placeDays.length });
      }
    }
  }
  return found;
}

// Seeded file names that carry no pair id: "pair-" plus four characters, at
// least one a letter, so no name can equal a pairs/ id (pair-NN).
function blindTokens(count, rng) {
  const names = [];
  while (names.length < count) {
    let token = "";
    for (let i = 0; i < 4; i += 1) token += BLIND_TOKEN_ALPHABET[Math.floor(rng() * BLIND_TOKEN_ALPHABET.length)];
    if (/[a-z]/.test(token) && !names.includes(`pair-${token}`)) names.push(`pair-${token}`);
  }
  return names;
}

function blindReadme({ folders, notBlind }) {
  return [
    "# Blindpaket: två dagar per fil", "",
    "Läs det här först, och bara det här, innan du bedömer.", "",
    "1. **Bedöm innan du läser något annat om ändringen.** Läs inte PR-texten, briefen, `summary.json`, " +
      "`summary.sv.md`, `pairs/`, `sides/` eller `blind-key/` förrän du är klar: de säger vilken dag som kommer " +
      "från vilken version. Har du redan läst något av dem, skriv det överst i dina anteckningar. Då räknas din " +
      "bedömning som oblind.",
    "2. **En plats i taget.** Varje mapp är en plats: " +
      folders.map(({ folder, label, files }) => `\`${folder}/\` (${label}, ${files} filer)`).join(" och ") + ". " +
      "Bedöm alla filer i en mapp innan du öppnar nästa. Helst bedömer varje person bara en plats: en version " +
      "som upprepar samma stopp känns igen efter några filer.",
    "3. **Filerna i slumpad ordning.** Öppna dem i den ordning namnen sorteras. Namnen är slumpade, så ordningen " +
      "säger ingenting. I varje fil är Dag 1 och Dag 2 två versioner av samma förfrågan, och vilken version som " +
      "är Dag 1 skiftar från fil till fil.",
    "4. **Svara fil för fil.** Vilken dag skulle du hellre gå? Vilka stopp hade du inte hittat själv? Skriv ner " +
      "svaret innan du går vidare, och ändra det inte i efterhand.",
    "5. **Avblinda sist.** När alla filer är bedömda: `../blind-key/KEY.json` ger för varje filnamn vilket par " +
      "det är och vilken version som var Dag 1. Nyckeln finns bara där.", "",
    "Ankomsttimmen är uppskattad: starttid, plus gångtid, plus " + RIG_STAY_MINUTES + " minuter per tidigare stopp.",
    ...(Object.keys(notBlind).length ? ["", "Inte med: " + Object.keys(notBlind).map((place) => PLACES[place].label).join(", ") +
      ". Där upprepar den ena versionen samma stopp på nästan varje dag och den andra aldrig, så paret kan inte bedömas blint."] : []),
    "",
  ].join("\n");
}

function compare({ days, a, a2, b, b2, mainstream, nameSites, typeCategory, outDir, frozen }) {
  const pairsDir = path.join(outDir, "pairs");
  const blindDir = path.join(outDir, "blind");
  // The key lives outside the packet: handing over blind/ never hands it over.
  const keyDir = path.join(outDir, "blind-key");
  for (const dir of [pairsDir, keyDir]) fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(blindDir, { recursive: true, force: true });
  fs.mkdirSync(blindDir, { recursive: true });
  const byPair = (side) => new Map(side.results.map((result) => [result.pair, result]));
  const [A, A2, B, B2] = [a, a2, b, b2].map(byPair);
  const ids = (result) => result.stops.map((stop) => stop.id).join("|");
  // Everything a run recorded for a day except its wall time.
  const fingerprint = (result) => JSON.stringify({ ...result, ms: null });
  // One time per start (Saturday for even starts, Friday for odd): 10
  // independent comparisons per place.
  const oneTimePerStart = days.filter((day) => (day.start_index % 2 === 0) === (day.time === TIMES[0].key));
  const notBlind = {};
  for (const placeKey of Object.keys(PLACES)) {
    const found = giveaways(oneTimePerStart.filter((day) => day.place === placeKey), A, B);
    if (found.length) notBlind[placeKey] = found;
  }
  const blindDays = oneTimePerStart.filter((day) => !notBlind[day.place]);
  // B is Dag 1 in exactly half of each place's pairs (seeded shuffle).
  const rng = mulberry32(SEED + 1);
  const bFirst = new Set();
  for (const placeKey of Object.keys(PLACES)) {
    if (notBlind[placeKey]) continue;
    const placeDays = blindDays.filter((day) => day.place === placeKey).map((day) => day.pair).sort();
    for (let i = placeDays.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [placeDays[i], placeDays[j]] = [placeDays[j], placeDays[i]];
    }
    placeDays.slice(0, Math.floor(placeDays.length / 2)).forEach((pair) => bFirst.add(pair));
  }
  const tokens = blindTokens(blindDays.length, mulberry32(SEED + 2));
  const tokenOf = new Map(blindDays.map((day, index) => [day.pair, tokens[index]]));
  const key = {};
  const blindFiles = [];
  const typeLabel = (type) => String(type || "plats").replace(/[-_]/g, " ");
  const hoursText = (stop) => ({
    open: `öppet vid ankomst${windowsText(stop.selected_day_hours)}`,
    closed_at_arrival: `stängt vid ankomst${windowsText(stop.selected_day_hours)}`,
    closed_that_day: "stängt hela dagen",
    unknown: "öppettider okända",
  })[stop.hours_at_arrival];
  for (const day of days) {
    const left = A.get(day.pair);
    const right = B.get(day.pair);
    fs.writeFileSync(path.join(pairsDir, `${day.pair}.json`), JSON.stringify({ ...day, A: left, B: right,
      identical_stop_ids: ids(left) === ids(right),
      a_deterministic: ids(left) === ids(A2.get(day.pair)),
      b_deterministic: ids(right) === ids(B2.get(day.pair)) }, null, 1));
    if (!tokenOf.has(day.pair)) continue;
    const flip = bFirst.has(day.pair);
    const [first, second] = flip ? [right, left] : [left, right];
    const file = `${day.place}/${tokenOf.get(day.pair)}.md`;
    key[file] = { pair: day.pair, place: day.place, time: day.time, dag1: flip ? "B" : "A", dag2: flip ? "A" : "B",
      identical: ids(left) === ids(right) };
    // Arrival is shown to the hour only: exact minutes leak which side picked
    // the nearest place first.
    const render = (title, result) => [`## ${title}`, "",
      ...(result.stops.length ? result.stops.map((stop, index) =>
        `${index + 1}. **${stop.name}** — ${typeLabel(stop.type)} — ankomst runt kl ${String(stop.estimated_arrival).slice(0, 2)} — ${hoursText(stop)}`)
        : ["(ingen dag kunde byggas)"]), ""].join("\n");
    const place = PLACES[day.place];
    blindFiles.push([file, [
      `# ${tokenOf.get(day.pair)}: ${place.label}, ${day.time_label} (${day.date})`, "",
      `Start: ${day.start_km_from_centre} km från centrum. Ankomsttimmen är uppskattad (gång + ${RIG_STAY_MINUTES} min per stopp).`, "",
      render("Dag 1", first), render("Dag 2", second),
      "Vilken dag skulle du hellre gå? Vilka stopp hade du inte hittat själv?", "",
    ].join("\n")]);
  }
  // Written in file-name order with one shared mtime, so neither creation
  // order (inode numbers) nor modification times say which pair a file is.
  const writtenAt = new Date();
  for (const [file, text] of blindFiles.sort(([x], [y]) => x.localeCompare(y))) {
    fs.mkdirSync(path.dirname(path.join(blindDir, file)), { recursive: true });
    fs.writeFileSync(path.join(blindDir, file), text);
  }
  const folders = Object.keys(PLACES).filter((placeKey) => !notBlind[placeKey]).map((placeKey) => ({
    folder: placeKey, label: PLACES[placeKey].label, files: blindDays.filter((day) => day.place === placeKey).length }));
  fs.writeFileSync(path.join(blindDir, "README.md"), blindReadme({ folders, notBlind }));
  for (const [file] of blindFiles) fs.utimesSync(path.join(blindDir, file), writtenAt, writtenAt);
  for (const folder of [...folders.map(({ folder }) => folder), "."]) fs.utimesSync(path.join(blindDir, folder), writtenAt, writtenAt);
  const bFirstByPlace = Object.fromEntries(folders.map(({ folder }) => [folder,
    { b_first: Object.values(key).filter((entry) => entry.place === folder && entry.dag1 === "B").length,
      of: Object.values(key).filter((entry) => entry.place === folder).length }]));
  fs.writeFileSync(path.join(keyDir, "KEY.json"), JSON.stringify({
    order_seed: SEED + 1, name_seed: SEED + 2, files: key,
    b_first: Object.values(key).filter((entry) => entry.dag1 === "B").length, of: Object.keys(key).length,
    b_first_by_place: bFirstByPlace,
    not_blind: notBlind,
    note: "The only place that maps a blind file name to its pair and sides. One time per start: independent " +
      "comparisons. A place is left out when one side repeats one stop on at least " +
      `${Math.round(GIVEAWAY_SHARE * 100)} % of its days there and the other side never shows it. Within a place, ` +
      "a side that repeats stops is still recognisable after a few files: give each rater one place at most." }, null, 1));

  const summary = { seed: SEED, a_sha: a.sha, b_sha: b.sha, a_tree: a.tree || null, b_tree: b.tree || null,
    store_state: b.store_state || null, node: b.node || null,
    rig: { file: __filename, sha256: sha256(fs.readFileSync(__filename)) },
    walking: a.walking, stay_minutes_assumption: RIG_STAY_MINUTES,
    provenance: { A: a.provenance || null, B: b.provenance || null },
    frozen,
    blind: { pairs: Object.keys(key).length, b_first: Object.values(key).filter((entry) => entry.dag1 === "B").length,
      b_first_by_place: bFirstByPlace,
      not_blind: Object.fromEntries(Object.entries(notBlind).map(([place, found]) => [place,
        `one side repeats one stop on ${found[0].days}/${found[0].of} of its days there; the other side never shows it`])) },
    determinism: {
      a_runs_identical: days.filter((d) => ids(A.get(d.pair)) === ids(A2.get(d.pair))).length,
      b_runs_identical: days.filter((d) => ids(B.get(d.pair)) === ids(B2.get(d.pair))).length,
      a_runs_identical_all_fields_but_ms: days.filter((d) => fingerprint(A.get(d.pair)) === fingerprint(A2.get(d.pair))).length,
      b_runs_identical_all_fields_but_ms: days.filter((d) => fingerprint(B.get(d.pair)) === fingerprint(B2.get(d.pair))).length,
      of: days.length },
    places: {} };
  const categoryOf = (stop) => typeCategory[stop.type] || "other";
  const eatDrink = (stops) => stops.filter((stop) => ["food", "coffee", "bars"].includes(categoryOf(stop)));
  const countBy = (values) => values.reduce((out, value) => ({ ...out, [value]: (out[value] || 0) + 1 }), {});
  for (const placeKey of Object.keys(PLACES)) {
    const isMainstream = (stop) => inMainstreamV2(placeKey, mainstream.places[placeKey].names, stop.name);
    const placeDays = days.filter((day) => day.place === placeKey);
    const side = (map) => placeDays.map((day) => ({ day, result: map.get(day.pair) }));
    const stats = (map, otherSeen = null) => {
      const rows = side(map);
      const stops = rows.flatMap(({ result }) => result.stops);
      const osmStops = stops.filter((stop) => stop.osm);
      const nodeIds = osmStops.filter((stop) => stop.osm[0] === "node").map((stop) => Number(stop.osm[1]));
      const firstPass = rows.map(({ result }) => result.map_answers[0]).filter(Boolean);
      const categories = [...new Set(firstPass.flatMap((call) => Object.keys(call.mapped_by_category)))].sort();
      const neverSeen = otherSeen
        ? rows.flatMap(({ day, result }) => result.stops.filter((stop) => stop.osm && !otherSeen.get(day.pair).has(stop.id))).length
        : null;
      return {
        days: rows.length,
        empty_days: rows.filter(({ result }) => result.stops.length === 0).length,
        statuses: [...new Set(rows.map(({ result }) => result.status))],
        stops: stops.length,
        distinct_stops: new Set(stops.map((stop) => stop.id)).size,
        first_pass_candidates_visible_median_by_category: Object.fromEntries(categories.map((category) =>
          [category, median(firstPass.map((call) => call.mapped_by_category[category] || 0))])),
        first_pass_candidates_visible_median_total: median(firstPass.map((call) => call.mapped)),
        median_osm_node_id_of_stops: Math.round(median(nodeIds) ?? NaN),
        stops_never_seen_by_main_share: neverSeen === null ? null : share(neverSeen, osmStops.length),
        numbered_stops_known_hours_covering_arrival_share: share(stops.filter((stop) => stop.hours_at_arrival === "open").length, stops.length),
        numbered_stops_hours_unknown_share: share(stops.filter((stop) => stop.hours_at_arrival === "unknown").length, stops.length),
        numbered_stops_closed_at_arrival_share: share(stops.filter((stop) => stop.hours_at_arrival === "closed_at_arrival" || stop.hours_at_arrival === "closed_that_day").length, stops.length),
        chain_share: share(stops.filter((stop) => stop.chain === true).length, stops.length),
        unbranded_multisite_stops: stops.filter((stop) => nameSites[placeKey][normalizeName(stop.name)]).length,
        unbranded_multisite_names: [...new Set(stops.filter((stop) => nameSites[placeKey][normalizeName(stop.name)]).map((stop) => stop.name))].sort(),
        mainstream_stops: stops.filter((stop) => isMainstream(stop)).length,
        mainstream_share: share(stops.filter((stop) => isMainstream(stop)).length, stops.length),
        mainstream_distinct_places: new Set(stops.filter((stop) => isMainstream(stop)).map((stop) => stop.id)).size,
        distinct_places_for_mainstream_share: new Set(stops.map((stop) => stop.id)).size,
        days_without_culture: rows.filter(({ result }) => !result.stops.some((stop) => categoryOf(stop) === "culture")).length,
        back_to_back_food_pairs: rows.reduce((sum, { result }) => sum + result.stops.slice(1)
          .filter((stop, index) => categoryOf(stop) === "food" && categoryOf(result.stops[index]) === "food").length, 0),
        short_days: rows.filter(({ result }) => result.stops.length <= 3 || Number(result.estimated_km) < 1.5).length,
        days_by_stop_count: countBy(rows.map(({ result }) => result.stops.length)),
        eat_drink_stops: eatDrink(stops).length,
        eat_drink_closed_at_arrival: eatDrink(stops).filter((stop) => stop.hours_at_arrival.startsWith("closed")).length,
        eat_drink_hours_unknown: eatDrink(stops).filter((stop) => stop.hours_at_arrival === "unknown").length,
        scenic_stops: stops.filter((stop) => categoryOf(stop) === "scenic").length,
        scenic_stops_without_wikidata_wikipedia_heritage: stops.filter((stop) => categoryOf(stop) === "scenic" && stop.prominent === false).length,
        walking_km_median: round(median(rows.map(({ result }) => result.estimated_km)) ?? NaN, 2),
        walking_km_mean: round(rows.reduce((sum, { result }) => sum + (Number(result.estimated_km) || 0), 0) / rows.length, 2),
        median_stop_km_from_start: round(median(stops.map((stop) => stop.km_from_start)) ?? NaN, 2),
        expansions: rows.filter(({ result }) => result.collection?.expansion_applied).length,
        expansion_triggers: rows.map(({ result }) => result.collection?.expansion_trigger).filter(Boolean),
        source_cut_days: rows.filter(({ result }) => result.collection?.source_cut).length,
        map_misses: rows.filter(({ result }) => result.map_answers.some((call) => !call.answered)).length,
        median_ms: median(rows.map(({ result }) => result.ms)),
      };
    };
    const aSeen = new Map(placeDays.map((day) => [day.pair, new Set(A.get(day.pair).map_ids_seen)]));
    summary.places[placeKey] = {
      label: PLACES[placeKey].label,
      identical_stop_lists: placeDays.filter((day) => ids(A.get(day.pair)) === ids(B.get(day.pair))).length,
      A: stats(A),
      B: stats(B, aSeen),
    };
  }
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 1));
  fs.writeFileSync(path.join(outDir, "summary.sv.md"), summaryMarkdown(summary, days));
  return summary;
}

function windowsText(hours) {
  if (!hours || hours.status !== "known") return "";
  if (hours.all_day) return " (dygnet runt)";
  const windows = (hours.windows || []).map((window) => `${window.opens}–${window.closes}`);
  return windows.length ? ` (${windows.join(", ")})` : "";
}

function summaryMarkdown(summary, days) {
  const pct = (value) => (value === null ? "–" : `${Math.round(value * 100)} %`);
  const lines = [
    "# Lokalt först 1: hela kartan i skivan — A/B", "",
    `A = main ${summary.a_sha}, B = grenen ${summary.b_sha}. ${days.length} dagar per sida: 3 platser × 10 starter ` +
      `(seed ${summary.seed}, inom ${START_DISC_KM} km från centrum) × lördag 11:00 och fredag 17:00 lokal tid ` +
      "(12 och 11 dec 2026). Standardval: inga intressen, standardrytm (balanced), ingen gångbudget — exakt som /anywhere skickar.", "",
    "**Omfattning.** Bara OSM-vägen: kartdata från extrakt på disk (Sverige-extraktet för Göteborg, plus en sparad Overpass-hämtning per plats " +
      "för Kraków och Oaxaca; storen har fler regioner, se raden Mätt). Overture, Wikidata, VisitSweden, platsresolvern, event och OSRM är avstängda; staging kan " +
      "komponera annorlunda eftersom de källorna slås ihop efter OSM-laddarens 25-postersnitt. Overpass pekar på en stängd " +
      "loopback-port. Gång = inbyggd uppskattning (ingen OSRM; ignorerar t.ex. broar över Göta älv, så km underskattas på båda sidor). " +
      "Väder = fast stubbe.", "",
    "**Kraków och Oaxaca mäts som om de vore täckta.** I produktion finns inget extrakt för Polen eller Mexiko: där " +
      "svarar live-Overpass med den begränsade planen, alltså exakt som main. Riggen visar vad helskivan gör där ett extrakt täcker.", "",
    `Determinism: varje sida kördes två gånger i nya processer med tomma cachar. Identiska stopplistor: ` +
      `A ${summary.determinism.a_runs_identical}/${summary.determinism.of}, B ${summary.determinism.b_runs_identical}/${summary.determinism.of}. ` +
      `Identiska i alla fält utom väggtid: A ${summary.determinism.a_runs_identical_all_fields_but_ms}/${summary.determinism.of}, ` +
      `B ${summary.determinism.b_runs_identical_all_fields_but_ms}/${summary.determinism.of}.`, "",
    `Mätt: A ${summary.a_tree ? `${summary.a_tree.head}${summary.a_tree.dirty ? ` + osparad diff (sha256 ${summary.a_tree.diff_head_sha256})` : " (ren)"}` : summary.a_sha}, ` +
      `B ${summary.b_tree ? `${summary.b_tree.head}${summary.b_tree.dirty ? ` + osparad diff (sha256 ${summary.b_tree.diff_head_sha256}, server/ ${summary.b_tree.server_diff_head_sha256})` : " (ren)"}` : summary.b_sha}. ` +
      `Store: \`${summary.store_state?.path ?? "?"}\` (${(summary.store_state?.regions || []).map((region) => region.region).join(", ")}). Node ${summary.node ?? "?"}.`, "",
    ...(summary.frozen ? [`Frysta set (\`${summary.frozen.dir}\`, kontrolleras mot SHA256SUMS och skrivs bara om de saknas): ` +
      Object.entries(summary.frozen.files).map(([name, file]) => `${name} ${file.sha256}${file.reproduces === false ? " (återskapas inte längre)" : ""}`).join(", ") +
      (summary.frozen.written.length ? `. Skrivna i den här körningen: ${summary.frozen.written.join(", ")}` : ". Inget skrevs om") + ".", ""] : []),
    `Ankomsttid är rigg-uppskattad: starttid + gångminuter + ${summary.stay_minutes_assumption} min per tidigare stopp (motorn ger inga ankomsttider). ` +
      "Okända öppettider räknas som neutrala (även museer vid ~20).", "",
    "Mainstream = mainstream-v2: v1-matcharen plus granskade undantag (Kraków: två alias; Oaxaca: 'Catedral' är katedralen, " +
      "inte 'Catedral Restaurante Bar'). Räknas både per stopp och per distinkt plats, eftersom ett upprepat stopp annars dominerar.", "",
    "Flerställesnamn = samma normaliserade namn på ≥ 2 OSM-id (mat, kaffe, bar, butik) inom 4,5 km från centrum, utan brand-tagg krävs.", "",
  ];
  for (const place of Object.values(summary.places)) {
    const { A, B } = place;
    const n = A.days;
    lines.push(`## ${place.label}`, "",
      "| Mått | A (main) | B (grenen) |", "|---|---|---|",
      `| Kandidater rankaren ser i första passet (median, totalt) | ${A.first_pass_candidates_visible_median_total} | ${B.first_pass_candidates_visible_median_total} |`,
      ...[...new Set([...Object.keys(A.first_pass_candidates_visible_median_by_category), ...Object.keys(B.first_pass_candidates_visible_median_by_category)])].sort()
        .map((category) => `| — ${category} | ${A.first_pass_candidates_visible_median_by_category[category] ?? 0} | ${B.first_pass_candidates_visible_median_by_category[category] ?? 0} |`),
      `| Olika stopp över alla ${n} dagar | ${A.distinct_stops} | ${B.distinct_stops} |`,
      `| Stopp totalt / tomma dagar | ${A.stops} / ${A.empty_days} | ${B.stops} / ${B.empty_days} |`,
      `| Dagar per antal stopp | ${JSON.stringify(A.days_by_stop_count)} | ${JSON.stringify(B.days_by_stop_count)} |`,
      `| Korta dagar (≤ 3 stopp eller < 1,5 km) | ${A.short_days}/${n} | ${B.short_days}/${n} |`,
      `| Dagar utan kulturstopp | ${A.days_without_culture}/${n} | ${B.days_without_culture}/${n} |`,
      `| Restaurang direkt efter restaurang (antal) | ${A.back_to_back_food_pairs} | ${B.back_to_back_food_pairs} |`,
      `| Median OSM-nod-id för stopp (ålder) | ${A.median_osm_node_id_of_stops} | ${B.median_osm_node_id_of_stops} |`,
      `| Andel stopp som main aldrig kunde se | – | ${pct(B.stops_never_seen_by_main_share)} |`,
      `| Kända öppettider som täcker ankomst (alla stopp) | ${pct(A.numbered_stops_known_hours_covering_arrival_share)} | ${pct(B.numbered_stops_known_hours_covering_arrival_share)} |`,
      `| Öppettider okända (alla stopp) | ${pct(A.numbered_stops_hours_unknown_share)} | ${pct(B.numbered_stops_hours_unknown_share)} |`,
      `| Stängt vid ankomst (alla stopp) | ${pct(A.numbered_stops_closed_at_arrival_share)} | ${pct(B.numbered_stops_closed_at_arrival_share)} |`,
      `| Mat/kaffe/bar: stängt vid ankomst / okänt / av | ${A.eat_drink_closed_at_arrival} / ${A.eat_drink_hours_unknown} / ${A.eat_drink_stops} | ${B.eat_drink_closed_at_arrival} / ${B.eat_drink_hours_unknown} / ${B.eat_drink_stops} |`,
      `| Natur/utsikt utan wikidata/wikipedia/heritage / av | ${A.scenic_stops_without_wikidata_wikipedia_heritage} / ${A.scenic_stops} | ${B.scenic_stops_without_wikidata_wikipedia_heritage} / ${B.scenic_stops} |`,
      `| Kedjeandel (brand-tagg) | ${pct(A.chain_share)} | ${pct(B.chain_share)} |`,
      `| Flerställesnamn utan brand (stopp) | ${A.unbranded_multisite_stops} ${A.unbranded_multisite_names.length ? `(${A.unbranded_multisite_names.join(", ")})` : ""} | ${B.unbranded_multisite_stops} ${B.unbranded_multisite_names.length ? `(${B.unbranded_multisite_names.join(", ")})` : ""} |`,
      `| Mainstream, per stopp | ${A.mainstream_stops} (${pct(A.mainstream_share)}) | ${B.mainstream_stops} (${pct(B.mainstream_share)}) |`,
      `| Mainstream, per distinkt plats | ${A.mainstream_distinct_places}/${A.distinct_places_for_mainstream_share} | ${B.mainstream_distinct_places}/${B.distinct_places_for_mainstream_share} |`,
      `| Gånglängd km (median / medel) | ${A.walking_km_median} / ${A.walking_km_mean} | ${B.walking_km_median} / ${B.walking_km_mean} |`,
      `| Median stopp-avstånd från start km | ${A.median_stop_km_from_start} | ${B.median_stop_km_from_start} |`,
      `| Expansioner (utvidgad radie) | ${A.expansions} | ${B.expansions} |`,
      `| Dagar där säkerhetstaket bet (source_cut) | ${A.source_cut_days} | ${B.source_cut_days} |`,
      `| Identiska stopplistor A=B | ${place.identical_stop_lists}/${n} | |`, "");
  }
  const notBlind = Object.keys(summary.blind.not_blind || {});
  lines.push(`Blindpaketet ligger i \`blind/<plats>/\`: ${summary.blind.pairs} par, en tid per start (oberoende jämförelser), ` +
    `B som Dag 1 i exakt ${summary.blind.b_first}/${summary.blind.pairs} (` +
    Object.entries(summary.blind.b_first_by_place || {}).map(([place, count]) => `${summary.places[place].label} ${count.b_first}/${count.of}`).join(", ") +
    "), ankomst bara till timmen. Filnamnen är seedade slumptecken som inte motsvarar `pairs/`-id:n. " +
    (notBlind.length ? `${notBlind.map((place) => summary.places[place].label).join(", ")} är inte med: där upprepar den ena sidan ` +
      "samma stopp på nästan varje dag och den andra aldrig, så paret kan inte bedömas blint. " : "") +
    "Nyckeln finns bara i `blind-key/KEY.json`, utanför paketet. Läs `blind/README.md` före bedömning. Ge varje bedömare " +
    "högst en plats: en sida som upprepar samma stopp över dagar känns igen efter några filer. Varje par i detalj " +
    "(alla 60, med A/B-etiketter, så inte för bedömare): `pairs/pair-XX.json`.", "");
  return lines.join("\n");
}

function captureStore({ repo, capture, out, region, lat, lng, coverM }) {
  const { writeExtractStore } = require(path.join(repo, "scripts/build-osm-extract.js"));
  const raw = JSON.parse(fs.readFileSync(capture, "utf8"));
  const dLat = coverM / 111195;
  const dLng = dLat / Math.cos((lat * Math.PI) / 180);
  const outer = Array.from({ length: 64 }, (_, i) => {
    const angle = (2 * Math.PI * i) / 64;
    return [lng + dLng * Math.cos(angle), lat + dLat * Math.sin(angle)];
  });
  const elements = raw.elements.map((element) => element.type === "node"
    ? { type: element.type, id: element.id, lat: element.lat, lon: element.lon, tags: element.tags }
    : { type: element.type, id: element.id, center: element.center, tags: element.tags });
  fs.mkdirSync(out, { recursive: true });
  return writeExtractStore({ outDir: out, region, dataTimestamp: raw.osm3s.timestamp_osm_base,
    dataTimestampSource: "operator", coverage: [{ outer, holes: [] }], elements });
}

async function main() {
  const options = args(process.argv.slice(2));
  const command = options._[0];
  const here = path.resolve(__dirname, "..");
  if (command === "side") {
    return runSide({ repo: path.resolve(options.repo), store: path.resolve(options.store), out: path.resolve(options.out),
      limit: options.days ? Number(options.days) : Infinity });
  }
  if (command === "capture-store") {
    console.log(JSON.stringify(captureStore({ repo: path.resolve(options.repo || here), capture: options.capture, out: options.out,
      region: options.region, lat: Number(options.lat), lng: Number(options.lng), coverM: Number(options["cover-m"]) })));
    return undefined;
  }
  const need = (name) => {
    if (!options[name]) throw new Error(`${command}: --${name} is required (see the header)`);
    return path.resolve(options[name]);
  };
  if (command === "verify") {
    const frozenDir = need("frozen");
    const recompute = Boolean(options.store || options.mainstream);
    const texts = recompute
      ? computeFrozen({ here, store: need("store"), mainstreamFile: need("mainstream") }).texts
      : null;
    const state = frozenState(frozenDir, texts);
    const problems = [...state.problems];
    if (!state.sums) problems.push(`no ${FROZEN_SUMS} in ${frozenDir}`);
    for (const [name, file] of Object.entries(state.files)) {
      if (file.present && !file.listed) problems.push(`${name}: present but not in ${FROZEN_SUMS}`);
      if (file.reproduces === false) problems.push(`${name}: the rig no longer reproduces it byte for byte`);
    }
    const absent = Object.entries(state.files).filter(([, file]) => !file.present && !file.listed).map(([name]) => name);
    console.log(JSON.stringify({ ok: problems.length === 0, ...state, problems,
      not_frozen_here: absent, recomputed: recompute,
      rig: { file: __filename, sha256: sha256(fs.readFileSync(__filename)), tree: treeState(here) },
      store_state: recompute ? storeState(need("store")) : null, node: process.version }, null, 1));
    if (problems.length) process.exitCode = 1;
    return undefined;
  }
  if (command === "freeze") {
    const { texts } = computeFrozen({ here, store: need("store"), mainstreamFile: need("mainstream") });
    const result = ensureFrozen({ frozenDir: need("frozen"), texts, adopt: true });
    console.log(JSON.stringify({ ...result, rig: { file: __filename, sha256: sha256(fs.readFileSync(__filename)), tree: treeState(here) },
      store_state: storeState(need("store")), node: process.version }, null, 1));
    return undefined;
  }
  if (command !== "run") throw new Error("usage: measure-local-first-ab.js run|verify|freeze|side|capture-store ... (see the header)");
  const outDir = need("out");
  const store = need("store");
  const frozenDir = path.resolve(options.frozen || path.join(outDir, "..", "frozen"));
  // Frozen sets first: a refused frozen dir stops the run before any side runs.
  const { texts, nameSites } = computeFrozen({ here, store, mainstreamFile: need("mainstream") });
  const frozen = ensureFrozen({ frozenDir, texts });
  const notReproduced = Object.entries(frozen.files).filter(([, file]) => file.reproduces === false).map(([name]) => name);
  if (notReproduced.length) {
    process.stderr.write(`warning: frozen ${notReproduced.join(", ")} no longer reproduce from these inputs; ` +
      "the frozen copies on disk are used as they are\n");
  }
  // Days are scored with the frozen copy on disk, never with the recomputation.
  const mainstream = JSON.parse(fs.readFileSync(path.join(frozenDir, "mainstream-v2.json"), "utf8"));
  fs.mkdirSync(path.join(outDir, "sides"), { recursive: true });
  const a = spawnSide(here, need("a"), store, path.join(outDir, "sides", "A.json"));
  const a2 = spawnSide(here, need("a"), store, path.join(outDir, "sides", "A-rerun.json"));
  const b = spawnSide(here, need("b"), store, path.join(outDir, "sides", "B.json"));
  const b2 = spawnSide(here, need("b"), store, path.join(outDir, "sides", "B-rerun.json"));
  const { TYPE_CATEGORY } = require(path.join(here, "server/place-candidates/day-capacity.js"));
  const summary = compare({ days: plannedDays(), a, a2, b, b2, mainstream, nameSites,
    typeCategory: TYPE_CATEGORY, outDir,
    frozen: { dir: frozen.dir, written: frozen.written, adopted: frozen.adopted,
      files: Object.fromEntries(Object.entries(frozen.files).map(([name, file]) =>
        [name, { sha256: file.sha256 || null, listed: Boolean(file.listed), reproduces: file.reproduces ?? null }])) } });
  console.log(JSON.stringify({ a_tree: summary.a_tree, b_tree: summary.b_tree, store_state: summary.store_state, node: summary.node,
    rig: summary.rig, determinism: summary.determinism, blind: summary.blind, frozen: summary.frozen }, null, 1));
  return undefined;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { plannedDays, hoursAt, inMainstream, inMainstreamV2 };
