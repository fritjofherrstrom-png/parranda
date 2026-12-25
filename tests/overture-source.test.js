"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  OVERTURE_ATTRIBUTION_URL,
  buildOvertureQuery,
  categoryMapping,
  createOvertureSource,
  mapOvertureRow,
  resolveLatestOvertureRelease,
} = require("../server/place-candidates/overture-source");
const { composeOpenDataLoaders } = require("../server/place-candidates/open-data-loader");
const { mapRecordToCandidate } = require("../server/place-candidates/external-open-provider");
const fx = require("./helpers/dense-centre-fixture");

const ID = "06d8f8c3-fb2b-4680-a518-8df6bf53c0b9";

function row(overrides = {}) {
  return {
    id: ID,
    name: "Buhres på Kivik",
    category: "seafood_restaurant",
    category_hierarchy: overrides.category === undefined
      ? ["food_and_drink", "restaurant", "seafood_restaurant"] : [overrides.category],
    alternate: ["restaurant"],
    confidence: 0.998,
    operating_status: "open",
    websites: ["https://buhres.se/"],
    brand: null,
    licenses: ["CDLA-Permissive-2.0"],
    lat: 55.684,
    lng: 14.228,
    ...overrides,
  };
}

test("maps only structured travel categories into attributed open_directory records", () => {
  const mapped = mapOvertureRow(row());
  assert.equal(mapped.id, `overture-${ID}`);
  assert.equal(mapped.name, "Buhres på Kivik");
  assert.equal(mapped.type, "restaurant");
  assert.deepEqual(mapped.tags, ["mat"]);
  assert.deepEqual(mapped.sources, [{
    provider: "overture",
    family: "open_directory",
    tier: "inferred",
    url: OVERTURE_ATTRIBUTION_URL,
    license: "CDLA-Permissive-2.0",
  }]);
  assert.equal(mapped.website, "https://buhres.se/");
  assert.equal(mapped.operational_status, "source_indicated_active");
  assert.equal("confidence" in mapped, false, "source existence confidence gates rows but never becomes ranking power");
  assert.equal("alternate" in mapped, false, "raw provider taxonomy must not leak");
});

test("category mapping covers local food, culture, nature, markets and second hand without generic retail", () => {
  assert.equal(categoryMapping("scandinavian_restaurant").type, "restaurant");
  assert.equal(categoryMapping("restaurant", ["bakery"]).type, "restaurant", "primary category wins over alternate facets");
  assert.equal(categoryMapping("modern_art_museum").type, "museum");
  assert.equal(categoryMapping("national_park").type, "park");
  assert.equal(categoryMapping("farmers_market").type, "market");
  assert.equal(categoryMapping("antique_store").type, "vintage-shop");
  assert.equal(categoryMapping("home_goods_store", ["antique_store"]), null, "unsupported primary categories fail closed");
  assert.equal(categoryMapping("pharmacy"), null);
  assert.equal(categoryMapping("shopping_mall"), null);
  assert.equal(categoryMapping("tourist_attraction"), null, "generic attraction labels are not route evidence");
});

test("an unsupported primary category cannot borrow a route meaning from an alternate facet", () => {
  assert.equal(
    categoryMapping("playground", ["sports_and_recreation_venue", "park"]),
    null,
    "a playground must not become green space merely because park is an alternate facet",
  );
  assert.equal(
    mapOvertureRow(row({
      name: "Indoor activity fixture",
      category: "playground",
      alternate: ["sports_and_recreation_venue", "park"],
    })),
    null,
    "unsupported primary meaning fails closed before it reaches route selection",
  );
});

test("drops low-confidence, closed, unlocated, unnamed and unsupported rows", () => {
  assert.equal(mapOvertureRow(row({ confidence: 0.7 })), null);
  assert.equal(mapOvertureRow(row({ operating_status: "closed_permanently" })), null);
  assert.equal(mapOvertureRow(row({ lat: null })), null);
  assert.equal(mapOvertureRow(row({ name: "" })), null);
  assert.equal(mapOvertureRow(row({ category: "pharmacy", alternate: [] })), null);
  assert.equal(mapOvertureRow(row({ licenses: [] })), null);
  assert.equal(mapOvertureRow(row({ licenses: ["future-unreviewed-license"] })), null);
});

