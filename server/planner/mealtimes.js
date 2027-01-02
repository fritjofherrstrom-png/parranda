'use strict';

// A day that starts at a known hour should reach its table when people eat and
// its museums while they are likely open. Only a preference between orders of
// the same admitted places, inside the order guard: it never adds a walk of its
// own, closes a place or states a time. The stays are the page's usual ones
// (frontend/src/lib/day-clock.mjs), coarser here because only the hour matters.
const { dayStartMinute, legMinutes } = require('./arrival-estimate');
const { planningWindows } = require('../place-candidates/opening-hours');
const { isNightMarket } = require('../place-candidates/night-market');
const { BARS_OPEN_FROM, DINNER_FROM, DOOR_WAIT, usualStayOf, waitsForEvening } = require('../../shared/usual-stays.mjs');

const TABLES = new Set(['restaurant', 'taverna', 'pizza']);
const INDOOR = new Set(['museum', 'gallery', 'castle', 'palace', 'church', 'mosque', 'synagogue', 'temple', 'library']);
// Seen only from inside. A cathedral or a palace is still a sight at night.
const ONLY_INSIDE = new Set(['museum', 'gallery', 'library']);
const BARS = new Set(['bar', 'wine-bar', 'cocktail-bar', 'rooftop-bar']);
const CAFES = new Set(['cafe', 'bakery', 'coffee', 'coffee-shop']);
// A bar before this is no part of an evening.
const BARS_FROM = 16 * 60;
// A later day has no clock yet: most begin about now (the page suggests its own
// start). It orders and chooses places, and never judges one closed.
const USUAL_START = 10 * 60;
const EARLIEST_START = 6 * 60;
const MEALTIMES = [[11 * 60 + 15, 14 * 60 + 30], [17 * 60 + 30, 21 * 60 + 15]];
const PLATES_FROM = 11 * 60;
const LUNCH_STAYS = 15 * 60;
const SIGHTS_END = 17 * 60;
// Later than this a museum that publishes no hours is a guess nobody should walk on.
const MUSEUMS_SHUT = 19 * 60;
const EVENING_FROM = 18 * 60;
// Home before the kitchens and the last trams are: a table, then a stop about
// every forty minutes, the walk included.
const EVENING_ENDS = 22 * 60 + 45;
const PER_EVENING_STOP = 40;
const PER_DAY_STOP = 50;
const SHORTEST_EVENING = 3;
const stay = type => TABLES.has(type) || isNightMarket({ type }) ? 60 : type === 'museum' ? 75 : INDOOR.has(type) ? 35 : 25;
// The engine's own stops carry `kind`; the published ones `type`.
const typeOf = stop => String(stop?.kind || stop?.type || '');
const hoursKnown = stop => (stop?.selectedDayHours ?? stop?.selected_day_hours)?.status === 'known';

const unproven = stop => ONLY_INSIDE.has(typeOf(stop)) && !hoursKnown(stop) &&
  !planningWindows(stop?.selectedDayHours ?? stop?.selected_day_hours);

// An hour is worth going in for; the arrival model's own minimum is shorter.
const PROPER_VISIT = 60;
// Less than this before closing and the page can put no time on the visit
// (shortVisit in day-clock.mjs).
const shortestVisit = stop => typeOf(stop) === 'museum' ? 45 : 30;
const clockMinute = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const roomForVisit = (stop, at, most) => {
  const windows = planningWindows(stop?.selectedDayHours ?? stop?.selected_day_hours);
  if (!windows) return true;
  const need = Math.min(most(stop), stay(typeOf(stop)));
  return windows.some(({ opens, closes }) => Math.max(at, clockMinute(opens)) + need <= clockMinute(closes));
};

/** When the traveller must be done, in local minutes, or null when the day is open. */
const mustEnd = mealContext => (Number.isFinite(mealContext?.endMinute) ? mealContext.endMinute : null);

/** The known start of the day, or the usual one for a later day (earlier before an early train); null when neither is known. */
const startOf = mealContext => dayStartMinute(mealContext) ?? (mealContext?.laterDay !== true ? null
  : mustEnd(mealContext) === null ? USUAL_START : Math.max(EARLIEST_START, Math.min(USUAL_START, mustEnd(mealContext) - 180)));
