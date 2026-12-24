// A place the reader asks for by name travels as an OSM identity and nothing
// else ("w4244999" = way 4244999, the grammar of place_ref). The server reads
// the object itself, so a link, a saved day or a request can never supply a
// name, a coordinate or an opening hour.
import { normalizeReadableNames } from "./readable-name.mjs";

export const MAX_REQUESTED_PLACES = 5;
export const MAX_PLACE_QUERY_LENGTH = 80;
const REF = /^([nwr])([1-9]\d{0,11})$/;
const CANDIDATE_ID = /^osm-(node|way|relation)-([1-9]\d{0,11})$/;
const TYPES = { n: "node", w: "way", r: "relation" };

/** The id the day uses for the same object, or null. */
export function candidateIdForPlaceRef(ref) {
  const match = typeof ref === "string" ? REF.exec(ref) : null;
  return match && match[0] === ref ? `osm-${TYPES[match[1]]}-${match[2]}` : null;
}

export function placeRefForCandidateId(id) {
  const match = typeof id === "string" ? CANDIDATE_ID.exec(id) : null;
  return match && match[0] === id ? `${match[1][0]}${match[2]}` : null;
}

/** Closed grammar: every entry a distinct reference, at most five. Otherwise null. */
export function normalizeRequestedPlaceRefs(value) {
  if (!Array.isArray(value) || value.length > MAX_REQUESTED_PLACES || new Set(value).size !== value.length) return null;
  return value.every((ref) => candidateIdForPlaceRef(ref)) ? [...value] : null;
}

/**
 * The references a day's kept places imply, oldest first. Kept places already
 * follow the day through reload, saving, sharing, language and Undo, so what
 * was asked for is derived from them instead of being stored a second time:
 * letting go of a place lets go of its reference too.
 */
export function requestedPlaceRefs(pinnedIds) {
  return [...new Set((Array.isArray(pinnedIds) ? pinnedIds : []).map(placeRefForCandidateId).filter(Boolean))]
    .slice(0, MAX_REQUESTED_PLACES);
}

/**
 * The day's edit once the reader asks for a place: asking again takes back
 * having removed that place, and the day may hold one stop more.
 * Pass the edit as an adjustment already relaxes it.
 */
export function dayEditWithPlace(edit, candidateId) {
  if (!edit) return null;
  const removed = edit.removed_candidate_ids.filter((id) => id !== candidateId);
  if (edit.action === "remove" && !removed.length) return null;
  return {
    ...edit, action: "remove", replacement_preference: null, preserve_retained: false, release_extent: true,
    candidate_id: edit.candidate_id === candidateId ? removed.at(-1) ?? edit.candidate_id : edit.candidate_id,
    removed_candidate_ids: removed,
    retained_candidate_ids: edit.retained_candidate_ids,
    target_stop_count: edit.retained_candidate_ids.length,
  };
}

/** One search row as this build can show it, or null. */
export function readPlaceResult(value) {
  const id = candidateIdForPlaceRef(value?.place_ref);
  const name = typeof value?.name === "string" ? value.name.trim() : "";
  const readable = normalizeReadableNames(value?.readable_name, name);
  return id && name && name.length <= 200 && Number.isFinite(value.distance_km) && value.distance_km >= 0
    ? { id, name, type: typeof value.type === "string" ? value.type : "", distanceKm: value.distance_km,
      ...(readable ? { readable_name: readable } : {}) } : null;
}

export function normalizePlaceQuery(value) {
  const query = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return query.length >= 2 && query.length <= MAX_PLACE_QUERY_LENGTH && !/[\u0000-\u001f\u007f]/.test(query) ? query : null;
}
