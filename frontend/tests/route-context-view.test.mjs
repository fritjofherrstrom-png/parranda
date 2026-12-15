import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRouteContextSuggestions,
  routeUnconfirmedTonightPicks,
  routePreferenceCoverage,
  routeTimeAnchoring,
  walkingDistanceLabel,
  walkingLegDistanceLabel,
} from "../src/lib/route-context-view.mjs";

test("route context excludes route stops by stable id and normalized name", () => {
  const route = [
    { id: "route-a", name: "Monteliusvägen", lat: 59.32, lng: 18.05 },
    { id: "route-b", name: "Kafé 44", lat: 59.31, lng: 18.08 },
  ];
  const areas = [{
    stops: [
      { id: "route-a", name: "Duplicate by id", lat: 59.3201, lng: 18.0501 },
      { id: "other-id", name: "  monteliusvägen ", lat: 59.3202, lng: 18.0502 },
      { id: "context-a", name: "Mariaberget", lat: 59.319, lng: 18.051 },
    ],
  }];

  const result = buildRouteContextSuggestions(route, areas);
  assert.deepEqual(result.map((candidate) => candidate.id), ["context-a"]);
});

test("route context stays bounded, deterministic and at most one suggestion per route stop", () => {
  const route = [
    { id: "r1", name: "A", lat: 55.55, lng: 14.34 },
    { id: "r2", name: "B", lat: 55.56, lng: 14.36 },
    { id: "r3", name: "C", lat: 55.57, lng: 14.38 },
  ];
  const areas = [
    { daypart_hint: "morning", covers: ["culture"], stops: [
      { id: "farther-a", name: "Farther A", lat: 55.552, lng: 14.34 },
      { id: "near-a", name: "Near A", lat: 55.5502, lng: 14.34 },
    ] },
    { daypart_hint: "afternoon", covers: ["food"], stops: [
      { id: "near-b", name: "Near B", lat: 55.5602, lng: 14.36 },
      { id: "near-c", name: "Near C", lat: 55.5702, lng: 14.38 },
    ] },
  ];

  const result = buildRouteContextSuggestions(route, areas, { limit: 3 });
  assert.deepEqual(result.map((candidate) => candidate.id), ["near-a", "near-b", "near-c"]);
  assert.deepEqual(result.map((candidate) => candidate.route_stop_index), [0, 1, 2]);
  assert.equal(result[1].daypart_hint, "afternoon");
  assert.deepEqual(result[1].covers, ["food"]);
});

test("route context prefers source-backed local options over closer branded chains", () => {
  const route = [
    { id: "r1", name: "A", lat: 55.55, lng: 14.34 },
    { id: "r2", name: "B", lat: 55.56, lng: 14.36 },
    { id: "r3", name: "C", lat: 55.57, lng: 14.38 },
  ];
  const areas = [{ stops: [
    { id: "chain-nearest", name: "Branded Food", lat: 55.5501, lng: 14.34, chain: true, brand: "Brand" },
    { id: "local-a", name: "Local Food", lat: 55.551, lng: 14.34, chain: false },
    { id: "chain-b", name: "Branded Coffee", lat: 55.5601, lng: 14.36, chain: true, brand: "Brand" },
    { id: "local-c", name: "Local Shop", lat: 55.5705, lng: 14.38, chain: false },
  ] }];

  const result = buildRouteContextSuggestions(route, areas, { limit: 2 });
  assert.deepEqual(result.map((candidate) => candidate.id), ["local-a", "local-c"]);
  assert.deepEqual(result.map((candidate) => candidate.route_stop_index), [0, 2]);
});

test("route context never pads local discovery with a chain just to fill the limit", () => {
  const route = [
    { id: "r1", name: "A", lat: 59.32, lng: 18.05 },
    { id: "r2", name: "B", lat: 59.33, lng: 18.07 },
    { id: "r3", name: "C", lat: 59.34, lng: 18.09 },
  ];
  const areas = [{ stops: [
    { id: "local-one", name: "Independent place", lat: 59.3204, lng: 18.05, chain: false },
    { id: "chain-two", name: "Branded food", lat: 59.3301, lng: 18.07, chain: true, brand: "Brand" },
    { id: "chain-three", name: "Branded coffee", lat: 59.3401, lng: 18.09, local_feel_rank: 2 },
  ] }];

  const result = buildRouteContextSuggestions(route, areas, { limit: 3 });
  assert.deepEqual(result.map((candidate) => candidate.id), ["local-one"]);
});

test("route context keeps a chain as a sparse fallback when no local option exists", () => {
  const route = [{ id: "r1", name: "A", lat: 55.55, lng: 14.34 }];
  const areas = [{ stops: [
    { id: "only-nearby", name: "Branded Food", lat: 55.5501, lng: 14.34, chain: true, brand: "Brand" },
  ] }];

  const result = buildRouteContextSuggestions(route, areas, { limit: 3 });
  assert.deepEqual(result.map((candidate) => candidate.id), ["only-nearby"]);
  assert.equal(result[0].chain, true);
});

