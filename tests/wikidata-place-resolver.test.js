"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createWikidataPlaceResolver,
  firstEarthCoordinate,
  normalizeLanguages,
} = require("../server/place-candidates/wikidata-place-resolver");

function response(body, ok = true) {
  return { ok, status: ok ? 200 : 503, json: async () => body };
}

function coordinateClaim(lat, lng, globe = "http://www.wikidata.org/entity/Q2") {
  return {
    rank: "normal",
    mainsnak: { datavalue: { value: { latitude: lat, longitude: lng, globe } } },
  };
}

function populationClaim(amount) {
  return {
    rank: "preferred",
    mainsnak: { datavalue: { value: { amount: `+${amount}`, unit: "1" } } },
  };
}

function entity(id, label, lat, lng, language = "sv", population = null) {
  return {
    id,
    labels: { [language]: { language, value: label }, en: { language: "en", value: label } },
    claims: {
      P625: [coordinateClaim(lat, lng)],
      ...(population ? { P1082: [populationClaim(population)] } : {}),
    },
  };
}

function wikidataFetcher({ searches, entities, calls = [] }) {
  return async (rawUrl, options = {}) => {
    const url = new URL(rawUrl);
    const action = url.searchParams.get("action");
    calls.push({ action, language: url.searchParams.get("language"), url: url.toString(), signal: options.signal });
    if (action === "wbsearchentities") {
      const language = url.searchParams.get("language");
      return response({ success: 1, search: searches[language] || [] });
    }
    if (action === "wbgetentities") return response({ success: 1, entities });
    return response({}, false);
  };
}

test("unique exact coordinate-bearing open-knowledge result becomes a conservative medium anchor", async () => {
  const calls = [];
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      calls,
      searches: {
        sv: [
          { id: "Q298465", label: "Österlen", match: { language: "sv", text: "Österlen" } },
          { id: "Q98746135", label: "Österlen", match: { language: "sv", text: "Österlen" } },
        ],
      },
      entities: {
        Q298465: entity("Q298465", "Österlen", 55.626388, 14.184722),
        Q98746135: { id: "Q98746135", labels: { sv: { value: "Österlen" } }, claims: {} },
      },
    }),
  });

  const result = await resolver("Österlen", { language: "sv" });

  assert.deepEqual(result, [{
    label: "Österlen",
    lat: 55.626388,
    lng: 14.184722,
    provenance: "wikidata_open_knowledge",
    attribution: "Wikidata contributors",
    license: "CC0-1.0",
    source_tier: "inferred",
    wikidata_ref: "Q298465",
    confidence: "medium",
  }]);
  assert.deepEqual(calls.map((call) => call.action), ["wbsearchentities", "wbgetentities"]);
});

test("multiple exact coordinate-bearing entities remain ambiguous instead of selecting one", async () => {
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      searches: {
        en: [
          { id: "Q1", label: "Springfield", match: { language: "en", text: "Springfield" } },
          { id: "Q2", label: "Springfield", match: { language: "en", text: "Springfield" } },
        ],
      },
      entities: {
        Q1: entity("Q1", "Springfield", 39.8, -89.6, "en"),
        Q2: entity("Q2", "Springfield", 42.1, -72.5, "en"),
      },
    }),
    languages: ["en"],
  });

  const result = await resolver("Springfield", { language: "en" });

  assert.equal(result.length, 2);
  assert.deepEqual(result.map((candidate) => candidate.confidence), ["medium", "medium"]);
});

test("one nearby same-label cluster disambiguates distant namesakes without losing provider rank", async () => {
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      searches: {
        en: [
          { id: "Q727", label: "Amsterdam", match: { language: "en", text: "Amsterdam" } },
          { id: "Q3152900", label: "Amsterdam", match: { language: "en", text: "Amsterdam" } },
          { id: "Q9899", label: "Amsterdam", match: { language: "en", text: "Amsterdam" } },
        ],
      },
      entities: {
        Q727: entity("Q727", "Amsterdam", 52.36667, 4.88333, "en"),
        Q3152900: entity("Q3152900", "Amsterdam", -26.617, 30.667, "en"),
        Q9899: entity("Q9899", "Amsterdam", 52.36666, 4.88334, "en"),
      },
    }),
    languages: ["en"],
  });

  const result = await resolver("Amsterdam", { language: "en" });

  assert.deepEqual(result.map((candidate) => candidate.wikidata_ref), ["Q727", "Q3152900"]);
  assert.deepEqual(result.map((candidate) => candidate.confidence), ["medium", "low"]);
});

