"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMappedEventSourceProvider } = require("../server/pulse-sources/mapped-event-source-provider");
const {
  collectAnchorEvents,
  createLocalEventProvider,
  resolveEventFeedRegistry,
  resolveEventFeedsForAnchor,
} = require("../server/place-candidates/agnostic-event-supply");

const FEEDS_FILE = path.join(__dirname, "../config/reviewed-event-feeds.json");
const registry = () => resolveEventFeedRegistry({ PARRANDA_EVENT_FEEDS_FILE: FEEDS_FILE });
const feed = (id) => registry().find((row) => row.id === id);
const response = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const HELSINGBORG = { lat: 56.0465, lng: 12.6945 };
const KARLSTAD = { lat: 59.3793, lng: 13.5036 };
// Karlstad's centre lies 3.1 km from Löfbergs Arena; this anchor is beside it.
const NEAR_ARENA = { lat: 59.4040, lng: 13.5010 };

// Real records from api.helsingborg.se/event/json/wp/v2/event/time (15 October 2026), trimmed.
const BILLY_ELLIOT = {
  id: 2130422, title: { rendered: "Billy Elliot" }, event_link: null, modified: "2026-10-13T13:55:58",
  occasions: [
    { start_date: "2026-10-15 19:00", end_date: "2026-10-15 21:45", status: "scheduled", location_mode: null },
    { start_date: "2026-10-16 19:00", end_date: "2026-10-16 21:45", status: "cancelled", location_mode: null },
    { start_date: "2026-10-27 19:00", end_date: "2026-10-27 21:45", status: "scheduled", location_mode: null },
  ],
  location: { title: "Helsingborgs stadsteater", street_address: "Salong Storan, Helsingborgs stadsteater", postal_code: "",
    city: "Helsingborg", latitude: "56.0504896", longitude: "12.6881823" },
};
const ELINEBERG = {
  id: 2140893, title: { rendered: "Hjälp oss se Elineberg i kvällsljus!" }, event_link: "https://helsingborg.se/bibliotek/elinebergs-bibliotek/",
  modified: "2026-10-05T11:28:29",
  occasions: [{ start_date: "2026-10-15 19:30", end_date: "2026-10-15 21:00", status: "scheduled", location_mode: "master" }],
  location: { title: "Elinebergs bibliotek", street_address: "Ramlösavägen 90", postal_code: "256 56", city: "Helsingborg",
    latitude: "56.0293783", longitude: "12.7256732" },
};
const SCENER = {
  id: 2133955, title: { rendered: "Scener ur ett äktenskap &#8211; enligt 123 Schtunk" }, event_link: null, modified: "2026-05-21T09:28:00",
  occasions: [{ start_date: "2026-10-18 16:00", end_date: "2026-10-18 18:30", status: "cancelled", location_mode: null }],
  location: { title: "Helsingborgs stadsteater", street_address: "Salong Storan, Helsingborgs stadsteater", postal_code: "",
    city: "Helsingborg", latitude: "56.0504896", longitude: "12.6881823" },
};

// Real records from turid.visitvarmland.com/api/v8/events (15 October 2026), trimmed.
const HOCKEY = {
  id: 118695, title: "Färjestad BK - Luleå Hockey", updated_at: "2026-08-27T12:06:28.000000Z",
  slugs: { sv: { full_slug: "evenemang/sport-motion-och-halsa/farjestad-bk-lulea-hockey" } },
  occasions: [{ date_start: "2026-10-15", date_end: "2026-10-15", time_start: "19:00:00", time_end: "21:30:00" }],
  places: [{ title: "Löfbergs Arena", address: { street_1: "Norra infarten 79", zip_code: "65465", city: "" }, latitude: "59.4075", longitude: "13.5006" }],
};
const ARVIKA = {
  id: 118535, title: "Arvika Konsthall: \"Målningar\" - Albin Liljestrand", updated_at: "2026-08-20T12:00:32.000000Z",
  slugs: { sv: { full_slug: "evenemang/utstallning/arvika-konsthall-malningar-albin-liljestrand" } },
  occasions: [
    { date_start: "2026-10-15", date_end: "2026-10-15", time_start: "00:00:00", time_end: null },
    { date_start: "2026-10-16", date_end: "2026-10-16", time_start: "00:00:00", time_end: null },
  ],
  places: [{ title: "Arvika Konsthall", address: { street_1: "Storgatan 24", zip_code: "67131", city: "" }, latitude: "59.654211", longitude: "12.593842" }],
};
const HAGFORS = {
  id: 118790, title: "Utställningen \"Astrofotografier\" i Hagfors stadshus och Hagfors bibliotek", updated_at: "2026-10-14T07:35:34.000000Z",
  slugs: { sv: { full_slug: "evenemang/utstallning/utstallningen-astrofotografier-i-hagfors-stadshus-och-hagfors-bibliotek" } },
  occasions: [{ date_start: "2026-10-15", date_end: "2026-10-15", time_start: "00:00:00", time_end: null }],
  places: [
    { title: "Hagfors stadshus", address: { street_1: "Dalavägen 10", zip_code: "68380", city: "" }, latitude: "60.031414", longitude: "13.702142" },
    { title: "Hagfors Bibliotek", address: { street_1: "Älvstrandsvägen 2", zip_code: "68330", city: "" }, latitude: "60.036954", longitude: "13.700875" },
  ],
};
const turidPage = (data, totalPages = 1) => ({ total_count: data.length, page: 1, count: data.length, limit: 50, total_pages: totalPages, data });

