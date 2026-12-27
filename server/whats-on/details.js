"use strict";

/**
 * The second round of a collection: the events' own pages.
 *
 * The lists have said what is on. This round opens the page behind each of the
 * soonest events and keeps what it says (own-page.js), so an hour, a street or
 * a "sold out" that no list printed is there, and so a day has been seen where
 * the event itself is described. Houses and addresses without a point are then
 * looked up in the open register, and what it lacks on the map, thirty to a
 * question.
 */

const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { categoryOf, isLowInterest, isUsable } = require("./categories");
const { isRefusedHost } = require("./page-fetcher");
const { addDays } = require("./raw-event");
const { readTitle } = require("./titles");
const { addressKey, isRoom } = require("./venues");

// The first round is waited for; the rest is read while the answer is in use. One
// site with two hundred events is asked for a page every other second.
const FIRST = { ms: 40_000, pages: 150, addresses: 60 };
const REST = { ms: 9 * 60_000, pages: 500, addresses: 240 };
// Only where the houses are, from the open register: it takes a while in a large
// city, so nobody waits for it, and it comes first behind the answer.
const PLACES = { ms: 60_000, pages: 0, addresses: 0 };
const HOSTS_AT_ONCE = 14;
const MAX_STORED = 1_500;
const DAY_MS = 24 * 60 * 60 * 1000;
// Close to its day an event is looked at again; far ahead it can wait.
const AGAIN_MS = { soon: 20 * 60 * 60 * 1000, later: 4 * DAY_MS, failed: 12 * 60 * 60 * 1000 };
const ADDRESSES_A_QUESTION = 30;
const ADDRESS_PAUSE_MS = 6_000;
const IN_ONE_QUESTION = 400;
const REGISTER_MS = 170_000;

const pageOf = (url) => url.split("#")[0];
const daysOf = (event) => event.dates || [event.starts_on];
const pathOf = (url) => new URL(url).pathname.replace(/\/+$/, "");
const printOf = (facts) => createHash("sha1").update(JSON.stringify(facts)).digest("hex").slice(0, 8);

/** The next day an event is held on, from a day on. */
function nextDay(event, from) {
  if (event.dates) return event.dates.find((date) => date >= from) || null;
  if (event.ends_on) return event.ends_on >= from ? (event.starts_on > from ? event.starts_on : from) : null;
  return event.starts_on >= from ? event.starts_on : null;
}

/**
 * The pages worth opening, the most useful first: what lacks an hour or a place,
 * on the days the traveller asked about, then the days after.
 */
function pagesToRead(city, { today, window, focus, now }) {
  const pages = new Map(); // url -> { url, titles, worth, day }
  for (const source of Object.values(city.sources)) {
    const lists = new Set([source.url, ...source.pages].map((url) => pageOf(url)));
    for (const event of source.events) {
      const url = pageOf(event.url);
      // A link back to the list, or to the front page, has nothing more to say.
      if (now - (city.closed?.[new URL(url).host] || 0) < AGAIN_MS.failed) continue;
      if (lists.has(url) || !pathOf(url) || isRefusedHost(url) || !isUsable(event)) continue;
      const day = nextDay(event, focus.from > today ? focus.from : today);
      if (!day || day > window.to) continue;
      const known = city.pages?.[url];
      const soon = day <= addDays(today, 2);
      // A list without a year is only half a date: its page is read before others.
      const isGuess = Boolean(event.year_inferred);
      if (known && !(isGuess && known.facts && !known.facts.over) && now - known.at < (known.facts ? (soon ? AGAIN_MS.soon : AGAIN_MS.later) : AGAIN_MS.failed)) continue;
      const category = categoryOf({ ...event, running: Boolean(event.ends_on) }, source.shows);
      const asked = daysOf(event).some((date) => date >= focus.from && date <= focus.to) || (event.ends_on && event.starts_on <= focus.to && event.ends_on >= focus.from);
      const clocked = event.time || event.ends_on;
      const worth = (asked ? 6 : 0) + (clocked ? 0 : 5) + (isGuess ? 5 : 0) + (event.lat === null ? 2 : 0) + (category === "other" ? 0 : 2) + (event.ends_on ? 0 : 1) - (isLowInterest(event) ? 8 : 0) - Math.min(6, Math.max(0, (Date.parse(day) - Date.parse(focus.from)) / DAY_MS) / 2);
      const page = pages.get(url) || { url, titles: new Set(), worth: -Infinity };
      page.titles.add(readTitle(event.title).title);
      page.worth = Math.max(page.worth, worth);
      pages.set(url, page);
    }
  }
  return [...pages.values()].sort((a, b) => b.worth - a.worth);
}

