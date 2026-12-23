'use strict';

// A day that starts at a known hour should reach its table when people eat and
// its museums while they are likely open. Only a preference between orders of
// the same admitted places, inside the order guard: it never adds a walk of its
// own, closes a place or states a time. The stays are the page's usual ones
// (frontend/src/lib/day-clock.mjs), coarser here because only the hour matters.
const { dayStartMinute, legMinutes } = require('./arrival-estimate');

const TABLES = new Set(['restaurant', 'taverna', 'pizza']);
const INDOOR = new Set(['museum', 'gallery', 'castle', 'palace', 'church', 'mosque', 'synagogue', 'temple', 'library']);
// Seen only from inside. A cathedral or a palace is still a sight at night.
const ONLY_INSIDE = new Set(['museum', 'gallery', 'library']);
const MEALTIMES = [[11 * 60 + 15, 14 * 60 + 30], [17 * 60 + 30, 21 * 60 + 15]];
const SIGHTS_END = 17 * 60;
const EVENING_FROM = 18 * 60;
// Home before the kitchens and the last trams are: a table, then a stop about
// every forty minutes, the walk included.
const EVENING_ENDS = 22 * 60 + 45;
const PER_EVENING_STOP = 40;
const SHORTEST_EVENING = 3;
const stay = type => TABLES.has(type) ? 60 : type === 'museum' ? 75 : INDOOR.has(type) ? 35 : 25;
// The engine's own stops carry `kind`; the published ones `type`.
const typeOf = stop => String(stop?.kind || stop?.type || '');
const hoursKnown = stop => (stop?.selectedDayHours ?? stop?.selected_day_hours)?.status === 'known';

function createMealtimePolicy(stops, { start = null, mealContext = null } = {}) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || !stops.some(stop => TABLES.has(typeOf(stop)))) return null;
  return {
    // [tables away from mealtimes, or sharing one; indoor sights of unknown
    // hours reached in the evening], both negated.
    score(candidate) {
      const taken = new Set();
      let at = startMinute, previous = start, awkward = 0, late = 0;
      for (const stop of candidate) {
        at += (previous && legMinutes(previous, stop)) || 0;
        const type = typeOf(stop);
        if (TABLES.has(type)) {
          const meal = MEALTIMES.findIndex(([from, to]) => at >= from && at <= to);
          if (meal < 0 || taken.has(meal)) awkward += 1;
          else taken.add(meal);
        } else if (INDOOR.has(type) && !hoursKnown(stop) && at > SIGHTS_END) late += 1;
        at += stay(type);
        previous = stop;
      }
      return [0 - awkward, 0 - late];
    },
  };
}

/** true when a day that starts today has only dinner ahead of it. */
function onlyDinnerLeft(mealContext, { lunchStands = false } = {}) {
  const startMinute = dayStartMinute(mealContext);
  return startMinute !== null && startMinute > (lunchStands ? 15 * 60 - 1 : MEALTIMES[0][1]);
}

/**
 * How many stops an evening that starts now has room for, or null when the day
 * is not an evening. Never fewer than the reader's own picks and kept places.
 */
function eveningStopCap(mealContext, atLeast = 0) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || startMinute < EVENING_FROM) return null;
  const afterDinner = Math.floor((EVENING_ENDS - startMinute - stay('restaurant')) / PER_EVENING_STOP);
  return Math.max(SHORTEST_EVENING, atLeast, 1 + Math.max(0, afterDinner));
}

/** Places seen only from inside, hours unknown, once the hours they usually keep are over; else null. */
function createLateSightCount(mealContext) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || startMinute < SIGHTS_END) return null;
  return stops => stops.filter(stop => ONLY_INSIDE.has(typeOf(stop)) && !hoursKnown(stop)).length;
}

module.exports = { eveningStopCap, createLateSightCount, createMealtimePolicy, onlyDinnerLeft };