test("an extreme population difference can disambiguate exact distant namesakes conservatively", async () => {
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      searches: {
        en: [
          { id: "Q90", label: "Paris", match: { language: "en", text: "Paris" } },
          { id: "Q830149", label: "Paris", match: { language: "en", text: "Paris" } },
        ],
      },
      entities: {
        Q90: entity("Q90", "Paris", 48.8566, 2.3522, "en", 2100000),
        Q830149: entity("Q830149", "Paris", 33.6609, -95.5555, "en", 25000),
      },
    }),
    languages: ["en"],
  });

  const result = await resolver("Paris", { language: "en" });

  assert.deepEqual(result.map((candidate) => candidate.confidence), ["medium", "low"]);
  assert.equal(result[0].wikidata_ref, "Q90");
  assert.equal("population" in result[0], false, "population stays private resolution evidence");
});

const widely = (row, count) => ({ ...row, sitelinks: Object.fromEntries(Array.from({ length: count },
  (_, i) => [`${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}wiki`, { title: "x" }])) });
const twoCopenhagens = (city, hamlet) => createWikidataPlaceResolver({ fetcher: wikidataFetcher({
  searches: { sv: [
    { id: "Q1748", label: "Köpenhamn", description: "Danmarks huvudstad", match: { language: "sv", text: "Köpenhamn" } },
    { id: "Q24560418", label: "Köpenhamn", description: "ö i Finland", match: { language: "sv", text: "Köpenhamn" } },
  ] }, entities: { Q1748: city, Q24560418: hamlet } }) });

test("a capital is not held up by a hamlet of its name whose population nobody stated", async () => {
  const city = widely(entity("Q1748", "Köpenhamn", 55.676, 12.569, "sv", 660000), 200);
  const hamlet = widely(entity("Q24560418", "Köpenhamn", 63.78, 22.65), 2);
  const result = await twoCopenhagens(city, hamlet)("Köpenhamn", { language: "sv" });
  assert.deepEqual(result.filter(place => place.confidence === "medium").map(place => place.wikidata_ref), ["Q1748"]);
  assert.equal(result[0].languages, undefined, "the count is evidence, not a published fact");
});

test("two known places of one name stay a question, and each says which it is", async () => {
  const { resolveAgnosticIntake } = require("../server/planner/agnostic-place-intake");
  const city = widely(entity("Q1748", "Köpenhamn", 55.676, 12.569, "sv", 660000), 40);
  const other = widely(entity("Q24560418", "Köpenhamn", 63.78, 22.65), 30);
  const { intake } = await resolveAgnosticIntake({ placeQuery: "Köpenhamn", placeResolver: twoCopenhagens(city, other), placeLanguage: "sv" });
  assert.deepEqual(intake.blockers, ["ambiguous_place"]);
  assert.deepEqual(intake.candidates.map(({ title, context }) => [title, context]),
    [["Köpenhamn", "Danmarks huvudstad"], ["Köpenhamn", "ö i Finland"]]);
});

test("similarly sized distant namesakes remain ambiguous even with population evidence", async () => {
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      searches: {
        en: [
          { id: "Q10", label: "Shared", match: { language: "en", text: "Shared" } },
          { id: "Q20", label: "Shared", match: { language: "en", text: "Shared" } },
        ],
      },
      entities: {
        Q10: entity("Q10", "Shared", 39.8, -89.6, "en", 170000),
        Q20: entity("Q20", "Shared", 42.1, -72.5, "en", 120000),
      },
    }),
    languages: ["en"],
  });

  const result = await resolver("Shared", { language: "en" });

  assert.deepEqual(result.map((candidate) => candidate.confidence), ["medium", "medium"]);
});

