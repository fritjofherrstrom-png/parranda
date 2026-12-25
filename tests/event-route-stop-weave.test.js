"use strict";

/**
 * Events as WALKING-VALIDATED route stops — the evening anchor becomes the
 * day's real last stop only when every honesty gate passes: agnostic day only,
 * walking re-validated in supplied order, short evening hop, truthful geometry
 * (a loop's closing leg is replaced — the evening ends at the event). Every
 * failed gate returns the inputs unchanged by reference.
 */

const assert = require("node:assert/strict");
const test = require("node:test");

const { MUSIC_ROUTE_ALTERNATIVES, weaveEveningEvent } = require("../server/candidates/evening-event-weave");
const { weaveEveningEventRouteStop, MAX_EVENT_LEG_KM } = require("../server/candidates/event-route-stop-weave");

// ~0.9 km east of stop C (at 41.9,12.51): a genuine evening hop.
const NEAR_EVENT = {
  id: "ev-tonight",
  title: "Jazz på kajen",
  starts_at: "2026-07-12T19:00:00Z",
  ends_at: "2026-07-12T21:00:00Z",
  starts_on: "2026-07-12",
  ends_on: "2026-07-12",
  occurrence_date: "2026-07-12",
  time_window: {
    kind: "daily",
    starts_on: "2026-07-01",
    ends_on: "2026-07-31",
    local_start: "21:00",
    local_end: "23:00",
    timezone: "Europe/Stockholm",
  },
  timezone: "Europe/Stockholm",
  source_label: "Open feed",
  source_url: "https://example.org/ev-tonight",
  license: "CC-BY 4.0",
  lat: 41.9,
  lng: 12.521,
};

function loopRoute() {
  return {
    route_shape: "loop",
    start_label: "Nearby",
    end_label: "Nearby",
    estimated_km: 4.3,
    longest_leg_km: 1.9,
    average_leg_minutes: 13,
    daypart_arc: ["midday", "midday", "afternoon"],
    main_stops: [
      { id: "a", label: "A", lat: 41.905, lng: 12.49, daypart: "midday" },
      { id: "b", label: "B", lat: 41.9, lng: 12.5, daypart: "midday" },
      { id: "c", label: "C", lat: 41.9, lng: 12.51, daypart: "afternoon" },
    ],
    legs: [
      { from_label: "Nearby", to_label: "A", distance_km: 0.2, estimated_walk_minutes: 2 },
      { from_label: "A", to_label: "B", distance_km: 1.9, estimated_walk_minutes: 23 },
      { from_label: "B", to_label: "C", distance_km: 1.1, estimated_walk_minutes: 13 },
      { from_label: "C", to_label: "Nearby", distance_km: 1.1, estimated_walk_minutes: 13 },
    ],
    map_path_points: [
      { lat: 41.904, lng: 12.489 },
      { lat: 41.905, lng: 12.49 },
      { lat: 41.9, lng: 12.5 },
      { lat: 41.9, lng: 12.51 },
      { lat: 41.904, lng: 12.489 },
    ],
    map_route_points: [
      { label: "Nearby", lat: 41.904, lng: 12.489, role: "start" },
      { label: "A", lat: 41.905, lng: 12.49, role: "first-stop" },
      { label: "B", lat: 41.9, lng: 12.5, role: "stop" },
      { label: "C", lat: 41.9, lng: 12.51, role: "stop" },
      { label: "Nearby", lat: 41.904, lng: 12.489, role: "end" },
    ],
  };
}

function agnosticResult(route = loopRoute()) {
  return { days: [{ date: "2026-07-12", experimental_agnostic_route_applied: true, primary_route: route }] };
}

function structureWith(event) {
  return {
    provenance: "agnostic_anchor",
    district_day: { areas: [], evening_event: event },
  };
}

