"use strict";

/**
 * "We go there on another day." The places on the traveller's other saved days
 * here give way to ones not yet planned. Unlike an exclusion this is a wish,
 * not a verdict: where a kind of place has too few others to choose from, the
 * visited ones of that kind stay, so a second day in a small town is a whole
 * day. Subtractive only, like the exclusions (excluded-candidates.js).
 */
const { distanceKm } = require("./candidate-reach-policy");
const { evaluateOperationalViability } = require("../place-candidates/operational-viability");
const { parseExcludedCandidateIds, withoutExcludedCandidates } = require("./excluded-candidates");

// A week or two of saved days.
const MAX_VISITED_IDS = 120;
// Enough others of the same kind that the day still has a choice: as many as
// the other days took, at least two, and four are always enough.
const FEWEST_OTHERS = 2;
const MIN_OTHERS = 4;
const SAME_PLACE_KM = 0.2;
// Sights a day looks at rather than needs one of: a city's only castle gives
// way to its other sights, where a museum gives way to museums.
const SIGHTS = new Set(["castle", "palace", "monument", "landmark", "church", "cathedral", "basilica", "temple", "shrine", "mosque", "synagogue",
  "square", "bridge", "tower", "fountain", "theatre", "town-hall", "historic-site", "ruins"]);

const parseVisitedCandidateIds = value => {
  const raw = Array.isArray(value) ? value : [];
  const ids = [];
  for (let index = 0; index < raw.length && ids.length < MAX_VISITED_IDS; index += 40) ids.push(...parseExcludedCandidateIds(raw.slice(index, index + 40)));
  return [...new Set(ids)].slice(0, MAX_VISITED_IDS);
};

const idOf = record => String(record?.id ?? "");
const names = new WeakMap();
const foldName = record => String(record?.name || record?.label || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// Asked for thousands of pairs in one request.
const foldedName = record => { if (!names.has(record)) names.set(record, foldName(record)); return names.get(record); };
const wikidataOf = record => [idOf(record), ...(Array.isArray(record?.sources) ? record.sources.map(source => String(source?.url ?? "")) : [])]
  .map(value => /(?:^wikidata-|wikidata\.org\/(?:wiki|entity)\/)(Q\d+)$/.exec(value)?.[1]).find(Boolean) || null;

// The sources are not merged yet here: one museum may be three records. The same
// one under another source's id is the visited museum, not one more to go to.
function samePlace(a, b) {
  const known = wikidataOf(a);
  if (known && known === wikidataOf(b)) return true;
  if (!foldedName(a) || foldedName(a) !== foldedName(b)) return false;
  return ![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite) || distanceKm(a, b) <= SAME_PLACE_KM;
}
// A place the day could really use: open for business, and not known from an encyclopedia alone.
const usable = record => evaluateOperationalViability({ candidate: record }).route_eligible !== false &&
  !(Array.isArray(record?.sources) && record.sources.length && record.sources.every(source => source?.family === "open_knowledge"));

/** The visited places, under every id they have here, that can be left out of these records. */
function visitedToLeaveOut(records, visitedIds, heldIds = [], elsewhere = []) {
  const ids = new Set(visitedIds);
  if (!ids.size || !Array.isArray(records)) return new Set();
  // What the reader keeps or asks for by name stays, also when another day has
  // the same place under another source's id.
  const keeps = new Set(heldIds);
  const held = keeps.size ? records.filter(record => keeps.has(idOf(record))) : [];
  // `elsewhere`: visited places another supply knows, such as a city's own catalog.
  const asked = [...records, ...elsewhere].filter(record => ids.has(idOf(record)) && !held.some(other => other === record || samePlace(record, other)));
  const visited = records.filter(record => asked.some(other => other === record || samePlace(record, other)));
  const known = new Set(visited);
  const leaveOut = new Set();
  for (const type of new Set(visited.map(record => record.type))) {
    // Counted only as far as the answer needs.
    const distinct = list => {
      const kept = [];
      for (const record of list) {
        if (kept.length < MIN_OTHERS && !kept.some(other => samePlace(record, other))) kept.push(record);
      }
      return kept.length;
    };
    const left = kind => distinct(records.filter(record => kind(record?.type) && !known.has(record) && usable(record)));
    const others = left(other => other === type);
    const taken = distinct(asked.filter(record => record.type === type));
    if (others < Math.min(MIN_OTHERS, Math.max(FEWEST_OTHERS, taken)) &&
      !(SIGHTS.has(type) && left(other => SIGHTS.has(other)) >= MIN_OTHERS)) continue;
    for (const record of visited) if (record.type === type) leaveOut.add(idOf(record));
  }
  return leaveOut;
}

function preferringUnvisited(loader, visitedIds, heldIds = [], elsewhere = []) {
  if (typeof loader !== "function" || !visitedIds?.length) return loader;
  const wrapped = async (...args) => {
    const records = await loader(...args);
    const leaveOut = visitedToLeaveOut(records, visitedIds, heldIds, elsewhere);
    return leaveOut.size ? withoutExcludedCandidates(async () => records, [...leaveOut])() : records;
  };
  if (typeof loader.enrichSelected === "function") wrapped.enrichSelected = loader.enrichSelected.bind(loader);
  return wrapped;
}

/** Tells the place sources what the reader holds on to, so that none of them drops it for a better one. */
function holding(loader, heldIds) {
  const heldCandidateIds = [...(heldIds || [])];
  if (typeof loader !== "function" || !heldCandidateIds.length) return loader;
  const wrapped = (request, ...rest) => loader({ ...request, heldCandidateIds }, ...rest);
  if (typeof loader.enrichSelected === "function") wrapped.enrichSelected = loader.enrichSelected.bind(loader);
  return wrapped;
}

module.exports = { MIN_OTHERS, holding, parseVisitedCandidateIds, preferringUnvisited, samePlace, visitedToLeaveOut };
