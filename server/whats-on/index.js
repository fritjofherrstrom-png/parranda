"use strict";

/**
 * What's on: everything that happens around a point, for up to a fortnight.
 *
 * read() answers at once from the stored city. A city or a span of dates not
 * read before is collected in the background, and the answers in the meantime
 * carry what has been found so far (status "collecting"). A city older than
 * twelve hours is refreshed behind the answer it still gives.
 */

const fs = require("node:fs");
const path = require("node:path");
const { haversineKm } = require("../candidates/area-intelligence");
const { serverInstant } = require("../lib/clock");
const { parsePlaceRef } = require("../place-candidates/place-ref");
const { coordinateTimezone } = require("../pulse-sources/coordinate-timezone");
const { fetchPublicEventDocument } = require("../pulse-sources/public-event-document");
const { discoveryLocaleForCountryCode } = require("../pulse-sources/source-discovery-locales");
const { fold, isUsable } = require("./categories");
const { SHARE_KM, createCityStore, newCity, touches } = require("./city-store");
const { FRESH_MS, createCollector } = require("./collect");
const { mergeListings } = require("./merge");
const { createPageFetcher } = require("./page-fetcher");
const { createPageReader } = require("./page-reader");
const { DAY, addDays, daysBetween, localParts } = require("./raw-event");
const { createVenueMap, createWikidata } = require("./sources");
const { createVenueTable, isRoom, nameKey, townKeys } = require("./venues");

const CONTRACT = "whats_on_v1";
const MAX_DAYS = 14;
const MAX_ANSWER_EVENTS = 600;
const CITIES_AT_ONCE = 2;
const MAX_QUEUE = 8;
const AHEAD_DAYS = 14;
const RETRY_MS = 10 * 60 * 1000;
// What the first collection had no room for is read in a few more, on demand.
const MORE_MS = 10 * 60 * 1000;
const MAX_PASSES = 4;
const NEAR_KM = 25;
const NEAR_SMALL_PLACE_KM = 40;
const SMALL_PLACE = 20_000;
const SAME_TOWN_KM = 10;
const SAME_SPOT_KM = 0.3;
const PERMANENT_DAYS = 550;
const KEPT_ANSWERS = 32;
const DIRECTORY_FILE = path.join(__dirname, "..", "..", "config", "calendar-directory.json");

const ON = ["enabled", "1", "true", "on", "yes"];
const OFF = ["disabled", "0", "false", "off", "no"];
const setting = (env, name) => String(env?.[name] || "").trim();
const isEnabled = (env) => ON.includes(setting(env, "PARRANDA_AGNOSTIC_EVENTS").toLowerCase()) && !OFF.includes(setting(env, "PARRANDA_WHATS_ON").toLowerCase());

function readDirectory() {
  try { return JSON.parse(fs.readFileSync(DIRECTORY_FILE, "utf8")); } catch { return { places: [] }; }
}

// "2026-02-31" looks like a day but is none.
const isDay = (value) => typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && addDays(value, 0) === value;
const label = (value) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : null);

