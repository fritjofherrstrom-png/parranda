'use strict';

// Selection policy over the ALREADY admitted engine reservoir. This module
// never acquires candidates, manufactures fit, or changes a source/trust gate.
const { normalizePreferencePriority, normalizeDayEdit } = require('../../shared/planner-intent.mjs');
const { normalizeUserIntents } = require('../candidates/intent-vocabulary');
const { preferenceFit } = require('./preference-focus');
const { selectAgnosticCandidateSet, buildAgnosticEvaluationPool, candidateTrustRank, spineRolesHeldByFame } = require('./agnostic-candidate-set');
const { createMealOrderPolicy } = require('./meal-ordering');
const { createSourceWindowOrderPolicy } = require('./source-window-ordering');
const { createArrivalHoursPolicy } = require('./arrival-estimate');
const { createMealtimePolicy, endsBeforeDinner, eveningStopCap, isBar, isCafe, isHotFood, isTable, lunchAndDinner, onlyDinnerLeft, createLateSightCount } = require('./mealtimes');
const { planningWindows } = require('../place-candidates/opening-hours');
const { isNightMarket } = require('../place-candidates/night-market');
const { marketComesLast, withEveningMarket } = require('./evening-market');

const UI_BY_INTENT = Object.freeze({ food: 'food', museums: 'culture', scenic: 'views',
  coffee: 'fika', bars: 'nightlife', green: 'green', second_hand: 'second_hand' });

function canonicalPriority(value, preferences) {
  const selected = normalizeUserIntents(preferences).intents.map(intent => UI_BY_INTENT[intent] || intent);
  return normalizeUserIntents(normalizePreferencePriority(value, selected)).intents;
}

function* subsets(values, count, offset = 0, prefix = []) {
  if (prefix.length === count) { yield prefix; return; }
  for (let index = offset; index <= values.length - (count - prefix.length); index += 1) {
    yield* subsets(values, count, index + 1, [...prefix, values[index]]);
  }
}

function compare(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (Math.abs(left[index] - right[index]) > 1e-9) return left[index] - right[index];
  }
  return 0;
}

function isMeal(candidate) {
  return preferenceFit(candidate).coveredPreferences.includes('food');
}

// A glass before dinner, or after it, is an evening and not two meals in a row.
const isPlate = candidate => isMeal(candidate) && !isBar(candidate);
const isPause = candidate => preferenceFit(candidate).coveredPreferences.includes('coffee');
const adjacent = (stops, is) => stops.slice(1).filter((stop, index) => is(stop) && is(stops[index])).length;

function isComparableWalk(route, baseline) {
  return route.estimated_km <= Math.max(baseline.estimated_km * 1.25, baseline.estimated_km + 0.5) &&
    route.longest_leg_km <= Math.max(baseline.longest_leg_km, 1.5);
}

// The extra walk orderBalancedDay may add to a stop chain when it reorders.
const withinOrderGuard = (km, baseKm) => km <= Math.max(baseKm * 1.08, baseKm + 0.25);
// Stop-to-stop walking km, measured as route-engine walkingKm measures it.
function legKm(left, right) {
  const rad = degrees => degrees * Math.PI / 180;
  const h = Math.sin(rad(right.lat - left.lat) / 2) ** 2 +
    Math.cos(rad(left.lat)) * Math.cos(rad(right.lat)) * Math.sin(rad(right.lng - left.lng) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)) * 1.22;
}

// A second main meal needs its own place in the day: some order of these stops
// puts another stop between every two meals, and walks no more than ordering
// may add over this set's shortest stop chain. Ordering measures its slack from
// an order at least that long, so its walk guard never forbids that order. A
// separation that only exists by walking back across the day does not count.
function mealsSeparable(items) {
  const meal = items.map(isMeal);
  const count = meal.filter(Boolean).length;
  if (count < 2) return true;
  if (count > Math.ceil(items.length / 2)) return false;
  const km = items.map(left => items.map(right => legKm(left, right)));
  const used = items.map(() => false);
  let shortest = Infinity, separated = Infinity;
  const visit = (last, depth, total, apart) => {
    if (total >= shortest && (!apart || total >= separated)) return;
    if (depth === items.length) {
      shortest = Math.min(shortest, total);
      if (apart) separated = Math.min(separated, total);
      return;
    }
    for (let index = 0; index < items.length; index += 1) {
      if (used[index]) continue;
      used[index] = true;
      visit(index, depth + 1, last < 0 ? 0 : total + km[last][index], apart && !(last >= 0 && meal[last] && meal[index]));
      used[index] = false;
    }
  };
  visit(-1, 0, 0, true);
  const round = value => Number(value.toFixed(1));
  return Number.isFinite(separated) && withinOrderGuard(round(separated), round(shortest));
}

// How many meals in this set could be swapped for a table outside it that
// answers the reader's food need better. Zero when no table does, so a need
// nobody states changes nothing, and it never asks for one meal more or less.
function missedFoodNeeds(entries, pool) {
  const ranks = list => list.map(({ item }) => item.foodNeedRank).filter(Number.isFinite).sort((a, b) => a - b);
  const chosen = new Set(entries);
  const outside = ranks(pool.filter(entry => !chosen.has(entry)));
  return ranks(entries).reverse().filter((rank, index) => outside[index] < rank).length;
}

// What a person eats in a day: a lunch and a dinner, and a breakfast or a coffee
// (two of those when coffee was asked for). One table when only one meal is left.
// The number of stops comes from the rhythm, before anyone knows what the places
// are: where nothing but restaurants was found it became a row of them (1 Jan
// 2027). A place the reader chose always counts as wanted.
const MOST_TABLES = 2;
const SHORTEST_DAY = 2;
const SHORTEST_EVENING = 3;
function mealBudget({ preferences = [], preferencePriority = [], pinnedIds = [], mealContext = null }) {
  const requested = normalizeUserIntents(preferences).intents;
  // A day of cafés is what somebody who asked for coffee alone asked for.
  const cafesOnly = requested.length === 1 && requested[0] === 'coffee';
  const lunchStands = canonicalPriority(preferencePriority, preferences)[0] === 'food' && mealContext?.fullDay === true;
  const tables = onlyDinnerLeft(mealContext, { lunchStands }) ? 1 : MOST_TABLES;
  const cafes = cafesOnly ? Infinity : requested.includes('coffee') ? 2 : 1;
  const chosen = new Set(pinnedIds.map(String));
  const within = (eaten, most) => eaten.length <= Math.max(most, eaten.filter(item => chosen.has(String(item.id))).length);
  return { tables, fits: (items, { mostTables = tables, lunchAtCafe = true } = {}) => {
    const eaten = items.filter(isHotFood);
    return within(eaten, mostTables) &&
      within(items.filter(isCafe), cafes + (lunchAtCafe ? Math.max(0, mostTables - eaten.length) : 0));
  } };
}

