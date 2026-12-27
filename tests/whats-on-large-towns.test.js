"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { countryAround, largeTown, otherCountry, siteElsewhere } = require("../server/whats-on/large-towns");
const { rowsOf } = require("../scripts/build-large-towns");

const EDINBURGH = { lat: 55.95, lng: -3.19, names: ["Edinburgh"] };
const VIENNA = { lat: 48.21, lng: 16.37, names: ["Wien", "Vienna"] };

test("a site whose own address is in another town is that town's", () => {
  const club = "The Jam House, Birmingham. 3-5 St Pauls Square, Birmingham, B3 1QU. What's on in Birmingham this New Year";
  assert.equal(siteElsewhere({ text: club }, EDINBURGH), "birmingham");
  assert.equal(siteElsewhere({ text: club }, { lat: 52.48, lng: -1.9, names: ["Birmingham"] }), null, "at home it is at home");
  assert.equal(siteElsewhere({ text: "Museum der Moderne, Mönchsberg 32, 5020 Salzburg. Altstadt Salzburg. Salzburg Museum. Salzburg. Partner in Wien" }, VIENNA), "salzburg");
});

test("a site that names the city, or states no address elsewhere, is taken at its word", () => {
  assert.equal(siteElsewhere({ text: "Volksoper Wien, Währinger Straße 78, 1090 Wien. Gastspiel: 5020 Salzburg, Salzburg" }, VIENNA), null);
  assert.equal(siteElsewhere({ text: "Emily in Paris. An American in Paris. Midnight in Paris. Last tango in Paris" }, VIENNA), null, "films are no address");
  assert.equal(siteElsewhere({ text: "The Stand. Glasgow, Newcastle and Edinburgh. 333 Woodlands Road, Glasgow G3 6NG. Glasgow. Edinburgh" }, EDINBURGH), null, "a club with houses in several towns");
  assert.equal(siteElsewhere({ text: "Tour 2026 London 2027 London 1998 Paris" }, EDINBURGH), null, "a year is no postcode");
  assert.equal(siteElsewhere({ text: "Theater am Rand", html: '<script type="application/ld+json">{"addressLocality":"Wien"}</script>' }, VIENNA), null);
  assert.equal(siteElsewhere({ text: "" }, VIENNA), null);
});

test("towns are found by either name, the nearest of that name first, and countries in several languages", () => {
  assert.deepEqual([largeTown("Wien", EDINBURGH)?.country, largeTown("newcastle", EDINBURGH)?.country, largeTown("Metro", EDINBURGH), largeTown("Nowhere", EDINBURGH)], ["AT", "GB", null, null]);
  assert.deepEqual([countryAround(VIENNA), countryAround(EDINBURGH), countryAround({ lat: -48, lng: -120 })], ["AT", "GB", null]);
  assert.deepEqual([otherCountry("Norway", "AT"), otherCountry("Österreich", "AT"), otherCountry("Tyskland", "SE"), otherCountry("Main Stage", "AT"), otherCountry("Georgia", "US"), otherCountry("Norway", null)], [true, false, true, false, false, false]);
});

test("the list keeps towns of 100,000 people and no parts of towns", () => {
  const data = { names: ["Vienna", "Favoriten", "Krems"], population: [1.9e6, 2e5, 24_000], codes: ["PPLC", "PPLX", "PPL"], code: [0, 1, 2], countries: ["AT"], country: [0, 0, 0], lat: [48.2085, 48.17, 48.4], lng: [16.3721, 16.38, 15.6] };
  assert.deepEqual(rowsOf(data), { AT: [["Vienna", 48.2, 16.4, "Wien"]] });
});