test("extreme population evidence outranks a duplicated but much smaller namesake", async () => {
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      searches: {
        en: [
          { id: "Q1", label: "Example", match: { language: "en", text: "Example" } },
          { id: "Q2", label: "Example", match: { language: "en", text: "Example" } },
          { id: "Q3", label: "Example", match: { language: "en", text: "Example" } },
        ],
      },
      entities: {
        Q1: entity("Q1", "Example", 10, 10, "en", 9000),
        Q2: entity("Q2", "Example", 10.01, 10.01, "en", 10000),
        Q3: entity("Q3", "Example", 50, 20, "en", 500000),
      },
    }),
    languages: ["en"],
  });

  const result = await resolver("Example", { language: "en" });

  assert.deepEqual(result.map((candidate) => candidate.wikidata_ref), ["Q1", "Q3"]);
  assert.deepEqual(result.map((candidate) => candidate.confidence), ["low", "medium"]);
});

test("fuzzy coordinate-bearing hits stay low and never fabricate regional bounds", async () => {
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      searches: {
        en: [{ id: "Q3", label: "Österlen Line", match: { language: "en", text: "Österlen Line" } }],
      },
      entities: { Q3: entity("Q3", "Österlen Line", 55.7, 14.2, "en") },
    }),
    languages: ["en"],
  });

  const [candidate] = await resolver("Österlen", { language: "en" });

  assert.equal(candidate.confidence, "low");
  assert.equal("spatial_scope" in candidate, false);
});

test("request language is tried first and successful results are cached by query + language", async () => {
  const calls = [];
  const resolver = createWikidataPlaceResolver({
    fetcher: wikidataFetcher({
      calls,
      searches: { sv: [{ id: "Q4", label: "Testbygd", match: { language: "sv", text: "Testbygd" } }] },
      entities: { Q4: entity("Q4", "Testbygd", 57, 15) },
    }),
    languages: ["en", "sv"],
  });

  const first = await resolver("Testbygd", { language: "sv" });
  first.push({ tampered: true });
  const second = await resolver("  Testbygd  ", { language: "sv" });

  assert.equal(calls[0].language, "sv");
  assert.equal(calls.length, 2, "one search + one entity request; repeat uses cache");
  assert.equal(second.length, 1, "callers cannot mutate the cached value");
});

test("HTTP, malformed payload, non-Earth geometry, and invalid queries fail closed", async () => {
  const httpFailure = createWikidataPlaceResolver({ fetcher: async () => response({}, false) });
  assert.deepEqual(await httpFailure("Place"), []);

  const malformed = createWikidataPlaceResolver({ fetcher: async () => response({ nope: true }) });
  assert.deepEqual(await malformed("Place"), []);

  assert.equal(firstEarthCoordinate([coordinateClaim(10, 20, "http://www.wikidata.org/entity/Q111")]), null);
  assert.equal(firstEarthCoordinate([coordinateClaim(999, 20)]), null);

  let called = false;
  const resolver = createWikidataPlaceResolver({ fetcher: async () => { called = true; return response({}); } });
  assert.deepEqual(await resolver(" "), []);
  assert.deepEqual(await resolver("x".repeat(201)), []);
  assert.equal(called, false);
});

test("a transient entity-detail failure is not cached as a proven empty result", async () => {
  let detailCalls = 0;
  const resolver = createWikidataPlaceResolver({
    fetcher: async (rawUrl) => {
      const action = new URL(rawUrl).searchParams.get("action");
      if (action === "wbsearchentities") {
        return response({ search: [{ id: "Q5", label: "Region", match: { language: "en", text: "Region" } }] });
      }
      detailCalls += 1;
      if (detailCalls === 1) return response({}, false);
      return response({ entities: { Q5: entity("Q5", "Region", 48, 7, "en") } });
    },
    languages: ["en"],
  });

  assert.deepEqual(await resolver("Region", { language: "en" }), []);
  assert.equal((await resolver("Region", { language: "en" }))[0]?.wikidata_ref, "Q5");
  assert.equal(detailCalls, 2, "a failed detail lookup must be retried instead of cached as empty");
});

test("language normalization is generic, bounded, and adds English when capacity remains", () => {
  assert.deepEqual(normalizeLanguages(["SV", "fr", "sv", "bad value", "de", "es"]), ["sv", "fr", "de"]);
  assert.deepEqual(normalizeLanguages(["sv"]), ["sv", "en"]);
});

