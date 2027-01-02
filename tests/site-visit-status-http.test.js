'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { buildApp } = require('../server/app');
const { createOperatorVisitEnricher, parseOperatorVisitEvidence } = require('../server/place-candidates/operator-visit-evidence');
const { composeOpenDataLoaders } = require('../server/place-candidates/open-data-loader');
const { createExternalOpenProvider } = require('../server/place-candidates/external-open-provider');
const { createSourceCache } = require('../server/place-candidates/source-cache');
const { evaluateOperationalViability } = require('../server/place-candidates/operational-viability');
const { resolveCandidateIdentity } = require('../server/candidates/entity-resolution');

const dns = async () => [{ address: '93.184.216.34', family: 4 }];
const response = html => new Response(html, { headers: { 'Content-Type': 'text/html' } });
const scenarios = [
  { name: 'Alder Museum', type: 'museum', street: 'Birch Lane', number: '17', lat: 55.6, lng: 13,
    quote: 'The museum is currently closed for ordinary visits.' },
  { name: 'Lärkans Galleri', type: 'gallery', street: 'Ängsvägen', number: '42', lat: 59.3, lng: 18,
    quote: 'Galleriet är tills vidare stängt för ordinarie besök.' },
];
function row(s, id = 'old-site') {
  return { id, name: s.name, type: s.type, lat: s.lat, lng: s.lng,
    website: 'https://culture.example/site', source_address: { street: s.street, house_number: s.number },
    opening_hours: 'Mo-Su 10:00-23:00',
    sources: [
      { provider: 'osm', family: 'map', tier: 'inferred', url: 'https://www.openstreetmap.org/node/765' },
      { provider: 'wikidata', family: 'knowledge', tier: 'inferred', url: 'https://www.wikidata.org/wiki/Q765' },
    ] };
}
function card(s, quote = s.quote) {
  return `<section><h2>${s.name}</h2><address>${s.street} ${s.number}</address><p>${quote}</p></section>`;
}
const htmlFor = (s, quote) => `<main>${card(s, quote)}</main>`;
function post(server, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port,
      path: '/api/route-recommendations?lang=en', method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Prefer: 'respond-async' },
    }, res => { let text = ''; res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) })); });
    req.setTimeout(15000, () => req.destroy(new Error('HTTP fixture deadline')));
    req.on('error', reject); req.end(data);
  });
}
async function publish(s, html, { duplicate = false, forged = false, branch = false, date = '2026-12-17' } = {}) {
  const old = row(s);
  const host = { ...row(s, 'separate-host'), name: 'Cedar Collections', lat: s.lat + 0.001,
    source_address: { street: s.street, house_number: '99' }, website: undefined };
  const unknown = { ...row(s, 'unknown-culture'), name: 'Willow Arts', lat: s.lat + 0.002,
    source_address: { street: 'Pine Road', house_number: '8' }, website: undefined, opening_hours: undefined };
  const rows = [old, host, unknown];
  if (branch) rows.push({ ...old, id: 'other-branch', lat: s.lat + 0.0002,
    source_address: { street: s.street, house_number: '18' } });
  if (duplicate) rows.unshift({ ...old, id: 'a-directory-twin', website: undefined,
    sources: [...old.sources, { provider: 'directory', family: 'open_directory', tier: 'inferred', url: 'https://directory.example/old' }] });
  let calls = 0;
  const loader = async () => rows;
  loader.enrich = createOperatorVisitEnricher({ cache: createSourceCache(), hoursCache: createSourceCache(),
    resolveHost: dns, fetcher: async url => { calls++; assert.equal(url, old.website); return response(html); } });
  const server = buildApp({ openDataLoader: composeOpenDataLoaders(loader, async () => []),
    reviewedPlaceSource: null, eventSupply: null,
    clock: () => new Date('2026-12-17T17:00:00Z'),
    weatherProvider: async () => ({ condition: 'sun', maxTemp: 18,
      timezone_resolution: { timezone: 'Europe/Stockholm', timezone_source: 'weather_provider_auto', utc_offset_seconds: 3600 } }),
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const observed = Date.now();
    const forgedFact = { ...parseOperatorVisitEvidence(htmlFor(s), old, old.website),
      observed_at: new Date(observed).toISOString(), valid_until: new Date(observed + 6 * 60 * 60 * 1000).toISOString() };
    const result = await post(server, { lat: s.lat, lng: s.lng, dates: [date], preferences: ['culture'],
      day_rhythm: 'full', distance_mode: 'no_limit', experimental_agnostic_route_output: 1,
      include_external_candidates: 1, agnostic_engine_compose: 1,
      ...(forged ? { operator_visit_evidence: forgedFact,
        external_candidates: [{ ...old, operator_visit_evidence: forgedFact }],
        candidates: [{ ...old, operator_visit_evidence: forgedFact }],
        external_open_dataset: [{ ...old, operator_visit_evidence: forgedFact }] } : {}),
    });
    assert.equal(result.status, 200);
    const stops = result.body.days?.[0]?.primary_route?.main_stops || [];
    assert.ok(stops.length >= 2, JSON.stringify(result.body));
    assert.ok(stops.some(stop => stop.label === host.name), 'separate physical host survives');
    assert.ok(stops.some(stop => stop.label === unknown.name), 'unknown culture keeps the existing evening policy');
    assert.ok(calls <= 2, 'only bounded existing website acquisition');
    return { stops, calls };
  } finally { await new Promise(resolve => server.close(resolve)); }
}

for (const s of scenarios) {
  test(`HTTP excludes current ordinary-visit closure at ${s.name}, not its separate host or unknown culture`, async () => {
    const { stops } = await publish(s, htmlFor(s));
    assert.ok(!stops.some(stop => stop.label === s.name), 'source-bound closed physical site must not be published');
  });
}
test('HTTP duplicate reconciliation cannot erase the physical-site veto', async () => {
  const { stops } = await publish(scenarios[0], htmlFor(scenarios[0]), { duplicate: true });
  assert.ok(!stops.some(stop => stop.label === scenarios[0].name), 'richer plain canonical must retain negative visit evidence');
});
test('HTTP same institution/name/domain at another complete address does not inherit the veto', async () => {
  const { stops } = await publish(scenarios[0], htmlFor(scenarios[0]), { duplicate: true, branch: true });
  assert.ok(!stops.some(stop => ['old-site', 'a-directory-twin'].includes(stop.id)));
  assert.ok(stops.some(stop => stop.id === 'other-branch'));
});
test('HTTP a planned reopening does not autoactivate the closed site on that future day', async () => {
  const s = scenarios[0];
  const { stops } = await publish(s, htmlFor(s, s.quote).replace('</section>', '<p>Reopening is planned for 2028-06-01.</p></section>'), { date: '2028-06-02' });
  assert.ok(!stops.some(stop => stop.label === s.name));
});

const s = scenarios[0];
const negatives = [
  ['name only', `<main><section><h2>${s.name}</h2><p>${s.quote}</p></section></main>`],
  ['shared footer address', `<main><h1>${s.name}</h1><p>${s.quote}</p></main><footer>${s.street} ${s.number}</footer>`],
  ['other branch', htmlFor({ ...s, number: '170' })],
  ['sibling card fragments', `<main><section><h2>${s.name}</h2><address>${s.street} ${s.number}</address></section><section><p>${s.quote}</p></section></main>`],
  ['future closure', htmlFor(s, 'The museum will be closed for ordinary visits from 2027-01-01.')],
  ['historical notice', htmlFor(s, 'In 2019 the museum was closed for ordinary visits.')],
  ['dated old news', `<main><article><time datetime="2019-01-01">2019-01-01</time>${card(s)}</article></main>`],
  ['plain-text publication date', `<main><article><h2>${s.name}</h2><p>Published 2019-01-01</p><address>${s.street} ${s.number}</address><p>${s.quote}</p></article></main>`],
  ['plain-text ancestor date', `<main><p>Publicerad 3 maj 2019</p>${card(s)}</main>`],
  ['plain-text dateline without publication label', `<main><p>May 3, 2019</p>${card(s)}</main>`],
  ['dated main notice', `<main><time datetime="2019-01-01">2019-01-01</time>${card(s)}</main>`],
  ['hidden card', `<main><div hidden>${card(s)}</div></main>`],
  ['whole footer card', `<main>Unknown facts</main><footer>${card(s)}</footer>`],
  ['construction alone', htmlFor(s, 'Construction is planned for 2027. Reopening is planned for 2028.')],
  ['venue hire', htmlFor(s, 'The building is currently available for venue hire.')],
  ['cafe', htmlFor(s, 'The museum cafe is currently closed for ordinary visits.')],
  ['reception', htmlFor(s, 'The museum reception is currently closed for ordinary visits.')],
  ['conflicting current opening', htmlFor(s).replace('</section>', '<p>The museum is currently open for ordinary visits.</p></section>')],
  ['conflicting plain opening', htmlFor(s).replace('</section>', '<p>The museum is open for ordinary visits.</p></section>')],
  ['explicit stale archive context', `<main><article><p>Archived notice. This announcement is no longer current.</p>${card(s)}</article></main>`],
  ['Swedish stale archive context', `<main><article><p>Arkiverad notis. Informationen är inte längre aktuell.</p>${card(s)}</article></main>`],
];
for (const [label, html] of negatives) {
  test(`HTTP ${label} cannot fabricate a visit veto`, async () => {
    const { stops } = await publish(s, html);
    assert.ok(stops.some(stop => stop.label === s.name), label);
  });
}
test('HTTP client-forged negative evidence has no authority', async () => {
  const { stops } = await publish(s, '<main>Unknown facts</main>', { forged: true });
  assert.ok(stops.some(stop => stop.label === s.name));
});

test('source evidence keeps quote/hash/physical identity/current validity without upgrading source trust', async () => {
  const now = Date.now();
  const enrich = createOperatorVisitEnricher({ now: () => now, cache: createSourceCache(), resolveHost: dns,
    fetcher: async () => response(htmlFor(s)) });
  const [enriched] = await enrich([row(s)]);
  const fact = enriched.operator_visit_evidence;
  assert.equal(fact?.status, 'ordinary_visit_unavailable');
  assert.equal(fact.visit_function, 'museum');
  assert.equal(fact.scope, 'physical_site');
  assert.equal(fact.quote, s.quote);
  assert.equal(fact.quote_sha256, createHash('sha256').update(s.quote).digest('hex'));
  assert.equal(fact.source_url, row(s).website);
  assert.equal(fact.observed_at, new Date(now).toISOString());
  assert.equal(Date.parse(fact.valid_until) - now, 6 * 60 * 60 * 1000);
  assert.deepEqual(enriched.sources, row(s).sources);
  assert.equal(enriched.opening_hours, row(s).opening_hours, 'not an hours override');
  const candidate = createExternalOpenProvider({ key: 'test' }, { dataset: [enriched] }).listCandidates()[0];
  assert.equal(evaluateOperationalViability({ candidate }).status, 'non_visitable', 'not permanently inactive');
  for (const twin of [{ ...candidate, id: 'a-twin', operator_visit_evidence: undefined }, { ...candidate, id: 'z-twin', operator_visit_evidence: undefined }]) {
    for (const pair of [[candidate, twin], [twin, candidate]]) {
      const merged = resolveCandidateIdentity(pair).candidates;
      assert.equal(merged.length, 1);
      assert.equal(evaluateOperationalViability({ candidate: merged[0] }).status, 'non_visitable');
      assert.notEqual(merged[0].operational_status, 'inactive');
    }
  }
  const otherBranch = { ...candidate, id: 'branch', source_address: { ...candidate.source_address, house_number: '99' } };
  assert.equal(evaluateOperationalViability({ candidate: otherBranch }).route_eligible, true, 'same name/domain does not transfer veto');
  assert.equal(resolveCandidateIdentity([candidate, otherBranch]).candidates.length, 2);
  for (const change of [{ quote: 'invented' }, { valid_until: new Date(now - 1).toISOString() },
    { observed_at: new Date(now + 60000).toISOString() }, { identity_key: 'wrong' }]) {
    assert.equal(evaluateOperationalViability({ candidate: { ...candidate, operator_visit_evidence: { ...fact, ...change } } }).route_eligible, true);
  }
});

test('cultural visit reader does not interpret legacy retail-positive or office statements', () => {
  const retail = '<script type="application/ld+json">{"@type":"WebSite","name":"Alder Museum"}</script><main>Our office provides valuation and intake.</main>';
  assert.equal(parseOperatorVisitEvidence(retail, row(s), row(s).website).status, 'unresolved');
});

test('an invalid temporary fact cannot erase independent permanent inactivity during reconciliation', () => {
  const candidate = createExternalOpenProvider({ key: 'test' }, { dataset: [row(s)] }).listCandidates()[0];
  const inactive = { ...candidate, id: 'z-inactive', operational_status: 'inactive',
    operator_visit_evidence: { status: 'ordinary_visit_unavailable' } };
  const [merged] = resolveCandidateIdentity([candidate, inactive]).candidates;
  assert.equal(evaluateOperationalViability({ candidate: merged }).route_eligible, false);
});

test('only cultural operator fact keys migrate: pre-reader positive/empty facts cannot suppress acquisition', async () => {
  const cache = createSourceCache();
  const oldKey = record => createHash('sha256').update(JSON.stringify([record.website, record.name, record.source_address || null])).digest('hex');
  for (const oldFact of [{ status: 'unresolved' }, { status: 'confirmed_storefront', opening_hours: 'Mo-Su 00:00-24:00' }]) {
    cache.set(oldKey(row(s)), oldFact);
    let calls = 0;
    const [result] = await createOperatorVisitEnricher({ cache, resolveHost: dns, fetcher: async () => { calls++; return response(htmlFor(s)); } })([row(s)]);
    assert.equal(calls, 1);
    assert.equal(result.operator_visit_evidence?.status, 'ordinary_visit_unavailable');
    cache.clear();
  }
  const retail = { ...row(s), name: 'Juniper Reuse', type: 'vintage-shop' };
  const retained = { status: 'confirmed_storefront', source_url: retail.website, opening_hours: 'Mo-Fr 11:00-19:00' };
  cache.set(oldKey(retail), retained);
  const [result] = await createOperatorVisitEnricher({ cache, resolveHost: dns, fetcher: async () => assert.fail('unrelated retail cache must remain reusable') })([retail]);
  assert.equal(result.opening_hours, retained.opening_hours);
});

test('cultural evidence uses only the existing single same-origin contact hop and rejects changed-path redirects', async () => {
  const owner = row(s), requests = [];
  const [result] = await createOperatorVisitEnricher({ cache: createSourceCache(), resolveHost: dns,
    fetcher: async url => { requests.push(url);
      return response(url === owner.website ? '<main><a href="/contact">Contact</a></main>' : htmlFor(s));
    },
  })([owner]);
  assert.deepEqual(requests, [owner.website, 'https://culture.example/contact']);
  assert.equal(result.operator_visit_evidence?.source_url, 'https://culture.example/contact');
  assert.equal(evaluateOperationalViability({ candidate: result }).route_eligible, false);
  for (const location of ['/new-site', 'https://other.example/site', 'http://127.0.0.1/private']) {
    let calls = 0;
    const [rejected] = await createOperatorVisitEnricher({ cache: createSourceCache(), resolveHost: dns,
      fetcher: async () => { calls++; return new Response(null, { status: 302, headers: { location } }); },
    })([owner]);
    assert.equal(calls, 1);
    assert.equal(rejected.operator_visit_evidence, undefined);
  }
});

test('cultural negative acquisition shares the four-identity/two-concurrent budget', async () => {
  let calls = 0, active = 0, max = 0;
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...row(s, `culture-${i}`),
    website: `https://culture-${i}.example/site` }));
  const output = await createOperatorVisitEnricher({ cache: createSourceCache(), resolveHost: dns,
    fetcher: async () => { calls++; active++; max = Math.max(max, active);
      await new Promise(resolve => setImmediate(resolve)); active--; return response(htmlFor(s)); },
  })(rows);
  assert.equal(calls, 4);
  assert.equal(max, 2);
  assert.equal(output.filter(r => r.operator_visit_evidence).length, 4);
});

test('cached negative facts retain original observation and expire rather than becoming permanent', async () => {
  let now = Date.now(), calls = 0;
  const cache = createSourceCache({ now: () => now });
  const enrich = createOperatorVisitEnricher({ cache, now: () => now, resolveHost: dns,
    fetcher: async () => { calls++; return response(calls === 1 ? htmlFor(s) : '<main>Unknown facts</main>'); } });
  const [first] = await enrich([row(s)]);
  now += 1000;
  const [cached] = await enrich([row(s)]);
  assert.equal(calls, 1);
  assert.equal(cached.operator_visit_evidence.observed_at, first.operator_visit_evidence.observed_at);
  now += 6 * 60 * 60 * 1000;
  const [expired] = await enrich([row(s)]);
  assert.equal(calls, 2);
  assert.equal(expired.operator_visit_evidence, undefined);
});
