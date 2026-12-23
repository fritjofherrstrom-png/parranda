'use strict';
// The pause protects a shared public service between searches. The English page
// completes the search the reader is already waiting for, and the pause it
// skipped is added before the next search: Photon refuses bursts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaceSuggestions } = require('../server/place-candidates/place-suggestions');
const { captures } = require('./fixtures/photon-exonyms-20261101.json');

test('the English page follows its own query at once; the next search waits for both', async t => {
  let time = 1000;
  t.mock.method(performance, 'now', () => time);
  const events = [];
  const suggest = createPlaceSuggestions({
    minIntervalMs: 750, timeoutMs: 5000,
    sleep: async ms => { events.push(['wait', ms]); time += ms; },
    fetcher: async url => {
      const params = new URL(url).searchParams, query = params.get('q'), language = params.get('lang');
      events.push([query, language, time]);
      time += 100;
      return { ok: true, json: async () => captures[query][language || 'default'] };
    },
  });
  await Promise.all([suggest('Kyoto'), suggest('Athens')]);
  assert.deepEqual(events, [
    ['Kyoto', null, 1000], ['Kyoto', 'en', 1100],
    ['wait', 1300], ['Athens', null, 2500], ['Athens', 'en', 2600],
  ]);
});
