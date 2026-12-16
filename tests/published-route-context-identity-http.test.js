'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { buildApp } = require('../server/app');
const { externalRecord, makeLoader, requestJson, mockStableWeatherFetch } = require('./helpers/planner-reservoir-compare');
const { projectPublishedDay } = require('../server/planner/published-day-projection');
const DATE = '2026-05-25';
// OFFLINE injected publisher, not provider/browser/deployment acceptance.
test('actual final HTTP publication links server aliases, preserves admission and survives exact snapshot projection', async () => {
  const originalFetch = global.fetch;
  global.fetch = mockStableWeatherFetch();
  const records = [['museum','museum',['culture']]]
    .flatMap(([prefix,type,tags], category) => Array.from({length: 11}, (_, i) => {
      const wikidata_id = `Q${100000 + category * 20 + i}`;
      const canonical = { ...externalRecord(`${prefix}-${i}`, `${prefix} ${i}`, type, 57.6394 + (i % 5) * .0008, 18.2936 + Math.floor(i / 5) * .0008, tags), wikidata_id };
      canonical.sources[1].url = `https://www.wikidata.org/wiki/${wikidata_id}`;
      return [canonical, { id: `wikidata-${wikidata_id}`, name: `Independent source translation ${category}-${i}`, type,
        lat: canonical.lat, lng: canonical.lng, tags, wikidata_id, sources: [canonical.sources[1]] }];
    })).flat();
  const app = buildApp({ openDataLoader: makeLoader(records),
    placeResolver: async () => [{ label: 'Northport, Testland', lat: 57.6394, lng: 18.2936, confidence: 'high', provenance: 'offline_fixture', timezone: 'Europe/Stockholm', osm_class: 'place', osm_ref: 'relation/123456' }],
    placeSuggestions: null, reviewedPlaceSource: null, sourceCatalog: null, eventSupply: null,
    placeSelectionStore: { issue: () => null }, publishedDayStore: { read: async () => null },
    clock: { now: () => `${DATE}T10:00:00Z` } });
  const listener = app.listen(0, '127.0.0.1');
  try {
    await once(listener, 'listening');
    const response = await requestJson(listener, { path: '/api/route-recommendations?lang=en&experimental_agnostic_route_output=1&agnostic_engine_compose=1',
      body: { place: 'Northport', dates: [DATE], preferences: ['culture'], day_rhythm: 'balanced', include_external_candidates: 1,
        // Public rows cannot attest aliases or add source evidence.
        place_structure: { district_day: { areas: [{ stops: [{ id: 'public-injected', candidate_id: 'food-0', lat: 57.6394, lng: 18.2936 }] }] } },
        candidate_id: 'public-injected', wikidata_id: 'Q999999' } });
    assert.equal(response.status, 200);
    const published = response.body;
    assert.equal(published.agnostic_route_output_experiment.promotion.promote, true);
    const route = published.days[0].primary_route.main_stops;
    const context = published.place_structure.district_day.areas.flatMap(a => a.stops || []);
    assert.ok(!context.some(s => s.id === 'public-injected'));
    const qidOf = stop => (stop.provenance?.attribution || []).map(source => source.url?.match(/^https:\/\/www\.wikidata\.org\/wiki\/(Q[1-9]\d*)$/)?.[1]).filter(Boolean)[0];
    const aliases = context.filter(s => s.id.startsWith('wikidata-') && route.some(r => s.id === `wikidata-${qidOf(r)}`));
    assert.ok(aliases.length > 0, 'controlled loader aliases really reach the district publication');
    for (const alias of aliases) {
      const canonical = route.find(s => alias.id === `wikidata-${qidOf(s)}`);
      assert.equal(alias.candidate_id, canonical.id, 'final publication seam, not a helper-only assertion');
      assert.equal(alias.commitment_eligible, false, 'knowledge-only alias stays uncommittable');
      assert.ok(alias.name.startsWith('Independent source translation'));
    }
    const { buildRouteContextSuggestions } = await import('../frontend/src/lib/route-context-view.mjs');
    assert.ok(buildRouteContextSuggestions(route, published.place_structure.district_day.areas).every(s => !aliases.some(a => a.id === s.id)));
    const intent = { dateIso: DATE, preferences: ['culture'], preferencePriority: [], dayRhythm: 'balanced', excludedCandidateIds: [], pinnedCandidateIds: [], liveEventChoices: [], dayEdit: null };
    const privacy = { explicitCoordinatesPresent: false, customEndpointPresent: false, biasPresent: false, contextSelectionPresent: false,
      selectionPresent: false, requestedPlaceRefPresent: false, publicSourceUrls: new Set(records.flatMap(r => r.sources.map(s => s.url))) };
    const projected = projectPublishedDay({ published, intent, privacy, language: 'en' });
    assert.ok(projected, 'typed day and context aliases fit exact snapshot projection');
    const restored = JSON.parse(JSON.stringify(projected.result));
    const { budget } = require('../server/planner/published-day-fields');
    for (const alias of aliases) assert.deepEqual(restored.place_structure.district_day.areas.flatMap(a => a.stops || []).find(s => s.id === alias.id), budget(privacy).copy('Candidate', alias));
    assert.ok(buildRouteContextSuggestions(restored.days[0].primary_route.main_stops, restored.place_structure.district_day.areas).every(s => !aliases.some(a => a.id === s.id)));
  } finally {
    await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
    global.fetch = originalFetch;
  }
});
