"use strict";

/**
 * One collection for one city and one span of dates.
 *
 * Feeds and web pages are read side by side. Each source is
 * laid into the city as soon as it is read, so answers grow while this runs. A
 * source that fails keeps what it gave before.
 */

const { feedsFor, readFeed } = require("./feeds");
const { countryAround } = require("./large-towns");
const { directoryCalendars, hostOf } = require("./sources");
const { isRefusedHost } = require("./page-fetcher");
const { addReading, sourceRow, touches } = require("./city-store");
const { addDays } = require("./raw-event");
const { addressKey } = require("./venues");

const COLLECTION_MS = 90_000;
const UNANSWERED_MS = 9 * 60_000;
const MAX_PAGES = 40;
const PAGES_AT_ONCE = 6;
const SAVE_EVERY_MS = 10_000;
const FRESH_MS = 12 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EMPTY_LIMIT = 3;
// Several tries within the same hours count as one.
const EMPTY_COUNT_MS = 6 * 60 * 60 * 1000;
// A site that did not answer says nothing about what is on: it is asked again soon.
const isPassing = ({ status, reason }) => status === "failed" && /^(?:timeout|unreachable|http_5\d\d)$/.test(reason || "");
const MAX_REMEMBERED_PAGES = 4;
// A site that turned out to be another town's is not asked again for a while.
const ELSEWHERE_MS = 60 * 24 * 60 * 60 * 1000;

// How soon a page is read, and how many further pages of the same calendar.
const TURN = { directory: { order: 0, hops: 8 }, tourism: { order: 1, hops: 3 }, place: { order: 1, hops: 3 }, venue: { order: 2, hops: 2 } };

const resting = (source, now) => source.rest_until !== null && source.rest_until > now;
const readLately = (source, { from, to }, now) => Boolean(source.last) && ["ok", "empty"].includes(source.status) &&
  source.last.from <= from && source.last.to >= to && now - source.last.at < FRESH_MS;

function pageSource(city, kind, { url, label, shows, at, wide = false }) {
  return sourceRow(city, { shows, at, wide, key: `${kind}:${hostOf(url)}${kind === "directory" ? new URL(url).pathname : ""}`, label, kind, host: hostOf(url), url });
}

/**
 * The page to read after this one: the same calendar for the days still
 * missing when the page shows how, else its own next page.
 */
async function furtherPage({ reply, result, window, datedUrl }) {
  const inWindow = result.events.filter((event) => touches(event, window.from, window.to));
  const reached = inWindow.filter((event) => !event.ends_on).map((event) => event.dates?.at(-1) || event.starts_on).sort().at(-1) || null;
  if (reached && reached >= window.to) return null;
  const ask = async (from, to) => {
    const url = await datedUrl({ url: reply.url, body: reply.body, from, to });
    return url && url !== reply.url ? url : null;
  };
  const missing = reached ? addDays(reached, 1) : window.from;
  return await ask(missing, window.to) || await ask(missing, missing) || result.next;
}

// A ticket seller that lacks a house's place puts it in the middle of the
// postcode: two and twenty theatres of Broadway on one corner. Three streets on
// one spot is no place, and the address says it better.
function withoutSharedPoints(events) {
  const streets = new Map();
  for (const { lat, lng, venue, address } of events) {
    const street = lat !== null && venue && addressKey(address);
    if (street) streets.set(`${lat} ${lng}`, (streets.get(`${lat} ${lng}`) || new Set()).add(street.id));
  }
  return events.map((event) => (streets.get(`${event.lat} ${event.lng}`)?.size >= 3 ? { ...event, lat: null, lng: null } : event));
}

