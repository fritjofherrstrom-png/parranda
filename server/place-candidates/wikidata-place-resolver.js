"use strict";

/**
 * Conservative open-knowledge fallback for freeform geographic anchors.
 *
 * Wikidata is useful for colloquial regions and named areas that a street-
 * geocoder may not index. It is deliberately a FALLBACK, not a replacement for
 * Nominatim: only an exact label/alias match with a valid Earth coordinate may
 * become medium-confidence. Distant exact namesakes remain ambiguous unless
 * open-knowledge evidence clearly identifies one geographic cluster; fuzzy
 * hits stay low. A point never invents regional bounds.
 *
 * "Kalmar, Sverige" is asked as Kalmar, and kept only where the source itself
 * says the place lies in the country that was named.
 */

const { parsePlaceRef } = require("./place-ref");
const { createSourceCache } = require("./source-cache");
const { fromProviderResult } = require("./place-resolver-status");

const DEFAULT_ENDPOINT = "https://www.wikidata.org/w/api.php";
const DEFAULT_USER_AGENT = "Parranda/1.0";
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 8;
const REGION_LEVELS = 3;
const MAX_LANGUAGES = 3;
const MAX_QUERY_LEN = 200;
const EARTH_GLOBE = "http://www.wikidata.org/entity/Q2";
const SAME_PLACE_CLUSTER_KM = 5;
const DOMINANT_POPULATION_RATIO = 12;
const MIN_DOMINANT_POPULATION = 50000;
// How many more languages must describe a city than a namesake whose population
// nobody has stated (Copenhagen, and a hamlet of the same name in Ostrobothnia).
const DOMINANT_LANGUAGE_RATIO = 8;
const MAX_DESCRIPTION_LEN = 90;

function createWikidataPlaceResolver({
  fetcher = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  endpoint = DEFAULT_ENDPOINT,
  userAgent = DEFAULT_USER_AGENT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  limit = DEFAULT_LIMIT,
  languages = ["en", "sv"],
  cacheDir = null,
  cacheTtlMs,
} = {}) {
  if (typeof fetcher !== "function") return null;
  if (!validHttpUrl(endpoint)) return null;
  const boundedLimit = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const boundedTimeoutMs = clampInt(timeoutMs, 50, 30000, DEFAULT_TIMEOUT_MS);
  const configuredLanguages = normalizeLanguages(languages);
  const cache = createSourceCache({
    namespace: "wikidata-place-resolver-v7",
    dir: cacheDir,
    ...(Number.isFinite(cacheTtlMs) ? { ttlMs: cacheTtlMs } : {}),
  });

  async function resolveWikidataPlace(rawQuery, context = {}) {
    return (await resolveWikidataPlace.resolveWithStatus(rawQuery, context)).candidates;
  }
  resolveWikidataPlace.resolveWithStatus = async (rawQuery, context = {}) => {
    const query = normalizeQuery(rawQuery);
    if (!query) return { status: 'ok', candidates: [] };
    const searchLanguages = normalizeLanguages([context.language, ...configuredLanguages]);
    const parts = query.split(",").map((part) => part.trim()).filter(Boolean);
    const key = `${parts.map(normalizeName).join(",")}:${searchLanguages.join(".")}`;
    const ask = (more) => fetchCandidates({ query, searchLanguages, fetcher, endpoint, userAgent, timeoutMs: boundedTimeoutMs, limit: boundedLimit, ...more });
    const result = await cache.get(
      key,
      async () => {
        const whole = await ask();
        if (parts.length < 2 || whole.candidates.some(({ confidence }) => confidence === "medium")) return whole;
        const inCountry = await ask({ query: parts[0], regions: parts.slice(1, -1), country: parts.at(-1), limit: MAX_LIMIT });
        if (inCountry.candidates.length || !inCountry.ok) return inCountry;
        // "LX Factory, Lissabon" ends in its city, not in a country.
        const inCity = await ask({ query: parts[0], regions: parts.slice(1), limit: MAX_LIMIT });
        return !inCity.ok || inCity.candidates.some(({ confidence }) => confidence !== "low") ? inCity : whole;
      },
      { shouldStore: (value) => value?.ok === true },
    );
    return clone(fromProviderResult(result));
  };

  // The same identity a link carries, when the source holds it too: the one
  // inhabited place whose own record names this OSM relation. Anything less is
  // no answer, never "not found": the map, not this source, knows its objects.
  resolveWikidataPlace.lookupRef = async (rawRef, context = {}) => {
    const osmRef = parsePlaceRef(rawRef)?.osmRef;
    const relation = /^relation\/(\d+)$/.exec(osmRef || "")?.[1];
    if (!relation) return { status: "unavailable" };
    const searchLanguages = normalizeLanguages([context.language, ...configuredLanguages]);
    const result = await cache.get(`relation-${relation}:${searchLanguages.join(".")}`, async () => {
      const signal = AbortSignal.timeout(boundedTimeoutMs);
      const found = await fetchJson(fetcher, apiUrl(endpoint, {
        action: "query", list: "search", srsearch: `haswbstatement:P402=${relation}`, srlimit: "2", format: "json",
      }), userAgent, signal);
      const ids = Array.isArray(found.data?.query?.search) ? found.data.query.search.map((row) => row?.title).filter(isQid) : [];
      if (ids.length !== 1) return { ok: false };
      const { entities } = await getEntities({ ids, languages: searchLanguages, fetcher, endpoint, userAgent, signal });
      const entity = entities[ids[0]];
      const stated = (entity?.claims?.P402 || []).some((claim) => claim?.rank !== "deprecated" && claim?.mainsnak?.datavalue?.value === relation);
      const place = stated && mapEntity(entity, { searchRank: 0 }, "", searchLanguages);
      if (!place || !place.population) return { ok: false };
      const [candidate] = classifyMappedCandidates([{ ...place, exact_match: true }]);
      return { ok: true, candidate: { ...candidate, osm_ref: osmRef, osm_class: "boundary" } };
    }, { shouldStore: (value) => value?.ok === true });
    return result?.ok ? { status: "resolved", candidate: clone(result.candidate) } : { status: "unavailable" };
  };
  return resolveWikidataPlace;
}

