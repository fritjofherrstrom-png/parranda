"use strict";

/**
 * "We go there on another day." The places on the traveller's other saved days
 * here give way to ones not yet planned. Unlike an exclusion this is a wish,
 * not a verdict: where a kind of place has too few others to choose from, the
 * visited ones of that kind stay, so a second day in a small town is a whole
 * day. Subtractive only, like the exclusions (excluded-candidates.js).
 */
const { parseExcludedCandidateIds, withoutExcludedCandidates } = require("./excluded-candidates");

// A week or two of saved days.
const MAX_VISITED_IDS = 120;
// Enough others of the same kind that the day still has a choice.
const MIN_OTHERS = 4;

const parseVisitedCandidateIds = value => {
  const raw = Array.isArray(value) ? value : [];
  const ids = [];
  for (let index = 0; index < raw.length && ids.length < MAX_VISITED_IDS; index += 40) ids.push(...parseExcludedCandidateIds(raw.slice(index, index + 40)));
  return [...new Set(ids)].slice(0, MAX_VISITED_IDS);
};

/** The visited places that can be left out of these records. */
function visitedToLeaveOut(records, visitedIds) {
  const visited = new Set(visitedIds);
  if (!visited.size || !Array.isArray(records)) return new Set();
  const others = new Map();
  for (const record of records) {
    if (!visited.has(String(record?.id ?? ""))) others.set(record?.type, (others.get(record?.type) || 0) + 1);
  }
  return new Set(records.filter(record => visited.has(String(record?.id ?? "")) && (others.get(record.type) || 0) >= MIN_OTHERS)
    .map(record => String(record.id)));
}

function preferringUnvisited(loader, visitedIds) {
  if (typeof loader !== "function" || !visitedIds?.length) return loader;
  const wrapped = async (...args) => {
    const records = await loader(...args);
    const leaveOut = visitedToLeaveOut(records, visitedIds);
    return leaveOut.size ? withoutExcludedCandidates(async () => records, [...leaveOut])() : records;
  };
  if (typeof loader.enrichSelected === "function") wrapped.enrichSelected = loader.enrichSelected.bind(loader);
  return wrapped;
}

module.exports = { MIN_OTHERS, parseVisitedCandidateIds, preferringUnvisited, visitedToLeaveOut };
