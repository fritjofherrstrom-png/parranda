'use strict';

/**
 * Which known sights belong together on which day of a trip.
 *
 * One day planned after another takes the best of the whole city first, so the
 * last days walk between what is left. Here the sights a trip has room for are
 * shared out at once: near ones on the same day, none on a day its stated hours
 * say it is closed, and no day given all the well-known ones.
 *
 * The answer is a wish. Each day is still composed by the ordinary planner,
 * which may leave a sight out; nothing here is a commitment to the reader.
 * Pure: no network, no clock, and the order of the input does not matter.
 */
const { distanceKm } = require('./candidate-reach-policy');
const { matchesPreferenceFocus } = require('./preference-focus');
const { samePlace } = require('./visited-candidates');
const { ONLY_INSIDE, SIGHTS_END } = require('./mealtimes');
const { significanceRank } = require('../place-candidates/place-significance');
const { evaluateOpeningHoursForWindow } = require('../place-candidates/opening-hours');
const { evaluateOperationalViability } = require('../place-candidates/operational-viability');

// Two days hold the city's best either way; measured, sharing them out only
// made the walks longer.
const FEWEST_DAYS = 3;
// Km a day may cost to even out the weight of its sights.
const BALANCE = 0.15;
const DAY_START = 10 * 60;
const DAY_END = 21 * 60;
const FULL_DAY = 7 * 60;
const SHORT_DAY = 3.5 * 60;
const MAX_ROUNDS = 60;

function roomFor(day, dayRhythm) {
  // A calm day has room for little but the sights themselves; measured, sharing
  // them out made its walks longer, not shorter.
  if (dayRhythm === 'calm') return 0;
  const minutes = (day.endMinute ?? DAY_END) - Math.max(day.startMinute ?? DAY_START, DAY_START);
  if (minutes < SHORT_DAY) return 0;
  return minutes < FULL_DAY ? 2 : 3;
}

// Stated hours only: unknown hours keep no sight from a day, but a museum that
// states none is left to a day that is not all evening.
function closedOn(record, day) {
  if (day.startMinute >= SIGHTS_END && !record.opening_hours && ONLY_INSIDE.has(record.type)) return true;
  const startMinute = day.startMinute ?? 0;
  const endMinute = day.endMinute ?? 1440;
  if (endMinute <= startMinute) return false;
  return evaluateOpeningHoursForWindow(record.opening_hours, {
    weekday: new Date(`${day.date}T12:00:00Z`).getUTCDay(), date: day.date, startMinute, endMinute,
  }).status === 'closed_for_window';
}

/** The shortest tree through these places, in km: how spread out a day is. */
function treeKm(places) {
  const left = places.slice(1);
  const tree = places.slice(0, 1);
  let km = 0;
  while (left.length) {
    let nearest = null;
    left.forEach((place, index) => {
      for (const other of tree) {
        const away = distanceKm(place, other);
        if (!nearest || away < nearest.away - 1e-9) nearest = { away, index };
      }
    });
    km += nearest.away;
    tree.push(left.splice(nearest.index, 1)[0]);
  }
  return km;
}

const languagesOf = record => Number(record.significance?.languages) || 0;
const byWeight = (a, b) => languagesOf(b) - languagesOf(a) || (String(a.id) < String(b.id) ? -1 : 1);

