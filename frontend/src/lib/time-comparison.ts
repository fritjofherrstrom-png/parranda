import { normalizeDayEdit, type DayEdit } from "../../../shared/planner-intent.mjs";
import { clockMinutes, SHORTEST_WINDOW } from "../../../shared/day-window.mjs";
import { MEAL_TYPES } from "../../../shared/usual-stays.mjs";
import { stopTitleText } from "../../../shared/readable-name.mjs";
import { clockLabel, dayClock, usualStay } from "./day-clock.mjs";
import { primaryRouteStops } from "./maps-links.mjs";
import { routePreferenceCoverage } from "./route-context-view.mjs";
import { placeClock, stopId } from "./street-day.mjs";
import { stopHoursUnknown } from "./stop-card-facts.mjs";
import { anywhereDecision } from "./anywhere-decision";
import { TRUSTED_TIMEZONES } from "./place-timezones.mjs";

type Lang = "sv" | "en";
export type TimeChoice = {
  edit: DayEdit;
  label: string;
  conflict?: { name: string | null; stay: number; available: number };
};
export type Comparison = {
  done: string; margin: number; walk: number; distance: number | null;
  stops: { label: string; at: string; added: boolean; uncertain: boolean }[];
};
export type ReviewedEdit = { body: any; response: Pick<Response, "status" | "ok"> };
export type ComparisonTiming = Pick<Comparison, "done" | "walk" | "margin"> & { uncertain: boolean };

function ordinary(stops: any[]) {
  return stops.length >= 2 && stops.length <= 6 && stops.every(stop =>
    stop && stopId(stop) && !stop.chosen_event && !stop.is_live_event && !stop.live_occurrence_id) &&
    new Set(stops.map(stopId)).size === stops.length;
}

// No inferred walking time. The same published legs must account for the
// complete line on screen, without an endpoint or an ambiguous label.
function walksFor(route: any, stops: any[]) {
  const legs = route?.legs;
  const points = route?.map_route_points;
  if (!Array.isArray(legs) || legs.length !== stops.length - 1 ||
      (points != null && (!Array.isArray(points) || points.some((p: any) => p?.role === "start" || p?.role === "end")))) return null;
  const names = stops.map(s => String(s.label || s.name || "").trim());
  if (names.includes("") || new Set(names).size !== names.length) return null;
  const walks = [0];
  for (const [i, leg] of legs.entries()) {
    if (typeof leg?.from_label !== "string" || typeof leg?.to_label !== "string" ||
        leg.from_label.trim() !== names[i] || leg.to_label.trim() !== names[i + 1] ||
        !Number.isFinite(leg.estimated_walk_minutes) || leg.estimated_walk_minutes < 0) return null;
    walks.push(leg.estimated_walk_minutes);
  }
  return walks;
}

/** Only total a line whose clock, full visits and every connecting walk agree. */
export function dayTiming(route: any, date: string | undefined, time: any) {
  const stops = route?.main_stops;
  if (!date || time?.timezone_known !== true || !TRUSTED_TIMEZONES.has(time.timezone_trust) ||
      time.plan_end_passed || (time.plan_date && time.plan_date !== date) ||
      !Array.isArray(stops) || !ordinary(stops)) return null;
  const walks = walksFor(route, stops);
  if (!walks || !walks.every(Number.isSafeInteger)) return null;
  const clock = dayClock({ stops, walks, date, now: time.now, planStart: time.plan_start,
    planEnd: time.plan_end, includeBreakdown: true });
  if (!clock?.breakdown) return null;
  return { ...clock.breakdown, start: clock.start, uncertain: stops.some(stopHoursUnknown) };
}

