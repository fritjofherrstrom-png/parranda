"use strict";

/**
 * What's on: everything that happens around a point, for up to a fortnight.
 *
 * read() answers at once from the stored city. A city or a span of dates not
 * read before is collected in the background, and the answers in the meantime
 * carry what has been found so far (status "collecting"). A city older than
 * twelve hours is refreshed behind the answer it still gives.
 */

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { haversineKm } = require("../candidates/area-intelligence");
const { serverInstant } = require("../lib/clock");
const { parsePlaceRef } = require("../place-candidates/place-ref");
const { coordinateTimezone } = require("../pulse-sources/coordinate-timezone");
const { fetchPublicEventDocument } = require("../pulse-sources/public-event-document");
const { discoveryLocaleForCountryCode } = require("../pulse-sources/source-discovery-locales");
const { categoryOf, fold, isUsable } = require("./categories");
const { SHARE_KM, createCityStore, newCity, touches } = require("./city-store");
const { FRESH_MS, createCollector } = require("./collect");
const { PLACES, REST, createDetails, pageOf } = require("./details");
const { countryAround, largeTown, otherCountry, statedInAddress } = require("./large-towns");
const { COMMON_IN_VENUES, mergeListings, withinDays } = require("./merge");
const { withOwnPage } = require("./own-page");
const { createPageFetcher } = require("./page-fetcher");
const { createPageReader } = require("./page-reader");
const { choiceId, chosenStop, planIdOf } = require("../planner/chosen-events");
const { DAY, addDays, daysBetween, localParts } = require("./raw-event");
const { createAddressMap, createMapService, createVenueMap, createWikidata, directoryCalendars } = require("./sources");
const { isAboutTheHouse, isEventName } = require("./page-events");
const { readAddress, readNames, readTitle, readVenue } = require("./titles");
const { createVenueTable, isRoom, nameKey, townKeys } = require("./venues");