test("explicit candidate-spine local-feel rank is reused without name-based rules", () => {
  const route = [{ id: "r1", name: "A", lat: 55.55, lng: 14.34 }];
  const areas = [{ stops: [
    { id: "rank-two", name: "First", lat: 55.5501, lng: 14.34, local_feel_rank: 2 },
    { id: "rank-zero", name: "Second", lat: 55.551, lng: 14.34, local_feel_rank: 0 },
  ] }];

  assert.deepEqual(
    buildRouteContextSuggestions(route, areas, { limit: 1 }).map((candidate) => candidate.id),
    ["rank-zero"],
  );
});

test("route context rejects distant candidates and never mutates route or area inputs", () => {
  const route = [{ id: "r1", name: "A", lat: 55.55, lng: 14.34 }];
  const areas = [{ stops: [{ id: "distant", name: "Distant", lat: 55.9, lng: 14.9 }] }];
  const routeBefore = structuredClone(route);
  const areasBefore = structuredClone(areas);

  assert.deepEqual(buildRouteContextSuggestions(route, areas, { maxDistanceKm: 1 }), []);
  assert.deepEqual(route, routeBefore);
  assert.deepEqual(areas, areasBefore);
});

test("route context excludes source-closed days while retaining unknown and noncommittable ideas", () => {
  const route = Array.from({ length: 4 }, (_, index) => ({
    id: `route-${index}`, name: `Route ${index}`, lat: 55.55 + index * .01, lng: 14.34,
  }));
  const areas = [{ stops: [
    { id: "closed", name: "Source-closed museum", lat: 55.5501, lng: 14.34,
      commitment_eligible: false, selected_day_hours: { status: "closed", all_day: false, windows: [] } },
    { id: "known", name: "Source-listed museum", lat: 55.5601, lng: 14.34,
      commitment_eligible: false, selected_day_hours: { status: "known", windows: [{ opens: "10:00", closes: "17:00" }] } },
    { id: "unknown", name: "Unknown-hours museum", lat: 55.5701, lng: 14.34,
      commitment_eligible: false, selected_day_hours: { status: "unknown" } },
    { id: "unreported", name: "Museum without reported hours", lat: 55.5801, lng: 14.34,
      commitment_eligible: false },
  ] }];
  assert.deepEqual(buildRouteContextSuggestions(route, areas).map(stop => stop.id), ["known", "unknown", "unreported"]);
});

test("walking distances never render a broken zero-kilometre leg", () => {
  assert.equal(walkingDistanceLabel(0.04, "sv"), "< 0,1 km");
  assert.equal(walkingDistanceLabel(0, "en"), "< 0.1 km");
  assert.equal(walkingDistanceLabel(0.84, "sv"), "0,8 km");
  assert.equal(walkingDistanceLabel(1.26, "en"), "1.3 km");
  assert.equal(walkingDistanceLabel(null, "sv"), "");
});

test("a walk between stops keeps one unit: a zero-kilometre leg reads < 100 m, never < 0,1 km beside metres", () => {
  // Audit 15 Dec (P2.4): "400 m" and "< 0,1 km" in the same list.
  for (const lang of ["sv", "en"]) {
    assert.equal(walkingLegDistanceLabel(0, lang), "< 100 m");
    assert.equal(walkingLegDistanceLabel(0.04, lang), "< 100 m");
    assert.equal(walkingLegDistanceLabel(0.05, lang), "100 m");
    assert.equal(walkingLegDistanceLabel(0.43, lang), "400 m");
    assert.equal(walkingLegDistanceLabel(0.84, lang), "800 m");
    assert.equal(walkingLegDistanceLabel(null, lang), "");
    assert.equal(walkingLegDistanceLabel(-1, lang), "");
  }
  // A leg that rounds up to a whole kilometre is said in kilometres, not "1000 m".
  assert.equal(walkingLegDistanceLabel(0.97, "sv"), "1 km");
  assert.equal(walkingLegDistanceLabel(1.26, "sv"), "1,3 km");
  assert.equal(walkingLegDistanceLabel(1.26, "en"), "1.3 km");
});

test("composed-route coverage uses route stop evidence and normalizes planner aliases", () => {
  const coverage = routePreferenceCoverage(
    [
      { covered_preferences: ["scenic"] },
      { covered_preferences: ["food", "bars", "museums"], partial_preferences: ["green"] },
    ],
    ["views", "food", "nightlife", "culture", "green"],
  );

  assert.equal(coverage.has_coverage_evidence, true);
  assert.deepEqual(coverage.covered_preferences, ["views", "food", "nightlife", "culture"]);
  assert.deepEqual(coverage.partial_preferences, ["green"]);
  assert.deepEqual(coverage.missing_preferences, []);
});

test("exact route coverage wins over a partial match and missing remains distinct", () => {
  assert.deepEqual(
    routePreferenceCoverage(
      [
        { covered_preferences: ["food"], partial_preferences: ["scenic"] },
        { covered_preferences: ["scenic"], partial_preferences: ["bars"] },
      ],
      ["food", "views", "nightlife", "culture"],
    ),
    {
      has_coverage_evidence: true,
      covered_preferences: ["food", "views"],
      partial_preferences: ["nightlife"],
      missing_preferences: ["culture"],
    },
  );
});

