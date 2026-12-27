"use strict";

/**
 * One packed file per stored city: what each source gave, and which dates were
 * read.
 *
 * Requests within SHARE_KM use the same city. Files are written whole and
 * renamed into place, so a crash never leaves half a city behind. Without a
 * cache directory the cities live in memory only.
 */

const fs = require("node:fs");
const path = require("node:path");
const { gunzipSync, gzipSync } = require("node:zlib");
const { haversineKm } = require("../candidates/area-intelligence");
const { fold, isUsable } = require("./categories");
const { addDays } = require("./raw-event");

const SHARE_KM = 12;
const MAX_CITIES = 150;
const MAX_IN_MEMORY = 8;
const MAX_SOURCE_EVENTS = 1_500;
const MAX_CITY_EVENTS = 5_000;
const MAX_WINDOWS = 20;
const HORIZON_DAYS = 400;
const KEEP_UNSEEN_MS = 7 * 24 * 60 * 60 * 1000;
const VERSION = 1;

function writeWhole(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, gzipSync(JSON.stringify(value)));
    fs.renameSync(temporary, file);
    return true;
  } catch {
    try { fs.rmSync(temporary, { force: true }); } catch { /* nothing was written */ }
    return false; // a full disk costs the store, never the answer
  }
}

function readWhole(file) {
  try { return JSON.parse(gunzipSync(fs.readFileSync(file))); } catch { return null; }
}

// What venues.js knows of the same city; it goes when the city goes.
const venueFile = (dir, id) => path.join(dir, "whats-on", "venues", `${id}.json.gz`);

const lastDay = (event) => event.dates?.at(-1) || event.ends_on || event.starts_on;

// What makes two readings of one source the same listing. Past sessions fall
// away between readings, so a listing with sessions is not known by its first.
const listingKey = (event) => JSON.stringify([event.url, fold(event.title), fold(event.venue), event.time, event.dates ? null : event.starts_on]);

function touches(event, from, to) {
  return event.dates ? event.dates.some((date) => date >= from && date <= to) : event.starts_on <= to && (event.ends_on || event.starts_on) >= from;
}

function newCity({ lat, lng, name = null, country = null, timezone = null, language = null }) {
  return { version: VERSION, id: `${lat.toFixed(2)}_${lng.toFixed(2)}`, lat, lng, name, country, timezone, language, population: null, names: name ? [name] : [], seeds: {}, windows: [], sources: {}, updated_at: null, revision: 0 };
}

function sourceRow(city, { key, label, kind, host, url, wide = false, shows = null, at = null }) {
  const known = city.sources[key];
  if (known) return Object.assign(known, { label, kind, host, url, wide, shows, at: at || known.at || null });
  city.sources[key] = { key, label, kind, host, url, wide, shows, at, status: null, reason: null, empties: 0, rest_until: null, last: null, pages: [], memory: {}, events: [] };
  return city.sources[key];
}

const daysOf = (event) => event.dates || [event.starts_on];
const onDays = (event, days) => (days.length ? { ...event, starts_on: days[0], dates: days.length > 1 ? days : null } : null);

// Cancelled by its flag, or by the word its title begins with.
const isCalledOff = (event) => event.cancelled || (!isUsable({ title: event.title }) && isUsable({ title: `x ${event.title}` }));

// What is left of an older listing when these notices are taken out of it.
// "INSTÄLLT: Julkonsert" is the "Julkonsert" of that day, and so is whatever
// had the notice's own address, unless hours or houses differ.
function withoutCalledOff(event, notices) {
  if (!notices.length) return event;
  const title = fold(event.title);
  const own = notices.filter(({ said, alone, url, time, venue }) => (said === title || (alone && url === event.url) || (said.endsWith(title) && /^\P{L}*\p{L}+\P{L}+$/u.test(said.slice(0, -title.length)))) &&
    (!time || !event.time || time === event.time) && (!venue || !event.venue || fold(venue) === fold(event.venue)));
  if (!own.length) return event;
  if (event.ends_on) return own.some((notice) => notice.starts_on === event.starts_on && notice.ends_on === event.ends_on) ? null : event;
  const off = new Set(own.flatMap(daysOf));
  return onDays(event, daysOf(event).filter((date) => !off.has(date)));
}

/**
 * What is left of the listings a calendar page had before and has no longer:
 * listing -> its remaining days. A list shows the next events in order, so it
 * speaks for the days between its first event and its last; what is missing
 * from the last day may stand on a page not read this time. An event still
 * there under its own address, but on another day or hour, has moved.
 */
function unlisted(events, kept, { calendar, since }, { from, to }) {
  const next = (event) => daysOf(event).find((date) => date >= from) || event.starts_on;
  const shown = events.filter((event) => !event.ends_on).map(next).filter((date) => date >= from && date <= to);
  const [first, last] = [[...shown].sort()[0], shown.at(-1)];
  const own = (event) => `${event.url} ${fold(event.title)}`;
  const listed = new Set(events.map(own));
  const listedLast = new Set(events.filter((event) => daysOf(event).includes(last)).map(own));
  const left = new Map();
  for (const event of kept) {
    if (event.calendar !== calendar || event.seen >= since || event.ends_on) continue;
    const moved = listed.has(own(event));
    const isGone = (date) => (event.dates && moved) || (date < last ? date >= first || (date > from && moved) : date === last && listedLast.has(own(event)));
    const days = daysOf(event).filter((date) => !isGone(date));
    if (days.length < daysOf(event).length) left.set(event, days);
  }
  return left.size <= events.length ? left : new Map(); // a page much poorer than before proves nothing
}