test("a walkable evening event becomes the route's real last stop with truthful geometry", async () => {
  const result = agnosticResult();
  const placeStructure = structureWith(NEAR_EVENT);
  const woven = await weaveEveningEventRouteStop({ result, placeStructure });

  assert.equal(woven.applied, true, `blockers: ${woven.blockers}`);
  assert.equal(woven.interrupt.contract, "pulse_route_interrupt_v1");
  assert.equal(woven.interrupt.status, "applied");
  assert.equal(woven.interrupt.route_mutation, true);
  assert.equal(woven.interrupt.requires_user_action, false);
  const route = woven.result.days[0].primary_route;

  // The event is the LAST stop, marked, sourced, timed — never a stable place.
  const last = route.main_stops[route.main_stops.length - 1];
  assert.equal(route.main_stops.length, 4);
  assert.equal(last.is_live_event, true);
  assert.equal(last.event_id, "ev-tonight");
  assert.equal(last.daypart, "evening");
  assert.equal(last.starts_at, NEAR_EVENT.starts_at);
  assert.equal(last.starts_on, "2026-07-12");
  assert.equal(last.occurrence_date, "2026-07-12");
  assert.deepEqual(last.time_window, NEAR_EVENT.time_window);
  assert.equal(last.timezone, "Europe/Stockholm");
  assert.equal(last.source.url, NEAR_EVENT.source_url);

  // Order preserved: the existing stops are an identical prefix.
  assert.deepEqual(route.main_stops.slice(0, 3).map((s) => s.id), ["a", "b", "c"]);

  // The evening ends at the event: the closing anchor leg is REPLACED by a
  // measured stop→event leg, the loop opens, the line ends at the event.
  const lastLeg = route.legs[route.legs.length - 1];
  assert.equal(lastLeg.from_label, "C");
  assert.equal(lastLeg.to_label, "Jazz på kajen");
  assert.ok(Number.isFinite(lastLeg.distance_km) && lastLeg.distance_km > 0 && lastLeg.distance_km <= MAX_EVENT_LEG_KM);
  assert.ok(!route.legs.some((l) => l.to_label === "Nearby"), "the closing walk back to start is no longer claimed");
  assert.equal(route.route_shape, "open");
  const lastPathPoint = route.map_path_points[route.map_path_points.length - 1];
  assert.deepEqual(lastPathPoint, { lat: NEAR_EVENT.lat, lng: NEAR_EVENT.lng });
  const lastRoutePoint = route.map_route_points[route.map_route_points.length - 1];
  assert.equal(lastRoutePoint.role, "evening_event");

  // Walking truth recomputed from the FINAL legs (not fabricated).
  const legSum = route.legs.reduce((s, l) => s + l.distance_km, 0);
  assert.ok(Math.abs(route.estimated_km - legSum) < 0.11, `estimated_km ${route.estimated_km} ≈ leg sum ${legSum}`);
  assert.equal(route.daypart_arc[route.daypart_arc.length - 1], "evening");
  assert.equal(route.live_event_stop.event_id, "ev-tonight");

  // The anchor card and the route now AGREE.
  assert.equal(woven.placeStructure.district_day.evening_event.woven_into_route, true);
  assert.ok(Number.isFinite(woven.placeStructure.district_day.evening_event.route_leg_km));

  // Inputs untouched (clone-on-apply).
  assert.equal(result.days[0].primary_route.main_stops.length, 3);
  assert.ok(!placeStructure.district_day.evening_event.woven_into_route);
});

test("an event beyond the evening-hop bound stays an anchor — route unchanged by reference", async () => {
  const result = agnosticResult();
  // ~3 km east of C: a valid walk by the router's general budget, but NOT an
  // honest evening hop — the tighter event gate must refuse it.
  const far = { ...NEAR_EVENT, lat: 41.9, lng: 12.546 };
  const placeStructure = structureWith(far);
  const woven = await weaveEveningEventRouteStop({ result, placeStructure });
  assert.equal(woven.applied, false);
  assert.ok(woven.blockers.includes("event_leg_too_long"), `blockers: ${woven.blockers}`);
  assert.equal(woven.result, result, "unchanged input returned by reference");
  assert.equal(woven.placeStructure, placeStructure);
  assert.equal(woven.interrupt.status, "suggested");
  assert.equal(woven.interrupt.route_mutation, false);
  assert.equal(woven.interrupt.route_anchor_unchanged, true);
  assert.equal(woven.interrupt.requires_user_action, true);
  assert.equal(woven.interrupt.action, "consider_recomposing_around_event");
  assert.ok(woven.interrupt.walking_impact.leg_km > MAX_EVENT_LEG_KM);
  assert.equal(woven.interrupt.event.source_url, NEAR_EVENT.source_url);
});

test("an event the walking validator itself refuses (over leg budget) also stays an anchor", async () => {
  const result = agnosticResult();
  const veryFar = { ...NEAR_EVENT, lat: 41.9, lng: 12.58 }; // ~5.8 km crow-flies east of C
  const woven = await weaveEveningEventRouteStop({ result, placeStructure: structureWith(veryFar) });
  assert.equal(woven.applied, false);
  assert.ok(woven.blockers.includes("walking_validation_failed"), `blockers: ${woven.blockers}`);
  assert.equal(woven.result, result);
  assert.equal(woven.interrupt, undefined, "unvalidated geometry never becomes a route suggestion");
});

