import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPlanner } from './helpers/planner-harness.mjs';

// Mounted Planner: the stop row's quiet count, the open stop's linked
// publishers and the per-source facts. Rows are shaped exactly as the server
// producers emit them (server/place-mentions, tests/source-mentions.test.js).
const DATE = '2026-11-06';
const stop = { id: 'osm-node-508572909', label: 'Maritiman', type: 'museum', lat: 57.7094385, lng: 11.9604717 };
const binding = { label: stop.label, lat: stop.lat, lng: stop.lng, via: 'qid' };
const WIKIPEDIA = { producer_id: 'wikipedia', publisher_id: 'wikipedia', publisher: 'Wikipedia', kind: 'encyclopedia',
  title: 'Maritiman', url: 'https://en.wikipedia.org/wiki/Maritiman', lang: 'en', license: 'CC-BY-SA-4.0',
  attribution: 'Wikipedia contributors', published_on: null, updated_on: null, checked_on: '2026-11-24',
  independence: 'unknown', sponsorship: 'unknown', binding };
const WIKIVOYAGE = { ...WIKIPEDIA, producer_id: 'wikivoyage', publisher_id: 'wikivoyage', publisher: 'Wikivoyage', kind: 'travel_guide',
  title: 'Gothenburg', url: 'https://en.wikivoyage.org/wiki/Gothenburg', attribution: 'Wikivoyage contributors',
  updated_on: '2019-11-17', checked_on: '2026-11-01' };
const ROWS = [WIKIPEDIA, WIKIVOYAGE];

function response(rows = ROWS) {
  return { days: [{ date: DATE, experimental_agnostic_route_applied: true, primary_route: {
    id: '__agnostic_compose__', main_stops: [
      { ...stop, commitment_eligible: true, covered_preferences: ['culture'], website: 'https://www.maritiman.se/',
        source: { label: 'osm' }, provenance: { source_mentions: structuredClone(rows) } },
      { id: 'fixture-park', label: 'Fixture Park', type: 'park', lat: 57.705, lng: 11.97, commitment_eligible: true, covered_preferences: ['views'] },
    ], estimated_km: 1, map_path_points: [], legs: [],
  }, alternatives: [] }], agnostic_route_output_experiment: { promotion: { promote: true },
    source_status: { anchor: { lat: stop.lat, lng: stop.lng } } },
    live_events: { coverage: 'covered', selected_date: DATE, pending: false, tonight: [], this_week: [],
      acquisition: { source_health: { status: 'healthy', result: 'empty' } } } };
}
const routeCalls = h => h.fetchMock.calls.filter(call => call.url.includes('route-recommendations'));
const rowOf = h => [...h.container.querySelectorAll('button[aria-controls]')].find(button => button.textContent.includes(stop.label));
async function expand(h) {
  const control = rowOf(h);
  assert.ok(control, 'the stop is on the mounted Planner result');
  await h.act(() => control.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true })));
  return h.container.querySelector(`#${control.getAttribute('aria-controls')}`);
}
async function mounted(t, lang, rows) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${DATE}T10:00:00Z`) });
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=G%C3%B6teborg&lang=${lang}` });
  t.after(() => h.unmount());
  await h.fetchMock.respond(routeCalls(h)[0], response(rows));
  return h;
}

