"use strict";

/**
 * Events the traveller put in their day from What's on.
 *
 * Unlike the evening event the planner weaves in by itself, these were chosen
 * by a person, at any hour, and stand in the day where their own clock puts
 * them: the opera last, the market before lunch. The day is walked through in
 * every order with the stays the page counts with, and the one where lunch is
 * lunch, the doors are open and the walk is short is the day. The walk itself is
 * measured afterwards, over the whole new chain, by the check that measures
 * every day.
 */

const { createHash } = require("node:crypto");
const { beforeTheShow, DINNER_FROM, eventClosesOf, eventStartOf, eventStayOf, isOpenHouse, isOpenRun, MEAL_TYPES, usualStayOf, waitsForEvening } = require("../../shared/usual-stays.mjs");
const { clockMinutes } = require("../../shared/day-window.mjs");
const { classifyEventSourceLink } = require("../pulse-sources/event-source-link");
const { normalizeSourceEventDateTime } = require("../pulse-sources/source-event-time");
const { planningWindows } = require("../place-candidates/opening-hours");
const { MIN_STAY_MINUTES, arrivalStatus, legMinutes } = require("./arrival-estimate");

const MAX_CHOSEN = 3;
const LABEL_CHARS = 120;
const DAY_STARTS = { first: 9 * 60 + 30, last: 13 * 60, step: 30, earliest: 8 * 60, liked: 10 * 60 };
const LUNCH = [11 * 60 + 30, 14 * 60 + 30], DINNER = [17 * 60 + 30, 21 * 60];
const SIGHTS_CLOSE = 17 * 60;
const LATE = 23 * 60;
const EVENING = 16 * 60;
/** What a free afternoon costs at most: an hour of waiting. */
const FREE_AFTERNOON = 24;
const INDOOR = new Set(["museum", "gallery", "castle", "palace", "church", "mosque", "synagogue", "temple", "library", "shop", "bookshop", "vintage-shop"]);
/** A stop leaves the day only when the day is this much better for it: about the cost of a lunch an hour late. */
const WORTH_LEAVING_OUT = 180;
/** Orders looked at before the best so far is good enough. */
const MAX_TRIES = 60_000;
/** Before this, a clock on a day's page belongs to the night that began the day before. */
const DAY_BEGINS = "05:00";

/** The day-bound name of an event in What's on: the same event on another day is another choice. */
const choiceId = (planId, date) => `live:${date}:${planId}`;
const planIdOf = (eventId) => createHash("sha256").update(JSON.stringify(["whats_on", eventId])).digest("hex").slice(0, 32);

const addDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
const instant = (date, clock, timezone) => normalizeSourceEventDateTime(`${date}T${clock}:00`, { timezone });

