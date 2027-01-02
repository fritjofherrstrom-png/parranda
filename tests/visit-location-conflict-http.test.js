'use strict';
require('./helpers/no-live-network');
require('./helpers/file-deadline');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const http = require('node:http');
const { buildApp } = require('../server/app');
const { createOperatorVisitEnricher, parseOperatorVisitEvidence } = require('../server/place-candidates/operator-visit-evidence');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { composeOpenDataLoaders } = require('../server/place-candidates/open-data-loader');
const { createExternalOpenProvider } = require('../server/place-candidates/external-open-provider');
const { evaluateOperationalViability } = require('../server/place-candidates/operational-viability');
const { resolveCandidateIdentity } = require('../server/candidates/entity-resolution');
const fixture = path.join(__dirname, 'fixtures/visit-location-conflict');
const manifest = JSON.parse(fs.readFileSync(path.join(fixture, 'manifest.json')));
const raw = gunzipSync(fs.readFileSync(path.join(fixture, manifest.file)));
const hash = v => createHash('sha256').update(v).digest('hex');
assert.equal(hash(raw), manifest.sha256);
assert.equal(raw.length, manifest.bytes);
const htmlResponse = html => new Response(html, { headers: { 'content-type': 'text/html' } });
const dns = async () => [{ address: '93.184.216.34', family: 4 }];
// Reconstructed trusted mapped row, not recovered historical provider metadata.
const original = { id: 'osm-way-396133930', name: 'Gotlands konstmuseum', type: 'museum',
  lat: 57.63942415, lng: 18.293629550000002, website: manifest.entry_url,
  source_address: { street: 'S:t Hansgatan', house_number: '21' },
  sources: [{ provider: 'osm', family: 'map', tier: 'inferred', url: 'https://www.openstreetmap.org/way/396133930' },
    { provider: 'wikidata', family: 'knowledge', tier: 'inferred', url: 'https://www.wikidata.org/wiki/Q10507692' }] };
const variants = [original,
  { ...original, id: 'fictional-a', name: 'Alder Museum', website: 'https://alder.example/old', lat: 55.6, lng: 13,
    source_address: { street: 'Birch Lane', house_number: '73' } },
  { ...original, id: 'fictional-b', name: 'Lärkans Galleri', type: 'gallery', website: 'https://larkan.example/archive-place', lat: 59.3, lng: 18,
    source_address: { street: 'Ängsvägen', house_number: '42' } }];