test("primary-only deliberately loses legitimate alternate recall rather than inventing route evidence", () => {
  assert.equal(mapOvertureRow(row({ category: "bookstore", alternate: ["coffee_shop"] })), null,
    "a real bookstore/cafe may be useful, but this adapter has no display-only facet contract");
  const cafe = mapOvertureRow(row({ category: "coffee_shop", alternate: ["bookstore", "park"] }));
  assert.equal(cafe.type, "cafe");
  assert.deepEqual(cafe.tags, ["fika", "coffee"], "alternate facets cannot silently add exact culture/green");
  for (const category of [null, undefined, "", "unknown_category"]) {
    assert.equal(mapOvertureRow(row({ category, alternate: ["park"] })), null);
  }
});

test("preserves the closed per-row Overture license set without raw source metadata", () => {
  assert.equal(
    mapOvertureRow(row({ licenses: ["Apache-2.0"] })).sources[0].license,
    "Apache-2.0",
  );
  assert.equal(
    mapOvertureRow(row({ licenses: ["CDLA-Permissive-2.0", "Apache-2.0", "Apache-2.0"] })).sources[0].license,
    "Apache-2.0 + CDLA-Permissive-2.0",
  );
});

test("the GeoParquet query is release-validated, bbox-bounded, filtered and capped", () => {
  const sql = buildOvertureQuery({
    release: "2026-08-19.0",
    lat: 55.68,
    lng: 14.23,
    radiusKm: 5,
    rowLimit: 9000,
  });
  assert.match(sql, /release\/2026-08-19\.0\/theme=places\/type=place\/\*/);
  assert.match(sql, /bbox\.ymin BETWEEN/);
  assert.match(sql, /bbox\.xmin BETWEEN/);
  assert.match(sql, /confidence >= 0\.950/);
  assert.match(sql, /taxonomy\.primary IN/);
  assert.match(sql, /taxonomy\.primary AS category/);
  assert.match(sql, /taxonomy\.hierarchy AS category_hierarchy/);
  assert.doesNotMatch(sql, /categories\.alternate|list_has_any|list_filter/,
    "acquisition must not spend its bounded row budget on alternate-only matches");
  assert.match(sql, /source -> source\.license/);
  assert.match(sql, /LIMIT 600$/);
  assert.equal(buildOvertureQuery({ release: "latest; DROP TABLE x", lat: 1, lng: 1 }), null);
  assert.equal(buildOvertureQuery({ release: "2026-08-19.0", lat: 91, lng: 1 }), null);
});

test("latest release resolution accepts the bounded STAC field and fails closed", async () => {
  assert.equal(await resolveLatestOvertureRelease({
    fetcher: async () => ({ ok: true, json: async () => ({ latest: "2026-08-19.0" }) }),
  }), "2026-08-19.0");
  assert.equal(await resolveLatestOvertureRelease({
    fetcher: async () => ({ ok: true, json: async () => ({ latest: "not-a-release" }) }),
  }), null);
  assert.equal(await resolveLatestOvertureRelease({ fetcher: async () => { throw new Error("offline"); } }), null);
});

test("source acquisition carries the lifecycle signal through release lookup and native query", async () => {
  const controller = new AbortController();
  let releaseSignal;
  let querySignal;
  const source = createOvertureSource({
    releaseResolver: async options => {
      releaseSignal = options.signal;
      return "2026-08-19.0";
    },
    queryRows: async (_sql, options) => {
      querySignal = options.signal;
      return [];
    },
  });

  await source({ lat: 55.68, lng: 12.57, signal: controller.signal });
  assert.equal(releaseSignal, controller.signal);
  assert.equal(querySignal, controller.signal);
});

