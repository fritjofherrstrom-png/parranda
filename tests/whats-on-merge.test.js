"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { mergeListings, withinDays } = require("../server/whats-on/merge");

const SOURCES = {
  venue: { key: "venue:hall", label: "The Hall", kind: "venue" }, feed: { key: "feed:x", label: "City feed", kind: "feed" },
  tickets: { key: "feed:t", label: "Tickets", kind: "tickets" }, directory: { key: "directory:d", label: "Tourist office", kind: "directory" },
};
const event = (fields) => ({ title: "Hamlet", starts_on: "2026-12-26", ends_on: null, dates: null, time: null, end_time: null, venue: null, address: null, city: null, lat: null, lng: null, url: "https://a.example.org/hamlet", categories: [], price: null, cancelled: false, year_inferred: false, ...fields });
const listing = (source, fields, point = null) => ({ source: SOURCES[source], event: event(fields), point });
const merge = (listings, more = {}) => mergeListings(listings, { from: "2026-12-25", to: "2027-01-07", origin: { lat: 45.76, lng: 4.84 }, cityNames: ["Lyon"], language: "fr", ...more });

test("one event in several sources becomes one, linked to the venue's own page", () => {
  const [only, ...rest] = merge([
    listing("feed", { title: "HAMLET - Théâtre des Célestins - Lyon", venue: "Théâtre des Célestins", time: "20:00", url: "https://feed.example.org/1", price: "12 €" }, { lat: 45.76, lng: 4.83 }),
    listing("venue", { title: "Hamlet", time: "20:00", url: "https://hall.example.org/hamlet" }),
    listing("tickets", { title: "Hamlet", venue: "Celestins", url: "https://tickets.example.org/9" }),
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual([only.title, only.url, only.link_host, only.source_label], ["Hamlet", "https://hall.example.org/hamlet", "hall.example.org", "The Hall"]);
  assert.deepEqual([only.venue, only.time, only.price, only.lat], ["Théâtre des Célestins", "20:00", "12 €", 45.76]);
  assert.deepEqual(only.sources.map((source) => source.label), ["The Hall", "City feed", "Tickets"]);
});

test("a house its own page calls by another name is the same house", () => {
  const own = { starts_on: "2026-12-30", title: "Il lago dei cigni", venue: "Teatro Costanzi", time: "15:00", url: "https://hall.example.org/lago" };
  const other = { ...own, venue: "The Hall", url: "https://feed.example.org/lago" };
  assert.equal(merge([listing("venue", own), listing("feed", other, { lat: 45.76, lng: 4.83 })]).length, 1);
  assert.equal(merge([listing("venue", own), listing("feed", { ...other, venue: "Arena" })]).length, 2);
  assert.equal(merge([listing("venue", { ...own, title: "Messa" }), listing("feed", { ...other, title: "Messa", venue: "Arena" })]).length, 2);
  assert.equal(merge([listing("venue", { ...own, title: "Messa" }), listing("feed", { ...other, title: "Messa" })]).length, 1);
});

test("different days, places or hours keep events apart", () => {
  const apart = (a, b, points = []) => assert.equal(merge([listing("feed", a, points[0]), listing("tickets", b, points[1])]).length, 2);
  apart({}, { starts_on: "2026-12-27" });
  apart({ time: "18:00" }, { time: "20:00" });
  apart({ venue: "Opera", time: "18:00" }, { venue: "Arena", time: "20:00" });
  apart({}, {}, [{ lat: 45.76, lng: 4.84 }, { lat: 45.8, lng: 4.9 }]);
  apart({ title: "Jazz night" }, { title: "Quiz night" });
});

test("two neighbouring cinemas showing the same film at the same time keep their own tickets", () => {
  const screening = (key, venue, lat) => ({
    ...listing("venue", { title: "Night on the River", venue, time: "15:15", url: `https://${key}.example/film` }, { lat, lng: 4.84 }),
    source: { key, label: venue, kind: "venue", shows: "film" },
  });
  const park = screening("park", "Kino Park", 45.76);
  const gardens = screening("gardens", "Botanical Gardens Kino", 45.761);
  const seats = merge([park, gardens]);
  assert.deepEqual(seats.map(({ venue, url }) => [venue, url]).sort(), [
    ["Botanical Gardens Kino", "https://gardens.example/film"], ["Kino Park", "https://park.example/film"],
  ]);
  assert.equal(merge([park, { ...gardens, off: true }]).length, 1, "a cancellation at the other cinema leaves this screening on");
  assert.equal(merge([park, screening("second", "Kino Park Lyon", 45.761)]).length, 1, "the same cinema may use a longer name");
});

test("a cinema and its children's programme on a subdomain can list the same screening", () => {
  const at = (name, host, lat, time) => ({
    ...listing("venue", { title: "Night on the River", venue: name, time, url: `https://${host}/films/river` }, { lat, lng: 4.84 }),
    source: { key: host, label: name, kind: "venue", shows: "film" },
  });
  const main = at("Cinema Riverside", "riverside.example", 45.76, "16:00");
  const kids = (host, lat = 45.7601, time = "16:00") => at("Kids Club", host, lat, time);
  const together = merge([main, kids("kids.riverside.example")]);
  assert.deepEqual(together.map((row) => row.sources.length), [2]);
  assert.equal(merge([main, kids("notriverside.example")]).length, 2);
  assert.equal(merge([main, kids("kids.riverside.example", 45.763)]).length, 2);
  assert.equal(merge([main, kids("kids.riverside.example", 45.7601, "14:00")]).length, 2);
});

test("the clock is printed once without losing separate screenings or their links", () => {
  const show = (clock, title) => listing("venue", { time: clock, title, venue: "Palace Cinema", url: `https://palace.example/${clock}` });
  const screenings = merge([
    show("15:15", "15:15 Night Train (OmU)"), show("17:00", "17:00 Night Train (OmU)"),
    show("19:30", "12:00 Midnight"), show("20:00", "20:00"),
  ]);
  assert.deepEqual(screenings.map(({ time, title, url }) => [time, title, url]).sort(), [
    ["15:15", "Night Train (OmU)", "https://palace.example/15:15"], ["17:00", "Night Train (OmU)", "https://palace.example/17:00"],
    ["19:30", "12:00 Midnight", "https://palace.example/19:30"], ["20:00", "20:00", "https://palace.example/20:00"],
  ]);
  assert.equal(new Set(screenings.map(({ id }) => id)).size, 4);
});

test("two sessions of one title at one venue become one event with its days", () => {
  const [only, ...rest] = merge([
    listing("feed", { venue: "Opera", time: "20:00" }), listing("feed", { venue: "Opera", time: "20:00", starts_on: "2026-12-28" }),
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual([only.days, only.time, only.kind, only.starts_on, only.ends_on], [["2026-12-26", "2026-12-28"], "20:00", "dated", "2026-12-26", "2026-12-28"]);
});

test("days with different hours have no single time", () => {
  const [mixed] = merge([listing("feed", { venue: "Opera", time: "20:00" }), listing("feed", { venue: "Opera", time: "15:00", starts_on: "2026-12-27" })]);
  assert.equal(mixed.time, null);
  const [matinee] = merge([listing("feed", { venue: "Opera", time: "20:00" }), listing("feed", { venue: "Opera", time: "15:00" })]);
  assert.equal(matinee.time, "15:00", "the first of the day");
});

test("a running event covers only the asked days inside its range", () => {
  const [run] = merge([listing("feed", { title: "Exposition Monet", starts_on: "2026-10-01", ends_on: "2026-12-27" })]);
  assert.deepEqual([run.kind, run.category, run.days, run.starts_on, run.ends_on], ["running", "exhibition", ["2026-12-25", "2026-12-26", "2026-12-27"], "2026-10-01", "2026-12-27"]);
});

test("named sessions go before a run from another source", () => {
  const [only] = merge([listing("feed", { starts_on: "2026-12-20", ends_on: "2027-01-20" }), listing("directory", { dates: ["2026-12-26", "2026-12-30"] })]);
  assert.deepEqual([only.kind, only.days], ["dated", ["2026-12-26", "2026-12-30"]]);
});

test("two sellers behind one feed are merged, two shows on one site are not", () => {
  const two = [["https://one.example.org/1", "La Soirée du Gospel"], ["https://two.example.org/1", "LA SOIREE DU GOSPEL - Tournée"]].map(([url, title]) => listing("feed", { url, title, time: "20:30" }));
  assert.equal(merge(two).length, 1);
  const same = ["Atelier de Noël enfants", "Atelier de Noël enfants et parents"].map((title, index) => listing("feed", { title, time: "20:30", url: `https://one.example.org/${index}` }));
  assert.equal(merge(same).length, 2);
});

test("two cards that lead to one page are one event, and a third source still joins it", () => {
  const run = { starts_on: "2026-12-14", ends_on: "2027-01-03" };
  const titles = ["La Fille de Madame Angot Charles Lecocq", "La Fille de Madame Angot"];
  const events = merge([
    listing("feed", { ...run, title: titles[1], venue: "Opéra national", url: "https://city.example.org/angot" }),
    ...titles.map((title) => listing("venue", { ...run, title, url: "https://opera.example.org/angot" })),
  ]);
  assert.equal(events.length, 1);
  const [emil] = merge([["Emil i Lönneberga Intiman 27 dec – 30 dec", "https://a.example.org/emil"], ["Emil i Lönneberga", "https://a.example.org/emil#main"]]
    .map(([title, url]) => listing("venue", { ...run, title, url })));
  assert.equal(emil.title, "Emil i Lönneberga");
});

test("an hour known for Wednesday is not said of a Tuesday without one", () => {
  const [play] = merge([listing("venue", { title: "Happy New Lear", dates: ["2026-12-29", "2026-12-30", "2026-12-31"], clocks: { "2026-12-30": { time: "19:30", end_time: null }, "2026-12-31": { time: "19:30", end_time: null } } })]);
  assert.deepEqual([play.time, Object.keys(play.times)], [null, ["2026-12-30", "2026-12-31"]]);
  assert.deepEqual([withinDays(play, "2026-12-30", "2026-12-31").time, withinDays(play, "2026-12-29", "2026-12-29").time, withinDays(play, "2026-12-29", "2026-12-29").days], ["19:30", null, ["2026-12-29"]]);
  assert.deepEqual(withinDays(play, "2027-01-01", "2027-01-02").days, []);
});

test("every evening has its own page at the seller, and another shop's is not lent to it", () => {
  const evening = (day, more = {}) => listing("tickets", { title: "Aladdin", venue: "New Amsterdam Theatre", time: "19:00", starts_on: day, url: `https://tickets.example.org/aladdin-${day}`, ...more });
  const [play] = merge([evening("2026-12-28"), evening("2026-12-30"), evening("2026-12-31")]);
  assert.deepEqual([play.url, play.links["2026-12-31"]], ["https://tickets.example.org/aladdin-2026-12-28", "https://tickets.example.org/aladdin-2026-12-31"]);
  const later = withinDays(play, "2026-12-30", "2026-12-31"), last = withinDays(play, "2026-12-31", "2026-12-31");
  assert.deepEqual([later.url, last.url, last.links], ["https://tickets.example.org/aladdin-2026-12-30", "https://tickets.example.org/aladdin-2026-12-31", null]);
  const [own] = merge([listing("venue", { title: "Aladdin", venue: "New Amsterdam Theatre", time: "19:00", dates: ["2026-12-28", "2026-12-30"], url: "https://theatre.example.org/aladdin" }), evening("2026-12-31")]);
  assert.deepEqual([own.url, own.links], ["https://theatre.example.org/aladdin", null]);
});

test("days with different clocks say each day's own", () => {
  const [show] = merge([
    listing("feed", { dates: ["2026-12-26", "2026-12-29"], time: "20:15", end_time: "22:15" }),
    listing("feed", { starts_on: "2026-12-31", time: "20:00" }),
  ]);
  assert.equal(show.time, null);
  assert.deepEqual(show.times, {
    "2026-12-26": { time: "20:15", end_time: "22:15" }, "2026-12-29": { time: "20:15", end_time: "22:15" }, "2026-12-31": { time: "20:00", end_time: null },
  });
  assert.equal(merge([listing("feed", { time: "20:00" })])[0].times, null);
});

test("a market said to last all year is on no day in particular; an exhibition is", () => {
  const year = { starts_on: "2026-01-01", ends_on: "2026-12-31" };
  const titles = merge([
    listing("feed", { ...year, title: "Marché aux livres" }), listing("feed", { ...year, title: "Exposition Rodin" }),
    listing("feed", { title: "Marché aux timbres", starts_on: "2026-12-20", ends_on: "2026-12-31" }),
  ]).map((row) => row.title).sort();
  assert.deepEqual(titles, ["Exposition Rodin", "Marché aux timbres"]);
});

test("the end of the day is no time to be there", () => {
  const days = { dates: ["2026-12-26", "2026-12-27"] };
  assert.equal(merge([listing("feed", { ...days, time: "23:45" })])[0].time, null);
  assert.equal(merge([listing("feed", { ...days, time: "23:45", end_time: "03:00" })])[0].time, "23:45");
  assert.equal(merge([listing("feed", { time: "23:59" })])[0].time, "23:59");
});

test("a day printed at the end of a title is left out of it, a number is not", () => {
  const titles = merge([listing("feed", { title: "Soirée fado · sam 26 déc" }), listing("feed", { title: "Apollo 11 - The Return" })]).map((row) => row.title).sort();
  assert.deepEqual(titles, ["Apollo 11 - The Return", "Soirée fado"]);
});

test("short events come first, then known kinds, more sources and nearer ones; story hours last", () => {
  const near = { lat: 45.76, lng: 4.84 };
  const far = { lat: 45.9, lng: 4.9 };
  const titles = merge([
    listing("feed", { title: "Sagostund" }, near), listing("feed", { title: "Something else" }, near), listing("feed", { title: "Jazz far" }, far),
    listing("feed", { title: "Exposition longue", starts_on: "2026-01-01", ends_on: "2027-06-01" }, near), listing("feed", { title: "Jazz near" }, near),
    listing("feed", { title: "Gospel concert" }, near), listing("tickets", { title: "Gospel concert" }, near),
  ]).map((row) => row.title);
  assert.deepEqual(titles, ["Gospel concert", "Jazz near", "Jazz far", "Something else", "Exposition longue", "Sagostund"]);
});

test("an event keeps its id between answers and ids are never shared", () => {
  const rows = [listing("feed", { venue: "Opera" }), listing("feed", { title: "Macbeth", venue: "Opera" })];
  const first = merge(rows);
  assert.deepEqual(first.map((row) => row.id).sort(), merge([...rows].reverse(), { to: "2026-12-30" }).map((row) => row.id).sort());
  const twins = merge([listing("feed", { time: "18:00" }), listing("tickets", { time: "21:00" })]);
  assert.equal(new Set(twins.map((row) => row.id)).size, 2);
});

test("titles without spaces between words are compared too", () => {
  assert.equal(merge([listing("feed", { title: "京都薪能" }), listing("tickets", { title: "京都薪能 2026" })]).length, 1);
  assert.equal(merge([listing("feed", { title: "京都薪能" }), listing("tickets", { title: "大阪花火大会" })]).length, 2);
});

test("a common title in two churches or libraries is two events, one house under two names is one", () => {
  const [near, far] = [{ lat: 45.76, lng: 4.84 }, { lat: 45.78, lng: 4.84 }];
  const count = (title, a, b, points = []) => merge([listing("feed", { title, ...a }, points[0]), listing("tickets", { title, ...b }, points[1])]).length;
  assert.equal(count("Julkonsert", { venue: "Sankt Johannes kyrka", time: "16:00" }, { venue: "Sankt Matteus kyrka", time: "19:00" }, [near, far]), 2);
  assert.equal(count("Julkonsert", { venue: "Sankt Johannes kyrka", time: "16:00" }, { venue: "Sankt Matteus kyrka", time: "19:00" }), 2);
  assert.equal(count("Hora do conto", { venue: "Biblioteca Municipal Camões" }, { venue: "Biblioteca Municipal Orlando Ribeiro" }), 2);
  assert.equal(count("Midnattsmässa", { venue: "Engelbrektskyrkan", time: "23:00" }, { venue: "Högalidskyrkan", time: "23:00" }), 2, "the hour alone does not join them");
  assert.equal(count("Julkonsert", { venue: "Folkets Hus" }, { venue: "Folkets Hus" }, [near, far]), 2);
  assert.equal(count("Neujahrskonzert", { venue: "Konzerthaus Lyon" }, { venue: "Kulturhaus Bagatelle, Lyon-Nord" }), 2, "the town's name tells no house");

  assert.equal(count("Hamlet", { venue: "Opéra national de Lyon" }, { venue: "Opéra de Lyon" }), 1);
  assert.equal(count("Julkonsert", { venue: "Sankt Johannes kyrka" }, { venue: "S:t Johannes, Lyon" }), 1);
  assert.equal(count("Hamlet", { venue: "Célestins" }, { venue: "Théâtre des Célestins" }, [near, { lat: 45.77, lng: 4.84 }]), 1, "a point may be a kilometre off");
  assert.equal(count("Requiem de Mozart et chants sacrés", { venue: "La Trinité", time: "20:00" }, { venue: "Chapelle du collège", time: "20:00" }), 1, "a telling title at the same hour");
});

test("a big city is merged without holding up the server", () => {
  // Every title has the same small words; half of them are listed twice.
  const rows = Array.from({ length: 2500 }, (_, index) => ({ title: `Soirée numero${index} de la troupe zq${index % 700}`, time: "20:00" }));
  const before = process.cpuUsage();
  const events = merge([...rows.map((row) => listing("feed", row)), ...rows.map((row) => listing("tickets", row))]);
  const spent = process.cpuUsage(before).user / 1000;
  assert.deepEqual([events.length, events.every((row) => row.sources.length === 2)], [2500, true]);
  assert.ok(spent < 2000, `${spent} ms; comparing every pair took some ten seconds`);
});

test("one show a seller writes under two names of the house is one, and two parties in one street are two", () => {
  const week = ["2026-12-29", "2026-12-30", "2026-12-31"], clocks = Object.fromEntries(week.map((date, at) => [date, { time: `1${at + 4}:00` }]));
  const galileo = { title: "Galileo", starts_on: week[0], dates: week, clocks };
  const sold = (first, second, km) => merge([
    listing("tickets", { ...galileo, venue: first, url: "https://tickets.example.org/1" }, { lat: 45.76, lng: 4.83 }),
    listing("tickets", { ...galileo, venue: second, url: "https://tickets.example.org/2" }, { lat: 45.76 + km / 111, lng: 4.83 }),
  ]).length;
  assert.deepEqual([sold("Shubert Theatre", "Shubert Theatre-NY", 0.3), sold("Westside Theatre", "Westside Theatre - NY", 3), sold("Volksbuehne", "Volksbühne – Große Bühne", 0.1)], [1, 1, 1]);
  assert.deepEqual([sold("Shubert Theatre", "Belasco Theatre", 0.3), sold("Westside Theatre", "Westside Theatre - NY", 30)], [2, 2]);

  const party = (title, venue, km, url) => listing("feed", { title, venue, starts_on: "2026-12-31", time: "22:00", url }, { lat: 45.76 + km / 111, lng: 4.83 });
  const parties = merge([party("New Year's Eve", "Hell's Kitchen", 0, "https://a.example.org/1"), { ...party("New Year's Eve at The Node", "The Node", 0.3, "https://b.example.org/2"), source: SOURCES.directory }]);
  assert.deepEqual(parties.map(({ venue }) => venue).sort(), ["Hell's Kitchen", "The Node"]);
});

test("one show under a longer and a shorter name, in one house at one hour, is one", () => {
  const at = (title, time, fields = {}) => listing("tickets", { title, time, venue: "Lena Horne Theatre", url: `https://tickets.example.org/${encodeURIComponent(title)}`, ...fields }, { lat: 45.76, lng: 4.83 });
  assert.deepEqual(merge([at("Six", "19:00"), at("Six: The Musical", "19:00"), at("August Wilson's Seven Guitars", "20:00"), at("August Wilsons Seven Guitars", "20:00")]).map(({ title }) => title).sort(), ["August Wilson's Seven Guitars", "Six"]);
  assert.equal(merge([at("Six", "19:00"), at("Six: The Musical", "21:00")]).length, 2, "at another hour it may be another show");
  assert.equal(merge([at("Six", "19:00"), at("Sixteen Candles", "19:00")]).length, 2);
  assert.equal(merge([at("Six", "19:00"), listing("tickets", { title: "Six: The Musical", time: "19:00", venue: "Belasco Theatre", url: "https://tickets.example.org/b" }, { lat: 45.7601, lng: 4.83 })]).length, 2);
});

test("a list that names the house knows better than whose site it was read on", () => {
  const show = { title: "Wilhelm Kåge och Shoji Hamada", starts_on: "2026-04-23", ends_on: "2027-01-10" };
  const rows = merge([
    { ...listing("venue", { ...show, venue: "Nationalmuseum Konstakademin" }, { lat: 45.767, lng: 4.83 }), assumed: true },
    listing("feed", { ...show, starts_on: "2026-12-27", venue: "Nationalmuseum", url: "https://feed.example.org/kage" }, { lat: 45.76, lng: 4.83 }),
  ]);
  // The house has had it since April, the tourist office names its last fortnight: it is on.
  assert.deepEqual(rows.map(({ venue, lat }) => [venue, lat]), [["Nationalmuseum", 45.76]]);
});

test("display a single screening's repeated local date and hour only once, keeping the session identities", () => {
  const film = (time, stamp) => listing("directory", { venue: "Elm Cinema", title: "Winter - " + stamp, time });
  const result = merge([film("13:30", "26/12/2026 13:30"), film("19:30", "26/12/2026 19:30")]);
  assert.deepEqual(result.map(e => [e.title, e.time]).sort(), [["Winter", "13:30"], ["Winter", "19:30"]]);
  assert.equal(new Set(result.map(e => e.id)).size, 2);
  for (const stamp of ["25/12/2026 13:30", "26/12/2026 12:30", "26/12/2026 13:30 Part II"]) {
    assert.equal(merge([film("13:30", stamp)])[0].title, "Winter - " + stamp);
  }
});