function readQuery(input) {
  const { lat, lng, from, to, country } = input || {};
  if (typeof lat !== "number" || typeof lng !== "number" || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return { error: "invalid_point" };
  if (!isDay(from) || !isDay(to) || from > to) return { error: "invalid_dates" };
  if (daysBetween(from, to) >= MAX_DAYS) return { error: "too_many_days" };
  return {
    // To a hundred metres: a map nudged a little is still the same question.
    point: { lat: Number(lat.toFixed(3)), lng: Number(lng.toFixed(3)) }, from, to, name: label(input.place)?.split(",")[0].trim() || null,
    placeRef: parsePlaceRef(input.place_ref)?.ref || null, country: /^[a-z]{2}$/i.test(country || "") ? country.toUpperCase() : null,
  };
}

function createWhatsOn({
  fetcher = fetchPublicEventDocument, clock = null, cacheDir = null, readPage, datedUrl, directory = readDirectory(),
  env = process.env, log = null, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  hostPauseMs,
} = {}) {
  const enabled = isEnabled(env);
  const now = () => serverInstant(clock).getTime();
  if (!readPage || !datedUrl) {
    const reader = createPageReader();
    readPage ||= reader.readPage;
    datedUrl ||= reader.datedUrl;
  }
  const store = createCityStore({ dir: cacheDir, now });
  const { get } = createPageFetcher({ fetcher, now, sleep, ...(hostPauseMs === undefined ? {} : { hostPauseMs }) });
  const collect = createCollector({ get, readPage, datedUrl, wikidata: createWikidata({ fetcher }), venueMap: createVenueMap({ fetcher }), directory, keys: { ticketmaster: setting(env, "PARRANDA_TICKETMASTER_KEY") }, now, log });
  const active = new Map(); // city id -> { city, venues, window, started }
  const queue = [];
  const answers = new Map();
  const tables = new Map(); // city id -> its venues, least recently used first
  let running = 0;

  const todayIn = (city) => localParts(now(), city.timezone || "UTC").day;

  function openCity(query) {
    const busy = [...active.values()].find(({ city }) => haversineKm(city, query.point) <= SHARE_KM);
    const city = busy?.city || store.find(query.point) || newCity({
      ...query.point, name: query.name, country: query.country, timezone: coordinateTimezone(query.point.lat, query.point.lng),
      language: discoveryLocaleForCountryCode(query.country)?.language_hints?.[0]?.split("-")[0] || null,
    });
    const venues = busy?.venues || tables.get(city.id) || createVenueTable({ dir: cacheDir, city });
    tables.delete(city.id);
    tables.set(city.id, venues);
    while (tables.size > KEPT_ANSWERS) tables.delete(tables.keys().next().value);
    return { city, venues };
  }

  // A fortnight from today serves nearly every question, so a question inside
  // it reads the whole of it. Days further ahead are read on their own.
  function windowFor({ from, to }, today) {
    const end = addDays(today, AHEAD_DAYS);
    return to <= end ? { from: today, to: end } : { from: from < today ? today : from, to };
  }
  const covering = (city, { from, to }) => city.windows.filter((window) => window.from <= from && window.to >= to).sort((a, b) => b.at - a.at)[0] || null;

  function startNext() {
    while (running < CITIES_AT_ONCE && queue.length) {
      const job = queue.shift();
      running += 1;
      run(job).catch((error) => log?.(`whats-on: a collection failed: ${error.message}`)).finally(() => {
        running -= 1;
        active.delete(job.city.id);
        startNext();
      });
    }
  }

  async function run({ city, venues, window, placeRef }) {
    const today = todayIn(city);
    const save = () => { store.save(city, today); venues.save(); };
    const before = covering(city, window);
    const passes = before && now() - before.at < FRESH_MS ? before.passes + 1 : 1;
    const { answered, more, pages } = await collect({ city, venues, window, today, placeRef, onChange: save });
    city.windows = [...city.windows.filter((old) => !(old.from >= window.from && old.to <= window.to)), { ...window, at: now(), ok: answered, passes, more: more && passes < MAX_PASSES }];
    if (answered) city.updated_at = new Date(now()).toISOString();
    city.revision += 1;
    save();
    const events = Object.values(city.sources).reduce((sum, source) => sum + source.events.length, 0);
    log?.(`whats-on: ${city.id} read, ${pages} pages, ${events} listings kept`);
  }

  // One collection per city at a time, however many ask. Returns the refusal
  // when the one who asks has had too many cities read already.
  function start({ city, venues, window, placeRef }, admit) {
    if (active.has(city.id) || queue.length >= MAX_QUEUE) return null;
    const verdict = admit?.(city.id);
    if (verdict && !verdict.allowed) return verdict;
    const job = { city, venues, window, placeRef };
    active.set(city.id, job);
    store.remember(city);
    queue.push(job);
    startNext();
    return null;
  }

  // ---- What the stored city says about the question

  // The world's large cities as the time zones name them, and the directory's.
  const zoneCities = new Map(Intl.supportedValuesOf("timeZone").filter((zone) => zone.split("/").length === 2).map((zone) => [nameKey(zone.split("/")[1]), zone]));
  const directoryCities = Map.groupBy(directory.places, ({ name }) => nameKey(name));

  /**
   * Where a stated town is: { here } for the city itself, also as "København K",
   * { point } for another town that is known, { far } for a large city
   * elsewhere, or null when nothing is known of it.
   */
  function townNamed(name, { city, own, venues }) {
    const keys = townKeys(name);
    if (keys.some((key) => own.some((word) => key === word || key.startsWith(`${word} `)))) return { here: true, point: city };
    const point = venues.townPoint(name);
    if (point) return { point };
    for (const key of keys) {
      const places = directoryCities.get(key);
      const near = places?.find((place) => haversineKm(place, city) <= NEAR_SMALL_PLACE_KM);
      if (near) return { point: near };
      if (places || (zoneCities.has(key) && zoneCities.get(key) !== city.timezone)) return { far: true };
    }
    return null;
  }

  // The town a listing states: in its own field, or after its venue the way a
  // gallery with houses in two countries writes it: "National Museum, Athens".
  function townOf(event, area) {
    if (event.city) return townNamed(event.city, area) || { here: isRoom(event.city) };
    return String(event.venue || "").split(",").slice(1).map((part) => townNamed(part.replace(/\d.*$/, ""), area)).find(Boolean) || { here: true };
  }

  // A house known by name only is the one meant when the listing is from here,
  // or is the house whose own calendar this is, or when it stands in the town
  // the listing states: every town in Sweden has a "Folkets Hus".
  function houseIn(town, event, source, { city, venues }) {
    const found = venues.venuePoint(event.venue);
    if (!found || town.here) return found;
    const own = venues.houseOf({}, source);
    if (own && haversineKm(own.point, found) <= SAME_SPOT_KM) return found;
    const away = town.point ? haversineKm(town.point, found) : Infinity;
    return away <= SAME_TOWN_KM && away <= Math.max(3, haversineKm(city, found)) ? found : null;
  }

  function within(event, source, area) {
    const town = event.lat === null ? townOf(event, area) : {};
    if (town.far) return null;
    const found = event.lat === null ? houseIn(town, event, source, area) : { lat: event.lat, lng: event.lng };
    const where = found || town.point;
    if (where && haversineKm(where, area.point) > area.km) return null;
    // A source that covers a whole country must say where its event is.
    if (!where && source.wide) return null;
    return { point: found };
  }

  function lastsTooLong(event) {
    return !event.dates && event.ends_on && daysBetween(event.starts_on, event.ends_on) > PERMANENT_DAYS;
  }

  function merged(city, venues, query) {
    const key = JSON.stringify([city.id, query.point, query.from, query.to]);
    const known = answers.get(key);
    if (known?.revision === city.revision) return known;
    const area = { city, venues, own: city.names.map(nameKey), point: query.point, km: (city.population || Infinity) < SMALL_PLACE ? NEAR_SMALL_PLACE_KM : NEAR_KM };
    const today = todayIn(city);
    const listings = [];
    const perSource = new Map();
    // "Blue Hall, BERLIN" is the Blue Hall to somebody in Berlin.
    const cityNames = new Set(city.names.map(fold));
    const withoutCity = (venue) => (cityNames.has(fold(venue?.match(/^.{3,},\s*([^,]+)$/)?.[1])) ? venue.replace(/\s*,[^,]+$/, "") : venue);
    for (const source of Object.values(city.sources)) {
      for (const listed of source.events) {
        const event = { ...listed, venue: withoutCity(listed.venue) };
        if (!touches(event, query.from, query.to) || (event.ends_on || event.dates?.at(-1) || event.starts_on) < today || lastsTooLong(event) || !isUsable(event)) continue;
        const house = event.lat === null ? venues.houseOf(event, source) : null;
        const place = within(house ? { ...event, ...house.point } : event, source, area);
        if (!place) continue;
        listings.push({ event: house ? { ...event, venue: house.venue } : event, source, point: place.point });
        perSource.set(source, (perSource.get(source) || 0) + 1);
      }
    }
    const events = mergeListings(listings, { from: query.from, to: query.to, origin: query.point, cityNames: city.names, language: city.language, today });
    const sources = Object.values(city.sources).filter((source) => source.status).map((source) => {
      const count = perSource.get(source) || 0;
      return { label: source.label, host: source.host, url: source.url, events: count, status: count ? "ok" : source.status === "ok" ? "empty" : source.status };
    }).sort((a, b) => b.events - a.events);
    const answer = { revision: city.revision, events, sources };
    answers.delete(key);
    answers.set(key, answer);
    while (answers.size > KEPT_ANSWERS) answers.delete(answers.keys().next().value);
    return answer;
  }

  /**
   * The answer to one question, or { error } when it cannot be read. admit is
   * asked before a city is read for the caller, with the city's id, and says
   * { allowed, retryAfterSec }.
   */
  async function read(input, { admit } = {}) {
    const query = readQuery(input);
    if (query.error) return query;
    const { from, to } = query;
    const empty = { contract: CONTRACT, status: "off", updated_at: null, from, to, events: [], total: 0, counts: {}, sources: [] };
    if (!enabled) return empty;
    const { city, venues } = openCity(query);
    const today = todayIn(city);
    // Days gone by, and days nobody has published yet, are not looked for.
    if (to < today || daysBetween(today, from) > 400) return { ...empty, status: "ready" };

    const span = { from: from < today ? today : from, to };
    const window = covering(city, span);
    const age = window ? now() - window.at : Infinity;
    if (!window || age > (window.ok ? (window.more ? MORE_MS : FRESH_MS) : RETRY_MS)) {
      const refusal = start({ city, venues, window: windowFor(query, today), placeRef: query.placeRef }, admit);
      // What was read before is still an answer; "collecting" would not be true.
      if (refusal && !window) return { error: "rate_limited", retry_after_seconds: refusal.retryAfterSec };
    }
    const { events, sources } = merged(city, venues, query);
    const counts = {};
    for (const { category } of events) counts[category] = (counts[category] || 0) + 1;
    return {
      contract: CONTRACT, status: window ? "ready" : "collecting", updated_at: city.updated_at, from, to,
      events: events.slice(0, MAX_ANSWER_EVENTS), total: events.length, counts, sources,
    };
  }

  return { enabled, read };
}

module.exports = { createWhatsOn };