test("a non-agnostic (fallback) day NEVER receives the typed place's event", async () => {
  const result = { days: [{ date: "2026-07-12", primary_route: loopRoute() }] }; // no agnostic markers
  const woven = await weaveEveningEventRouteStop({ result, placeStructure: structureWith(NEAR_EVENT) });
  assert.equal(woven.applied, false);
  assert.ok(woven.blockers.includes("day_not_agnostic"));
  assert.equal(woven.result, result);
});

test("a selected-day occurrence cannot be woven into a different route date", async () => {
  const event = { ...NEAR_EVENT, occurrence_date: "2026-07-13" };
  const woven = await weaveEveningEventRouteStop({
    result: agnosticResult(),
    placeStructure: structureWith(event),
  });
  assert.equal(woven.applied, false);
  assert.ok(woven.blockers.includes("event_date_mismatch"));
});

// 12 July 2026 in Europe/Stockholm is UTC+2: the evening begins at 15:00Z.
const MORNING_MARKET = {
  ...NEAR_EVENT,
  id: "ev-market",
  title: "Morning market",
  starts_at: "2026-07-12T08:00:00Z",
  ends_at: "2026-07-12T13:00:00Z",
  time_window: { kind: "continuous" },
  timing_relevance: "now",
  cultural_tier: "cultural",
  salience_score: 7,
  source_url: "https://example.org/ev-market",
};

test("a daytime event that closes before the evening is never woven as the evening stop", async () => {
  const result = agnosticResult();
  const placeStructure = structureWith(MORNING_MARKET);
  const woven = await weaveEveningEventRouteStop({ result, placeStructure });
  assert.equal(woven.applied, false);
  assert.deepEqual(woven.blockers, ["event_not_in_evening"]);
  assert.equal(woven.result, result, "unchanged input returned by reference");
  assert.equal(woven.placeStructure, placeStructure);
  assert.equal(woven.interrupt, undefined);

  // Refused before walking is measured: even a far daytime event produces no
  // suggestion to recompose the evening around it.
  const far = await weaveEveningEventRouteStop({ result, placeStructure: structureWith({ ...MORNING_MARKET, lng: 12.546 }) });
  assert.deepEqual(far.blockers, ["event_not_in_evening"]);
  assert.equal(far.interrupt, undefined);

  // A start-only daytime row states no duration that reaches the evening.
  const startOnly = await weaveEveningEventRouteStop({ result, placeStructure: structureWith({ ...MORNING_MARKET, ends_at: null }) });
  assert.deepEqual(startOnly.blockers, ["event_not_in_evening"]);
});

test("an event on now that lasts past 17:00 local is woven as the evening stop", async () => {
  const running = { ...MORNING_MARKET, id: "ev-running", starts_at: "2026-07-12T12:00:00Z", ends_at: "2026-07-12T19:00:00Z" };
  const woven = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure: structureWith(running) });
  assert.equal(woven.applied, true, `blockers: ${woven.blockers}`);
  const last = woven.result.days[0].primary_route.main_stops.at(-1);
  assert.equal(last.event_id, "ev-running");
  assert.equal(last.daypart, "evening");
  assert.equal(last.ends_at, "2026-07-12T19:00:00Z");
});

test("a first-ranked daytime event on now loses the woven evening stop to the evening event", async () => {
  const jazz = {
    ...MORNING_MARKET,
    id: "ev-jazz",
    title: "Jazz på kajen",
    starts_at: NEAR_EVENT.starts_at,
    ends_at: NEAR_EVENT.ends_at,
    timing_relevance: "tonight",
    salience_score: 6,
    source_url: NEAR_EVENT.source_url,
  };
  const placeStructure = weaveEveningEvent(
    { provenance: "agnostic_anchor", district_day: { areas: [] } },
    { tonight: [MORNING_MARKET, jazz], this_week: [], browse: {} },
    { selectedDate: "2026-07-12" },
  );
  const woven = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure });
  assert.equal(woven.applied, true, `blockers: ${woven.blockers}`);
  const stops = woven.result.days[0].primary_route.main_stops;
  assert.deepEqual(stops.filter((s) => s.is_live_event).map((s) => s.event_id), ["ev-jazz"]);
  assert.equal(stops.at(-1).daypart, "evening");
  assert.equal(woven.placeStructure.district_day.evening_event.id, "ev-jazz");
});

