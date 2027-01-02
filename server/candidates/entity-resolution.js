/**
 * Candidate Intelligence Spine — Entity Safety / Dedupe v1 (#238).
 *
 * Once the open-data loader can return external records, the same real-world
 * place can arrive twice: once curated (citypack) and once external (OSM /
 * Wikidata). They must not compete as two separate moves.
 *
 * This module resolves IDENTITY (not ranking — #235 already owns comparable-fit
 * priority). It runs on the collected candidate set BEFORE gates/fit, and:
 *
 *   - merges a confidently-matching external record INTO its curated twin: the
 *     curated candidate stays canonical and user-facing, and ABSORBS the
 *     external's evidence + attribution. External corroboration makes curated
 *     knowledge stronger, it does not fight it.
 *   - suppresses the external duplicate from the candidate set (recorded for
 *     inspect, attribution preserved on the canonical candidate).
 *   - dedupes external-vs-external the same way (keeps the stronger record).
 *   - NEVER merges curated-vs-curated (both are trusted truth).
 *   - keeps candidates SEPARATE whenever identity is uncertain — a false merge
 *     (hiding a real option, misattributing evidence) is worse than a false
 *     separate. Generic names and multi-match ambiguity stay separate.
 *
 * Matching is conservative and requires CORROBORATING signals (geo AND name,
 * or a hard shared id) — never geo alone or name alone.
 *
 * Pure / side-effect free. Returns a new candidate list; inputs are not mutated.
 */

const { deriveEvidenceFromPlaceCandidate } = require("./evidence");
const { normalizeSourceNameAliases } = require("../place-candidates/source-name-aliases");
const { normalizeOpeningHours } = require("../place-candidates/opening-hours");
const { normalizeSourceWebsite } = require("../lib/source-website");
const { normalizeSignificance } = require("../place-candidates/place-significance");
const { normalizeTable } = require("../place-candidates/table-character");
const { normalizeVisitFacts, mergeVisitFacts } = require("../place-candidates/visit-facts");
const { evaluateOperationalViability } = require("../place-candidates/operational-viability");
const { normalizePlaceDetails, normalizeSourcePriceLevel, sourcePlaceDetails } = require("../place-candidates/place-details");

// Thresholds — intentionally tight. Tune up (looser) only with evidence.
const GEO_MERGE_M = 75; // close enough to be the same place, with a name match
const GEO_TIGHT_M = 30; // very close: exact normalized name is enough
const GEO_HARD_ID_M = 500; // sanity bound when a shared wikidata id is present
const NAME_SIM_MIN = 0.6; // max(token Jaccard, distinctive-token Jaccard)
const COORD_CONFLICT_M = 100; // curated vs external coords farther apart than this
// are flagged as a conflict (kept curated, never silently overwritten)

// Tokens stripped before computing "distinctive" name overlap: articles +
// generic category nouns across the languages Parranda touches. A name with no
// distinctive token left (e.g. "The Bar", "Cafe") is treated as generic and
// will not merge on geo+name alone.
const NAME_ARTICLES = new Set([
  "the", "a", "an", "la", "le", "il", "lo", "gli", "los", "las", "el", "der",
  "die", "das", "den", "det", "en", "ett", "of", "de", "di", "da", "del", "dei",
]);
const GENERIC_NAME_TOKENS = new Set([
  ...NAME_ARTICLES,
  // category nouns
  "bar", "pub", "cafe", "caffe", "kafe", "cafeteria", "restaurant", "ristorante",
  "trattoria", "osteria", "pizzeria", "pizza", "bakery", "forno", "museo",
  "museum", "gallery", "galleria", "market", "mercato", "mercat", "marknad",
  "shop", "store", "butik", "boutique", "viewpoint", "mirador", "belvedere",
  "terrazza", "park", "parco", "parc", "garden", "giardino", "jardin", "beach",
  "playa", "spiaggia", "strand", "lido", "church", "chiesa", "iglesia",
  "basilica", "hotel", "hostal",
]);

// Coarse category buckets. Two candidates may only merge when their buckets are
// compatible (equal, or either unknown). Prevents a co-located restaurant and
// viewpoint with similar names from merging.
const CATEGORY_BUCKETS = {
  viewpoint: "scenic", "rooftop-bar": "scenic", promenade: "scenic", park: "scenic",
  garden: "scenic", bridge: "scenic", castle: "scenic", landmark: "scenic", "historic-site": "scenic",
  restaurant: "food", pizza: "food", "street-food": "food", bakery: "food",
  trattoria: "food", cafe: "food", "café": "food",
  bar: "bars", "wine-bar": "bars", "cocktail-bar": "bars",
  market: "market", event_market: "market", "night-market": "market",
  museum: "culture", church: "culture", gallery: "culture", library: "culture",
  beach: "swimming",
  shop: "shopping", "vintage-shop": "shopping",
};