/** A day with an end is planned against it, also when its start is only the usual one. */
/** A bar or a night market, which wait for the evening, in a day that ends before they could be visited. */
const opensAfterDay = (stop, endMinute) => Number.isFinite(endMinute) && (BARS.has(typeOf(stop)) || isNightMarket(stop)) &&
  (isNightMarket(stop) ? DINNER_FROM : BARS_OPEN_FROM) + usualStayOf(typeOf(stop)) > endMinute;
const plannedStart = mealContext => (mustEnd(mealContext) === null ? dayStartMinute(mealContext) : startOf(mealContext));

function createMealtimePolicy(stops, { start = null, mealContext = null } = {}) {
  const startMinute = startOf(mealContext);
  const endMinute = mustEnd(mealContext);
  if (startMinute === null || !(endMinute !== null || stops.some(stop => TABLES.has(typeOf(stop)) || typeOf(stop) === 'street-food' || BARS.has(typeOf(stop)) || isNightMarket(stop) ||
      planningWindows(stop?.selectedDayHours ?? stop?.selected_day_hours) || unproven(stop)))) return null;
  const without = (candidate, hasRoom) => {
    let at = startMinute, previous = start;
    return candidate.filter(stop => {
      at += (previous && legMinutes(previous, stop)) || 0;
      if (isNightMarket(stop)) at = Math.max(at, DINNER_FROM);
      const room = hasRoom(stop, at);
      at += stay(typeOf(stop));
      previous = stop;
      return !room;
    });
  };
  const cutShort = candidate => without(candidate, (stop, at) => roomForVisit(stop, at, () => PROPER_VISIT)).length;
  return {
    // The start is only the usual one: good for an order, not for leaving a place out.
    assumed: dayStartMinute(mealContext) === null,
    // Visits that would end at the closing door, at the page's usual stays.
    cutShort,
    // Museums and the like that this order reaches, at those stays, with no
    // time left to go in. A table or a church is still somewhere to pass.
    tooLate: candidate => without(candidate, (stop, at) => roomForVisit(stop, at, shortestVisit)).filter(stop => ONLY_INSIDE.has(typeOf(stop))),
    // Museums and the like without known hours that this order reaches at night.
    atNight: candidate => without(candidate, (stop, at) => !unproven(stop) || at < MUSEUMS_SHUT),
    // Minutes past the time the traveller must be done, at the page's own stays
    // and waits: the day must not choose a stop its page then says to skip.
    overrun(candidate) {
      if (endMinute === null) return 0;
      const known = dayStartMinute(mealContext) !== null;
      const walk = from => {
        let at = from, previous = start, dined = false, shut = 0;
        for (const [index, stop] of candidate.entries()) {
          at += (previous && legMinutes(previous, stop)) || 0;
          const windows = planningWindows(stop?.selectedDayHours ?? stop?.selected_day_hours);
          // No bar at ten in the morning either, unless its own hours say so.
          if (index || (known && !windows?.length)) at = Math.max(at, waitsForEvening(typeOf(stop), dined));
          dined ||= TABLES.has(typeOf(stop)) || isNightMarket(stop);
          if (windows?.length && windows.every(({ opens }) => clockMinute(opens) > at)) {
            const wait = Math.min(...windows.map(({ opens }) => clockMinute(opens))) - at;
            // A start the reader gave stands, and a door about to open is waited for.
            if (known) at += wait <= DOOR_WAIT ? wait : 0;
            else shut = Math.max(shut, wait);
          }
          at += usualStayOf(typeOf(stop));
          previous = stop;
        }
        return { at, shut };
      };
      // Nobody said when this day starts: it starts when its places are open.
      const asked = walk(startMinute);
      const done = !known && asked.shut ? walk(startMinute + asked.shut).at : asked.at;
      return Math.max(0, done - endMinute);
    },
    // [tables away from mealtimes, or sharing one; hours before the evening that
    // bars are reached, or before eleven that a plate is; indoor sights of unknown hours reached in the evening],
    // all negated.
    score(candidate) {
      // Whoever leaves at noon has lunch before eleven, or none.
      const soon = minute => (endMinute === null || endMinute >= LUNCH_STAYS ? Math.max(0, PLATES_FROM - minute) / 60 : 0);
      const taken = new Set();
      let at = startMinute, previous = start, awkward = 0, early = 0, tooSoon = 0, late = 0;
      for (const stop of candidate) {
        at += (previous && legMinutes(previous, stop)) || 0;
        const type = typeOf(stop);
        if (isNightMarket(stop)) {
          at = Math.max(at, DINNER_FROM);
          if (taken.has(1)) awkward += 1;
          taken.add(1);
        } else if (TABLES.has(type)) {
          // A full day has time to spare between its lunch and its dinner.
          if (mealContext.fullDay === true && taken.has(0) && at < MEALTIMES[1][0]) at = MEALTIMES[1][0];
          const meal = MEALTIMES.findIndex(([from, to]) => at >= from && at <= to);
          if (meal < 0 || taken.has(meal)) awkward += 1;
          else taken.add(meal);
          // Of two tables too many, not the one at ten in the morning.
          tooSoon += soon(at);
        } else if (type === 'street-food') {
          if (soon(at)) awkward += 1;
          tooSoon += soon(at);
        } else if (BARS.has(type)) early += Math.max(0, BARS_FROM - at) / 60;
        else if (INDOOR.has(type) && !hoursKnown(stop) && at > SIGHTS_END) late += 1;
        at += stay(type);
        previous = stop;
      }
      return [0 - awkward, 0 - Math.ceil(early) - tooSoon, 0 - late];
    },
  };
}