/**
 * The day, never with more meals than a person eats. When the rhythm's number of
 * stops cannot be had without one more, the same choice is made again among the
 * days that fit: first as long as asked for, then one stop shorter at a time. A
 * day that already fits is returned as it was chosen.
 * `cafeReserve`: admitted cafés nobody asked for. They are offered only here, as
 * the breakfast or the coffee of a day that had to give up a table.
 * `eveningMarkets`: night markets open that evening, for the dinner (evening-market.js).
 */
function selectBalancedDay({ eveningMarkets = [], roomForEvening = true, ...request } = {}) {
  const day = selectMeals(request);
  const { rankedCandidates = [], selected = [], preferences = [], preferencePriority, mealSpacing, preferFirstChoice, tripSightIds, pinnedIds, mealContext, ...context } = request;
  const withinBudget = stops => selectAgnosticCandidateSet({ ...context, rankedCandidates: stops.map(item => ({ item, score: 0 })),
    desiredCount: stops.length, requestedPreferences: preferences, allowExpansion: false }).diagnostics.within_budget;
  return withEveningMarket(day, { markets: eveningMarkets, mayAdd: roomForEvening, mealContext, preferences: normalizeUserIntents(preferences).intents,
    pinnedIds, legKm, keepsDistance: stops => !(context.targetKm > 0) || withinBudget(stops) });
}

function selectMeals({ cafeReserve = [], ...request } = {}) {
  const chosen = chooseBalancedDay(request);
  const budget = mealBudget(request);
  if (budget.fits(chosen)) return chosen;
  const { rankedCandidates = [], pinnedIds = [], mealContext = null } = request;
  const held = new Set(rankedCandidates.map(({ item }) => item.id));
  // No breakfast at six in the evening.
  const cafes = eveningStopCap(mealContext) !== null ? [] : cafeReserve.filter(item => !held.has(item.id));
  const candidates = [...rankedCandidates, ...cafes.map(item => ({ item, score: 0 }))];
  // One dinner in an evening that still has three stops. Where there is less to
  // do than that, it may name two tables.
  for (const [mostTables, shortest] of budget.tables < MOST_TABLES ? [[budget.tables, SHORTEST_EVENING], [MOST_TABLES, SHORTEST_DAY]]
    : [[MOST_TABLES, SHORTEST_DAY]]) {
    if (budget.fits(chosen, { mostTables })) return chosen;
    for (let count = chosen.length; count >= shortest; count -= 1) {
      // Lunch at a café, where there are not tables enough.
      for (const lunchAtCafe of [false, true]) {
        const fitting = chooseBalancedDay({ ...request, rankedCandidates: candidates, selected: chosen,
          count, admits: items => budget.fits(items, { mostTables, lunchAtCafe }) });
        if (fitting) return fitting;
      }
    }
  }
  const wanted = new Set(pinnedIds.map(String));
  return chosen.reduce((day, item) => (wanted.has(String(item.id)) || budget.fits([...day, item], { mostTables: MOST_TABLES }) ? [...day, item] : day), []);
}

// The bounded pool of a day that has to eat less. Each kind has its own room, so
// that no number of tables hides a sight; a role never supplies more than this.
const WEIGHED = 8;
const CAFES_WEIGHED = 3;
function poolWithinBudget({ rankedCandidates, unique, preferences, pinnedIds }) {
  const best = (is, limit) => buildAgnosticEvaluationPool({ requestedPreferences: preferences,
    rankedCandidates: rankedCandidates.filter(({ item }) => is(item)) }).slice(0, limit);
  const entries = [...best(item => !isHotFood(item) && !isCafe(item), WEIGHED), ...best(isHotFood, WEIGHED),
    ...best(isCafe, CAFES_WEIGHED), ...pinnedIds.map(id => unique.get(id)).filter(Boolean)];
  return [...new Map(entries.map(entry => [entry.item.id, entry])).values()];
}