test("a row without a trusted venue clock is left to the anchor gate", async () => {
  const clockless = { ...NEAR_EVENT, timezone: null, time_window: null, occurrence_date: null };
  const woven = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure: structureWith(clockless) });
  assert.equal(woven.applied, true, `blockers: ${woven.blockers}`);
});

test("no geocoded evening event, coordless stops, or missing route → unchanged", async () => {
  const noEvent = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure: structureWith(null) });
  assert.equal(noEvent.applied, false);

  const coordless = loopRoute();
  coordless.main_stops[1] = { id: "b", label: "B" };
  const partial = await weaveEveningEventRouteStop({
    result: agnosticResult(coordless),
    placeStructure: structureWith(NEAR_EVENT),
  });
  assert.equal(partial.applied, false);
  assert.ok(partial.blockers.includes("route_stops_incomplete"));

  const noRoute = await weaveEveningEventRouteStop({
    result: { days: [{ experimental_agnostic_day: true, primary_route: null }] },
    placeStructure: structureWith(NEAR_EVENT),
  });
  assert.equal(noRoute.applied, false);
});

test("the same event already in the route is not woven twice", async () => {
  const route = loopRoute();
  route.main_stops.push({ id: "live-event-ev-tonight", label: "Jazz på kajen", lat: 41.9, lng: 12.521, event_id: "ev-tonight", is_live_event: true });
  const woven = await weaveEveningEventRouteStop({
    result: agnosticResult(route),
    placeStructure: structureWith(NEAR_EVENT),
  });
  assert.equal(woven.applied, false);
  assert.ok(woven.blockers.includes("event_already_in_route"));
});

// Review, 23 Dec 2026: at 18:28 a five-stop day ended with a 28-minute walk to
// a concert that had finished an hour and a half earlier.
const START = { lat: 41.904, lng: 12.489 };
const clockAt = (now, extra = {}) => ({ timezone: "Europe/Stockholm", timezone_known: true,
  requested_date_is_today: true, now: `2026-07-12T${now}:00`, ...extra });
const weaveAt = (event, time) => weaveEveningEventRouteStop({
  result: agnosticResult(), placeStructure: structureWith(event), time, start: START });

test("an event that ends before the day can be there for half an hour is not woven", async () => {
  // The three stops are left about two hours after the start; the event ends at 23:00.
  const late = await weaveAt(NEAR_EVENT, clockAt("21:00"));
  assert.equal(late.applied, false);
  assert.deepEqual(late.blockers, ["event_over_before_arrival"]);
  assert.equal(late.placeStructure.district_day.evening_event, NEAR_EVENT, "it stays a Live suggestion");
  assert.equal(late.result.days[0].primary_route.main_stops.length, 3);

  const early = await weaveAt(NEAR_EVENT, clockAt("19:00"));
  assert.equal(early.applied, true, `blockers: ${early.blockers}`);
  assert.equal(early.result.days[0].primary_route.main_stops.at(-1).arrival_hours, undefined);

  const pastMidnight = await weaveAt({ ...NEAR_EVENT, ends_at: "2026-07-12T23:30:00Z" }, clockAt("21:00"));
  assert.equal(pastMidnight.applied, true, "01:30 the next morning is after the arrival, not before it");
});

test("without a published end, a trusted clock or a day that is today, no arrival is judged", async () => {
  for (const [label, event, time] of [
    ["no end", { ...NEAR_EVENT, ends_at: null }, clockAt("21:00")],
    ["an end that is only a date", { ...NEAR_EVENT, ends_at: "2026-07-12" }, clockAt("21:00")],
    ["another date", NEAR_EVENT, clockAt("21:00", { requested_date_is_today: false, now: "2026-07-11T21:00:00" })],
    ["untrusted timezone", NEAR_EVENT, clockAt("21:00", { timezone_known: false, requested_date_is_today: null })],
    ["no clock", NEAR_EVENT, undefined],
  ]) {
    const woven = await weaveAt(event, time);
    assert.equal(woven.applied, true, `${label}: ${woven.blockers}`);
  }
});

