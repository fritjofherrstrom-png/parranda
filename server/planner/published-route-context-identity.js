'use strict';

const QID = /^Q[1-9]\d*$/;
const WIKIDATA_ID = /^wikidata-(Q[1-9]\d*)$/;
const OSM_ID = /^osm-(node|way|relation)-([1-9]\d*)$/;
const WIKIDATA_URL = /^https:\/\/(?:www\.)?wikidata\.org\/wiki\/(Q[1-9]\d*)$/;
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 ? value : null;

function identity(stop) {
  const ids = [stop.id, stop.place_id, stop.candidate_id].map(text).filter(Boolean);
  const qids = new Set();
  if (stop.wikidata_id != null) {
    if (typeof stop.wikidata_id !== 'string' || !QID.test(stop.wikidata_id)) return null;
    qids.add(stop.wikidata_id);
  }
  // The final server projection retains original source attribution even when
  // optional media hydration is off. Collect ALL attested identities so a
  // conflicting source never becomes an alias merely through its display Q-id.
  for (const row of Array.isArray(stop.provenance?.attribution) ? stop.provenance.attribution : []) {
    const match = typeof row?.url === 'string' ? WIKIDATA_URL.exec(row.url) : null;
    if (match) qids.add(match[1]);
  }
  for (const id of ids) {
    const match = WIKIDATA_ID.exec(id);
    if (match) qids.add(match[1]);
    else if (id.startsWith('wikidata-')) return null;
  }
  const osm = [...new Set(ids.filter(id => OSM_ID.test(id)))];
  if (qids.size > 1 || osm.length > 1) return null;
  return { ids, qid: [...qids][0] || null, osm };
}

function validGeo(stop) {
  return Number.isFinite(stop.lat) && Math.abs(stop.lat) <= 90 &&
    Number.isFinite(stop.lng) && Math.abs(stop.lng) <= 180;
}
function distanceM(a, b) {
  const rad = value => value * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}
function matches(candidate, candidateIdentity, route) {
  const other = route.identity;
  if (candidateIdentity.qid && other.qid && candidateIdentity.qid !== other.qid) return false;
  // A different explicit OSM identity is not repaired by a shared institution Q.
  if (candidateIdentity.osm.length && other.osm.length &&
      candidateIdentity.osm.some(id => !other.osm.includes(id))) return false;
  const exact = candidateIdentity.ids.some(id => other.ids.includes(id));
  const sharedQ = candidateIdentity.qid && candidateIdentity.qid === other.qid;
  return Boolean((exact || sharedQ) && distanceM(candidate, route.stop) <= 500);
}

/**
 * Final-publication metadata only. Inputs MUST be server-owned response rows,
 * never client-supplied aliases or a diagnostic/unpublished route. Source trust,
 * labels, original identity, hours and commitment verdicts remain unchanged.
 * No name/distance inference, provenance synthesis or reservoir-wide resolution.
 * Candidate.id remains the edit/pin identity; candidate_id is an additional
 * presentation identity already supported by the exact published-day schema.
 */
function reconcilePublishedRouteContext(placeStructure, published) {
  const areas = placeStructure?.district_day?.areas;
  const stops = published?.days?.[0]?.primary_route?.main_stops;
  if (!Array.isArray(areas) || !Array.isArray(stops) || !stops.length || stops.length > 6) return placeStructure;
  const route = stops.filter(stop => stop && text(stop.id) && validGeo(stop))
    .map(stop => ({ stop, identity: identity(stop) })).filter(row => row.identity);
  let changed = false;
  const nextAreas = areas.map(area => {
    if (!Array.isArray(area?.stops)) return area;
    let areaChanged = false;
    const nextStops = area.stops.map(candidate => {
      if (!candidate || !validGeo(candidate)) return candidate;
      const candidateIdentity = identity(candidate);
      if (!candidateIdentity) return candidate;
      const ids = new Set(route.filter(row => matches(candidate, candidateIdentity, row)).map(row => row.stop.id));
      if (ids.size !== 1) return candidate;
      const [id] = ids;
      // Never overwrite an existing conflicting identity, even with exact geo/Q.
      if (candidate.candidate_id != null || candidate.id === id) return candidate;
      changed = areaChanged = true;
      return { ...candidate, candidate_id: id };
    });
    return areaChanged ? { ...area, stops: nextStops } : area;
  });
  return changed ? { ...placeStructure, district_day: { ...placeStructure.district_day, areas: nextAreas } } : placeStructure;
}

module.exports = { reconcilePublishedRouteContext };