test("Event Manager is asked for the window and a rounded anchor radius, and keeps scheduled occasions only", async () => {
  const calls = [];
  const provider = createLocalEventProvider(feed("helsingborg-event-manager"), {
    anchor: { lat: 56.04651234, lng: 12.69454321 }, radiusM: 2500,
    fetcher: async (url) => { calls.push(new URL(url)); return response([BILLY_ELLIOT, ELINEBERG, SCENER]); },
  });
  const result = await provider.create().collect({ date: "2026-10-15T06:00:00.000Z" });
  assert.equal(calls.length, 1, "a page shorter than the page size is the last page");
  const query = calls[0].searchParams;
  assert.equal(calls[0].pathname, "/event/json/wp/v2/event/time");
  assert.equal(query.get("start"), "2026-10-15");
  assert.equal(query.get("end"), "2026-10-23");
  assert.equal(query.get("latlng"), "56.047,12.695", "the anchor leaves rounded to about 110 m");
  assert.equal(query.get("distance"), "3");
  assert.equal(query.get("per_page"), "100");
  assert.equal(result.collection_status.status, "ok");
  const ids = result.time_sensitive_events.map((event) => event.id);
  assert.deepEqual(ids, ["2130422@2026-10-15T17:00:00.000Z", "2140893@2026-10-15T17:30:00.000Z"],
    "the cancelled 16 Oct show and the cancelled Scener record give no rows; 27 Oct is outside the window");
  const billy = result.time_sensitive_events[0];
  assert.equal(billy.ends_at, "2026-10-15T19:45:00.000Z");
  assert.equal(billy.lat, 56.0504896);
  assert.equal(billy.place_context, "Helsingborgs stadsteater");
  assert.equal(billy.source_url, undefined, "no public page per event; nothing is constructed");
  assert.equal(result.time_sensitive_events[1].source_url, "https://helsingborg.se/bibliotek/elinebergs-bibliotek/");
});

test("Event Manager without a trusted anchor is unavailable rather than region-wide", async () => {
  const result = await createLocalEventProvider(feed("helsingborg-event-manager"), { fetcher: async () => response([BILLY_ELLIOT]) })
    .create().collect({ date: "2026-10-15" });
  assert.equal(result.collection_status.status, "unavailable");
  assert.equal(result.collection_status.reason, "trusted_anchor_unavailable");
});

test("a record whose only occasion is cancelled is readable, not a broken payload", async () => {
  const result = await createLocalEventProvider(feed("helsingborg-event-manager"), { anchor: HELSINGBORG, radiusM: 3000, fetcher: async () => response([SCENER]) })
    .create().collect({ date: "2026-10-15" });
  assert.equal(result.collection_status.status, "empty");
});

