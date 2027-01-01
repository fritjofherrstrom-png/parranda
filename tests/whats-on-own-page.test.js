"use strict";

/** What an event's own page adds to its listing, read from small samples. No network. */

const assert = require("node:assert/strict");
const test = require("node:test");
const { readOwnPage, withOwnPage } = require("../server/whats-on/own-page");
const { rawEvent } = require("../server/whats-on/raw-event");
const { readAddress, readNames, readTitle, readVenue } = require("../server/whats-on/titles");
const { categoryOf } = require("../server/whats-on/categories");
const { addressKey, createVenueTable } = require("../server/whats-on/venues");
const { createDetails } = require("../server/whats-on/details");

const TODAY = "2026-12-26";
const URL_ = "https://playhouse.example/plays/hamlet";
const session = (date, time, extra = {}) => ({ "@context": "https://schema.org", "@type": "TheaterEvent", name: "Hamlet", startDate: `${date}T${time}:00+01:00`,
  location: { "@type": "Place", name: "Stora scenen", address: { "@type": "PostalAddress", streetAddress: "Lorensbergsparken 1", addressLocality: "Göteborg" } }, ...extra });
const pageWith = (rows, body = "") => `<!doctype html><html lang="sv"><head><title>Hamlet</title><script type="application/ld+json">${JSON.stringify(rows)}</script></head><body><main><h1>Hamlet</h1>${body}</main></body></html>`;
const read = (body, titles = ["Hamlet"]) => readOwnPage({ url: URL_, body, language: "sv", timezone: "Europe/Stockholm", today: TODAY, titles });
const listing = (extra) => rawEvent({ title: "Hamlet", url: URL_, starts_on: "2026-12-28", ...extra });

test("twenty evenings printed one by one are one event with its days and clocks", () => {
  const facts = read(pageWith([session("2026-12-28", "19:00"), session("2026-12-29", "19:00"), session("2026-12-30", "15:00")]));
  assert.equal(facts.listed.length, 1);
  assert.deepEqual(facts.listed[0].dates, ["2026-12-28", "2026-12-29", "2026-12-30"]);
  assert.deepEqual(Object.entries(facts.listed[0].clocks).sort().map(([day, clock]) => [day, clock.time]), [["2026-12-28", "19:00"], ["2026-12-29", "19:00"], ["2026-12-30", "15:00"]]);
});

test("a year that was guessed from a list gives way to the year on the event's own page", () => {
  const spring = listing({ starts_on: "2026-12-18", ends_on: "2027-03-14", year_inferred: true });
  const onPage = (text, event = spring) => withOwnPage(event, read(pageWith([], `<p>${text}</p>`)), { category: "exhibition" });
  assert.deepEqual([onPage("18 december 2025 – 14 mars 2026").event, onPage("18 december 2025 – 14 mars 2026").state], [null, "over"]);
  assert.equal(onPage("18 december 2026 – 14 mars 2027").checked, true);
  assert.ok(onPage("18 december 2025 – 14 mars 2026, och igen 18 december 2026 – 14 mars 2027").event);
  assert.ok(onPage("18 december – 14 mars").event);
  assert.ok(onPage("18 december 2025 – 14 mars 2026", { ...spring, year_inferred: false }).event, "the list printed the year itself");
  const evening = listing({ starts_on: "2027-01-01", year_inferred: true });
  assert.equal(withOwnPage(evening, read(pageWith([session("2026-01-01", "18:00")])), { category: "stage" }).event, null);
  assert.ok(withOwnPage(evening, read(pageWith([session("2026-01-01", "18:00"), session("2027-01-01", "18:00")])), { category: "stage" }).event);
});

test("a run printed as \"from – to\" becomes its own evenings, but only when the page tells them all", () => {
  const run = listing({ ends_on: "2026-12-30" });
  const all = withOwnPage(run, read(pageWith([session("2026-12-28", "19:00"), session("2026-12-30", "19:00")])), { category: "stage" });
  assert.equal(all.checked, true);
  assert.deepEqual([all.event.dates, all.event.ends_on, all.event.time], [["2026-12-28", "2026-12-30"], null, "19:00"]);
  const long = withOwnPage({ ...run, ends_on: "2027-03-20" }, read(pageWith([session("2026-12-28", "19:00"), session("2026-12-30", "19:00")])), { category: "stage" });
  assert.equal(long.event.ends_on, "2027-03-20", "the next two evenings of a long run are not the run");
});

