'use strict';

// Wikipedia as a mention producer: an encyclopedia article written by editors
// about this exact place. Reads the place-media record of the stop's
// gate-verified Wikidata id (docs/PLACE_MEDIA.md); an article counts only when
// that record holds a checked excerpt from the QID's own article (not a
// disambiguation page). Wikidata itself is a registry and is never a mention.

const { gateEntityForStop } = require('../../place-media/entity-gate');

const QID = /^Q[1-9]\d{0,11}$/;

function articleUrl(lang, title) {
  const path = encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':')
    .replace(/%2C/g, ',').replace(/%28/g, '(').replace(/%29/g, ')');
  return `https://${lang}.wikipedia.org/wiki/${path}`;
}

/** The place-media record of the stop's QID, only when the entity gate still accepts it. */
function verifiedRecord(stop, placeMedia) {
  const qid = stop?.wikidata_id;
  if (!QID.test(qid || '') || !placeMedia || typeof placeMedia.peek !== 'function') return null;
  const record = placeMedia.peek(qid);
  return record && record.qid === qid && gateEntityForStop(stop, record).ok ? record : null;
}

const producer = Object.freeze({
  id: 'wikipedia',
  verifiedRecord,
  articleUrl,
  mentionsForStop(stop, { lang, placeMedia } = {}) {
    const record = verifiedRecord(stop, placeMedia);
    if (!record) return [];
    const order = lang === 'sv' ? ['sv', 'en'] : ['en', 'sv'];
    const pick = order.map(code => record.about?.[code]).find(excerpt => excerpt && typeof excerpt.title === 'string' && excerpt.title.trim());
    if (!pick || !['sv', 'en'].includes(pick.lang)) return [];
    return [{
      publisher_id: 'wikipedia',
      publisher: 'Wikipedia',
      kind: 'encyclopedia',
      title: pick.title,
      url: articleUrl(pick.lang, pick.title),
      lang: pick.lang,
      license: 'CC-BY-SA-4.0',
      attribution: 'Wikipedia contributors',
      published_on: null,
      updated_on: null,
      checked_on: record.checked_on,
      independence: 'unknown',
      sponsorship: 'unknown',
      via: 'qid',
    }];
  },
});

module.exports = producer;