test("missing route metadata is unknown rather than fabricated missing coverage", () => {
  assert.deepEqual(routePreferenceCoverage([{ id: "route-a" }], ["food", "views"]), {
    has_coverage_evidence: false,
    covered_preferences: [],
    partial_preferences: [],
    missing_preferences: [],
  });
});

test("routeTimeAnchoring maps the #429 caveat vocabulary and nothing else", () => {
  // A full-day arc leading with already-past dayparts must be sayable.
  assert.equal(
    routeTimeAnchoring({ caveats: ["daypart_arc_precedes_local_time"], current_local_time_band: "evening" }),
    "full_arc_not_now",
  );
  // A now-anchored, trimmed day announces itself via caveat or flag.
  assert.equal(routeTimeAnchoring({ caveats: ["day_anchored_to_current_time"] }), "anchored_trimmed");
  assert.equal(routeTimeAnchoring({ anchored_to_local_time: true, caveats: [] }), "anchored_trimmed");
  // The precedes-caveat is the stronger truth when both somehow appear.
  assert.equal(
    routeTimeAnchoring({ caveats: ["day_anchored_to_current_time", "daypart_arc_precedes_local_time"] }),
    "full_arc_not_now",
  );
  // Unknown tokens, empty caveats, or no route → nothing is claimed.
  assert.equal(routeTimeAnchoring({ caveats: ["heuristic_walking_estimate", "made_up_token"] }), null);
  assert.equal(routeTimeAnchoring({ caveats: [] }), null);
  assert.equal(routeTimeAnchoring({}), null);
  assert.equal(routeTimeAnchoring(null), null);
});

// An evening plan keeps picks whose hours tonight are unconfirmed (engine
// caveat picks_unconfirmed_tonight). Only an anchored evening that says so
// yields them, in the planner's own pick vocabulary.
test("an anchored evening plan names the picks whose hours tonight are unconfirmed", () => {
  const evening = { anchored_to_local_time: true, unconfirmed_tonight_preferences: ["museums", "museums", "second_hand"],
    caveats: ["day_anchored_to_current_time", "picks_unconfirmed_tonight"] };
  assert.equal(routeTimeAnchoring(evening), "evening_plan");
  assert.deepEqual(routeUnconfirmedTonightPicks(evening), ["culture", "second_hand"]);
  // Values without the caveat, or on a day that is not anchored, are not read.
  assert.deepEqual(routeUnconfirmedTonightPicks({ ...evening, caveats: ["day_anchored_to_current_time"] }), []);
  assert.deepEqual(routeUnconfirmedTonightPicks({ unconfirmed_tonight_preferences: ["museums"], caveats: ["picks_unconfirmed_tonight"] }), []);
  assert.deepEqual(routeUnconfirmedTonightPicks(null), []);
});

test('an evening plan is tonight only on the place\'s own trusted calendar day', async () => {
  const { routeEveningIsTonight } = await import('../src/lib/route-context-view.mjs');
  const day = (time) => ({ days: [{ date: '2026-10-01' }], agnostic_route_output_experiment: { context: { time } } });
  const trusted = { timezone: 'Europe/Stockholm', timezone_known: true, timezone_trust: 'resolver_attested' };
  assert.equal(routeEveningIsTonight(day(trusted), Date.parse('2026-10-01T18:30:00Z')), true, '20:30 in Stockholm');
  assert.equal(routeEveningIsTonight(day(trusted), Date.parse('2026-10-01T22:30:00Z')), false, '00:30 next day in Stockholm');
  assert.equal(routeEveningIsTonight(day({ ...trusted, timezone_trust: 'derived_from_weather_provider' }), Date.parse('2026-10-01T18:30:00Z')), true);
  for (const time of [{ ...trusted, timezone_known: false }, { ...trusted, timezone_trust: 'unavailable' }, { ...trusted, timezone: 'Not/AZone' },
    { ...trusted, timezone: null }, null]) {
    assert.equal(routeEveningIsTonight(day(time), Date.parse('2026-10-01T18:30:00Z')), false, JSON.stringify(time));
  }
  assert.equal(routeEveningIsTonight({ days: [{ date: 'yesterday' }], agnostic_route_output_experiment: { context: { time: trusted } } },
    Date.parse('2026-10-01T18:30:00Z')), false);
  // The reader's own timezone never decides it: in Los Angeles it is still
  // 1 October at 22:30 UTC, but in Stockholm the plan's evening is over.
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    assert.equal(new Date(Date.parse('2026-10-01T22:30:00Z')).getDate(), 1, 'precondition: still 1 October for the reader');
    assert.equal(routeEveningIsTonight(day(trusted), Date.parse('2026-10-01T22:30:00Z')), false);
    assert.equal(routeEveningIsTonight(day(trusted), Date.parse('2026-10-01T18:30:00Z')), true);
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});