function shortLabel(title) {
  if (title.length <= LABEL_CHARS) return title;
  const cut = title.slice(0, LABEL_CHARS - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trimEnd()}…`;
}

/** One event of What's on as a stop on that day, or null when it cannot be one. */
function chosenStop(event, { id, date, timezone }) {
  if (!event || !Number.isFinite(event.lat) || !Number.isFinite(event.lng) || !timezone || event.tickets === "sold_out") return null;
  const { time = null, end_time: end = null } = event.times?.[date] || event;
  const running = event.kind === "running";
  // Something with a day and no hour cannot be given a place in the order.
  if (running ? !isOpenRun(event.category) : !time || time < DAY_BEGINS) return null;
  const startsAt = running ? null : instant(date, time, timezone);
  if (!running && !startsAt) return null;
  const endDate = !running && end && end <= time ? addDay(date) : date;
  const link = classifyEventSourceLink(event.url);
  const label = shortLabel(event.title);
  return {
    id: `live-event-${id.slice(16)}`, label, lat: event.lat, lng: event.lng, type: null, area: null, tags: [], summary: null, drawer_query: event.venue || label,
    ...(event.address ? { address: event.address.slice(0, 160) } : {}),
    daypart: null, is_live_event: true, event_id: `whats-on-${id.slice(16)}`, live_occurrence_id: id, live_choice_eligible: true,
    starts_at: startsAt, ends_at: !running && end ? instant(endDate, end, timezone) : null,
    starts_on: running ? event.starts_on : date, ends_on: running ? event.ends_on || date : endDate, occurrence_date: date, timezone,
    time_window: running
      ? { kind: "period", starts_on: event.starts_on, ends_on: event.ends_on || date, timezone }
      : { kind: "occurrences", dates: [date], starts_on: date, ends_on: date, local_start: time, local_end: end || null, timezone },
    chosen_event: { category: event.category, venue: event.venue || null, price: event.price || null, tickets: event.tickets || null, checked_at: event.checked_at || null },
    anchor_weight: 1, provisional: false,
    trust: { source_tier: "official", confidence: "medium", human_verified: false, freshness: "fresh" },
    source: { kind: "live_event_feed", label: event.source_label || null, url: event.url, link_kind: link.source_link_kind, link_host: link.source_link_host },
    provenance: { attribution: [{ label: event.source_label || null, url: event.url, license: null }] },
  };
}

const stayOf = (stop) => (stop.chosen_event ? eventStayOf(stop) : usualStayOf(stop.type));
const isMeal = (stop) => !stop.chosen_event && MEAL_TYPES.has(String(stop.type || ""));
const outside = (value, [from, to]) => Math.max(0, from - value, value - to);
const partOf = (minute) => (minute < 11 * 60 ? "morning" : minute < 14 * 60 ? "midday" : minute < 17 * 60 ? "afternoon" : "evening");

function closedOnVisit(stop, visit) {
  const windows = stop.chosen_event ? null : planningWindows(stop.selected_day_hours);
  if (!windows?.length) return false;
  const stay = Math.min(MIN_STAY_MINUTES.visit, stayOf(stop));
  return !windows.some(({ opens, closes }) => {
    const from = clockMinutes(opens), to = closes === "24:00" ? 1440 : clockMinutes(closes);
    return visit >= from && visit + stay <= (to <= from ? to + 1440 : to);
  });
}

/** What one visit costs the day: too late for the show, lunch at four, a museum at closing time. */
function visitCost(stop, { arrival, visit, fed }) {
  const leaves = visit + stayOf(stop), fixed = eventStartOf(stop);
  // The hours between the sights and the evening are the traveller's own: a free
  // afternoon is no reason to begin the day at noon.
  const waited = Math.max(0, visit - arrival) * 0.4;
  let cost = Math.max(0, leaves - LATE) * 2 + (visit >= EVENING ? Math.min(waited, FREE_AFTERNOON) : waited);
  if (fixed !== null) {
    const late = arrival - (isOpenHouse(stop) ? eventClosesOf(stop) : fixed);
    return cost + (late > 0 ? 1_000 + late * 20 : 0);
  }
  if (closedOnVisit(stop, visit)) cost += 400;
  // One table is lunch, the next one dinner, and never one straight after the other.
  if (isMeal(stop)) return cost + Math.min(fed ? Infinity : outside(visit, LUNCH), outside(visit, DINNER)) * 3 + (fed !== null && visit - fed < 200 ? 200 : 0);
  return waitsForEvening(stop.type, true) ? cost : cost + Math.max(0, leaves - SIGHTS_CLOSE) * (INDOOR.has(String(stop.type || "")) ? 4 : 1.5);
}

/** The hours the day may begin at: the given one, or the ones the page itself proposes. */
function beginnings(stops, startMinute) {
  if (Number.isFinite(startMinute)) return [startMinute];
  const early = Math.min(...stops.map(eventStartOf).filter((minute) => minute !== null), Infinity) < 11 * 60;
  const minutes = [];
  for (let at = early ? DAY_STARTS.earliest : DAY_STARTS.first; at <= DAY_STARTS.last; at += DAY_STARTS.step) minutes.push(at);
  return minutes;
}

/**
 * The best order of these stops around the events' own hours, and when each is
 * reached: { cost, order, line }. Every order is tried as long as it can still
 * beat the best one found.
 */
function arrange(stops, { start, startMinute }) {
  const legs = [start, ...stops].map((from) => stops.map((to) => (from && from !== to ? legMinutes(from, to) || 0 : 0)));
  const hours = stops.map(eventStartOf);
  let best = null, tries = 0;
  for (const begins of beginnings(stops, startMinute)) {
    const line = [], used = new Array(stops.length).fill(false);
    const step = (from, at, cost, dined, fed) => {
      if ((best && cost >= best.cost) || (best && tries > MAX_TRIES)) return;
      if (line.length === stops.length) { best = { cost, order: line.map(({ index }) => stops[index]), line: line.map((row) => ({ ...row })) }; return; }
      // The nearest next stop first: a good day early makes the rest quick to rule out.
      const next = stops.map((_, index) => index).filter((index) => !used[index]).sort((a, b) => legs[from][a] - legs[from][b]);
      for (const index of next) {
        // Events follow one another by the clock.
        if (hours[index] !== null && hours.some((hour, other) => !used[other] && hour !== null && hour < hours[index])) continue;
        const stop = stops[index], arrival = at + legs[from][index];
        const waits = hours[index] ?? waitsForEvening(stop.type, dined || (stop.daypart === "evening" && isMeal(stop)));
        const plain = Math.max(arrival, waits);
        // Dinner before the theatre is an early one, when that makes it in time.
        const shows = waits === DINNER_FROM ? stops.flatMap((show, other) => (!used[other] && other !== index && hours[other] !== null && !isOpenHouse(show) ? [hours[other] - legs[index + 1][other] - stayOf(stop)] : [])) : [];
        for (const visit of new Set([plain, ...(shows.length ? [Math.max(arrival, beforeTheShow(waits, Math.min(...shows)))] : [])])) {
          tries += 1;
          used[index] = true;
          line.push({ index, arrival, visit });
          // Of two days alike the one that keeps the plan's own order.
          const moved = stops.reduce((total, _, other) => total + (!used[other] && other < index && !stop.chosen_event && !stops[other].chosen_event ? 5 : 0), 0);
          step(index + 1, visit + stayOf(stop), cost + legs[from][index] * 3 + moved + visitCost(stop, { arrival, visit, fed }), dined || isMeal(stop), isMeal(stop) ? visit : fed);
          line.pop();
          used[index] = false;
        }
      }
    };
    step(0, begins, Number.isFinite(startMinute) ? 0 : Math.abs(begins - DAY_STARTS.liked) * 0.2, false, null);
  }
  return best;
}

/**
 * The day with the chosen events in it: { day, route, placed, refused }. An
 * event that will have begun, or be over, before the day can be there is
 * refused by name and the rest still stand. `protectedIds` are stops the
 * traveller keeps; another one that no longer fits beside the event leaves.
 */
function placeChosenEvents({ day, route, events = [], start = null, startMinute = null, protectedIds = [] }) {
  if (!route || !events.length || !Array.isArray(route.main_stops)) return { day, route, placed: [], refused: [] };
  const where = { start: Number.isFinite(start?.lat) && Number.isFinite(start?.lng) && route.map_route_points?.[0]?.role === "start" ? start : null, startMinute };
  const kept = new Set(protectedIds), refused = [];
  const places = route.main_stops.map((stop) => ({ ...stop }));
  let chosen = [...events].sort((a, b) => (eventStartOf(a) ?? 1440) - (eventStartOf(b) ?? 1440)).slice(0, MAX_CHOSEN).filter(({ id }) => !places.some((stop) => stop.id === id));
  // Straight there: when even that is too late, no order of the day helps.
  chosen = chosen.filter((event) => {
    const closes = eventClosesOf(event);
    if (closes === null || !Number.isFinite(startMinute) || startMinute + (where.start ? legMinutes(where.start, event) || 0 : 0) <= closes) return true;
    refused.push({ id: event.live_occurrence_id, reason: "event_over_before_arrival" });
    return false;
  });
  if (!chosen.length) return { day, route, placed: [], refused };

  let best = arrange([...places, ...chosen], where);
  // The matinée leaves no hours for the second museum: it goes, if the day is clearly better without it.
  while (best.order.filter((stop) => !stop.chosen_event).length > 2) {
    const without = best.order.filter((stop) => !stop.chosen_event && !kept.has(stop.id))
      .map((stop) => arrange([...places.filter(({ id }) => id !== stop.id && best.order.some((other) => other.id === id)), ...chosen], where))
      .reduce((first, trial) => (!first || trial.cost < first.cost ? trial : first), null);
    if (!without || without.cost > best.cost - WORTH_LEAVING_OUT) break;
    best = without;
  }
  const { line } = best;
  const stops = best.order.map((stop, index) => {
    if (stop.chosen_event) return { ...stop, daypart: partOf(line[index].visit) };
    if (!stop.arrival_hours || !Number.isFinite(startMinute)) return stop;
    return { ...stop, arrival_hours: { ...stop.arrival_hours, ...arrivalStatus(stop, line[index].arrival) } };
  });

  const before = new Map(route.main_stops.map((stop, index) => [stop.id, index]));
  const points = Array.isArray(route.map_route_points) ? route.map_route_points : [];
  const tail = points.at(-1)?.role === "end" ? 1 : 0, lead = Math.max(0, points.length - tail - route.main_stops.length);
  const nextRoute = {
    ...route, main_stops: stops,
    map_route_points: [...points.slice(0, lead), ...stops.map((stop, index) => ({
      ...(before.has(stop.id) ? points[lead + before.get(stop.id)] : { label: stop.label, lat: stop.lat, lng: stop.lng }), role: index === 0 ? "first-stop" : "stop",
    })), ...(tail ? points.slice(-1) : [])],
    // The headings follow the clock the day now has.
    ...(Array.isArray(route.daypart_arc) ? { daypart_arc: line.map(({ visit }) => partOf(visit)) } : {}),
  };
  if (nextRoute.daypart_arc) nextRoute.main_stops = stops.map((stop, index) => ({ ...stop, daypart: nextRoute.daypart_arc[index] }));
  return { day: { ...day, primary_route: nextRoute }, route: nextRoute, placed: chosen, refused };
}

/** Whether the traveller's own choice takes the evening, so the planner proposes none. */
const takesEvening = (events) => events.some((event) => (eventStartOf(event) ?? 0) >= EVENING);

module.exports = { MAX_CHOSEN, choiceId, chosenStop, placeChosenEvents, planIdOf, takesEvening };
