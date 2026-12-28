"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { addReading, createCityStore, newCity, sourceRow } = require("../server/whats-on/city-store");
const { createVenueTable } = require("../server/whats-on/venues");

const NOW = Date.parse("2026-12-25T10:00:00Z");
const DAY_MS = 86_400_000;
const LYON = { lat: 45.76, lng: 4.84, name: "Lyon", country: "FR", timezone: "Europe/Paris", language: "fr" };
const event = (fields) => ({ title: "Hamlet", starts_on: "2026-12-26", ends_on: null, dates: null, time: null, venue: null, address: null, city: null, lat: null, lng: null, url: "https://a.example.org/hamlet", categories: [], cancelled: false, ...fields });
const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "whats-on-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
function cityWith(events, at = NOW) {
  const city = newCity(LYON);
  const source = sourceRow(city, { key: "feed:x", label: "X", kind: "feed", host: "x.example.org", url: "https://x.example.org" });
  addReading(city, source, events, { now: at });
  return { city, source };
}
const titles = (source) => source.events.map((row) => row.title).sort();

test("requests within twelve kilometres share one stored city, and it survives a restart", (t) => {
  const dir = folder(t);
  createCityStore({ dir, now: () => NOW }).save(cityWith([event()]).city, "2026-12-25");
  const store = createCityStore({ dir, now: () => NOW });
  assert.equal(store.find({ lat: 45.8, lng: 4.88 }).sources["feed:x"].events[0].title, "Hamlet");
  assert.equal(store.find({ lat: 46.2, lng: 6.14 }), null);
  assert.deepEqual(fs.readdirSync(path.join(dir, "whats-on", "cities")), ["45.76_4.84.json.gz"], "no half-written file is left");
});

test("a damaged file is a city not read yet", (t) => {
  const dir = folder(t);
  createCityStore({ dir, now: () => NOW }).save(cityWith([event()]).city, "2026-12-25");
  fs.writeFileSync(path.join(dir, "whats-on", "cities", "45.76_4.84.json.gz"), "half");
  assert.equal(createCityStore({ dir, now: () => NOW }).find(LYON), null);
});

test("a folder that cannot be written costs the store, not the city", (t) => {
  const file = path.join(folder(t), "a-file");
  fs.writeFileSync(file, "");
  const store = createCityStore({ dir: file, now: () => NOW });
  store.save(cityWith([event()]).city, "2026-12-25");
  assert.equal(store.find(LYON).sources["feed:x"].events.length, 1);
});

test("a partial reading keeps the listings it lacks, a complete one replaces its days", () => {
  const { city, source } = cityWith([event(), event({ title: "Macbeth" }), event({ title: "Later", starts_on: "2027-03-01" })]);
  addReading(city, source, [event()], { now: NOW });
  assert.deepEqual(titles(source), ["Hamlet", "Later", "Macbeth"]);
  addReading(city, source, [event()], { now: NOW, complete: true, window: { from: "2026-12-25", to: "2027-01-08" } });
  assert.deepEqual(titles(source), ["Hamlet", "Later"]);
});

test("a reading much poorer than the last never replaces it", () => {
  const { city, source } = cityWith(["a", "b", "c", "d"].map((title) => event({ title })));
  addReading(city, source, [event({ title: "a" })], { now: NOW, complete: true, window: { from: "2026-12-25", to: "2027-01-08" } });
  assert.deepEqual(titles(source), ["a", "b", "c", "d"]);
});

test("listings go when they are over, unseen for a week or beyond the horizon", () => {
  const { city, source } = cityWith([event({ title: "Over", starts_on: "2026-12-24" }), event({ title: "Runs", starts_on: "2026-10-01", ends_on: "2027-02-01" }), event({ title: "Far", starts_on: "2028-06-01" }), event()]);
  const store = createCityStore({ now: () => NOW });
  store.save(city, "2026-12-25");
  assert.deepEqual(titles(source), ["Hamlet", "Runs"]);
  createCityStore({ now: () => NOW + 8 * DAY_MS }).save(city, "2026-12-25");
  assert.deepEqual(titles(source), []);
});

test("a venue is found by its name, its house and without accents", () => {
  const table = createVenueTable({ city: newCity(LYON), now: () => NOW });
  table.learnVenue("Théâtre des Célestins", { lat: 45.7599, lng: 4.8314 });
  assert.deepEqual(table.venuePoint("THEATRE DES CELESTINS"), { lat: 45.7599, lng: 4.8314 });
  assert.deepEqual(table.venuePoint("Grande salle, Théâtre des Célestins"), { lat: 45.7599, lng: 4.8314 });
  assert.equal(table.venuePoint("Théâtre"), null, "a bare kind of place is no name");
});

