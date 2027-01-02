const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createOpenDataLoader,
  resolveDefaultOpenDataLoader,
  buildOverpassQuery,
  mapOverpassResponse,
  mapOsmElement,
  MAX_RADIUS_KM,
  REGIONAL_EXPANSION_RADIUS_KM,
  DEFAULT_USER_AGENT,
  normalizeRequestedIntents,
  supplyProfile,
  dayCapacityProfile,
} = require("../server/place-candidates/open-data-loader");
const { deriveSecondaryAnchors } = require("../server/place-candidates/spatial-scope");

// --- OSM element mapping ---------------------------------------------------

test("OSM element + wikidata tag yields two source families (map + open_knowledge)", () => {
  const record = mapOsmElement({
    type: "node",
    id: 42,
    lat: 41.9,
    lon: 12.5,
    tags: { name: "Belvedere", tourism: "viewpoint", wikidata: "Q123" },
  });
  assert.equal(record.id, "osm-node-42");
  assert.equal(record.type, "viewpoint");
  assert.deepEqual(record.sources.map((s) => s.family), ["map", "open_knowledge"]);
  // open_knowledge is NOT community — must not inherit community/local calibration
  assert.ok(!record.sources.some((s) => s.family === "community"));
  assert.match(record.sources[1].url, /wikidata\.org\/wiki\/Q123/);
});

test("OSM element without wikidata stays single-family (will be gated out downstream)", () => {
  const record = mapOsmElement({
    type: "node",
    id: 43,
    lat: 41.9,
    lon: 12.5,
    tags: { name: "Lone Cafe", amenity: "cafe" },
  });
  assert.deepEqual(record.sources.map((s) => s.family), ["map"]);
});

test("OSM place website is preserved only as source-owned scout metadata", () => {
  const record = mapOsmElement({
    type: "node",
    id: 45,
    lat: 41.9,
    lon: 12.5,
    tags: {
      name: "Independent Gallery",
      tourism: "gallery",
      "contact:website": "https://gallery.example/program",
    },
  });
  assert.equal(record.website, "https://gallery.example/program");

  const invalid = mapOsmElement({
    type: "node",
    id: 46,
    lat: 41.9,
    lon: 12.5,
    tags: {
      name: "Broken Link Gallery",
      tourism: "gallery",
      website: "javascript:alert(1)",
    },
  });
  assert.equal(invalid.website, undefined);
});

test("OSM opening_hours is preserved as bounded source-owned operational metadata", () => {
  const record = mapOsmElement({
    type: "node",
    id: 47,
    lat: 41.9,
    lon: 12.5,
    tags: {
      name: "Evening Gallery",
      tourism: "gallery",
      opening_hours: "  Tu-Su  10:00-22:00  ",
    },
  });
  assert.equal(record.opening_hours, "Tu-Su 10:00-22:00");

  const oversized = mapOsmElement({
    type: "node",
    id: 48,
    lat: 41.9,
    lon: 12.5,
    tags: { name: "Unbounded Hours", tourism: "gallery", opening_hours: "x".repeat(513) },
  });
  assert.equal(oversized.opening_hours, undefined);
});

test("OSM lifecycle and explicit closed schedules remain hard operational evidence", () => {
  const disused = mapOsmElement({
    type: "node",
    id: 49,
    lat: 41.9,
    lon: 12.5,
    tags: {
      name: "Former restaurant fixture",
      amenity: "restaurant",
      "disused:amenity": "restaurant",
    },
  });
  assert.equal(disused.operational_status, "inactive");
  assert.ok(disused.operational_reasons.includes("osm_lifecycle_disused"));

  const closed = mapOsmElement({
    type: "node",
    id: 54,
    lat: 41.9,
    lon: 12.5,
    tags: {
      name: "Explicitly closed fixture",
      amenity: "cafe",
      opening_hours: "closed",
    },
  });
  assert.equal(closed.operational_status, "inactive");
  assert.ok(closed.operational_reasons.includes("osm_opening_hours_explicitly_closed"));
});

test("OSM operational signals are generic and do not turn public spaces into businesses", () => {
  const active = mapOsmElement({
    type: "node",
    id: 55,
    lat: 41.9,
    lon: 12.5,
    tags: {
      name: "Independent cafe fixture",
      amenity: "cafe",
      website: "https://cafe.example/",
    },
  });
  assert.equal(active.operational_status, "source_indicated_active");
  assert.ok(active.operational_reasons.includes("operational_website_present"));

  const park = mapOsmElement({
    type: "node",
    id: 56,
    lat: 41.9,
    lon: 12.5,
    tags: { name: "Public park fixture", leisure: "park" },
  });
  assert.equal(park.operational_status, "unknown");
  assert.equal(park.type, "park");
});

test("broadened OSM coverage maps to existing recognized types (no new vocab, generic for every city)", () => {
  const cases = [
    [{ shop: "bakery" }, "cafe", "fika"],
    [{ shop: "coffee" }, "cafe", "fika"],
    [{ amenity: "ice_cream" }, "cafe", "fika"],
    [{ shop: "vintage" }, "vintage-shop", "vintage"],
    [{ leisure: "nature_reserve" }, "park", "green"],
    [{ amenity: "arts_centre" }, "gallery", "kultur"],
  ];
  for (const [tags, type, tag] of cases) {
    const record = mapOsmElement({ type: "node", id: 1, lat: 41.9, lon: 12.5, tags: { name: "X", ...tags } });
    assert.equal(record && record.type, type, JSON.stringify(tags));
    assert.ok(record.tags.includes(tag), `${JSON.stringify(tags)} carries ${tag}`);
  }
});

test("a malformed wikidata tag does not add a second source", () => {
  const record = mapOsmElement({
    type: "node",
    id: 44,
    lat: 41.9,
    lon: 12.5,
    tags: { name: "X", tourism: "viewpoint", wikidata: "not-an-entity" },
  });
  assert.deepEqual(record.sources.map((s) => s.family), ["map"]);
});

test("OSM brand tag yields chain:true + brand name; absence yields chain:false (#272)", () => {
  const chain = mapOsmElement({
    type: "node",
    id: 50,
    lat: 55.6,
    lon: 13.0,
    tags: { name: "Burger King", amenity: "fast_food", brand: "Burger King", "brand:wikidata": "Q177054" },
  });
  assert.equal(chain.chain, true);
  assert.equal(chain.brand, "Burger King");

  // brand:wikidata alone still marks a chain (some elements lack the text tag)
  const wikidataOnly = mapOsmElement({
    type: "node",
    id: 51,
    lat: 55.6,
    lon: 13.0,
    tags: { name: "Subway", amenity: "fast_food", "brand:wikidata": "Q244457" },
  });
  assert.equal(wikidataOnly.chain, true);
  assert.equal(wikidataOnly.brand, null);

  const local = mapOsmElement({
    type: "node",
    id: 52,
    lat: 55.6,
    lon: 13.0,
    tags: { name: "Orvars Korvar", amenity: "fast_food" },
  });
  assert.equal(local.chain, false);
  assert.equal(local.brand, null);

  // whitespace-only brand is not a chain signal
  const blank = mapOsmElement({
    type: "node",
    id: 53,
    lat: 55.6,
    lon: 13.0,
    tags: { name: "Kiosk", amenity: "cafe", brand: "   " },
  });
  assert.equal(blank.chain, false);
});