// A square, a fountain or a temple has no bucket above. It may be one place with
// a museum or a castle of its name, never with the café named after it: that
// would hand the café the fame of the sight ("Caffè Fonte Gaia", Siena).
const STANDING_SIGHTS = new Set(["temple", "mosque", "synagogue", "palace", "theatre", "town-hall", "tower", "monument",
  "fountain", "square", "lighthouse", "cemetery"]);
const TRADES = new Set(["food", "bars", "shopping"]);
const bucketOf = candidate => CATEGORY_BUCKETS[String(candidate.type || "").toLowerCase()] || null;
const isSightAndTrade = (a, b) => STANDING_SIGHTS.has(String(a.type || "").toLowerCase()) && TRADES.has(bucketOf(b));

function resolveCandidateIdentity(candidates, { now = null } = {}) {
  const input = Array.isArray(candidates) ? candidates : [];
  // Curated first so externals merge INTO curated, deterministically.
  const ordered = [...input].sort((a, b) => curatedRank(b) - curatedRank(a));
  const wikidataCache = createWikidataCache();

  // Check the complete input, not just the already-seen prefix: a name/geo
  // match must not choose between two incompatible explicit place identities.
  const ambiguityOf = (candidate) => {
    const absorbedIds = new Set([candidate.id,
      ...(Array.isArray(candidate.merged_from) ? candidate.merged_from : []).map((record) => record.id)]);
    const matches = ordered.filter((other) => !absorbedIds.has(other.id) && mayMatch(candidate, other, wikidataCache))
      .map((other) => ({ other, verdict: matchIdentity(candidate, other) }))
      .filter(({ verdict }) => verdict.same);
    const entities = new Set(matches.map(({ other }) => wikidataIdOf(other)).filter(Boolean));
    const addresses = !sourceAddressKey(candidate.source_address)
      ? new Set(matches.map(({ other }) => sourceAddressKey(other.source_address)).filter(Boolean))
      : new Set();
    return {
      aliases: matches.length > 1 && matches.some(({ verdict }) =>
        verdict.confidence === "source_alias_store_identity") ? matches.length : 0,
      entities: entities.size > 1 ? entities.size : 0,
      sites: addresses.size > 1 ? addresses.size : 0,
    };
  };
  const ambiguousAliases = new Map();
  const conflictingEntities = new Map();
  const ambiguousSites = new Map();
  for (const candidate of ordered) {
    const ambiguity = ambiguityOf(candidate);
    if (ambiguity.aliases) ambiguousAliases.set(candidate, ambiguity.aliases);
    if (ambiguity.entities) conflictingEntities.set(candidate, ambiguity.entities);
    if (ambiguity.sites) ambiguousSites.set(candidate, ambiguity.sites);
  }

  const survivors = [];
  const merges = [];
  let ambiguousKept = 0;

  for (const candidate of ordered) {
    const entityAmbiguous = conflictingEntities.has(candidate);
    const siteAmbiguous = ambiguousSites.has(candidate);
    if (ambiguousAliases.has(candidate)) {
      survivors.push({ candidate, aliasAmbiguous: true, entityAmbiguous, siteAmbiguous });
      ambiguousKept += 1;
      merges.push({ duplicate_id: candidate.id, into_id: null,
        decision: "kept_separate_ambiguous", reason: "source_alias_matched_multiple",
        match_count: ambiguousAliases.get(candidate) });
      continue;
    }
    if (entityAmbiguous) {
      ambiguousKept += 1;
      merges.push({ duplicate_id: candidate.id, into_id: null,
        decision: "kept_separate_ambiguous", reason: "matched_conflicting_entities",
        match_count: conflictingEntities.get(candidate) });
    }
    if (siteAmbiguous) {
      if (!entityAmbiguous) ambiguousKept += 1;
      merges.push({ duplicate_id: candidate.id, into_id: null,
        decision: "kept_separate_ambiguous", reason: "matched_conflicting_visit_addresses",
        match_count: ambiguousSites.get(candidate) });
    }
    const matchIndexes = [];
    for (let i = 0; i < survivors.length; i += 1) {
      // Only a pair that could be the same place reaches the full check; a
      // pair that cannot is "not same" in every branch below.
      if (!mayMatch(survivors[i].candidate, candidate, wikidataCache)) continue;
      const verdict = matchIdentity(survivors[i].candidate, candidate);
      // A shared institution/entity row without its own visit address cannot
      // lend evidence to one of several distinct sites, or bridge them through
      // a canonical row that happens to be processed first.
      if ((siteAmbiguous && sourceAddressKey(survivors[i].candidate.source_address)) ||
          (survivors[i].siteAmbiguous && sourceAddressKey(candidate.source_address))) continue;
      if (verdict.confidence === "source_alias_store_identity" &&
          survivors[i].aliasAmbiguous) continue;
      // Unknown-name twins may still dedupe. They cannot transfer evidence to
      // one known entity until an authoritative shared ID resolves the choice.
      if (verdict.confidence !== "hard_wikidata" &&
          ((entityAmbiguous && wikidataIdOf(survivors[i].candidate)) ||
           (survivors[i].entityAmbiguous && wikidataIdOf(candidate)))) continue;
      if (verdict.same) matchIndexes.push({ i, verdict });
    }

    if (matchIndexes.length === 0) {
      survivors.push({ candidate, entityAmbiguous, siteAmbiguous });
      continue;
    }

    if (matchIndexes.length > 1) {
      // Matches more than one existing place → ambiguous. Keep separate rather
      // than guess which one it belongs to.
      survivors.push({ candidate, entityAmbiguous, siteAmbiguous });
      ambiguousKept += 1;
      merges.push({
        duplicate_id: candidate.id,
        into_id: null,
        decision: "kept_separate_ambiguous",
        reason: "matched_multiple",
        match_count: matchIndexes.length,
      });
      continue;
    }

    const { i, verdict } = matchIndexes[0];
    const existing = survivors[i].candidate;
    const canonical = chooseCanonical(existing, candidate);
    const duplicate = canonical === existing ? candidate : existing;
    // Track the original subtype claims through a merge chain. The canonical
    // source's family can differ from the family that supplied a filled detail.
    const museumKinds = [...(survivors[i].museumKinds || museumKindClaims(existing)), ...museumKindClaims(candidate)];
    const fields = reconcileFields(canonical, duplicate, museumKindIsDisputed(museumKinds));
    // Ambiguity belongs to the survivor, not its replaceable canonical object.
    survivors[i] = { ...survivors[i],
      entityAmbiguous: survivors[i].entityAmbiguous || entityAmbiguous,
      siteAmbiguous: survivors[i].siteAmbiguous || siteAmbiguous,
      museumKinds,
      candidate: mergeInto(canonical, duplicate, fields, { now }) };
    // Reconciliation can unlock aliases (notably by filling coordinates). Check
    // the full original universe again, excluding the identity already absorbed.
    // Once blocked, aliases stay blocked even through later canonical switches.
    const ambiguity = ambiguityOf(survivors[i].candidate);
    if (ambiguity.sites) survivors[i].siteAmbiguous = true;
    if (!survivors[i].aliasAmbiguous) {
      if (ambiguity.entities) survivors[i].entityAmbiguous = true;
      const count = ambiguity.aliases;
      if (count) {
        survivors[i].aliasAmbiguous = true;
        ambiguousKept += 1;
        merges.push({ duplicate_id: survivors[i].candidate.id, into_id: null,
          decision: "kept_separate_ambiguous", reason: "source_alias_matched_multiple",
          match_count: count });
      }
    }
    merges.push({
      duplicate_id: duplicate.id,
      duplicate_origin: originOf(duplicate),
      into_id: canonical.id,
      into_origin: originOf(canonical),
      decision: "merged",
      confidence: verdict.confidence,
      signals: verdict.signals,
      reconciled_fields: fields.reconciliation.filled,
      conflicts: fields.reconciliation.conflicts,
    });
  }

  const mergedRecords = merges.filter((m) => m.decision === "merged");
  return {
    candidates: survivors.map((s) => s.candidate),
    merges,
    summary: {
      input_count: input.length,
      output_count: survivors.length,
      merged_count: mergedRecords.length,
      ambiguous_kept_separate: ambiguousKept,
      reconciled_count: mergedRecords.filter((m) => m.reconciled_fields.length > 0).length,
      conflict_count: mergedRecords.filter((m) => m.conflicts.length > 0).length,
    },
  };
}

