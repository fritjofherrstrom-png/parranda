'use strict';

// A day that starts at a known hour should reach its table when people eat and
// its museums while they are likely open. Only a preference between orders of
// the same admitted places, inside the order guard: it never adds a walk of its
// own, closes a place or states a time. The stays are the page's usual ones
// (frontend/src/lib/day-clock.mjs), coarser here because only the hour matters.
const { dayStartMinute, legMinutes } = require('./arrival-estimate');

const TABLES = new Set(['restaurant', 'taverna', 'pizza']);
const INDOOR = new Set(['museum', 'gallery', 'castle', 'palace', 'church', 'mosque', 'synagogue', 'temple', 'library']);
const MEALTIMES = [[11 * 60 + 15, 14 * 60 + 30], [17 * 60 + 30, 21 * 60 + 15]];
const SIGHTS_END = 17 * 60;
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
function onlyDinnerLeft(mealContext) {
  const startMinute = dayStartMinute(mealContext);
  return startMinute !== null && startMinute > MEALTIMES[0][1];
}

module.exports = { createMealtimePolicy, onlyDinnerLeft };
