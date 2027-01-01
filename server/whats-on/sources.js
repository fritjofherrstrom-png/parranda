"use strict";

/**
 * Where a city's events may be read, besides the open feeds in feeds.js:
 * the checked calendar directory, and the websites Wikidata names for the
 * place, its tourist office and its venues.
 * OpenStreetMap tells where the venues are.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { VENUE_CLASSES, createEventVenueSeeds } = require("../pulse-sources/event-venue-seeds");
const { fold } = require("./categories");
const { USER_AGENT } = require("./page-fetcher");
const { publicUrl } = require("./raw-event");

const WIKIDATA = "https://query.wikidata.org/sparql";
const WIKIDATA_TIMEOUT_MS = 30_000;
const TOWNS_KM = 25;
const VENUES_KM = 6;
const VENUE_NAMES_KM = 10;
// Stadium, church, event hall and art museum hold events without a programme of their own.
const NAMED_CLASSES = [...VENUE_CLASSES.map(({ qid }) => qid), "Q483110", "Q16970", "Q18674739", "Q207694"];
// What a house of one kind shows when the listing itself does not say.
const SHOWS = {
  concert_hall: "music", music_venue: "music", opera_house: "stage", theatre: "stage", performing_arts_building: "stage",
  cabaret: "stage", nightclub: "nightlife", cinema: "film",
};
const ADDRESS_DEGREES = 0.14;
const OVERPASS = "https://overpass-api.de/api/interpreter";
const MAP_KM = 12;
const MAX_MAP_VENUES = 5_000;
const MAP_KINDS = "theatre|cinema|arts_centre|nightclub|library|concert_hall|music_venue|events_venue|exhibition_centre|conference_centre|community_centre|place_of_worship|marketplace|museum|gallery|attraction|theme_park|zoo|aquarium|stadium|sports_centre|ice_rink|park|garden";
const OFFICIAL_LANGUAGES = ["mul", "en"];

const hostOf = (url) => new URL(url).hostname.replace(/^www\./, "");

// ---- The checked calendars ------------------------------------------------

// A seller of tickets for a whole country counts in each of its towns, and last.
function directoryCalendars(directory, point, country = null) {
  const places = (directory?.places || []).filter((place) => haversineKm(place, point) <= (place.radius_km || 15));
  places.sort((a, b) => haversineKm(a, point) - haversineKm(b, point));
  const seen = new Set();
  const national = (directory?.countries || []).filter((entry) => country && entry.country === country);
  const own = (entry, more) => (entry.calendars || []).map((calendar) => ({ ...calendar, ...more, language: entry.language || null }));
  return [...places.flatMap((place) => own(place)), ...national.flatMap((entry) => own(entry, { wide: true }))]
    .filter(({ url }) => publicUrl(url) && !seen.has(url) && seen.add(url));
}

// ---- Wikidata -------------------------------------------------------------

const around = ({ lat, lng }, km) => `SERVICE wikibase:around { ?item wdt:P625 ?location .
    bd:serviceParam wikibase:center "Point(${lng.toFixed(2)} ${lat.toFixed(2)})"^^geo:wktLiteral ; wikibase:radius "${km}" ; wikibase:distance ?away . }`;

const quoted = (languages) => languages.map((language) => `"${language}"`).join(", ");
const namesIn = (language) => [...new Set([...OFFICIAL_LANGUAGES, language].filter((code) => /^[a-z]{2,3}$/.test(code || "")))];
const named = (row) => ({ names: [...new Set(row.names.split("|"))], lat: Number(row.lat), lng: Number(row.lng) });

function townsQuery(point, languages) {
  return `SELECT ?item (GROUP_CONCAT(DISTINCT ?name; separator="|") AS ?names) (MAX(?people) AS ?population) (SAMPLE(?site) AS ?website)
  (SAMPLE(?relation) AS ?osm) (SAMPLE(?office) AS ?tourism) (MIN(?away) AS ?km) (SAMPLE(?north) AS ?lat) (SAMPLE(?east) AS ?lng) WHERE {
  ${around(point, TOWNS_KM)}
  ?item wdt:P1082 ?people ; rdfs:label ?name . FILTER(LANG(?name) IN (${quoted(languages)}))
  BIND(geof:latitude(?location) AS ?north) BIND(geof:longitude(?location) AS ?east)
  OPTIONAL { ?item wdt:P856 ?site } OPTIONAL { ?item wdt:P402 ?relation } OPTIONAL { ?item wdt:P2872/wdt:P856 ?office }
} GROUP BY ?item ORDER BY DESC(?population) LIMIT 150`;
}

// Tourist offices and tourism organisations with a website of their own.
function officesQuery(point) {
  return `SELECT ?item (SAMPLE(?name) AS ?label) (SAMPLE(?site) AS ?website) (MIN(?away) AS ?km) WHERE {
  ${around(point, TOWNS_KM)}
  VALUES ?class { wd:Q1587716 wd:Q3689421 wd:Q18411786 } ?item wdt:P31 ?class ; wdt:P856 ?site .
  OPTIONAL { ?item rdfs:label ?name . FILTER(LANG(?name) IN ("mul", "en")) }
} GROUP BY ?item ORDER BY ?km LIMIT 5`;
}

// Names only: this is what puts a listing's venue on the map without asking a
// geocoder.
function venueNamesQuery(point, languages) {
  return `SELECT ?item (GROUP_CONCAT(DISTINCT ?name; separator="|") AS ?names) (SAMPLE(?north) AS ?lat) (SAMPLE(?east) AS ?lng) WHERE {
  ${around(point, VENUE_NAMES_KM)}
  VALUES ?class { ${NAMED_CLASSES.map((qid) => `wd:${qid}`).join(" ")} } ?item wdt:P31 ?class ; rdfs:label ?name .
  FILTER(LANG(?name) IN (${quoted(languages)}))
  BIND(geof:latitude(?location) AS ?north) BIND(geof:longitude(?location) AS ?east)
} GROUP BY ?item LIMIT 1500`;
}

// The place asked for: its OSM relation, else the largest of that name, first
// among those with a website (a city also has an entry as a built-up area).
function placeAmong(towns, { name, placeRef }) {
  const relation = /^r(\d+)$/.exec(placeRef || "")?.[1];
  const wanted = fold(String(name || "").split(",")[0]).trim();
  const named = towns.filter((town) => wanted && town.names.some((label) => fold(label) === wanted));
  return towns.find((town) => relation && town.osm === relation) || named.find((town) => town.website) || named[0] || null;
}

async function guardedJson(fetcher, url, { signal, accept, timeoutMs }) {
  const limit = AbortSignal.timeout(timeoutMs);
  const response = await fetcher(url, { headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: signal ? AbortSignal.any([signal, limit]) : limit });
  if (response.status !== 200) throw new Error(`http_${response.status}`);
  return JSON.parse(await new Response(response.body).text());
}

// ---- OpenStreetMap --------------------------------------------------------

/**
 * The free map service, for many to share. One that does not answer, or says
 * it is busy, is left alone for a while: more questions would not help it.
 */