test("the page fills in the hour and the street, and never moves the day", () => {
  const { event, checked } = withOwnPage(listing({}), read(pageWith([session("2026-12-28", "19:00")])), { category: "stage" });
  assert.equal(checked, true);
  assert.deepEqual([event.starts_on, event.time, event.venue, event.address.startsWith("Lorensbergsparken 1")], ["2026-12-28", "19:00", "Stora scenen", true]);
  const other = withOwnPage(listing({ starts_on: "2027-01-15" }), read(pageWith([session("2026-12-28", "19:00")])), { category: "stage" });
  assert.equal(other.checked, false, "a page about another day confirms nothing");
  assert.deepEqual([other.event.starts_on, other.event.time], ["2027-01-15", null]);
});

test("directions on an event's own page lead to its door, unless they lead to several", () => {
  const link = (lat, lng) => `<a href="https://www.google.com/maps/dir/?api=1&amp;destination=${lat},${lng}">Directions</a>`;
  const on = (body) => withOwnPage(listing(), read(pageWith([], `<p>28 december 2026 19:00</p>${body}`))).event;
  const placed = on(`<div><p>Mango House, Old Town</p>${link("7.5288", "99.087")}</div>`);
  assert.deepEqual([placed.lat, placed.lng, placed.venue, placed.address], [7.5288, 99.087, "Mango House", "Old Town"]);
  assert.equal(on(`<div>${link("7.5288", "99.087")}</div><div>${link("7.6011", "99.041")}</div>`).lat, null, "two houses");
  assert.equal(on(link("0.000000", "0.000000")).lat, null, "a map that nobody has set");
  assert.equal(on(`<footer><p>The office</p>${link("7.5288", "99.087")}</footer>`).lat, null, "the site's own office");
  assert.equal(on(`<a href="https://www.google.com/maps/search/?api=1&amp;query=Mango+House">Map</a>`).lat, null);
  assert.equal(on(`<a href="https://www.google.com/maps/place/Mango/@7.5288,99.087,17z/">Map</a>`).lat, 7.5288);
  assert.equal(on(`<a href="https://www.openstreetmap.org/?mlat=7.5288&amp;mlon=99.087">Map</a>`).lng, 99.087);
  assert.equal(withOwnPage(listing({ lat: 57.7, lng: 11.9 }), read(pageWith([], `<p>28 december 2026 19:00</p>${link("7.5288", "99.087")}`))).event.lat, 57.7, "the list's own point stays");
});

test("a heading over a map that is drawn later is not followed by the name of a place", () => {
  assert.equal(read(pageWith([], "<h2>Location</h2><div></div><h2>Upcoming Dates</h2><p>28 december 2026 19:00</p>")).place, null);
  assert.equal(read(pageWith([], "<h2>Location</h2><p>Mango House</p>")).place, "Mango House");
});

test("a name the calendar cuts off is whole on its own page, and is never also the house", () => {
  const named = (name, place) => read(pageWith([session("2026-12-28", "19:00", { name, location: { "@type": "Place", name: place } })]).replaceAll(">Hamlet<", `>${name}<`), ["The Hundred-Year-Old Man Who..."]);
  const cut = listing({ title: "The Hundred-Year-Old Man Who..." });
  const { event, checked } = withOwnPage(cut, named("The Hundred-Year-Old Man Who Climbed Out", "Playhouse"), {});
  assert.deepEqual([event.title, event.venue, event.time, checked], ["The Hundred-Year-Old Man Who Climbed Out", "Playhouse", "19:00", true]);
  assert.equal(withOwnPage(cut, named("The Hundred-Year-Old Man Who Climbed Out", "The Hundred-Year-Old Man Who Climbed Out"), {}).event.venue, null);
  assert.equal(withOwnPage(cut, named("Another play", "Playhouse"), {}).event.title, cut.title);
  assert.equal(withOwnPage(cut, named("The Hundred-Year-Old Man Who - The Playhouse", "Playhouse"), {}).event.title, "The Hundred-Year-Old Man Who");
});

test("an evening that is called off on its own page is not shown", () => {
  const off = session("2026-12-28", "19:00", { eventStatus: "https://schema.org/EventCancelled" });
  assert.equal(withOwnPage(listing({}), read(pageWith([off])), {}).event, null);
  const one = withOwnPage(listing({ dates: ["2026-12-28", "2026-12-29"] }), read(pageWith([off, session("2026-12-29", "19:00")])), {});
  assert.equal(one.event.starts_on, "2026-12-29");
});

test("of two hours on one day the earlier counts, though one after midnight is the later", () => {
  const facts = read(pageWith([session("2026-12-29", "01:00"), session("2026-12-29", "19:00")]));
  assert.equal(facts.listed[0].time || facts.listed[0].clocks["2026-12-29"].time, "19:00");
});