// `admits` and `count`: the same choice among the days that eat no more than
// `admits` allows, `count` stops long; null when there is none.
function chooseBalancedDay({ rankedCandidates = [], selected = [], preferences = [],
  preferencePriority = [], pinnedIds = [], mealContext = null, mealSpacing = false,
  preferFirstChoice = false, tripSightIds = [], admits = null, count: wantedCount = selected.length, ...context } = {}) {
  const requested = normalizeUserIntents(preferences).intents;
  context = { ...context, openSpineRoles: spineRolesHeldByFame(rankedCandidates) };
  const priority = canonicalPriority(preferencePriority, preferences);
  const timedFood = priority[0] === 'food' && createMealOrderPolicy(rankedCandidates.map(({ item }) => item), mealContext);
  if (!admits && !tripSightIds.length && ((requested.length < 2 && !timedFood) || (!priority.length && !requested.includes('food') && !requested.includes('coffee')))) return selected;
  // Exhaustive set evaluation is deliberately bounded to the same 12-place
  // reservoir as the existing chooser, not factorial route-order search.
  const unique = new Map();
  for (const entry of rankedCandidates) if (!unique.has(entry.item.id)) unique.set(entry.item.id, entry);
  const pool = admits ? poolWithinBudget({ rankedCandidates, unique, preferences, pinnedIds })
    : buildAgnosticEvaluationPool({ rankedCandidates, requestedPreferences: preferences });
  // The sights a trip shared out to this day (trip-allocation.js) are weighed
  // even when the day's own ranking left them out of the bounded pool.
  for (const id of tripSightIds) if (unique.has(id) && !pool.some(({ item }) => item.id === id)) pool.push(unique.get(id));
  const tripSights = new Set(tripSightIds.filter(id => pool.some(({ item }) => item.id === id)));
  if (admits && wantedCount > Math.min(pool.length, 6)) return null;
  const count = Math.min(wantedCount, pool.length, 6);
  if (!count) return selected;
  const meals = priority[0] === 'food' ? createMealOrderPolicy(pool.map(({ item }) => item), mealContext) : null;
  const describe = entries => selectAgnosticCandidateSet({ ...context,
    rankedCandidates: entries, desiredCount: entries.length, requestedPreferences: preferences,
    allowExpansion: false }).diagnostics;
  // Near the visitor's own position the walk is compared with the day that
  // ignores far repeats. The shorter set would leave room only for what is
  // closest, such as a third meal.
  const baseline = context.nearOrigin
    ? selectAgnosticCandidateSet({ ...context, nearOrigin: false, rankedCandidates, desiredCount: selected.length,
      requestedPreferences: preferences }).diagnostics
    : describe(selected.map(item => unique.get(item.id) || { item, score: 0 }));
  const fits = new Map(pool.map(({ item }) => [item, preferenceFit(item)]));
  const weights = new Map(requested.map(intent => [intent, 1]));
  // Two/three interests have a clear leading focus. With many interests the
  // slope tapers rather than treating every numbered chip as a rigid quota.
  const slope = requested.length <= 3 ? 1.8 : requested.length === 4 ? 0.75 : 0.3;
  // Picked interests rank as a prefix; the unpicked rest keep weight 1, the
  // weight a full ranking gives its last place, so "1 Views" alone weighs the
  // same as Views first in a complete order. An interest this pool cannot
  // serve exactly (Views where only parks exist) takes no rank: its weight
  // used to pass to whatever came next.
  const ranked = priority.filter(intent => pool.some(({ item }) => fits.get(item).coveredPreferences.includes(intent)));
  ranked.forEach((intent, index) => weights.set(intent,
    1 + slope * (requested.length - 1 - index) / Math.max(1, requested.length - 1)));
  const poolIds = new Set(pool.map(({ item }) => item.id));
  const required = pinnedIds.filter(id => poolIds.has(id));
  // Exact fits only: a partial fit (a park for Views) is never counted as more
  // of an interest, so priority cannot hide a missing verified place.
  const hitsOf = (intent, entries) => entries
    .filter(({ item }) => (fits.get(item) || preferenceFit(item)).coveredPreferences.includes(intent)).length;
  const utilityOf = (entries, weightOf) => requested.reduce((sum, intent) => {
    let utility = sum;
    for (let hit = 0; hit < hitsOf(intent, entries); hit += 1) utility += weightOf(intent) / (hit + 1);
    return utility;
  }, 0);
  // A full, food-first day still eats now until 15:00 (meal-ordering.js), and dinner after.
  const oneTable = onlyDinnerLeft(mealContext, { lunchStands: Boolean(meals) && mealContext?.fullDay === true });
  const lateSights = createLateSightCount(mealContext);
  // Bars belong to the evening, so a day with them has its dinner too.
  const endsEarly = !requested.includes('bars') && endsBeforeDinner(mealContext, count);
  const tableAhead = requested.includes('food') && pool.some(({ item }) => isTable(item));
  const overfed = selected.filter(isMeal).length > 2;
  const evaluate = entries => {
    if (admits && !admits(entries.map(({ item }) => item))) return null;
    if (required.some(id => !entries.some(({ item }) => item.id === id))) return null;
    const diagnostics = describe(entries);
    const meals = entries.filter(({ item }) => isMeal(item)).length;
    // A content preference is never permission for a large new detour. The
    // existing final engine/walking checks remain authoritative after this.
    // A first choice that is short only because it eats a third time says
    // nothing about how far the day may go: an easy walk to a sight is allowed.
    const insteadOfEating = overfed && meals <= 2 && !(context.targetKm > 0) &&
      diagnostics.estimated_km <= EASY_WALK_KM && diagnostics.longest_leg_km <= 1.5;
    if (!insteadOfEating && !isComparableWalk(diagnostics, baseline)) return null;
    // Two meals rank lower when only dinner is left of the day, and in a
    // meal-spacing composition (see acceptMealSpacing) also when the set cannot
    // give the second its own place. Coverage
    // and the day's stop count are never traded for it; the evening role is,
    // because a second dinner next door to the first fills it only on paper.
    const crowded = requested.length > 1 && meals >= 2 && (oneTable || mealSpacing === 'one_table' ||
      (mealSpacing && !mealsSeparable(entries.map(({ item }) => item)))) ? 1 : 0;
    // A day that is over by the afternoon has one lunch. Asked for food, it has a
    // table when there is one: a bakery is a snack. A third café is one too many.
    const tables = entries.filter(({ item }) => isTable(item) || (oneTable && isNightMarket(item))).length;
    // A bar that opens at five would leave it empty until then.
    const bars = entries.filter(({ item }) => isBar(item)).length;
    const lunches = entries.filter(({ item }) => isHotFood(item) && !isNightMarket(item)).length;
    const oneLunch = endsEarly && !entries.some(({ item }) => isNightMarket(item));
    const misfed = requested.length > 1 ? (oneLunch ? Math.max(0, lunches - 1) + bars : 0) + (tableAhead && !tables && meals ? 1 : 0) +
      Math.max(0, entries.filter(({ item }) => isPause(item)).length - 2) : 0;
    // An internal approximate loop target must not trade exact requested
    // coverage for partial fit. Final independent walking gates still decide.
    const lead = [diagnostics.exact_preference_count, diagnostics.partial_preference_count,
      diagnostics.within_budget ? 1 : 0, -Math.max(0, meals - 2), -crowded, -misfed,
      -diagnostics.same_spot_pairs, -diagnostics.far_repeat_count];
    const tail = [diagnostics.world_sight_quality, diagnostics.sight_quality, diagnostics.local_quality, diagnostics.operational_quality, diagnostics.trust_quality,
      diagnostics.within_target_band ? 1 : 0, -diagnostics.target_distance_km,
      diagnostics.unique_family_count, diagnostics.individual_score];
    // In the evening a square, a bridge or a viewpoint is there; a museum whose
    // hours nobody states most likely is not. After coverage, before the rest.
    const shut = lateSights ? [-lateSights(entries.map(({ item }) => item))] : [];
    const needs = [-missedFoodNeeds(entries, pool), ...(admits ? [lunchAndDinner(entries.map(({ item }) => item)) ? 1 : 0] : [])];
    // On a trip: after what was asked for, food needs and a table where food was, the
    // sights that belong to this day; then the shorter of two like days.
    const trip = tripSights.size ? [-misfed, entries.filter(({ item }) => tripSights.has(item.id)).length] : [];
    if (tripSights.size) tail.unshift(-Math.round(diagnostics.estimated_km * 2));
    return { entries, diagnostics, lead, needs, trip, shut, tail, key: entries.map(({ item }) => item.id).sort().join('|') };
  };
  const evaluated = Array.from(subsets(pool, count), evaluate).filter(Boolean);
  if (admits && !evaluated.length) return null;
  const bestOf = (scoreOf, candidates) => candidates.reduce((best, entry) => {
    const score = scoreOf(entry);
    return !best || compare(score, best.score) > 0 || (compare(score, best.score) === 0 && entry.key < best.key)
      ? { entries: entry.entries, score, key: entry.key, km: entry.diagnostics.estimated_km } : best;
  }, null);
  const pick = (scoreOf, candidates = evaluated) => {
    if (!context.nearOrigin) return bestOf(scoreOf, candidates);
    // As in selectBestSet: fewer far repeats, but never for a longer day.
    const plain = bestOf(entry => scoreOf({ ...entry, lead: [...entry.lead.slice(0, -1), 0] }), candidates);
    return plain && bestOf(scoreOf, candidates.filter(entry => entry.diagnostics.estimated_km <= plain.km));
  };
  // A fixed six-role combination is a neutral fallback, not a veto on an
  // explicitly higher-priority seventh interest. Coverage and walking still
  // lead; only explicit priority moves content utility ahead of that spine.
  // Two stops at one address never buy that spine either; coverage, also
  // partial, and avoiding a third meal are still worth them. A chosen walking
  // distance also comes first: there the pair keeps its later place in lead.
  // An evening place in a day that is over by the afternoon fills a role on
  // paper and leaves hours of nothing before it, so one lunch goes first too.
  const neutral = ({ lead, needs, trip, shut, tail, entries, diagnostics }) => [
    ...(context.targetKm > 0 ? [lead[0], ...needs, ...trip, ...shut, lead[5], diagnostics.spine_role_count, ...lead.slice(1)]
      : [lead[0], ...needs, ...trip, lead[1], ...shut, lead[3], lead[4], lead[5], -diagnostics.same_spot_pairs, diagnostics.spine_role_count, ...lead.slice(2)]),
    utilityOf(entries, () => 1), ...tail];
  if (!priority.length) return pick(neutral)?.entries.map(({ item }) => item) ?? selected;
  // Within this bounded pool, protect the first-ranked interest's exact count
  // relative to the neutral baseline, after aggregate exact coverage. This is
  // not a comparison with a previous ranked day or a per-interest quota.
  // Pins, edits and final walking/publication checks remain caller-owned.
  const unranked = requested.includes('food') ? pick(neutral)?.entries
    : selected.map(item => unique.get(item.id) || { item, score: 0 });
  const floor = unranked && ranked.length ? hitsOf(ranked[0], unranked) : 0;
  const score = ({ lead, needs, trip, shut, tail, entries, diagnostics }) => [lead[0], ...needs, ...trip,
    !ranked.length || hitsOf(ranked[0], entries) >= floor ? 1 : 0, lead[1], ...shut, ...lead.slice(2),
    ...(meals ? meals.scoreSet(entries.map(({ item }) => item)) : []),
    utilityOf(entries, intent => weights.get(intent)), diagnostics.spine_role_count, ...tail];
  const best = pick(score);
  if (preferFirstChoice && ranked.includes(priority[0])) {
    const coversFirst = entries => hitsOf(priority[0], entries) > 0;
    const minimumCoverage = (best?.score[0] ?? baseline.exact_preference_count) - 1;
    const eligible = entry => entry && entry.diagnostics.within_budget &&
      entry.diagnostics.exact_preference_count >= minimumCoverage && coversFirst(entry.entries);
    const sameSize = pick(score, evaluated.filter(eligible));
    if (sameSize) return sameSize.entries.map(({ item }) => item);
    if (count > 2) {
      const fewer = Array.from(subsets(pool, count - 1), entries => coversFirst(entries) ? evaluate(entries) : null);
      const shorter = pick(score, fewer.filter(eligible));
      if (shorter) return shorter.entries.map(({ item }) => item);
    }
  }
  return best ? best.entries.map(({ item }) => item) : selected;
}