function createDetails({ get, readOwnPage, addressMap, register = null, now, log, pause = delay }) {
  return async function details({ city, venues, window, today, focus, onChange, round = FIRST, stop = null }) {
    const limit = AbortSignal.timeout(round.ms);
    const signal = stop ? AbortSignal.any([limit, stop]) : limit;
    city.pages ||= {};
    const wanted = pagesToRead(city, { today, window, focus, now: now() });
    const byHost = new Map();
    for (const page of wanted.slice(0, round.pages * 2)) {
      const { host } = new URL(page.url);
      if (!byHost.has(host)) byHost.set(host, []);
      byHost.get(host).push(page);
    }
    let read = 0, savedAt = now();
    const seen = new Map(); // host -> what its pages said, to know a page that is the same for all

    async function readOne(host, page) {
      read += 1;
      const reply = await get(page.url, { signal });
      if (signal.aborted) return true;
      if (reply.status !== "ok") {
        city.pages[page.url] = { at: now(), facts: null, why: reply.reason || reply.status };
        // A host that closes one page closes them all, for today.
        if (reply.status !== "blocked" && reply.reason !== "robots_unavailable") return true;
        city.closed = { ...city.closed, [host]: now() };
        return false;
      }
      if (!/html/i.test(reply.contentType || "html")) { city.pages[page.url] = { at: now(), facts: null }; return true; }
      const facts = await readOwnPage({ url: reply.url, body: reply.body, language: city.language, timezone: city.timezone, today, titles: [...page.titles] });
      const print = printOf([facts.names, facts.days]);
      const twin = seen.get(host)?.get(print);
      seen.set(host, (seen.get(host) || new Map()).set(print, page.url));
      // Two addresses with one content: the site sends them all to one page.
      city.pages[page.url] = { at: now(), facts: twin && !facts.shown.length ? null : facts };
      city.revision += 1;
      if (now() - savedAt > 10_000) { savedAt = now(); onChange(); }
      return true;
    }

    const hosts = [...byHost.values()].sort((a, b) => b[0].worth - a[0].worth);
    await Promise.all(Array.from({ length: HOSTS_AT_ONCE }, async () => {
      for (let pages; (pages = hosts.shift());) {
        const { host } = new URL(pages[0].url);
        for (const page of pages) {
          if (signal.aborted || read >= round.pages) return;
          let open = true;
          try { open = await readOne(host, page); } catch (error) { log?.(`whats-on: ${page.url} could not be read: ${error.message}`); city.pages[page.url] = { at: now(), facts: null }; }
          if (!open) break;
        }
      }
    }));
    onChange();
    if (!register || round !== FIRST) await findAddresses({ city, venues, from: focus.from > today ? focus.from : today, most: round.addresses, stop }).catch((error) => log?.(`whats-on: addresses failed: ${error.message}`));
    prune(city);
    return { read, left: wanted.length - read };
  };

  // Streets and numbers the lists or the pages gave, asked of the map at once.
  async function findAddresses({ city, venues, from, most, stop }) {
    const wanted = new Map();
    // The soonest days first.
    const events = Object.values(city.sources).flatMap((source) => source.events).map((event) => ({ event, day: nextDay(event, from) })).filter(({ day }) => day).sort((a, b) => a.day.localeCompare(b.day));
    for (const { event } of events) {
      if (event.lat !== null) continue;
      const facts = city.pages[pageOf(event.url)]?.facts;
      for (const text of [event.address, facts?.address, ...(facts?.listed || []).map((other) => other.address), facts?.place, event.venue]) {
        const key = addressKey(text);
        if (key && !venues.addressKnown(key.id)) wanted.set(key.id, key);
      }
      // Asked for by its name too, unless its street already says where it is.
      const house = event.venue && !venues.addressPoint(event.address) && !wanted.has(addressKey(event.address)?.id) ? venues.nameToAsk(event.venue) : null;
      if (house) wanted.set(house.id, house);
    }
    const fresh = [...wanted.values()].filter(({ id }) => !venues.notInRegister(id)).slice(0, IN_ONE_QUESTION);
    if (register && fresh.length) {
      const limit = AbortSignal.timeout(REGISTER_MS);
      const found = await register.places({ point: city, rows: fresh }, stop ? AbortSignal.any([limit, stop]) : limit).catch((error) => { log?.(`whats-on: register: ${error.message}`); return null; });
      if (found) venues.learnAddresses(fresh, found, { last: false });
    }
    const rows = addressMap ? [...wanted.values()].filter(({ id }) => !venues.addressKnown(id)).slice(0, most) : [];
    // A free service that many share: a few questions, well apart, and no more
    // when it says it is busy. What was not asked is asked with the next pages.
    for (let at = 0; at < rows.length; at += ADDRESSES_A_QUESTION) {
      if (at) await pause(ADDRESS_PAUSE_MS);
      if (stop?.aborted) break;
      const asked = rows.slice(at, at + ADDRESSES_A_QUESTION);
      const found = await addressMap({ point: city, rows: asked }, AbortSignal.timeout(30_000)).catch((error) => { log?.(`whats-on: addresses: ${error.message}`); return null; });
      if (!found) break;
      venues.learnAddresses(asked, found);
      city.revision += 1;
    }
    // One list gives the cinema's street, another only its name.
    for (const source of Object.values(city.sources)) for (const event of source.events) {
      const point = event.venue && event.address ? venues.addressPoint(event.address) : null;
      if (point && !isRoom(event.venue)) venues.learnVenue(event.venue, point);
    }
    city.revision += 1;
  }

  function prune(city) {
    const used = new Set(Object.values(city.sources).flatMap((source) => source.events.map((event) => pageOf(event.url))));
    const rows = Object.entries(city.pages).filter(([url]) => used.has(url)).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_STORED);
    city.pages = Object.fromEntries(rows);
    city.closed = Object.fromEntries(Object.entries(city.closed || {}).filter(([, at]) => now() - at < AGAIN_MS.failed));
  }
}

module.exports = { PLACES, REST, createDetails, pageOf, pagesToRead };