test("source uses injected release/query seams, filters precisely and honors requested intent", async () => {
  let capturedSql = null;
  const source = createOvertureSource({
    releaseResolver: async () => "2026-08-19.0",
    queryRows: async (sql) => {
      capturedSql = sql;
      return [
        row({ id: "10000000-0000-0000-0000-000000000001", name: "Nearby Cafe", category: "cafe", lat: 55.6801 }),
        row({ id: "10000000-0000-0000-0000-000000000002", name: "Local Museum", category: "museum", lat: 55.681 }),
        row({ id: "10000000-0000-0000-0000-000000000003", name: "Pharmacy", category: "pharmacy", alternate: [] }),
      ];
    },
    limit: 2,
  });
  const records = await source({ lat: 55.68, lng: 14.23, requestedIntents: ["museums"] });
  assert.match(capturedSql, /read_parquet/);
  assert.deepEqual(records.map((record) => record.name), ["Local Museum", "Nearby Cafe"]);
});

test("an Overture record passes through the existing external evidence contract as one inferred family", () => {
  const candidate = mapRecordToCandidate({ key: "kivik" }, mapOvertureRow(row()), "2026-08-26T00:00:00Z", 0);
  assert.equal(candidate.city_pack_owned, false);
  assert.equal(candidate.trust.human_verified, false);
  assert.equal(candidate.source_family, "open_directory");
  assert.deepEqual([...new Set(candidate.evidence.map((item) => item.source_ref.source_family))], ["open_directory"]);
  assert.equal(candidate.website, "https://buhres.se/");
});

test("composed loader can serve cached Overture supply when Overpass failed", async () => {
  const osm = [];
  Object.defineProperty(osm, "loader_status", { value: "error_failed_closed" });
  Object.defineProperty(osm, "loader_error", { value: "timeout_or_abort" });
  const loader = composeOpenDataLoaders(
    async () => osm,
    null,
    { load: async () => [mapOvertureRow(row())] },
  );
  const records = await loader({ lat: 55.68, lng: 14.23 });
  assert.equal(records.length, 1);
  assert.equal(records.loader_status, "loaded:1");
  assert.equal(records.loader_error, "timeout_or_abort", "the rescued result must retain the primary outage fact");
});

test("a varied cached Overture reservoir rescues an outstanding Overpass within the bounded wait, spread across the walkable disc", async (t) => {
  // Synthetic dense centre through the real production SQL: the rescue must be
  // quick AND useful. A reservoir clustered within a few hundred metres (the
  // old nearest-600 window) returned fast but could not describe a 9 km day.
  const places = fx.generatePlaces();
  const dense = await fx.createOvertureQueryRows(places);
  t.after(() => dense.close());
  const request = {
    ...fx.ANCHOR,
    requestedIntents: ["food", "museums"],
    walkingTargetBand: fx.walkingBand(9),
  };
  const overtureRecords = await createOvertureSource({
    queryRows: dense.queryRows,
    releaseResolver: async () => "2026-08-19.0",
  })(request);
  let releasePrimary;
  const primary = new Promise((resolve) => { releasePrimary = resolve; });
  const loader = composeOpenDataLoaders(
    async () => primary,
    null,
    { eager: true, load: () => overtureRecords },
    null,
    { primaryWaitMs: 20 },
  );

  const started = Date.now();
  const result = await Promise.race([
    loader(request),
    new Promise((_, reject) => setTimeout(() => reject(new Error("waited_for_overpass")), 1000)),
  ]);
  assert.ok(Date.now() - started < 1000, "an outage costs the bounded wait, never the Overpass deadline");
  assert.equal(result.length, overtureRecords.length);
  assert.equal(result.loader_metadata.primary_collection, "background_refresh");
  const distances = result.map((record) => fx.distanceKm(fx.ANCHOR, record));
  assert.ok(Math.max(...distances) >= 2, `the rescued reservoir reaches the day's reach (${Math.max(...distances).toFixed(2)} km)`);
  for (const [innerKm, outerKm] of [[0, 0.5], [0.5, 1], [1, 1.5], [1.5, 2.25]]) {
    assert.ok(distances.some((km) => km >= innerKm && km < outerKm), `records ${innerKm}-${outerKm} km out`);
  }
  assert.ok(result.loader_metadata.selected_day_capacity.candidate_span_km >= 3,
    `span ${result.loader_metadata.selected_day_capacity.candidate_span_km} km`);
  releasePrimary([]);
});