/**
 * Decide whether two candidates are the same real-world place.
 * @returns {{ same: boolean, confidence: string|null, signals: object, reason: string }}
 */
function matchIdentity(a, b) {
  // Never collapse two curated truths.
  if (a.city_pack_owned === true && b.city_pack_owned === true) {
    return no("both_curated");
  }

  if (isSightAndTrade(a, b) || isSightAndTrade(b, a)) return no("sight_and_trade");

  const wa = wikidataIdOf(a);
  const wb = wikidataIdOf(b);
  const dist = distanceM(a, b);

  // Entity ids may describe an institution with several visitable branches.
  // Two different complete source-owned addresses override that hard-id hint;
  // neither shared branding nor proximity makes them the same physical stop.
  const addressA = sourceAddressKey(a.source_address);
  const addressB = sourceAddressKey(b.source_address);
  if (addressA && addressB && addressA !== addressB) return no("conflicting_visit_addresses");

  // With no conflicting site addresses, retain the bounded shared-id match.
  if (wa && wb && wa === wb) {
    if (dist === null || dist <= GEO_HARD_ID_M) {
      return yes("hard_wikidata", { wikidata: wa, distance_m: round(dist) });
    }
    return no("wikidata_match_but_geo_far");
  }
  if (wa && wb && wa !== wb) return no("conflicting_wikidata_ids");

  // Category compatibility gate.
  const bucketA = bucketOf(a);
  const bucketB = bucketOf(b);
  if (bucketA && bucketB && bucketA !== bucketB) {
    return no("category_mismatch", { bucket_a: bucketA, bucket_b: bucketB });
  }

  // Geo is required — without coordinates on both sides we cannot confirm
  // identity, so we keep them separate.
  if (dist === null) return no("no_coordinates_to_confirm");

  // A current source-owned alternative name may identify the same storefront.
  // Never infer aliases by removing branch words, prefix matching or a city list.
  // Even an exact website (including a chain root) needs an independent full
  // street/house-number match. Unknown categories and co-location are not enough.
  if (dist <= GEO_TIGHT_M && bucketA && bucketA === bucketB &&
      distinctiveTokens(a.label).size > 0 && distinctiveTokens(b.label).size > 0 &&
      explicitSourceAliasMatches(a, b) && sameStoreWebsiteAndAddress(a, b)) {
    const hoursA = normalizeOpeningHours(a.opening_hours);
    const hoursB = normalizeOpeningHours(b.opening_hours);
    if (hoursA && hoursB && hoursA !== hoursB) return no("source_alias_conflicting_hours");
    return yes("source_alias_store_identity", {
      distance_m: round(dist), source_name_alias: true, website: true, source_address: true,
    });
  }

  const distinctA = distinctiveTokens(a.label);
  const distinctB = distinctiveTokens(b.label);

  // Generic-name guard: if either name has no distinctive token left (e.g.
  // "Cafe", "The Bar"), geo + name is NOT enough — a piazza can hold several
  // adjacent generic-named places. Such candidates merge ONLY via a hard shared
  // id (handled above), otherwise they stay separate.
  if (distinctA.size === 0 || distinctB.size === 0) {
    return no("generic_name_no_distinctive_token", { distance_m: round(dist) });
  }

  const sim = nameSimilarity(a.label, b.label);
  const distinctiveOverlap = intersectionSize(distinctA, distinctB);

  // Extra distinctive words can identify a neighbouring branch or annex.
  // Category-word aliases remain useful, but partial overlap must not transfer
  // official corroboration between two different venues.
  if (distinctiveOverlap !== distinctA.size || distinctiveOverlap !== distinctB.size) {
    return no("distinctive_name_conflict", { distance_m: round(dist), name_similarity: round2(sim) });
  }

  // Literal conjunctions can be names, but cannot erase conflicting short
  // words or stand in for two different generic category phrases.
  if ([...distinctA].every(token => CONNECTOR_TOKENS.has(token))) {
    const wordsA = connectorOnlyNameContext(a.label);
    const wordsB = connectorOnlyNameContext(b.label);
    if (wordsA.size !== wordsB.size || intersectionSize(wordsA, wordsB) !== wordsA.size) {
      return no("connector_only_name_conflict", { distance_m: round(dist), name_similarity: round2(sim) });
    }
  }

  if (dist <= GEO_MERGE_M && sim >= NAME_SIM_MIN && distinctiveOverlap >= 1) {
    return yes("geo_name", { distance_m: round(dist), name_similarity: round2(sim), distinctive_overlap: distinctiveOverlap });
  }
  if (dist <= GEO_TIGHT_M && normalizeName(a.label) === normalizeName(b.label)) {
    return yes("tight_exact", { distance_m: round(dist) });
  }

  return no("below_thresholds", { distance_m: round(dist), name_similarity: round2(sim), distinctive_overlap: distinctiveOverlap });
}

