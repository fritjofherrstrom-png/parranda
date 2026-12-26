"use strict";

/**
 * The open register of places (Overture Maps), asked two things about a city:
 * which houses hold events and have a website of their own, and where some
 * houses and some streets with numbers are.
 *
 * It is a file anyone may read, not a service that counts questions, so one
 * question holds hundreds of names. The day planner reads the same file and
 * goes first: a question from here gives way and is asked again.
 */

const { setTimeout: delay } = require("node:timers/promises");
const { haversineKm } = require("../candidates/area-intelligence");
const { createOvertureAssetResolver } = require("../place-candidates/overture-stac-assets");
const { createDuckDbQueryRows, normalizeOvertureLicenses, resolveLatestOvertureRelease } = require("../place-candidates/overture-source");
const { isRefusedHost } = require("./page-fetcher");
const { publicUrl } = require("./raw-event");
const { nameKey } = require("./venues");

const HOUSES_KM = 6;
const PLACES_KM = 16;
const KM_PER_DEGREE = 110.574;
const MAX_ROWS = 600; // what one reply may hold
const MAX_ASKED = 400;
const SURE = 0.9;
const LIKELY = 0.5; // a small shop's row still says where its street door is
const SAME_SPOT_KM = 0.3;
const TRIES = 5;
const WAIT_MS = 15_000;

// Its words in the register, how many houses of it are worth a visit,
// and what such a house shows when a listing itself does not say.
const KINDS = [
  { words: ["music_venue", "jazz_and_blues_venue", "opera_and_ballet", "auditorium"], most: 26, shows: "music" },
  { words: ["theatre_venue", "theatrical_production", "comedy_club"], most: 26, shows: "stage" },
  { words: ["cultural_center", "performing_arts_venue"], most: 16, shows: null },
  { words: ["museum", "art_museum", "contemporary_art_museum", "modern_art_museum", "design_museum", "history_museum", "science_museum", "photography_museum"], most: 18, shows: null },
  { words: ["movie_theater"], most: 8, shows: "film" },
  { words: ["dance_club"], most: 8, shows: "nightlife" },
  { words: ["art_gallery"], most: 6, shows: null },
  { words: ["stadium_arena"], most: 3, shows: null },
];
const SHOWS = { opera_and_ballet: "stage", auditorium: null };
// A page there is about the house, not the house's own.
const NOT_ITS_OWN = /(?:^|\.)(?:wikipedia|wikimedia|linktr|linktree|tripadvisor|google|goo|foursquare|yelp|booking|airbnb|opentable|bit|untappd|ticketmaster|billetto|spotify|soundcloud|spoti|mixcloud|pinterest|snapchat|threads|whatsapp|wa|vimeo|patreon|gofundme|issuu|fb|bitly|wework)\.[a-z.]{2,6}$/;

const text = (value) => `'${String(value).replace(/'/g, "''")}'`;
// The same letters nameKey() leaves, written for the register.
const plainSql = (column) => `trim(regexp_replace(replace(replace(translate(strip_accents(lower(${column})), 'øłđı', 'oldi'), 'ß', 'ss'), 'æ', 'ae'), '[^\\p{L}\\p{N}]+', ' ', 'g'))`;

function windowSql({ lat, lng }, km) {
  const north = km / KM_PER_DEGREE, east = north / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const [west, right] = [lng - east, lng + east];
  const longitudes = west < -180 || right > 180 ? `(bbox.xmin >= ${(west < -180 ? west + 360 : west).toFixed(5)} OR bbox.xmin <= ${(right > 180 ? right - 360 : right).toFixed(5)})` : `bbox.xmin BETWEEN ${west.toFixed(5)} AND ${right.toFixed(5)}`;
  return { north, east, sql: `bbox.ymin BETWEEN ${(lat - north).toFixed(5)} AND ${(lat + north).toFixed(5)} AND ${longitudes}` };
}