test("a warm directory never pre-empts a map primary that answers within the bounded wait", async () => {
  const types = ["restaurant", "cafe", "museum"];
  const directory = Array.from({ length: 12 }, (_, index) => ({
    id: `overture-fast-${index}`,
    name: `Local ${index}`,
    type: types[index % types.length],
    lat: 55.68 + index / 10000,
    lng: 14.23 + index / 10000,
    tags: [],
    sources: [{ provider: "overture", family: "open_directory", tier: "inferred" }],
  }));
  const osm = Object.assign([{ id: "osm-node-1", name: "Mapped park", type: "park", lat: 55.681, lng: 14.231, tags: ["park"],
    sources: [{ provider: "osm", family: "map", tier: "inferred" }] }], { loader_status: "loaded:1" });
  const loader = composeOpenDataLoaders(
    () => new Promise((resolve) => setTimeout(() => resolve(osm), 30)),
    null,
    { eager: true, load: () => directory },
  );
  const result = await loader({ lat: 55.68, lng: 14.23 });
  assert.equal(result.length, 13, "the healthy primary's rows and the directory are merged");
  assert.ok(result.some((record) => record.id === "osm-node-1"));
  assert.notEqual(result.loader_metadata?.primary_collection, "background_refresh");
});

test("a directory-only park or bar gives way where the map has its own nearby, and serves where it has none", () => {
  const source = createOvertureSource({ queryRows: async () => [] });
  const at = { lat: 35.0, lng: 135.76 };
  const listed = (id, name, category, hierarchy, dLat = 0) => mapOvertureRow(row({ id: `0000000${id}-fb2b-4680-a518-8df6bf53c0b9`, name, category,
    category_hierarchy: [hierarchy], websites: [], lat: at.lat + dLat, lng: at.lng }));
  const hotel = listed(1, "The Royal Park Hotel", "park", "park");
  const office = listed(2, "Distillery Ltd", "wine_bar", "wine_bar");
  const confirmed = listed(3, "Maruyama Park", "park", "park", 0.004);
  const mapped = (id, name, type, dLat) => ({ id, name, type, lat: at.lat + dLat, lng: at.lng, tags: [],
    sources: [{ provider: "osm", family: "map", tier: "inferred", url: `https://www.openstreetmap.org/node/${id}` }] });
  const park = mapped("11", "Maruyama Park", "park", 0.004);
  const bars = [1, 2, 3, 4].map(n => mapped(`2${n}`, `Bar ${n}`, "bar", n / 1000));
  const names = corroborationRecords => source.select([hotel, office, confirmed], { ...at, corroborationRecords }).map(r => r.name).sort();
  assert.deepEqual(names([]), ["Distillery Ltd", "Maruyama Park", "The Royal Park Hotel"]);
  assert.deepEqual(names([park, ...bars]), ["Maruyama Park"]);
  assert.deepEqual(names([park, ...bars.slice(1)]), ["Distillery Ltd", "Maruyama Park"], "three bars are not a choice");
  assert.deepEqual(source.select([hotel, office], { ...at, corroborationRecords: [], knownRecords: [park] }).map(r => r.name),
    ["Distillery Ltd"], "a park another source knows counts when the map did not answer");
  assert.deepEqual(names([{ ...park, lat: at.lat + 0.05 }]), ["Distillery Ltd", "Maruyama Park", "The Royal Park Hotel"]);
  assert.deepEqual(source.select([hotel, office], { ...at, corroborationRecords: [park, ...bars], heldIds: [office.id] }).map(r => r.name),
    ["Distillery Ltd"], "what the reader kept stays");
  const gone = bars.map(bar => ({ ...bar, operational_status: "inactive" }));
  assert.deepEqual(names([park, ...gone]), ["Distillery Ltd", "Maruyama Park"], "bars that are gone are no choice");
});
