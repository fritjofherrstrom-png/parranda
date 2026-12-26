"use strict";

/**
 * "A day in Trastevere" is a day in Trastevere. A traveller who names a part of
 * a city gets that part first; what lies outside has to be worth the way there,
 * and more so the further out it is. Nothing is refused: a quarter with little
 * of what was asked for is still filled from around it.
 */
const { sanitizeTrustedSpatialScope } = require("../place-candidates/spatial-scope");
const { distanceKm } = require("./candidate-reach-policy");

// Larger than this is a city, and its best places may lie anywhere in it.
const LARGEST_AREA_KM = 9;
// Smaller than this is a house or a street, not somewhere to spend a day.
const SMALLEST_AREA_KM = 0.6;
const AROUND_A_POINT_KM = 1;
// A place on the edge of a quarter belongs to it.
const EDGE_KM = 0.15;
// Two steps on the scale from "known nearby" (1) to "known everywhere" (3) for
// leaving the area, and as much again per kilometre.
const LEAVING_IT = 2;

/** The part of a city that was named, or null when a whole city or one house was. */
function namedAreaOf(value) {
  const scope = sanitizeTrustedSpatialScope(value);
  if (!scope || scope.diagonal_km > LARGEST_AREA_KM || scope.diagonal_km < SMALLEST_AREA_KM) return null;
  if (!["district", "settlement", "unknown"].includes(scope.kind)) return null;
  const { south, north, west, east } = scope.bounds;
  // A source that knows a name only as a point draws the same square around
  // each of them. That says where the area is, not how far it goes.
  if (Math.abs((north - south) - (east - west)) < 1e-6) {
    return scope.kind === "district"
      ? { center: { lat: (south + north) / 2, lng: (west + east) / 2 }, radius_km: AROUND_A_POINT_KM } : null;
  }
  return scope.outline ? { bounds: scope.bounds, outline: scope.outline } : { bounds: scope.bounds };
}

function isWithin([lng, lat], ring) {
  let inside = false;
  for (let index = 0, last = ring.length - 1; index < ring.length; last = index, index += 1) {
    const [aLng, aLat] = ring[index];
    const [bLng, bLat] = ring[last];
    if ((aLat > lat) !== (bLat > lat) && lng < ((bLng - aLng) * (lat - aLat)) / (bLat - aLat) + aLng) inside = !inside;
  }
  return inside;
}

/** The point of one side that lies nearest, on the flat map a few kilometres allow. */
function nearestOnSide(place, [aLng, aLat], [bLng, bLat]) {
  const scale = Math.cos((place.lat * Math.PI) / 180);
  const across = (bLng - aLng) * scale, up = bLat - aLat;
  const length = across ** 2 + up ** 2;
  const share = length ? Math.min(1, Math.max(0, ((place.lng - aLng) * scale * across + (place.lat - aLat) * up) / length)) : 0;
  return { lat: aLat + up * share, lng: aLng + (bLng - aLng) * share };
}

function kmFromOutline(place, outline) {
  let nearest = Number.POSITIVE_INFINITY;
  for (const ring of outline) {
    if (isWithin([place.lng, place.lat], ring)) return 0;
    for (let index = 1; index < ring.length; index += 1) {
      nearest = Math.min(nearest, distanceKm(place, nearestOnSide(place, ring[index - 1], ring[index])));
    }
  }
  return nearest;
}

/** How far outside the area a place lies; 0 inside it. */
function kmOutside(area, place) {
  if (!area || !Number.isFinite(place?.lat) || !Number.isFinite(place?.lng)) return 0;
  const away = area.center ? distanceKm(area.center, place) - area.radius_km
    : area.outline ? kmFromOutline(place, area.outline) : distanceKm(place, {
      lat: Math.min(area.bounds.north, Math.max(area.bounds.south, place.lat)),
      lng: Math.min(area.bounds.east, Math.max(area.bounds.west, place.lng)),
    });
  return away <= EDGE_KM ? 0 : away;
}

/**
 * The entries of one role, those of the area first. A sight known far and wide
 * may still come before an unknown one inside; a table or a shop may not, since
 * every quarter has its own.
 */
function areaFirst(entries, area, { sights = false, isFallback = () => false, covers = () => true } = {}) {
  if (!area) return entries;
  const weight = (entry) => {
    const outside = kmOutside(area, entry.candidate);
    const way = outside ? LEAVING_IT * (1 + outside) : 0;
    return sights ? way - (entry.significance_rank || 0) : way;
  };
  return entries
    .map((entry, index) => ({ entry, index, tier: isFallback(entry) ? 2 : covers(entry) ? 0 : 1, weight: weight(entry) }))
    .sort((a, b) => a.tier - b.tier || a.weight - b.weight || a.index - b.index)
    .map(({ entry }) => entry);
}

module.exports = { areaFirst, kmOutside, namedAreaOf };
