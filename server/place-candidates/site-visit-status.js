'use strict';

// A deliberately small present-tense reader, not lifecycle inference or news
// discovery. The institution may still operate elsewhere. This fact concerns
// only ordinary visits at the exact mapped physical site and visit function.
const { createHash } = require('node:crypto');
const { parse } = require('parse5');
const CONTRACT = 'physical-site-visit-v2';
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
// This lane does not prove a closure at the former address. It only records
// that the current operator's own primary visitor content contradicts the map.
function currentElsewhere(quote, record) {
  const name = words(record.name || record.label);
  const value = words(quote);
  const possessives = [name.endsWith('s') ? name : name + 's', name + ' s'];
  return possessives.some(subject => {
    if (!value.startsWith(subject + ' ')) return false;
    const rest = value.slice(subject.length + 1);
    return /^verksamhet med utstallningar projekt och pedagogisk verksamhet bedrivs i vantan pa nya lokaler pa [a-z][a-z0-9 ]{2,300}$/.test(rest) ||
      /^exhibitions projects and educational activities are currently held at [a-z][a-z ]{2,100} while awaiting new premises$/.test(rest);
  });
}
function strictUrl(value) {
  try {
    if (/[?#]/.test(String(value)) || /^https:\/\/[^/?#]*:\d+(?:[/?#]|$)/i.test(String(value))) return null;
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u.href : null;
  }
  catch { return null; }
}
function validAliasEdge(edge, entry, source) {
  const from = strictUrl(edge?.from), to = strictUrl(edge?.to);
  return !!(from && to && [301, 308].includes(edge.status) && from === entry && to === source &&
    new URL(from).origin === new URL(to).origin && new URL(from).pathname !== new URL(to).pathname);
}
function addressLines(node) {
  if (!visible(node)) return '';
  if (node.nodeName === '#text') return node.value || '';
  if (node.tagName === 'br') return '\n';
  const value = (node.childNodes || []).map(addressLines).join('');
  return ['p', 'div', 'address'].includes(node.tagName) ? '\n' + value + '\n' : value;
}
function addressFromQuote(quote) {
  const matches = String(quote).split(/\n/).map(line => line.trim().replace(/\s+/g, ' '))
    .map(line => line.match(/^([\p{L}][\p{L} .:'’–-]{1,100}?)\s+(\d{1,4}[a-z]?)$/iu)).filter(Boolean);
  return matches.length === 1 ? { street: matches[0][1].trim(), house_number: matches[0][2] } : null;
}
function sameAddress(a, b) {
  return !!(a && b && words(a.street) === words(b.street) && words(a.house_number) === words(b.house_number));
}
function distinctHouseNumbers(a, b) {
  // Street spelling alone cannot establish a different physical destination
  // (e.g. Lane/Ln or S:t/Sankt). This narrow conflict lane also requires two
  // explicit, unambiguously different supported house numbers.
  const number = value => /^\s*\d{1,4}\s*[a-z]?\s*$/i.test(String(value || ''))
    ? words(value).replace(/ /g, '').replace(/^0+(?=\d)/, '') : null;
  const left = number(a?.house_number), right = number(b?.house_number);
  return !!(left && right && left !== right);
}
function datedStructuredDocument(document) {
  // Scripts are not visible prose. Inspect them separately, without treating
  // their text as an identity/address claim or silently losing article dates.
  const nodes = [document];
  while (nodes.length) {
    const node = nodes.pop();
    nodes.push(...(node.childNodes || []));
    if (node.tagName !== 'script' || attr(node, 'type').toLowerCase() !== 'application/ld+json') continue;
    let value;
    try { value = JSON.parse((node.childNodes || []).map(n => n.value || '').join('')); }
    catch { return true; } // Ambiguous structured provenance is not current proof.
    const values = [value]; let visited = 0;
    while (values.length) {
      if (++visited > 2000) return true;
      const object = values.pop();
      if (!object || typeof object !== 'object') continue;
      const types = [].concat(object['@type'] || []);
      // A WebPage creation timestamp is not an article's publication date.
      // Reject typed editorial documents (and untyped publication metadata),
      // while allowing a persistent visitor page to retain its creation date.
      if ((!types.length && object.datePublished) || types.some(t => /(?:^|[/:])(?:Article|NewsArticle|BlogPosting)$/i.test(String(t)))) return true;
      values.push(...Object.values(object));
    }
  }
  return false;
}
function parseVisitLocationConflict(html, record, sourceUrl, acquisitionEdge) {
  const identity = siteVisitIdentityKey(record), entry = strictUrl(record?.website), source = strictUrl(sourceUrl);
  if (!identity || !entry || !source || (entry !== source && !validAliasEdge(acquisitionEdge, entry, source))) return null;
  const document = parse(String(html)), units = [];
  walk(document, node => { if (node.tagName) units.push(node); });
  const canonicals = units.filter(n => n.tagName === 'link' && attr(n, 'rel').split(/\s+/).includes('canonical'));
  if (canonicals.length !== 1 || strictUrl(attr(canonicals[0], 'href')) !== source) return null;
  const marker = n => n.tagName === 'main' || attr(n, 'itemprop').split(/\s+/).includes('articleBody') ||
    attr(n, 'class').split(/\s+/).includes('entry-content');
  // Nested main > entry-content is one primary, siblings are not. Never join
  // independent primary content or branch-card fragments into an assertion.
  const primaries = units.filter(marker).filter(n => !units.some(other => other !== n && marker(other) && (() => {
    for (let p = other.parentNode; p; p = p.parentNode) if (p === n) return true;
    return false;
  })()));
  if (primaries.length !== 1) return null;
  const primary = primaries[0], own = [];
  // An inner primary marker cannot promote a list card, sidebar or disclosure
  // to a current institutional page. Keep all of its enclosing provenance.
  for (let ancestor = primary; ancestor; ancestor = ancestor.parentNode) {
    if (['li', 'aside', 'details'].includes(ancestor.tagName) ||
        /(?:^|[\s_-])(?:card|related|news|archive|grid-item|post-type)(?:$|[\s_-])/.test(attr(ancestor, 'class'))) return null;
  }
  if (datedStructuredDocument(document)) return null;
  walk(primary, n => { if (n.tagName) own.push(n); });
  const boundary = n => ['article', 'section', 'li', 'aside'].includes(n.tagName) ||
    /(?:^|[\s_-])(?:card|related|news|archive|grid-item|post-type)(?:$|[\s_-])/.test(attr(n, 'class'));
  const inOwnScope = n => {
    for (let p = n.parentNode; p && p !== primary; p = p.parentNode) if (boundary(p)) return false;
    return true;
  };
  const scoped = own.filter(inOwnScope);
  const stale = /\b(?:published|posted|publicerad|publicerat|archived|outdated|arkiverad|arkiverat|inaktuell)\b|\b(?:no longer current|out of date|inte längre aktuell)\b|\b(?:19|20)\d{2}\b/iu;
  // Publication dates (not generic CMS modification times) date the article.
  if (units.some(n => n.tagName === 'meta' && /(?:published_time|datePublished)/i.test(attr(n, 'property') || attr(n, 'itemprop') || attr(n, 'name')))) return null;
  // Read only own text, not enclosing DOM text that swallows related cards.
  const ownText = (node, excluded) => {
    if (node === excluded || !visible(node) || (node !== primary && boundary(node))) return '';
    if (node.nodeName === '#text') return node.value || '';
    return (node.childNodes || []).map(n => ownText(n, excluded)).join(' ');
  };
  if (stale.test(ownText(primary))) return null;
  for (let p = primary.parentNode; p; p = p.parentNode) {
    if (['article', 'section'].includes(p.tagName)) {
      let dated = false;
      const inspectContext = node => {
        if (node === primary || !visible(node) || boundary(node)) return;
        if (node.tagName === 'time' || attr(node, 'itemprop') === 'datePublished') dated = true;
        for (const child of node.childNodes || []) inspectContext(child);
      };
      for (const child of p.childNodes || []) inspectContext(child);
      const surrounding = (p.childNodes || []).map(n => ownText(n, primary)).join(' ');
      if (dated || stale.test(surrounding)) return null;
    }
  }
  if (scoped.some(n => n.tagName === 'time' || attr(n, 'itemprop') === 'datePublished')) return null;
  // The institutional description is primary prose, not a branch/list card.
  const statements = scoped.filter(n => n.tagName === 'p' && n.parentNode === primary && currentElsewhere(text(n), record));
  if (statements.length !== 1) return null;
  const openSubject = `${words(record.name || record.label)}|the museum|the gallery|museet|galleriet`;
  const opening = new RegExp(`^(?:${openSubject}) (?:is (?:(?:currently|now) )?open|ar (?:(?:for narvarande|nu) )?oppet)\\b`);
  if (scoped.some(n => n.tagName === 'p' && opening.test(words(text(n))))) return null;
  // Any explicit current opening for this exact name AND full mapped address
  // contradicts the conflict. It is unresolved rather than negative evidence.
  if (own.some(n => ['section', 'article', 'div', 'li'].includes(n.tagName) && text(n).length < 2000 &&
    words(text(n)).includes(words(record.name || record.label)) &&
    (' ' + words(text(n)) + ' ').includes(' ' + words(record.source_address.street + ' ' + record.source_address.house_number) + ' ') &&
    /\bis (?:(?:currently|now) )?open\b|är (?:(?:för närvarande|nu) )?öppet/iu.test(text(n)))) return null;
  const headings = scoped.filter(n => /^h[1-6]$/.test(n.tagName) && /^(?:adress|besöksadress|address|visitor address)$/iu.test(text(n)));
  if (headings.length !== 1) return null;
  const heading = headings[0], siblings = heading.parentNode.childNodes;
  // Preserve address ownership through wrappers. A nested Address label under
  // any other local heading is not implicitly the institution's visitor site.
  // The page's exact institutional title is the only allowed enclosing owner.
  for (let child = heading, parent = heading.parentNode; parent; child = parent, parent = parent.parentNode) {
    const preceding = (parent.childNodes || []).slice(0, parent.childNodes.indexOf(child));
    const owners = preceding.flatMap(sibling => {
      const headings = []; let bodyText = false;
      const inspect = node => {
        // A local section header carries ownership even though global site
        // headers are not allowed to supply the visit fact itself.
        if (!visible(node) && node.tagName !== 'header') return;
        if (/^h[1-6]$/.test(node.tagName)) { headings.push(node); return; }
        if (node.nodeName === '#text' && node.value.trim()) bodyText = true;
        for (const nested of node.childNodes || []) inspect(nested);
      };
      inspect(sibling);
      // Heading-only wrappers are transparent. With real body content this
      // is a sibling section: only a higher outline heading can own Address.
      return bodyText ? headings.filter(h => Number(h.tagName[1]) < Number(heading.tagName[1])) : headings;
    });
    if (owners.some(owner => words(text(owner)) !== words(record.name || record.label))) return null;
    if (parent === primary) break;
  }
  const block = siblings.slice(siblings.indexOf(heading) + 1).find(n => n.tagName);
  if (!block || !['div', 'p', 'address'].includes(block.tagName) || text(block).length > 500) return null;
  const addressQuote = addressLines(block).split('\n').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n');
  const address = addressFromQuote(addressQuote);
  if (!address || !distinctHouseNumbers(address, record.source_address)) return null;
  const quote = text(statements[0]);
  return { contract: CONTRACT, status: 'visit_location_conflict', scope: 'physical_site', visit_function: record.type,
    identity_key: identity, address: { ...record.source_address }, current_address: address,
    entry_url: record.website, source_url: sourceUrl, self_canonical_url: sourceUrl,
    ...(acquisitionEdge ? { acquisition_edge: { ...acquisitionEdge } } : {}),
    quote, quote_sha256: hash(quote), current_address_quote: addressQuote, current_address_quote_sha256: hash(addressQuote),
    validity: 'current_until_reobserved' };
}
function parseSiteVisitStatus(html, record, sourceUrl) {
  const conflict = parseVisitLocationConflict(html, record, sourceUrl);
  if (conflict) return conflict;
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
  const conflict = fact?.status === 'visit_location_conflict';
  if (!fact || fact.contract !== CONTRACT || !['ordinary_visit_unavailable', 'visit_location_conflict'].includes(fact.status) ||
      fact.scope !== 'physical_site' || fact.visit_function !== record?.type ||
      fact.validity !== 'current_until_reobserved' || !siteVisitIdentityKey(record) ||
      fact.identity_key !== siteVisitIdentityKey(record) ||
      siteVisitIdentityKey({ ...record, website: fact.entry_url, source_address: fact.address }) !== fact.identity_key ||
      typeof fact.quote !== 'string' || !(conflict ? currentElsewhere(fact.quote, record) : isCurrentClosure(fact.quote, record.type)) || fact.quote_sha256 !== hash(fact.quote)) return false;
  if (conflict && (fact.self_canonical_url !== fact.source_url ||
      !strictUrl(fact.source_url) || !strictUrl(fact.entry_url) ||
      (fact.entry_url !== fact.source_url && !validAliasEdge(fact.acquisition_edge, fact.entry_url, fact.source_url)) ||
      typeof fact.current_address_quote !== 'string' || fact.current_address_quote_sha256 !== hash(fact.current_address_quote) ||
      !sameAddress(addressFromQuote(fact.current_address_quote), fact.current_address) || !distinctHouseNumbers(fact.current_address, record.source_address))) return false;
  const source = website(fact.source_url), entry = website(fact.entry_url);
  const observed = Date.parse(fact.observed_at), until = Date.parse(fact.valid_until);
  return Boolean(source && entry && new URL(source).origin === new URL(entry).origin &&
    Number.isFinite(observed) && observed <= now && now < until && until - observed === MAX_AGE_MS);
}
module.exports = { SITE_VISIT_CONTRACT: CONTRACT, SITE_VISIT_MAX_AGE_MS: MAX_AGE_MS,
  SITE_VISIT_TYPES: TYPES, siteVisitIdentityKey, parseSiteVisitStatus, parseVisitLocationConflict, validSiteVisitStatus };
