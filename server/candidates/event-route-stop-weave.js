"use strict";

/**
 * Weave the evening anchor INTO the route as a WALKING-VALIDATED final stop.
 *
 * The evening-event-weave (#317/#330) gives the day an honest anchor: a genuine,
 * salience-gated tonight-event with real time + source — but explicitly "an
 * ANCHOR, not a walking-validated route stop". This module is that next step:
 * when the anchor is a genuinely walkable extension of the composed day, the
 * event becomes the day's LAST STOP — sequenced, walking-validated, on the map,
 * in the Google Maps link — so the route itself ends where the evening ends.
 *
 * Honesty rules (each fails CLOSED — the anchor card stays, the route is
 * returned unchanged):
 *   - Only a day the agnostic engine actually produced is touched (the day-level
 *     markers, the same signal anywhere-render-decision trusts). A fallback
 *     city's route NEVER gets the typed place's event.
 *   - The stop is labelled `daypart: "evening"`, so an event whose stated window
 *     closes before the evening of its day is refused — before any walk or
 *     interrupt is claimed.
 *   - On a day that starts now, an event whose published end comes before the
 *     planning estimate (planner/arrival-estimate) can be there is refused too.
 *     The estimate only refuses; it is never published as an arrival time.
 *   - The extended stop order re-runs the EXISTING walking validator
 *     (validateAgnosticWalkingOrder) in the supplied order — no reordering, no
 *     optimizing — and the new leg must be a short evening hop
 *     (<= MAX_EVENT_LEG_KM), not a trek.
 *   - The walk claim stays truthful: on a loop route the closing walk back to
 *     the start is REPLACED by the walk to the event (the evening ends at the
 *     event, so the day no longer claims a return leg) and the shape becomes
 *     "open". Distances/minutes are recomputed from the actual final legs.
 *   - The stop is marked (`is_live_event`, `event_id`, time window, source) —
 *     never dressed as a stable place.
 *
 * Pure with respect to its inputs (returns clones on apply, the original
 * references when not applied). Deterministic given the injected router.
 */

const { validateAgnosticWalkingOrder } = require("../planner/agnostic-route-walking-validation");
const { classifyEventSourceLink } = require("../pulse-sources/event-source-link");
const { MUSIC_ROUTE_ALTERNATIVES, eventReachesEvening } = require("./evening-event-weave");

// A woven evening stop must be a short hop from where the day already ends —
// beyond this the event stays an anchor (real, sourced, but with no walk claim).
const { matchesPreferenceFocus } = require("../planner/preference-focus");
const { MIN_STAY_MINUTES, dayStartMinute, planTimeline } = require("../planner/arrival-estimate");
const { planningClock } = require("../planner/agnostic-route-context");
const { clockMinutes } = require("../../shared/day-window.mjs");
const { datePartsInTimezone } = require("../pulse-sources/source-event-time");

const MAX_EVENT_LEG_KM = 2.5;

function isAgnosticDay(day) {
  if (!day || typeof day !== "object") return false;
  return (
    day.experimental_agnostic_route_applied === true ||
    day.experimental_agnostic_day === true ||
    day.source === "agnostic_route_output_experiment"
  );
}

function finiteCoord(value) {
  return value && Number.isFinite(value.lat) && Number.isFinite(value.lng);
}