test("what a ticket seller writes into a name leaves it and becomes a fact", () => {
  assert.deepEqual(readTitle("SLUTSÅLT: Jul på Skansen"), { title: "Jul på Skansen", state: "sold_out" });
  assert.deepEqual(readTitle("Nocturne (few tickets left)"), { title: "Nocturne", state: "few_left" });
  assert.equal(readTitle("Rose - Premiär 22 jan").title, "Rose");
  assert.equal(readTitle("Countdown 2027 (2027-01-02)").title, "Countdown 2027");
  assert.equal(readTitle("EN MIDSOMMARNATTSDRÖM PÅ OPERAN").title, "En Midsommarnattsdröm på Operan");
  assert.equal(readTitle("ABBA The Museum").title, "ABBA The Museum");
  assert.deepEqual(["Dernières places", "Slutsålt", "Giorni di chiusura: lunedì", "📍 Secret Garden · Via Tuscolana", "Location Zeitz MOCAA", "Teatro Parioli"].map(readVenue), [null, null, null, "Secret Garden", "Zeitz MOCAA", "Teatro Parioli"]);
  assert.equal(readTitle("11:00 - 17:00 Heimili Ingibjargar").title, "Heimili Ingibjargar");
  assert.equal(readTitle("19:30 | Swan Lake").title, "Swan Lake");
  assert.equal(readTitle("9:30 Club Night").title, "9:30 Club Night");
});

test("a film museum's year and maker leave the name, small words are small, and hours are no address", () => {
  assert.equal(readTitle("Monkey Business 1931, Norman Z. McLeod").title, "Monkey Business (1931)");
  assert.equal(readTitle("Before Sunrise 1995, Richard Linklater Davor: Oidhche Sheanchais 1935, Robert Flaherty").title, "Before Sunrise (1995)");
  assert.equal(readTitle("Blade Runner 2049, Denis Villeneuve").title, "Blade Runner 2049, Denis Villeneuve");
  assert.equal(readTitle("CONCERTO DI CAPODANNO").title, "Concerto di Capodanno");
  assert.equal(readTitle("RUOLI SECONDARI IL NUOVO SPETTACOLO DI FERZAN OZPETEK Dal 22 dicembre 2026 al 10 gennaio 2027").title, "Ruoli Secondari il Nuovo Spettacolo di Ferzan Ozpetek");
  assert.deepEqual(["Exposition Van Gogh du 15 octobre au 21 février 2027", "Julshow (från 12 dec till 3 jan)", "From 9 to 5", "Notes from 1 to 10"].map((title) => readTitle(title).title), ["Exposition Van Gogh", "Julshow", "From 9 to 5", "Notes from 1 to 10"]);
  assert.equal(readTitle("December 30, 2026 Is This Gay? with Evan Lazarus December 30, 2026 Read more → December 30, 2026").title, "Is This Gay? with Evan Lazarus");
  assert.equal(readTitle("January 1, 2027 – January 2, 2027 Pop Off The New Year January 1, 2027 – January 2, 2027 Read more → January 1").title, "Pop Off The New Year");
  assert.deepEqual(["5pm: Yi Yi", "8.15pm: Paris, Texas", "Octopus - OCTOPUS - théâtre immersif", "Simsalabim! - Die Zaubershow - Die Zaubershow", "Trailer - Lemkin och Lauterpacht", "Trailer Park Boys", "9 to 5"].map((title) => readTitle(title).title), ["Yi Yi", "Paris, Texas", "Octopus - théâtre immersif", "Simsalabim! - Die Zaubershow", "Lemkin och Lauterpacht", "Trailer Park Boys", "9 to 5"]);
  assert.equal(readTitle("December 31, 1999 the play").title, "December 31, 1999 the play");
  assert.deepEqual([readNames("POTTED POTTER", "THEATRE DU GYMNASE"), readNames("MONSIEUR FRAIZE", "Le Point Virgule")].map(({ title, venue }) => [title, venue]), [["Potted Potter", "Theatre du Gymnase"], ["Monsieur Fraize", "Le Point Virgule"]]);
  assert.deepEqual(["Operahus", "Båtturer", "Operan", "Teatern", "Stora Teatern", "Berghain"].map(readVenue), [null, null, "Operan", "Teatern", "Stora Teatern", "Berghain"]);
  assert.deepEqual(["The Art Gallery is located on Level 3 and can be accessed by the lift", "0 BOOK YOUR PRIVATE PARTY WITH US! Skip to Content Open Menu", "Contact Us", "reproduir aquest contingut només es pot visualitzar des de la web del museu"].map(readVenue), ["The Art Gallery", null, null, null]);
  assert.equal(readAddress("Museumsplatz 1 1070 Wien T. +43-1-52189-0 office@museum.example"), "Museumsplatz 1 1070 Wien");
  assert.equal(readAddress("Kontakta oss Växel: 010-456 12 00 info@museum.example"), null);
  assert.equal(readTitle("HENRY VIII OPENS HERE").title, "Henry VIII Opens Here");
  assert.deepEqual(["Di – So, 10:00 – 18:00 Uhr", "01/521 10 Montag bis Donnerstag", "Lothringerstraße 20, 1030, Wien", "2 Rutland Place", "08012 Barcelona", null].map(readAddress), [null, null, "Lothringerstraße 20, 1030, Wien", "2 Rutland Place", "08012 Barcelona", null]);
});