test("scenic place types beyond viewpoint are mapped to vocab-known scenic types (#273)", () => {
  const cases = [
    [{ leisure: "park" }, "park"],
    [{ leisure: "garden" }, "garden"],
    [{ historic: "castle" }, "castle"],
    [{ leisure: "marina" }, "promenade"],
    [{ man_made: "pier" }, "promenade"],
  ];
  for (const [tag, expectedType] of cases) {
    const record = mapOsmElement({ type: "node", id: 100, lat: 55.6, lon: 13.0, tags: { name: "X", ...tag } });
    assert.ok(record, `expected a record for ${JSON.stringify(tag)}`);
    assert.equal(record.type, expectedType, `${JSON.stringify(tag)} → ${expectedType}`);
  }
});

test("loader-emitted scenic types match the scenic intent (viewpoint covers, the rest are adjacent) (#273)", () => {
  const { matchCandidateToIntent } = require("../server/candidates/intent-vocabulary");
  // viewpoint is the canonical (covering) scenic type
  assert.equal(matchCandidateToIntent({ type: "viewpoint", tags: [] }, "scenic").level, "strong");
  // the broadened loader types are genuine-but-adjacent scenic matches — enough
  // to fill an otherwise-empty scenic role in the agnostic experiment, while a
  // viewpoint still outranks them. They must NOT have become strong (that would
  // change curated/citypack scoring).
  for (const type of ["park", "garden", "promenade", "castle"]) {
    const m = matchCandidateToIntent({ type, tags: [] }, "scenic");
    assert.ok(m.strength > 0, `${type} should at least adjacent-match scenic`);
    assert.notEqual(m.level, "strong", `${type} must stay adjacent, not strong (shared scoring unchanged)`);
  }
});

test("category-balanced selection keeps a scarce scenic record out of a food-dense response (#273)", () => {
  const elements = [];
  for (let i = 0; i < 40; i += 1) {
    elements.push({ type: "node", id: i, lat: 55.6, lon: 13.0, tags: { name: `Rest ${i}`, amenity: "restaurant" } });
  }
  // One park, last in the response — a naive head-of-list cap would drop it.
  elements.push({ type: "node", id: 999, lat: 55.6, lon: 13.0, tags: { name: "Kungsparken", leisure: "park" } });
  const out = mapOverpassResponse({ elements }, 25);
  assert.equal(out.length, 25);
  assert.ok(out.some((r) => r.type === "park"), "the lone park must survive category balancing");
});

test("balancing is a no-op when the response already fits the limit (#273)", () => {
  const elements = [
    { type: "node", id: 1, lat: 55.6, lon: 13.0, tags: { name: "A", amenity: "restaurant" } },
    { type: "node", id: 2, lat: 55.6, lon: 13.0, tags: { name: "B", leisure: "park" } },
  ];
  const out = mapOverpassResponse({ elements }, 25);
  assert.deepEqual(out.map((r) => r.id), ["osm-node-1", "osm-node-2"]); // order preserved
});

test("runtime mapping prefers active local non-chains and proximity within a category", () => {
  const elements = [
    { type: "node", id: 1, lat: 55.64, lon: 13.0, tags: { name: "Far chain", amenity: "restaurant", brand: "Chain", website: "https://chain.example" } },
    { type: "node", id: 2, lat: 55.601, lon: 13.0, tags: { name: "Near local", amenity: "restaurant", website: "https://local.example" } },
    { type: "node", id: 3, lat: 55.62, lon: 13.0, tags: { name: "Mid local", amenity: "restaurant", website: "https://mid.example" } },
  ];
  const out = mapOverpassResponse({ elements }, 2, { origin: { lat: 55.6, lng: 13.0 } });
  assert.deepEqual(out.map((record) => record.name), ["Near local", "Mid local"]);
});

test("records without a name or coordinates are dropped", () => {
  assert.equal(mapOsmElement({ type: "node", id: 1, lat: 1, lon: 1, tags: { tourism: "viewpoint" } }), null);
  assert.equal(mapOsmElement({ type: "node", id: 1, tags: { name: "X", tourism: "viewpoint" } }), null);
});

test("non-intent-mapped OSM tags are dropped", () => {
  assert.equal(
    mapOsmElement({ type: "node", id: 1, lat: 1, lon: 1, tags: { name: "Bench", amenity: "bench" } }),
    null,
  );
});

test("ways resolve coordinates from center", () => {
  const record = mapOsmElement({
    type: "way",
    id: 7,
    center: { lat: 41.9, lon: 12.5 },
    tags: { name: "Market Sq", amenity: "marketplace" },
  });
  assert.equal(record.id, "osm-way-7");
  assert.equal(record.lat, 41.9);
  assert.equal(record.type, "market");
});

test("a viewpoint with nothing but a name yields to one that says more, and stands where it is the only one", async () => {
  const view = (id, lat, tags) => ({ type: "node", id, lat, lon: 98.99, tags: { tourism: "viewpoint", ...tags } });
  const names = (elements, options) => mapOverpassResponse({ elements }, 25, options).map(record => record.name).sort();
  const firm = view(1, 18.795, { name: "Haulage firm", source: "survey", created_by: "editor", "check_date": "2019-09-23" });
  assert.deepEqual(names([firm, view(2, 18.798, { name: "View tower", direction: "360" })]), ["View tower"]);
  assert.deepEqual(names([firm, view(3, 18.83, { name: "Mountain view", ele: "900" })]), ["Haulage firm", "Mountain view"], "one 4 km away is no substitute");
  assert.deepEqual(names([firm, view(3, 18.83, { name: "Mountain view", ele: "900" })], { origin: { lat: 18.84, lng: 98.99 } }), ["Mountain view"], "unless it is the nearer of the two");
  assert.deepEqual(names([firm, view(4, 18.796, { name: "Another name" })]), ["Another name", "Haulage firm"]);
  // The same when a place is read, where the start is the place itself.
  const loader = createOpenDataLoader({ fetcher: async () => ({ ok: true, json: async () => ({ elements: [
    view(7, 18.761, { name: "chi" }), view(8, 18.798, { name: "View tower", direction: "360" })] }) }) });
  assert.deepEqual((await loader({ lat: 18.788, lng: 98.986 })).map(record => record.name), ["View tower"]);
  // Only viewpoints: a museum with nothing but a name is a museum all the same.
  const museum = id => ({ type: "node", id, lat: 18.795, lon: 98.99, tags: { tourism: "museum", name: `Museum ${id}` } });
  assert.deepEqual(names([museum(5), { ...museum(6), tags: { ...museum(6).tags, website: "https://museum.example" } }]), ["Museum 5", "Museum 6"]);
});