test("TURID: date plus clock occasions, date-only for its no-time clock, slug links on the reviewed public site", async () => {
  const calls = [];
  const provider = createLocalEventProvider(feed("turid-visit-varmland"), {
    anchor: KARLSTAD, radiusM: 3000,
    fetcher: async (url) => { calls.push(new URL(url)); return response(turidPage([HOCKEY, ARVIKA, HAGFORS])); },
  });
  const result = await provider.create().collect({ date: "2026-10-15T06:00:00.000Z" });
  assert.equal(calls.length, 1, "total_pages ends paging");
  assert.equal(calls[0].searchParams.get("from"), "2026-10-15");
  assert.equal(calls[0].searchParams.get("to"), "2026-10-23");
  assert.equal(calls[0].searchParams.get("limit"), "50");
  assert.equal(calls[0].searchParams.get("latlng"), null, "TURID events have no place filter; the anchor is not sent");
  const byTitle = Object.fromEntries(result.time_sensitive_events.map((event) => [event.id, event]));
  const hockey = byTitle["118695@2026-10-15T17:00:00.000Z"];
  assert.ok(hockey, Object.keys(byTitle).join(", "));
  assert.equal(hockey.ends_at, "2026-10-15T19:30:00.000Z");
  assert.equal(hockey.source_url, "https://www.visitvarmland.com/evenemang/sport-motion-och-halsa/farjestad-bk-lulea-hockey");
  assert.equal(hockey.lat, 59.4075);
  const arvika = byTitle["118535@2026-10-15"];
  assert.equal(arvika.time_window.kind, "all_day", "00:00:00 without an end clock is no stated time");
  assert.equal(arvika.starts_at, undefined);
  const hagfors = byTitle["118790@2026-10-15"];
  assert.equal(hagfors.lat, undefined, "an event at two places has no single venue point");
  assert.equal(hagfors.place_context, "Hagfors stadshus");
});

test("rows near the anchor survive the row limit before earlier rows far away", async () => {
  const provider = createMappedEventSourceProvider({
    endpoint: "https://turid.visitvarmland.com/api/v8/events", wireProfile: "turid_v8_events", sourceUrl: "https://www.visitvarmland.com/",
    timezone: "Europe/Stockholm", anchor: NEAR_ARENA, radiusM: 3000, limit: 1,
    fetcher: async () => response(turidPage([ARVIKA, HOCKEY])),
  });
  const result = await provider.create().collect({ date: "2026-10-15" });
  assert.deepEqual(result.time_sensitive_events.map((event) => event.title), ["Färjestad BK - Luleå Hockey"],
    "Arvika's all-day rows start earlier but lie 50 km away");
  assert.equal(result.collection_status.reason, "source_collection_truncated");
});

test("paging follows total_pages, keeps completed pages when a later page fails, and stops at the page cap", async () => {
  const pages = [];
  const twoPages = createMappedEventSourceProvider({
    endpoint: "https://turid.visitvarmland.com/api/v8/events", wireProfile: "turid_v8_events", timezone: "Europe/Stockholm",
    fetcher: async (url) => {
      const page = Number(new URL(url).searchParams.get("page"));
      pages.push(page);
      return page === 1 ? response(turidPage([HOCKEY], 2)) : { ok: false, status: 503 };
    },
  });
  const result = await twoPages.create().collect({ date: "2026-10-15" });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(result.collection_status.status, "ok");
  assert.equal(result.collection_status.reason, "source_collection_truncated");
  assert.equal(result.time_sensitive_events.length, 1);

  let calls = 0;
  const full = Array.from({ length: 100 }, (_, index) => ({ ...ELINEBERG, id: 3000000 + index }));
  const capped = createMappedEventSourceProvider({
    endpoint: "https://api.helsingborg.se/event/json/wp/v2/event/time", wireProfile: "wordpress_event_manager_time_v1",
    timezone: "Europe/Stockholm", anchor: HELSINGBORG, radiusM: 3000,
    fetcher: async () => { calls += 1; return response(full); },
  });
  const cappedResult = await capped.create().collect({ date: "2026-10-15" });
  assert.equal(calls, 5, "the profile's page cap");
  assert.equal(cappedResult.collection_status.reason, "source_collection_truncated");
});

test("a slug that is absolute or climbs out of the public site gives no link", async () => {
  for (const slug of ["https://evil.example/x", "//evil.example/x", "evenemang/../../admin", ""]) {
    const record = { ...HOCKEY, slugs: { sv: { full_slug: slug } } };
    const result = await createLocalEventProvider(feed("turid-visit-varmland"), { anchor: KARLSTAD, fetcher: async () => response(turidPage([record])) })
      .create().collect({ date: "2026-10-15" });
    assert.equal(result.time_sensitive_events[0].source_url, undefined, slug);
  }
});