function round1(n) {
  return Number(n.toFixed(1));
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function refusedForWalkingDistance(outcome) {
  return outcome.blockers.some(blocker =>
    ["event_leg_too_long", "walking_leg_budget_exceeded", "walking_budget_exceeded"].includes(blocker));
}

// Another concert may be nearer, or last longer.
function anotherEventMayFit(outcome) {
  return refusedForWalkingDistance(outcome) || ["event_over_before_arrival", "event_after_day_end"].some((blocker) => outcome.blockers.includes(blocker));
}

// Whether the event's published end comes before the day can be there for a
// minimum visit. `time` is the server's own time context: without a trusted
// clock, for another date or with no published end, nothing is judged.
function endsBeforeVisit(event, stops, legMinutes, time, start) {
  const clock = planningClock(time);
  if (!clock) return false;
  // Feeds repeat the start as the end when they know no end.
  if (Date.parse(event.ends_at) <= Date.parse(event.starts_at)) return false;
  // A date alone states no closing time.
  const ends = /T\d{2}:\d{2}/.test(String(event.ends_at || "")) ? datePartsInTimezone(event.ends_at, time.timezone) : null;
  // A published dinner no longer carries its daypart, only that it was placed later.
  const planned = stops.map((stop) =>
    (stop.arrival_hours?.status === "planned_later" ? { ...stop, plannedMealDaypart: "evening" } : stop));
  const line = planTimeline(planned, { start, startMinute: dayStartMinute(clock) });
  if (!ends || !line?.length) return false;
  const daysAhead = Math.round((Date.UTC(ends.year, ends.month - 1, ends.day) - Date.parse(`${clock.date}T00:00:00Z`)) / 86400000);
  const endMinute = daysAhead * 24 * 60 + ends.hour * 60 + ends.minute;
  return endMinute < line.at(-1).departure + Math.round(legMinutes) + MIN_STAY_MINUTES.visit;
}

/** Whether the event begins too late for a visit before the hour the traveller must be done. */
function startsAfterDayEnd(event, date, time) {
  const end = clockMinutes(time?.plan_end);
  if (end === null || time?.timezone_known !== true || !/T\d{2}:\d{2}/.test(String(event.starts_at || ""))) return false;
  const starts = datePartsInTimezone(event.starts_at, time.timezone);
  if (!starts) return false;
  const daysAhead = Math.round((Date.UTC(starts.year, starts.month - 1, starts.day) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
  return daysAhead * 1440 + starts.hour * 60 + starts.minute + MIN_STAY_MINUTES.visit > end;
}

/**
 * @returns {Promise<{result: object, placeStructure: object|null, applied: boolean, blockers: string[], interrupt?: object, finalWalkingValidation?: object}>}
 *   `result`/`placeStructure` are the inputs when not applied, clones when applied.
 */
async function weaveEveningEventRouteStop(options = {}) {
  const { placeStructure } = options;
  const alternatives = placeStructure?.district_day?.evening_event?.explicit_live_choice === true
    ? null : placeStructure?.[MUSIC_ROUTE_ALTERNATIVES];
  const trialOptions = alternatives ? options : { ...options, validateFinalWalking: null };
  const first = await weaveRouteStop(trialOptions);
  if (!anotherEventMayFit(first)) return first;
  // Preserve salience order and the original anchor/suggestion if none fits.
  // Transport or evidence failures are terminal, with no extra router attempt.
  for (const event of alternatives || []) {
    const alternative = await weaveRouteStop({
      ...trialOptions,
      placeStructure: { ...placeStructure, district_day: { ...placeStructure.district_day, evening_event: event } },
    });
    if (alternative.applied) return alternative;
    if (!anotherEventMayFit(alternative)) break;
  }
  return first;
}

async function weaveRouteStop({ result, placeStructure, walkingRouter, walkingConfig, requestedPreferences = [], validateFinalWalking, time = null, start = null, keepEvent = false }) {
  const unchanged = (blockers, interrupt = null) => ({
    result,
    placeStructure,
    applied: false,
    blockers,
    ...(interrupt ? { interrupt } : {}),
  });

  const day = result && Array.isArray(result.days) ? result.days[0] : null;
  if (!isAgnosticDay(day)) return unchanged(["day_not_agnostic"]);
  const route = day.primary_route;
  const event = placeStructure && placeStructure.district_day ? placeStructure.district_day.evening_event : null;
  if (!event || !finiteCoord(event) || !(event.title || event.id)) return unchanged(["no_geocoded_evening_event"]);
  if (event.occurrence_date && day.date && event.occurrence_date !== day.date) {
    return unchanged(["event_date_mismatch"]);
  }
  // A row with no trusted venue clock cannot be judged here (null) and stays
  // with the anchor gate, which requires that clock for every selected day.
  if (eventReachesEvening(event, event.occurrence_date) === false) {
    return unchanged(["event_not_in_evening"]);
  }
  if (!route || !Array.isArray(route.main_stops)) return unchanged(["no_route"]);

  // An unclassified event remains a separate Live suggestion. Timing and
  // proximity alone do not authorize adding a new interest to the main day.
  if (!matchesPreferenceFocus(event, requestedPreferences) && event.explicit_live_choice !== true) return unchanged(["event_outside_preference_focus"]);

  const coordStops = route.main_stops.filter(finiteCoord);
  if (coordStops.length < 2 || coordStops.length !== route.main_stops.length) {
    return unchanged(["route_stops_incomplete"]);
  }
  const lastStop = coordStops[coordStops.length - 1];
  const eventLabel = event.title || `Event ${event.id}`;
  if (route.main_stops.some((s) => s.event_id && event.id && s.event_id === event.id)) {
    return unchanged(["event_already_in_route"]);
  }
  const eventPoint = { lat: event.lat, lng: event.lng };
  const eventRoutePoint = { label: eventLabel, ...eventPoint, role: "evening_event" };
  const routePoints = Array.isArray(route.map_route_points) && route.map_route_points.length
    ? [...(route.map_route_points.at(-1)?.role === "end" ? route.map_route_points.slice(0, -1) : route.map_route_points),
      eventRoutePoint]
    : null;

  // When composition requires a final chain check, route the same published
  // order here so the shortlist can respond to its real walking budget.
  // Ordinary weaves retain their existing main-stop walking validation.
  let validation;
  try {
    validation = validateFinalWalking ? await validateFinalWalking(routePoints) : await validateAgnosticWalkingOrder({
      stops: [...coordStops.map((s) => ({ lat: s.lat, lng: s.lng, label: s.label })), { lat: event.lat, lng: event.lng, label: eventLabel }],
      // Callers (buildApp) default these to null; the validator's own defaults
      // only engage on undefined.
      walkingRouter: typeof walkingRouter === "function" ? walkingRouter : undefined,
      walkingConfig: walkingConfig || undefined,
    });
  } catch (_error) {
    return unchanged(["walking_validation_error"]);
  }
  const legs = validation && validation.valid && validation.result && Array.isArray(validation.result.legs)
    ? validation.result.legs
    : null;
  if (!legs || legs.length !== (validateFinalWalking ? routePoints.length - 1 : coordStops.length)) {
    return unchanged(["walking_validation_failed", ...((validation && validation.blockers) || [])]);
  }
  const eventLeg = legs[legs.length - 1];
  const legKm = Number(eventLeg && eventLeg.distance_km);
  const legMinutes = Number(eventLeg && eventLeg.estimated_walk_minutes);
  if (!Number.isFinite(legKm) || !Number.isFinite(legMinutes)) return unchanged(["event_leg_unmeasurable"]);
  if (legKm > MAX_EVENT_LEG_KM) {
    return unchanged(
      ["event_leg_too_long"],
      buildPulseRouteInterrupt({ status: "suggested", event, lastStop, legKm, legMinutes }),
    );
  }
  const overBeforeVisit = endsBeforeVisit(event, coordStops, legMinutes, time, start);
  // A concert at eight is no end to a day that must be done by two. One the
  // reader chose stays, and the page says that it starts after that.
  if (startsAfterDayEnd(event, day.date, time) && event.explicit_live_choice !== true && !keepEvent) return unchanged(["event_after_day_end"]);
  if (overBeforeVisit && event.explicit_live_choice !== true && !keepEvent) return unchanged(["event_over_before_arrival"]);

  // Apply — on clones, never on the caller's objects.
  const nextResult = deepClone(result);
  const nextDay = nextResult.days[0];
  const nextRoute = nextDay.primary_route;
  const sourceLink = classifyEventSourceLink(event.source_url);

  nextRoute.main_stops.push({
    id: `live-event-${event.id || "tonight"}`,
    label: eventLabel,
    lat: event.lat,
    lng: event.lng,
    type: null,
    area: null,
    tags: [],
    summary: null,
    drawer_query: eventLabel,
    daypart: "evening",
    is_live_event: true,
    // Preserve classified experience evidence through final promotion; do not
    // manufacture a stable-place type for an ephemeral event.
    cultural_tier: event.cultural_tier || null,
    ...(event.covered_preferences?.includes("live_music") ? { covered_preferences: ["live_music"] } : {}),
    event_id: event.id || null,
    live_occurrence_id: event.live_occurrence_id || null,
    live_choice_eligible: event.live_choice_eligible === true,
    starts_at: event.starts_at || null,
    ends_at: event.ends_at || null,
    starts_on: event.starts_on || null,
    ends_on: event.ends_on || null,
    time_window: event.time_window || null,
    occurrence_date: event.occurrence_date || null,
    timezone: event.timezone || null,
    // The reader chose or kept this event, so it stays and the conflict is said.
    ...(overBeforeVisit ? { arrival_hours: { status: "ended", opens: null, basis: "planning_estimate" } } : {}),
    anchor_weight: 1,
    trust: { source_tier: "official", confidence: "medium", human_verified: false, freshness: "fresh" },
    provisional: false,
    // `label` is the feed that listed the event; `link_*` says where `url`
    // actually leads (see pulse-sources/event-source-link).
    source: {
      kind: "live_event_feed",
      label: event.source_label || null,
      url: event.source_url || null,
      link_kind: sourceLink.source_link_kind,
      link_host: sourceLink.source_link_host,
    },
    provenance: {
      why_included: "Genuine selected-day event near the day's end — woven as the evening stop after walking validation.",
      attribution: [{ label: event.source_label || null, url: event.source_url || null, license: event.license || null }],
    },
  });

  // The evening now ends at the event: on a loop, the closing walk back to the
  // start anchor is no longer part of the day's claim — replace it.
  const routeLegs = Array.isArray(nextRoute.legs) ? nextRoute.legs : [];
  const closing = routeLegs[routeLegs.length - 1];
  const stopLabels = new Set(coordStops.map((s) => String(s.label)));
  let removedKm = 0;
  if (
    closing &&
    String(closing.from_label) === String(lastStop.label) &&
    !stopLabels.has(String(closing.to_label))
  ) {
    removedKm = Number.isFinite(closing.distance_km) ? closing.distance_km : 0;
    routeLegs.pop();
  }
  routeLegs.push({
    from_label: lastStop.label,
    to_label: eventLabel,
    distance_km: round1(legKm),
    estimated_walk_minutes: Math.round(legMinutes),
  });
  nextRoute.legs = routeLegs;

  if (validateFinalWalking) {
    nextRoute.estimated_km = validation.result.estimatedKm;
  } else if (Number.isFinite(nextRoute.estimated_km)) {
    nextRoute.estimated_km = round1(Math.max(0, nextRoute.estimated_km - removedKm + legKm));
  }
  const legKms = routeLegs.map((l) => Number(l.distance_km)).filter(Number.isFinite);
  if (legKms.length) nextRoute.longest_leg_km = round1(Math.max(...legKms));
  const legMins = routeLegs.map((l) => Number(l.estimated_walk_minutes)).filter(Number.isFinite);
  if (legMins.length) nextRoute.average_leg_minutes = Math.round(legMins.reduce((a, b) => a + b, 0) / legMins.length);
  if (Array.isArray(nextRoute.daypart_arc)) nextRoute.daypart_arc.push("evening");

  if (Array.isArray(nextRoute.map_path_points) && nextRoute.map_path_points.length) {
    const first = nextRoute.map_path_points[0];
    const last = nextRoute.map_path_points[nextRoute.map_path_points.length - 1];
    // Loop geometry closes back on the start point — the evening line now ends
    // at the event instead.
    if (first && last && first.lat === last.lat && first.lng === last.lng) nextRoute.map_path_points.pop();
    nextRoute.map_path_points.push(eventPoint);
  }
  if (routePoints) nextRoute.map_route_points = deepClone(routePoints);
  if (nextRoute.route_shape === "loop") nextRoute.route_shape = "open";
  nextRoute.live_event_stop = {
    event_id: event.id || null,
    leg_km: round1(legKm),
    leg_minutes: Math.round(legMinutes),
  };

  const nextStructure = deepClone(placeStructure);
  nextStructure.district_day.evening_event = {
    ...nextStructure.district_day.evening_event,
    woven_into_route: true,
    route_leg_km: round1(legKm),
    route_leg_minutes: Math.round(legMinutes),
  };

  return {
    result: nextResult,
    placeStructure: nextStructure,
    applied: true,
    blockers: [],
    ...(validateFinalWalking ? { finalWalkingValidation: validation } : {}),
    interrupt: buildPulseRouteInterrupt({ status: "applied", event, lastStop, legKm, legMinutes }),
  };
}

function buildPulseRouteInterrupt({ status, event, lastStop, legKm, legMinutes }) {
  const applied = status === "applied";
  return {
    contract: "pulse_route_interrupt_v1",
    status,
    route_mutation: applied,
    route_anchor_unchanged: true,
    requires_user_action: !applied,
    action: applied ? "evening_extension_applied" : "consider_recomposing_around_event",
    proposed_position: "after_final_stop",
    event: {
      id: event.id || null,
      title: event.title || null,
      lat: event.lat,
      lng: event.lng,
      starts_at: event.starts_at || null,
      ends_at: event.ends_at || null,
      occurrence_date: event.occurrence_date || null,
      timezone: event.timezone || null,
      source_label: event.source_label || null,
      source_url: event.source_url || null,
      ...classifyEventSourceLink(event.source_url),
    },
    walking_impact: {
      from_stop_id: lastStop.id || null,
      from_stop_label: lastStop.label || null,
      leg_km: round1(legKm),
      leg_minutes: Math.round(legMinutes),
      auto_weave_limit_km: MAX_EVENT_LEG_KM,
    },
    reasons: [applied ? "walking_validated_evening_extension" : "outside_auto_weave_limit"],
  };
}

module.exports = { weaveEveningEventRouteStop, MAX_EVENT_LEG_KM };