test("mapOverpassResponse dedupes by exact id and respects the limit", () => {
  const el = { type: "node", id: 9, lat: 1, lon: 1, tags: { name: "A", tourism: "viewpoint" } };
  const records = mapOverpassResponse({ elements: [el, el, { type: "node", id: 10, lat: 1, lon: 1, tags: { name: "B", amenity: "bar" } }] }, 25);
  assert.equal(records.length, 2); // duplicate id collapsed
  const limited = mapOverpassResponse({ elements: [el, { type: "node", id: 10, lat: 1, lon: 1, tags: { name: "B", amenity: "bar" } }] }, 1);
  assert.equal(limited.length, 1);
});

// --- loader: injection + fail closed --------------------------------------

test("no fetcher → no loader (honest fail closed)", () => {
  assert.equal(createOpenDataLoader({ fetcher: null }), null);
});

test("injected fetcher maps an Overpass payload into records (no live network)", async () => {
  let calledUrl = null;
  const fetcher = async (url, opts) => {
    calledUrl = url;
    assert.match(opts.body, /data=/); // posts the query
    return { ok: true, json: async () => ({ elements: [{ type: "node", id: 42, lat: 41.9, lon: 12.5, tags: { name: "V", tourism: "viewpoint", wikidata: "Q1" } }] }) };
  };
  const loader = createOpenDataLoader({ fetcher });
  const records = await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(records.length, 1);
  assert.equal(records[0].id, "osm-node-42");
  assert.ok(calledUrl.includes("overpass"));
});

test("loader sends an identifying User-Agent (Overpass returns 406 without one)", async () => {
  let capturedHeaders = null;
  const fetcher = async (_url, opts) => {
    capturedHeaders = opts.headers;
    return { ok: true, json: async () => ({ elements: [] }) };
  };
  const loader = createOpenDataLoader({ fetcher });
  await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(capturedHeaders["User-Agent"], DEFAULT_USER_AGENT);
  assert.match(capturedHeaders["User-Agent"], /^Parranda\/1\.0 \(\+https:\/\//);
  assert.equal(capturedHeaders.Accept, "application/json");

  let customHeaders = null;
  const custom = createOpenDataLoader({
    fetcher: async (_url, opts) => { customHeaders = opts.headers; return { ok: true, json: async () => ({ elements: [] }) }; },
    userAgent: "Parranda-Test/0.1 (+https://example.test)",
  });
  await custom({ lat: 41.9, lng: 12.5 });
  assert.equal(customHeaders["User-Agent"], "Parranda-Test/0.1 (+https://example.test)");
});

test("loader UA is identical to the resolver UA (one app identity, no ad-hoc strings)", () => {
  const resolver = require("../server/place-candidates/place-resolver");
  assert.equal(DEFAULT_USER_AGENT, resolver.DEFAULT_USER_AGENT);
});

test("client deadline stays above the declared Overpass query budget", () => {
  const {
    DEFAULT_TIMEOUT_MS,
    OVERPASS_QUERY_TIMEOUT_SECONDS,
  } = require("../server/place-candidates/open-data-loader");
  const query = buildOverpassQuery({ lat: 59.33, lng: 18.07, radiusM: 1500, limit: 25 });

  assert.match(query, new RegExp(`\\[timeout:${OVERPASS_QUERY_TIMEOUT_SECONDS}\\]`));
  assert.ok(
    DEFAULT_TIMEOUT_MS >= OVERPASS_QUERY_TIMEOUT_SECONDS * 1000 + 1000,
    `client deadline ${DEFAULT_TIMEOUT_MS}ms must exceed query budget ${OVERPASS_QUERY_TIMEOUT_SECONDS}s`,
  );
});

test("non-200 response fails closed with inspectable loader_error status", async () => {
  const loader = createOpenDataLoader({ fetcher: async () => ({ ok: false, status: 429 }) });
  const records = await loader({ lat: 1, lng: 1 });
  assert.deepEqual(records, []);
  assert.equal(records.loader_status, "error_failed_closed");
  assert.equal(records.loader_error, "http_non_200");
});

test("a thrown fetch error (incl. abort/timeout) fails closed with inspectable timeout/fetch status", async () => {
  const loader = createOpenDataLoader({
    fetcher: async () => {
      const error = new Error("AbortError");
      error.name = "AbortError";
      throw error;
    },
  });
  const records = await loader({ lat: 1, lng: 1 });
  assert.deepEqual(records, []);
  assert.equal(records.loader_status, "error_failed_closed");
  assert.equal(records.loader_error, "timeout_or_abort");
});

test("a JSON parse failure fails closed with inspectable parse status", async () => {
  const loader = createOpenDataLoader({
    fetcher: async () => ({ ok: true, json: async () => { throw new Error("bad json"); } }),
  });
  const records = await loader({ lat: 1, lng: 1 });
  assert.deepEqual(records, []);
  assert.equal(records.loader_status, "error_failed_closed");
  assert.equal(records.loader_error, "parse_error");
});

test("genuine empty Overpass response remains loaded:0, not loader_error", async () => {
  const loader = createOpenDataLoader({ fetcher: async () => ({ ok: true, json: async () => ({ elements: [] }) }) });
  const records = await loader({ lat: 1, lng: 1 });
  assert.deepEqual(records, []);
  assert.equal(records.loader_status, "loaded:0");
  assert.equal(records.loader_error, null);
});

test("invalid coordinates return no records without calling the fetcher", async () => {
  let called = false;
  const loader = createOpenDataLoader({ fetcher: async () => { called = true; return { ok: true, json: async () => ({}) }; } });
  assert.deepEqual(await loader({ lat: NaN, lng: 1 }), []);
  assert.equal(called, false);
});

// --- Overpass politeness: obey the provider's own slow-down signals ---------

function clockAt(start = 1_000_000) {
  const clock = { value: start, now: () => clock.value };
  return clock;
}
function headersOf(values = {}) {
  return { get: (name) => values[String(name).toLowerCase()] ?? null };
}
const EMPTY_OK = () => ({ ok: true, status: 200, json: async () => ({ elements: [] }) });
// Rich and varied, so a success never triggers a second, wider pass.
const RICH_KINDS = [{ amenity: "cafe" }, { amenity: "bar" }, { tourism: "museum" }, { leisure: "park" }];
const RICH_OK = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    elements: Array.from({ length: 15 }, (_, i) => ({
      type: "node", id: i + 1, lat: 41.9 + i * 0.001, lon: 12.5, tags: { name: `P${i}`, ...RICH_KINDS[i % RICH_KINDS.length] },
    })),
  }),
});