test("regional rows are selected by geography and never attest a whole region for mapless rows", () => {
  const at = (anchor) => resolveEventFeedsForAnchor(anchor, registry()).map((row) => row.id);
  assert.ok(at(HELSINGBORG).includes("helsingborg-event-manager"));
  assert.ok(at({ lat: 55.8706, lng: 12.8302 }).includes("helsingborg-event-manager"), "Landskrona");
  assert.ok(at(KARLSTAD).includes("turid-visit-varmland"));
  assert.ok(!at({ lat: 59.3293, lng: 18.0686 }).some((id) => id === "turid-visit-varmland" || id === "helsingborg-event-manager"));
  for (const id of ["helsingborg-event-manager", "turid-visit-varmland"]) {
    const row = feed(id);
    assert.equal(row.source_scoped_pulse, false, id);
    assert.equal(row.pulse_only, true, id);
    assert.equal(row.terms_status, "unknown", id);
  }
});

test("Helsingborg and Karlstad events reach the shared Live supply with source points", async () => {
  for (const [id, anchor, body, title] of [
    ["helsingborg-event-manager", HELSINGBORG, [BILLY_ELLIOT, ELINEBERG], "Billy Elliot"],
    ["turid-visit-varmland", NEAR_ARENA, turidPage([HOCKEY, ARVIKA]), "Färjestad BK - Luleå Hockey"],
  ]) {
    const result = await collectAnchorEvents({
      anchor, registry: [feed(id)], selectedDate: "2026-10-15", now: "2026-10-15T08:00:00Z",
      fetcher: async () => response(body),
    });
    const events = [...result.tonight, ...result.this_week];
    const event = events.find((row) => row.title === title);
    assert.ok(event, `${id}: ${JSON.stringify(result.acquisition).slice(0, 400)}`);
    assert.ok(Number.isFinite(event.lat));
    assert.equal(event.route_eligible, false, "Pulse-only source");
    assert.ok(!events.some((row) => row.title.startsWith("Arvika")), "Arvika lies outside Karlstad's radius");
  }
});

test("Helsingborg and Karlstad events reach the public Live API", async (t) => {
  const { buildApp } = require("../server/app");
  const { requestJson } = require("./helpers/planner-reservoir-compare");
  const { resolveDefaultEventSupply } = require("../server/place-candidates/agnostic-event-supply");
  for (const city of [
    { name: "Helsingborg", anchor: HELSINGBORG, host: "api.helsingborg.se", body: [BILLY_ELLIOT], title: "Billy Elliot" },
    { name: "Karlstad", anchor: NEAR_ARENA, host: "turid.visitvarmland.com", body: turidPage([HOCKEY]), title: "Färjestad BK - Luleå Hockey" },
  ]) {
    let cached = null;
    let refresh;
    const supply = resolveDefaultEventSupply({ PARRANDA_AGNOSTIC_EVENTS: "enabled", PARRANDA_EVENT_FEEDS_FILE: FEEDS_FILE }, {
      eventCache: { peek: () => cached, warm: (_key, load) => { refresh = load().then((value) => { cached = value; }); } },
      collectEvents: (opts) => collectAnchorEvents({ ...opts, fetcher: async (url) => (
        new URL(url).hostname === city.host ? response(city.body) : { ok: false, status: 404 }) }),
    });
    const server = buildApp({
      clock: { now: () => "2026-10-15T08:00:00Z" }, eventSupply: supply, openDataLoader: null, reviewedPlaceSource: null,
      placeResolver: async () => [{ ...city.anchor, label: city.name, confidence: "medium", provenance: "fixture_resolver" }],
    }).listen(0);
    t.after(() => { server.close(); server.closeAllConnections(); });
    const request = { path: "/api/live-events?lang=sv", body: { place_query: city.name, anchor: city.anchor, selected_date: "2026-10-15", time: "this_week", scope: "around_place" } };
    const cold = await requestJson(server, request);
    assert.equal(cold.body.live_events.pending, true);
    await refresh;
    const { status, body } = await requestJson(server, request);
    assert.equal(status, 200);
    const events = [...body.live_events.tonight, ...body.live_events.this_week];
    assert.ok(events.some((event) => event.title === city.title), `${city.name}: ${JSON.stringify(body.live_events).slice(0, 500)}`);
  }
});
