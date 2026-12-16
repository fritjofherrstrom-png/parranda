'use strict';

// A deliberately small present-tense reader, not lifecycle inference or news
// discovery. The institution may still operate elsewhere. This fact concerns
// only ordinary visits at the exact mapped physical site and visit function.
const { createHash } = require('node:crypto');
const { parse } = require('parse5');
const CONTRACT = 'physical-site-ordinary-visit-v1';
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const TYPES = new Set(['museum', 'gallery']);
const hash = value => createHash('sha256').update(value).digest('hex');
const words = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
function website(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || url.search) return null;
    url.protocol = 'https:'; url.hash = ''; url.hostname = url.hostname.replace(/^www\./, '');
    return url.toString();
  } catch { return null; }
}
function siteVisitIdentityKey(record) {
  const address = record?.source_address;
  const name = words(record?.name || record?.label), url = website(record?.website);
  if (!TYPES.has(record?.type) || !name || !url || !words(address?.street) || !words(address?.house_number)) return null;
  return hash(JSON.stringify([CONTRACT, url, name, record.type, words(address.street), words(address.house_number)]));
}
const attr = (node, name) => node.attrs?.find(a => a.name === name)?.value || '';
function visible(node) {
  return !['script', 'style', 'nav', 'header', 'footer', 'form', 'noscript', 'template'].includes(node.tagName) &&
    !node.attrs?.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'));
}
function walk(node, fn) {
  if (!visible(node)) return;
  fn(node); for (const child of node.childNodes || []) walk(child, fn);
}
function text(node) {
  if (!visible(node)) return '';
  if (node.nodeName === '#text') return node.value || '';
  return (node.childNodes || []).map(text).join(' ').replace(/\s+/g, ' ').trim();
}
function isCurrentClosure(quote, type) {
  const subject = type === 'museum' ? '(?:the museum|museet)' : '(?:the gallery|galleriet)';
  return new RegExp(`^${subject} (?:is (?:currently|temporarily) closed for (?:ordinary|regular|public) visits|är (?:tills vidare|för närvarande|tillfälligt) stängt för (?:ordinarie|vanliga|publika) besök)[.!]?$`, 'iu').test(quote);
}
function parseSiteVisitStatus(html, record, sourceUrl) {
  const identity = siteVisitIdentityKey(record);
  if (!identity) return null;
  // The caller supplies only the entry page or its one allowed same-origin
  // contact hop. Canonical apex/www is the sole hostname equivalence.
  const source = website(sourceUrl), entry = website(record.website);
  if (!source || new URL(source).origin !== new URL(entry).origin) return null;
  const document = parse(String(html)), units = [];
  walk(document, node => { if (node.tagName) units.push(node); });
  // Visible datelines are just as historical as <time>/metadata. This reader
  // intentionally declines dated prose rather than turning a fresh fetch into
  // evidence that an old announcement is still current. A narrowly stated
  // planned reopening does not activate the site or date its current closure.
  let context = text(document);
  for (const paragraph of units.filter(n => n.tagName === 'p')) {
    const value = text(paragraph);
    if (/^(?:Reopening is planned for|Återöppning planeras till) (?:\d{4}-\d{2}-\d{2}|(?:summer|sommaren) \d{4})[.!]?$/iu.test(value)) {
      context = context.replace(value, '');
    }
  }
  if (/\b(?:published|posted|updated|publicerad|publicerat|uppdaterad|uppdaterat|archived|outdated|arkiverad|arkiverat|inaktuell)\b|\b(?:no longer current|out of date|inte längre aktuell)\b|\b(?:19|20)\d{2}\b/iu.test(context)) return null;
  // Dated articles cannot certify a continuing current state. Even a fresh
  // fetch of an old announcement is not a new operational observation.
  if (units.some(n => (n.tagName === 'meta' && /(?:published|modified|date)/i.test(attr(n, 'property') || attr(n, 'name'))) ||
      (n.tagName === 'time' && /\b\d{4}-\d{2}-\d{2}\b/.test(attr(n, 'datetime') || text(n))) ||
      attr(n, 'itemprop') === 'datePublished')) return null;
  const containers = new Set(['section', 'article', 'div', 'li']);
  const facts = [];
  for (const unit of units.filter(n => containers.has(n.tagName))) {
    const children = []; walk(unit, n => { if (n !== unit && n.tagName) children.push(n); });
    if (children.some(n => containers.has(n.tagName)) || text(unit).length > 4000) continue;
    let dated = false;
    for (let ancestor = unit; ancestor; ancestor = ancestor.parentNode) {
      if (ancestor.tagName === 'main' || ancestor.tagName === 'body') break;
      walk(ancestor, n => { if (n.tagName === 'time' || attr(n, 'itemprop') === 'datePublished') dated = true; });
    }
    if (dated) continue;
    const headings = children.filter(n => /^h[1-6]$/.test(n.tagName));
    if (headings.length !== 1 || words(text(headings[0])) !== words(record.name || record.label)) continue;
    const addresses = children.filter(n => n.tagName === 'address' || n.tagName === 'p')
      .filter(n => words(text(n)) === words(record.source_address.street + ' ' + record.source_address.house_number));
    if (addresses.length !== 1 || children.filter(n => n.tagName === 'address').length > 1) continue;
    const paragraphs = children.filter(n => n.tagName === 'p').map(text);
    // Contradictory current claims in the same card are unresolved, not a veto.
    if (paragraphs.some(p => /\bis (?:(?:currently|temporarily|now) )?open\b|är (?:(?:för närvarande|tills vidare|nu) )?öppet/iu.test(p))) continue;
    const closures = paragraphs.filter(p => isCurrentClosure(p, record.type));
    if (closures.length !== 1) continue;
    const quote = closures[0];
    facts.push({ contract: CONTRACT, status: 'ordinary_visit_unavailable', scope: 'physical_site',
      visit_function: record.type, identity_key: identity, address: { ...record.source_address },
      entry_url: record.website, source_url: sourceUrl, quote, quote_sha256: hash(quote),
      validity: 'current_until_reobserved' });
  }
  return facts.length === 1 ? facts[0] : null;
}
function validSiteVisitStatus(fact, record, now = Date.now()) {
  if (!fact || fact.contract !== CONTRACT || fact.status !== 'ordinary_visit_unavailable' ||
      fact.scope !== 'physical_site' || fact.visit_function !== record?.type ||
      fact.validity !== 'current_until_reobserved' || !siteVisitIdentityKey(record) ||
      fact.identity_key !== siteVisitIdentityKey(record) ||
      siteVisitIdentityKey({ ...record, website: fact.entry_url, source_address: fact.address }) !== fact.identity_key ||
      typeof fact.quote !== 'string' || !isCurrentClosure(fact.quote, record.type) || fact.quote_sha256 !== hash(fact.quote)) return false;
  const source = website(fact.source_url), entry = website(fact.entry_url);
  const observed = Date.parse(fact.observed_at), until = Date.parse(fact.valid_until);
  return Boolean(source && entry && new URL(source).origin === new URL(entry).origin &&
    Number.isFinite(observed) && observed <= now && now < until && until - observed === MAX_AGE_MS);
}
module.exports = { SITE_VISIT_CONTRACT: CONTRACT, SITE_VISIT_MAX_AGE_MS: MAX_AGE_MS,
  SITE_VISIT_TYPES: TYPES, siteVisitIdentityKey, parseSiteVisitStatus, validSiteVisitStatus };