// Two dinners in a row is not a day; a few hundred metres to avoid it is. A
// day that stays an easy walk may take all of them, a longer one at most a
// quarter of its length.
const MEAL_SPACING_EXTRA_KM = 0.6;
const EASY_WALK_KM = 3;
const routeMeals = route => (Array.isArray(route?.main_stops) ? route.main_stops : []).map(isPlate);
const hasAdjacentMeals = meals => meals.some((meal, index) => meal && index > 0 && meals[index - 1]);
const servedIntents = (stops, key) => new Set(stops.flatMap(stop => Array.isArray(stop?.[key]) ? stop[key] : []));

// A finished day whose final route puts two meals side by side, on a day with
// food and another interest. Food-only days are never touched.
function routeNeedsMealSpacing(route, preferences = []) {
  const intents = normalizeUserIntents(preferences).intents;
  const meals = routeMeals(route);
  return intents.includes('food') && intents.length > 1 && !meals.every(Boolean) && hasAdjacentMeals(meals);
}

// The meal-spacing recomposition replaces the finished day only as a whole and
// only when it is a confirmed improvement on the final routes themselves: no
// meals side by side, the same number of stops, every pin and every meal that
// was already apart still there, no requested interest less covered, and at
// most one more short walk (0.6 km, and never a quarter more than the day had).
// Otherwise the original day stays exactly as it was.
function acceptMealSpacing({ baseRoute, spacedRoute, preferences = [], pins = [] } = {}) {
  const base = Array.isArray(baseRoute?.main_stops) ? baseRoute.main_stops : [];
  const spaced = Array.isArray(spacedRoute?.main_stops) ? spacedRoute.main_stops : [];
  if (!routeNeedsMealSpacing(baseRoute, preferences) || !spaced.length || spaced.length !== base.length ||
      hasAdjacentMeals(routeMeals(spacedRoute))) return false;
  // A night market waits for the evening by itself. A free afternoon before it is no reason to lose it.
  if (base.some(isNightMarket) && !spaced.some(isNightMarket)) return false;
  if (!Number.isFinite(baseRoute.estimated_km) || !Number.isFinite(spacedRoute.estimated_km) ||
      spacedRoute.estimated_km - baseRoute.estimated_km > (spacedRoute.estimated_km <= EASY_WALK_KM ? MEAL_SPACING_EXTRA_KM
        : Math.min(MEAL_SPACING_EXTRA_KM, baseRoute.estimated_km * 0.25)) + 1e-9) return false;
  const kept = new Set(spaced.map(stop => stop.id));
  const baseMeals = routeMeals(baseRoute);
  const apartMeals = base.filter((stop, index) => baseMeals[index] && !baseMeals[index - 1] && !baseMeals[index + 1]);
  if ([...(Array.isArray(pins) ? pins : [])].some(id => base.some(stop => stop.id === id) && !kept.has(id)) ||
      apartMeals.some(stop => !kept.has(stop.id))) return false;
  const requested = normalizeUserIntents(preferences).intents;
  const covered = servedIntents(spaced, 'covered_preferences');
  const reached = new Set([...covered, ...servedIntents(spaced, 'partial_preferences')]);
  const baseCovered = servedIntents(base, 'covered_preferences');
  const baseReached = new Set([...baseCovered, ...servedIntents(base, 'partial_preferences')]);
  return requested.every(intent => (!baseCovered.has(intent) || covered.has(intent)) &&
    (!baseReached.has(intent) || reached.has(intent)));
}

