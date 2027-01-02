"use strict";

/**
 * A day whose measured walk is refused, cut where the walk breaks.
 *
 * Places on two sides of an island can both be near enough to choose from, and
 * still be four hours apart on foot. The walk check rightly refuses such a day.
 * It should be made again from the places on one side, not replaced by nothing.
 *
 * Pure: takes the measured legs, returns the candidates of the part to keep.
 */

const { distanceKm } = require("./candidate-reach-policy");

const WALK_TOO_LONG = new Set(["walking_budget_exceeded", "walking_leg_budget_exceeded"]);

function isWalkTooLong(walking) {
  return walking?.valid === false && walking.blockers.length > 0 &&
    walking.blockers.every((blocker) => WALK_TOO_LONG.has(blocker));
}

// Every leg over the cap is a break. A day too long in all, with no such leg,
// breaks at its longest one.
function partsOf(legsKm, maxLegKm) {
  const longest = Math.max(...legsKm);
  const breaks = legsKm.some((km) => km > maxLegKm)
    ? legsKm.map((km) => km > maxLegKm)
    : legsKm.map((km) => km === longest);
  const parts = [0];
  for (const broken of breaks) parts.push(parts[parts.length - 1] + (broken ? 1 : 0));
  return parts;
}

function nearestIndex(points, place) {
  let best = -1;
  let bestKm = Infinity;
  points.forEach((point, index) => {
    const km = distanceKm(point, place);
    if (Number.isFinite(km) && km < bestKm) { best = index; bestKm = km; }
  });
  return best;
}

/**
 * @param {object} params
 * @param {Array<{lat:number,lng:number}>} params.points  the chain that was measured
 * @param {object} params.walking     its refused validation, with `legs_km`
 * @param {Array<object>} params.candidates  what the day was composed from
 * @param {string[]} [params.pins]    places the traveller holds on to
 * @param {{lat:number,lng:number}} params.origin
 * @param {boolean} [params.startsAtOrigin]  the day begins and ends where the
 *   traveller stands, so no other part will do
 * @returns {Array<object>|null} the candidates nearest the kept part, or null
 *   when the pins stand on both sides or no part holds two places
 */
function candidatesOfWalkablePart({ points, walking, candidates, pins = [], origin, startsAtOrigin = false }) {
  const legsKm = walking?.legs_km;
  if (!isWalkTooLong(walking) || !Array.isArray(legsKm) || !Array.isArray(points) ||
      legsKm.length !== points.length - 1 || !Array.isArray(candidates)) return null;
  const parts = partsOf(legsKm, walking.checks.max_leg_budget_km);
  const partOf = (place) => parts[nearestIndex(points, place)];
  const held = new Set((pins || []).map(String));
  const pinned = new Set(candidates.filter((candidate) => held.has(String(candidate.id))).map(partOf));
  if (pinned.size > 1) return null;
  // The traveller's own places decide the side; otherwise the start does. The
  // place nearest the start in a straight line can stand alone on the cliff
  // above it, and the day is then in the next part.
  const fromStart = [...new Set(points.map((point, index) => ({ part: parts[index], km: distanceKm(point, origin) }))
    .sort((a, b) => a.km - b.km).map(({ part }) => part))];
  const order = pinned.size ? [...pinned] : startsAtOrigin ? fromStart.slice(0, 1) : fromStart;
  for (const kept of order) {
    const near = candidates.filter((candidate) => partOf(candidate) === kept);
    if (near.length >= 2 && near.length < candidates.length) return near;
  }
  return null;
}

module.exports = { candidatesOfWalkablePart, isWalkTooLong };
