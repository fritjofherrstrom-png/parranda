"use strict";

/**
 * The towns of an area, for a reader who named one too wide to walk: "Bali",
 * "Toscana", "Italien". The middle of such an area is a mountain lake or a
 * field, so the reader is asked for a town instead of being planned a day there.
 *
 * config/travel-towns.json holds the world's towns that travellers write about
 * (scripts/build-travel-places.js). Which of them lie in the area is read from
 * the map's own outline of it, never from its box, which takes in the
 * neighbours too. Nothing is offered that cannot be placed inside the area.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { fold } = require("./place-gazetteer");
const { sanitizeTrustedSpatialScope } = require("./spatial-scope");
const register = require("../../config/travel-towns.json");

const MAX_TOWNS = 12;
// Two resorts on one beach are one choice here; both can still be typed.
const APART_KM = 5;
// How far a map's point for a town may lie from the register's point for it.
const SAME_TOWN_KM = 10;
const AROUND_ANCHOR_KINDS = new Set(["settlement", "district"]);

const towns = Object.entries(register.towns).flatMap(([country, rows]) =>
  rows.map(([name, lat, lng, guides, nameSv, draws]) => ({ name, nameSv: nameSv || null, lat, lng, guides, country: country.toLowerCase(), draws: draws ? draws.split(" ") : [] })));

const townsOfCountry = Map.groupBy(towns, ({ country }) => country);

/**
 * Whether a resolved place is too wide for a day on foot to start from its
 * middle. A municipality or county that still can be searched whole keeps its
 * own way of finding where in it the day lies.
 */
function isWideArea(scope) {
  const trusted = sanitizeTrustedSpatialScope(scope);
  if (!trusted || AROUND_ANCHOR_KINDS.has(trusted.kind)) return false;
  return trusted.collection_mode === "broad_anchor_only" ||
    (trusted.collection_mode === "regional_bounded" && trusted.kind === "unknown");
}

// Even-odd over every ring, so a hole (San Marino in Italy) is outside.
function insideRings({ lat, lng }, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let at = 0, before = ring.length - 1; at < ring.length; before = at, at += 1) {
      const [x, y] = ring[at], [px, py] = ring[before];
      if (y > lat !== py > lat && lng < ((px - x) * (lat - y)) / (py - y) + x) inside = !inside;
    }
  }
  return inside;
}

function boxOf(rings) {
  const box = { south: 90, north: -90, west: 180, east: -180 };
  for (const ring of rings) for (const [lng, lat] of ring) {
    if (lat < box.south) box.south = lat;
    if (lat > box.north) box.north = lat;
    if (lng < box.west) box.west = lng;
    if (lng > box.east) box.east = lng;
  }
  return box;
}

/**
 * The area's towns, the most written about first and none beside another.
 * `country` alone is a whole country; otherwise `rings` is the area's outline
 * as [lng, lat] rings.
 */
function townsInArea({ country = null, rings = null } = {}) {
  let inside = [];
  if (Array.isArray(rings) && rings.length) {
    const box = boxOf(rings);
    inside = towns.filter((town) => town.lat >= box.south && town.lat <= box.north && town.lng >= box.west && town.lng <= box.east && insideRings(town, rings));
  } else if (country) inside = [...(townsOfCountry.get(country) || [])];
  // Of two beside each other the area's own country has the town: Rome, not the Vatican.
  const counts = new Map();
  for (const { country: code } of inside) counts.set(code, (counts.get(code) || 0) + 1);
  const [home] = [...counts].sort((a, b) => b[1] - a[1])[0] || [];
  const own = inside.filter((town) => town.country === home);
  inside = inside.filter((town) => town.country === home || !own.some((other) => haversineKm(other, town) < APART_KM));
  const kept = [];
  // Each country's towns already stand in this order, equals by size.
  const rank = ({ guides }) => Math.min(guides, register.known_everywhere);
  for (const town of inside.sort((a, b) => rank(b) - rank(a))) {
    if (kept.some((other) => haversineKm(other, town) < APART_KM)) continue;
    kept.push(town);
    if (kept.length === MAX_TOWNS) break;
  }
  return kept;
}

function hasTownName(town, names) {
  const wanted = names.map(fold);
  return wanted.includes(fold(town.name)) || Boolean(town.nameSv) && wanted.includes(fold(town.nameSv));
}

/**
 * How much travellers write about the town of one of these names at this point;
 * a farm beside a known town is not that town.
 */
function townGuides({ lat, lng, country, names }) {
  return (townsOfCountry.get(country) || []).find((town) => Math.abs(town.lat - lat) < 0.2 && haversineKm(town, { lat, lng }) <= SAME_TOWN_KM &&
    hasTownName(town, names))?.guides || 0;
}

module.exports = { isWideArea, townsInArea, townGuides, hasTownName, insideRings, townsOfCountry, MAX_TOWNS, SAME_TOWN_KM };