// The same acceptance on the two FINAL results the response could carry: each
// after its Live weave and final walking validation (null when the day has
// none). Both must be measured the same way and be valid, carry the same Live
// stops, and have the same total stop count; the core routes are then judged by
// acceptMealSpacing on the walk that would actually be published.
function acceptMealSpacedFinal({ original, trial, preferences = [], pins = [] } = {}) {
  const live = route => (route?.main_stops || []).filter(stop => stop.is_live_event === true)
    .map(stop => stop.live_occurrence_id || stop.event_id || stop.id).join('|');
  const core = ({ route, validation }) => ({ ...route,
    main_stops: (route.main_stops || []).filter(stop => stop.is_live_event !== true),
    estimated_km: validation ? validation.result?.estimatedKm : route.estimated_km });
  if (!original?.route || !trial?.route || Boolean(original.validation) !== Boolean(trial.validation) ||
      original.validation?.valid === false || trial.validation?.valid === false ||
      // A straight-line estimate is never shorter than a street walk, only less known.
      original.validation?.checks?.walking_source !== trial.validation?.checks?.walking_source ||
      Boolean(original.validation?.checks?.fallback_used) !== Boolean(trial.validation?.checks?.fallback_used)) return false;
  if (Boolean(original.weave?.applied) !== Boolean(trial.weave?.applied) || live(original.route) !== live(trial.route) ||
      (original.route.main_stops || []).length !== (trial.route.main_stops || []).length) return false;
  return acceptMealSpacing({ baseRoute: core(original), spacedRoute: core(trial), preferences, pins });
}

function* orders(values, prefix = []) {
  if (!values.length) { yield prefix; return; }
  for (let index = 0; index < values.length; index += 1) {
    yield* orders([...values.slice(0, index), ...values.slice(index + 1)], [...prefix, values[index]]);
  }
}