// "Rua da Boavista" stands as "R. da Boavista" in many rows, and "Torstraße" as "Torstr.".
const SHORT = [[/^rua /, "r "], [/^avenida /, "av "], [/^calle /, "c "], [/strasse$/, "str"], [/ street$/, " st"], [/ avenue$/, " ave"], [/ road$/, " rd"], [/ boulevard$/, " blvd"], [/^boulevard /, "bd "], [/^west /, "w "], [/^east /, "e "]];
function doors({ streets, numbers }) {
  const named = [...new Set(streets.map(nameKey))].flatMap((street) => [street, ...SHORT.filter(([long]) => long.test(street)).map(([long, short]) => street.replace(long, short))]);
  return named.flatMap((street) => [...new Set(numbers.map(nameKey))].flatMap((number) => [`${street} ${number}`, `${number} ${street}`]));
}

// "dac.dk" is the Danish Architecture Center, "nikolajkunsthal.dk" Nikolaj Kunsthal.
function isNamedLike(name, host) {
  const site = host.split(".")[0].replace(/[^a-z0-9]/g, ""), words = nameKey(name).split(" ");
  return site.length > 2 && (words.join("").includes(site) || words.map((word) => word[0]).join("") === site);
}

/** The one spot these rows tell of, or null when they stand apart. */
function oneSpot(rows) {
  const best = rows.toSorted((a, b) => b.confidence - a.confidence)[0];
  if (!best) return null;
  const beside = rows.filter((row) => haversineKm(best, row) <= SAME_SPOT_KM);
  return beside.length >= rows.length * 0.6 ? { lat: best.lat, lng: best.lng } : null;
}

