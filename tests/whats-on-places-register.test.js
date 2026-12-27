"use strict";

/** The open register of places: what it is asked, and what is taken from its rows. No network. */

const assert = require("node:assert/strict");
const test = require("node:test");
const { createPlacesRegister } = require("../server/whats-on/places-register");
const { createVenueTable, addressKey, nameKey } = require("../server/whats-on/venues");
const { createMapService } = require("../server/whats-on/sources");

const POINT = { lat: 57.7, lng: 11.97 };
const row = (name, extra = {}) => ({ name, confidence: 0.99, lat: 57.701, lng: 11.965, licenses: ["CDLA-Permissive-2.0"], street: null, postcode: null, websites: null, category: null, ...extra });
const registerOf = (rows, seen = []) => createPlacesRegister({ releaseResolver: async () => "2026-12-16.0", assetResolver: async () => ["s3://register/part-1"], pause: async () => {},
  queryRows: async (sql, options) => { seen.push({ sql, options }); return typeof rows === "function" ? rows(seen.length) : rows; } });
const ask = (name) => ({ id: `name:${nameKey(name)}`, name });

test("houses with a site of their own, one of each kind in turn, shared and foreign sites told apart", async () => {
  const seen = [];
  const houses = await registerOf([
    row("Jazz Bar", { category: "music_venue", websites: ["https://www.jazz.example/about/us"] }),
    row("Rock Hall", { category: "music_venue", websites: ["https://rock.example/"], lat: 57.71 }),
    row("Playhouse", { category: "theatre_venue", websites: ["http://play.example"] }),
    row("Opera", { category: "opera_and_ballet", websites: ["https://opera.example/"], lat: 57.72 }),
    row("Kino Nord", { category: "movie_theater", websites: ["https://kino.example/nord"] }),
    row("Kino Syd", { category: "movie_theater", websites: ["https://kino.example/syd"], lat: 57.68 }),
    row("Pavilion abroad", { category: "museum", websites: ["https://dac.example/"], confidence: 0.999 }), row("Danish Architecture Center", { category: "museum", websites: ["https://dac.example/"], confidence: 0.95 }),
    row("Only on social media", { category: "music_venue", websites: ["https://www.facebook.com/hall"] }),
    row("Only in an encyclopedia", { category: "museum", websites: ["https://en.wikipedia.org/wiki/Museum"] }),
    row("No licence", { category: "museum", websites: ["https://closed.example/"], licenses: ["Proprietary"] }),
  ], seen).houses(POINT);
  assert.deepEqual(houses.map(({ url, shows, at }) => [url, shows, Boolean(at)]), [
    ["https://www.jazz.example/", "music", true], ["http://play.example/", "stage", true], ["https://dac.example/", null, true], ["https://kino.example/nord", null, false],
    ["https://rock.example/", "music", true], ["https://opera.example/", "stage", true]]);
  assert.equal(houses[2].label, "Danish Architecture Center", "the name the site goes by");
  assert.equal(seen[0].options.background, true, "the day planner goes first");
  assert.match(seen[0].sql, /QUALIFY row_number\(\) OVER \(PARTITION BY CASE/, "a large city's concert halls leave room for its museums");
});

test("hundreds of names and doors are one question, and a name in two places is neither", async () => {
  const seen = [];
  const register = registerOf([
    row("Nefertiti", { street: "Hvitfeldtsplatsen 6", postcode: "411 20" }),
    row("Bar next door", { street: "Hvitfeldtsplatsen 6", postcode: "411 20", confidence: 0.6, lat: 57.7012 }),
    row("Folkets Hus"), row("Folkets Hus", { lat: 57.75 }),
    row("Röhsska museet", { lat: 57.6999, lng: 11.9733 }),
    row("Café", { street: "Potsdamer Str. 5", postcode: "10785", lat: 57.69 }), row("Kiosk", { street: "Potsdamer Str. 5", postcode: "12205", lat: 57.62 }),
  ], seen);
  const door = addressKey("Hvitfeldtsplatsen 6, 411 20, Göteborg"), long = addressKey("Potsdamer Straße 5, 10785 Berlin");
  const rows = [ask("Röhsska museet"), ask("Folkets Hus"), ask("L'Atelier d'été"), door, long];
  const found = await register.places({ point: POINT, rows });
  assert.equal(seen.length, 1);
  assert.match(seen[0].sql, /'l atelier d ete'/);
  assert.match(seen[0].sql, /'potsdamer str 5'/, "short and long spellings");
  assert.deepEqual(found.map((spot) => [spot.name || spot.street, spot.lat]), [["Röhsska museet", 57.6999], ["Hvitfeldtsplatsen", 57.701], [long.streets[0], 57.69]]);

  // What the register lacks is still asked of the map, once.
  const venues = createVenueTable({ city: { id: "x", ...POINT, names: ["Göteborg"] } });
  venues.learnAddresses(rows, found, { last: false });
  assert.equal(venues.venuePoint("Röhsska museet").lat, 57.6999);
  assert.equal(venues.addressPoint("Hvitfeldtsplatsen 6").lat, 57.701);
  assert.deepEqual([venues.addressKnown("name:folkets hus"), venues.notInRegister("name:folkets hus"), venues.venuePoint("Folkets Hus")], [false, true, null]);
  venues.learnAddresses([rows[1]], []);
  assert.deepEqual([venues.addressKnown("name:folkets hus"), venues.notInRegister("name:folkets hus")], [true, false]);
});

test("a question that gave way to a day being planned is asked again, another failure is not", async () => {
  const seen = [];
  const later = registerOf((turn) => { if (turn < 3) throw new Error(turn === 1 ? "overture_busy" : "overture_gave_way"); return [row("Röhsska museet")]; }, seen);
  assert.equal((await later.places({ point: POINT, rows: [ask("Röhsska museet")] })).length, 1);
  assert.equal(seen.length, 3);
  await assert.rejects(registerOf(() => { throw new Error("overture_timeout"); }).houses(POINT), /timeout/);
});

test("a city by the date line is asked for on both sides of it", async () => {
  const seen = [];
  await registerOf([], seen).houses({ lat: -18.1, lng: 179.99 });
  assert.match(seen[0].sql, /bbox\.xmin >= 179\.\d+ OR bbox\.xmin <= -179\.\d+/);
});

test("a map service that does not answer is left alone for a while", async () => {
  let now = 0, asked = 0;
  const service = createMapService({ now: () => now, fetcher: async () => { asked += 1; if (asked === 1) return new Response("", { status: 429 }); return new Response("{\"elements\":[]}"); } });
  await assert.rejects(service("a"), /http_429/);
  await assert.rejects(service("b"), /map_resting/);
  assert.equal(asked, 1);
  now += 21 * 60 * 1000;
  assert.deepEqual(await service("c"), { elements: [] });
});