/**
 * A cheap NECESSARY condition for matchIdentity(a, b).same, so hot loops can
 * skip pairs that cannot be one place without running the name analysis.
 * matchIdentity says "same" only as: hard_wikidata (same Q-id, distance
 * unknown or <= GEO_HARD_ID_M), source_alias_store_identity / tight_exact
 * (<= GEO_TIGHT_M) or geo_name (<= GEO_MERGE_M). So within GEO_MERGE_M every
 * outcome stays possible; beyond it only a shared Wikidata id within
 * GEO_HARD_ID_M (or with a side missing coordinates) can match. It never
 * decides "same" itself: a true result still goes through matchIdentity.
 * Keep it in step with every `return yes(` in matchIdentity.
 */
function mayMatch(a, b, wikidataCache = null) {
  // matchIdentity's first answer, before it reads anything else: two curated
  // truths never collapse. Checking it here first also keeps the prefilter
  // from reading fields (evidence, ids) matchIdentity never reads for them.
  if (a?.city_pack_owned === true && b?.city_pack_owned === true) return false;
  const dist = distanceM(a, b);
  if (dist !== null && dist <= GEO_MERGE_M) return true;
  if (dist !== null && dist > GEO_HARD_ID_M) return false;
  const wa = wikidataIdCached(a, wikidataCache);
  return Boolean(wa) && wa === wikidataIdCached(b, wikidataCache);
}

/**
 * wikidataIdOf parses evidence URLs, and a hot loop asks it about the same
 * objects many times. The cache belongs to ONE pass over a candidate set
 * (callers create it per call): an object enriched later is read afresh.
 */
