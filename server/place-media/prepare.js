'use strict';

// Starts reading photos and texts before a day needs them (docs/PLACE_MEDIA.md,
// "Head start"). Fire and forget: it returns nothing, decides nothing and never
// delays or fails a day. What is shown is still decided by hydrate.js.

const { getPlaceMedia } = require('./index');
const { stopMediaQid } = require('./entity-gate');

// The sights are sorted best known first; a day holds far fewer than this.
const MAX_SIGHTS = 16;

const QID_URL = /^https:\/\/www\.wikidata\.org\/wiki\/(Q[1-9]\d{0,11})$/;
function sightQid(row) {
  for (const source of row?.sources || []) {
    const match = QID_URL.exec(source?.url || '');
    if (match) return match[1];
  }
  return null;
}

function start(qids) {
  const service = qids.length ? getPlaceMedia() : null;
  if (service) Promise.resolve().then(() => service.ensure(qids)).catch(() => {});
}

const prepareSightMedia = rows => start([...new Set((rows || []).map(sightQid).filter(Boolean))].slice(0, MAX_SIGHTS));
const prepareStopMedia = stops => start([...new Set((stops || []).map(stopMediaQid).filter(Boolean))]);

module.exports = { prepareSightMedia, prepareStopMedia };