test("a 429 pauses the endpoint for Retry-After, then queries again", async () => {
  const clock = clockAt();
  let calls = 0;
  let limited = true;
  const loader = createOpenDataLoader({
    now: clock.now,
    fetcher: async () => {
      calls += 1;
      return limited ? { ok: false, status: 429, headers: headersOf({ "retry-after": "120" }) } : RICH_OK();
    },
  });
  assert.equal((await loader({ lat: 41.9, lng: 12.5 })).loader_status, "error_failed_closed");
  assert.equal(calls, 1);
  const paused = await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(paused.loader_error, "provider_rate_limited");
  assert.equal(calls, 1, "no query while the provider asked us to wait");
  limited = false;
  clock.value += 119_000;
  await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(calls, 1, "Retry-After is honoured to the second");
  clock.value += 2_000;
  assert.match((await loader({ lat: 41.9, lng: 12.5 })).loader_status, /^loaded:[1-9]/);
  assert.equal(calls, 2);
});

test("repeated rate limiting doubles the pause; success resets it", async () => {
  const clock = clockAt();
  let calls = 0;
  let status = 429;
  const loader = createOpenDataLoader({
    now: clock.now,
    fetcher: async () => {
      calls += 1;
      return status === 200 ? RICH_OK() : { ok: false, status, headers: headersOf() };
    },
  });
  await loader({ lat: 41.9, lng: 12.5 });
  clock.value += 61_000;
  await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(calls, 2, "first pause is a minute");
  clock.value += 61_000;
  await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(calls, 2, "second pause is longer");
  clock.value += 60_000;
  status = 200;
  await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(calls, 3);
  status = 504;
  await loader({ lat: 41.9, lng: 12.5 });
  clock.value += 61_000;
  await loader({ lat: 41.9, lng: 12.5 });
  assert.equal(calls, 5, "after a success the pause starts from a minute again");
});

test("a rejected client (406/403) is not retried for hours", async () => {
  const clock = clockAt();
  let calls = 0;
  const loader = createOpenDataLoader({
    now: clock.now,
    fetcher: async () => {
      calls += 1;
      return { ok: false, status: 406, headers: headersOf() };
    },
  });
  await loader({ lat: 41.9, lng: 12.5 });
  clock.value += 5 * 60 * 60 * 1000;
  assert.equal((await loader({ lat: 41.9, lng: 12.5 })).loader_error, "provider_rejected_client");
  assert.equal(calls, 1);
});

test("connect failure pauses the endpoint; unrelated upstream aborts and non-transient query errors do not", async () => {
  const connectFailure = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  for (const code of ["ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]) {
    const clock = clockAt();
    let calls = 0;
    const loader = createOpenDataLoader({ now: clock.now, fetcher: async () => { calls += 1; throw connectFailure(code); } });
    await loader({ lat: 41.9, lng: 12.5 });
    assert.equal((await loader({ lat: 41.9, lng: 12.5 })).loader_error, "provider_unreachable", code);
    assert.equal(calls, 1, code);
    clock.value += 5 * 60 * 1000 + 1;
    await loader({ lat: 41.9, lng: 12.5 });
    assert.equal(calls, 2, `${code} pause is bounded`);
  }
  const refusedViaAggregate = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new AggregateError([Object.assign(new Error("refused"), { code: "ECONNREFUSED" })]), {}),
  });
  let aggregateCalls = 0;
  const aggregate = createOpenDataLoader({ fetcher: async () => { aggregateCalls += 1; throw refusedViaAggregate; } });
  await aggregate({ lat: 41.9, lng: 12.5 });
  await aggregate({ lat: 41.9, lng: 12.5 });
  assert.equal(aggregateCalls, 1, "every address refused counts as refused");

  let calls = 0;
  const ordinary = createOpenDataLoader({
    fetcher: async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("AbortError"), { name: "AbortError" });
      if (calls === 2) throw new Error("socket hang up");
      return { ok: false, status: 400, headers: headersOf() };
    },
  });
  for (let i = 0; i < 4; i += 1) await ordinary({ lat: 41.9, lng: 12.5 });
  assert.equal(calls, 4, "unrelated aborts and invalid queries must not masquerade as endpoint outage");
});

test("at most one query per endpoint is in flight at a time", async () => {
  let active = 0;
  let peak = 0;
  const loader = createOpenDataLoader({
    fetcher: async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return EMPTY_OK();
    },
  });
  const results = await Promise.all([
    loader({ lat: 41.9, lng: 12.5 }),
    loader({ lat: 48.86, lng: 2.35 }),
    loader({ lat: 52.5, lng: 13.4 }),
  ]);
  assert.ok(results.every((records) => records.loader_status === "loaded:0"));
  assert.equal(peak, 1);
});

test("a query waiting for the slot is not sent once the provider has asked us to wait", async () => {
  let calls = 0;
  const loader = createOpenDataLoader({
    fetcher: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { ok: false, status: 429, headers: headersOf() };
    },
  });
  const [, queued] = await Promise.all([loader({ lat: 41.9, lng: 12.5 }), loader({ lat: 48.86, lng: 2.35 })]);
  assert.equal(calls, 1);
  assert.equal(queued.loader_error, "provider_rate_limited");
});

test("a paused endpoint does not pause a configured mirror", async () => {
  const calls = [];
  const loader = createOpenDataLoader({
    endpoints: ["https://m1/overpass", "https://m2/overpass"],
    fetcher: async (endpoint) => {
      calls.push(endpoint);
      return endpoint.includes("m1") ? { ok: false, status: 429, headers: headersOf() } : RICH_OK();
    },
  });
  await loader({ lat: 41.9, lng: 12.5 });
  await loader({ lat: 48.86, lng: 2.35 });
  assert.deepEqual(calls, ["https://m1/overpass", "https://m2/overpass", "https://m2/overpass"]);
});

// --- configurable Overpass mirror failover (deploy-set HA, default single) --

