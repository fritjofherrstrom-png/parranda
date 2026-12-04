'use strict';

// Wikivoyage as a mention producer: a See/Do/Buy/Eat/Drink listing that a
// travel-guide editor wrote into an article. Reads the offline listing store
// (server/place-mentions/wikivoyage-store.js); no request reaches Wikivoyage.
// Global by construction: every article of the dump, no city special-casing.

const { bindToStop, distanceMetres } = require('../identity');
const { stopMediaQid } = require('../../place-media/entity-gate');
const { verifiedRecord } = require('./wikipedia');

const LOCAL_RADIUS_M = 3000;

const producer = Object.freeze({
  id: 'wikivoyage',
  mentionsForStop(stop, { placeMedia, wikivoyage } = {}) {
    if (!wikivoyage) return [];
    const verifiedQid = verifiedRecord(stop, placeMedia)?.qid || null;
    const knownQid = stopMediaQid(stop);
    const listings = [...wikivoyage.listingsNear(stop.lat, stop.lng), ...(verifiedQid ? wikivoyage.listingsForQid(verifiedQid) : [])];
    const bound = [];
    for (const listing of listings) {
      const via = bindToStop(stop, { names: [listing.name, ...listing.alt], lat: listing.lat, lng: listing.lng,
        qid: listing.qid, address: listing.address }, { verifiedQid, knownQid });
      if (via) bound.push({ listing, via });
    }
    if (!bound.length) return [];
    // One publisher, one row. Prefer an identity bound by Wikidata id, then the
    // article that lists the most places around this stop (the guide to this
    // place, not a topical article that also mentions it), then the title.
    const local = new Map();
    for (const listing of listings) {
      if (listing.lat !== null && distanceMetres(stop, listing) <= LOCAL_RADIUS_M) {
        local.set(listing.article, (local.get(listing.article) || 0) + 1);
      }
    }
    bound.sort((a, b) => (a.via === 'qid' ? 0 : 1) - (b.via === 'qid' ? 0 : 1) ||
      (local.get(b.listing.article) || 0) - (local.get(a.listing.article) || 0) ||
      (a.listing.article < b.listing.article ? -1 : a.listing.article > b.listing.article ? 1 : 0));
    const { listing, via } = bound[0];
    const updated = listing.lastedit && listing.lastedit <= wikivoyage.dumpDate ? listing.lastedit : null;
    return [{
      publisher_id: 'wikivoyage',
      publisher: 'Wikivoyage',
      kind: 'travel_guide',
      title: listing.article,
      url: wikivoyage.articleUrl(listing.article),
      lang: wikivoyage.lang,
      license: 'CC-BY-SA-4.0',
      attribution: 'Wikivoyage contributors',
      published_on: null,
      updated_on: updated,
      checked_on: wikivoyage.dumpDate,
      independence: 'unknown',
      sponsorship: 'unknown',
      via,
    }];
  },
});

module.exports = producer;