test("an explicit Live choice stays in the day and says that the visit does not fit", async () => {
  const chosen = { ...NEAR_EVENT, explicit_live_choice: true };
  const late = await weaveAt(chosen, clockAt("21:00"));
  assert.equal(late.applied, true, `blockers: ${late.blockers}`);
  assert.deepEqual(late.result.days[0].primary_route.main_stops.at(-1).arrival_hours,
    { status: "ended", opens: null, basis: "planning_estimate" });
  const early = await weaveAt(chosen, clockAt("19:00"));
  assert.equal(early.result.days[0].primary_route.main_stops.at(-1).arrival_hours, undefined);
});

test("a later concert is tried when the first one is over before the day gets there", async () => {
  const later = { ...NEAR_EVENT, id: "ev-late", title: "Late set", starts_at: "2026-07-12T21:00:00Z", ends_at: "2026-07-12T23:30:00Z" };
  const placeStructure = structureWith(NEAR_EVENT);
  Object.defineProperty(placeStructure, MUSIC_ROUTE_ALTERNATIVES, { value: [later] });
  const woven = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure,
    time: clockAt("21:00"), start: START });
  assert.equal(woven.applied, true, `blockers: ${woven.blockers}`);
  assert.equal(woven.result.days[0].primary_route.main_stops.at(-1).event_id, "ev-late");
});

test("an end that is not after the start states no closing time", async () => {
  for (const ends_at of [NEAR_EVENT.starts_at, "2026-07-12T18:00:00Z"]) {
    for (const explicit_live_choice of [false, true]) {
      const woven = await weaveAt({ ...NEAR_EVENT, ends_at, explicit_live_choice }, clockAt("21:00"));
      assert.equal(woven.applied, true, `${ends_at}: ${woven.blockers}`);
      assert.equal(woven.result.days[0].primary_route.main_stops.at(-1).arrival_hours, undefined);
    }
  }
});

test("a dinner the day has placed in the evening is waited for before the event", async () => {
  const result = agnosticResult();
  const dinner = result.days[0].primary_route.main_stops.at(-1);
  Object.assign(dinner, { covered_preferences: ["food"], selected_day_hours: { status: "known", all_day: false,
    windows: [{ opens: "18:00", closes: "23:00" }] } });
  const short = { ...NEAR_EVENT, starts_at: "2026-07-12T15:00:00Z", ends_at: "2026-07-12T16:45:00Z" };
  const weave = () => weaveEveningEventRouteStop({ result, placeStructure: structureWith(short), time: clockAt("14:00"), start: START });
  assert.equal((await weave()).applied, true, "nothing says the day waits for the dinner");
  dinner.arrival_hours = { status: "planned_later", opens: "18:00", basis: "planning_estimate" };
  assert.deepEqual((await weave()).blockers, ["event_over_before_arrival"], "dinner ends at 18:30 at the earliest");
});

test("an event kept through a manual edit stays and says that the visit does not fit", async () => {
  const woven = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure: structureWith(NEAR_EVENT),
    time: clockAt("21:00"), start: START, keepEvent: true });
  assert.equal(woven.applied, true, `blockers: ${woven.blockers}`);
  assert.equal(woven.result.days[0].primary_route.main_stops.at(-1).arrival_hours.status, "ended");
});

test("a concert after the hour the reader must be done never joins the day by itself", async () => {
  // The event starts at 20:00 or later; the train leaves at 18:00.
  const time = clockAt("12:00", { plan_end: "18:00" });
  const refused = await weaveAt(NEAR_EVENT, time);
  assert.deepEqual([refused.applied, refused.blockers], [false, ["event_after_day_end"]]);
  assert.equal(refused.placeStructure.district_day.evening_event, NEAR_EVENT, "it stays a Live suggestion");
  assert.equal((await weaveAt({ ...NEAR_EVENT, explicit_live_choice: true }, time)).applied, true, "one the reader chose stays");
  assert.equal((await weaveAt(NEAR_EVENT, clockAt("12:00", { plan_end: "23:30" }))).applied, true);
  const earlier = { ...NEAR_EVENT, id: "ev-early", starts_at: "2026-07-12T14:00:00Z", ends_at: "2026-07-12T16:00:00Z" };
  const placeStructure = structureWith(NEAR_EVENT);
  Object.defineProperty(placeStructure, MUSIC_ROUTE_ALTERNATIVES, { value: [earlier] });
  const woven = await weaveEveningEventRouteStop({ result: agnosticResult(), placeStructure, time, start: START });
  assert.equal(woven.result.days[0].primary_route.main_stops.at(-1).event_id, "ev-early", `blockers: ${woven.blockers}`);
});