function orderBalancedDay(request) {
  const { stops, geometry, geometryFor, chainKm, preferences = [], preferencePriority = [], dayEdit = null, mealContext = null,
    start = null, pinnedIds = [], alternatives = [] } = request;
  const unchanged = { stops, geometry, changed: false };
  if (stops.length > 6) return unchanged;
  // Once it is evening, dinner is when one gets there.
  const mayFollow = dayEdit || onlyDinnerLeft(mealContext) ? () => true : marketComesLast;
  if (!mayFollow(stops)) {
    // The guards below measure from the given order, so it must be one the day may have.
    const [last] = Array.from(orders(stops)).filter(mayFollow).sort((a, b) => chainKm(a) - chainKm(b));
    return { ...orderBalancedDay({ ...request, stops: last, geometry: geometryFor(last) }), changed: true };
  }
  const strictEdit = dayEdit && (dayEdit.action === 'replace' || dayEdit.preserve_retained !== false);
  const meals = !strictEdit && canonicalPriority(preferencePriority, preferences)[0] === 'food'
    ? createMealOrderPolicy(stops, mealContext) : null;
  const sourceWindows = !strictEdit ? createSourceWindowOrderPolicy(stops) : null;
  const mealtimes = !strictEdit ? createMealtimePolicy(stops, { start, mealContext }) : null;
  // Known hours are checked on each order's planning timeline
  // (arrival-estimate.js), with the meal plan's placements the finished day
  // will carry. An order that reaches a place after its known hours have
  // ended loses to one that does not.
  // It only starts a reorder when the engine's own order has a known time
  // conflict or a visit cut short by closing; with none the order is left alone.
  const arrivals = createArrivalHoursPolicy(stops, { start, mealContext, plan: meals ? meals.annotate : null });
  const wanted = normalizeUserIntents(preferences).intents;
  const mayReorder = strictEdit || meals || sourceWindows || (arrivals?.conflictStops(stops).length || 0) > 0 ||
    (wanted.length >= 2 && stops.some(isMeal) && !stops.every(isMeal)) ||
    // Coffee twice in a row, or a bar before anything is open to go to from it.
    (wanted.length >= 2 && !stops.every(isPause) && adjacent(stops, isPause) > 0) ||
    (stops.some(isBar) && !stops.every(isBar) && (mealtimes?.score(stops)[1] || 0) < 0);
  const room = candidate => [0 - mealtimes.tooLate(candidate).length, 0 - mealtimes.cutShort(candidate),
    0 - mealtimes.atNight(candidate).length];
  const givenRoom = mealtimes ? room(stops) : null;
  if (!mayReorder && !givenRoom?.some(value => value < 0) && !(mealtimes?.overrun(stops) > 0)) return unchanged;
  const chosen = new Set([...(Array.isArray(pinnedIds) ? pinnedIds : []),
    ...(Array.isArray(dayEdit?.retained_candidate_ids) ? dayEdit.retained_candidate_ids : [])].map(String));
  // How many of the reader's interests the day loses when these stops leave: the
  // last place that covers one, or the last that reaches it at all (a gallery
  // reaches culture only in part).
  const fits = new Map(stops.map(stop => [stop, preferenceFit(stop)]));
  const interestsLost = (day, leaving) => {
    if (!leaving.length) return 0;
    const kept = day.filter(stop => !leaving.includes(stop));
    const covers = (stop, intent) => fits.get(stop).coveredPreferences.includes(intent);
    const reaches = (stop, intent) => covers(stop, intent) || fits.get(stop).partialPreferences.includes(intent);
    return wanted.filter(intent => [covers, reaches].some(has =>
      day.some(stop => has(stop, intent)) && !kept.some(stop => has(stop, intent)))).length;
  };
  // Conflicts with closing time, worst first: a place the reader chose is
  // reached too late (and one no order can save still comes early), any place
  // is, an interest leaves with it, a place opens only later, a museum is
  // reached with no time to go in, a wait, a visit cut short.
  const timeScore = (candidate) => {
    const closed = arrivals ? arrivals.closedStops(candidate) : [];
    const [ended, later, wait] = arrivals ? arrivals.score(candidate) : [0, 0, 0];
    const [late, short] = mealtimes ? room(candidate) : [0, 0];
    const isChosen = stop => chosen.has(String(stop.id));
    return [0 - closed.filter(isChosen).reduce((sum, stop) => sum + 1 + candidate.indexOf(stop), 0),
      ended, 0 - interestsLost(candidate, closed.filter(stop => !isChosen(stop))), later, late, wait, short];
  };
  const baseKm = chainKm(stops);
  const score = candidate => {
    const retained = candidate.filter(stop => dayEdit?.retained_candidate_ids.includes(stop.id));
    const orderDrift = strictEdit ? retained.reduce((sum, stop, index) =>
      sum + Math.abs(index - dayEdit.retained_candidate_ids.filter(id => stops.some(stop => stop.id === id)).indexOf(stop.id)), 0) : 0;
    const replacementIndex = strictEdit && dayEdit.action === 'replace'
      ? candidate.findIndex(stop => !dayEdit.retained_candidate_ids.includes(stop.id)) : -1;
    return [
      ...(strictEdit ? [replacementIndex < 0 ? 0 : -Math.abs(replacementIndex - dayEdit.slot_index), -orderDrift] : []),
      ...timeScore(candidate),
      ...(sourceWindows ? [sourceWindows.score(candidate)] : []),
      // A dinner can wait an hour; a museum that publishes no hours cannot.
      ...(mealtimes ? [room(candidate)[2]] : []),
      ...(meals ? meals.score(candidate) : []),
      -adjacent(candidate, isPlate),
      -(isPlate(candidate[0]) && isPlate(candidate[1]) ? 1 : 0),
      -adjacent(candidate, isPause),
      ...(mealtimes ? mealtimes.score(candidate) : []),
      -chainKm(candidate),
    ];
  };
  const allOrders = Array.from(orders(stops)).filter(mayFollow);
  let best = { ...unchanged, score: score(stops) };
  for (const candidate of allOrders) {
    const km = chainKm(candidate);
    if (!withinOrderGuard(km, baseKm)) continue;
    // When only a short or a late visit started this, an order has to mend it.
    if (!mayReorder && compare(room(candidate), givenRoom) <= 0) continue;
    const nextScore = score(candidate);
    if (compare(nextScore, best.score) <= 0) continue;
    const nextGeometry = geometryFor(candidate);
    if (!withinOrderGuard(nextGeometry.estimatedKm, geometry.estimatedKm)) continue;
    best = { stops: candidate, geometry: nextGeometry,
      changed: candidate.some((stop, index) => stop !== stops[index]), score: nextScore };
  }
  // Rescue. When the best order inside the guard still reaches a selected
  // place at a known time conflict (its hours have ended, it opens only later,
  // or a museum has no time left to go in), an order that removes the conflict
  // may walk further than the guard, but only by the place's own access: there
  // and back from the start
  // (2 x the leg start -> place) for each place in conflict. That is the most
  // visiting a place first can add; it is never filler, and an order that
  // only walks further without fewer conflicts is never taken.
  const tooLate = candidate => (mealtimes ? mealtimes.tooLate(candidate) : []);
  const conflictScore = (candidate) => {
    const [ended, later, wait] = arrivals.score(candidate);
    return [ended, later, 0 - tooLate(candidate).length, wait];
  };
  if (arrivals && start && conflictScore(best.stops).some(value => value < 0)) {
    const before = conflictScore(best.stops);
    const accessKm = candidate => [...new Set([...arrivals.conflictStops(candidate), ...tooLate(candidate)])]
      .reduce((sum, stop) => sum + 2 * chainKm([start, stop]), 0);
    // Orders with as few conflicts can differ in which place is left in one;
    // the allowance is the largest of theirs, whichever of them was best.
    let allowanceKm = accessKm(best.stops);
    for (const candidate of allOrders) {
      if (withinOrderGuard(chainKm(candidate), baseKm) && compare(arrivals.score(candidate), arrivals.score(best.stops)) === 0) {
        allowanceKm = Math.max(allowanceKm, accessKm(candidate));
      }
    }
    for (const candidate of allOrders) {
      const km = chainKm(candidate);
      if (withinOrderGuard(km, baseKm) || !withinOrderGuard(km - allowanceKm, baseKm)) continue;
      if (compare(conflictScore(candidate), before) <= 0) continue;
      const nextScore = score(candidate);
      if (compare(nextScore, best.score) <= 0) continue;
      const nextGeometry = geometryFor(candidate);
      if (!withinOrderGuard(nextGeometry.estimatedKm - allowanceKm, geometry.estimatedKm)) continue;
      best = { stops: candidate, geometry: nextGeometry,
        changed: candidate.some((stop, index) => stop !== stops[index]), score: nextScore,
        arrivalRescueKm: Math.round((km - baseKm) * 100) / 100 };
    }
  }
  // A place the best order still reaches after its known hours have ended
  // must not pass as a visit. It leaves the day unless the person chose it
  // (pin or kept stop); unknown or incomplete hours never trigger this.
  // What is left is a new, shorter day: put in its own best order.
  const orderedWithout = (gone, kept) => {
    const rest = orderBalancedDay({ ...request, stops: kept, geometry: geometryFor(kept) });
    return { ...rest, changed: true, closedOnArrivalIds: [...gone.map(stop => stop.id), ...(rest.closedOnArrivalIds || [])] };
  };
  if (arrivals) {
    const closed = new Set(arrivals.closedStops(best.stops).filter(stop => !chosen.has(String(stop.id))));
    const kept = best.stops.filter(stop => !closed.has(stop));
    // One stop alone is no day, so a place the reader chose keeps the other,
    // which then says that its hours end too early.
    const onlyChosenLeft = kept.length === 1 && chosen.has(String(kept[0].id));
    if (closed.size && kept.length && !onlyChosenLeft) {
      return orderedWithout([...closed], kept);
    }
  }
  // The same holds at the pace the page shows: a museum no order reaches in
  // time to go in leaves a day that still has three stops without it. One
  // at a time, since each that leaves brings the next ones forward. The only
  // place for something the reader asked for stays. The same goes for a museum that
  // publishes no hours, reached after seven in the evening.
  if (best.stops.length > 3 && !mealtimes?.assumed) {
    const late = [...tooLate(best.stops), ...(mealtimes ? mealtimes.atNight(best.stops) : [])].find(stop => !chosen.has(String(stop.id)) && !interestsLost(best.stops, [stop]));
    if (late) return orderedWithout([late], best.stops.filter(stop => stop !== late));
  }
  // A train does not wait: the last places leave until the day ends in time. What
  // the reader chose stays, and the page then says by how much the day runs over.
  // Only a stop that brings the end closer: no museum leaves for a bar that
  // opens too late whatever comes before it.
  const over = mealtimes && best.stops.length > 2 ? mealtimes.overrun(best.stops) : 0;
  if (over > 0) {
    const helps = Math.min(10, over);
    const [leaves] = best.stops.filter(stop => !chosen.has(String(stop.id)))
      .map(stop => ({ stop, lost: interestsLost(best.stops, [stop]), left: mealtimes.overrun(best.stops.filter(other => other !== stop)) }))
      .filter(({ left }) => over - left >= helps)
      .sort((a, b) => a.lost - b.lost || (a.left > 0) - (b.left > 0) || best.stops.indexOf(b.stop) - best.stops.indexOf(a.stop))
      .map(({ stop }) => stop);
    if (leaves) return orderedWithout([leaves], best.stops.filter(stop => stop !== leaves));
  }
  if (arrivals && !dayEdit && Array.isArray(alternatives) && alternatives.length) {
    best = swapUnresolvedOpenings(best, { arrivals, mealtimes, alternatives, chosen, geometryFor });
  }
  if (meals) {
    const planned = meals.annotate(best.stops);
    best = { ...best, stops: planned, changed: best.changed || planned.some((stop, i) => stop !== best.stops[i]) };
  }
  return reportArrivals(best, arrivals);
}

