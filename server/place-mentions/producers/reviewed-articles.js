'use strict';

// The #687 reviewed article corpus as one mention producer. Its relations are
// minted at candidate time against the exact catalog source identity
// (server/place-candidates/venue-mentions.js) and travel on the stop as
// provenance.venue_mentions; here they are re-checked against the stop and
// mapped onto the generic SourceMention shape. Nothing new is admitted: a row
// exists only where the reviewed corpus already binds this physical venue.

const { venueMentionsMatchPlace } = require('../../place-candidates/venue-mentions');

const producer = Object.freeze({
  id: 'reviewed-articles',
  mentionsForStop(stop) {
    const rows = stop?.provenance?.venue_mentions;
    if (!Array.isArray(rows) || !rows.length || !venueMentionsMatchPlace(stop, rows)) return [];
    return rows.map(row => ({
      publisher_id: row.publisher_id,
      publisher: row.publisher,
      kind: 'editorial',
      title: row.article_title,
      url: row.article_url,
      lang: null,
      // Rights to the article are unknown: Parranda links to it and quotes nothing.
      license: null,
      attribution: null,
      published_on: row.published_on,
      updated_on: row.updated_on,
      checked_on: row.verified_at.slice(0, 10),
      independence: row.independence,
      sponsorship: row.sponsorship,
      via: 'source_identity',
    }));
  },
});

module.exports = producer;