test("a house is its name, without label, postal address or slogan", () => {
  assert.deepEqual(["THEATRE MOGADOR", "LE CONTRESCARPE", "MAAT MUSEU", "BNF", "VEGA", "Experiences"].map((venue) => readNames("Hamlet", venue).venue), ["Theatre Mogador", "Le Contrescarpe", "MAAT MUSEU", "BNF", "VEGA", null]);
  assert.equal(readVenue("Venue: Kulturhuset"), "Kulturhuset");
  assert.deepEqual(["18 ljudspår", "12 rue", "54 Below", "Loading Bay", "Loading...", "Trwa pobieranie", "· Galería Alarcón"].map(readVenue), [null, null, "54 Below", "Loading Bay", null, null, "Galería Alarcón"]);
  assert.deepEqual(["plan 4", "täglich, 10:00 – 19:00 Uhr", "s/n)", "Online", "Daily Street 4"].map(readAddress), [null, null, null, null, "Daily Street 4"]);
  assert.equal(readVenue("Stockholm Nature | Kayak & Outdoor Tours"), "Stockholm Nature");
  assert.equal(readVenue("Konsert | Lilla salen"), "Konsert | Lilla salen", "what it is, then where: the room is still to be read");
  assert.equal(readVenue(null), null);
});

test("only a clock with a projection format is removed from the venue field", () => {
  assert.deepEqual(["12:00 OmeU", "14:20 OmU", "OmU Kino", "12:00 Club", "23a Galeria"].map(readVenue),
    [null, null, "OmU Kino", "12:00 Club", "23a Galeria"]);
});

test("among a source's many words the house, then the one said most, tells the kind", () => {
  assert.equal(categoryOf({ title: "Hamlet", categories: ["Film", "Theater", "Theaterstück"], venue: null }), "stage");
  assert.equal(categoryOf({ title: "Hamlet", categories: ["Film", "Theater"], venue: null }, "stage"), "stage");
  assert.equal(categoryOf({ title: "Hamlet", categories: ["Film"], venue: null }), "film");
});

const city = () => ({ id: "goteborg", lat: 57.7, lng: 11.97, names: ["Göteborg", "Gothenburg"] });

test("a street is read out of an address in the map's own words", () => {
  assert.deepEqual(addressKey("DNA. CLUB Adalbertstrasse 13A, 10997 Berlin").streets, ["Adalbertstrasse", "Adalbertstraße"]);
  assert.equal(addressKey("DNA. CLUB Adalbertstrasse 13A, 10997 Berlin").postcode, "10997");
  assert.equal(addressKey("Casa Ásia, Rua da Boavista, 67").id, "rua da boavista 67");
  assert.equal(addressKey("Doors at 19:00"), null);
});

test("a house is known under nearly its name; two houses of one name are neither", () => {
  const venues = createVenueTable({ city: city() });
  venues.learnVenue("Teatro Tivoli", { lat: 57.701, lng: 11.97 });
  assert.equal(venues.venuePoint("Teatro Tivoli BBVA").lat, 57.701);
  assert.equal(venues.venuePoint("Teatro Tivoli Göteborg").lat, 57.701);
  assert.equal(venues.venuePoint("Teatro Nacional"), null);
  venues.learnVenues([{ names: ["Folkets Hus"], lat: 57.70, lng: 11.95 }, { names: ["Folkets Hus"], lat: 57.75, lng: 12.05 }]);
  assert.equal(venues.venuePoint("Folkets Hus"), null);
});

test("\"Capitol 2\" is the second screen of the Capitol; another house is not", () => {
  const venues = createVenueTable({ city: city() });
  const source = { label: "Capitol", wide: false, at: [57.699, 11.95] };
  assert.deepEqual(venues.houseOf({ venue: "CAPITOL 2", city: null }, source), { venue: "CAPITOL 2", point: { lat: 57.699, lng: 11.95 } });
  assert.equal(venues.houseOf({ venue: null, city: null }, source).venue, "Capitol");
  assert.equal(venues.houseOf({ venue: "Bio Roy", city: null }, source), null);
});