async function fetchCandidates({ query, country = null, regions = [], searchLanguages, fetcher, endpoint, userAgent, timeoutMs, limit }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let successfulResolutionRound = false;
  let failedRound = false;
  const byId = new Map();
  try {
    for (const language of searchLanguages) {
      const hits = await searchEntities({ query, language, fetcher, endpoint, userAgent, signal: controller.signal, limit });
      if (!hits.ok) { failedRound = true; continue; }
      if (!hits.rows.length) {
        successfulResolutionRound = true;
        continue;
      }
      const details = await getEntities({
        ids: hits.rows.map((row) => row.id),
        languages: searchLanguages,
        fetcher,
        endpoint,
        userAgent,
        signal: controller.signal,
      });
      if (!details.ok) { failedRound = true; continue; }
      successfulResolutionRound = true;
      for (const hit of hits.rows) {
        const candidate = mapEntity(details.entities[hit.id], hit, query, searchLanguages);
        if (!candidate) continue;
        const existing = byId.get(candidate.wikidata_ref);
        if (!existing || (!existing.exact_match && candidate.exact_match)) byId.set(candidate.wikidata_ref, candidate);
      }
      if ([...byId.values()].some((candidate) => candidate.exact_match)) break;
    }
    if (country || regions.length) for (const [id, candidate] of byId) if (!candidate.exact_match) byId.delete(id);
    if (country) {
      const known = await getEntities({
        ids: [...byId.values()].flatMap((candidate) => candidate.countries),
        languages: searchLanguages, props: "labels|aliases", fetcher, endpoint, userAgent, signal: controller.signal,
      });
      if (!known.ok) return { ok: false, candidates: [] };
      const isNamed = (id) => namesOf(known.entities[id]).some((name) => normalizeName(name) === normalizeName(country));
      for (const [id, candidate] of byId) if (!candidate.countries.some(isNamed)) byId.delete(id);
    }
    if (regions.length && byId.size) {
      const within = await withinRegions([...byId.values()], regions, (ids) => getEntities({ ids, props: "labels|aliases|claims", fetcher, endpoint, userAgent, signal: controller.signal }));
      if (!within) return { ok: false, candidates: [] };
      // "Las Vegas, New Mexico, USA" is not the larger one in Nevada. When no
      // region is confirmed, what is found is a suggestion, never the answer.
      if (!within.size) return { ok: successfulResolutionRound && !failedRound, candidates: classifyMappedCandidates([...byId.values()]).map((candidate) => ({ ...candidate, confidence: "low" })) };
      for (const id of byId.keys()) if (!within.has(id)) byId.delete(id);
    }
  } catch (_error) {
    return { ok: false, candidates: [] };
  } finally {
    clearTimeout(timer);
  }

  return {
    ok: successfulResolutionRound && !failedRound,
    candidates: classifyMappedCandidates([...byId.values()]),
  };
}

