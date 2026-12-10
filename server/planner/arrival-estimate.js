'use strict';

// Planning time model for checking KNOWN opening hours against the order of a
// composed day. It is never published as an arrival time and never makes a
// place open, closed or verified on its own; it only decides whether a
// place's own selected-day hours prove that it would already be closed.
//
// The contract:
// - Start. Only a day that starts today has a start: the trusted local time
//   now. Another date has no start, so nothing is estimated and the
//   selected-day hours alone decide, as before.
// - Walking. The engine's own heuristic leg: straight line x 1.22 at
//   12 minutes per km, at least 2 minutes a leg (route-engine walkingKm and
//   estimatedWalkMinutes). Router legs are longer, never shorter.
// - Stay. A declared MINIMUM stay per stop, not a typical one: 15 minutes for
//   a short pause (a coffee, a drink), 30 minutes for every other stop. Real
//   days run longer, so every estimated arrival is the EARLIEST plausible one.
//
// Because arrivals are lower bounds, the model can prove only one thing: a
// place whose every known window of the day has ended before the earliest
// arrival plus its own minimum stay is closed when the day gets there.
// Arriving before a place opens proves nothing (the day may simply run
// later), unknown hours stay unknown, and incomplete hours facts (a window
// the normalizer had to drop, or the four-window cap) prove nothing either.
const { normalizeSelectedDayHoursFact } = require('../place-candidates/opening-hours');
const { preferenceFit } = require('./preference-focus');

const WALK_DETOUR = 1.22;
const WALK_MINUTES_PER_KM = 12;
const MIN_LEG_MINUTES = 2;
const MIN_STAY_MINUTES = Object.freeze({ pause: 15, visit: 30 });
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

function minimumStayMinutes(stop) {
  const interests = preferenceFit(stop).coveredPreferences;
  return interests.length && interests.every(intent => PAUSE_PREFERENCES.has(intent))
    ? MIN_STAY_MINUTES.pause
    : MIN_STAY_MINUTES.visit;
}

// The trusted start of a day that starts today, in local minutes; else null.
function dayStartMinute(context) {
  const now = typeof context?.nowLocalIso === 'string' ? LOCAL_ISO.exec(context.nowLocalIso) : null;
  if (!now || context.date !== now[1]) return null;
  return Number(now[2]) * 60 + Number(now[3]);
}

// Earliest plausible arrival minute for each stop in this order, or null when
// the model has no start or a stop has no coordinates.
function estimateEarliestArrivals(stops, { start = null, startMinute = null } = {}) {
  if (!Number.isFinite(startMinute) || !Array.isArray(stops)) return null;
  const arrivals = [];
  let previous = start;
  let minute = startMinute;
  for (const [index, stop] of stops.entries()) {
    const walk = legMinutes(previous, stop);
    if (walk === null) return null;
    if (index > 0) minute += minimumStayMinutes(stops[index - 1]);
    minute += walk;
    arrivals.push(minute);
    previous = stop;
  }
  return arrivals;
}

// 'closed_on_arrival' only when the stop's own complete selected-day hours
// prove it; 'unproven' otherwise (open, not yet open, unknown or incomplete).
function closureAtArrival(stop, arrivalMinute) {
  if (!Number.isFinite(arrivalMinute)) return 'unproven';
  const raw = stop?.selectedDayHours ?? stop?.selected_day_hours;
  const fact = normalizeSelectedDayHoursFact(raw);
  if (!fact) return 'unproven';
  if (fact.status === 'closed') return 'closed_on_arrival';
  if (fact.status !== 'known' || fact.all_day) return 'unproven';
  if (!Array.isArray(raw?.windows) || raw.windows.length !== fact.windows.length ||
      !fact.windows.length || fact.windows.length >= 4) return 'unproven';
  const leaveBy = arrivalMinute + minimumStayMinutes(stop);
  const lastClose = Math.max(...fact.windows.map(window => clock(window.closes)));
  return Number.isFinite(lastClose) && lastClose < leaveBy ? 'closed_on_arrival' : 'unproven';
}

function createArrivalHoursPolicy(stops, { start = null, mealContext = null } = {}) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || !start || !Array.isArray(stops) || !stops.length) return null;
  const closedIn = candidate => {
    const arrivals = estimateEarliestArrivals(candidate, { start, startMinute });
    if (!arrivals) return null;
    return candidate.filter((stop, index) => closureAtArrival(stop, arrivals[index]) === 'closed_on_arrival');
  };
  if (closedIn(stops) === null) return null;
  return {
    startMinute,
    score(candidate) {
      const closed = closedIn(candidate);
      return closed === null ? 0 : -closed.length;
    },
    closedStops(candidate) {
      return closedIn(candidate) || [];
    },
  };
}

module.exports = {
  MIN_STAY_MINUTES,
  closureAtArrival,
  createArrivalHoursPolicy,
  dayStartMinute,
  estimateEarliestArrivals,
  minimumStayMinutes,
};
