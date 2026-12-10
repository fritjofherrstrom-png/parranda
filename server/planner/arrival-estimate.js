'use strict';

// Planning time model for checking KNOWN opening hours against the order of a
// composed day. It is never published as an arrival time and never makes a
// place open, closed or verified on its own; it only decides whether a
// place's own selected-day hours prove that it cannot be visited when the
// day gets there.
//
// The contract:
// - Start. Only a day that starts today has a start: the trusted local time
//   now. Another date has no start, so nothing is estimated and the
//   selected-day hours alone decide, as before.
// - Walking. The engine's own heuristic leg: straight line x 1.22 at
//   12 minutes per km, at least 2 minutes a leg (route-engine walkingKm and
//   estimatedWalkMinutes). Router legs are longer, never shorter.
// - Stay. Two declared stays per stop: a MINIMUM (15 minutes for a short
//   pause - a coffee, a drink - and 30 for every other stop) and a LONGEST
//   ordinary stay (45 and 90). They bound how fast and how slowly the day can
//   plausibly reach each stop; neither is published or promised.
// - Arrival. Each stop gets an interval: the EARLIEST plausible arrival uses
//   the engine legs and minimum stays, the LATEST uses legs x 1.5 (a walking
//   router's detours) and longest stays.
//
// What the hours can prove, from the stop's own complete selected-day hours:
// - 'closed_on_arrival': every window of the day has ended before even the
//   earliest arrival could finish a minimum visit. The day cannot get there
//   in time however it is walked. This is the only hard verdict: such a
//   place is not offered as a visit and leaves a composed day (unless the
//   person pinned or kept it).
// - 'opens_later': a window is still to come, but it opens after the latest
//   plausible arrival. Days are planned with gaps (lunch first, dinner last),
//   so this is a pacing question, never a closure: it only makes another
//   order preferable.
// - 'unproven': a minimum visit fits a window inside the interval, or the
//   hours are unknown, all-day, or incomplete (a window the normalizer had to
//   drop, or the four-window cap). Unknown hours stay unknown.
const { normalizeSelectedDayHoursFact } = require('../place-candidates/opening-hours');
const { preferenceFit } = require('./preference-focus');

const WALK_DETOUR = 1.22;
const WALK_MINUTES_PER_KM = 12;
const MIN_LEG_MINUTES = 2;
const MIN_STAY_MINUTES = Object.freeze({ pause: 15, visit: 30 });
const LONGEST_STAY_MINUTES = Object.freeze({ pause: 45, visit: 90 });
const LATEST_LEG_FACTOR = 1.5;
const PAUSE_PREFERENCES = new Set(['coffee', 'bars']);
const LOCAL_ISO = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):[0-5]\d$/;