// The candidates that lie in one of the named regions, by the areas Wikidata
// places them in, a few levels up. Null when the source did not answer.
async function withinRegions(candidates, regions, load) {
  const wanted = regions.map((region) => ` ${normalizeName(region)} `);
  const found = new Set();
  let areas = new Map(candidates.map((candidate) => [candidate.wikidata_ref, candidate.areas]));
  for (let level = 0; level < REGION_LEVELS; level += 1) {
    const { ok, entities } = await load([...areas.values()].flat());
    if (!ok) return null;
    for (const [id, ids] of areas) {
      const names = ids.flatMap((area) => namesOf(entities[area])).map((name) => ` ${normalizeName(name)} `);
      if (names.some((name) => wanted.some((region) => name.includes(region)))) found.add(id);
    }
    areas = new Map([...areas].filter(([id]) => !found.has(id)).map(([id, ids]) => [id, ids.flatMap((area) => currentItems(entities[area]?.claims?.P131))]));
    if (![...areas.values()].flat().length) break;
  }
  return found;
}

async function searchEntities({ query, language, fetcher, endpoint, userAgent, signal, limit }) {
  const url = apiUrl(endpoint, {
    action: "wbsearchentities",
    search: query,
    language,
    uselang: language,
    type: "item",
    limit: String(limit),
    format: "json",
  });
  const payload = await fetchJson(fetcher, url, userAgent, signal);
  if (!payload.ok || !Array.isArray(payload.data?.search)) return { ok: false, rows: [] };
  if (payload.data.search.some(row => !normalizeSearchHit(row, language, 0))) return { ok: false, rows: [] };
  const rows = payload.data.search
    .map((row, index) => normalizeSearchHit(row, language, index))
    .filter(Boolean)
    .slice(0, limit);
  return { ok: true, rows };
}

async function getEntities({ ids, languages, props = "labels|claims|sitelinks", fetcher, endpoint, userAgent, signal }) {
  const uniqueIds = [...new Set(ids.filter(isQid))].slice(0, MAX_LIMIT);
  if (!uniqueIds.length) return { ok: true, entities: {} };
  const url = apiUrl(endpoint, {
    action: "wbgetentities",
    ids: uniqueIds.join("|"),
    props,
    ...(languages ? { languages: languages.join("|"), languagefallback: "1" } : {}),
    format: "json",
  });
  const payload = await fetchJson(fetcher, url, userAgent, signal);
  if (!payload.ok || !payload.data?.entities || typeof payload.data.entities !== "object" ||
      Array.isArray(payload.data.entities) || uniqueIds.some(id => !payload.data.entities[id] ||
        typeof payload.data.entities[id] !== 'object' || Array.isArray(payload.data.entities[id]))) {
    return { ok: false, entities: {} };
  }
  return { ok: true, entities: payload.data.entities };
}

async function fetchJson(fetcher, url, userAgent, signal) {
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: { "User-Agent": userAgent, Accept: "application/json" },
      signal,
    });
    if (!response || response.ok !== true) return { ok: false, data: null };
    return { ok: true, data: await response.json() };
  } catch (_error) {
    return { ok: false, data: null };
  }
}

function normalizeSearchHit(row, language, searchRank) {
  if (!row || !isQid(row.id)) return null;
  const label = compactText(row.label);
  const matchText = compactText(row.match?.text);
  if (!label && !matchText) return null;
  return {
    id: row.id,
    label,
    matchText,
    description: compactText(row.description),
    language: safeLanguage(row.match?.language) || language,
    searchRank,
  };
}