function createWikidataCache() { return new WeakMap(); }
function wikidataIdCached(candidate, cache) {
  if (!cache || !candidate || typeof candidate !== "object") return wikidataIdOf(candidate);
  if (cache.has(candidate)) return cache.get(candidate);
  const id = wikidataIdOf(candidate);
  cache.set(candidate, id);
  return id;
}

function chooseCanonical(a, b) {
  // Curated always canonical over external.
  if (a.city_pack_owned === true && b.city_pack_owned !== true) return a;
  if (b.city_pack_owned === true && a.city_pack_owned !== true) return b;
  // External vs external: keep the one with more evidence, then stable by id.
  const ea = evidenceCount(a);
  const eb = evidenceCount(b);
  if (ea !== eb) return ea > eb ? a : b;
  return String(a.id) <= String(b.id) ? a : b;
}

function museumKindClaims(candidate) {
  if (candidate.type !== 'museum') return [];
  const kind = normalizePlaceDetails(candidate.place_details, candidate.type)?.kind;
  const curated = candidate.city_pack_owned === true;
  const family = candidate.source_family;
  return kind && (curated || family) ? [{ kind, family, curated }] : [];
}

function museumKindIsDisputed(claims) {
  const [first] = claims;
  return claims.length > 1 && !claims.some(claim => claim.curated) &&
    claims.some(claim => claim.family !== first.family) && claims.some(claim => claim.kind !== first.kind);
}

function mergeInto(canonical, duplicate, { patch, reconciliation }, { now = null } = {}) {
  const canonicalEvidence = evidenceOf(canonical, now);
  const duplicateEvidence = evidenceOf(duplicate, now);
  const evidence = dedupeEvidence([...canonicalEvidence, ...duplicateEvidence]);

  const mergedFrom = [
    ...(Array.isArray(canonical.merged_from) ? canonical.merged_from : []),
    ...(Array.isArray(duplicate.merged_from) ? duplicate.merged_from : []),
    {
      id: duplicate.id,
      origin: originOf(duplicate),
      provider_id: duplicate.provider_id || null,
      source_family: duplicate.source_family || null,
      label: duplicate.label || null,
    },
  ];

  // Canonical keeps its identity/taste fields (curated truth wins). It gains the
  // absorbed evidence ledger, a merged_from trail, and a bounded field
  // reconciliation: only SAFE missing/conflicting operational fields are
  // touched (v2: coordinates). Label/type/tags are always preserved.
  const prior = canonical.reconciliation || { filled: [], conflicts: [] };
  const merged = { ...canonical, ...patch, evidence, merged_from: mergedFrom,
    // A place the reader asked for keeps the identity it was asked for by.
    ...(duplicate.requested_identity === true && canonical.requested_identity !== true
      ? { id: duplicate.id, requested_identity: true } : {}) };

  const filled = [...prior.filled, ...reconciliation.filled];
  const conflicts = [...prior.conflicts, ...reconciliation.conflicts];
  if (filled.length || conflicts.length) {
    merged.reconciliation = { filled, conflicts };
  }
  return merged;
}

/**
 * Bounded field reconciliation: enrich a curated candidate from its merged
 * external twin WITHOUT touching curated identity/taste.
 *   - missing curated coordinates → filled from the external twin
 *   - close coordinates → curated kept (no change)
 *   - far coordinates → curated kept, conflict exposed for inspect
 *   - label / type / tags → always preserved (never reconciled in v2)
 *
 * @returns {{ patch: object, reconciliation: { filled: string[], conflicts: object[] } }}
 */