function fictionalRaw(row) {
  return raw.toString().replaceAll('Gotlands Konstmuseum', row.name).replaceAll('Gotlands konstmuseum', row.name)
    .replaceAll('S:t Hansgatan', row.source_address.street).replaceAll('Fornsalen', 'Cedar Collections')
    .replaceAll('Strandgatan 14', 'Pine Road 8').replaceAll('Gotlands Museum', 'Cedar Collections')
    .replaceAll('https://www.gotlandsmuseum.se/besoksmal/konstmuseet/', alias(row))
    .replaceAll('www.gotlandsmuseum.se', new URL(row.website).hostname).replaceAll('Gotland', 'Fictional Region').replaceAll('Visby', 'Fictional Town');
}
const alias = row => row === original ? manifest.url : new URL('/current-place/', row.website).href;
function makeEnricher(row, html, { status = 301, location = alias(row), resolveHost = dns, aliasResponse, cache = createSourceCache() } = {}) {
  const calls = [], pins = [];
  const enrich = createOperatorVisitEnricher({ cache, hoursCache: createSourceCache(), resolveHost,
    fetcher: async (url, options) => { calls.push(url); pins.push(options.validatedAddresses);
      if (url === row.website) return new Response(null, { status, headers: { location } });
      return aliasResponse ? aliasResponse(url) : htmlResponse(html);
    } });
  return { enrich, calls, pins };
}
async function publish(row, html, { baseline = false, branch = false, ...options } = {}) {
  const host = { ...row, id: 'osm-way-455294754', name: row === original ? 'Fornsalen' : 'Cedar Collections',
    lat: row.lat + 0.001, website: undefined, source_address: { street: row === original ? 'Strandgatan' : 'Pine Road', house_number: row === original ? '14' : '8' } };
  const unknown = { ...row, id: 'unknown-culture', name: 'Willow Arts', lat: row.lat + 0.002, website: undefined,
    source_address: { street: 'Willow Road', house_number: '9' } };
  const rows = [row, host, unknown, { ...row, id: 'a-directory-twin', website: undefined }];
  if (branch) rows.push({ ...row, id: 'other-branch', lat: row.lat + 0.0002, source_address: { street: 'Oak Street', house_number: '9' } });
  const loader = async () => rows;
  const acquisition = makeEnricher(row, html, options);
  loader.enrich = baseline ? async rows => rows : acquisition.enrich;
  const server = buildApp({ openDataLoader: composeOpenDataLoaders(loader, async () => []), reviewedPlaceSource: null, eventSupply: null,
    clock: () => new Date('2026-12-17T17:00:00Z'), weatherProvider: async () => ({ condition: 'sun', maxTemp: 18,
      timezone_resolution: { timezone: 'Europe/Stockholm', timezone_source: 'weather_provider_auto', utc_offset_seconds: 3600 } }) }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const body = JSON.stringify({ lat: row.lat, lng: row.lng, dates: ['2026-12-17'], preferences: ['culture'],
      day_rhythm: 'full', distance_mode: 'no_limit', experimental_agnostic_route_output: 1, include_external_candidates: 1, agnostic_engine_compose: 1 });
    const result = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: server.address().port, agent: false, method: 'POST',
        path: '/api/route-recommendations?lang=en', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), Prefer: 'respond-async' } }, res => {
        let data = ''; res.on('data', chunk => data += chunk); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      });
      req.setTimeout(15000, () => req.destroy(new Error('loopback deadline'))); req.on('error', reject); req.end(body);
    });
    assert.equal(result.status, 200);
    const stops = result.body.days?.[0]?.primary_route?.main_stops || [];
    assert.ok(stops.some(s => s.label === host.name), 'separate host survives');
    assert.ok(stops.some(s => s.label === unknown.name), 'unknown-hours culture survives');
    return { stops, ...acquisition };
  } finally { await new Promise(resolve => server.close(resolve)); }
}
for (const row of variants) {
  test(`HTTP source replay excludes contradicted mapped site, not host/unknown: ${row.name}`, { timeout: 25000 }, async () => {
    const html = row === original ? raw : fictionalRaw(row);
    const before = await publish(row, html, { baseline: true });
    assert.ok(before.stops.some(s => s.label === row.name), 'old no-op baseline exposes mapped site');
    const after = await publish(row, html);
    assert.ok(!after.stops.some(s => s.label === row.name), 'mapped visit location unresolved; must not publish');
    if (row === original && process.env.PARRANDA_LOCATION_REPLAY_EVIDENCE) {
      const directory = process.env.PARRANDA_LOCATION_REPLAY_EVIDENCE;
      const [enriched] = await makeEnricher(row, raw).enrich([row]);
      fs.writeFileSync(path.join(directory, 'source-replay.json'), JSON.stringify({ scope: manifest.scope, manifest,
        reconstructed_trusted_mapped_row: row, fact: enriched.operator_visit_evidence,
        before_stops: before.stops, after_stops: after.stops, acquisition: after.calls }, null, 2));
    }
    assert.deepEqual(after.calls, [row.website, alias(row)]);
  });
}
const row = variants[1];
const quote = `${row.name}s verksamhet med utställningar, projekt och pedagogisk verksamhet bedrivs i väntan på nya lokaler, på Cedar Collections och på andra platser i samarbete med andra samhälls- och kulturaktörer.`;
const content = `<p>${quote}</p><div><h2>Adress</h2><p>Cedar Collections<br>Pine Road 8<br>123 45 Fictional Town</p></div>`;
const page = (body = content, canonical = alias(row)) => `<link rel="canonical" href="${canonical}"><main>${body}</main>`;
test('fact is conflict, never closure; bound quotes, address, edge, TTL survive normalization and dedup', async () => {
  const { enrich, calls, pins } = makeEnricher(row, page());
  const [record] = await enrich([row]); const f = record.operator_visit_evidence;
  assert.equal(f?.status, 'visit_location_conflict');
  assert.equal(f.quote, quote); assert.equal(f.quote_sha256, hash(f.quote));
  assert.equal(f.current_address_quote_sha256, hash(f.current_address_quote));
  assert.deepEqual(f.current_address, { street: 'Pine Road', house_number: '8' });
  assert.deepEqual(f.address, row.source_address); assert.equal(f.entry_url, row.website); assert.equal(f.source_url, alias(row));
  assert.deepEqual(f.acquisition_edge, { from: row.website, to: alias(row), status: 301 });
  assert.equal(Date.parse(f.valid_until) - Date.parse(f.observed_at), 21600000);
  assert.equal(record.website, row.website); assert.deepEqual(record.sources, row.sources); assert.equal(record.opening_hours, undefined);
  assert.equal(calls.length, 2); assert.ok(pins.every(p => p.length));
  const candidate = createExternalOpenProvider({ key: 'test' }, { dataset: [record] }).listCandidates()[0];
  assert.equal(evaluateOperationalViability({ candidate }).status, 'visit_location_unresolved');
  assert.equal(evaluateOperationalViability({ candidate }).route_eligible, false);
  const twin = { ...candidate, id: 'a-twin', operator_visit_evidence: undefined };
  for (const pair of [[twin, candidate], [candidate, twin]]) {
    const merged = resolveCandidateIdentity(pair).candidates;
    assert.equal(merged.length, 1); assert.equal(evaluateOperationalViability({ candidate: merged[0] }).status, 'visit_location_unresolved');
  }
  for (const change of [{ quote: 'fabricated' }, { current_address_quote: 'fabricated' }, { current_address: { street: 'Other', house_number: '7' } },
    { valid_until: new Date(0).toISOString() }, { acquisition_edge: { from: row.website, to: alias(row), status: 302 } }]) {
    assert.equal(evaluateOperationalViability({ candidate: { ...candidate, operator_visit_evidence: { ...f, ...change } } }).route_eligible, true);
  }
  const branch = { ...candidate, id: 'branch', source_address: { street: 'Pine Road', house_number: '8' } };
  assert.equal(evaluateOperationalViability({ candidate: branch }).route_eligible, true);
  assert.equal(resolveCandidateIdentity([candidate, branch]).candidates.length, 2);
});
const negatives = [
  ...['Café', 'Other Museum', 'Postadress'].flatMap(owner => ['div', 'header'].map(wrapper => [`wrapped owner heading: ${owner}/${wrapper}`, page(`<p>${quote}</p><div><${wrapper}><div><h2>${owner}</h2></div></${wrapper}><div><h3>Adress</h3><p>Pine Road 8</p></div></div>`)])),
  ['dated enclosing section', page(`<section><p>Published May 3, 2019</p><div class="entry-content">${content}</div></section>`)],
  ['same house number with alternate street spelling', page(content.replace('Pine Road 8', 'Birch Ln 73'))],
  ['entry marker nested in list card', page(`<ul><li class="card"><div class="entry-content">${content}</div></li></ul>`)],
  ['entry marker in dated details', page(`<details><summary>Archived announcement, 2019</summary><div class="entry-content">${content}</div></details>`)],
  ['entry marker itself archived', page(`<div class="entry-content archive">${content}</div>`)],
  ['nested cafe-owned address', page(`<p>${quote}</p><div><h2>Café</h2><div><h3>Adress</h3><p>Pine Road 8</p></div></div>`)],
  ['nested other museum address', page(`<p>${quote}</p><div><h2>Other Museum</h2><h3>Adress</h3><p>Other Museum<br>Pine Road 8</p></div>`)],
  ['nested postal address', page(`<p>${quote}</p><div><h2>Postadress</h2><div><h3>Adress</h3><p>Administration only<br>Pine Road 8</p></div></div>`)],
  ['generic div split fragments', page(`<div><p>${quote}</p></div><div><h2>Adress</h2><p>Pine Road 8</p></div>`)],
  ['cafe-owned generic address', page(`<p>${quote}</p><div><h2>Café</h2><h3>Adress</h3><p>Pine Road 8</p></div>`)],
  ['reception-owned generic address', page(`<p>${quote}</p><div><h2>Reception</h2><h3>Adress</h3><p>Pine Road 8</p></div>`)],
  ['div primary archive', page(`<div>Arkiverad notis. Informationen är inte längre aktuell.</div>${content}`)],
  ['div primary year', page(`<div>2019</div>${content}`)],
  ['text-dated ancestor article', `<article><p>Published May 3, 2019</p>${page()}</article>`],
  ['unqualified primary current opening', page(content + '<p>The museum is currently open for ordinary visits.</p>')],
  ['structured dated article', page() + '<script type="application/ld+json">{"@type":"Article","datePublished":"2019-01-01"}</script>'],

  ['two destinations in address', page(content.replace('Pine Road 8', 'Pine Road 8<br>Oak Street 9'))],
  ['no awaiting premises', page(content.replace('i väntan på nya lokaler, ', ''))],
  ['wrong institution', page(content.replaceAll(row.name, 'Different Museum'))],
  ['footer address', page(`<p>${quote}</p>`) + '<footer><h2>Adress</h2><p>Pine Road 8</p></footer>'],
  ['split cards', page(`<section><p>${quote}</p></section><section><h2>Adress</h2><p>Pine Road 8</p></section>`)],
  ['two primaries', page() + `<main>${content}</main>`],
  ['two addresses', page(content + '<div><h2>Adress</h2><p>Oak Street 9</p></div>')],
  ['address matches mapped', page(content.replace('Pine Road 8', 'Birch Lane 73'))],
  ['cafe', page(content.replace('Adress', 'Café address'))],
  ['reception', page(content.replace('Adress', 'Reception address'))],
  ['archived', page('<p>Archived notice. No longer current.</p>' + content)],
  ['dated', page('<time datetime="2019-01-01">2019-01-01</time>' + content)],
  ['year in primary', page('<p>Publicerad 3 maj 2019</p>' + content)],
  ['dated article', `<article><time>2019-01-01</time>${page()}</article>`],
  ['open contradiction', page(content + `<section><h2>${row.name}</h2><address>Birch Lane 73</address><p>The museum is currently open for ordinary visits.</p></section>`)],
  ['no self canonical', page().replace(/<link[^>]+>/, '')],
  ['unrelated canonical', page(content, new URL('/unrelated', row.website).href)],
  ['closure on changed path', page(`<section><h2>${row.name}</h2><address>Birch Lane 73</address><p>The museum is currently closed for ordinary visits.</p></section>`)],
];
for (const [label, html] of negatives) test(`HTTP abstains: ${label}`, { timeout: 25000 }, async () => {
  const { stops, calls } = await publish(row, html);
  assert.ok(stops.some(s => s.label === row.name), label); assert.ok(calls.length <= 2);
});
test('dated CMS teaser siblings do not date the primary visitor content', async () => {
  const html = `<link rel="canonical" href="${alias(row)}"><section><div class="entry-content">${content}</div><div class="post-type-post"><time>2019-01-01</time><p>Related news</p></div></section>`;
  const [record] = await makeEnricher(row, html).enrich([row]);
  assert.equal(record.operator_visit_evidence?.status, 'visit_location_conflict');
});
test('persistent visitor page creation date is not a dated editorial article', async () => {
  const html = page() + '<script type="application/ld+json">{"@type":"WebPage","datePublished":"2019-01-01","dateModified":"2026-03-02"}</script>';
  const [record] = await makeEnricher(row, html).enrich([row]);
  assert.equal(record.operator_visit_evidence?.status, 'visit_location_conflict');
});
test('sitewide copyright / related dated news do not date own primary content', async () => {
  const html = page() + '<footer>Copyright 2026</footer><aside><article><time>2019-01-01</time><p>Related news</p></article></aside>';
  const [record] = await makeEnricher(row, html).enrich([row]);
  assert.equal(record.operator_visit_evidence?.status, 'visit_location_conflict');
});
for (const [label, options] of [
  ['wrong origin', { location: 'https://other.example/current' }],
  ['302 changed path', { status: 302 }],
  ['query', { location: alias(row) + '?x=1' }], ['hash', { location: alias(row) + '#x' }],
  ['credentials', { location: alias(row).replace('https://', 'https://user@') }],
  ['port', { location: alias(row).replace('.example/', '.example:8443/') }],
  ['explicit default port', { location: alias(row).replace('.example/', '.example:443/') }],
  ['protocol-relative default port', { location: alias(row).replace('https:', '').replace('.example/', '.example:443/') }],
  ['empty query', { location: alias(row) + '?' }],
  ['empty hash', { location: alias(row) + '#' }],
  ['private DNS on alias', { resolveHost: (() => { let n = 0; return async () => [{ address: ++n === 1 ? '93.184.216.34' : '127.0.0.1', family: 4 }]; })() }],
  ['chain', { aliasResponse: () => new Response(null, { status: 301, headers: { location: '/third' } }) }],
]) test(`acquisition rejects ${label}`, async () => {
  const { enrich, calls } = makeEnricher(row, page(), options); const [record] = await enrich([row]);
  assert.equal(record.operator_visit_evidence, undefined); assert.equal(calls.length, label === 'chain' ? 2 : 1);
});
test('alias is not a contact crawler or a selected-hours page cache', async () => {
  const html = page(content + '<a href="/contact">Contact</a><script type="application/ld+json">{"@type":"Museum","name":"Alder Museum","url":"https://alder.example/current-place/","openingHours":"Mo-Su 09:00-23:00"}</script>');
  const { enrich, calls } = makeEnricher(row, html);
  const request = enrich.forRequest(); const enriched = await request([row]);
  const selected = await request.enrichSelected(enriched, { selectedIds: [row.id], date: '2026-12-17' });
  assert.equal(selected[0].opening_hours, undefined); assert.equal(selected[0].selected_hours_calendar, undefined);
  assert.deepEqual(calls, [row.website, alias(row)]);
});
test('308 same-origin conflict works, retail does not gain changed-path acquisition', async () => {
  const [accepted] = await makeEnricher(row, page(), { status: 308 }).enrich([row]);
  assert.equal(accepted.operator_visit_evidence?.status, 'visit_location_conflict');
  const retail = { ...row, type: 'vintage-shop' }; const { enrich, calls } = makeEnricher(retail, page());
  const [rejected] = await enrich([retail]); assert.equal(rejected.operator_visit_evidence, undefined); assert.equal(calls.length, 1);
});