function mapEntity(entity, hit, query, languages) {
  if (!entity || entity.missing === "" || entity.missing === true) return null;
  const coordinate = firstEarthCoordinate(entity.claims?.P625);
  if (!coordinate) return null;
  const label = firstLabel(entity.labels, languages) || hit.label;
  if (!label) return null;
  // "LX Factory" and "LxFactory" are one name.
  const joined = (value) => normalizeName(value).replaceAll(" ", "");
  const exactMatch = [hit.matchText, hit.label, label].some((value) => joined(value) === joined(query));
  return {
    label,
    lat: coordinate.lat,
    lng: coordinate.lng,
    exact_match: exactMatch,
    search_rank: hit.searchRank,
    population: latestPopulation(entity.claims?.P1082),
    countries: currentItems(entity.claims?.P17),
    areas: currentItems(entity.claims?.P131),
    languages: entity.sitelinks && typeof entity.sitelinks === "object"
      ? Object.keys(entity.sitelinks).filter((site) => /^[a-z_]+wiki$/.test(site) && site !== "commonswiki").length : 0,
    // The source's own words for which place this is, so two of one name can be told apart.
    ...(hit.description && hit.description.length <= MAX_DESCRIPTION_LEN ? { source_description: hit.description } : {}),
    provenance: "wikidata_open_knowledge",
    attribution: "Wikidata contributors",
    license: "CC0-1.0",
    source_tier: "inferred",
    wikidata_ref: entity.id,
  };
}

function classifyMappedCandidates(mapped) {
  const ranked = [...mapped].sort((a, b) => a.search_rank - b.search_rank);
  const exactGroups = groupExactCandidates(ranked.filter((candidate) => candidate.exact_match));
  const preferredGroup = preferredExactGroup(exactGroups);
  const ambiguous = exactGroups.length > 1 && !preferredGroup;
  const exactRepresentatives = exactGroups.map((group) => ({
    candidate: group[0],
    confidence: ambiguous || preferredGroup === group || exactGroups.length === 1 ? "medium" : "low",
  }));
  const fuzzy = ranked
    .filter((candidate) => !candidate.exact_match)
    .map((candidate) => ({ candidate, confidence: "low" }));

  return [...exactRepresentatives, ...fuzzy]
    .sort((a, b) => a.candidate.search_rank - b.candidate.search_rank)
    .map(({ candidate, confidence }) => {
      const {
        exact_match: _exactMatch,
        search_rank: _searchRank,
        population: _population,
        countries: _countries,
        areas: _areas,
        languages: _languages,
        ...publicCandidate
      } = candidate;
      return { ...publicCandidate, confidence };
    });
}

function groupExactCandidates(candidates) {
  const groups = [];
  for (const candidate of candidates) {
    const label = normalizeName(candidate.label);
    const group = groups.find((members) => {
      const representative = members[0];
      return (
        label &&
        normalizeName(representative.label) === label &&
        distanceKm(representative, candidate) <= SAME_PLACE_CLUSTER_KM
      );
    });
    if (group) group.push(candidate);
    else groups.push([candidate]);
  }
  return groups;
}

function preferredExactGroup(groups) {
  if (groups.length <= 1) return groups[0] || null;

  // Population is used only for an extreme place-resolution distinction. It
  // never ranks route candidates, and the selected anchor stays medium-trust.
  const populations = groups.map((group) => Math.max(...group.map((candidate) => candidate.population || 0)));
  if (populations.every((population) => population > 0)) {
    const ordered = populations
      .map((population, index) => ({ population, index }))
      .sort((a, b) => b.population - a.population || a.index - b.index);
    const [largest, runnerUp] = ordered;
    if (
      largest.population >= MIN_DOMINANT_POPULATION &&
      largest.population / runnerUp.population >= DOMINANT_POPULATION_RATIO
    ) {
      return groups[largest.index];
    }
  }

  // A hamlet's entity often states no population at all. Then the largest city
  // still needs one of its own, and a clear lead in how widely it is described.
  const known = groups.map((group) => Math.max(...group.map((candidate) => candidate.languages || 0)));
  const largest = populations.indexOf(Math.max(...populations));
  if (
    populations[largest] >= MIN_DOMINANT_POPULATION &&
    groups.every((_group, index) => index === largest || (populations[index] > 0
      ? populations[largest] / populations[index] >= DOMINANT_POPULATION_RATIO
      : known[largest] >= DOMINANT_LANGUAGE_RATIO * Math.max(1, known[index])))
  ) {
    return groups[largest];
  }

  // A city and its urban/administrative representation can share one exact
  // label and nearby points. Exactly one such independently represented cluster
  // can disambiguate that physical anchor from distant namesakes.
  const corroborated = groups.filter((group) => group.length > 1);
  if (corroborated.length === 1) return corroborated[0];
  return null;
}