function reconcileFields(canonical, duplicate, museumKindDisputed) {
  const patch = {};
  const filled = [];
  const conflicts = [];

  // Corroboration cannot launder a source's explicit closure/lifecycle veto.
  const duplicateOperational = evaluateOperationalViability({ candidate: duplicate });
  if (duplicate.operator_visit_evidence?.status === 'non_shopping_visit') {
    patch.operator_visit_evidence = duplicate.operator_visit_evidence;
    filled.push('operator_visit_evidence');
  } else if (duplicate.operator_visit_evidence?.status === 'closed_weekdays' && canonical.operator_visit_evidence?.status !== 'non_shopping_visit') {
    const other=canonical.operator_visit_evidence?.status==='closed_weekdays'?canonical.operator_visit_evidence.closed_weekdays:[];
    patch.operator_visit_evidence={...duplicate.operator_visit_evidence,closed_weekdays:[...new Set([...(other||[]),...(duplicate.operator_visit_evidence.closed_weekdays||[])])]};
    filled.push('operator_visit_evidence');
  } else if (!duplicateOperational.route_eligible) {
    patch.operational_status = "inactive";
    patch.operational_reasons = [...new Set([
      ...(Array.isArray(canonical.operational_reasons) ? canonical.operational_reasons : []),
      ...(Array.isArray(duplicate.operational_reasons) ? duplicate.operational_reasons : []),
      ...duplicateOperational.reasons,
    ])];
    if (canonical.operational_status !== "inactive") filled.push("operational_status");
  }

  // Identity enrichment must not erase the only source-owned schedule merely
  // because a directory id wins the deterministic canonical tie-break.
  if (!normalizeOpeningHours(canonical.opening_hours)) {
    const hours = normalizeOpeningHours(duplicate.opening_hours);
    if (hours) {
      patch.opening_hours = hours;
      if (duplicate.opening_hours_source && typeof duplicate.opening_hours_source === "object") {
        patch.opening_hours_source = { ...duplicate.opening_hours_source };
      }
      filled.push("opening_hours");
    }
  }

  // The same place's readable name follows it, whichever source gave it.
  const readable = !canonical.readable_name && duplicate.readable_name
    && require("../../shared/readable-name.mjs").normalizeReadableNames(duplicate.readable_name, canonical.label);
  if (readable) {
    patch.readable_name = readable;
    filled.push("readable_name");
  }

  // Retain the venue link from an already confirmed duplicate, independently
  // of its attribution URL. Existing canonical links keep their identity.
  if (typeof canonical.website !== "string" || !canonical.website.trim()) {
    const website = normalizeSourceWebsite(duplicate.website);
    if (website) {
      patch.website = website;
      filled.push("website");
    }
  }

  // How widely a place is written about belongs to the place, whichever row
  // keeps the identity. It ranks; it is not evidence and lifts no trust.
  const known = normalizeSignificance(canonical.significance), incoming = normalizeSignificance(duplicate.significance);
  if (incoming && incoming.languages > (known?.languages || 0)) {
    patch.significance = incoming;
    // A place of our own list keeps the words it was given there.
    if (canonical.city_pack_owned !== true) patch.tags = [...new Set([...(canonical.tags || []), ...(duplicate.tags || [])])];
    filled.push("significance");
  }

  // Two sources describing one kitchen: either may name it, and an everyday
  // format in one is not undone by silence in the other.
  if (!canonical.table && normalizeTable(duplicate.table)) {
    patch.table = normalizeTable(duplicate.table);
    filled.push("table");
  }

  // Keep the full site discriminator when a richer addressless source becomes
  // canonical; otherwise its newly absorbed institution id could merge the
  // next branch after the original address was discarded.
  if (!sourceAddressKey(canonical.source_address) && sourceAddressKey(duplicate.source_address)) {
    patch.source_address = { ...duplicate.source_address };
    filled.push("source_address");
  }

  // Type-compatible details belong to the already matched physical place.
  // They can inform narrow preference fit while canonical type and trust stay
  // governed by the identity and evidence rules.
  const currentDetails = sourcePlaceDetails(canonical, canonical.type);
  const incomingDetails = sourcePlaceDetails(duplicate, canonical.type);
  const withholdMuseumKind = canonical.type === 'museum' && museumKindDisputed;
  if (incomingDetails || withholdMuseumKind) {
    const details = { ...incomingDetails, ...currentDetails };
    if (incomingDetails?.kind === 'swimming_prohibited') details.kind = incomingDetails.kind;
    if (withholdMuseumKind) {
      delete details.kind;
      if (!canonical.reconciliation?.conflicts?.some(conflict => conflict.field === 'place_details.kind')) {
        conflicts.push({ field: 'place_details.kind', kept: null });
      }
    }
    const reconciledDetails = Object.keys(details).length ? details : null;
    if (JSON.stringify(reconciledDetails) !== JSON.stringify(currentDetails)) {
      patch.place_details = reconciledDetails;
      if (!withholdMuseumKind || reconciledDetails?.address !== currentDetails?.address) filled.push('place_details');
    }
  }

  // The same fast-food venue may be "restaurant" in a directory and
  // "street-food" in a publisher or map record. Both describe the meal.
  // Remember price disagreement even if another duplicate becomes canonical.
  const priceField = 'source_price_level';
  const hasPriceConflict = candidate => candidate.reconciliation?.conflicts?.some(conflict => conflict.field === priceField);
  const compatiblePrices = canonical.type === duplicate.type ||
    [canonical.type, duplicate.type].every(type => type === 'restaurant' || type === 'street-food');
  if (compatiblePrices && !hasPriceConflict(canonical)) {
    const currentPrice = normalizeSourcePriceLevel(canonical.source_price_level);
    const incomingPrice = duplicate.trust?.freshness === 'fresh' &&
      sourcePlaceDetails(duplicate, duplicate.type)?.kind !== 'food_establishment'
      ? normalizeSourcePriceLevel(duplicate.source_price_level) : null;
    if (hasPriceConflict(duplicate) || (currentPrice && incomingPrice && currentPrice !== incomingPrice)) {
      patch.source_price_level = null;
      conflicts.push({ field: priceField, kept: null });
    } else if (!currentPrice && incomingPrice) {
      patch.source_price_level = incomingPrice;
      filled.push(priceField);
    }
  }

  // Practical facts, field by field: the one that is stated wins over silence,
  // and two different answers leave the field unsaid for good. The displayed
  // price follows the decision just made above.
  const currentFacts = normalizeVisitFacts(canonical.visit_facts);
  const disputedFacts = candidate => (candidate.reconciliation?.conflicts || [])
    .map(conflict => String(conflict.field)).filter(field => field.startsWith('visit_facts.')).map(field => field.slice(12));
  const alreadyDisputed = new Set(disputedFacts(canonical));
  const inherited = disputedFacts(duplicate).filter(key => !alreadyDisputed.has(key));
  const mergedFacts = mergeVisitFacts(currentFacts, duplicate.visit_facts, new Set([...alreadyDisputed, ...inherited]));
  for (const key of [...inherited, ...mergedFacts.conflicts]) conflicts.push({ field: `visit_facts.${key}`, kept: null });
  const { price: _price, ...facts } = mergedFacts.facts || {};
  const price = Object.hasOwn(patch, priceField)
    ? patch[priceField] && normalizeVisitFacts(duplicate.visit_facts)?.price : currentFacts?.price;
  const nextFacts = normalizeVisitFacts({ ...facts, ...(price ? { price } : {}) });
  if (JSON.stringify(nextFacts) !== JSON.stringify(currentFacts)) {
    patch.visit_facts = nextFacts;
    if (Object.keys(nextFacts || {}).some(key => !currentFacts?.[key])) filled.push('visit_facts');
  }

  const canHas = hasCoords(canonical);
  const dupHas = hasCoords(duplicate);

  if (!canHas && dupHas) {
    patch.lat = duplicate.lat;
    patch.lng = duplicate.lng;
    filled.push("coordinates");
  } else if (canHas && dupHas) {
    const d = haversineM(canonical.lat, canonical.lng, duplicate.lat, duplicate.lng);
    if (d > COORD_CONFLICT_M) {
      conflicts.push({
        field: "coordinates",
        kept: "curated",
        curated: { lat: canonical.lat, lng: canonical.lng },
        external: { lat: duplicate.lat, lng: duplicate.lng },
        distance_m: round(d),
      });
    }
  }

  return { patch, reconciliation: { filled, conflicts } };
}