// Same-role rescue. A stop the best order still reaches before it opens, with
// no marked placement ('opens_later'), may give way to a place from the
// engine's own admitted pool (alternatives, scanned once in its rank order)
// that
// - is the same role: its own kind covers every interest the stop's kind
//   covers and reaches every one it partly covers (a restaurant for a
//   restaurant), whatever was requested;
// - keeps the intent: it covers every requested interest the stop covers and
//   reaches every one the stop partly covers;
// - is trusted at least as much (candidateTrustRank);
// - is known to be open when the day gets there ('covers' on the timeline);
//   on an unconfirmed holiday, where the stop itself has only its ordinary
//   hours, so may the alternative, inside them. Other
//   unknown hours are never an alternative, and known-open never outranks
//   unknown anywhere else;
// - leaves the day's arrival score strictly better, so no other stop ends up
//   past its hours;
// - keeps the walk comparable (isComparableWalk, the bound every set change
//   in selection uses) both to the day before the whole rescue and to the
//   day before this swap. The first is fixed: several swaps together never
//   walk further than one large detour from the day the rescue started with.
// It takes the slot of the stop; nothing is reordered, no source is asked
// again. Pins, kept stops and edited days are never touched. A marked wait, a
// meal placed later, covered and unknown stops never give way.
const walkOf = geometry => ({ estimated_km: geometry?.estimatedKm,
  longest_leg_km: Number.isFinite(geometry?.longestLegKm) ? geometry.longestLegKm : 0 });
// What a place serves by its own kind, not by what this request asked for.
const ownRole = item => preferenceFit({ ...item, coveredPreferences: undefined, covered_preferences: undefined,
  partialPreferences: undefined, partial_preferences: undefined });
const keepsFit = (fit, other) => {
  const reached = new Set([...other.coveredPreferences, ...other.partialPreferences]);
  return fit.coveredPreferences.every(intent => other.coveredPreferences.includes(intent)) &&
    fit.partialPreferences.every(intent => reached.has(intent));
};
const ordinaryOnly = (stop) => {
  const hours = stop?.selectedDayHours ?? stop?.selected_day_hours;
  return hours?.status === 'unknown' && planningWindows(hours) !== null;
};
function swapUnresolvedOpenings(day, { arrivals, mealtimes, alternatives, chosen, geometryFor }) {
  const used = new Set(day.stops.map(stop => String(stop.id)));
  const swaps = [];
  const reference = walkOf(day.geometry);
  let current = day;
  for (let index = 0; index < current.stops.length; index += 1) {
    const stop = current.stops[index];
    if (arrivals.statuses(current.stops)?.[index]?.status !== 'opens_later' || chosen.has(String(stop.id))) continue;
    const role = ownRole(stop);
    const intent = preferenceFit(stop);
    if (!role.coveredPreferences.length && !role.partialPreferences.length) continue;
    const before = arrivals.score(current.stops);
    const trust = candidateTrustRank(stop);
    for (const alternative of alternatives) {
      if (!alternative || used.has(String(alternative.id)) ||
          !Number.isFinite(alternative.lat) || !Number.isFinite(alternative.lng)) continue;
      if (!keepsFit(role, ownRole(alternative)) || !keepsFit(intent, preferenceFit(alternative)) ||
          candidateTrustRank(alternative) < trust ||
          (alternative.foodNeedRank ?? 0) > (stop.foodNeedRank ?? 0)) continue;
      const trial = current.stops.map((item, at) => (at === index ? alternative : item));
      // A dinner that opens at six is not mended by a second lunch.
      if (lunchAndDinner(current.stops) && !lunchAndDinner(trial)) continue;
      const fits = arrivals.statuses(trial)?.[index]?.status;
      if (!(fits === 'covers' || (fits === 'unknown' && ordinaryOnly(stop) && ordinaryOnly(alternative))) ||
          compare(arrivals.score(trial), before) <= 0) continue;
      // Nor may it bring a museum the day reaches with no time to go in.
      const late = mealtimes ? mealtimes.tooLate(current.stops) : [];
      if (mealtimes?.tooLate(trial).some(item => !late.includes(item))) continue;
      const trialGeometry = geometryFor(trial);
      const trialWalk = walkOf(trialGeometry);
      if (!isComparableWalk(trialWalk, reference) || !isComparableWalk(trialWalk, walkOf(current.geometry))) continue;
      used.add(String(alternative.id));
      swaps.push({ replaced: stop.id, by: alternative.id });
      current = { ...current, stops: trial, geometry: trialGeometry, changed: true };
      break;
    }
  }
  return swaps.length ? { ...current, sameRoleSwaps: swaps } : day;
}