const MAP_REST_MS = 20 * 60 * 1000;
function createMapService({ fetcher, now = Date.now }) {
  let restUntil = 0;
  return async (query, signal) => {
    if (now() < restUntil) throw new Error("map_resting");
    try {
      return await guardedJson(fetcher, `${OVERPASS}?data=${encodeURIComponent(query)}`, { signal, accept: "application/json", timeoutMs: WIKIDATA_TIMEOUT_MS });
    } catch (error) {
      if (!signal?.aborted || error.name === "TimeoutError") restUntil = now() + MAP_REST_MS;
      throw error;
    }
  };
}

/**
 * The named houses and parks around a point, in one question. An answer the
 * service had to cut short carries a remark and is not used.
 */
function createVenueMap({ fetcher, service = createMapService({ fetcher }) }) {
  return async ({ point, language }, signal) => {
    const query = `[out:json][timeout:25];nwr(around:${MAP_KM * 1000},${point.lat.toFixed(2)},${point.lng.toFixed(2)})[name][~"^(amenity|tourism|leisure)$"~"^(${MAP_KINDS})$"];out tags center ${MAX_MAP_VENUES};`;
    const { elements, remark } = await service(query, signal);
    if (!Array.isArray(elements) || remark) throw new Error("map_incomplete");
    return elements.map(({ tags, center, lat, lon }) => ({
      names: [...new Set([tags.name, tags["name:en"], tags[`name:${language}`], tags.official_name, tags.alt_name, tags.short_name].flatMap((name) => name?.split(";") || []))],
      lat: center?.lat ?? lat, lng: center?.lon ?? lon,
    }));
  };
}

