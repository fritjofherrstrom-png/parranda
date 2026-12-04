'use strict';

// Conservative physical identity for mention producers (docs/SOURCE_MENTIONS.md,
// "Identity"). A mention binds to a stop only through one of:
//   qid  - the stop's Wikidata id, verified by the place-media entity gate,
//          equals the source's own id, and the source point (if any) is near;
//   name - the source names the place exactly (after folding) and its point
//          is within NAME_RADIUS_M, with no conflicting street address and no
//          conflicting Wikidata id.
// Anything else (a near namesake, a far match, a different street) is no
// mention. A missed mention is acceptable; a misattributed one is not.

const QID_RADIUS_M = 500;
const NAME_RADIUS_M = 150;
const QID = /^Q[1-9]\d{0,11}$/;

function distanceMetres(a, b) {
  const rad = value => value * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/** Lowercase, no diacritics or punctuation, `&` as "and", no leading "the". */
function foldName(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^the /, '');
}

/**
 * { street, from, to } from the first comma segment of an address, number
 * first ("21 Via …") or last ("Vasagatan 37-39"), or null when unreadable.
 */
function parseStreetAddress(value) {
  if (typeof value !== 'string') return null;
  const first = value.split(',')[0].normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[.()]/g, ' ').replace(/\s+/g, ' ').trim();
  const range = '(\\d{1,5})[a-z]?(?:\\s*[-–]\\s*(\\d{1,5})[a-z]?)?';
  let m = first.match(new RegExp(`^(.+?)\\s+${range}$`));
  if (m) return { street: m[1].trim(), from: Number(m[2]), to: Number(m[3] ?? m[2]) };
  m = first.match(new RegExp(`^${range}\\s+(.+)$`));
  if (m) return { street: m[3].trim(), from: Number(m[1]), to: Number(m[2] ?? m[1]) };
  return null;
}

/** True only when both addresses are readable and name a different street or house number. */
function addressesConflict(a, b) {
  const x = parseStreetAddress(a), y = parseStreetAddress(b);
  if (!x || !y) return false;
  if (x.street !== y.street) return true;
  return Math.max(x.from, y.from) > Math.min(x.to, y.to);
}

function stopPoint(stop) {
  return stop && typeof stop.lat === 'number' && Number.isFinite(stop.lat) && Math.abs(stop.lat) <= 90 &&
    typeof stop.lng === 'number' && Number.isFinite(stop.lng) && Math.abs(stop.lng) <= 180;
}

/** A stop a mention may bind to: a real, non-live, non-structural place with a name and a point. */
function bindableStop(stop) {
  return Boolean(stop) && typeof stop === 'object' && stop.is_live_event !== true && stop.is_structural !== true &&
    stopPoint(stop) && foldName(stop.label || stop.name) !== '';
}

/**
 * Binds one source entity to the stop. `source` = { names[], lat?, lng?, qid?, address? }.
 * `verifiedQid` is the stop's gate-verified Wikidata id (or null); `knownQid`
 * any Wikidata id the stop's sources attribute (used only as a veto).
 * Returns 'qid' | 'name' | null.
 */
function bindToStop(stop, source, { verifiedQid = null, knownQid = null } = {}) {
  if (!bindableStop(stop) || !source) return null;
  const qid = QID.test(source.qid || '') ? source.qid : null;
  const hasPoint = stopPoint(source);
  const distance = hasPoint ? distanceMetres(stop, source) : null;
  const stopQid = verifiedQid || knownQid;
  if (qid && stopQid && qid !== stopQid) return null;
  if (qid && verifiedQid && qid === verifiedQid && (distance === null || distance <= QID_RADIUS_M)) return 'qid';
  if (!hasPoint || distance > NAME_RADIUS_M) return null;
  const name = foldName(stop.label || stop.name);
  if (!(source.names || []).some(alias => foldName(alias) === name)) return null;
  for (const address of [stop.address, stop.place_details?.address]) {
    if (address != null && source.address != null && addressesConflict(address, source.address)) return null;
  }
  return 'name';
}

module.exports = {
  bindToStop, bindableStop, foldName, parseStreetAddress, addressesConflict, distanceMetres,
  QID_RADIUS_M, NAME_RADIUS_M,
};