test("a floor or room alone needs a known host, even if a different house has mapped that room", () => {
  const table = createVenueTable({ city: city() });
  const source = { label: "Casa das Artes", at: [57.701, 11.97] };
  for (const room of ["1º Andar", "Rés do Chão", "2nd floor", "ホールC", "ホールＤ５", "Koncertsalen"]) {
    table.learnVenue(room, { lat: 57.72, lng: 11.99 });
    assert.equal(table.venuePoint(room), null, room);
    assert.equal(table.nameToAsk(room), null, room);
    assert.deepEqual(table.houseOf({ venue: room }, source), { venue: `Casa das Artes, ${room}`, point: { lat: 57.701, lng: 11.97 } });
    assert.equal(table.houseOf({ venue: room, city: "Elsewhere" }, source), null);
    assert.equal(table.houseOf({ venue: room }, { ...source, wide: true }), null);
  }
  assert.equal(table.houseOf({ venue: "2nd Floor Gallery" }, source), null);
  assert.equal(table.houseOf({ venue: "2nd floor", address: "room 245" }, source), null);
  assert.equal(table.houseOf({ venue: "ホールC", address: "Other Street 15" }, source), null);
  assert.equal(table.houseOf({ venue: "音楽ホールC" }, source), null);
});

test("streets are asked of the map in few, spaced questions, and no more when it is busy", async () => {
  const names = ["Alfa", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"];
  const events = Array.from({ length: 70 }, (_, index) => rawEvent({ title: `Kväll ${index}`, url: `https://hall.example/e/${index}`, starts_on: index < 35 ? "2026-12-27" : "2026-12-29",
    venue: `${names[index % 8]}huset ${names[Math.floor(index / 8)] || "Nio"}`, address: `${names[index % 8]}gatan ${index + 1}, Göteborg` }));
  const run = async (answer) => {
    const asked = [], pauses = [];
    const store = { ...city(), language: "sv", timezone: "Europe/Stockholm", revision: 0, pages: {}, sources: { hall: { url: "https://hall.example/", pages: [], events } } };
    const venues = createVenueTable({ city: store });
    await createDetails({ get: async () => ({ status: "blocked" }), readOwnPage: async () => null, now: () => Date.parse("2026-12-26T12:00:00Z"), pause: async (ms) => { pauses.push(ms); },
      addressMap: async ({ rows }) => { asked.push(rows); return answer(asked.length, rows); } })({ city: store, venues, today: TODAY,
      window: { from: TODAY, to: "2027-01-08" }, focus: { from: "2026-12-27", to: "2026-12-29" }, onChange: () => {}, round: { ms: 5000, pages: 5, addresses: 60 } });
    return { asked, pauses, venues };
  };
  const at = (rows) => rows.map((row, index) => ({ street: row.streets?.[0], number: row.numbers?.[0], name: row.name, lat: 57.70 + index / 10_000, lng: 11.97 }));
  const calm = await run((_n, rows) => at(rows));
  assert.deepEqual(calm.asked.map((rows) => rows.length), [30, 30]);
  assert.equal(calm.pauses.length, 1);
  assert.ok(calm.pauses[0] >= 5000);
  assert.ok(calm.asked[0].every((row) => Number(row.numbers?.[0] || 1) <= 35), "the soonest days are asked for first");
  assert.ok(calm.venues.addressPoint("Alfagatan 1, Göteborg"));
  const busy = await run((n, rows) => { if (n > 1) throw new Error("429"); return at(rows); });
  assert.equal(busy.asked.length, 2);
  assert.equal(busy.venues.addressKnown(busy.asked[1][0].id), false, "what was refused is asked for next time");
});

test("a day and its hour printed before the house are not part of its name", () => {
  const facts = (place) => readOwnPage({ url: "https://house.example/play", body: `<html lang="da"><body><main><h1>Musefælden</h1><div class="venue">${place}</div><p>Den klassiske krimi.</p></main></body></html>`, language: "da", timezone: "Europe/Copenhagen", today: "2026-12-26", titles: ["Musefælden"] }).place;
  assert.equal(facts("søndag 27. december, kl. 13.00 Folketeatret Nørregade"), "Folketeatret Nørregade");
  assert.equal(facts("søndag 27. december"), null);
  assert.equal(facts("Folketeatret, Nørregade 39"), "Folketeatret, Nørregade 39");
});