/**
 * Lays a new reading over what the source gave before. Old listings stay until
 * they are over or unseen for a week, unless the reading, no poorer than the
 * last one, no longer has them: a complete one speaks for all its dates, a page
 * for the days it covers. page is { calendar, since }: the calendar the page
 * belongs to and when this collection began. What is called off goes at once.
 */
function addReading(city, source, events, { now, window = null, complete = false, page = null }) {
  const fresh = new Map(events.map((event) => [listingKey(event), { ...event, seen: now, ...(page && { calendar: page.calendar }) }]));
  const notices = events.filter(isCalledOff).map((event) => ({ ...event, said: fold(event.title), alone: events.filter(({ url }) => url === event.url).length === 1 }));
  const kept = source.events.filter((event) => !fresh.has(listingKey(event))).map((event) => withoutCalledOff(event, notices)).filter(Boolean);
  const inWindow = complete && window ? kept.filter((event) => touches(event, window.from, window.to)) : [];
  const gone = new Set(fresh.size >= inWindow.length / 2 ? inWindow : []);
  const left = page ? unlisted(events, kept, page, window) : new Map();
  source.events = [...fresh.values(), ...kept.filter((event) => !gone.has(event)).map((event) => (left.has(event) ? onDays(event, left.get(event)) : event)).filter(Boolean)];
  city.updated_at = new Date(now).toISOString();
  city.revision += 1;
}

// Drops what is over, too far ahead, not seen for a week, or beyond the bounds.
function tidy(city, { now, today }) {
  const horizon = addDays(today, HORIZON_DAYS);
  let room = MAX_CITY_EVENTS;
  for (const source of Object.values(city.sources)) {
    const current = source.events.filter((event) => lastDay(event) >= today && event.starts_on <= horizon && now - event.seen < KEEP_UNSEEN_MS);
    current.sort((a, b) => a.starts_on.localeCompare(b.starts_on));
    source.events = current.slice(0, Math.min(MAX_SOURCE_EVENTS, room));
    room -= source.events.length;
  }
  city.windows = city.windows.filter((window) => window.to >= today).slice(-MAX_WINDOWS);
}

function createCityStore({ dir = null, now = () => Date.now() } = {}) {
  const folder = dir && path.join(dir, "whats-on", "cities");
  const forgetVenues = (id) => fs.rmSync(venueFile(dir, id), { force: true });
  const memory = new Map(); // id -> city, least recently used first
  const centres = new Map(); // id -> point
  const fileOf = (id) => path.join(folder, `${id}.json.gz`);

  if (folder) {
    try {
      for (const name of fs.readdirSync(folder)) {
        const match = /^(-?\d+\.\d{2})_(-?\d+\.\d{2})\.json\.gz$/.exec(name);
        if (match) centres.set(`${match[1]}_${match[2]}`, { lat: Number(match[1]), lng: Number(match[2]) });
      }
      // Venues whose city was dropped by an earlier version, or by a crash.
      for (const name of fs.readdirSync(path.dirname(venueFile(dir, "")))) {
        const id = name.replace(/\.json\.gz$/, "");
        if (id !== name && !centres.has(id)) forgetVenues(id);
      }
    } catch { /* nothing stored yet */ }
  }

  function remember(city) {
    memory.delete(city.id);
    memory.set(city.id, city);
    centres.set(city.id, { lat: city.lat, lng: city.lng });
    const limit = folder ? MAX_IN_MEMORY : MAX_CITIES;
    while (memory.size > limit) {
      const oldest = memory.keys().next().value;
      memory.delete(oldest);
      if (!folder) centres.delete(oldest);
    }
    return city;
  }

  function load(id) {
    if (memory.has(id)) return remember(memory.get(id));
    const stored = folder && readWhole(fileOf(id));
    if (stored?.version === VERSION) return remember(stored);
    centres.delete(id);
    return null;
  }

  function find(point) {
    const nearest = [...centres].map(([id, centre]) => ({ id, km: haversineKm(centre, point) }))
      .filter(({ km }) => km <= SHARE_KM).sort((a, b) => a.km - b.km);
    for (const { id } of nearest) {
      const city = load(id);
      if (city) return city;
    }
    return null;
  }

  function dropOldest() {
    const files = fs.readdirSync(folder).filter((name) => name.endsWith(".json.gz"));
    if (files.length <= MAX_CITIES) return;
    files.map((name) => ({ name, at: fs.statSync(path.join(folder, name)).mtimeMs })).sort((a, b) => a.at - b.at)
      .slice(0, files.length - MAX_CITIES).forEach(({ name }) => {
        const id = name.replace(/\.json\.gz$/, "");
        fs.rmSync(path.join(folder, name), { force: true });
        forgetVenues(id);
        centres.delete(id);
      });
  }

  function save(city, today) {
    tidy(city, { now: now(), today });
    remember(city);
    if (!folder || !writeWhole(fileOf(city.id), city)) return;
    try { dropOldest(); } catch { /* tidied next time */ }
  }

  return { find, remember, save };
}

module.exports = { KEEP_UNSEEN_MS, SHARE_KM, addReading, createCityStore, lastDay, newCity, readWhole, sourceRow, touches, venueFile, writeWhole };
