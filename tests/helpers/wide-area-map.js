'use strict';

// Bali as the map answers for it (2 January 2027, cut down to what is read),
// with an outline drawn by hand: inside its box lie towns of Java and the sea.
const BALI = [[[114.43, -8.1], [115, -8.05], [115.72, -8.4], [115.35, -8.9], [115, -8.9], [114.43, -8.2], [114.43, -8.1]]];
const ROW = { osm_type: 'relation', osm_id: 1615621, lat: '-8.2271303', lon: '115.1919203', category: 'boundary', type: 'administrative',
  addresstype: 'state', importance: 0.6459, name: 'Bali', display_name: 'Bali, Indonesien', address: { state: 'Bali', country: 'Indonesien', country_code: 'id' },
  namedetails: { name: 'Bali' }, boundingbox: ['-9.0502287', '-7.4627963', '114.4126778', '115.8324222'] };

function baliMap({ failOutline = 0 } = {}) {
  const asked = [];
  let failures = failOutline;
  return { asked, fetcher: async (raw) => {
    const url = new URL(raw);
    asked.push(url);
    const outline = url.searchParams.get('polygon_geojson') === '1' && url.pathname === '/lookup';
    if (outline && failures-- > 0) return { ok: false, status: 503, headers: { get: () => null }, json: async () => null };
    const rows = url.pathname === '/lookup' && url.searchParams.get('osm_ids') !== 'R1615621' ? [] : [outline ? { ...ROW, geojson: { type: 'Polygon', coordinates: BALI } } : ROW];
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => structuredClone(rows) };
  } };
}

module.exports = { BALI, baliMap };
