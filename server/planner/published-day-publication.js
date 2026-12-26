'use strict';

const { MAX_PLANNER_PREFERENCES } = require('../../shared/planner-intent.mjs');
const { capturePublishedDayPrivacy } = require('./published-day-privacy');
const { projectPublishedDay } = require('./published-day-projection');
const { publicSourceUrlsForRecords } = require('../place-candidates/source-url-evidence');
const { SOURCE_COMPLETION } = require('../place-candidates/background-source');
const { retainLivePublication } = require('./live-completion');
const { liveForSharing } = require('./published-live-rows');
const { provenLiveSourceUrls, liveDestinationRetention } = require('../place-candidates/live-source-destination-evidence');

function livePrivacy(privacy, live) {
  const witnessed = provenLiveSourceUrls(live);
  if (witnessed === null) return null;
  // Complete per-claim validation precedes union with the independent original
  // route authority. The route's URL bag cannot launder a refused contributor:
  // liveForSharing leaves its whole row out of the shared copy.
  const urls = new Set(Set.prototype.values.call(privacy.publicSourceUrls));
  for (const url of witnessed) urls.add(url);
  return { ...privacy, publicSourceUrls: urls };
}

const isPartial = completion => completion?.status === 'partial' || completion?.pending > 0;
// A private completion-bearing initial frame is not a terminal snapshot: no
// JSON metadata was materialized, so nobody could be told what was missing.
const hasPendingSources = records => Boolean(records?.[SOURCE_COMPLETION]);
// A bounded cold answer is final for its reader: the page never asks again. It
// may be shared as it stands, but only while it says itself that places were
// still missing, so the recipient reads the same limit.
function hidesPartialSources(context, published) {
  return context.partialSources && !isPartial(
    published?.agnostic_route_output_experiment?.source_status?.collection?.source_completion);
}

// The one path from an accepted day to a stored copy, for direct, completed
// and upgraded answers alike.
async function storeSharedCopy(context, published, live, isCurrent, store) {
  if (context.pendingSources || hidesPartialSources(context, published)) return null;
  const privacy = livePrivacy(context.privacy, live);
  const share = privacy && liveForSharing({ ...published, live_events: live }, context.intent);
  const bounded = share && retainLivePublication({ ...context, privacy,
    published: { ...published, ...share.changes, ...(live === undefined ? {} : { live_events: share.live }) },
    provenance: liveDestinationRetention(live) });
  const projection = bounded && projectPublishedDay(bounded);
  if (!projection || !isCurrent()) return null;
  const saved = await store.put(projection);
  if (saved?.state !== 'ready') return null;
  const { ref, created_at, expires_at } = saved.snapshot;
  return { version: 1, state: 'ready', ref, created_at, expires_at,
    ...(share.omitted ? { omitted_live_event_count: share.omitted } : {}) };
}

// Owned only by the original HTTP operation, never read from public fields.
function createDayPublication(request, isCurrent) {
  if (request.query?.include_day_snapshot !== '1') return null;
  const privacy = capturePublishedDayPrivacy(request);
  let retained = null;
  let pendingSources = false;
  let partialSources = false;
  const chosenUrls = [];
  return {
    // Pages of events this server read itself and the traveller put in the day.
    vouch(urls) { chosenUrls.push(...urls); },
    observeLoader(loader) {
      if (typeof loader !== 'function') return loader;
      const observed = async (...args) => {
        const records = await loader(...args);
        // Observe the original frame before exclusions drop private symbols.
        pendingSources ||= hasPendingSources(records);
        partialSources ||= isPartial(records?.loader_metadata?.source_completion);
        return records;
      };
      if (typeof loader.enrichSelected === 'function') {
        observed.enrichSelected = (...args) => loader.enrichSelected(...args);
      }
      return observed;
    },
    retain(snapshot, intent) {
      // A failed frame must never leave an earlier publication context usable.
      retained = null;
      try {
        if (!Array.isArray(intent.preferences)) return;
        const preferences = [...new Set(intent.preferences)];
        // Foreign JSON elements are not portable intent, even if the ordinary
        // composer can ignore them. Refuse sharing rather than cloning them.
        if (preferences.length > MAX_PLANNER_PREFERENCES || preferences.some(value => typeof value !== 'string')) return;
        // Collect producer witnesses before retainComposition/JSON destroys identity.
        retained = { intent: structuredClone({ ...intent, preferences, dateIso: snapshot.date }),
          pendingSources: pendingSources || hasPendingSources(snapshot.records),
          partialSources: partialSources || isPartial(snapshot.records?.loader_metadata?.source_completion),
          privacy: { ...privacy, publicSourceUrls: new Set([...publicSourceUrlsForRecords(snapshot.records), ...chosenUrls]) } };
      } catch (_) {
        // Optional sharing may fail closed without throwing through composition.
        retained = null;
      }
    },
    liveContext(published, language) {
      // A distinct immutable answer: the original accepted route plus exactly
      // its terminal Live sidecar. Never retain a bearer or an older ref. The
      // private native Set is deliberately NOT sent through JSON cloning.
      try {
        const context = retained && retainLivePublication({ ...retained, published, language });
        if (!context) return null;
        // Strip transient fields only after the bounded copy, never with an
        // unbounded rest/spread of the original response before admission.
        delete context.published.live_completion;
        delete context.published.day_snapshot;
        return context;
      } catch (_) { return null; }
    },
    async publish(published, language, store) {
      const experiment = published.agnostic_route_output_experiment;
      if (!(experiment?.promotion?.promote === true || experiment?.manual_edit_published === true)) return;
      const unavailable = () => { if (isCurrent()) published.day_snapshot = { version: 1, state: 'unavailable' }; };
      try {
        // This slice owns terminal direct/cold bodies, never deferred Live or
        // completion-bearing publications. Upgrade trials use the pure builder.
        if (!retained || published.live_events?.pending === true ||
            Object.hasOwn(published, 'live_completion') ||
            published.live_events?.acquisition?.source_health?.status === 'pending' ||
            published.live_events?.acquisition?.source_health?.result === 'pending') { unavailable(); return; }
        const snapshot = await storeSharedCopy({ ...retained, language }, published, published.live_events, isCurrent, store);
        if (!isCurrent()) return;
        if (snapshot) published.day_snapshot = snapshot; else unavailable();
      } catch (_) { unavailable(); }
    },
  };
}
async function publishTerminalDay(context, liveEvents, isCurrent, store) {
  const unavailable = { version: 1, state: 'unavailable' };
  try {
    if (!context || liveEvents.pending === true ||
        liveEvents.acquisition?.source_health?.status === 'pending' ||
        liveEvents.acquisition?.source_health?.result === 'pending') return unavailable;
    const snapshot = await storeSharedCopy(context, context.published, liveEvents, isCurrent, store);
    return snapshot && isCurrent() ? snapshot : unavailable;
  } catch (_) { return unavailable; }
}
module.exports = { createDayPublication, publishTerminalDay };