// Compare the current stops locally. Moving the start by at most the wait
// keeps the last visit from slipping, even before five-minute rounding.
export function timeSuggestion(route: any, date: string, time: any, current: NonNullable<ReturnType<typeof dayTiming>>,
  picks: string[], lang: Lang) {
  const stops = route.main_stops;
  const walks = walksFor(route, stops);
  const from = clockMinutes(current.start);
  const local = placeClock(time);
  if (!walks || from === null || !local || date < local.date ||
      (date === local.date && local.clock > current.start)) return null;
  const until = clockMinutes(time.plan_end);
  for (let at = Math.min(21 * 60, Math.floor((from + current.wait) / 30) * 30); at >= from + 15; at -= 30) {
    if (until !== null && until - at < SHORTEST_WINDOW) continue;
    const start = clockLabel(at);
    const after = dayClock({ stops, walks, date, now: time.now, planStart: start,
      planEnd: time.plan_end, includeBreakdown: true })?.breakdown;
    if (after && current.wait - after.wait >= at - from && after.done === current.done) {
      return { kind: "wait" as const, start, saved: current.wait - after.wait };
    }
  }
  // Only the final leg can be omitted without inventing a connecting walk.
  const last = stops.at(-1), minutes = walks.at(-1)!;
  if (stops.length < 3 || minutes < 20 || minutes * 3 < current.walk || MEAL_TYPES.has(last.type)) return null;
  const before = routePreferenceCoverage(stops, picks);
  const kept = routePreferenceCoverage(stops.slice(0, -1), picks);
  if (!kept.has_coverage_evidence || !kept.covered_preferences.length ||
      before.covered_preferences.some(p => !kept.covered_preferences.includes(p)) ||
      before.partial_preferences.some(p => !kept.partial_preferences.includes(p))) return null;
  const name = stopTitleText(last, lang), previous = stopTitleText(stops.at(-2), lang);
  return name && previous ? { kind: "walk" as const, id: stopId(last), name, previous, minutes } : null;
}

export function startStillAhead(time: any, date: string) {
  const local = placeClock(time);
  if (!local) return typeof time?.now === "string" && time.now.slice(0, 10) < date;
  return local.date < date || (local.date === date && local.clock < time.plan_start);
}

// A two-stop day needs a replacement. Longer days can give up one visit.
// Existing pins stay in the retained set. The longest visit is suggested
// first, leaving the choice of which stop can change to the traveller.
export function timeChoices(original: any, picks: string[], priority: string[], pins: string[], lang: Lang) {
  const stops = primaryRouteStops(original);
  if (original?.days?.length !== 1 || !ordinary(stops)) return null;
  const ids = stops.map(stopId);
  const walks = walksFor(original.days[0].primary_route, stops);
  if (!walks || pins.some(id => !ids.includes(id))) return null;
  const time = original.agnostic_route_output_experiment?.context?.time;
  const start = clockMinutes(time?.plan_start), end = clockMinutes(time?.plan_end);
  if (start === null || end === null || end <= start) return null;
  const available = end - start;
  const replace = stops.length === 2;
  const options: TimeChoice[] = [];
  for (const [i, stop] of stops.entries()) {
    if (pins.includes(ids[i])) continue;
    const label = stopTitleText(stop, lang);
    const matches = routePreferenceCoverage([stop], picks);
    const preferred = [...priority, ...picks].find(p => matches.covered_preferences.includes(p))
      ?? [...priority, ...picks].find(p => matches.partial_preferences.includes(p)) ?? picks[0];
    const edit = normalizeDayEdit({
      version: 1, action: replace ? "replace" : "remove", slot_index: i, candidate_id: ids[i],
      retained_candidate_ids: ids.filter(id => id !== ids[i]),
      target_stop_count: replace ? ids.length : ids.length - 1,
      replacement_preference: replace ? preferred : null, removed_candidate_ids: replace ? [] : [ids[i]],
    });
    if (!label || !edit) continue;
    // A lower bound only. The new walk, opening waits and any replacement
    // are still unknown. No route can recover time spent at retained stops.
    const kept = stops.filter((_, j) => j !== i);
    const stay = kept.reduce((sum, s) => sum + usualStay(s), 0);
    const conflict = stay > available ? {
      name: kept.length === 1 ? stopTitleText(kept[0], lang) : null, stay, available,
    } : undefined;
    options.push({ label, edit, conflict });
  }
  options.sort((a,b) => usualStay(stops[b.edit.slot_index]) - usualStay(stops[a.edit.slot_index])
    || b.edit.slot_index - a.edit.slot_index);
  return options.length ? { options, walk: walks.reduce((sum, n) => sum + n, 0) } : null;
}