const clock = value => {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function legMinutes(from, to) {
  if (![from?.lat, from?.lng, to?.lat, to?.lng].every(Number.isFinite)) return null;
  return Math.max(MIN_LEG_MINUTES, Math.round(haversineKm(from, to) * WALK_DETOUR * WALK_MINUTES_PER_KM));
}

const isPause = (stop) => {
  const interests = preferenceFit(stop).coveredPreferences;
  return interests.length > 0 && interests.every(intent => PAUSE_PREFERENCES.has(intent));
};
const minimumStayMinutes = (stop) => (isPause(stop) ? MIN_STAY_MINUTES.pause : MIN_STAY_MINUTES.visit);
const longestStayMinutes = (stop) => (isPause(stop) ? LONGEST_STAY_MINUTES.pause : LONGEST_STAY_MINUTES.visit);

// The trusted start of a day that starts today, in local minutes; else null.
function dayStartMinute(context) {
  const now = typeof context?.nowLocalIso === 'string' ? LOCAL_ISO.exec(context.nowLocalIso) : null;
  if (!now || context.date !== now[1]) return null;
  return Number(now[2]) * 60 + Number(now[3]);
}

// The plausible arrival interval { earliest, latest } in local minutes for each
// stop in this order, or null when the model has no start or a stop has no
// coordinates.
function estimateArrivalWindows(stops, { start = null, startMinute = null } = {}) {
  if (!Number.isFinite(startMinute) || !Array.isArray(stops)) return null;
  const windows = [];
  let previous = start;
  let earliest = startMinute;
  let latest = startMinute;
  for (const [index, stop] of stops.entries()) {
    const walk = legMinutes(previous, stop);
    if (walk === null) return null;
    if (index > 0) {
      earliest += minimumStayMinutes(stops[index - 1]);
      latest += longestStayMinutes(stops[index - 1]);
    }
    earliest += walk;
    latest += Math.ceil(walk * LATEST_LEG_FACTOR);
    windows.push({ earliest, latest });
    previous = stop;
  }
  return windows;
}

function estimateEarliestArrivals(stops, context) {
  const windows = estimateArrivalWindows(stops, context);
  return windows ? windows.map(window => window.earliest) : null;
}

// The verdict for one stop and its arrival interval (see the header). A bare
// minute is an interval of one minute.
function closureAtArrival(stop, arrival) {
  const interval = Number.isFinite(arrival) ? { earliest: arrival, latest: arrival } : arrival;
  if (!Number.isFinite(interval?.earliest) || !(interval?.latest >= interval.earliest)) return 'unproven';
  const raw = stop?.selectedDayHours ?? stop?.selected_day_hours;
  const fact = normalizeSelectedDayHoursFact(raw);
  if (!fact) return 'unproven';
  if (fact.status === 'closed') return 'closed_on_arrival';
  if (fact.status !== 'known' || fact.all_day) return 'unproven';
  if (!Array.isArray(raw?.windows) || raw.windows.length !== fact.windows.length ||
      !fact.windows.length || fact.windows.length >= 4) return 'unproven';
  const stay = minimumStayMinutes(stop);
  const spans = fact.windows.map(window => [clock(window.opens), clock(window.closes)]);
  if (spans.some(([opens, closes]) => !Number.isFinite(opens) || !Number.isFinite(closes))) return 'unproven';
  // A window still usable after the earliest arrival: a minimum visit can end
  // before it closes.
  const ahead = spans.filter(([opens, closes]) => Math.max(interval.earliest, opens) + stay <= closes);
  if (!ahead.length) return 'closed_on_arrival';
  return ahead.some(([opens]) => Math.max(interval.earliest, opens) <= interval.latest) ? 'unproven' : 'opens_later';
}

// Whether the day can still reach a place before its known hours end: the
// earliest arrival is a direct walk from the start. Without a start, or
// without complete known hours, it always can. Opening later never excludes.
function reachableInDay(stop, { start = null, mealContext = null } = {}) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || !start) return true;
  const walk = legMinutes(start, stop);
  if (walk === null) return true;
  return closureAtArrival(stop, { earliest: startMinute + walk, latest: Number.MAX_SAFE_INTEGER }) !== 'closed_on_arrival';
}

function createArrivalHoursPolicy(stops, { start = null, mealContext = null } = {}) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || !start || !Array.isArray(stops) || !stops.length) return null;
  const verdicts = candidate => {
    const windows = estimateArrivalWindows(candidate, { start, startMinute });
    return windows ? candidate.map((stop, index) => closureAtArrival(stop, windows[index])) : null;
  };
  if (verdicts(stops) === null) return null;
  const count = (candidate, verdict) => (verdicts(candidate) || []).filter(value => value === verdict).length;
  return {
    startMinute,
    // Closed first, then opening only after the latest plausible arrival.
    score(candidate) {
      return [-count(candidate, 'closed_on_arrival'), -count(candidate, 'opens_later')];
    },
    closedStops(candidate) {
      const values = verdicts(candidate) || [];
      return candidate.filter((stop, index) => values[index] === 'closed_on_arrival');
    },
    // Stops at a known time conflict in this order: hours ended, or opening
    // only after the latest plausible arrival.
    conflictStops(candidate) {
      const values = verdicts(candidate) || [];
      return candidate.filter((stop, index) => values[index] === 'closed_on_arrival' || values[index] === 'opens_later');
    },
  };
}

module.exports = {
  LONGEST_STAY_MINUTES,
  MIN_STAY_MINUTES,
  closureAtArrival,
  createArrivalHoursPolicy,
  dayStartMinute,
  estimateArrivalWindows,
  estimateEarliestArrivals,
  longestStayMinutes,
  minimumStayMinutes,
  reachableInDay,
};
