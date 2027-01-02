'use strict';

/**
 * Dinner at the night market.
 *
 * Where a night market is open that evening it is often why people are in town,
 * and it is a place to eat. It never competes with the restaurants for lunch and
 * is never filler: once the day is chosen, a market known to be open takes the
 * dinner's place, or ends a day that only had a lunch. Nothing else leaves the
 * day, no meal is added to a lunch and a dinner, and the walk stays a walk.
 *
 * A market whose hours nobody states is open one evening in two at best, so it
 * is in the day only when the reader asks for night markets.
 */
const { preferenceFit } = require('./preference-focus');
const { isNightMarket } = require('../place-candidates/night-market');
const { isBar, isHotFood, lunchAndDinner, onlyDinnerLeft, opensAfterDay } = require('./mealtimes');

const MOST_STOPS = 6;
// Twenty minutes or so to dinner, and about as much more walking in all.
const WALK_TO_MARKET_KM = 1.5;

/** A night market comes last. Only a bar can follow it. */
const marketComesLast = stops => stops.every((stop, index) => !isNightMarket(stop) || stops.slice(index + 1).every(next => isBar(next) || isNightMarket(next)));

/** The shortest walk through these stops, with the market last unless it is evening already: { km, leg } with the longest leg. */
function shortestWalk(stops, legKm, mayFollow) {
  let best = { km: Infinity, leg: Infinity };
  const visit = (left, last, km, leg) => {
    if (km >= best.km) return;
    if (!left.length) { best = { km, leg }; return; }
    for (const stop of left) {
      const rest = left.filter(other => other !== stop);
      if (isNightMarket(stop) && !mayFollow([stop, ...rest])) continue;
      const step = last ? legKm(last, stop) : 0;
      visit(rest, stop, km + step, Math.max(leg, step));
    }
  };
  visit(stops, null, 0, 0);
  return best;
}

/**
 * `markets`: admitted night markets known to be open that evening.
 * `mayAdd`: false for a calm day, where the market can only take a table's place.
 * `legKm`, `keepsDistance`: the day's own walking measure and its chosen distance.
 */
function withEveningMarket(day, { markets = [], mayAdd = true, mealContext = null, preferences = [], pinnedIds = [], legKm, keepsDistance = () => true } = {}) {
  if (!markets.length || !day.length || day.length > MOST_STOPS || day.some(isNightMarket)) return day;
  const chosen = new Set(pinnedIds.map(String));
  const fits = item => preferenceFit(item).coveredPreferences;
  const tables = day.filter(isHotFood);
  const dinnerOnly = onlyDinnerLeft(mealContext);
  const mayFollow = dinnerOnly ? () => true : marketComesLast;
  const before = shortestWalk(day, legKm, mayFollow);
  const proposals = [];
  for (const market of markets) {
    if (opensAfterDay(market, mealContext?.endMinute)) continue;
    const days = [];
    if (tables.length >= 2 || (dinnerOnly && tables.length)) {
      for (const table of tables) {
        const kept = day.filter(stop => stop !== table);
        // Not the reader's own choice, nor the table that serves what they can
        // eat, the day's only lunch or the only restaurant they asked for.
        if (chosen.has(String(table.id)) || Number.isFinite(table.foodNeedRank) ||
            (!dinnerOnly && !lunchAndDinner([...kept, market])) || fits(table).some(intent => preferences.includes(intent) && ![...kept, market].some(stop => fits(stop).includes(intent)))) continue;
        days.push([...kept, market]);
      }
    } else if (mayAdd && !dinnerOnly && day.length < MOST_STOPS) days.push([...day, market]);
    for (const stops of days) {
      const { km, leg } = shortestWalk(stops, legKm, mayFollow);
      if (leg > Math.max(before.leg, WALK_TO_MARKET_KM) || km > Math.max(before.km * 1.25, before.km + WALK_TO_MARKET_KM) || !keepsDistance(stops)) continue;
      proposals.push({ stops, km });
    }
  }
  return proposals.reduce((best, next) => (!best || next.km < best.km - 1e-9 ? next : best), null)?.stops ?? day;
}

module.exports = { marketComesLast, withEveningMarket };
