"use strict";

/**
 * Bounded adapter for public event records whose platform shape is described
 * by a wire profile (`event-wire-profiles.js`).
 *
 * One reviewed manifest row names the endpoint, geography, timezone and wire
 * profile. The provider reads the published records (a JSON API or the state a
 * page embeds for its own client), maps them through the profile, keeps the
 * occurrences inside the collection window and returns shared time-sensitive
 * event atoms. It never follows provider-supplied URLs, never infers a clock
 * the source did not state, and keeps a map pin only when it is venue-level.
 */

const { GENERIC_PROVIDER_CITY } = require("./provider-registry");
const { buildProviderCollectionOutcome } = require("./provider-collection-outcome");
const {
  datePartsInTimezone,
  normalizeIanaTimezone,
  normalizeSourceEventDate,
  normalizeSourceEventDateTime,
} = require("./source-event-time");
const { extractNextData, extractNuxtData, findStateObjects } = require("./embedded-page-state");
const { resolveWireProfile } = require("./event-wire-profiles");
const {
  loadReviewedVenueRegistry,
  lookupReviewedVenue,
  reviewedVenueResolution,
} = require("./reviewed-event-venues");

const MAPPED_EVENT_PROVIDER_ID = "generic-mapped-event-source";
const DEFAULT_USER_AGENT = "Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)";
const DEFAULT_TIMEOUT_MS = 12000;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const MAX_BYTES = 12 * 1024 * 1024;
const DEFAULT_LIMIT = 120;
const MAX_LIMIT = 400;
const DEFAULT_HORIZON_DAYS = 8;
const MAX_HORIZON_DAYS = 31;
const MAX_RECORDS = 5000;
const MAX_OCCURRENCES_PER_RECORD = 400;
const MAX_TITLE_LENGTH = 200;
const MAX_PAGES = 20;
const MAX_GEO_RADIUS_KM = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

function buildDescriptor(options = {}) {
  const descriptor = {
    id: options.id || MAPPED_EVENT_PROVIDER_ID,
    label: options.label || "Mapped public event source",
    city: GENERIC_PROVIDER_CITY,
    role: "official_live_baseline",
    sourceType: "official_api",
    status: options.status || "candidate",
    intendedUse: "pulse",
    supportedLanguages: options.sourceLanguage ? [options.sourceLanguage] : [],
    updateCadence: "hourly",
    parsingRisk: "low",
    trust: { source_tier: "verified", confidence: "low", human_verified: false, freshness: "fresh" },
    cachePolicy: { kind: "memory", ttlSeconds: 1200 },
    sourceOwnedFields: [
      "title", "starts_at", "ends_at", "starts_on", "ends_on", "time_window",
      "source_url", "place_context", "address", "area", "lat", "lng", "tags",
    ],
    parrandaOwnedFields: ["intents", "route_role_hint"],
  };
  if (options.sourceUrl || options.endpoint) descriptor.sourceUrl = options.sourceUrl || options.endpoint;
  if (options.timezone) descriptor.timezone = options.timezone;
  return descriptor;
}