test("a configured mirror set fails over on error (HA) — second mirror rescues the load", async () => {
  const calls = [];
  // Rich, varied result so the load isn't thin (no aperture expansion muddying
  // the failover assertion).
  const kinds = [{ amenity: "cafe" }, { amenity: "bar" }, { tourism: "museum" }, { leisure: "park" }];
  const rich = { elements: Array.from({ length: 15 }, (_, i) => ({ type: "node", id: i + 1, lat: 41.9 + i * 0.001, lon: 12.5, tags: { name: `P${i}`, ...kinds[i % kinds.length] } })) };
  const fetcher = async (endpoint) => {
    calls.push(endpoint);
    if (calls.length === 1) throw new Error("primary cold/overloaded"); // first mirror down
    return { ok: true, json: async () => rich };
  };
  const loader = createOpenDataLoader({ fetcher, endpoints: ["https://m1/overpass", "https://m2/overpass"] });
  const records = await loader({ lat: 41.9, lng: 12.5 });
  assert.ok(records.length >= 12, "records recovered from the second mirror");
  assert.deepEqual(calls, ["https://m1/overpass", "https://m2/overpass"], "primary failed → fallback tried; rich → no expansion");
});

test("the DEFAULT endpoint set is primary-only — no failover to slow public mirrors", async () => {
  // Public fallback mirrors measured 60-77 s; defaulting to them only adds latency
  // for no rescue. Failover is opt-in via an explicit endpoints/PARRANDA_OVERPASS_ENDPOINTS.
  let calls = 0;
  const loader = createOpenDataLoader({ fetcher: async () => { calls += 1; throw new Error("down"); } });
  const records = await loader({ lat: 41.9, lng: 12.5 });
  assert.deepEqual(records, []);
  assert.equal(calls, 1, "default does not fan out to public fallback mirrors");
});

test("a genuine empty 200 does NOT fail over to the fallback mirror", async () => {
  const calls = [];
  const loader = createOpenDataLoader({
    endpoints: ["https://m1/overpass", "https://m2/overpass"],
    fetcher: async (endpoint) => { calls.push(endpoint); return { ok: true, json: async () => ({ elements: [] }) }; },
  });
  const records = await loader({ lat: 1, lng: 1 });
  assert.deepEqual(records, []);
  assert.equal(records.loader_status, "loaded:0");
  // Empty is a real answer, not a failover trigger → the fallback mirror is never hit.
  assert.ok(!calls.includes("https://m2/overpass"), "an empty 200 never fails over to another mirror");
  // (An empty first pass does trigger ONE wider-radius expansion — on the SAME primary.)
  assert.deepEqual(calls, ["https://m1/overpass", "https://m1/overpass"], "primary tried at default + expanded radius, no fallover");
});

// --- thin-city aperture expansion (supply density) -------------------------

// A fetcher whose result depends on the query radius (the body is url-encoded, so
// decode before matching). Rich only at the wider 3 km radius.
function radiusVaryingFetcher({ thin, rich }) {
  let calls = 0;
  const kinds = [{ amenity: "cafe" }, { amenity: "restaurant" }, { amenity: "bar" }, { tourism: "museum" }, { leisure: "park" }];
  const els = (n) => Array.from({ length: n }, (_, i) => ({ type: "node", id: i + 1, lat: 1 + i * 0.001, lon: 1, tags: { name: `P${i}`, ...kinds[i % kinds.length] } }));
  const fetcher = async (_url, opts) => {
    calls += 1;
    const wide = /around:3000/.test(decodeURIComponent(opts.body));
    return { ok: true, json: async () => ({ elements: els(wide ? rich : thin) }) };
  };
  fetcher.calls = () => calls;
  return fetcher;
}

test("a THIN first pass expands the radius once and keeps the richer wider result", async () => {
  const fetcher = radiusVaryingFetcher({ thin: 5, rich: 20 });
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({ lat: 59.44, lng: 24.75 });
  assert.equal(records.length, 20, "the wider pass's richer supply is returned");
  assert.equal(records.loader_status, "loaded:20");
  assert.equal(fetcher.calls(), 2, "one expansion query, not more");
});

test("a RICH first pass never expands (no wasted second query)", async () => {
  const fetcher = radiusVaryingFetcher({ thin: 5, rich: 20 });
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({ lat: 41.9, lng: 12.5 }); // first pass = 25 (rich) below
  // Force a rich first pass by making both radii rich:
  const richFetcher = radiusVaryingFetcher({ thin: 25, rich: 25 });
  const richLoader = createOpenDataLoader({ fetcher: richFetcher, endpoint: "https://x/overpass" });
  const rich = await richLoader({ lat: 41.9, lng: 12.5 });
  assert.equal(rich.length, 25);
  assert.equal(richFetcher.calls(), 1, "a rich first pass is not expanded");
  void records;
});

test("a rich but geographically compressed pool expands once for the requested walking-day capacity", async () => {
  const radii = [];
  const kinds = [
    { tourism: "museum" },
    { amenity: "restaurant" },
    { leisure: "park" },
    { amenity: "bar" },
  ];
  const fetcher = async (_url, options) => {
    const radius = Number(decodeURIComponent(options.body).match(/around:(\d+)/)?.[1]);
    radii.push(radius);
    const wide = radius === 3000;
    const elements = Array.from({ length: 25 }, (_, index) => ({
      type: "node",
      id: index + 1 + (wide ? 100 : 0),
      lat: wide
        ? 59.3 + (index === 0 ? -0.018 : index === 1 ? 0.018 : (index % 5) * 0.001)
        : 59.3 + (index % 5) * 0.0002,
      lon: 18 + (wide ? (index % 3) * 0.002 : (index % 3) * 0.0002),
      tags: { name: `P${index}`, ...kinds[index % kinds.length] },
    }));
    return { ok: true, json: async () => ({ elements }) };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 59.3,
    lng: 18,
    walkingTargetBand: { targetKm: 6, floorKm: 3.6, ceilingKm: 7.08 },
  });

  assert.deepEqual(radii, [1500, 3000]);
  assert.equal(records.loader_metadata.expansion_trigger, "walking_target_capacity_gap");
  assert.equal(records.loader_metadata.expansion_applied, true);
  assert.equal(records.loader_metadata.initial_day_capacity.can_support_target, false);
  assert.equal(records.loader_metadata.selected_day_capacity.can_support_target, true);
  assert.ok(records.loader_metadata.selected_day_capacity.candidate_span_km >= 3.6);
});

test("a rich pool with enough independent span does not expand for a short walking day", async () => {
  let calls = 0;
  const kinds = [{ tourism: "museum" }, { amenity: "restaurant" }, { leisure: "park" }];
  const fetcher = async () => {
    calls += 1;
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 25 }, (_, index) => ({
          type: "node",
          id: index + 1,
          lat: 59.3 + (index === 0 ? -0.012 : index === 1 ? 0.012 : 0),
          lon: 18 + (index % 4) * 0.001,
          tags: { name: `P${index}`, ...kinds[index % kinds.length] },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 59.3,
    lng: 18,
    walkingTargetBand: { targetKm: 4, floorKm: 2.4, ceilingKm: 4.72 },
  });

  assert.equal(calls, 1);
  assert.equal(records.loader_metadata.expansion_trigger, null);
  assert.equal(records.loader_metadata.selection_reason, "expansion_not_needed");
  assert.equal(records.loader_metadata.selected_day_capacity.can_support_target, true);
});