/** Where some streets and numbers, and some houses by name, are: one question for about thirty. */
function createAddressMap({ fetcher, service = createMapService({ fetcher }) }) {
  const literal = (text) => JSON.stringify(String(text));
  return async ({ point, rows }, signal) => {
    const [south, north] = [point.lat - ADDRESS_DEGREES, point.lat + ADDRESS_DEGREES].map((value) => value.toFixed(2));
    const wide = ADDRESS_DEGREES / Math.max(0.2, Math.cos((point.lat * Math.PI) / 180));
    const [west, east] = [point.lng - wide, point.lng + wide].map((value) => value.toFixed(2));
    const asked = rows.flatMap(({ name, streets, numbers }) => (name ? [`nwr["name"=${literal(name)}];`]
      : streets.flatMap((street) => numbers.map((number) => `nwr["addr:street"=${literal(street)}]["addr:housenumber"=${literal(number)}];`)))).join("");
    const query = `[out:json][timeout:20][bbox:${south},${west},${north},${east}];(${asked});out tags center 400;`;
    const { elements } = await service(query, signal);
    return (elements || []).map(({ tags, center, lat, lon }) => ({ name: tags.name, street: tags["addr:street"], number: tags["addr:housenumber"], postcode: tags["addr:postcode"], lat: center?.lat ?? lat, lng: center?.lon ?? lon }));
  };
}

/**
 * Wikidata's query service is a documented public interface. Its replies come
 * through the same guarded fetch as every page, one question at a time.
 */
function createWikidata({ fetcher }) {
  // Two cities may be read at once, but the service is asked one question at a
  // time: it soon refuses an address that asks for more.
  let turn = Promise.resolve();
  function inTurn(signal, work) {
    const run = turn.then(() => { signal?.throwIfAborted(); return work(); });
    turn = run.catch(() => {});
    return run;
  }
  async function guarded(url, options) {
    const response = await fetcher(url, options);
    const text = await new Response(response.body).text();
    return { ok: response.status === 200, status: response.status, json: async () => JSON.parse(text) };
  }
  async function ask(query, signal) {
    const { results } = await inTurn(signal, () => guardedJson(fetcher, `${WIKIDATA}?format=json&query=${encodeURIComponent(query)}`, {
      signal, accept: "application/sparql-results+json", timeoutMs: WIKIDATA_TIMEOUT_MS,
    }));
    return results.bindings.map((row) => Object.fromEntries(Object.entries(row).map(([key, { value }]) => [key, value])));
  }
  // The city's own file remembers the answer, so no second cache is kept.
  const venueSeeds = createEventVenueSeeds({ fetcher: guarded, userAgent: USER_AGENT, timeoutMs: WIKIDATA_TIMEOUT_MS, cache: { get: (_key, load) => load() } });

  async function towns({ point, name, placeRef, language }, signal) {
    const rows = (await ask(townsQuery(point, namesIn(language)), signal)).map((row) => ({
      ...named(row), population: Number(row.population) || null, website: publicUrl(row.website), tourism: publicUrl(row.tourism), osm: row.osm || null,
    }));
    return { towns: rows, place: placeAmong(rows, { name, placeRef }) };
  }
  async function offices(point, signal) {
    return (await ask(officesQuery(point), signal)).map((row) => ({ label: row.label || hostOf(row.website), url: publicUrl(row.website) })).filter((row) => row.url);
  }
  async function venues(point, signal) {
    const { status, seeds } = await inTurn(signal, () => venueSeeds({ anchor: point, radiusKm: VENUES_KM }));
    if (status !== "ok") throw new Error("wikidata_venues");
    return seeds.map(({ url, label, venue_kind: kind, lat, lng, shares_site: shared }) => ({ url, label: label || hostOf(url), shows: SHOWS[kind] || null, at: shared ? null : [lat, lng] }));
  }
  const venueNames = async ({ point, language }, signal) => (await ask(venueNamesQuery(point, namesIn(language)), signal)).map(named);
  return { offices, towns, venueNames, venues };
}

module.exports = { createAddressMap, createMapService, createVenueMap, createWikidata, directoryCalendars, hostOf };