const countryClaim = (id, qualifiers) => ({ rank: "normal", mainsnak: { datavalue: { value: { id } } }, ...(qualifiers ? { qualifiers } : {}) });
function inCountry(row, ...claims) {
  row.claims.P17 = claims;
  return row;
}
const inArea = (row, id) => { row.claims.P131 = [countryClaim(id)]; return row; };
const twoValencias = () => ({
  Q8818: inArea(inCountry(entity("Q8818", "Valencia", 39.47, -0.376, "sv", 800_000), countryClaim("Q29")), "Q5720"),
  Q178114: inCountry(entity("Q178114", "Valencia", 10.17, -68, "sv", 1_400_000), countryClaim("Q717")),
  Q5720: { id: "Q5720", labels: { es: { value: "Comunitat Valenciana" } } },
  Q29: { id: "Q29", labels: { sv: { value: "Spanien" }, en: { value: "Spain" } }, aliases: { en: [{ value: "Kingdom of Spain" }] } },
  Q717: { id: "Q717", labels: { sv: { value: "Venezuela" }, en: { value: "Venezuela" } } },
});
// Answers only for the bare name, as the service does.
const byBareName = (entities, calls = []) => async (rawUrl) => {
  const url = new URL(rawUrl);
  calls.push(Object.fromEntries(url.searchParams));
  if (url.searchParams.get("action") === "wbgetentities") {
    return response({ entities: Object.fromEntries(url.searchParams.get("ids").split("|").map((id) => [id, entities[id]])) });
  }
  const asked = url.searchParams.get("search");
  return response({ search: Object.values(entities).filter((row) => row.claims?.P625 && row.labels.en.value === asked).map(({ id, labels }) => ({ id, label: labels.en.value, match: { text: labels.en.value, language: "en" } })) });
};

test("a name with its country is found by the name, in that country only", async () => {
  for (const [query, lat] of [["Valencia, Spanien", 39.47], ["Valencia, Comunitat Valenciana, Kingdom of Spain", 39.47], ["Valencia, Venezuela", 10.17]]) {
    const resolver = createWikidataPlaceResolver({ fetcher: byBareName(twoValencias()), languages: ["sv", "en"] });
    const { status, candidates } = await resolver.resolveWithStatus(query);
    assert.equal(status, "ok");
    assert.deepEqual(candidates.map((row) => [row.lat, row.confidence]), [[lat, "medium"]], query);
    assert.equal("countries" in candidates[0], false, "the evidence stays inside the resolver");
  }
});

test("a region between the name and the country must hold, or nothing is sure", async () => {
  const vegas = () => {
    const nevada = inCountry(entity("Q23768", "Las Vegas", 36.17, -115.14, "en", 640_000), countryClaim("Q30"));
    const town = inCountry(entity("Q985894", "Las Vegas", 35.59, -105.22, "en", 13_000), countryClaim("Q30"));
    return { Q23768: inArea(nevada, "Q1227"), Q985894: inArea(town, "Q495353"), Q30: { id: "Q30", labels: { en: { value: "USA" } } }, Q1227: { id: "Q1227", labels: { en: { value: "Nevada" } } },
      Q495353: { id: "Q495353", labels: { en: { value: "San Miguel County" } }, claims: { P131: [countryClaim("Q1522")] } }, Q1522: { id: "Q1522", labels: { en: { value: "State of New Mexico" } } } };
  };
  const ask = async (query) => (await createWikidataPlaceResolver({ fetcher: byBareName(vegas()), languages: ["en"] }).resolveWithStatus(query)).candidates.map((row) => [row.lat, row.confidence]);
  assert.deepEqual(await ask("Las Vegas, New Mexico, USA"), [[35.59, "medium"]]);
  assert.deepEqual(await ask("Las Vegas, Nevada, USA"), [[36.17, "medium"]]);
  assert.ok((await ask("Las Vegas, Oregon, USA")).every(([, confidence]) => confidence === "low"));
});

