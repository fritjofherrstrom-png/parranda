"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  buildFullDevEnvironment,
  loadReviewedEventFeeds,
} = require("../scripts/dev-full");
const {
  buildAnchorEventSourcePlan,
} = require("../server/place-candidates/anchor-event-acquisition");
const {
  collectAnchorEvents,
  resolveDefaultEventSupply,
  resolveEventFeedRegistry,
} = require("../server/place-candidates/agnostic-event-supply");
const {
  resolveDefaultOpenDataLoader,
} = require("../server/place-candidates/open-data-loader");
const {
  resolveDefaultPlaceResolver,
} = require("../server/place-candidates/place-resolver");

test("dev:full enables every trusted any-place seam with a writable cache", () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "parranda-dev-full-test-"));
  const input = { PORT: "0", PARRANDA_PLACE_RESOLVER: "disabled" };
  try {
    const env = buildFullDevEnvironment(input, { cacheDir });

    assert.equal(input.PARRANDA_PLACE_RESOLVER, "disabled", "input environment remains unchanged");
    assert.equal(env.PARRANDA_NEW_ANYWHERE, "enabled");
    assert.equal(env.PARRANDA_NEW_LANDING, "enabled");
    assert.equal(env.PARRANDA_PLACE_RESOLVER, "enabled");
    assert.equal(env.PARRANDA_WIKIDATA_PLACE_RESOLVER, "enabled");
    assert.equal(env.PARRANDA_OPEN_DATA_LOADER, "enabled");
    assert.equal(env.PARRANDA_WIKIDATA_SOURCE, "enabled");
    assert.equal(env.PARRANDA_OVERTURE_SOURCE, "enabled");
    assert.equal(env.PARRANDA_VISIT_SWEDEN_SOURCE, "enabled");
    assert.equal(env.PARRANDA_AGNOSTIC_ENGINE_COMPOSE, "enabled");
    assert.equal(env.PARRANDA_AGNOSTIC_EVENTS, "enabled");
    assert.equal(env.PARRANDA_QUALIFIED_SOURCE_RUNTIME, "enabled");
    assert.equal(env.PARRANDA_CACHE_DIR, cacheDir);
    assert.equal(fs.statSync(cacheDir).isDirectory(), true);
    assert.equal(typeof resolveDefaultPlaceResolver(env), "function");
    assert.equal(typeof resolveDefaultOpenDataLoader(env), "function");
    assert.equal(typeof resolveDefaultEventSupply(env), "function");
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("reviewed local profile selects two independent event publishers around Simrishamn", () => {
  const feeds = loadReviewedEventFeeds();
  assert.deepEqual(
    feeds.map((feed) => feed.id),
    [
      "simrishamn-municipal-calendar",
      "visit-ystad-osterlen-calendar",
      "visit-stockholm-open-api",
      "malmo-municipal-calendar",
      "helsinki-region-linked-events",
      "barcelona-open-data-agenda",
      "rome-tourism-live-listing",
      "athens-city-events-calendar",
      "athens-megaron-calendar",
      "goteborg-co-event-calendar",
      "dpl-copenhagen-libraries",
      "dpl-aarhus-libraries",
      "dpl-odense-libraries",
      "dpl-aalborg-libraries",
      "dpl-randers-libraries",
      "dpl-vejle-libraries",
      "helsingborg-event-manager",
      "turid-visit-varmland",
    ],
  );
  assert.equal(new Set(feeds.map((feed) => feed.source_identity)).size, feeds.length);
  assert.ok(feeds.every((feed) => feed.status === "active"));
  const migratedTimezones = {
    "helsinki-region-linked-events": "Europe/Helsinki",
    "barcelona-open-data-agenda": "Europe/Madrid",
    "rome-tourism-live-listing": "Europe/Rome",
    "athens-city-events-calendar": "Europe/Athens",
    "athens-megaron-calendar": "Europe/Athens",
    "dpl-copenhagen-libraries": "Europe/Copenhagen",
    "dpl-aarhus-libraries": "Europe/Copenhagen",
    "dpl-odense-libraries": "Europe/Copenhagen",
    "dpl-aalborg-libraries": "Europe/Copenhagen",
    "dpl-randers-libraries": "Europe/Copenhagen",
    "dpl-vejle-libraries": "Europe/Copenhagen",
  };
  assert.ok(feeds.every((feed) => feed.timezone === (migratedTimezones[feed.id] || "Europe/Stockholm")));
  assert.equal(feeds.find((feed) => feed.adapter === "wix_event_sitemap")?.event_path_prefix, "/evenemang-1/");

  const env = buildFullDevEnvironment({}, { cacheDir: os.tmpdir() });
  const registry = resolveEventFeedRegistry(env);
  const plan = buildAnchorEventSourcePlan({
    anchor: { lat: 55.5566, lng: 14.35 },
    registry,
  });

  assert.deepEqual(
    plan.map((source) => source.id),
    ["simrishamn-municipal-calendar", "visit-ystad-osterlen-calendar"],
  );
  assert.deepEqual(
    plan.map((source) => source.kind),
    ["sitevision_calendar", "wix_event_sitemap"],
  );
});

test("reviewed open regional events API covers nearby anchors without becoming a global or city-coded fallback", async () => {
  const env = buildFullDevEnvironment({}, { cacheDir: os.tmpdir() });
  const registry = resolveEventFeedRegistry(env);
  const anchor = { lat: 60.1699, lng: 24.9384 };
  const plan = buildAnchorEventSourcePlan({ anchor, registry });
  assert.deepEqual(plan.map((source) => source.id), ["helsinki-region-linked-events"]);
  assert.equal(plan[0].kind, "linked_events");
  assert.equal(plan[0].license, "CC-BY 4.0");
  assert.deepEqual(buildAnchorEventSourcePlan({ anchor: { lat: 60.2055, lng: 24.6559 }, registry }).map((s) => s.id), ["helsinki-region-linked-events"]);
  // Kalmar has no reviewed source: a regional API never becomes a fallback outside its own area.
  assert.equal(buildAnchorEventSourcePlan({ anchor: { lat: 56.6634, lng: 16.3568 }, registry }).length, 0);
  let requestedUrl;
  const result = await collectAnchorEvents({
    anchor, now: "2026-09-25T10:00:00Z", selectedDate: "2026-09-25", registry,
    venueResolver: async () => { throw new Error("municipality centroid must not be resolved as a venue"); },
    fetcher: async (url) => {
      requestedUrl = String(url);
      return { ok: true, json: async () => ({ data: [{
        id: "public-gig", name: { en: "Harbour concert" },
        data_source: "helsinki", publisher: "City of Helsinki", keywords: [],
        start_time: "2026-09-25T17:00:00Z", end_time: "2026-09-25T19:00:00Z",
        info_url: { en: "https://events.hel.fi/public-gig" },
        location: { name: { en: "Harbour Hall" }, position: { coordinates: [24.94, 60.17] } },
      }, {
        id: "city-festival", name: { en: "Gallery programme" },
        data_source: "helsinki", publisher: "City of Helsinki", keywords: [],
        start_time: "2026-09-25T16:00:00Z", end_time: "2026-09-25T20:00:00Z",
        info_url: { en: "https://events.hel.fi/city-festival" },
        location: { name: { en: "Helsinki" }, street_address: null,
          divisions: [{ type: "muni", name: { en: "Helsinki" } }],
          position: { coordinates: [24.9375, 60.170833] } },
      }, {
        id: "online-class", name: { en: "Online workshop" },
        data_source: "helsinki", publisher: "City of Helsinki", keywords: [],
        start_time: "2026-09-25T17:00:00Z", end_time: "2026-09-25T19:00:00Z",
        location: { id: "helsinki:internet", name: { en: "Internet" },
          description: { en: "Event only on the internet." },
          position: { coordinates: [24.941486, 60.170576] } },
      }] }) };
    },
  });
  const query = new URL(requestedUrl);
  assert.equal(query.hostname, "api.hel.fi");
  assert.equal(query.searchParams.get("start"), "2026-09-25T10:00:00.000Z");
  assert.equal(query.searchParams.get("include"), "location");
  assert.equal(query.searchParams.get("dwithin_metres"), "3000");
  assert.equal(result.acquisition.source_health.accepted_event_count, 2, JSON.stringify({ feeds: result.feeds, acquisition: result.acquisition }));
  assert.deepEqual(result.tonight.map((event) => event.title).sort(), ["Gallery programme", "Harbour concert"]);
  const concert = result.tonight.find((event) => event.title === "Harbour concert");
  const programme = result.tonight.find((event) => event.title === "Gallery programme");
  assert.equal(concert.route_eligible, true);
  assert.equal(concert.license, "CC-BY 4.0");
  assert.equal(programme.route_eligible, false);
  assert.equal(programme.source_scope_verified, true);
  assert.equal(programme.geographic_relevance, "source_scope");
  assert.equal(programme.lat, null);
  assert.equal(programme.lng, null);
  assert.equal(result.acquisition.venue_resolution.attempted_count, 0);
  assert.ok(result.acquisition.rejection_summary.some((row) => row.reason === "virtual_event_not_local" && row.count === 1));
});

test("reviewed local profile selects the official Stockholm API without a city branch", () => {
  const env = buildFullDevEnvironment({}, { cacheDir: os.tmpdir() });
  const registry = resolveEventFeedRegistry(env);
  const plan = buildAnchorEventSourcePlan({
    anchor: { lat: 59.3293, lng: 18.0686 },
    registry,
  });

  assert.deepEqual(plan.map((source) => source.id), ["visit-stockholm-open-api"]);
  assert.equal(plan[0].kind, "localized_events_api");
  assert.equal(plan[0].source_tier, "official");
  assert.equal(plan[0].license, "CC-BY 4.0");
});

test("reviewed local profile selects Malmö's current calendar and excludes the obsolete summer program", () => {
  const env = buildFullDevEnvironment({}, { cacheDir: os.tmpdir() });
  const registry = resolveEventFeedRegistry(env);
  const malmoPlan = buildAnchorEventSourcePlan({
    anchor: { lat: 55.6053, lng: 13.0002 },
    registry,
  });
  const lundPlan = buildAnchorEventSourcePlan({
    anchor: { lat: 55.7029, lng: 13.1929 },
    registry,
  });

  // Malmö lies inside the bounding box of the Skåne municipalities that share
  // Helsingborg's Event Manager; that API is asked by distance from the anchor.
  assert.deepEqual(malmoPlan.map((source) => source.id), [
    "malmo-municipal-calendar",
    "helsingborg-event-manager",
  ]);
  assert.deepEqual(malmoPlan.map((source) => source.kind), [
    "sitevision_calendar",
    "mapped_events",
  ]);
  assert.ok(malmoPlan.every((source) => source.source_tier === "official"));
  assert.equal(
    lundPlan.some((source) => source.id === "malmo-municipal-calendar"),
    false,
  );
});

test("Malmö's reviewed calendar produces bounded source-backed events through the generic adapter", async () => {
  const env = buildFullDevEnvironment({}, { cacheDir: os.tmpdir() });
  const registry = resolveEventFeedRegistry(env).filter(
    (source) => source.id === "malmo-municipal-calendar",
  );
  const listingUrl = "https://malmo.se/evenemangskalender";
  const eventUrl = "https://malmo.se/events/folkets-park-workshop";
  const result = await collectAnchorEvents({
    anchor: { lat: 55.5934, lng: 13.0139 },
    now: "2026-07-28T12:00:00.000Z",
    registry,
    fetcher: async (url) => {
      if (String(url) === listingUrl) {
        return textResponse(url, `
          <main class="sv-ws-event-calendar"><div class="eventsListContainer">
            <article class="eventArticle">
              <a class="eventArticleHeading" href="${eventUrl}"><h3>Open workshop in the park</h3></a>
              <div class="eventInfo"><div class="timeIcon"></div>28 juli<div>18:00–20:00</div></div>
              <div class="footerText">Folkets Park</div>
            </article>
          </div></main>
        `);
      }
      if (String(url) === eventUrl) {
        return textResponse(url, `
          <h1>Open workshop in the park</h1>
          <span id="Datumochtid">Datum och tid</span><p>28 juli, 18.00–20.00</p>
          <p><strong>Evenemangsplats:</strong><br>Folkets Park</p>
          <p><strong>Adress:</strong><br>Amiralsgatan 35</p>
          <a href="https://www.google.com/maps/@55.5933696,13.0138606,200m">Map</a>
        `);
      }
      throw new Error(`unexpected fixture URL: ${url}`);
    },
  });

  assert.deepEqual(result.feeds.map((feed) => feed.id), ["malmo-municipal-calendar"]);
  assert.equal(result.acquisition.source_health.status, "healthy");
  assert.equal(result.acquisition.source_health.event_bearing_source_count, 1);
  assert.equal(result.tonight.length, 1);
  assert.equal(result.tonight[0].title, "Open workshop in the park");
  assert.equal(result.tonight[0].source_label, "Malmö stads evenemangskalender");
  assert.equal(result.tonight[0].lat, 55.5933696);
  assert.equal(result.tonight[0].lng, 13.0138606);
});

test("both reviewed manifests collect normalized evidence through their generic adapters", async () => {
  const env = buildFullDevEnvironment({}, { cacheDir: os.tmpdir() });
  const registry = resolveEventFeedRegistry(env);
  const wixChild = "https://www.visitystadosterlen.se/dynamic-evenemang-1_0_5000-sitemap.xml";
  const wixEvent = "https://www.visitystadosterlen.se/evenemang-1/harbour-concert/101";
  const fetcher = async (url) => {
    const value = String(url);
    if (value === "https://www.simrishamn.se/evenemangskalender") {
      return textResponse(value, `
        <main class="sv-ws-event-calendar"><div class="eventsListContainer">
          <article class="eventArticle">
            <a class="eventArticleHeading" href="/events/summer-market"><h3>Summer market</h3></a>
            <div class="eventInfo"><div class="timeIcon"></div>16 juli<div>18:00–21:00</div></div>
            <div class="footerText">Town museum</div>
          </article>
        </div></main>
      `);
    }
    if (value === "https://www.simrishamn.se/events/summer-market") {
      return textResponse(value, `
        <h1>Summer market</h1>
        <span id="Datumochtid">Datum och tid</span><p>16 juli, 18.00–21.00</p>
        <p><strong>Evenemangsplats:</strong><br>Town museum</p>
        <p><strong>Adress:</strong><br>Museum street 1</p>
        <a href="https://www.google.com/maps/@55.556437,14.347752,200m">Map</a>
      `);
    }
    if (value === "https://www.visitystadosterlen.se/sitemap.xml") {
      return textResponse(value, `
        <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" generatedBy="WIX">
          <sitemap><loc>${wixChild}</loc><lastmod>2026-07-16</lastmod></sitemap>
        </sitemapindex>
      `);
    }
    if (value === wixChild) {
      return textResponse(value, `
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" generatedBy="WIX">
          <url><loc>${wixEvent}</loc><lastmod>2026-07-16</lastmod></url>
        </urlset>
      `);
    }
    if (value === wixEvent) {
      return textResponse(value, `
        <!doctype html><html lang="sv"><head>
          <meta name="generator" content="Wix.com Website Builder">
          <meta property="og:title" content="Harbour concert">
          <link rel="canonical" href="${wixEvent}">
        </head><body>
          <div data-testid="richTextElement"><h1>Harbour concert</h1></div><!--/$-->
          <div data-testid="richTextElement"><h2>När:</h2></div><!--/$-->
          <div data-testid="richTextElement"><p>torsdag 16 juli</p></div><!--/$-->
          <div data-testid="richTextElement"><h2>Var:</h2></div><!--/$-->
          <div data-testid="richTextElement"><p>Harbour hall<br>Harbour street 2<br>272 31 Simrishamn</p></div><!--/$-->
          <div data-testid="richTextElement"><h2>Öppettider</h2></div><!--/$-->
          <div data-testid="richTextElement"><p>19:00 - 21:00</p></div><!--/$-->
        </body></html>
      `);
    }
    throw new Error(`unexpected fixture URL: ${value}`);
  };

  const result = await collectAnchorEvents({
    anchor: { lat: 55.5566, lng: 14.35 },
    now: "2026-07-16T15:30:00.000Z",
    registry,
    fetcher,
  });

  assert.deepEqual(
    result.feeds.map((feed) => [feed.id, feed.status, feed.event_rows]),
    [
      ["simrishamn-municipal-calendar", "ok", 1],
      ["visit-ystad-osterlen-calendar", "ok", 1],
    ],
  );
  assert.equal(result.acquisition.normalized_event_count, 2);
  assert.equal(result.acquisition.source_health.event_bearing_source_count, 2);
  assert.equal(result.acquisition.source_health.status, "healthy");
  assert.equal(result.tonight.some((event) => event.title === "Summer market"), true);
  assert.deepEqual(result.acquisition.rejection_summary, []);
  const harbour = result.tonight.find(event => event.title === "Harbour concert");
  assert.ok(harbour, "the mapless reviewed listing remains useful Pulse evidence");
  assert.equal(harbour.lat, null);
  assert.equal(harbour.lng, null);
  assert.equal(harbour.route_eligible, false);
  assert.equal(harbour.geographic_relevance, "source_scope");
  assert.equal(harbour.source_scope_verified, true);
});

function textResponse(url, body) {
  return {
    ok: true,
    status: 200,
    url,
    headers: { get: () => null },
    text: async () => body,
  };
}