test("a cached map answer for a room alone cannot put another building's events there", (t) => {
  const dir = folder(t), city = newCity(LYON);
  const table = createVenueTable({ dir, city });
  table.learnAddresses([{ id: "name:koncertsalen", name: "Koncertsalen" }], [{ ...LYON, name: "Koncertsalen" }]);
  table.save();
  assert.equal(createVenueTable({ dir, city }).venuePoint("Koncertsalen"), null);
});

test("venues over forty kilometres away and names two houses share are not learned", () => {
  const table = createVenueTable({ city: newCity(LYON), now: () => NOW });
  table.learnVenue("Opéra de Paris", { lat: 48.87, lng: 2.33 });
  table.learnVenues([{ names: ["Saint Martin Church"], lat: 45.7, lng: 4.8 }, { names: ["Saint Martin Church"], lat: 45.8, lng: 4.9 }, { names: ["Bourse du Travail (Lyon)"], lat: 45.76, lng: 4.85 }]);
  assert.equal(table.venuePoint("Opéra de Paris"), null);
  assert.equal(table.venuePoint("Saint Martin Church"), null);
  assert.deepEqual(table.venuePoint("Bourse du Travail"), { lat: 45.76, lng: 4.85 });
});

// ---- A calendar page read again
const WINDOW = { from: "2026-12-25", to: "2027-01-08" };
const LIST = "https://a.example.org/calendar";
const show = (title, starts_on, fields = {}) => event({ title, starts_on, url: `https://a.example.org/${encodeURIComponent(title)}`, ...fields });
function twoReadings(first, second, { calendar = LIST } = {}) {
  const city = newCity(LYON);
  const source = sourceRow(city, { key: "venue:a", label: "A", kind: "venue", host: "a.example.org", url: "https://a.example.org/" });
  const later = NOW + 13 * 3_600_000;
  addReading(city, source, first, { now: NOW, window: WINDOW, page: { calendar: LIST, since: NOW } });
  addReading(city, source, second, { now: later, window: WINDOW, page: { calendar, since: later } });
  return source.events.filter((row) => !row.cancelled).map((row) => [row.title, row.time, row.dates || row.starts_on].flat().filter(Boolean).join(" ")).sort();
}

test("a listing cancelled, moved to another hour or to another day replaces the old one", () => {
  const julkonsert = show("Julkonsert", "2026-12-27", { time: "18:00" });
  const after = twoReadings(
    [julkonsert, show("Gospel", "2026-12-27", { time: "18:00" }), show("Revy", "2026-12-28", { time: "19:00" }), show("Kör", "2026-12-30", { time: "16:00" })],
    [{ ...julkonsert, title: "INSTÄLLT: Julkonsert" }, show("Gospel", "2026-12-27", { time: "20:00" }), show("Revy", "2026-12-30", { time: "19:00" }), show("Kör", "2026-12-30", { time: "17:00" })],
  );
  assert.deepEqual(after, ["Gospel 20:00 2026-12-27", "INSTÄLLT: Julkonsert 18:00 2026-12-27", "Kör 17:00 2026-12-30", "Revy 19:00 2026-12-30"]);
});

test("what a page read again cannot speak for is kept", () => {
  const [near, far] = [show("Near", "2026-12-26"), show("Far", "2027-01-04")];
  assert.deepEqual(twoReadings([near, far], [near, show("New", "2026-12-29")]), ["Far 2027-01-04", "Near 2026-12-26", "New 2026-12-29"], "days after the page's last");
  const evening = show("On the last day", "2026-12-29");
  assert.deepEqual(twoReadings([near, evening], [near, show("New", "2026-12-29")]).length, 3, "the last day goes on overleaf");
  const many = ["a", "b", "c", "d"].map((title) => show(title, "2026-12-27"));
  assert.equal(twoReadings(many, [near, show("New", "2026-12-29")]).length, 6, "a page much poorer than before");
  assert.equal(twoReadings([show("Gone", "2026-12-27")], [near, show("New", "2026-12-29")], { calendar: "https://a.example.org/theatre" }).length, 3, "another calendar of the house");
  assert.equal(twoReadings([show("Exhibition", "2026-12-26", { ends_on: "2027-02-01" })], [near, show("New", "2026-12-29")]).length, 3, "what runs for weeks");
});