test("a far chain does not prove walking-day capacity or make a wider pool win", async () => {
  const radii = [];
  const kinds = [{ tourism: "museum" }, { amenity: "restaurant" }, { leisure: "park" }];
  const fetcher = async (_url, options) => {
    const radius = Number(decodeURIComponent(options.body).match(/around:(\d+)/)?.[1]);
    radii.push(radius);
    const wide = radius === 3000;
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: wide ? 25 : 18 }, (_, index) => ({
          type: "node",
          id: index + 1 + (wide ? 100 : 0),
          lat: 59.3 + (wide && index === 0 ? 0.04 : (index % 5) * 0.0002),
          lon: 18 + (index % 3) * 0.0002,
          tags: {
            name: `P${index}`,
            ...kinds[index % kinds.length],
            ...(wide && index === 0 ? { brand: "Far Chain" } : {}),
          },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 59.3,
    lng: 18,
    walkingTargetBand: { targetKm: 6, floorKm: 3.6, ceilingKm: 7.08 },
  });

  assert.deepEqual(radii, [1500, 3000]);
  assert.equal(records.loader_metadata.expansion_trigger, "walking_target_capacity_gap");
  assert.equal(records.loader_metadata.expansion_applied, false);
  assert.equal(records.loader_metadata.selection_reason, "wider_supply_not_richer");
  assert.equal(records.loader_metadata.selected_day_capacity.can_support_target, false);
});

test("day capacity is coordinate- and category-based, not record-count or chain-based", () => {
  const records = [
    { id: "museum", type: "museum", lat: 1, lng: 1, chain: false, operational_status: "unknown" },
    { id: "food", type: "restaurant", lat: 1.03, lng: 1, chain: false, operational_status: "unknown" },
    { id: "park", type: "park", lat: 1.015, lng: 1.01, chain: false, operational_status: "unknown" },
    { id: "chain", type: "bar", lat: 1.2, lng: 1, chain: true, operational_status: "unknown" },
  ];
  const profile = dayCapacityProfile(records, {
    origin: { lat: 1, lng: 1 },
    walkingTargetBand: { targetKm: 6, floorKm: 3.6, ceilingKm: 7.08 },
  });

  assert.equal(profile.independent_candidate_count, 3);
  assert.equal(profile.category_count, 3);
  assert.equal(profile.can_support_target, false, "the remote chain cannot mint capacity");
});

test("expansion is kept ONLY when actually richer — else the first pass stands", async () => {
  const fetcher = radiusVaryingFetcher({ thin: 4, rich: 3 }); // wider is NOT richer
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({ lat: 1, lng: 1 });
  assert.equal(records.length, 4, "the (better) first pass is kept");
  assert.equal(fetcher.calls(), 2, "it still tried the wider radius once");
});