// The countries or areas a place lies in now: a claim with an end date is history.
function currentItems(claims) {
  return (Array.isArray(claims) ? claims : [])
    .filter((claim) => claim?.rank !== "deprecated" && !claim?.qualifiers?.P582)
    .map((claim) => claim?.mainsnak?.datavalue?.value?.id)
    .filter(isQid);
}

function namesOf(entity) {
  return [...Object.values(entity?.labels || {}), ...Object.values(entity?.aliases || {}).flat()].map((name) => name?.value);
}

function latestPopulation(claims) {
  const candidates = [];
  for (const claim of Array.isArray(claims) ? claims : []) {
    if (claim?.rank === "deprecated") continue;
    const amount = Number(claim?.mainsnak?.datavalue?.value?.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const pointInTime = claim?.qualifiers?.P585?.[0]?.datavalue?.value?.time;
    const yearMatch = typeof pointInTime === "string" ? pointInTime.match(/^[+-](\d{4,})/) : null;
    candidates.push({
      amount,
      year: yearMatch ? Number(yearMatch[1]) : -Infinity,
      preferred: claim.rank === "preferred" ? 1 : 0,
    });
  }
  candidates.sort((a, b) => b.year - a.year || b.preferred - a.preferred || b.amount - a.amount);
  return candidates[0]?.amount || null;
}

function distanceKm(a, b) {
  const toRadians = (value) => (value * Math.PI) / 180;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const deltaLat = lat2 - lat1;
  const deltaLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function firstEarthCoordinate(claims) {
  for (const claim of Array.isArray(claims) ? claims : []) {
    if (claim?.rank === "deprecated") continue;
    const value = claim?.mainsnak?.datavalue?.value;
    if (!value || (value.globe && value.globe !== EARTH_GLOBE)) continue;
    const lat = Number(value.latitude);
    const lng = Number(value.longitude);
    if (validCoordinate(lat, lng)) return { lat, lng };
  }
  return null;
}

function firstLabel(labels, languages) {
  if (!labels || typeof labels !== "object") return null;
  for (const language of languages) {
    const label = compactText(labels[language]?.value);
    if (label) return label;
  }
  for (const value of Object.values(labels)) {
    const label = compactText(value?.value);
    if (label) return label;
  }
  return null;
}

function normalizeLanguages(values) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : String(values || "").split(",")) {
    const language = safeLanguage(value);
    if (!language || seen.has(language)) continue;
    seen.add(language);
    out.push(language);
    if (out.length >= MAX_LANGUAGES) break;
  }
  if (!seen.has("en") && out.length < MAX_LANGUAGES) out.push("en");
  return out.length ? out : ["en"];
}

function normalizeQuery(value) {
  if (typeof value !== "string") return null;
  const query = value.trim().replace(/\s+/g, " ");
  return query && query.length <= MAX_QUERY_LEN ? query : null;
}

function normalizeName(value) {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function compactText(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  return text && text.length <= 200 ? text : null;
}

function safeLanguage(value) {
  const language = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(language) ? language : null;
}

function apiUrl(endpoint, params) {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch (_error) {
    return false;
  }
}

function validCoordinate(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function isQid(value) {
  return typeof value === "string" && /^Q\d+$/.test(value);
}

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
}

function clone(value) {
  return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

module.exports = {
  createWikidataPlaceResolver,
  normalizeLanguages,
  normalizeName,
  firstEarthCoordinate,
  DEFAULT_ENDPOINT,
  DEFAULT_USER_AGENT,
};