// --- evidence helpers ------------------------------------------------------

function evidenceOf(candidate, now) {
  if (Array.isArray(candidate.evidence) && candidate.evidence.length) {
    return candidate.evidence;
  }
  return deriveEvidenceFromPlaceCandidate(candidate, { observed_at: now });
}

function evidenceCount(candidate) {
  // Canonical strength keeps the original logical claim/provider/family
  // groups. Retaining several observations must not give one source extra
  // votes or let provider order change the surviving id/type/coordinates.
  const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : [];
  return new Set(evidence.map(item => JSON.stringify([
    item.claim_type, item.source_ref?.provider_id, item.source_ref?.source_family,
  ]))).size;
}

function dedupeEvidence(evidence) {
  const seen = new Set();
  const out = [];
  for (const item of evidence) {
    const ref = item.source_ref || {};
    // One provider/family may supply several exact source records or repeated
    // observations. Keep their identity and age; only identical claims dedupe.
    const key = JSON.stringify([item.claim_type, ref.provider_id, ref.source_family,
      ref.source_tier, ref.url, item.value, item.observed_at, item.freshness, item.weight]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// --- name + geo signals ----------------------------------------------------

function normalizeName(value) {
  return String(value === undefined || value === null ? "" : value)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // Keep ANY-script letters + digits (Unicode-aware), not just ASCII. The old
    // `[^a-z0-9]` stripped every non-Latin character, so a Greek/Cyrillic/etc.
    // name normalized to "" → zero tokens → it could never merge on geo+name and
    // cross-source consensus was impossible for non-Latin cities. ASCII names are
    // unaffected (a-z0-9 ⊂ \p{L}\p{N}); NFD + diacritic stripping above still
    // folds accented Latin the same way.
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function nameTokens(value) {
  const normalized = normalizeName(value);
  return normalized ? new Set(normalized.split(" ")) : new Set();
}

// Conjunctions. "&" is already dropped by normalizeName, so "X och Y" and
// "X & Y" must not differ by a distinctive word. A conjunction is a connector
// only when it joins two name words: a distinctive word somewhere before it
// and somewhere after it ("Gösta Werner och Havet"). Otherwise it is the name
// itself and stays distinctive, whatever generic words surround it: "OG Aurora
// Café", "The OG Aurora Café" and "Café OG Aurora" all keep "og".
const CONNECTOR_TOKENS = new Set(["and", "och", "og", "und", "et"]);

function connectorOnlyNameContext(value) {
  const normalized = normalizeName(value);
  const words = normalized ? normalized.split(" ").filter(token => !NAME_ARTICLES.has(token)) : [];
  // Do not discard single-letter initials or single-character names here.
  const specific = words.filter(token => !GENERIC_NAME_TOKENS.has(token) && !CONNECTOR_TOKENS.has(token));
  if (specific.length) return new Set(specific);

  // If only generic words surround a conjunction, compare the full phrase.
  // Otherwise keep ordinary category aliases of literal names: "ET Bar" /
  // "Pub ET", "The OG Café" / "OG Restaurant", and the one-word name "Och".
  const categoryPhrase = words.some((token, index) => CONNECTOR_TOKENS.has(token) &&
    words.slice(0, index).some(word => !CONNECTOR_TOKENS.has(word)) &&
    words.slice(index + 1).some(word => !CONNECTOR_TOKENS.has(word)));
  return new Set(categoryPhrase ? words : []);
}

function isNameWord(token) {
  return !GENERIC_NAME_TOKENS.has(token) && (token.length > 1 || /^\d+$/.test(token));
}

function distinctiveTokens(value) {
  const normalized = normalizeName(value);
  const words = normalized ? normalized.split(" ") : [];
  const content = words.map(token => isNameWord(token) && !CONNECTOR_TOKENS.has(token));
  const out = new Set();
  words.forEach((token, index) => {
    if (CONNECTOR_TOKENS.has(token) &&
        content.slice(0, index).includes(true) && content.slice(index + 1).includes(true)) return;
    if (isNameWord(token)) out.add(token);
  });
  return out;
}

function nameSimilarity(a, b) {
  const allA = nameTokens(a);
  const allB = nameTokens(b);
  const distA = distinctiveTokens(a);
  const distB = distinctiveTokens(b);
  return Math.max(jaccard(allA, allB), jaccard(distA, distB));
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 0;
  const inter = intersectionSize(a, b);
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function intersectionSize(a, b) {
  let count = 0;
  for (const value of a) if (b.has(value)) count += 1;
  return count;
}

function distanceM(a, b) {
  if (!hasCoords(a) || !hasCoords(b)) return null;
  return haversineM(a.lat, a.lng, b.lat, b.lng);
}

function hasCoords(c) {
  return Number.isFinite(c?.lat) && Number.isFinite(c?.lng);
}

function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

// --- identity helpers ------------------------------------------------------

function explicitSourceAliasMatches(a, b) {
  const matches = (source, target) => {
    const targetName = normalizeName(target.label);
    if (!targetName || distinctiveTokens(target.label).size === 0) return false;
    return normalizeSourceNameAliases(source.source_name_aliases)
      .some((alias) => normalizeName(alias) === targetName);
  };
  return matches(a, b) || matches(b, a);
}

function sameStoreWebsiteAndAddress(a, b) {
  const websiteKey = (value) => {
    if (typeof value !== "string" || value.length > 2048) return null;
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
          url.search || url.hash || url.port) return null;
      return url.hostname.toLowerCase().replace(/^www\./, "") + url.pathname.replace(/\/$/, "");
    } catch (_error) { return null; }
  };
  const website = websiteKey(a.website);
  const address = sourceAddressKey(a.source_address);
  return Boolean(website && address && website === websiteKey(b.website) &&
    address === sourceAddressKey(b.source_address));
}

function sourceAddressKey(value) {
  if (!value || typeof value.street !== "string" || typeof value.house_number !== "string" ||
      value.street.length > 120 || value.house_number.length > 24 ||
      /[\u0000-\u001f\u007f]/.test(value.street + value.house_number)) return null;
  const street = normalizeName(value.street);
  const house = value.house_number.trim().toLowerCase();
  return street && house ? `${street}|${house}` : null;
}

function wikidataIdOf(candidate) {
  const direct = String(candidate.wikidata || candidate.wikidata_id || "").trim();
  if (/^Q\d+$/.test(direct)) return direct;
  const known = String(candidate.known_place_id || "").trim();
  if (/^Q\d+$/.test(known)) return known;
  const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : [];
  for (const item of evidence) {
    const url = item.source_ref?.url || "";
    try {
      const parsed = new URL(url);
      if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password ||
          !["www.wikidata.org", "wikidata.org"].includes(parsed.hostname) || parsed.search || parsed.hash) continue;
      const match = parsed.pathname.match(/^\/wiki\/(Q\d+)$/);
      if (match) return match[1];
    } catch (_error) { /* not an exact entity reference */ }
  }
  return null;
}

function curatedRank(candidate) {
  return candidate.city_pack_owned === true ? 1 : 0;
}

function originOf(candidate) {
  if (candidate.candidate_origin) return candidate.candidate_origin;
  return candidate.city_pack_owned ? "curated_catalog" : "external_open";
}

function yes(confidence, signals = {}) {
  return { same: true, confidence, signals, reason: confidence };
}

function no(reason, signals = {}) {
  return { same: false, confidence: null, signals, reason };
}

function round(value) {
  return Number.isFinite(value) ? Math.round(value) : null;
}

function round2(value) {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : null;
}

module.exports = {
  GEO_MERGE_M,
  GEO_TIGHT_M,
  NAME_SIM_MIN,
  COORD_CONFLICT_M,
  resolveCandidateIdentity,
  matchIdentity,
  reconcileFields,
  normalizeName,
  distinctiveTokens,
  nameSimilarity,
  wikidataIdOf,
  mayMatch,
  createWikidataCache,
};