const CONTRACT = "whats_on_v1";
const MAX_DAYS = 14;
const MAX_ANSWER_EVENTS = 1_000;
const CITIES_AT_ONCE = 2;
const MAX_QUEUE = 8;
const AHEAD_DAYS = 14;
const RETRY_MS = 10 * 60 * 1000;
// What the first collection had no room for is read in a few more, on demand.
const MORE_MS = 10 * 60 * 1000;
const BEHIND_AT_ONCE = 3;
const MAX_PASSES = 6;
// Read behind the answer, where nobody waits: more pages at a time.
const PAGES_BEHIND = 70;
const OUR_OWN_LINE = 4;
const SECOND_TRY_MS = 15_000;
const PROMOTER_HOUSES = 12;
const PROMOTER_A_DAY = 6;
const HOUSE_OF_TOWN = /^(?:musikhuset|kon[sc]erthuset|konserthus|konzerthaus|philharmonie|stadsteatern|stadthalle|kulturhuset)\s+(\p{Lu}[^,]+)$/iu;
const HOUSES_MS = 7 * 24 * 60 * 60 * 1000;
const REGISTER_MS = 170_000;
const NEAR_KM = 25;
// "Koh Phangan" and "Ko Pha-ngan", "Bantai" and "Ban Tai": other scripts are written in Latin letters in several ways.
const sameSpelling = (name) => nameKey(name).replace(/(?<![a-z])koh(?![a-z])/g, "ko").replace(/ /g, "");
// "Ban Sabaii Koh Phangan" and "Hangout Samui" name the island they are on.
const SHORTEST_NAME_IN_TEXT = 5;
function namesTown(text, names) {
  const said = ` ${nameKey(text)} `;
  return names.some((name) => {
    const words = nameKey(name).replace(/^koh? (?=\S{3})/, "").split(" ");
    return words.join("").length >= SHORTEST_NAME_IN_TEXT && new RegExp(` ${words.join(" ?")} `, "u").test(said);
  });
}
// "Nonthaburi · IMPACT Arena": a list for a whole country names the town first.
const TOWN_THEN_HOUSE = /^(\p{Lu}[^·]{1,40}?)\s+·\s+(\S.*)$/u;
const EAST_ASIA = new Set(["JP", "CN", "TW", "HK", "MO", "KR", "SG", "MY"]);
/** An abandoned address is soon a Japanese shop: a used telephone was "on" in Palermo. A film with both its names stays. */
const isInEastAsianScript = (text) => (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length * 2 > (text.match(/\p{L}/gu) || []).length;
/** A house has one address, or two; a page with this many is a list of other houses. */
const ADDRESSES_OF_A_LIST = 5;
const NEAR_SMALL_PLACE_KM = 40;
const TOWNS_OF_A_SELLER = 4;

const plainKey = (text) => nameKey(decodeURIComponent(text)).replace(/([aou])e/g, "$1").replace(/ /g, "");
const bareHost = (host) => String(host || "").replace(/^www\./, "");

/**
 * The map gives a roof terrace the site of an agenda for the whole town: it is
 * named for what it is. What it lists elsewhere still has to be found on the map.
 */
function asList(source) {
  if (source.kind !== "venue") return source;
  const at = new Set(source.events.filter(({ venue }) => venue).map(({ address }) => readAddress(address)).filter((address) => /\d/.test(address || "")).map(nameKey));
  return at.size < ADDRESSES_OF_A_LIST ? source : { ...source, kind: "directory", label: bareHost(source.host), shows: null };
}
const SMALL_PLACE = 20_000;
const SAME_TOWN_KM = 10;
const SAME_SPOT_KM = 0.3;
const STRAY_PIN_KM = 300;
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
  fetcher = fetchPublicEventDocument, clock = null, cacheDir = null, readPage, datedUrl, readOwnPage = null, directory = readDirectory(),
  env = process.env, log = null, register = null, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  hostPauseMs,
} = {}) {
  const enabled = isEnabled(env);
  const now = () => serverInstant(clock).getTime();
  // Tests that bring a reader of their own say themselves whether pages are opened.
  const ownPages = Boolean(readOwnPage) || !readPage;
  if (!readPage || !datedUrl || !readOwnPage) {
    const reader = createPageReader();
    readPage ||= reader.readPage;
    datedUrl ||= reader.datedUrl;
    readOwnPage ||= reader.readOwnPage;
  }
  const store = createCityStore({ dir: cacheDir, now });
  const { get } = createPageFetcher({ fetcher, now, sleep, ...(hostPauseMs === undefined ? {} : { hostPauseMs }) });
  const service = createMapService({ fetcher, now });
  const collect = createCollector({ get, readPage, datedUrl, wikidata: createWikidata({ fetcher }), venueMap: createVenueMap({ service }), directory, keys: { ticketmaster: setting(env, "PARRANDA_TICKETMASTER_KEY") }, now, log });
  const readDetails = ownPages ? createDetails({ get, readOwnPage, addressMap: createAddressMap({ service }), register, now, log }) : null;
  const active = new Map(); // city id -> { city, venues, window, started }
  const queue = [];
  const refining = new Map(); // city id -> the way to stop reading its events' own pages
  const behind = new Map(); // city id -> a city waiting for its turn to be read further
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
  const calendarsOf = (city) => { const urls = directoryCalendars(directory, city).map(({ url }) => url).sort().join(" "); return urls && createHash("sha1").update(urls).digest("hex").slice(0, 12); };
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

  async function run({ city, venues, window, placeRef, focus }) {
    const today = todayIn(city);
    const save = () => { store.save(city, today); venues.save(); };
    const before = covering(city, window);
    const passes = before && now() - before.at < FRESH_MS ? before.passes + 1 : 1;
    let { answered, silent, more, pages } = await collect({ city, venues, window, today, placeRef, onChange: save });
    // Every page of a city failing at once is our own line, not the city: a
    // moment later it is asked again, before anybody is told nothing is on.
    if (silent >= OUR_OWN_LINE) {
      await sleep(SECOND_TRY_MS);
      ({ answered, more, pages } = await collect({ city, venues, window, today, placeRef, onChange: save }));
    }
    save();
    const details = await readDetails?.({ city, venues, window, today, focus, onChange: save }).catch((error) => { log?.(`whats-on: the events' own pages failed: ${error.message}`); return null; });
    const unread = more || (details?.left > 0 && details.read > 0);
    city.windows = [...city.windows.filter((old) => !(old.from >= window.from && old.to <= window.to)), { ...window, at: now(), ok: answered, passes, more: unread && passes < MAX_PASSES }];
    if (answered) city.updated_at = new Date(now()).toISOString();
    city.calendars = calendarsOf(city);
    city.revision += 1;
    save();
    const events = Object.values(city.sources).reduce((sum, source) => sum + source.events.length, 0);
    log?.(`whats-on: ${city.id} read, ${pages} pages and ${details?.read || 0} events' own, ${events} listings kept`);
    if (register || (details?.left > 0 && details.read > 0)) {
      behind.delete(city.id);
      behind.set(city.id, { city, venues, window, today, focus, placeRef, onChange: save });
      while (behind.size > MAX_QUEUE * 2) behind.delete(behind.keys().next().value);
      goOnWithNext();
    }
  }

  // Cities asked for at the same time take turns; none is passed over.
  function goOnWithNext() {
    for (const [id, job] of behind) {
      if (refining.size >= BEHIND_AT_ONCE) return;
      if (refining.has(id)) continue;
      behind.delete(id);
      goOn(job);
    }
  }
  // The houses only the register knows, and the pages there was no time for,
  // read on behind the answer.
  function goOn(job) {
    const stop = new AbortController(), { id } = job.city;
    refining.set(id, stop);
    readOn(job, stop.signal)
      .catch((error) => log?.(`whats-on: ${id} could not go on: ${error.message}`))
      .finally(() => { if (refining.get(id) === stop) refining.delete(id); goOnWithNext(); });
  }
  async function readOn({ city, venues, window, today, focus, placeRef, onChange }, stop) {
    if (register) {
      await readDetails?.({ city, venues, window, today, focus, onChange, round: PLACES, stop }).catch((error) => log?.(`whats-on: places failed: ${error.message}`));
      onChange();
      if (!(now() - city.seeds.houses?.at < HOUSES_MS)) {
        const rows = await register.houses(city, AbortSignal.any([stop, AbortSignal.timeout(REGISTER_MS)])).catch((error) => { log?.(`whats-on: the register's houses failed: ${error.message}`); return null; });
        if (rows) city.seeds.houses = { at: now(), rows };
      }
      for (let passes = covering(city, window)?.passes || 1; passes < MAX_PASSES && !stop.aborted;) {
        const { more, pages } = await collect({ city, venues, window, today, placeRef, onChange, most: PAGES_BEHIND, stop });
        if (stop.aborted) return;
        passes += 1;
        city.windows = city.windows.map((old) => (old.from === window.from && old.to === window.to ? { ...old, at: now(), passes, more: more && passes < MAX_PASSES } : old));
        city.revision += 1;
        onChange();
        log?.(`whats-on: ${city.id} went on with ${pages} pages`);
        if (!more || !pages) break;
      }
    }
    if (stop.aborted || !readDetails) return;
    const { read, left } = await readDetails({ city, venues, window, today, focus, onChange, round: REST, stop });
    onChange();
    log?.(`whats-on: ${city.id} went on with ${read} events' own pages, ${left} left`);
  }

  // One collection per city at a time, however many ask. Returns the refusal
  // when the one who asks has had too many cities read already.
  function start({ city, venues, window, placeRef, focus }, admit) {
    if (active.has(city.id) || queue.length >= MAX_QUEUE) return null;
    const verdict = admit?.(city.id);
    if (verdict && !verdict.allowed) return verdict;
    const job = { city, venues, window, placeRef, focus };
    refining.get(city.id)?.abort();
    refining.delete(city.id);
    behind.delete(city.id);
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
  const countryOf = (city) => (city.country ||= countryAround(city));

  /**
   * Where a stated town is: { here } for the city itself, also as "København K",
   * { point } for another town that is known, { far } for a large city
   * elsewhere, or null when nothing is known of it.
   */
  function townNamed(name, { city, own, venues }) {
    const keys = townKeys(name);
    if (own.some((word) => sameSpelling(word) === sameSpelling(name))) return { here: true, point: city };
    if (keys.some((key) => own.some((word) => key === word || key.startsWith(`${word} `)))) return { here: true, point: city };
    const point = venues.townPoint(name);
    if (point) return { point };
    for (const key of keys) {
      const places = directoryCities.get(key);
      const near = places?.find((place) => haversineKm(place, city) <= NEAR_SMALL_PLACE_KM);
      if (near) return { point: near };
      if (places || (zoneCities.has(key) && zoneCities.get(key) !== city.timezone)) return { far: true };
      const large = largeTown(key, city);
      if (large) return haversineKm(large, city) <= NEAR_SMALL_PLACE_KM ? { point: large } : { far: true };
    }
    return null;
  }

  // The town a listing states: in its own field, or after its venue the way a
  // gallery with houses in two countries writes it: "National Museum, Athens".
  function townOf(event, area, source) {
    if (event.city) return townNamed(event.city, area) || { here: isRoom(event.city) };
    const stated = statedInAddress(event.address);
    if (stated) {
      if (stated.country !== countryOf(area.city)) return { far: true };
      // The nearest name first: an island is told before the province on the mainland.
      const town = stated.towns.map((name) => townNamed(name, area)).find(Boolean);
      // A festival on an island is often listed under the town its province is ruled from.
      if (town && !town.here && namesTown(event.title, area.own)) return { here: true, point: area.city };
      if (town) return town;
      // A town nobody here has heard of is not this one when the list covers a country.
      if (source?.wide) return { far: true };
    }
    // "Musikhuset Aarhus", on the page of a Copenhagen theatre that is on tour.
    const [house, ...after] = String(event.venue || "").split(/,|\s[-–]\s(?=\p{Lu}\p{L}+$)/u);
    const parts = [...after, house.match(HOUSE_OF_TOWN)?.[1] || ""];
    // "MUNCH Oslo, Norway" is on a Viennese gallery's list of what its artists do.
    if (parts.length > 1 && otherCountry(after.at(-1), countryOf(area.city)) && !parts.some((part) => townNamed(part, area)?.here)) return { far: true };
    return parts.map((part) => townNamed(part.replace(/\d.*$/, ""), area)).find(Boolean) || { here: true };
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
    const town = event.lat === null ? townOf(event, area, source) : {};
    if (town.far) return null;
    const found = event.lat === null ? houseIn(town, event, source, area) : { lat: event.lat, lng: event.lng };
    const where = found || town.point;
    if (where && haversineKm(where, area.point) > area.km) return null;
    // A source that covers a whole country must say where its event is.
    if (!where && source.wide && !namesTown(`${event.title} | ${event.venue || ""}`, area.own)) return null;
    return { point: found };
  }

  // A town's own list does not send anyone across the country: such a pin is the
  // example that came with the page's map.
  function withoutStrayPin(facts, source, area) {
    if (!facts?.spot || source.wide || haversineKm({ lat: facts.spot[0], lng: facts.spot[1] }, area.point) <= STRAY_PIN_KM) return facts;
    return { ...facts, spot: null };
  }

  function lastsTooLong(event) {
    return !event.dates && event.ends_on && daysBetween(event.starts_on, event.ends_on) > PERMANENT_DAYS;
  }

  /**
   * A party promoter found among the houses sells tables in eighty of them, and
   * would fill New Year's Eve alone. Its first few of each day stay.
   */
  function shared(events, houses) {
    const venuesOf = new Map(), given = new Map();
    for (const { link_host: host, venue } of events) if (houses.has(host)) venuesOf.set(host, (venuesOf.get(host) || new Set()).add(nameKey(venue || "")));
    return events.filter(({ link_host: host, days }) => {
      if (!(venuesOf.get(host)?.size >= PROMOTER_HOUSES)) return true;
      const slots = days.map((day) => `${host} ${day}`), free = slots.some((slot) => (given.get(slot) || 0) < PROMOTER_A_DAY);
      if (free) for (const slot of slots) given.set(slot, (given.get(slot) || 0) + 1);
      return free;
    });
  }

  /**
   * What is on between two days. A city's lists are laid together once, for all
   * the days read ahead, and each question gets its days of that: whether two
   * lists mean one event must not depend on the week somebody looks at, for the
   * day plan asks for a single day of what the page has shown for seven.
   */
  function merged(city, venues, query) {
    const today = todayIn(city), span = covering(city, query) || windowFor(query, today);
    const whole = mergedWithin(city, venues, { ...query, from: [span.from, query.from].sort()[0], to: [span.to, query.to].sort()[1] });
    const asked = `${query.from} ${query.to}`;
    if (!whole.asked.has(asked)) whole.asked.set(asked, cut(city, whole, query));
    return whole.asked.get(asked);
  }

  function cut(city, whole, query) {
    const events = whole.events.map((event) => withinDays(event, query.from, query.to)).filter(({ days }) => days.length)
      // What the day plan asks for it by, once it says where and when it is.
      .map((event) => ({ ...event, plan_id: event.lat !== null && (event.kind === "running" || event.time || event.times) ? planIdOf(event.id) : null }));
    const perSource = new Map();
    for (const { event, stored } of whole.read) if (touches(event, query.from, query.to)) perSource.set(stored, (perSource.get(stored) || 0) + 1);
    const sources = Object.values(city.sources).filter((source) => source.status).map((source) => {
      const count = perSource.get(source) || 0;
      return { label: source.label, host: source.host, url: source.url, events: count, status: count ? "ok" : source.status === "ok" ? "empty" : source.status };
    }).sort((a, b) => b.events - a.events);
    return { events, sources };
  }

  function mergedWithin(city, venues, query) {
    const key = JSON.stringify([city.id, query.point, query.from, query.to]);
    const known = answers.get(key);
    if (known?.revision === city.revision) return known;
    const area = { city, venues, own: city.names.map(nameKey), point: query.point, km: (city.population || Infinity) < SMALL_PLACE ? NEAR_SMALL_PLACE_KM : NEAR_KM };
    const today = todayIn(city);
    const listings = [], read = [];
    const isElsewhere = !EAST_ASIA.has(String(city.country || "").toUpperCase());
    // "Blue Hall, BERLIN" is the Blue Hall to somebody in Berlin.
    const cityNames = new Set(city.names.map(fold));
    // A club with houses in three towns writes only the town.
    const isTown = (venue) => cityNames.has(fold(venue));
    const withoutCity = (venue) => (isTown(venue) ? null : cityNames.has(fold(venue?.match(/^.{3,},\s*([^,]+)$/)?.[1])) ? venue.replace(/\s*,[^,]+$/, "") : venue);
    // Three theatres of one company list each other's plays: the one that has the page in its own list has the play.
    const ownPages = new Map(), listedBy = new Map();
    for (const stored of Object.values(city.sources)) if (stored.kind === "venue") for (const { url } of stored.events) {
      if (bareHost(new URL(url).hostname) === bareHost(stored.host)) ownPages.set(url, stored);
      listedBy.set(url, (listedBy.get(url) || new Set()).add(stored));
    }
    // The clubs of one owner share a site that is named for none of them, and a
    // page there is one club's only when its address says so.
    const wordsOf = ({ label }) => nameKey(label).split(" ").filter((word) => word.length > 3 && !isTown(word) && !COMMON_IN_VENUES.has(word)).map(plainKey);
    const ownerOf = ({ url }, stored) => {
      if (stored.kind !== "venue") return stored;
      const owner = ownPages.get(url) || stored, houses = [...(listedBy.get(url) || [])], at = new URL(url), names = wordsOf(owner);
      const others = houses.filter((house) => house !== owner);
      const isItsOwn = [at.hostname, ...others.map(({ label }) => label)].some((text) => names.some((word) => plainKey(text).includes(word)));
      if (!others.length || !names.length || isItsOwn || others.every(({ label }) => label === owner.label)) return owner;
      return houses.find((house) => { const words = wordsOf(house); return words.length && words.every((word) => plainKey(at.pathname).includes(word)); }) || null;
    };
    // Consult the current directory even for pages already in the city cache.
    const roomLists = new Map(directoryCalendars(directory, city).filter(c => c.rooms && !c.wide).map(c => [c.url, c]));
    const houseOf = (event, listed, stored) => {
      const owner = ownerOf(listed, stored);
      return owner && venues.houseOf(event, owner, roomLists.get(owner.url));
    };
    // A ticket shop with an office here sells the whole country's evenings.
    const factsOf = ({ url }) => city.pages?.[pageOf(url)]?.facts;
    const soldIn = new Map();
    const townsOf = (stored) => {
      if (!soldIn.has(stored)) soldIn.set(stored, new Set(stored.events.map((event) => event.city || factsOf(event)?.listed.find((other) => other.city)?.city).filter(Boolean).map(nameKey)));
      return soldIn.get(stored);
    };
    for (const stored of Object.values(city.sources)) {
      const source = asList(stored);
      const inTowns = source.events.some(({ venue }) => isTown(venue));
      for (const listed of source.events) {
        if (inTowns && !isTown(listed.venue) && townNamed(listed.venue, area)?.far) continue;
        if (!isEventName(listed.title) || isAboutTheHouse(listed.url) || (isElsewhere && isInEastAsianScript(listed.title))) continue;
        const said = readNames(listed.title, withoutCity(listed.venue));
        const printed = { ...listed, title: said.title, venue: said.venue, address: readAddress(listed.address) };
        const [, before, inside] = (!printed.city && TOWN_THEN_HOUSE.exec(listed.venue || "")) || [];
        if (before && townNamed(before, area)) Object.assign(printed, { city: before, venue: inside });
        else if (!printed.city && isTown(printed.venue)) Object.assign(printed, { city: printed.venue, venue: null });
        // "Theatermuseum" at the Theatermuseum, all year: the house, not what is on in it.
        if (listed.ends_on && !printed.time && nameKey(said.title) === nameKey(source.label)) continue;
        if (!touches(printed, query.from, query.to) || (printed.ends_on || printed.dates?.at(-1) || printed.starts_on) < today || lastsTooLong(printed)) continue;
        const page = city.pages?.[pageOf(listed.url)];
        const own = withOwnPage(printed, withoutStrayPin(page?.facts, source, area), { category: page?.facts ? categoryOf({ ...printed, running: Boolean(printed.ends_on) }, source.shows) : null });
        // What one page calls off is off in every list that still has it.
        const off = !own.event || listed.cancelled || ["moved", "called_off"].includes(said.state);
        const event = own.event || printed;
        if (event.venue !== printed.venue) event.venue = readVenue(event.venue);
        if (!isUsable(off ? { ...event, cancelled: false } : event) || !touches(event, query.from, query.to)) continue;
        // "Norrtullsgatan 12, Söderhamn" is no street in Stockholm.
        const stated = event.lat === null && event.city ? townNamed(event.city, area) : { here: true };
        if (!stated && stored.kind === "venue" && townsOf(stored).size >= TOWNS_OF_A_SELLER) continue;
        // A part of the city nobody has told us of is still here.
        const town = stated || { here: true };
        const inTown = (point) => (point && (town.here || (town.point && haversineKm(town.point, point) <= SAME_TOWN_KM)) ? point : null);
        const street = event.lat === null ? inTown(venues.addressPoint(event.address)) || inTown(venues.addressPoint(event.venue)) : null;
        const house = event.lat === null && !street ? houseOf(event, listed, stored) || venues.houseInTitle(event, stored) : null;
        const place = within(house ? { ...event, ...house.point } : street ? { ...event, ...street } : event, stored, area);
        if (!place) continue;
        listings.push({
          event: house ? { ...event, venue: house.venue, title: house.title || event.title } : event, assumed: Boolean(house), source, point: place.point, off, state: said.state || own.state,
          checked_at: own.checked ? page.at : null, names: page?.facts?.names || [], doubted: Boolean(own.missing) && source.host === new URL(listed.url).hostname,
        });
        if (!off) read.push({ event, stored });
      }
    }
    const houses = new Set(Object.values(city.sources).filter(({ kind }) => kind === "venue").map(({ host }) => bareHost(host)));
    const events = shared(mergeListings(listings, { from: query.from, to: query.to, origin: query.point, cityNames: city.names, language: city.language, today }), houses);
    const answer = { revision: city.revision, events, read, asked: new Map() };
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
    // A calendar added to the directory is read now, not when the city is due.
    const age = window && (city.calendars ?? "") === calendarsOf(city) ? now() - window.at : Infinity;
    if (!window || age > (window.ok ? (window.more ? MORE_MS : FRESH_MS) : RETRY_MS)) {
      const refusal = start({ city, venues, window: windowFor(query, today), placeRef: query.placeRef, focus: span }, admit);
      // What was read before is still an answer; "collecting" would not be true.
      if (refusal && !window) return { error: "rate_limited", retry_after_seconds: refusal.retryAfterSec };
    }
    const { events, sources } = merged(city, venues, query);
    // Nothing read last time and being asked again now is still being looked for.
    const known = Boolean(window) && (window.ok || events.length > 0 || !active.has(city.id));
    const counts = {};
    for (const { category } of events) counts[category] = (counts[category] || 0) + 1;
    return {
      contract: CONTRACT, status: known ? "ready" : "collecting", refining: known && (refining.has(city.id) || behind.has(city.id) || active.has(city.id)), updated_at: city.updated_at, from, to,
      events: events.slice(0, MAX_ANSWER_EVENTS), total: events.length, counts, sources,
    };
  }

  /**
   * The events a traveller has put in their day, as stops, from what this
   * server has read itself. One that is no longer found is left out: its page
   * may have gained a venue since, so its link and its title also find it.
   * Screenings share film titles and pages across times and cinemas. Only
   * the original choice id can identify one after a cancellation.
   */
  function chosen(input, { ids, date }) {
    const query = readQuery({ ...input, from: date, to: date });
    if (!enabled || query.error || !ids.length) return [];
    const { city, venues } = openCity(query);
    const { events } = merged(city, venues, query);
    return ids.flatMap((id) => {
      const known = city.chosen?.[id];
      const event = events.find((row) => row.plan_id && choiceId(row.plan_id, date) === id) ||
        (known && events.find((row) => row.plan_id && row.category !== "film" && row.days.includes(date) &&
          (row.url === known.url || fold(row.title) === fold(known.title))));
      const stop = chosenStop(event, { id, date, timezone: city.timezone });
      if (!stop) return [];
      if (!known && event.category !== "film") {
        city.chosen = { ...Object.fromEntries(Object.entries(city.chosen || {}).filter(([old]) => old.slice(5, 15) >= todayIn(city)).slice(-200)), [id]: { url: event.url, title: event.title } };
        store.save(city, todayIn(city));
      }
      return [stop];
    });
  }

  return { enabled, read, chosen };
}

module.exports = { createWhatsOn };
