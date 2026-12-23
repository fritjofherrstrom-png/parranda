'use strict';
require('./helpers/no-live-network');
const test = require('node:test');
const assert = require('node:assert/strict');
const { liveForSharing } = require('../server/planner/published-live-rows');

// No collector witnessed this row, so its link may not leave with a shared day.
const row = { id: 'julbord', live_occurrence_id: 'live:2026-12-24:abc', source_provider_id: 'calendar',
  source_url: 'https://opera.example/julbord?ticket=1', title: 'Julbord' };
const day = (tip = {}, stops = [{ id: 'museum' }]) => ({
  days: [{ primary_route: { main_stops: stops } }],
  place_structure: { area_count: 1, district_day: { areas: [{ label: 'Skeppsholmen' }],
    evening_event: { id: row.id, live_occurrence_id: row.live_occurrence_id, source_url: row.source_url, title: row.title, ...tip } } },
  live_events: { tonight: [row], this_week: [] },
});

test('an evening tip without a proven link is left out, and the day itself is still shared', () => {
  const sender = day(), before = structuredClone(sender);
  const share = liveForSharing(sender, {});
  assert.equal(share.omitted, 1);
  assert.equal(share.changes.place_structure.district_day.evening_event, null);
  assert.deepEqual(share.changes.place_structure.district_day.areas, sender.place_structure.district_day.areas);
  assert.deepEqual(share.live.tonight, []);
  assert.ok(!JSON.stringify([share.changes.place_structure, share.live]).includes('opera.example'));
  assert.deepEqual(sender, before, 'the sender keeps the tip');
});

test('a day that rests on the unproven event is not shared without it', () => {
  assert.equal(liveForSharing(day({ woven_into_route: true }), {}), null);
  assert.equal(liveForSharing(day({ explicit_live_choice: true }), {}), null);
  assert.equal(liveForSharing(day({}, [{ id: 'x', event_id: row.id }]), {}), null);
  assert.equal(liveForSharing(day(), { liveEventChoices: [{ occurrence_id: row.live_occurrence_id, action: 'keep' }] }), null);
});

test('another evening tip stays when only a different event is left out', () => {
  const sender = day({ id: 'other', live_occurrence_id: 'live:2026-12-24:other' });
  assert.deepEqual(liveForSharing(sender, {}).changes, {});
});