test("a thin pass caused by few CATEGORIES (not few records) still expands", async () => {
  // 15 records but all one type → thin by category even though count is high.
  let calls = 0;
  const fetcher = async (_url, opts) => {
    calls += 1;
    const wide = /around:3000/.test(decodeURIComponent(opts.body));
    const n = wide ? 8 : 15;
    const tag = wide ? (i) => [{ amenity: "cafe" }, { amenity: "bar" }, { tourism: "museum" }][i % 3] : () => ({ amenity: "cafe" });
    const els = Array.from({ length: n }, (_, i) => ({
      type: "node",
      id: i + 1 + (wide ? 100 : 0),
      lat: 1 + i * 0.001,
      lon: 1,
      tags: { name: `P${i}`, ...tag(i) },
    }));
    return { ok: true, json: async () => ({ elements: els }) };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({ lat: 1, lng: 1 });
  assert.equal(calls, 2, "single-category first pass is thin → expands for variety");
  assert.ok(records.some((r) => r.type === "bar") && records.some((r) => r.type === "museum"), "the wider pass added variety");
});

test("requested preference gaps trigger one bounded regional query and prefer newly covered supply", async () => {
  const radii = [];
  const queries = [];
  const fetcher = async (_url, opts) => {
    const body = decodeURIComponent(opts.body);
    queries.push(body);
    const radius = Number(body.match(/around:(\d+)/)?.[1]);
    radii.push(radius);
    const kinds = radius === REGIONAL_EXPANSION_RADIUS_KM * 1000
      ? [{ amenity: "restaurant" }, { shop: "second_hand" }, { tourism: "museum" }]
      : [{ amenity: "restaurant" }, { amenity: "cafe" }, { tourism: "museum" }];
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 18 }, (_, index) => ({
          type: "node",
          id: index + 1 + (radius === REGIONAL_EXPANSION_RADIUS_KM * 1000 ? 100 : 0),
          lat: 55.6 + index * 0.001,
          lon: 13,
          tags: { name: `P${index}`, ...kinds[index % kinds.length] },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 55.6,
    lng: 13,
    requestedIntents: ["second hand"],
    anchorMode: "place",
  });

  assert.deepEqual(radii, [1500, 5000]);
  assert.match(queries[1], /shop"="second_hand/);
  assert.doesNotMatch(queries[1], /amenity"="restaurant/);
  assert.ok(records.some((record) => record.type === "restaurant"), "local food supply survives the targeted wider merge");
  assert.ok(records.some((record) => record.type === "vintage-shop"));
  assert.equal(records.loader_metadata.expansion_trigger, "requested_intent_gap");
  assert.equal(records.loader_metadata.selected_radius_km, 5);
  assert.deepEqual(records.loader_metadata.expansion_query_intents, ["second_hand"]);
  assert.deepEqual(records.loader_metadata.selected_profile.requested_intents_missing, []);
});

test("a simultaneous intent and walking-capacity gap uses one broad query and requires real improvement", async () => {
  const queries = [];
  const fetcher = async (_url, options) => {
    const query = decodeURIComponent(options.body);
    queries.push(query);
    const radius = Number(query.match(/around:(\d+)/)?.[1]);
    const wide = radius === 5000;
    const kinds = wide
      ? [{ tourism: "viewpoint" }, { amenity: "restaurant" }, { tourism: "museum" }, { amenity: "bar" }]
      : [{ amenity: "restaurant" }, { tourism: "museum" }, { amenity: "bar" }];
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 25 }, (_, index) => ({
          type: "node",
          id: index + 1 + (wide ? 100 : 0),
          lat: 59.3 + (wide && index === 0 ? -0.02 : wide && index === 1 ? 0.02 : (index % 5) * 0.0002),
          lon: 18 + (index % 3) * 0.0002,
          tags: { name: `P${index}`, ...kinds[index % kinds.length] },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 59.3,
    lng: 18,
    requestedIntents: ["views"],
    walkingTargetBand: { targetKm: 6, floorKm: 3.6, ceilingKm: 7.08 },
  });

  assert.equal(queries.length, 2);
  assert.match(queries[1], /amenity"="restaurant/, "combined repair keeps broad day-building families");
  assert.match(queries[1], /leisure"="park/);
  assert.equal(records.loader_metadata.expansion_trigger, "requested_intent_and_capacity_gap");
  assert.deepEqual(records.loader_metadata.expansion_query_intents, []);
  assert.equal(records.loader_metadata.selected_day_capacity.can_support_target, true);
  assert.ok(records.loader_metadata.selected_profile.requested_intents_covered.includes("scenic"));
});

test("an adjacent intent match does not stop discovery of a stronger requested role match", async () => {
  const radii = [];
  const fetcher = async (_url, opts) => {
    const radius = Number(decodeURIComponent(opts.body).match(/around:(\d+)/)?.[1]);
    radii.push(radius);
    const tags = radius === 1500 ? { tourism: "viewpoint" } : { leisure: "park" };
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 15 }, (_, index) => ({
          type: "node",
          id: index + 1 + (radius === 1500 ? 0 : 100),
          lat: 59.3 + index * 0.001,
          lon: 18,
          tags: { name: `P${index}`, ...tags },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({ lat: 59.3, lng: 18, requestedIntents: ["green"] });

  assert.deepEqual(radii, [1500, 5000]);
  assert.ok(records.some((record) => record.type === "park"));
  assert.deepEqual(records.loader_metadata.initial_profile.requested_intents_partial, ["green"]);
  assert.deepEqual(records.loader_metadata.selected_profile.requested_intents_covered, ["green"]);
});

test("severely sparse supply reaches 5 km, while ordinary thin supply stays at 3 km", async () => {
  const run = async (firstCount) => {
    const radii = [];
    const fetcher = async (_url, opts) => {
      const radius = Number(decodeURIComponent(opts.body).match(/around:(\d+)/)?.[1]);
      radii.push(radius);
      const count = radius === 1500 ? firstCount : 10;
      return {
        ok: true,
        json: async () => ({
          elements: Array.from({ length: count }, (_, index) => ({
            type: "node",
            id: index + 1,
            lat: 43.7 + index * 0.001,
            lon: 4.8,
            tags: { name: `P${index}`, ...(index % 2 ? { amenity: "cafe" } : { tourism: "museum" }) },
          })),
        }),
      };
    };
    const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
    const records = await loader({ lat: 43.7, lng: 4.8 });
    return { radii, records };
  };

  const severe = await run(3);
  assert.deepEqual(severe.radii, [1500, 5000]);
  assert.equal(severe.records.loader_metadata.expansion_trigger, "severely_sparse_supply");

  const thin = await run(6);
  assert.deepEqual(thin.radii, [1500, 3000]);
  assert.equal(thin.records.loader_metadata.expansion_trigger, "thin_supply");
});

test("adaptive expansion never repeats a custom base-radius query", async () => {
  const radii = [];
  const fetcher = async (_url, options) => {
    const query = decodeURIComponent(String(options.body || ""));
    radii.push(Number(query.match(/around:(\d+)/)?.[1]));
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 6 }, (_, index) => ({
          type: "node",
          id: index + 1,
          lat: 48.8 + index * 0.001,
          lon: 2.3,
          tags: { name: `P${index}`, amenity: "cafe" },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass", radiusKm: 4 });

  const records = await loader({ lat: 48.8, lng: 2.3 });

  assert.deepEqual(radii, [4000, 5000]);
  assert.equal(records.loader_metadata.attempted_radius_km, 5);
});

test("loader cache keys include normalized requested intents and preserve collection metadata", async () => {
  const keys = [];
  const cache = {
    async get(key, load) {
      keys.push(key);
      return load();
    },
  };
  const fetcher = async () => ({
    ok: true,
    json: async () => ({
      elements: Array.from({ length: 15 }, (_, index) => ({
        type: "node",
        id: index + 1,
        lat: 59.3 + index * 0.001,
        lon: 18,
        tags: { name: `P${index}`, ...(index % 2 ? { amenity: "restaurant" } : { tourism: "museum" }) },
      })),
    }),
  });
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass", cache });
  const food = await loader({ lat: 59.3, lng: 18, requestedIntents: ["food"] });
  await loader({ lat: 59.3, lng: 18, requestedIntents: ["second_hand"] });
  await loader({
    lat: 59.3,
    lng: 18,
    requestedIntents: ["food"],
    walkingTargetBand: { targetKm: 6, floorKm: 3.6, ceilingKm: 7.08 },
  });

  assert.equal(keys.length, 3);
  assert.notEqual(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2], "walking-day capacity is part of the loader cache contract");
  assert.equal(food.loader_metadata.requested_intents[0], "food");
});

test("requested intent normalization is canonical and source-location agnostic", () => {
  assert.deepEqual(normalizeRequestedIntents(["views", "grönt", "second hand", "culture"]), [
    "green",
    "museums",
    "scenic",
    "second_hand",
  ]);
  assert.deepEqual(supplyProfile([{ type: "park", tags: ["green"] }, { type: "restaurant", tags: ["mat"] }], ["scenic", "second_hand"]), {
    record_count: 2,
    category_count: 2,
    requested_intent_count: 2,
    requested_intents_covered: [],
    requested_intents_partial: ["scenic"],
    requested_intents_missing: ["second_hand"],
  });
});

test("a thin regional place may select one richer secondary cluster without merging distant records", async () => {
  const scope = {
    source: "test_resolver",
    kind: "region",
    bounds: { south: 55.3, north: 55.9, west: 14.0, east: 14.3 },
  };
  const primary = { lat: 55.6, lng: 14.15 };
  const secondary = deriveSecondaryAnchors(scope, primary)[0];
  const queries = [];
  const fetcher = async (_url, options) => {
    const query = decodeURIComponent(options.body);
    queries.push(query);
    const regional = (query.match(/around:3000/g) || []).length > 10;
    const center = regional ? secondary : primary;
    const count = regional ? 18 : 3;
    const kinds = regional
      ? [{ amenity: "restaurant" }, { tourism: "viewpoint" }, { tourism: "museum" }]
      : [{ amenity: "cafe" }];
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: count }, (_, index) => ({
          type: "node",
          id: index + 1 + (regional ? 100 : 0),
          lat: center.lat + index * 0.0001,
          lon: center.lng,
          tags: { name: `P${index}`, ...kinds[index % kinds.length] },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    ...primary,
    requestedIntents: ["food", "views"],
    anchorMode: "place",
    spatialScope: scope,
  });

  assert.equal(queries.length, 3, "base + one adaptive query + one combined regional query");
  assert.equal(records.loader_metadata.regional_scout.attempted, true);
  assert.equal(records.loader_metadata.regional_scout.selected_anchor, secondary.id);
  assert.equal(records.loader_metadata.selection_reason, "richer_regional_cluster");
  assert.equal(require('../server/place-candidates/source-url-evidence').publicSourceUrlsForRecords(records).size, records.length,
    "selected regional OSM rows retain their actual source destinations");
  assert.ok(records.every((record) => Math.abs(record.lat - secondary.lat) < 0.01));
  assert.equal(records.some((record) => Math.abs(record.lat - primary.lat) < 0.01), false, "primary and regional clusters are never merged");
});

test("a settlement keeps its primary zone even when resolver bounds are region-sized", async () => {
  const queries = [];
  const fetcher = async (_url, options) => {
    queries.push(decodeURIComponent(options.body));
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 3 }, (_, index) => ({
          type: "node",
          id: index + 1,
          lat: 48.1 + index * 0.0001,
          lon: 11.5,
          tags: { name: `Local ${index}`, amenity: "cafe" },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 48.1,
    lng: 11.5,
    requestedIntents: ["food", "views"],
    anchorMode: "place",
    spatialScope: {
      kind: "settlement",
      bounds: { south: 47.8, north: 48.4, west: 11.35, east: 11.65 },
    },
  });

  assert.equal(queries.length, 2, "base plus normal same-anchor adaptive query only");
  assert.equal(records.loader_metadata.regional_scout.attempted, false);
  assert.equal(records.loader_metadata.regional_scout.reason, "primary_zone_preserved");
  assert.equal(records.loader_metadata.regional_scout.selected_anchor, "primary");
  assert.ok(records.every((record) => Math.abs(record.lat - 48.1) < 0.01));
});

test("rich primary supply skips regional scouting even when resolver bounds are available", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 18 }, (_, index) => ({
          type: "node",
          id: index + 1,
          lat: 43.7 + index * 0.0001,
          lon: 4.8,
          tags: { name: `P${index}`, ...[{ amenity: "restaurant" }, { tourism: "viewpoint" }, { tourism: "museum" }][index % 3] },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 43.7,
    lng: 4.8,
    requestedIntents: ["food", "views"],
    anchorMode: "place",
    spatialScope: { kind: "region", bounds: { south: 43.5, north: 43.9, west: 4.6, east: 5.0 } },
  });

  assert.equal(calls, 1);
  assert.equal(records.loader_metadata.regional_scout.attempted, false);
  assert.equal(records.loader_metadata.regional_scout.reason, "primary_supply_sufficient");
});

test("exact coordinates ignore even resolver-shaped regional scope", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 3 }, (_, index) => ({
          type: "node",
          id: index + 1,
          lat: 55.6 + index * 0.0001,
          lon: 14.15,
          tags: { name: `P${index}`, amenity: "cafe" },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 55.6,
    lng: 14.15,
    requestedIntents: ["food"],
    anchorMode: "coordinates",
    spatialScope: { kind: "region", bounds: { south: 55.3, north: 55.9, west: 14, east: 14.3 } },
  });

  assert.equal(calls, 2, "only the normal exact-anchor adaptive query may run");
  assert.equal(records.loader_metadata.spatial_scope, null);
  assert.equal(records.loader_metadata.regional_scout, undefined);
});

