import assert from 'node:assert/strict';
import test from 'node:test';
import { liveRejectedSentence, liveOmittedSentence } from '../src/lib/live-empty-copy.mjs';
const events = rows => ({ acquisition: { rejection_summary: rows, source_health: { rejected_event_count: rows.reduce((n,r) => n+r.count,0) } } });
for (const lang of ['en','sv']) test(`rejected-empty copy uses only complete observed categories in ${lang}`, () => {
  assert.match(liveRejectedSentence(events([{reason:'outside_anchor_radius',count:7}]),lang),lang==='en' ? /outside the selected area/ : /utanför det valda området/);
  assert.match(liveRejectedSentence(events([{reason:'missing_event_coordinates',count:7}]),lang),lang==='en' ? /confirm their locations/ : /bekräfta var/);
  const mixed=events([{reason:'outside_anchor_radius',count:7},{reason:'unknown_reason',count:1}]);
  assert.match(liveRejectedSentence(mixed,lang),lang==='en' ? /met the checks/ : /klarade kontrollerna/);
  const mismatch=events([{reason:'outside_anchor_radius',count:7}]); mismatch.acquisition.source_health.rejected_event_count=14;
  assert.match(liveRejectedSentence(mismatch,lang),lang==='en' ? /met the checks/ : /klarade kontrollerna/);
  assert.doesNotMatch(liveRejectedSentence(null,lang),/unreliable|opålitlig/);
});

test('a shared day says how many events it was sent without, and a whole list says nothing',()=>{
  assert.match(liveOmittedSentence({omitted_event_count:1},'en'),/^1 event was left out .* its link /);
  assert.match(liveOmittedSentence({omitted_event_count:3},'en'),/^3 events were left out .* their links /);
  assert.match(liveOmittedSentence({omitted_event_count:1},'sv'),/^1 evenemang följde inte med .* dess länk /);
  assert.match(liveOmittedSentence({omitted_event_count:3},'sv'),/^3 evenemang följde inte med .* deras länkar /);
  for(const events of [null,{},{omitted_event_count:0},{omitted_event_count:'2'}]) assert.equal(liveOmittedSentence(events,'en'),null);
});
