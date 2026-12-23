'use strict';

/**
 * Places that are an area rather than a door. Their map point lies inside the
 * grounds, and a gate or a ticket can keep the paths there out of the street
 * network. A walk to one may end at the street outside, a little further from
 * the point than for a door; the rest is added to the distance, never drawn.
 */
const AREA_TYPES = new Set(['park', 'garden', 'botanical_garden', 'castle', 'palace', 'fort', 'fortress', 'citadel',
  'zoo', 'theme_park', 'amusement_park', 'cemetery', 'ruins', 'archaeological_site', 'nature_reserve']);
const AREA_SNAP_KM = 0.3;
const DOOR_SNAP_KM = 0.1;

const pointKey = point => `${Number(point?.lat).toFixed(6)},${Number(point?.lng).toFixed(6)}`;

/** The map points of the given places that are areas. */
function areaPointsOf(records) {
  const points = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (AREA_TYPES.has(String(record?.type || '').toLowerCase().replace(/[-\s]+/g, '_')) &&
        Number.isFinite(record.lat) && Number.isFinite(record.lng)) points.add(pointKey(record));
  }
  return points;
}

/** How far from its street a walk to this point may end. */
const snapLimitKm = point => (point?.area === true ? AREA_SNAP_KM : DOOR_SNAP_KM);

module.exports = { areaPointsOf, pointKey, snapLimitKm, DOOR_SNAP_KM };