function createCollector({ get, readPage, datedUrl, wikidata, venueMap, directory, keys, now, log }) {
  return async function collect({ city, venues, window, today, placeRef, onChange, most = MAX_PAGES, stop = null }) {
    const limit = AbortSignal.timeout(COLLECTION_MS), signal = stop ? AbortSignal.any([limit, stop]) : limit;
    const point = { lat: city.lat, lng: city.lng };
    const touched = new Set();
    const since = now();
    let savedAt = since;
    let unfinished = false; // something needs another collection to be read whole

    function learn(events) {
      for (const event of events) if (event.lat !== null) venues.learnVenue(event.venue, event);
    }
    function lay(source, listed, { complete = false, calendar = null } = {}) {
      const events = withoutSharedPoints(listed);
      addReading(city, source, events, { now: now(), window, complete, page: calendar && { calendar, since } });
      learn(events);
      if (now() - savedAt >= SAVE_EVERY_MS) { savedAt = now(); onChange(); }
    }
    function finish(source, status, reason = null) {
      touched.add(source);
      Object.assign(source, { status, reason, last: { from: window.from, to: window.to, at: now() } });
      if (status === "ok") Object.assign(source, { empties: 0, rest_until: null });
      city.revision += 1;
    }

    // ---- Open feeds
    async function collectFeed(feed) {
      const source = sourceRow(city, { key: `feed:${feed.id}`, label: feed.label, kind: feed.kind || "feed", host: hostOf(feed.home), url: feed.home, wide: feed.wide === true });
      if (resting(source, now()) || readLately(source, window, now())) return;
      const reading = await readFeed(feed, { point, ...window, today, timezone: city.timezone, names: city.names }, {
        get, signal, memory: source.memory, onPage: (events) => lay(source, events),
      });
      lay(source, reading.events, { complete: reading.complete });
      finish(source, reading.status, reading.reason);
      if (reading.more) { source.last.at = 0; unfinished = true; }
    }

    // ---- Web pages
    const jobs = [];
    const asked = new Set();
    const open = new Map(); // source -> what is left of it, and how it went
    const waiting = []; // workers with nothing to do
    let pages = 0;
    let expecting = 1; // lists of further pages still on their way

    function wake() { while (waiting.length) waiting.pop()(); }
    signal.addEventListener("abort", wake, { once: true });
    function enqueue(source, job) {
      if (!job.url || asked.has(job.url) || isRefusedHost(job.url)) return false;
      asked.add(job.url);
      const state = open.get(source) || { left: 0, found: 0, failure: null };
      state.left += 1;
      open.set(source, state);
      jobs.push({ source, ...job });
      jobs.sort((a, b) => a.order - b.order);
      wake();
      return true;
    }

    // Pages that gave events before are read at once; otherwise the site's
    // start page shows the way to its calendar.
    function begin(source, order = TURN[source.kind].order) {
      if (source.kind !== "directory" && known.has(source.host)) return;
      if (open.has(source) || resting(source, now()) || readLately(source, window, now())) return;
      const { hops } = TURN[source.kind];
      const good = source.pages.filter((url) => enqueue(source, { url, role: "calendar", hops, order, remembered: true }));
      // Read before anyone asked where the site says it is.
      if (good.length && source.kind === "venue" && !source.here) enqueue(source, { url: source.url, role: "address", hops: 0, order: order - 0.1 });
      if (!good.length) enqueue(source, { url: source.url, role: source.kind === "directory" ? "calendar" : "home", hops, order });
    }

    async function readOne(job) {
      // The pages that follow belong to the calendar they were reached from:
      // their own addresses change with the day.
      const { source, order, calendar = job.url } = job;
      const state = open.get(source);
      const reply = await get(job.url, { signal });
      if (reply.status !== "ok") {
        state.failure = reply;
        if (job.remembered) forget(job);
        return;
      }
      // The map and Wikidata keep the address of a house that has moved, closed
      // or lent its name: its own first page says which town it is in.
      const asksWhere = source.kind === "venue" && !source.here && ["home", "address"].includes(job.role);
      const result = await readPage({
        url: reply.url, body: reply.body, contentType: reply.contentType, language: city.language, timezone: city.timezone, today,
        ...(asksWhere ? { city: { ...point, names: city.names } } : {}),
      });
      if (result.elsewhere) {
        Object.assign(source, { events: [], pages: [], rest_until: now() + ELSEWHERE_MS });
        Object.assign(state, { found: 0, failure: { status: "elsewhere", reason: result.elsewhere } });
        city.revision += 1;
        return;
      }
      if (asksWhere) source.here = true;
      if (job.role === "address" || resting(source, now())) return;
      if (result.events.length) {
        state.found += result.events.length;
        lay(source, result.events, { calendar });
        if (!job.dated) source.pages = [...new Set([job.url, ...source.pages])].slice(0, MAX_REMEMBERED_PAGES);
      } else if (job.remembered) forget(job);

      const feed = result.feeds[0] && (await datedUrl({ url: result.feeds[0], body: "", ...window }) || result.feeds[0]);
      const follow = (url, more) => enqueue(source, { url, role: "calendar", hops: job.hops, order: order + 0.1, ...more });
      if (job.role === "home") {
        // A second link is tried only when the likeliest gave nothing.
        const [first, second] = result.calendars;
        if (!(feed && follow(feed, { dated: true, instead: first, calendar: result.feeds[0] }))) follow(first, { instead: second });
      } else if (result.events.length && job.hops > 0) {
        // Every source's first page goes before anyone's next one, but a
        // checked calendar is read on before houses never tried.
        follow(await furtherPage({ reply, result, window, datedUrl }), { hops: job.hops - 1, dated: true, calendar, order: order + (source.kind === "directory" ? 0.2 : 1) });
      } else if (!result.events.length && !job.dated) {
        if (feed) follow(feed, { hops: 0, dated: true, calendar: result.feeds[0] });
        else if (!job.deeper) follow(result.calendars[0], { deeper: true });
      }
      if (!result.events.length && job.instead) follow(job.instead, {});
    }

    function forget({ source, url }) {
      source.pages = source.pages.filter((page) => page !== url);
      // The site may have moved its calendar: look for it from the start page.
      if (!source.pages.length) enqueue(source, { url: source.url, role: source.kind === "directory" ? "calendar" : "home", hops: TURN[source.kind].hops, order: TURN[source.kind].order });
    }

    function settle(source) {
      const state = open.get(source);
      state.left -= 1;
      if (state.left > 0) return;
      finish(source, state.found ? "ok" : state.failure?.status || "empty", state.found ? null : state.failure?.reason);
    }

    async function work() {
      while (!signal.aborted && pages < most) {
        const job = jobs.shift();
        if (!job) {
          if (!expecting) return;
          await new Promise((resolve) => waiting.push(resolve));
          continue;
        }
        pages += 1;
        expecting += 1; // this page may lead to others
        try { await readOne(job); } catch (error) {
          open.get(job.source).failure = { status: "failed", reason: "unreadable" };
          log?.(`whats-on: ${job.url} could not be read: ${error.message}`);
        }
        settle(job.source);
        expecting -= 1;
        if (!expecting) wake();
      }
      wake();
    }

    // ---- The places Wikidata knows
    // Asked once a week; one that does not answer leaves the city unfinished
    // and is asked again in the next collection. Each answer is used as soon as
    // it is there, and none is waited for longer than the collection lasts.
    const over = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    over.catch(() => {});
    async function weekly(name, load, { needed = true } = {}) {
      const known = city.seeds[name];
      if (known && now() - known.at < WEEK_MS) return known.rows;
      // The passes that follow one another behind an answer do not each wait
      // for a service that has just not answered.
      if (now() - (city.unanswered?.[name] || 0) < UNANSWERED_MS) { unfinished ||= needed; return known?.rows || null; }
      try {
        const rows = await Promise.race([load(), over]);
        city.seeds[name] = { at: now(), rows };
        return rows;
      } catch (error) {
        unfinished ||= needed;
        if (!stop?.aborted) city.unanswered = { ...city.unanswered, [name]: now() };
        log?.(`whats-on: ${name} failed: ${error.message}`);
        return known?.rows || null;
      }
    }

    async function findPlace() {
      const found = await weekly("place", async () => {
        const { towns, place } = await wikidata.towns({ point, name: city.name, placeRef, language: city.language }, signal);
        for (const town of towns) for (const name of town.names) venues.learnTown(name, town);
        return place && { site: place.website, tourism: place.tourism, population: place.population, names: place.names };
      });
      if (!found) return;
      Object.assign(city, { population: found.population, names: [...new Set([city.name, ...found.names].filter(Boolean))].slice(0, 6) });
      city.revision += 1;
      if (found.tourism) begin(pageSource(city, "tourism", { url: found.tourism, label: hostOf(found.tourism) }));
      if (found.site) begin(pageSource(city, "place", { url: found.site, label: hostOf(found.site) }));
    }

    async function findOffices() {
      for (const office of (await weekly("offices", () => wikidata.offices(point, signal)) || []).slice(0, 2)) begin(pageSource(city, "tourism", office));
    }

    const registered = () => city.seeds.houses?.rows || [];
    async function findVenues() {
      // What the register knows (index.js) comes after what Wikidata does.
      const houses = await weekly("venues", () => wikidata.venues(point, signal)) || [];
      // A house Wikidata calls a theatre and the register a cinema shows films.
      const films = new Set(registered().filter(({ shows }) => shows === "film").map(({ url }) => hostOf(url)));
      for (const [at, found] of [...houses, ...registered()].entries()) {
        const house = films.has(hostOf(found.url)) ? { ...found, shows: "film" } : found;
        const row = city.sources[`venue:${hostOf(house.url)}`];
        // A house that gave events is read before one never tried, and one
        // there is no room for gets its turn in the next collection.
        const proven = row?.pages.length > 0;
        if (proven || pages + jobs.length < most) begin(pageSource(city, "venue", house), proven ? 1.5 : at < houses.length ? 2 : 2.05);
      }
    }

    // The map knows most houses, Wikidata those with names in more languages.
    async function findVenueNames() {
      const learnFrom = (name, load) => weekly(name, async () => {
        venues.learnVenues(await load());
        city.revision += 1;
        return true;
      }, { needed: false });
      await Promise.all([
        learnFrom("map", () => venueMap({ point, language: city.language }, signal)),
        learnFrom("names", () => wikidata.venueNames({ point, language: city.language }, signal)),
      ]);
    }

    // ---- All of it
    const attempt = (task) => task().catch((error) => log?.(`whats-on: a source failed: ${error.message}`));
    const feeds = feedsFor({ point, timezone: city.timezone, keys });
    // A site is read one way only: its open feed, else its checked calendar,
    // else what its start page leads to.
    const known = new Set(feeds.map((feed) => hostOf(feed.home)));
    const calendars = directoryCalendars(directory, point, city.country || countryAround(point)).filter(({ url }) => !known.has(hostOf(url)));
    for (const { url } of calendars) known.add(hostOf(url));
    for (const calendar of calendars) {
      city.language ||= calendar.language;
      // Touring programmes can cover venues far outside the directory city.
      begin(pageSource(city, "directory", { url: calendar.url, label: calendar.label || hostOf(calendar.url),
        wide: calendar.wide === true, shows: calendar.shows }));
    }
    const sites = Promise.all([findPlace, findOffices, findVenues].map(attempt)).finally(() => { expecting -= 1; wake(); });
    await Promise.all([
      sites, attempt(findVenueNames),
      ...feeds.map((feed) => attempt(() => collectFeed(feed))),
      ...Array.from({ length: PAGES_AT_ONCE }, work),
    ]);
    // Pages there was no room for: their sources go on in the next collection.
    for (const { source } of jobs) {
      unfinished = true;
      if (open.get(source).found && !touched.has(source)) finish(source, "ok");
      if (source.last) source.last.at = 0;
    }

    const answered = [...touched].some((source) => ["ok", "empty"].includes(source.status));
    if (answered) {
      for (const source of touched) {
        if (["ok", "elsewhere"].includes(source.status)) continue;
        if (isPassing(source)) unfinished = true;
        if (source.emptied_at && now() - source.emptied_at < EMPTY_COUNT_MS) continue;
        source.empties += 1;
        source.emptied_at = now();
        if (source.empties >= EMPTY_LIMIT) Object.assign(source, { empties: 0, rest_until: now() + WEEK_MS });
      }
    }
    const more = unfinished || [...(city.seeds.venues?.rows || []), ...registered()].some(({ url }) => !isRefusedHost(url) && !known.has(hostOf(url)) && !city.sources[`venue:${hostOf(url)}`]?.last);
    const silent = !answered && [...touched].every(isPassing) ? touched.size : 0;
    return { answered, silent, more, pages };
  };
}

module.exports = { FRESH_MS, MAX_PAGES, createCollector, withoutSharedPoints };