function createPlacesRegister({
  cacheDir = null, queryRows = createDuckDbQueryRows({ cacheDir }), releaseResolver = resolveLatestOvertureRelease,
  assetResolver = createOvertureAssetResolver({ fetcher: globalThis.fetch }), pause = delay,
} = {}) {
  async function ask({ point, km, columns, where, order, qualify = "" }, signal) {
    const window = windowSql(point, km);
    const release = await releaseResolver({ signal });
    if (!release) throw new Error("register_release_unknown");
    // The files are cut by area: the window may reach into a neighbouring one.
    const corners = [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]].map(([up, right]) => ({ lat: Math.max(-89, Math.min(89, point.lat + up * window.north * 0.7)), lng: ((point.lng + right * window.east * 0.7 + 540) % 360) - 180 }));
    const files = new Set();
    for (const corner of corners) for (const file of await assetResolver({ release, ...corner, radiusKm: 5, signal, deadlineMs: Date.now() + 15_000 })) files.add(file);
    if (!files.size) return [];
    const sql = `SELECT ${columns}, confidence, bbox.xmin AS lng, bbox.ymin AS lat, list_distinct(list_transform(sources, source -> source.license)) AS licenses
FROM read_parquet([${[...files].map(text).join(", ")}])
WHERE ${window.sql} AND (operating_status IS NULL OR lower(operating_status) NOT LIKE '%closed%') AND ${where}
${qualify}ORDER BY ${order} LIMIT ${MAX_ROWS}`;
    for (let turn = 1; ; turn += 1) {
      try {
        const rows = await queryRows(sql, { signal, background: true });
        return rows.map((row) => ({ ...row, lat: Number(row.lat), lng: Number(row.lng), confidence: Number(row.confidence) }))
          .filter((row) => Number.isFinite(row.lat) && Number.isFinite(row.lng) && normalizeOvertureLicenses(row.licenses).length);
      } catch (error) {
        if (turn === TRIES || signal?.aborted || !/overture_(?:busy|gave_way)/.test(error.message)) throw error;
        await pause(WAIT_MS, undefined, signal ? { signal } : {});
      }
    }
  }

  /** [{ url, label, shows, at }]: houses near a point with a website, the likeliest to publish a programme first. */
  async function houses(point, signal) {
    const words = KINDS.flatMap((kind) => kind.words);
    // Paris has more concert halls than one reply holds: the nearest of each kind.
    const kind = `CASE ${KINDS.map((own, at) => `WHEN taxonomy.primary IN (${own.words.map(text).join(", ")}) THEN ${at}`).join(" ")} END`;
    const near = `power(bbox.ymin - ${point.lat.toFixed(5)}, 2) + power((bbox.xmin - ${point.lng.toFixed(5)}) * ${Math.cos((point.lat * Math.PI) / 180).toFixed(4)}, 2)`;
    const rows = await ask({ point, km: HOUSES_KM, columns: "names.primary AS name, taxonomy.primary AS category, websites",
      where: `confidence >= ${SURE} AND len(websites) > 0 AND taxonomy.primary IN (${words.map(text).join(", ")})`,
      qualify: `QUALIFY row_number() OVER (PARTITION BY ${kind} ORDER BY ${near}) <= ${Math.floor(MAX_ROWS / KINDS.length)}\n`, order: near }, signal);
    const sites = Map.groupBy(rows.flatMap((row) => {
      const url = publicUrl((row.websites || []).find((site) => publicUrl(site)));
      const host = url && new URL(url).hostname.replace(/^www\./, "");
      return host && !isRefusedHost(url) && !NOT_ITS_OWN.test(host) ? [{ ...row, url, host }] : [];
    }), (row) => row.host);
    const picked = KINDS.map(({ words: own, most, shows }) => [...sites.values()].filter(([first]) => own.includes(first.category))
      .sort(([a], [b]) => haversineKm(point, a) - haversineKm(point, b)).slice(0, most)
      .map((all) => {
        // Of several names for one site, the one the site itself goes by.
        const row = all.find((other) => isNamedLike(other.name, other.host)) || all.toSorted((a, b) => b.confidence - a.confidence)[0];
        // One site for several houses says of none of them where its events are.
        const alone = all.every((other) => haversineKm(row, other) <= SAME_SPOT_KM);
        return { url: alone ? new URL("/", row.url).href : row.url, label: String(row.name).slice(0, 80), shows: alone ? (row.category in SHOWS ? SHOWS[row.category] : shows) : null, at: alone ? [row.lat, row.lng] : null };
      }));
    // One of each kind in turn.
    return Array.from({ length: Math.max(...picked.map((list) => list.length)) }, (_, at) => picked.map((list) => list[at]).filter(Boolean)).flat();
  }

  /**
   * Where some houses and some street doors are. Takes the rows the address map
   * takes and answers as it does, with one spot for each row that is known.
   */
  async function places({ point, rows }, signal) {
    const asked = rows.slice(0, MAX_ASKED), names = new Map(), streets = new Map();
    for (const row of asked) {
      if (row.name) names.set(nameKey(row.name), row);
      else for (const door of doors(row)) streets.set(door, [...(streets.get(door) || []), row]);
    }
    const is = (column, keys) => (keys.size ? `${plainSql(column)} IN (${[...keys.keys()].map(text).join(", ")})` : "false");
    const found = await ask({ point, km: PLACES_KM, columns: "names.primary AS name, addresses[1].freeform AS street, addresses[1].postcode AS postcode",
      where: `((confidence >= ${SURE} AND ${is("names.primary", names)}) OR (confidence >= ${LIKELY} AND ${is("addresses[1].freeform", streets)}))`, order: "confidence DESC" }, signal);
    const byName = Map.groupBy(found.filter((row) => row.confidence >= SURE), (row) => nameKey(row.name));
    const byDoor = Map.groupBy(found, (row) => nameKey(row.street || ""));
    return asked.flatMap((row) => {
      if (row.name) { const spot = oneSpot(byName.get(nameKey(row.name)) || []); return spot ? [{ name: row.name, ...spot }] : []; }
      const all = doors(row).flatMap((door) => byDoor.get(door) || []);
      const inPost = row.postcode ? all.filter(({ postcode }) => String(postcode || "").replace(/\s/g, "") === row.postcode) : [];
      const spot = oneSpot(inPost.length ? inPost : all);
      return spot ? [{ street: row.streets[0], number: row.numbers[0], postcode: row.postcode, ...spot }] : [];
    });
  }

  return { houses, places };
}

module.exports = { createPlacesRegister };