test('HTTP same name/URL branch with own full-address open card survives without inheriting conflict', async () => {
  const html = page(content + `<section><h2>${row.name}</h2><address>Oak Street 9</address><p>The museum is currently open for ordinary visits.</p></section>`);
  const { stops } = await publish(row, html, { branch: true });
  assert.ok(!stops.some(s => s.id === row.id || s.id === 'a-directory-twin'));
  assert.ok(stops.some(s => s.id === 'other-branch'));
});
test('direct entry conflict supports English genitive and semantic articleBody, not a guessed alias', () => {
  const english = `${row.name}'s exhibitions, projects and educational activities are currently held at Cedar Collections while awaiting new premises.`;
  const html = page(content.replace(quote, english), row.website).replace('<main>', '<div itemprop="articleBody">').replace('</main>', '</div>');
  assert.equal(parseOperatorVisitEvidence(html, row, row.website).status, 'visit_location_conflict');
  assert.equal(parseOperatorVisitEvidence(page(), row, alias(row)).status, 'unresolved', 'canonical alone is not transport evidence');
});
test('only cultural v1 keys migrate; conflict cache preserves observation and expires', async () => {
  let now = Date.now(), calls = 0;
  const cache = createSourceCache({ now: () => now });
  const oldKey = hash(JSON.stringify([row.website, row.name, row.source_address, 'physical-site-ordinary-visit-v1', row.type]));
  cache.set(oldKey, { status: 'confirmed_storefront', opening_hours: 'Mo-Su 00:00-24:00' });
  const enrich = createOperatorVisitEnricher({ cache, hoursCache: createSourceCache(), now: () => now, resolveHost: dns,
    fetcher: async url => { calls++; return url === row.website ? new Response(null, { status: 301, headers: { location: alias(row) } }) : htmlResponse(page()); } });
  const [first] = await enrich([row]); assert.equal(first.operator_visit_evidence?.status, 'visit_location_conflict');
  now += 1000; const [cached] = await enrich([row]);
  assert.equal(calls, 2); assert.equal(cached.operator_visit_evidence.observed_at, first.operator_visit_evidence.observed_at);
  now += 21600000; await enrich([row]); assert.equal(calls, 4);
});
test('alias lane retains four identities / two concurrent / sole hop and original six-second deadline', async () => {
  let active = 0, peak = 0, calls = 0;
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...row, id: `row-${i}`, website: `https://fiction-${i}.example/old` }));
  const request = createOperatorVisitEnricher({ cache: createSourceCache(), resolveHost: dns,
    fetcher: async url => { active++; peak = Math.max(peak, active); calls++;
      await new Promise(resolve => setImmediate(resolve)); active--;
      return url.endsWith('/old') ? new Response(null, { status: 301, headers: { location: '/current-place/' } }) : htmlResponse(page(content, url));
    } }).forRequest();
  const output = await request(rows); await request(rows);
  assert.equal(output.filter(r => r.operator_visit_evidence).length, 4); assert.equal(calls, 8); assert.equal(peak, 2);
  let now = 100000, timedCalls = 0;
  const timed = createOperatorVisitEnricher({ cache: createSourceCache(), now: () => now, resolveHost: dns,
    fetcher: async () => { timedCalls++; now += 6001; return new Response(null, { status: 301, headers: { location: alias(row) } }); } });
  const [expired] = await timed([row]); assert.equal(timedCalls, 1); assert.equal(expired.operator_visit_evidence, undefined);
});
test('oversized alias response and private entry DNS cannot yield a conflict', async () => {
  const { enrich } = makeEnricher(row, page(), { aliasResponse: () => htmlResponse('x'.repeat(512 * 1024 + 1)) });
  assert.equal((await enrich([row]))[0].operator_visit_evidence, undefined);
  const privateEntry = makeEnricher(row, page(), { resolveHost: async () => [{ address: '127.0.0.1', family: 4 }] });
  assert.equal((await privateEntry.enrich([row]))[0].operator_visit_evidence, undefined); assert.equal(privateEntry.calls.length, 0);
});