for (const lang of ['sv', 'en']) test(`${lang}: the row counts publishers and the open stop links each one`, async t => {
  const h = await mounted(t, lang);
  const count = rowOf(h).querySelector('[data-source-mention-count]');
  assert.equal(count?.textContent, lang === 'sv' ? 'Nämnd i 2 källor' : 'Mentioned in 2 sources');
  const panel = await expand(h);
  const fact = panel.querySelector('[data-source-mentions]');
  assert.ok(fact, 'the open stop names the publishers');
  assert.match(fact.textContent, lang === 'sv' ? /^Nämnd i Wikipedia · Wikivoyage/ : /^Mentioned in Wikipedia · Wikivoyage/);
  const links = [...fact.querySelectorAll('a')];
  assert.deepEqual(links.map(a => a.getAttribute('href')), ROWS.map(row => row.url));
  for (const link of links) {
    assert.equal(link.getAttribute('target'), '_blank');
    assert.match(link.getAttribute('rel'), /noopener/);
    assert.match(link.getAttribute('rel'), /noreferrer/);
  }
  assert.equal(links[1].getAttribute('aria-label'), 'Wikivoyage: Gothenburg', 'the link names the page it leads to');
  const details = panel.querySelector('[data-source-mention-details]');
  assert.ok(details, 'each source is described under "About this place information"');
  assert.match(details.textContent, lang === 'sv' ? /reseguide/ : /travel guide/);
  assert.match(details.textContent, /CC BY-SA 4\.0/);
  assert.ok(details.textContent.includes(lang === 'sv' ? '”Gothenburg”' : '“Gothenburg”'), 'the page title is quoted the way the reading language quotes');
  assert.ok([...details.querySelectorAll('time')].some(time => time.getAttribute('datetime') === '2019-11-17'), "the listing's own date");
  assert.match(details.textContent, lang === 'sv' ? /inga betyg/ : /no ratings/);
  assert.doesNotMatch(panel.textContent, /Rekommenderas av|Recommended by|betyg \d|rated|★/);
  assert.ok([...panel.querySelectorAll('a')].some(a => a.getAttribute('href') === 'https://www.maritiman.se/'), 'the venue website stays its own action');
  assert.equal(panel.querySelector('[data-venue-mentions]'), null, 'no second, older disclosure');
});

test('one publisher reads as one source', async t => {
  const h = await mounted(t, 'sv', [WIKIVOYAGE]);
  assert.equal(rowOf(h).querySelector('[data-source-mention-count]')?.textContent, 'Nämnd i 1 källa');
});

for (const [name, rows] of [
  ['another place', ROWS.map(row => ({ ...row, binding: { ...row.binding, label: 'Another museum' } }))],
  ['a plain-http link', [{ ...WIKIVOYAGE, url: 'http://en.wikivoyage.org/wiki/Gothenburg' }]],
  ['the same publisher twice', [WIKIVOYAGE, { ...WIKIVOYAGE, url: 'https://en.wikivoyage.org/wiki/Sweden' }]],
  ['an endorsement kind', [{ ...WIKIPEDIA, kind: 'recommended' }]],
]) test(`${name}: no count, no list, and the stop stays usable`, async t => {
  const h = await mounted(t, 'sv', rows);
  assert.equal(rowOf(h).querySelector('[data-source-mention-count]'), null);
  const panel = await expand(h);
  assert.equal(panel.querySelector('[data-source-mentions]'), null);
  assert.equal(panel.querySelector('[data-source-mention-details]'), null);
  assert.doesNotMatch(panel.textContent, /Nämnd i/);
  assert.ok([...panel.querySelectorAll('button')].some(button => button.textContent.trim() === 'Byt'));
});

test('a remembered day restores the exact mentions without asking for a new day', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${DATE}T10:00:00Z`) });
  const { LAST_KEY } = await import('../src/lib/anywhere-storage.mjs');
  const first = await mountPlanner({ url: 'http://localhost/anywhere?place=G%C3%B6teborg&lang=en' });
  let active = true;
  t.after(() => active ? first.unmount() : undefined);
  await first.fetchMock.respond(routeCalls(first)[0], response());
  const saved = JSON.parse(first.window.localStorage.getItem(LAST_KEY));
  assert.deepEqual(saved.safeResponse.days[0].primary_route.main_stops[0].provenance.source_mentions, ROWS);
  await first.unmount(); active = false;
  const restored = await mountPlanner({ url: 'http://localhost/anywhere?restore=last&lang=en', storage: { [LAST_KEY]: saved } });
  t.after(() => restored.unmount());
  const panel = await expand(restored);
  assert.deepEqual([...panel.querySelectorAll('[data-source-mentions] a')].map(a => a.getAttribute('href')), ROWS.map(row => row.url));
  assert.equal(routeCalls(restored).length, 0);
});
