'use strict';

const { unprovenLiveRows } = require('../place-candidates/live-source-destination-evidence');

const BUCKETS = ['tonight', 'this_week'];
const list = value => Array.isArray(value) ? value : [];

function rowIds(row, ids = new Set()) {
  for (const id of [row?.id, row?.live_occurrence_id]) if (id) ids.add(id);
  for (const child of list(row?.occurrences)) rowIds(child, ids);
  return ids;
}
// The evening tip beside the day. It is a tip until it is a stop or the visitor's own choice.
const eveningTip = published => published?.place_structure?.district_day?.evening_event || null;
// What the day itself rests on: its stops and the visitor's own Live choices.
function usedIds(published, intent) {
  const used = new Set();
  const evening = eveningTip(published);
  for (const day of list(published?.days)) for (const stop of list(day?.primary_route?.main_stops)) {
    for (const id of [stop?.event_id, stop?.live_occurrence_id]) if (id) used.add(id);
  }
  if (evening?.woven_into_route === true || evening?.explicit_live_choice === true)
    for (const id of [evening.id, evening.live_occurrence_id]) if (id) used.add(id);
  for (const choice of list(intent?.liveEventChoices)) if (choice?.occurrence_id) used.add(choice.occurrence_id);
  return used;
}

/**
 * The Live list a shared copy may carry. Rows without an original source
 * witness are left out and counted, never repaired. Null refuses the share:
 * the list cannot be trusted, or the day rests on a row that would be missing.
 * `changes` is what else the copy leaves out: the evening tip, when that tip is
 * one of the rows left out.
 * The caller's own answer is never changed.
 */
function liveForSharing(published, intent) {
  const live = published?.live_events;
  const unproven = unprovenLiveRows(live);
  if (!unproven) return null;
  if (!unproven.size) return { live, changes: {}, omitted: 0 };
  const used = usedIds(published, intent), events = new Set();
  const tip = eveningTip(published);
  let dropTip = false;
  for (const row of unproven) {
    const ids = rowIds(row);
    if ([...ids].some(id => used.has(id))) return null;
    dropTip ||= Boolean(tip) && [tip.id, tip.live_occurrence_id].some(id => ids.has(id));
    // One event can be listed both for the day and for the week.
    events.add(JSON.stringify([row?.source_provider_id ?? null, row?.id ?? null]));
  }
  const keep = rows => list(rows).filter(row => !unproven.has(row));
  const shared = { ...live };
  for (const key of BUCKETS) shared[key] = keep(live[key]);
  if (live.browse) {
    shared.browse = { ...live.browse };
    for (const key of BUCKETS) {
      const bucket = live.browse[key];
      if (!bucket) continue;
      const more = keep(bucket.more);
      // Ranked rows that are not shown stay counted as exactly that.
      const omitted = list(live[key]).length - shared[key].length + list(bucket.more).length - more.length;
      shared.browse[key] = { ...bucket, highlight_count: shared[key].length, more_count: more.length,
        hidden_count: bucket.hidden_count + omitted, more };
    }
  }
  const health = live.acquisition?.source_health;
  if (health) shared.acquisition = { ...live.acquisition, source_health: { ...health,
    surfaced_event_count: shared.tonight.length + shared.this_week.length } };
  shared.omitted_event_count = events.size;
  const structure = published?.place_structure;
  return { live: shared, omitted: events.size, changes: dropTip ? { place_structure: { ...structure,
    district_day: { ...structure.district_day, evening_event: null } } } : {} };
}

module.exports = { liveForSharing };
