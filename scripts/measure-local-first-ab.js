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
//     --a <checkout A> --b <checkout B> --store <extract dir> --mainstream <mainstream.json> --out <dir>
//
// `run` composes 60 days per side (3 places x 10 seeded starts within 1.5 km
// of the centre x Saturday 11:00 and Friday 17:00 local, default preferences
// and rhythm), runs B twice in fresh processes to prove determinism, and
// writes per-pair JSON, summary.json, summary.sv.md, a counterbalanced blind
// packet (blind/, one time per start) with its key kept outside it
// (blind-key/), and frozen label sets. Other subcommands:
//   side          one side only: --repo --store --out <file>
//   capture-store turn one saved Overpass capture into a store region:
//                 --repo --capture <json> --out <dir> --region <name> --lat --lng --cover-m
//
// A checkout without node_modules (a bare worktree) is run with NODE_PATH set
// to this checkout's node_modules; it is never modified.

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
const sha256 = (value) => crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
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
  fs.writeFileSync(out, JSON.stringify({ repo, store, sha: gitSha(repo), seed: SEED,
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

function gitSha(repo) {
  const result = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" });
  const dirty = spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).stdout.trim();
  return `${result.stdout.trim()}${dirty ? "+dirty" : ""}`;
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

function freeze({ here, store, mainstreamFile, frozenDir }) {
  fs.mkdirSync(frozenDir, { recursive: true });
  const source = fs.readFileSync(mainstreamFile, "utf8");
  const parsed = JSON.parse(source);
  const mainstream = { version: "mainstream-v2", frozen_at: "2026-12-08", source_file: mainstreamFile,
    source_sha256: sha256(source), sources: parsed._sources || null,
    matcher: "normalised exact, >=5-char containment, or >=0.6 Jaccard on >=3-char non-generic tokens (discovery common.py), " +
      "plus the reviewed overrides below (aliases match; not_same never matches)",
    overrides: MAINSTREAM_OVERRIDES, supersedes: "mainstream-v1 (same list and matcher, no overrides)",
    places: {} };
  for (const place of Object.keys(PLACES)) {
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
  const files = {};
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
  for (const [name, value] of [["mainstream-v2.json", mainstream], ["heldout-v1.json", heldout]]) {
    const text = `${JSON.stringify(value, null, 1)}\n`;
    fs.writeFileSync(path.join(frozenDir, name), text);
    files[name] = sha256(text);
  }
  fs.writeFileSync(path.join(frozenDir, "SHA256SUMS"), Object.entries(files).map(([name, hash]) => `${hash}  ${name}`).join("\n") + "\n");
  return { mainstream, heldout, files, nameSites };
}

function compare({ days, a, b, b2, mainstream, nameSites, typeCategory, outDir }) {
  const pairsDir = path.join(outDir, "pairs");
  const blindDir = path.join(outDir, "blind");
  // The key lives outside the packet: handing over blind/ never hands it over.
  const keyDir = path.join(outDir, "blind-key");
  for (const dir of [pairsDir, keyDir]) fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(blindDir, { recursive: true, force: true });
  fs.mkdirSync(blindDir, { recursive: true });
  const byPair = (side) => new Map(side.results.map((result) => [result.pair, result]));
  const [A, B, B2] = [a, b, b2].map(byPair);
  const rng = mulberry32(SEED + 1);
  const key = {};
  // One time per start (Saturday for even starts, Friday for odd), so the
  // packet holds 30 independent comparisons, and B is Dag 1 in exactly half
  // of each place's pairs (seeded shuffle of 5 B-first + 5 A-first).
  const blindDays = days.filter((day) => (day.start_index % 2 === 0) === (day.time === TIMES[0].key));
  const bFirst = new Set();
  for (const placeKey of Object.keys(PLACES)) {
    const placeDays = blindDays.filter((day) => day.place === placeKey).map((day) => day.pair).sort();
    for (let i = placeDays.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [placeDays[i], placeDays[j]] = [placeDays[j], placeDays[i]];
    }
    placeDays.slice(0, Math.floor(placeDays.length / 2)).forEach((pair) => bFirst.add(pair));
  }
  const ids = (result) => result.stops.map((stop) => stop.id);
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
      identical_stop_ids: ids(left).join("|") === ids(right).join("|"),
      b_deterministic: ids(right).join("|") === ids(B2.get(day.pair)).join("|") }, null, 1));
    if (!blindDays.includes(day)) continue;
    const flip = bFirst.has(day.pair);
    const [first, second] = flip ? [right, left] : [left, right];
    key[day.pair] = { dag1: flip ? "B" : "A", dag2: flip ? "A" : "B", identical: ids(left).join("|") === ids(right).join("|") };
    // Arrival is shown to the hour only: exact minutes leak which side picked
    // the nearest place first.
    const render = (title, result) => [`## ${title}`, "",
      ...(result.stops.length ? result.stops.map((stop, index) =>
        `${index + 1}. **${stop.name}** — ${typeLabel(stop.type)} — ankomst runt kl ${String(stop.estimated_arrival).slice(0, 2)} — ${hoursText(stop)}`)
        : ["(ingen dag kunde byggas)"]), ""].join("\n");
    const place = PLACES[day.place];
    fs.writeFileSync(path.join(blindDir, `${day.pair}.md`), [
      `# ${day.pair}: ${place.label}, ${day.time_label} (${day.date})`, "",
      `Start: ${day.start_km_from_centre} km från centrum. Ankomsttimmen är uppskattad (gång + ${RIG_STAY_MINUTES} min per stopp).`, "",
      render("Dag 1", first), render("Dag 2", second),
      "Vilken dag skulle du hellre gå? Vilka stopp hade du inte hittat själv?", "",
    ].join("\n"));
  }
  fs.writeFileSync(path.join(keyDir, "KEY.json"), JSON.stringify({ seed: SEED + 1, pairs: key,
    b_first: Object.values(key).filter((entry) => entry.dag1 === "B").length, of: Object.keys(key).length,
    note: "One time per start: 30 independent comparisons. Within a place, a side that repeats the same stop " +
      "across days is recognisable after a few files: give each rater one place at most, in random order." }, null, 1));

  const summary = { seed: SEED, a_sha: a.sha, b_sha: b.sha, walking: a.walking, stay_minutes_assumption: RIG_STAY_MINUTES,
    provenance: { A: a.provenance || null, B: b.provenance || null },
    blind: { pairs: Object.keys(key).length, b_first: Object.values(key).filter((entry) => entry.dag1 === "B").length },
    determinism: { b_runs_identical: days.filter((d) => ids(B.get(d.pair)).join("|") === ids(B2.get(d.pair)).join("|")).length, of: days.length },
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
      identical_stop_lists: placeDays.filter((day) => ids(A.get(day.pair)).join("|") === ids(B.get(day.pair)).join("|")).length,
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
    "**Omfattning.** Bara OSM-vägen: kartdata från extrakt på disk (Sverige, plus en sparad Overpass-hämtning per plats " +
      "för Kraków och Oaxaca). Overture, Wikidata, VisitSweden, platsresolvern, event och OSRM är avstängda; staging kan " +
      "komponera annorlunda eftersom de källorna slås ihop efter OSM-laddarens 25-postersnitt. Overpass pekar på en stängd " +
      "loopback-port. Gång = inbyggd uppskattning (ingen OSRM; ignorerar t.ex. broar över Göta älv, så km underskattas på båda sidor). " +
      "Väder = fast stubbe.", "",
    "**Kraków och Oaxaca mäts som om de vore täckta.** I produktion finns inget extrakt för Polen eller Mexiko: där " +
      "svarar live-Overpass med den begränsade planen, alltså exakt som main. Riggen visar vad helskivan gör där ett extrakt täcker.", "",
    `Determinism: B kördes två gånger i nya processer med tomma cachar — ${summary.determinism.b_runs_identical}/${summary.determinism.of} identiska dagar.`, "",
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
  lines.push(`Blindpaketet ligger i \`blind/\`: ${summary.blind.pairs} par, en tid per start (oberoende jämförelser), ` +
    `B som Dag 1 i exakt ${summary.blind.b_first}/${summary.blind.pairs} (hälften per plats), ankomst bara till timmen. ` +
    "Nyckeln ligger UTANFÖR paketet, i `blind-key/KEY.json`. Ge varje bedömare högst en plats: en sida som upprepar " +
    "samma stopp över dagar känns igen efter några filer. Varje par i detalj (alla 60): `pairs/pair-XX.json`.", "");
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
  if (command !== "run") throw new Error("usage: measure-local-first-ab.js run|side|capture-store ... (see the header)");
  const outDir = path.resolve(options.out);
  const store = path.resolve(options.store);
  fs.mkdirSync(path.join(outDir, "sides"), { recursive: true });
  const frozen = freeze({ here, store, mainstreamFile: path.resolve(options.mainstream),
    frozenDir: path.resolve(options.frozen || path.join(outDir, "..", "frozen")) });
  const a = spawnSide(here, path.resolve(options.a), store, path.join(outDir, "sides", "A.json"));
  const b = spawnSide(here, path.resolve(options.b), store, path.join(outDir, "sides", "B.json"));
  const b2 = spawnSide(here, path.resolve(options.b), store, path.join(outDir, "sides", "B-rerun.json"));
  const { TYPE_CATEGORY } = require(path.join(here, "server/place-candidates/day-capacity.js"));
  const summary = compare({ days: plannedDays(), a, b, b2, mainstream: frozen.mainstream, nameSites: frozen.nameSites,
    typeCategory: TYPE_CATEGORY, outDir });
  console.log(JSON.stringify({ determinism: summary.determinism, frozen: frozen.files }, null, 1));
  return undefined;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { plannedDays, hoursAt, inMainstream, inMainstreamV2 };
