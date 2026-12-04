'use strict';

// Pure parser for Wikivoyage listing templates (docs/SOURCE_MENTIONS.md,
// "Wikivoyage"). Used only by scripts/build-wikivoyage-mentions.js on an
// offline pages-articles dump; the server never parses wikitext.
//
// A listing is an editor-written entry in a travel guide article:
//   {{see | name=Maritiman | alt= | lat=57.7094 | long=11.9605 | wikidata=Q3293750 | ... }}
//   {{listing | type=eat | name=... }}
// Only See/Do/Buy/Eat/Drink listings are kept: those are the places a walking
// day visits. Sleep and Go (lodging, transport) are not Parranda stops.

const LISTING_TYPES = Object.freeze(['see', 'do', 'buy', 'eat', 'drink']);
const QID = /^Q[1-9]\d{0,11}$/;
const MAX_NAME = 160;
const MAX_ALTS = 3;

/** Splits the top-level `|` parameters of a template body, honouring nested {{ }} and [[ ]]. */
function splitParams(body) {
  const parts = [];
  let depthT = 0, depthL = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === '{{') { depthT++; i++; continue; }
    if (two === '}}') { depthT = Math.max(0, depthT - 1); i++; continue; }
    if (two === '[[') { depthL++; i++; continue; }
    if (two === ']]') { depthL = Math.max(0, depthL - 1); i++; continue; }
    if (body[i] === '|' && depthT === 0 && depthL === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  return parts;
}

/** Yields { name, body } for every top-level template in wikitext (balanced braces only). */
function* templates(text) {
  let i = 0;
  while ((i = text.indexOf('{{', i)) !== -1) {
    let depth = 0, j = i;
    for (; j < text.length - 1; j++) {
      if (text[j] === '{' && text[j + 1] === '{') { depth++; j++; continue; }
      if (text[j] === '}' && text[j + 1] === '}') { depth--; j++; if (depth === 0) break; }
    }
    if (depth !== 0) return; // unbalanced tail: stop, never guess
    const inner = text.slice(i + 2, j - 1);
    const bar = inner.indexOf('|');
    const name = (bar === -1 ? inner : inner.slice(0, bar)).trim().toLowerCase();
    yield { name, body: bar === -1 ? '' : inner.slice(bar + 1) };
    i = j + 1;
  }
}

/** Plain text from a short wikitext value; null when markup remains that we cannot read. */
function plain(value) {
  if (typeof value !== 'string') return null;
  let text = value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/<[^>]{0,200}>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || /[{}[\]<>|]/.test(text) || /[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

function coordinate(value, limit) {
  if (typeof value !== 'string' || !/^\s*-?\d{1,3}(?:\.\d+)?\s*$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? Number(number.toFixed(6)) : null;
}

function isoDay(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

/**
 * Listings of one article. Each is { type, name, alt[], qid, lat, lng, address, lastedit }.
 * A listing without a readable name, or with neither a QID nor coordinates,
 * cannot be bound to a physical place and is dropped.
 */
function parseListings(wikitext) {
  const out = [];
  if (typeof wikitext !== 'string' || !wikitext.includes('{{')) return out;
  for (const template of templates(wikitext)) {
    const params = {};
    for (const part of splitParams(template.body)) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim().toLowerCase();
      if (!Object.hasOwn(params, key)) params[key] = part.slice(eq + 1).trim();
    }
    const type = template.name === 'listing' ? String(params.type || '').trim().toLowerCase() : template.name;
    if (!LISTING_TYPES.includes(type)) continue;
    const name = plain(params.name);
    if (!name || name.length > MAX_NAME) continue;
    const lat = coordinate(params.lat, 90);
    const lng = coordinate(params.long ?? params.lon ?? params.lng, 180);
    const hasPoint = lat !== null && lng !== null && !(lat === 0 && lng === 0);
    const qid = QID.test(String(params.wikidata || '').trim()) ? String(params.wikidata).trim() : null;
    if (!hasPoint && !qid) continue;
    const alt = String(params.alt || '').split(/[;,]|\s+or\s+/)
      .map(plain).filter(item => item && item.length <= MAX_NAME && item !== name).slice(0, MAX_ALTS);
    const address = plain(params.address);
    out.push({
      type, name, alt, qid,
      lat: hasPoint ? lat : null, lng: hasPoint ? lng : null,
      address: address && address.length <= 160 ? address : null,
      lastedit: isoDay(params.lastedit),
    });
  }
  return out;
}

module.exports = { parseListings, splitParams, plain, LISTING_TYPES };
