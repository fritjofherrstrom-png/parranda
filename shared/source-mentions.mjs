/**
 * Source mentions: which independent publications mention or list a stop
 * (docs/SOURCE_MENTIONS.md). Bounded display/transport contract shared by the
 * server producers, the published-day reader and the UI. It is NOT
 * certification: the server re-derives every row from its producers before
 * a day is shared. Map registries (OSM, Overture, Wikidata) prove existence
 * and are never mentions. No ratings, ranks or endorsement claims.
 */
export const MAX_SOURCE_MENTIONS = 8;
export const SOURCE_MENTION_KINDS = Object.freeze(['encyclopedia', 'travel_guide', 'local_authority', 'local_editorial', 'editorial', 'event_calendar']);
export const SOURCE_MENTION_BINDINGS = Object.freeze(['qid', 'name', 'source_identity']);
const FIELDS = ['producer_id', 'publisher_id', 'publisher', 'kind', 'title', 'url', 'lang', 'license', 'attribution',
  'published_on', 'updated_on', 'checked_on', 'independence', 'sponsorship', 'binding'];
const BINDING = ['label', 'lat', 'lng', 'via'];

const object = value => !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const token = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
const keys = (value, names) => object(value) && Object.keys(value).length === names.length &&
  Object.keys(value).every(key => names.includes(key) && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && !value.startsWith('0000') &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const nullable = (value, check) => value === null || check(value);
const point = value => typeof value?.lat === 'number' && Number.isFinite(value.lat) && Math.abs(value.lat) <= 90 &&
  typeof value?.lng === 'number' && Number.isFinite(value.lng) && Math.abs(value.lng) <= 180;

/** A public https page: no credentials, port, query or fragment, no private or test host. */
export function isPublicMentionUrl(value) {
  if (!text(value, 1000) || /[\u0000- \u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port &&
      url.hostname.includes('.') && !/^[\d.]+$/.test(url.hostname) && !url.hostname.includes(':') && !url.hostname.endsWith('.') &&
      !/(?:^|\.)(?:localhost|local|localdomain|internal|invalid|test|example|home\.arpa)$/.test(url.hostname);
  } catch { return false; }
}

function validMention(row, place) {
  if (!keys(row, FIELDS) || !token(row.producer_id) || !token(row.publisher_id) || !text(row.publisher, 120) ||
      !SOURCE_MENTION_KINDS.includes(row.kind) || !text(row.title, 240) || !isPublicMentionUrl(row.url) ||
      !nullable(row.lang, value => typeof value === 'string' && /^[a-z]{2,3}$/.test(value)) ||
      !nullable(row.license, value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+-]{0,39}$/.test(value)) ||
      !nullable(row.attribution, value => text(value, 160)) ||
      !nullable(row.published_on, date) || !nullable(row.updated_on, date) || !date(row.checked_on) ||
      (row.published_on && row.updated_on && row.updated_on < row.published_on) ||
      (row.updated_on && row.updated_on > row.checked_on) || (row.published_on && row.published_on > row.checked_on) ||
      !['independent', 'not_independent', 'unknown'].includes(row.independence) ||
      !['sponsored', 'not_sponsored', 'unknown'].includes(row.sponsorship)) return false;
  const binding = row.binding;
  return keys(binding, BINDING) && text(binding.label, 500) && point(binding) && point(place) &&
    SOURCE_MENTION_BINDINGS.includes(binding.via) &&
    binding.label === (place.label || place.name) && binding.lat === place.lat && binding.lng === place.lng;
}

/**
 * The stop's mentions, or [] when anything is off. Invalid metadata hides
 * this optional disclosure; it never repairs facts or changes the route.
 */
export function readSourceMentions(value, place) {
  try {
    if (!Array.isArray(value) || value.length > MAX_SOURCE_MENTIONS) return [];
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, String(i)), 'value')) return [];
    }
    if (!value.every(row => validMention(row, place))) return [];
    // One row per publisher: the count is of independent publishers, not pages.
    if (new Set(value.map(row => row.publisher_id)).size !== value.length || new Set(value.map(row => row.url)).size !== value.length) return [];
    return value;
  } catch { return []; }
}