test("a place named with its city, not its country, is found by that city", async () => {
  const hub = inArea(inCountry(entity("Q112628482", "LxFactory", 38.70351, -9.17882, "en"), countryClaim("Q45")), "Q1017927");
  const named = (id, label, area) => ({ id, labels: { sv: { value: label } }, ...(area ? { claims: { P131: [countryClaim(area)] } } : {}) });
  const entities = { Q112628482: hub, Q45: named("Q45", "Portugal"), Q1017927: named("Q1017927", "Alcântara", "Q597"), Q597: named("Q597", "Lissabon") };
  // The source finds "LxFactory" for "LX Factory".
  const search = (url) => byBareName(entities)(String(url).replace("search=LX+Factory&", "search=LxFactory&"));
  const ask = async (query) => (await createWikidataPlaceResolver({ fetcher: search, languages: ["sv", "en"] }).resolveWithStatus(query)).candidates.map((row) => [row.lat, row.confidence]);
  assert.deepEqual(await ask("LX Factory, Lissabon"), [[38.70351, "medium"]]);
  assert.ok((await ask("LX Factory, Porto")).every(([, confidence]) => confidence === "low"), "another city confirms nothing");
});

test("a country the source does not confirm finds nothing, and a former one does not count", async () => {
  const entities = twoValencias();
  const resolver = createWikidataPlaceResolver({ fetcher: byBareName(entities), languages: ["sv", "en"] });
  assert.deepEqual(await resolver.resolveWithStatus("Valencia, Portugal"), { status: "ok", candidates: [] });
  inCountry(entities.Q8818, countryClaim("Q29", { P582: [{}] }));
  const later = createWikidataPlaceResolver({ fetcher: byBareName(entities), languages: ["sv", "en"] });
  assert.deepEqual((await later.resolveWithStatus("Valencia, Spanien")).candidates, []);
});

test("a country that could not be read is a failure, not an absence", async () => {
  const answer = byBareName(twoValencias());
  const resolver = createWikidataPlaceResolver({
    fetcher: async (url) => (new URL(url).searchParams.get("props") === "labels|aliases" ? response({}, false) : answer(url)), languages: ["sv", "en"],
  });
  assert.deepEqual(await resolver.resolveWithStatus("Valencia, Spanien"), { status: "unavailable", candidates: [] });
});

test("a link's OSM relation is confirmed by the one inhabited place that names it", async () => {
  const lisbon = (population, relation = "5400890") => {
    const row = entity("Q597", "Lissabon", 38.71, -9.14, "sv", population);
    row.claims.P402 = [{ rank: "normal", mainsnak: { datavalue: { value: relation } } }];
    return row;
  };
  const answering = (titles, row = lisbon(545_000)) => async (rawUrl) => {
    const { searchParams } = new URL(rawUrl);
    if (searchParams.get("list") !== "search") return response({ entities: { Q597: row } });
    assert.equal(searchParams.get("srsearch"), "haswbstatement:P402=5400890");
    return response({ query: { search: titles.map((title) => ({ title })) } });
  };
  const look = (fetcher, ref = "r5400890") => createWikidataPlaceResolver({ fetcher }).lookupRef(ref, { language: "sv" });

  const { status, candidate } = await look(answering(["Q597"]));
  assert.equal(status, "resolved");
  assert.deepEqual([candidate.label, candidate.osm_ref, candidate.confidence, candidate.lat], ["Lissabon", "relation/5400890", "medium", 38.71]);

  for (const [name, fetcher, ref] of [
    ["two records", answering(["Q597", "Q1"])], ["none", answering([])], ["another relation", answering(["Q597"], lisbon(545_000, "1"))],
    ["nobody lives there", answering(["Q597"], lisbon(null))], ["a node", async () => assert.fail("asked"), "n5400890"],
  ]) assert.deepEqual(await look(fetcher, ref), { status: "unavailable" }, name);
});

test("the map's own answer about an identity is never replaced", async () => {
  const { composePlaceResolvers } = require("../server/place-candidates/place-resolver");
  const answering = (status) => Object.assign(async () => [], { lookupRef: async () => ({ status }) });
  for (const [primary, expected] of [["resolved", "resolved"], ["not_found", "not_found"], ["unavailable", "fallback"]]) {
    assert.equal((await composePlaceResolvers(answering(primary), answering("fallback")).lookupRef("r1")).status, expected);
  }
});