export function compareDay(original: any, offered: any, edit: DayEdit, excluded: string[], lang: Lang): Comparison | null {
  if (offered?.live_events?.pending) return null;
  return checkedRoute(original, offered, edit, excluded, lang);
}

// Until the calendar is final, expose only timing for this exact route.
// The completed day still goes through compareDay before it can be applied.
export function pendingComparisonTiming(original: any, offered: any, edit: DayEdit, excluded: string[], lang: Lang): ComparisonTiming | null {
  const events = offered?.live_events;
  if (events?.pending !== true || events.selected_date !== original.days[0].date) return null;
  const route = checkedRoute(original, offered, edit, excluded, lang);
  if (!route) return null;
  const { done, walk, margin, stops } = route;
  return { done, walk, margin, uncertain: stops.some(stop => stop.uncertain) };
}

// Both the timing and the finished offer require the same validated edit.
function checkedRoute(original: any, offered: any, edit: DayEdit, excluded: string[], lang: Lang): Comparison | null {
  const decision = anywhereDecision();
  const cls = decision.classifyAnywhereResult(offered);
  if (!decision.isComposedStatus(cls.status)) return null;
  const next = decision.safeResponseFor(offered, cls);
  const before = original.agnostic_route_output_experiment;
  const after = next.agnostic_route_output_experiment;
  const a = before?.intake?.resolved, b = after?.intake?.resolved;
  if (after?.promotion?.promote === false) return null;
  if (a?.place_ref ? b?.place_ref !== a.place_ref : !a?.label || a.label !== b?.label) return null;
  const day = next.days?.[0], prior = before?.context?.time, time = after?.context?.time;
  if (next.days?.length !== 1 || !day?.date || day.date !== original.days[0].date || !time?.plan_start || time.plan_start !== prior?.plan_start ||
      !time.plan_end || time.plan_end !== prior?.plan_end || (time.plan_date && time.plan_date !== day.date) ||
      !startStillAhead(time, day.date)) return null;
  const receipt = after?.day_edit;
  const stops = primaryRouteStops(next);
  if (!ordinary(stops) || receipt?.version !== 1 || receipt.status !== "applied" || receipt.action !== edit.action ||
      receipt.candidate_id !== edit.candidate_id || receipt.unavailable_retained_candidate_ids?.length ||
      receipt.target_stop_count !== edit.target_stop_count || receipt.actual_stop_count !== stops.length ||
      !Array.isArray(receipt.result_candidate_ids) || receipt.result_candidate_ids.length !== stops.length ||
      after?.pinned_candidates?.unhonored?.length) return null;
  const expected = [...edit.retained_candidate_ids];
  const replace = edit.action === "replace";
  if (replace) expected.splice(edit.slot_index, 0, receipt.replacement_candidate_id);
  if (stops.length !== expected.length || stops.some((s, i) => stopId(s) !== expected[i] ||
      receipt.result_candidate_ids[i] !== expected[i] || excluded.includes(stopId(s)) ||
      stopId(s) === edit.candidate_id)) return null;
  const walks = walksFor(day.primary_route, stops);
  if (!walks) return null;
  const clock = dayClock({ stops, walks, date: day.date, now: time.now, planStart: time.plan_start, planEnd: time.plan_end, strictEnd: true });
  const end = clockMinutes(time.plan_end), done = clockMinutes(clock?.done);
  if (!clock?.done || end === null || done === null || done > end || clock.over) return null;
  const distance = day.primary_route.estimated_km;
  return {
    done: clock.done, margin: end - done, walk: walks.reduce((sum, n) => sum + n, 0),
    distance: Number.isFinite(distance) && distance >= 0 ? distance : null,
    stops: stops.map((s, i) => ({ label: stopTitleText(s, lang), at: clock.times[i],
      added: replace && i === edit.slot_index, uncertain: stopHoursUnknown(s) })),
  };
}