/** true when only one meal is left of a day whose start is known: the dinner, or a lunch before leaving. */
function onlyDinnerLeft(mealContext, { lunchStands = false } = {}) {
  const startMinute = plannedStart(mealContext);
  // Done before the kitchens open for dinner leaves lunch alone: one table too.
  return startMinute !== null && (startMinute > (lunchStands ? 15 * 60 - 1 : MEALTIMES[0][1]) ||
    (mustEnd(mealContext) ?? 1440) < MEALTIMES[1][0] + 45);
}

/** true when a day of this many stops is over before dinner: its food is one table, at lunch. */
function endsBeforeDinner(mealContext, count) {
  const startMinute = startOf(mealContext);
  return startMinute !== null && mealContext.fullDay !== true && startMinute + count * 60 < MEALTIMES[1][0];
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

/** How many stops fit before the traveller must be done: a stop about every fifty minutes, never fewer than asked for. */
function dayStopCap(mealContext, atLeast = 0) {
  const evening = eveningStopCap(mealContext, atLeast), startMinute = plannedStart(mealContext), end = mustEnd(mealContext);
  if (startMinute === null || end === null) return evening;
  const fit = Math.max(2, atLeast, Math.floor((end - startMinute + 10) / PER_DAY_STOP));
  return evening === null ? fit : Math.min(evening, fit);
}

/** Places seen only from inside, hours unknown, once the hours they usually keep are over; else null. */
function createLateSightCount(mealContext) {
  const startMinute = dayStartMinute(mealContext);
  if (startMinute === null || startMinute < SIGHTS_END) return null;
  return stops => stops.filter(stop => ONLY_INSIDE.has(typeOf(stop)) && !hoursKnown(stop)).length;
}

const isTable = stop => TABLES.has(typeOf(stop));
/** A kebab beside a restaurant lunch is a second lunch, and a night market is a dinner. */
const isHotFood = stop => isTable(stop) || typeOf(stop) === 'street-food' || isNightMarket(stop);
/** false when two places to eat cannot be a lunch and a dinner by their own known hours: a second lunch is no dinner. */
function lunchAndDinner(stops) {
  const eaten = stops.filter(isHotFood);
  const serves = (stop, [from, to]) => {
    if (isNightMarket(stop) && to < DINNER_FROM) return false;
    const windows = planningWindows(stop?.selectedDayHours ?? stop?.selected_day_hours);
    return !windows || windows.some(({ opens, closes }) => Math.min(clockMinute(closes), to) - Math.max(clockMinute(opens), from) >= 45);
  };
  return eaten.length < 2 || eaten.some(lunch => serves(lunch, MEALTIMES[0]) && eaten.some(dinner => dinner !== lunch && serves(dinner, MEALTIMES[1])));
}
const isBar = stop => BARS.has(typeOf(stop));
/** A breakfast, a coffee or an ice cream: a pause, not one of the day's two tables. */
const isCafe = stop => CAFES.has(typeOf(stop));

module.exports = { ONLY_INSIDE, SIGHTS_END, isBar, isCafe, isHotFood, isTable, endsBeforeDinner, dayStopCap, eveningStopCap, createLateSightCount, createMealtimePolicy, onlyDinnerLeft, lunchAndDinner, opensAfterDay };