test("of a listing with several days only those the page speaks for go", () => {
  const tour = show("Konsert", "2026-12-27", { dates: ["2026-12-27", "2026-12-29", "2027-01-02"], time: "18:00" });
  assert.deepEqual(twoReadings([tour], [show("Kör", "2026-12-26"), show("Revy", "2026-12-30")]), ["Konsert 18:00 2027-01-02", "Kör 2026-12-26", "Revy 2026-12-30"]);
  const later = { ...tour, time: "19:00" };
  assert.deepEqual(twoReadings([tour], [later]), ["Konsert 19:00 2026-12-27 2026-12-29 2027-01-02"], "the same listing at another hour takes its place");
});

test("a cancelled day is taken out of the listing, and nothing else is", () => {
  const tour = show("Konsert", "2026-12-27", { dates: ["2026-12-27", "2026-12-29", "2026-12-30"], time: "18:00", venue: "Hall" });
  const after = (notice) => twoReadings([tour], [notice, show("Kör", "2026-12-26")]).filter((text) => text.startsWith("Konsert"));
  assert.deepEqual(after(show("ABGESAGT – Konsert", "2026-12-27", { cancelled: true })), ["Konsert 18:00 2026-12-29 2026-12-30"]);
  assert.deepEqual(after(show("Other words", "2026-12-29", { cancelled: true, url: tour.url })), ["Konsert 18:00 2026-12-27 2026-12-30"]);
  const untouched = ["Konsert 18:00 2026-12-27 2026-12-29 2026-12-30"];
  assert.deepEqual(after(show("INSTÄLLT: Stor Konsert", "2026-12-27", { cancelled: true })), untouched);
  assert.deepEqual(after(show("INSTÄLLT: Konsert", "2026-12-27", { cancelled: true, time: "15:00" })), untouched);
  assert.deepEqual(after(show("INSTÄLLT: Konsert", "2026-12-27", { cancelled: true, venue: "Church" })), untouched);
});

test("the venues of a city go with the city, and those left behind at the next start", (t) => {
  const dir = folder(t);
  const files = (kind) => fs.readdirSync(path.join(dir, "whats-on", kind)).sort();
  let clock = NOW;
  const store = createCityStore({ dir, now: () => clock });
  for (let index = 0; index < 153; index += 1) {
    clock += 1000;
    const city = newCity({ ...LYON, lat: index / 2, lng: 0 });
    store.save(city, "2026-12-25");
    fs.utimesSync(path.join(dir, "whats-on", "cities", `${city.id}.json.gz`), clock / 1000, clock / 1000);
    const table = createVenueTable({ dir, city });
    table.learnVenue("Kulturhuset", city);
    table.save();
  }
  assert.equal(files("cities").length, 150);
  assert.deepEqual(files("venues"), files("cities"));
  fs.rmSync(path.join(dir, "whats-on", "cities", files("cities")[0]));
  createCityStore({ dir, now: () => clock });
  assert.equal(files("venues").length, 149);
  assert.deepEqual(files("venues"), files("cities"));
});

test("a source's house is looked up once, and again when more houses are known", () => {
  const table = createVenueTable({ city: newCity(LYON) });
  table.learnVenues(Array.from({ length: 6000 }, (_, index) => ({ names: [`Maison de quartier numero ${index}`], lat: 45.76, lng: 4.84 })));
  const source = { label: "Nouveau Théâtre Scène", wide: false };
  const before = process.cpuUsage();
  for (let index = 0; index < 3000; index += 1) assert.equal(table.houseOf({ city: null, venue: null }, source), null);
  const spent = process.cpuUsage(before).user / 1000;
  assert.ok(spent < 1000, `${spent} ms; going through every house each time took some ten seconds`);
  table.learnVenue("Nouveau Théâtre (Grande Scène)", { lat: 45.75, lng: 4.85 });
  assert.deepEqual(table.houseOf({ city: null, venue: null }, source).point, { lat: 45.75, lng: 4.85 });
});

test("an abbreviated garden name needs a single matching botanical garden on the local map", () => {
  const table = createVenueTable({ city: newCity(LYON) });
  const point = { lat: 45.76, lng: 4.85 };
  table.learnVenue("Evergreen Botanical Gardens", point);
  table.learnVenue("Evergreen Craft Market", { lat: 45.77, lng: 4.85 });
  assert.deepEqual(table.venuePoint("Evergreen Garden"), point);
  assert.equal(table.venuePoint("Garden"), null);
  assert.equal(table.venuePoint("Evergreen Gardens Cafe"), null);
  table.learnVenue("Evergreen National Botanical Garden", { lat: 45.78, lng: 4.85 });
  assert.equal(table.venuePoint("Evergreen Garden"), null);
});