function knownSights({ records, anchor, days, preferences, reachKm, excludedIds, heldIds, catalog, catalogClosed }) {
  const excluded = new Set(excludedIds.map(String));
  const taken = new Set(heldIds.map(String));
  // A place already on another day, or dismissed, may stand here under another source's id.
  const elsewhere = [...records, ...catalog].filter(record => taken.has(String(record?.id)) || excluded.has(String(record?.id)));
  const sights = [];
  for (const record of records.filter(record => record && record.id != null && significanceRank(record.significance)).sort(byWeight)) {
    if (excluded.has(String(record.id)) || taken.has(String(record.id)) || !(distanceKm(anchor, record) <= reachKm)) continue;
    if (evaluateOperationalViability({ candidate: record }).route_eligible === false || !matchesPreferenceFocus(record, preferences)) continue;
    // Named as the day will name it: the catalog's record stands for the map's.
    const own = catalog.find(other => samePlace(other, record));
    const id = String((own || record).id);
    if (sights.some(sight => sight.id === id || samePlace(sight.record, record)) || elsewhere.some(other => samePlace(other, record))) continue;
    const closed = days.map(day => closedOn(record, day) || Boolean(own && catalogClosed(String(own.id), day.date)));
    if (closed.every(Boolean)) continue;
    sights.push({ record, id, rank: significanceRank(record.significance), closed, lat: record.lat, lng: record.lng });
  }
  return sights;
}

/**
 * @param {{ records: object[], anchor: {lat:number,lng:number}, days: {date:string,startMinute?:number,endMinute?:number}[],
 *   preferences?: string[], dayRhythm?: string|null, reachKm?: number, excludedIds?: string[], heldIds?: string[], catalog?: object[],
 *   catalogClosed?: (id: string, date: string) => boolean }} input
 *   `excludedIds` are the reader's dismissals, `heldIds` places that already have a day, `catalog` the city's own records.
 * @returns {{ date: string, sight_ids: string[] }[]} one row per day, in the order given
 */
function allocateTripSights({ records, anchor, days, preferences = [], dayRhythm = null, reachKm = 3, excludedIds = [], heldIds = [], catalog = [], catalogClosed = () => false }) {
  const none = days.map(({ date }) => ({ date, sight_ids: [] }));
  if (days.length < FEWEST_DAYS || !Array.isArray(records)) return none;
  const room = days.map(day => roomFor(day, dayRhythm));
  const total = room.reduce((sum, count) => sum + count, 0);
  const sights = total ? knownSights({ records, anchor, days, preferences, reachKm, excludedIds, heldIds, catalog, catalogClosed }).slice(0, total) : [];
  if (!sights.length) return none;

  const fairShare = sights.reduce((sum, sight) => sum + sight.rank, 0) / total;
  const cost = (day, list) => treeKm(list) + BALANCE * (list.reduce((sum, sight) => sum + sight.rank, 0) - fairShare * room[day]) ** 2;
  let plan = days.map(() => []);
  for (const sight of sights) {
    let best = null;
    plan.forEach((list, day) => {
      if (list.length >= room[day] || sight.closed[day]) return;
      const added = cost(day, [...list, sight]) - cost(day, list);
      if (!best || added < best.added - 1e-9) best = { added, day };
    });
    if (best) plan[best.day].push(sight);
  }
  // Then move one sight, or swap two, as long as the trip gets better for it.
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    let best = null;
    const consider = (from, to, left, right) => {
      const gain = cost(from, plan[from]) + cost(to, plan[to]) - cost(from, left) - cost(to, right);
      if (gain > 1e-6 && (!best || gain > best.gain + 1e-9)) best = { gain, from, to, left, right };
    };
    for (let from = 0; from < days.length; from += 1) for (let to = 0; to < days.length; to += 1) {
      if (from === to) continue;
      for (const sight of plan[from]) {
        if (sight.closed[to]) continue;
        const without = plan[from].filter(other => other !== sight);
        if (plan[to].length < room[to]) consider(from, to, without, [...plan[to], sight]);
        if (from < to) for (const other of plan[to]) {
          if (!other.closed[from]) consider(from, to, [...without, other], [...plan[to].filter(entry => entry !== other), sight]);
        }
      }
    }
    if (!best) break;
    plan = plan.map((list, day) => day === best.from ? best.left : day === best.to ? best.right : list);
  }
  return days.map(({ date }, day) => ({ date, sight_ids: plan[day].map(sight => sight.id) }));
}

module.exports = { allocateTripSights };