function createMappedEventSourceProvider(providerOptions = {}) {
  const timezone = normalizeIanaTimezone(providerOptions.timezone);
  const profile = resolveWireProfile(providerOptions.wireProfile);
  const descriptor = buildDescriptor({ ...providerOptions, timezone: timezone || undefined });

  return {
    descriptor,
    create(cityConfig, context = {}) {
      const boundDescriptor = { ...descriptor, city: cityConfig?.key || descriptor.city };
      return {
        descriptor: boundDescriptor,
        async collect(collectionContext = {}) {
          const endpoint = firstString(providerOptions.endpoint, context.endpoint);
          const fetcher = providerOptions.fetcher ||
            (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
          if (!profile) return emptyCollection("unavailable", "source_unavailable");
          if (!endpoint) return emptyCollection("unavailable", "source_endpoint_unavailable");
          if (typeof fetcher !== "function") return emptyCollection("unavailable", "source_fetch_unavailable");
          if (!timezone) return emptyCollection("unavailable", "source_timezone_unavailable");

          const window = collectionWindow(collectionContext.date, timezone, providerOptions);
          if (!window) return emptyCollection("unavailable", "collection_context_unavailable");

          const read = await readSourceRecords(fetcher, endpoint, profile, {
            window,
            anchor: providerOptions.anchor,
            radiusM: providerOptions.radiusM,
            timeoutMs: clampInteger(providerOptions.timeoutMs, 50, 60000, DEFAULT_TIMEOUT_MS),
            maxBytes: clampInteger(providerOptions.maxBytes, 1024, MAX_BYTES, DEFAULT_MAX_BYTES),
            userAgent: providerOptions.userAgent,
          });
          if (!read.ok) return emptyCollection(read.status || "failed", read.reason);
          const records = read.records;

          const registry = providerOptions.venueRegistry instanceof Map
            ? providerOptions.venueRegistry
            : loadReviewedVenueRegistry(providerOptions.venueRegistryPath);
          const mapping = {
            sourceId: providerOptions.id || null,
            profile,
            timezone,
            endpoint,
            registry,
            window,
            publicBaseUrl: httpUrl(providerOptions.sourceUrl),
            sourceLanguage: normalizeLanguage(providerOptions.sourceLanguage),
            retrievedAt: new Date().toISOString(),
          };
          const rows = [];
          let mappedRecords = 0;
          for (const record of records.slice(0, MAX_RECORDS)) {
            const atoms = mapRecord(record, mapping);
            if (!atoms) continue;
            mappedRecords += 1;
            for (const atom of atoms) if (inWindow(atom, window)) rows.push(atom);
          }
          if (records.length > 0 && mappedRecords === 0) return emptyCollection("failed", "source_payload_invalid");

          // A region-wide source can list more than the row limit. Rows with a
          // point near the anchor go first, then rows without a point (later
          // geometry gates decide those), so the limit drops distant rows.
          const near = (row) => anchorRank(row, providerOptions.anchor, providerOptions.radiusM);
          rows.sort((left, right) => near(left) - near(right) ||
            sortKey(left).localeCompare(sortKey(right)) || left.id.localeCompare(right.id));
          const seen = new Set();
          const unique = rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
          const limit = clampInteger(providerOptions.limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
          const kept = unique.slice(0, limit);
          const truncated = unique.length > kept.length || records.length > MAX_RECORDS || mapping.occurrenceTruncated || read.truncated;
          return {
            events: [],
            signals: [],
            time_sensitive_events: kept,
            collection_status: buildProviderCollectionOutcome(kept.length ? "ok" : "empty", {
              reason: truncated ? "source_collection_truncated" : kept.length ? null : "source_empty",
              eventRows: kept.length,
            }),
          };
        },
      };
    },
  };
}

/**
 * Read every published record of a mapped source and its venue address, for
 * offline venue review. Same bounds and parsing as collection; no window.
 */
async function readMappedSourceVenues({ endpoint, wireProfile, fetcher, timeoutMs, maxBytes, userAgent } = {}) {
  const profile = resolveWireProfile(wireProfile);
  if (!profile || !endpoint || typeof fetcher !== "function") return { ok: false, reason: "source_unavailable", venues: [] };
  const fetched = await fetchBoundedText(fetcher, endpoint, {
    timeoutMs: clampInteger(timeoutMs, 50, 60000, DEFAULT_TIMEOUT_MS),
    maxBytes: clampInteger(maxBytes, 1024, MAX_BYTES, DEFAULT_MAX_BYTES),
    accept: profile.payload === "json" ? "application/json" : "text/html",
    userAgent,
  });
  if (!fetched.ok) return { ok: false, reason: fetched.reason, venues: [] };
  const state = parseState(profile.payload, fetched.text);
  const records = state == null ? null : selectRecords(state, profile.records);
  if (!records) return { ok: false, reason: "source_payload_invalid", venues: [] };
  const fields = profile.fields;
  const venues = records.slice(0, MAX_RECORDS).map((record) => {
    const street = cleanText(readPath(record, fields.street)) || joinStreet(
      cleanText(readPath(record, fields.street_name)),
      cleanText(readPath(record, fields.street_number)),
    );
    const postalCode = scalarString(readPath(record, fields.postal_code));
    const country = scalarString(readPath(record, fields.country));
    return {
      venue: cleanText(readPath(record, fields.venue)),
      street,
      postal_code: postalCode,
      locality: cleanText(readPath(record, fields.locality)),
      country,
      has_venue_pin: Boolean(venueGeometry(record, { profile, street, postalCode, country, registry: null })),
    };
  });
  return { ok: true, reason: null, venues };
}

/**
 * Read a profile's records: one fetch, or the profile's bounded query and
 * numbered pages. A query states the collection window and, when the platform
 * filters by place, the anchor rounded to about 110 m and the walking radius.
 * One deadline and one byte budget cover every page. Evidence from completed
 * pages survives a later page's failure and is reported as truncated.
 */
async function readSourceRecords(fetcher, endpoint, profile, options) {
  const request = profile.request || null;
  const accept = profile.payload === "json" ? "application/json" : "text/html";
  const paged = Boolean(request?.page_param);
  const maxPages = paged ? clampInteger(request.max_pages, 1, MAX_PAGES, 10) : 1;
  const deadline = Date.now() + options.timeoutMs;
  let remainingBytes = options.maxBytes;
  const records = [];
  for (let page = 1; page <= maxPages; page += 1) {
    let url;
    try {
      url = buildRequestUrl(endpoint, request, { ...options, page });
    } catch (_error) {
      return { ok: false, status: "unavailable", reason: "source_endpoint_unavailable" };
    }
    if (!url) return { ok: false, status: "unavailable", reason: "trusted_anchor_unavailable" };
    const timeLeft = deadline - Date.now();
    if (timeLeft < 50 || remainingBytes < 1024) {
      return page === 1 ? { ok: false, reason: "source_timeout" } : { ok: true, records, truncated: true };
    }
    const fetched = await fetchBoundedText(fetcher, url, { timeoutMs: timeLeft, maxBytes: remainingBytes, accept, userAgent: options.userAgent });
    const state = fetched.ok ? parseState(profile.payload, fetched.text) : null;
    const pageRecords = state == null ? null : selectRecords(state, profile.records);
    if (!pageRecords) {
      const reason = fetched.ok ? "source_payload_invalid" : fetched.reason;
      return page === 1 ? { ok: false, reason } : { ok: true, records, truncated: true };
    }
    remainingBytes -= Buffer.byteLength(fetched.text, "utf8");
    records.push(...pageRecords);
    if (!paged) break;
    const totalPages = request.total_pages_path ? Number(readPath(state, request.total_pages_path)) : Number.NaN;
    const lastPage = Number.isFinite(totalPages) ? page >= totalPages : pageRecords.length < request.per_page;
    if (lastPage) break;
    if (page === maxPages) return { ok: true, records, truncated: true };
  }
  return { ok: true, records, truncated: false };
}

function buildRequestUrl(endpoint, request, { window, anchor, radiusM, page }) {
  const url = new URL(endpoint);
  if (!request) return url.toString();
  if (request.date_params) {
    url.searchParams.set(request.date_params.from, window.startDate);
    url.searchParams.set(request.date_params.to, window.endDate);
  }
  if (request.geo_params) {
    const lat = Number(anchor?.lat);
    const lng = Number(anchor?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    url.searchParams.set(request.geo_params.latlng, `${lat.toFixed(3)},${lng.toFixed(3)}`);
    const km = Math.min(MAX_GEO_RADIUS_KM, Math.max(1, Math.ceil((Number(radiusM) || 3000) / 1000)));
    url.searchParams.set(request.geo_params.distance_km, String(km));
  }
  if (request.page_param) {
    url.searchParams.set(request.page_param, String(page));
    if (request.per_page_param) url.searchParams.set(request.per_page_param, String(request.per_page));
  }
  return url.toString();
}

function parseState(kind, text) {
  if (kind === "json") {
    try {
      return JSON.parse(text);
    } catch (_error) {
      return null;
    }
  }
  if (kind === "nuxt_data") return extractNuxtData(text);
  if (kind === "next_data") return extractNextData(text);
  return null;
}

function selectRecords(state, selector = {}) {
  if (selector.match) {
    const required = selector.require;
    const found = findStateObjects(state, (node) =>
      Object.entries(selector.match).every(([key, value]) => node[key] === value) &&
      (!required || readPath(node, required) != null));
    // The same post can be embedded twice (list and teaser); keep the first.
    const seen = new Set();
    return found.filter((node) => {
      const id = node.id == null ? null : String(node.id);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  const list = selector.path ? readPath(state, selector.path) : state;
  return Array.isArray(list) ? list : null;
}

function mapRecord(record, context) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const { profile, timezone } = context;
  const fields = profile.fields;
  const recordId = scalarString(readPath(record, fields.id));
  const title = cleanTitle(readPath(record, fields.title));
  if (!recordId || !title) return null;

  const status = scalarString(readPath(record, fields.status));
  if (status && (profile.skip_statuses || []).includes(status.toLowerCase())) return [];
  const locationType = scalarString(readPath(record, fields.location_type));
  if (locationType && (profile.online_location_types || []).includes(locationType.toLowerCase())) return [];

  const sourceUrl = httpUrl(readPath(record, fields.url)) ||
    publicPathUrl(readPath(record, fields.url_path), context.publicBaseUrl);
  const venue = cleanText(readPath(record, fields.venue));
  const street = cleanText(readPath(record, fields.street)) || joinStreet(
    cleanText(readPath(record, fields.street_name)),
    cleanText(readPath(record, fields.street_number)),
  );
  const postalCode = scalarString(readPath(record, fields.postal_code));
  const locality = cleanText(readPath(record, fields.locality));
  const country = scalarString(readPath(record, fields.country));
  const geometry = venueGeometry(record, { profile, street, postalCode, country, registry: context.registry, sourceId: context.sourceId });
  const base = compact({
    title,
    source_series_id: scalarString(readPath(record, fields.series)) || (profile.occurrences ? recordId : null),
    timezone,
    name: title,
    source_url: sourceUrl,
    place_context: venue,
    address: [street, [postalCode, locality].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null,
    area: locality,
    city: locality,
    country,
    lat: geometry?.lat,
    lng: geometry?.lng,
    venue_resolution: geometry?.resolution,
    last_checked: scalarString(readPath(record, fields.updated_at)),
    source_language: context.sourceLanguage,
    event_language: context.sourceLanguage,
    translation_status: "not_required",
    tags: tagList(record, fields.tags),
    provenance: compact({ source_url: sourceUrl, retrieved_at: context.retrievedAt }),
  });

  const selection = profile.occurrences
    ? occurrenceSlots(record, profile.occurrences, context.window)
    : { slots: [{ start: readPath(record, fields.start), end: readPath(record, fields.end), allDay: readPath(record, fields.all_day) === true }], outsideWindow: 0 };
  if (!selection) return null;
  if (selection.truncated) context.occurrenceTruncated = true;
  const slots = selection.slots;
  const atoms = [];
  let outsideWindow = selection.outsideWindow;
  for (const slot of slots) {
    if (context.window && !slotMayOverlap(slot, context.window)) {
      outsideWindow += 1;
      continue;
    }
    const time = slotTime(slot, timezone);
    if (!time) continue;
    atoms.push({
      ...base,
      id: profile.occurrences ? `${recordId}@${time.key}` : recordId,
      ...time.fields,
    });
  }
  // A readable record whose dates all fall outside the window is not invalid.
  return atoms.length || outsideWindow ? atoms : null;
}

function occurrenceSlots(record, spec, window) {
  const list = readPath(record, spec.path);
  if (!Array.isArray(list)) return null;
  // A slot the publisher marks cancelled is not an occurrence. It still shows
  // the record is readable, like a slot outside the window.
  const listed = list.slice(0, MAX_RECORDS);
  const scanned = listed
    .filter((entry) => !slotCancelled(entry, spec))
    .map((entry) => ({ start: slotValue(entry, spec.start, spec.start_date, spec.start_time),
      end: slotValue(entry, spec.end, spec.end_date, spec.end_time, spec.start_date), allDay: false }));
  const cancelled = listed.length - scanned.length;
  if (spec.blank_clock_is_date) {
    for (const slot of scanned) {
      if (typeof slot.start === "string" && blankClock(slot)) {
        slot.start = slot.start.slice(0, 10);
        slot.end = typeof slot.end === "string" ? slot.end.slice(0, 10) : slot.end;
      }
    }
  }
  // Bound cheap written-date inspection separately; only potentially relevant
  // slots spend the conversion budget. Offset instants retain one day's slack.
  const relevant = window ? scanned.filter(slot => slotMayOverlap(slot, window)) : scanned;
  return { slots: relevant.slice(0, MAX_OCCURRENCES_PER_RECORD), outsideWindow: scanned.length - relevant.length + cancelled,
    truncated: list.length > MAX_RECORDS || relevant.length > MAX_OCCURRENCES_PER_RECORD };
}

function slotCancelled(entry, spec) {
  const status = scalarString(readPath(entry, spec.status));
  return Boolean(status && (spec.skip_statuses || []).includes(status.toLowerCase()));
}

// A slot's start or end: one field, or a date field plus a clock field. A
// clock the platform uses for "no time" (`00:00:00` without an end clock) is
// not a stated time, so the slot stays a date. An end clock without its own
// date takes the slot's start date; a resulting end before the start is
// dropped later, never moved to the next day.
function slotValue(entry, path, datePath, timePath, fallbackDatePath = null) {
  if (path) return readPath(entry, path);
  const date = scalarString(readPath(entry, datePath)) || (fallbackDatePath ? scalarString(readPath(entry, fallbackDatePath)) : null);
  if (!date) return null;
  const time = scalarString(readPath(entry, timePath));
  if (!time || !/^\d{2}:\d{2}(?::\d{2})?$/.test(time)) return date;
  return `${date}T${time}`;
}

function blankClock(slot) {
  return /T00:00(?::00)?$/.test(slot.start || "") && (!slot.end || /T00:00(?::00)?$/.test(slot.end) || normalizeSourceEventDate(slot.end));
}

// Cheap pre-filter on the written dates before timezone conversion,
// so long occurrence lists are not converted outside the collection window.
function slotMayOverlap(slot, window) {
  const start = scalarString(slot.start);
  const startDay = start && /^\d{4}-\d{2}-\d{2}/.test(start) ? start.slice(0, 10) : null;
  if (!startDay) return true;
  const end = scalarString(slot.end);
  const endDay = end && /^\d{4}-\d{2}-\d{2}/.test(end) ? end.slice(0, 10) : startDay;
  // Explicit offsets and an IANA venue zone can differ by up to 28 hours.
  // Two dates of slack preserve midnight crossings; floating dates are already
  // written in the source's reviewed local zone and need no slack.
  const slack = /(?:z|[+-]\d{2}:?\d{2})$/i.test(start) || /(?:z|[+-]\d{2}:?\d{2})$/i.test(end || "") ? 2 : 0;
  return startDay <= shiftDate(window.endDate, slack) && (endDay >= startDay ? endDay : startDay) >= shiftDate(window.startDate, -slack);
}

function shiftDate(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// One stated slot becomes one time atom. A clock is used only when the source
// states it; a date without a clock stays an all-day statement.
function slotTime(slot, timezone) {
  const rawStart = scalarString(slot.start);
  const rawEnd = scalarString(slot.end);
  if (!rawStart) return null;
  const startDate = normalizeSourceEventDate(rawStart);
  if (startDate || slot.allDay) {
    const startsOn = startDate || localDate(normalizeSourceEventDateTime(rawStart, { timezone }), timezone);
    const endsOn = normalizeSourceEventDate(rawEnd) ||
      localDate(normalizeSourceEventDateTime(rawEnd, { timezone }), timezone) || startsOn;
    if (!startsOn || endsOn < startsOn) return null;
    return {
      key: startsOn,
      fields: { starts_on: startsOn, ends_on: endsOn, time_window: { kind: "all_day", starts_on: startsOn, ends_on: endsOn } },
    };
  }
  const startsAt = normalizeSourceEventDateTime(rawStart, { timezone });
  if (!startsAt) return null;
  let endsAt = rawEnd ? normalizeSourceEventDateTime(rawEnd, { timezone }) : null;
  // An end before the start is not a stated end; never guess an overnight date.
  if (endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) endsAt = null;
  const startsOn = localDate(startsAt, timezone);
  const endsOn = endsAt ? localDate(endsAt, timezone) : startsOn;
  return {
    key: startsAt,
    fields: compact({
      starts_at: startsAt,
      ends_at: endsAt,
      starts_on: startsOn,
      ends_on: endsOn,
      time_window: compact({ kind: "continuous", starts_at: startsAt, ends_at: endsAt }),
    }),
  };
}

// The publisher's pin counts only when it carries venue-level address detail;
// otherwise a reviewed registry point for the stated address may be used.
function venueGeometry(record, { profile, street, postalCode, country, registry, sourceId = null }) {
  const fields = profile.fields;
  const lat = Number(readPath(record, fields.lat));
  const lng = Number(readPath(record, fields.lng));
  const hasPin = fields.lat && fields.lng && readPath(record, fields.lat) != null && readPath(record, fields.lng) != null &&
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  const venues = profile.single_venue_path ? readPath(record, profile.single_venue_path) : null;
  if (Array.isArray(venues) && venues.length > 1) return null;
  if (hasPin) {
    const required = profile.geometry_requires_any || [];
    const precise = required.length === 0 || required.some((key) => cleanText(readPath(record, fields[key])));
    if (precise) return { lat, lng, resolution: null };
  }
  const entry = lookupReviewedVenue(registry, { country, postal_code: postalCode, street, source_id: sourceId });
  return entry ? { lat: entry.lat, lng: entry.lng, resolution: reviewedVenueResolution(entry) } : null;
}

function collectionWindow(date, timezone, options = {}) {
  const horizonDays = clampInteger(options.horizonDays, 1, MAX_HORIZON_DAYS, DEFAULT_HORIZON_DAYS);
  // A plain date names the local day; an instant is read in the source zone.
  const startDate = (typeof date === "string" && normalizeSourceEventDate(date)) ||
    localDate(date || new Date().toISOString(), timezone);
  if (!startDate) return null;
  const endDate = new Date(Date.parse(`${startDate}T00:00:00Z`) + horizonDays * DAY_MS).toISOString().slice(0, 10);
  return { startDate, endDate };
}

function inWindow(atom, window) {
  const startsOn = atom.starts_on;
  const endsOn = atom.ends_on || startsOn;
  return Boolean(startsOn) && endsOn >= window.startDate && startsOn <= window.endDate;
}

function anchorRank(atom, anchor, radiusM) {
  const lat = Number(anchor?.lat);
  const lng = Number(anchor?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return 0;
  if (!Number.isFinite(atom.lat) || !Number.isFinite(atom.lng)) return 1;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(atom.lat - lat);
  const dLng = toRad(atom.lng - lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat)) * Math.cos(toRad(atom.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h)) <= (Number(radiusM) || 3000) ? 0 : 2;
}

function sortKey(atom) {
  return atom.starts_at || `${atom.starts_on}T00:00:00.000Z`;
}

function localDate(instant, timezone) {
  if (!instant) return null;
  const parts = datePartsInTimezone(instant, timezone);
  if (!parts || !Number.isFinite(parts.year)) return null;
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

async function fetchBoundedText(fetcher, url, { timeoutMs, maxBytes, accept, userAgent }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, {
      headers: { "User-Agent": userAgent || DEFAULT_USER_AGENT, Accept: accept },
      redirect: "manual",
      signal: controller.signal,
    });
    if (!response || response.ok !== true) return { ok: false, reason: `source_http_${response?.status || "not_ok"}` };
    if (response.url && !sameOrigin(url, response.url)) return { ok: false, reason: "source_redirect_cross_origin" };
    const declaredBytes = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await Promise.resolve(response.body?.cancel?.()).catch(() => {});
      return { ok: false, reason: "source_payload_invalid" };
    }
    // Reuse the scout's capped streaming reader; no unrestricted native body
    // allocation precedes the cap. Non-stream test transports retain support.
    const { readBoundedText } = require("./local-event-source-scout");
    const text = typeof response.text === "function" || response.body
      ? await readBoundedText(response, maxBytes)
      : JSON.stringify(await response.json());
    if (text == null || Buffer.byteLength(String(text), "utf8") > maxBytes) return { ok: false, reason: "source_payload_invalid" };
    return { ok: true, text: String(text || "") };
  } catch (error) {
    return { ok: false, reason: error?.name === "AbortError" ? "source_timeout" : "source_fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}

function readPath(value, path) {
  if (path == null || path === "") return value;
  if (typeof path !== "string") return undefined;
  let current = value;
  for (const segment of path.split(".")) {
    if (current == null || typeof current !== "object") return undefined;
    current = Array.isArray(current) && /^\d+$/.test(segment) ? current[Number(segment)] : current[segment];
  }
  return current;
}

function tagList(record, paths) {
  const tags = [];
  for (const path of Array.isArray(paths) ? paths : paths ? [paths] : []) {
    const value = readPath(record, path);
    for (const item of Array.isArray(value) ? value : [value]) {
      const text = cleanText(item);
      if (text) tags.push(text);
    }
  }
  return [...new Set(tags)].slice(0, 12);
}

function joinStreet(name, number) {
  return name ? [name, number].filter(Boolean).join(" ") : null;
}

function cleanTitle(value) {
  const text = cleanText(value);
  return text ? text.slice(0, MAX_TITLE_LENGTH) : null;
}

function cleanText(value) {
  if (typeof value !== "string") return null;
  const text = decodeHtml(value.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&#(\d+);/g, (_match, code) => decodeCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => decodeCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function decodeCodePoint(value) {
  try {
    return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : "";
  } catch (_error) {
    return "";
  }
}

function scalarString(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function httpUrl(value) {
  const raw = scalarString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch (_error) {
    return null;
  }
}

// A publisher slug ("evenemang/musik/konsert") on the reviewed public site. A
// value that is absolute, protocol-relative or climbs out of the site is not a
// slug and gives no link.
function publicPathUrl(value, base) {
  const path = scalarString(value);
  if (!path || !base || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") || path.split("/").includes("..")) return null;
  try {
    const url = new URL(path.replace(/^\/+/, ""), base.endsWith("/") ? base : `${base}/`);
    return new URL(base).host === url.host && url.pathname.length > 1 ? url.toString() : null;
  } catch (_error) {
    return null;
  }
}

function sameOrigin(left, right) {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch (_error) {
    return false;
  }
}

function normalizeLanguage(value) {
  const language = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z]{2}(?:-[a-z]{2})?$/.test(language) ? language : null;
}

function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function compact(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) =>
    item != null && item !== "" && !(Array.isArray(item) && item.length === 0)));
}

function emptyCollection(status, reason) {
  return {
    events: [],
    signals: [],
    time_sensitive_events: [],
    collection_status: buildProviderCollectionOutcome(status, { reason, eventRows: 0 }),
  };
}

module.exports = {
  MAPPED_EVENT_PROVIDER_ID,
  createMappedEventSourceProvider,
  mapRecord,
  readMappedSourceVenues,
  selectRecords,
};