// A known time conflict the order could not remove is published on the stop,
// never hidden: a place opening later keeps its explicit placement (a meal
// planned for a later daypart, or a short marked wait) or stays reported as
// opening later; a pinned or kept place whose hours have ended says so.
// Arrival times themselves are a planning estimate and are not published.
const REPORTED_ARRIVAL = new Set(['ended', 'opens_later', 'planned_later', 'wait']);
function reportArrivals(day, arrivals) {
  const statuses = arrivals ? arrivals.statuses(day.stops) : null;
  if (!statuses || !statuses.some(entry => REPORTED_ARRIVAL.has(entry.status))) return day;
  const stops = day.stops.map((stop, index) => REPORTED_ARRIVAL.has(statuses[index].status)
    ? { ...stop, arrivalHours: { status: statuses[index].status, opens: statuses[index].opens } } : stop);
  return { ...day, stops, changed: true };
}

function selectEditedDay({ rankedCandidates = [], selected = [], dayEdit, pinnedIds = [],
  preferences = [], ...context } = {}) {
  const excluded = new Set([dayEdit.candidate_id, ...dayEdit.removed_candidate_ids]);
  const byId = new Map(rankedCandidates.map(({ item }) => [item.id, item]));
  const refused = reason => ({ selected: [], reason });
  if (dayEdit.action === 'remove' && dayEdit.preserve_retained === false) {
    const eligible = selected.filter(item => !excluded.has(item.id));
    const capped = dayEdit.release_extent ? eligible : eligible.slice(0, dayEdit.target_stop_count);
    return pinnedIds.some(id => !capped.some(item => item.id === id))
      ? refused('pin_conflict') : { selected: capped, reason: null };
  }
  const retained = dayEdit.retained_candidate_ids.map(id => byId.get(id))
    .filter(item => item && !excluded.has(item.id));
  if (pinnedIds.some(id => !retained.some(item => item.id === id))) return refused('pin_conflict');
  if (dayEdit.action === 'remove') return { selected: retained, reason: null };
  if (retained.length !== dayEdit.retained_candidate_ids.length) return refused('retained_candidates_unavailable');
  const requested = normalizeUserIntents(preferences).intents;
  const intent = dayEdit.replacement_preference
    ? normalizeUserIntents([dayEdit.replacement_preference]).intents[0]
    : requested.length === 1 ? requested[0] : null;
  if (!intent || !requested.includes(intent)) return refused('no_safe_replacement');
  const kept = new Set(retained.map(item => item.id));
  let best = null;
  for (const item of byId.values()) {
    if (excluded.has(item.id) || kept.has(item.id)) continue;
    const fit = preferenceFit(item);
    const strength = fit.coveredPreferences.includes(intent) ? 2 : fit.partialPreferences.includes(intent) ? 1 : 0;
    if (!strength) continue;
    const entries = [...retained, item].map(item => ({ item, score: 0 }));
    const diagnostics = selectAgnosticCandidateSet({ ...context, rankedCandidates: entries,
      desiredCount: entries.length, requestedPreferences: preferences }).diagnostics;
    if (!diagnostics.within_budget || diagnostics.longest_leg_km > 6 || diagnostics.estimated_km > 25) continue;
    // A table that states what the reader must be able to eat, before a better one.
    const score = [strength, -(item.foodNeedRank ?? 1), diagnostics.local_quality, diagnostics.operational_quality,
      diagnostics.trust_quality, -diagnostics.estimated_km];
    if (!best || compare(score, best.score) > 0 ||
        (compare(score, best.score) === 0 && item.id < best.item.id)) best = { item, score };
  }
  return best ? { selected: [...retained, best.item], reason: null } : refused('no_safe_replacement');
}

function dayEditOutcome(dayEdit, stops = [], reason = null) {
  const ids = stops.map(stop => stop.id);
  const retained = dayEdit.release_extent ? ids : dayEdit.retained_candidate_ids.filter(id => ids.includes(id));
  return { version: 1, action: dayEdit.action, status: reason ? 'refused' : 'applied',
    reason: reason || (dayEdit.release_extent ? 'recomposed_with_rhythm' : dayEdit.action === 'replace' ? 'replaced' : dayEdit.preserve_retained === false ? 'recomposed_with_cap' : 'removed'), candidate_id: dayEdit.candidate_id,
    target_stop_count: dayEdit.release_extent ? ids.length : dayEdit.target_stop_count, actual_stop_count: ids.length,
    retained_candidate_ids: retained,
    unavailable_retained_candidate_ids: dayEdit.release_extent ? [] : dayEdit.retained_candidate_ids.filter(id => !ids.includes(id)),
    replacement_candidate_id: dayEdit.action === 'replace' && !reason
      ? ids.find(id => !dayEdit.retained_candidate_ids.includes(id)) || null : null,
    result_candidate_ids: ids };
}

module.exports = { canonicalPriority, isComparableWalk, isMeal, mealsSeparable,
  routeNeedsMealSpacing, acceptMealSpacing, acceptMealSpacedFinal,
  selectBalancedDay, orderBalancedDay, selectEditedDay, dayEditOutcome, normalizeDayEdit };