test("a failed regional scout keeps the honest primary cluster", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    if (calls === 3) return { ok: false, status: 503 };
    return {
      ok: true,
      json: async () => ({
        elements: Array.from({ length: 3 }, (_, index) => ({
          type: "node",
          id: index + 1,
          lat: 55.6 + index * 0.0001,
          lon: 14.15,
          tags: { name: `Primary ${index}`, amenity: "cafe" },
        })),
      }),
    };
  };
  const loader = createOpenDataLoader({ fetcher, endpoint: "https://x/overpass" });
  const records = await loader({
    lat: 55.6,
    lng: 14.15,
    requestedIntents: ["food", "views"],
    anchorMode: "place",
    spatialScope: { kind: "region", bounds: { south: 55.3, north: 55.9, west: 14, east: 14.3 } },
  });

  assert.equal(calls, 3);
  assert.equal(records.loader_metadata.regional_scout.attempted, true);
  assert.equal(records.loader_metadata.regional_scout.status, "error_failed_closed");
  assert.equal(records.loader_metadata.regional_scout.reason, "primary_cluster_retained");
  assert.equal(records.loader_metadata.regional_scout.selected_anchor, "primary");
  assert.ok(records.every((record) => Math.abs(record.lat - 55.6) < 0.01));
});

// --- bounded query ---------------------------------------------------------

test("the Overpass query is bounded by radius and uses per-category out budgets (#273)", () => {
  const q = buildOverpassQuery({ lat: 41.9, lng: 12.5, radiusM: 1000, limit: 25 });
  assert.match(q, /around:1000,41\.9,12\.5/);
  // Per-category set + out (so area-typed scenic ways are not starved by nodes).
  assert.match(q, /->\.c0;\.c0 out center \d+;/);
  assert.ok((q.match(/out center \d+;/g) || []).length >= 2, "multiple category out budgets");
  // Scenic and food tags are both present.
  assert.match(q, /leisure"="park"/);
  assert.match(q, /amenity"="restaurant"/);
});

test("radius and limit are clamped to safe maxima", async () => {
  let body = "";
  const fetcher = async (_url, opts) => {
    body = opts.body;
    return { ok: true, json: async () => ({ elements: [] }) };
  };
  const loader = createOpenDataLoader({ fetcher, radiusKm: 999, limit: 100000 });
  await loader({ lat: 41.9, lng: 12.5 });
  assert.ok(body.includes(`around%3A${MAX_RADIUS_KM * 1000}`) || decodeURIComponent(body).includes(`around:${MAX_RADIUS_KM * 1000}`));
});

// --- env-gated default -----------------------------------------------------

test("resolveDefaultOpenDataLoader is off unless explicitly enabled", () => {
  assert.equal(resolveDefaultOpenDataLoader({}), null);
  assert.equal(resolveDefaultOpenDataLoader({ PARRANDA_OPEN_DATA_LOADER: "no" }), null);
  // when enabled, returns a loader IF the runtime has a global fetch
  const enabled = resolveDefaultOpenDataLoader({ PARRANDA_OPEN_DATA_LOADER: "enabled" });
  assert.ok(enabled === null || typeof enabled === "function");
});
