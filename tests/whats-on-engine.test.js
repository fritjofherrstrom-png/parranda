"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { isAboutTheHouse, isEventName } = require("../server/whats-on/page-events");
const { createWhatsOn } = require("../server/whats-on");

const HOUR = 3_600_000;
const START = Date.parse("2026-12-25T10:00:00Z");
// In the open sea of feeds: no open feed covers this point.
const PLACE = { lat: 55.43, lng: 13.82, place: "Ystad", country: "SE", from: "2026-12-25", to: "2026-12-31" };
const ON = { PARRANDA_AGNOSTIC_EVENTS: "enabled" };

const event = (title, fields = {}) => ({ title, starts_on: "2026-12-27", ends_on: null, dates: null, time: null, end_time: null, venue: null, address: null, city: null, lat: null, lng: null, url: `https://town.example.org/${encodeURIComponent(title)}`, categories: [], price: null, cancelled: false, year_inferred: false, ...fields });
const page = (fields) => ({ events: [], layer: "json_ld", next: null, calendars: [], feeds: [], ...fields });
const directory = (...urls) => ({ places: [{ name: "Ystad", country: "SE", lat: 55.43, lng: 13.82, radius_km: 15, language: "sv", calendars: urls.map((url) => ({ url, label: "Town calendar" })) }] });
const value = (row) => Object.fromEntries(Object.entries(row).map(([key, text]) => [key, { value: String(text) }]));

// A web of pages (address -> page), and Wikidata's answers by question.
function world({ pages = {}, towns = [], offices = [], venues = [], names = [], map = [], ...options } = {}) {
  const asked = [];
  const mapQuestions = [];
  const state = { now: START, pages, asked, mapQuestions, wikidata: 0, refuse: false, open: 0, most: 0 };
  const fetcher = async (url) => {
    if (url.startsWith("https://query.wikidata.org/")) {
      state.wikidata += 1;
      state.open += 1;
      state.most = Math.max(state.most, state.open);
      await new Promise(setImmediate);
      state.open -= 1;
      if (state.refuse) return new Response(null, { status: 429 });
      const query = new URL(url).searchParams.get("query");
      const rows = query.includes("P1082") ? towns : query.includes("Q3689421") ? offices : query.includes("P3999") ? venues : names;
      return new Response(JSON.stringify({ results: { bindings: rows.map(value) } }));
    }
    if (url.startsWith("https://overpass-api.de/")) {
      mapQuestions.push(new URL(url).searchParams.get("data"));
      return new Response(JSON.stringify({ elements: map }));
    }
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    asked.push(url);
    const found = state.pages[url];
    if (typeof found === "number") return new Response(null, { status: found });
    return found ? new Response(JSON.stringify(found), { headers: { "content-type": "text/html" } }) : new Response(null, { status: 404 });
  };
  const whatsOn = createWhatsOn({
    fetcher, clock: () => state.now, env: ON, directory: { places: [] }, hostPauseMs: 0, sleep: () => new Promise(setImmediate),
    readPage: ({ body }) => page(JSON.parse(body)), datedUrl: () => null, ...options,
  });
  async function settled(query = PLACE) {
    for (let turn = 0; turn < 500; turn += 1) {
      const answer = await whatsOn.read(query);
      if (answer.status !== "collecting") return answer;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    throw new Error("still collecting");
  }
  // A refresh runs behind an answer that is already ready.
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 60));
  return Object.assign(state, { whatsOn, settled, quiet });
}
const titles = (answer) => answer.events.map((row) => row.title).sort();

test("off without the event flag or when switched off, and nothing is asked", async () => {
  for (const env of [{}, { ...ON, PARRANDA_WHATS_ON: "disabled" }]) {
    const { whatsOn, asked } = world({ env });
    assert.deepEqual(await whatsOn.read(PLACE), { contract: "whats_on_v1", status: "off", updated_at: null, from: PLACE.from, to: PLACE.to, events: [], total: 0, counts: {}, sources: [] });
    assert.equal(asked.length, 0);
  }
});

test("bad questions are refused", async () => {
  const { whatsOn } = world();
  const wrong = [[null, "invalid_point"], [{ ...PLACE, lat: "55" }, "invalid_point"], [{ ...PLACE, lng: 181 }, "invalid_point"], [{ ...PLACE, from: "2026-02-31" }, "invalid_dates"],
    [{ ...PLACE, from: "x" }, "invalid_dates"], [{ ...PLACE, to: "2026-12-24" }, "invalid_dates"], [{ ...PLACE, to: "2027-01-08" }, "too_many_days"]];
  for (const [query, error] of wrong) assert.deepEqual(await whatsOn.read(query), { error });
  assert.equal((await whatsOn.read({ ...PLACE, to: "2027-01-07" })).error, undefined, "fourteen days are allowed");
});

test("the first answer comes at once, the events in a later one", async () => {
  const calendar = "https://town.example.org/calendar";
  const { whatsOn, settled } = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz trio", { time: "19:00", venue: "Theatre House", price: "120 kr" })] }) } });
  const first = await whatsOn.read(PLACE);
  assert.deepEqual([first.status, first.total, first.updated_at], ["collecting", 0, null]);
  const answer = await settled();
  assert.equal(answer.status, "ready");
  assert.equal(answer.updated_at, new Date(START).toISOString());
  assert.deepEqual(answer.counts, { music: 1 });
  assert.deepEqual(answer.sources, [{ label: "Town calendar", host: "town.example.org", url: calendar, events: 1, status: "ok" }]);
  const [{ id, ...only }] = answer.events;
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.deepEqual(only, {
    title: "Jazz trio", category: "music", kind: "dated", days_named: true, days: ["2026-12-27"], starts_on: "2026-12-27", ends_on: null, time: "19:00", end_time: null, times: null, venue: "Theatre House", address: null,
    lat: null, lng: null, distance_km: null, price: "120 kr", url: "https://town.example.org/Jazz%20trio", links: null, link_host: "town.example.org", tickets: null, checked_at: null, plan_id: null, source_label: "Town calendar",
    sources: [{ label: "Town calendar", url: "https://town.example.org/Jazz%20trio" }], year_inferred: false,
  });
});

test("many questions about one city start one collection", async () => {
  const calendar = "https://town.example.org/calendar";
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz")] }) } });
  await Promise.all(Array.from({ length: 10 }, (_, index) => state.whatsOn.read({ ...PLACE, lat: PLACE.lat + index / 1000 })));
  await state.settled();
  assert.deepEqual(state.asked, [calendar]);
});

test("a stored city answers after a restart and is refreshed when half a day old", async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "whats-on-"));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const calendar = "https://town.example.org/calendar";
  const options = { cacheDir, directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz")] }) } };
  await world(options).settled();
  const later = world(options);
  assert.deepEqual([(await later.whatsOn.read(PLACE)).status, (await later.whatsOn.read(PLACE)).total, later.asked.length], ["ready", 1, 0]);
  later.now += 13 * HOUR;
  later.pages[calendar] = page({ events: [event("Jazz"), event("Gospel")] });
  assert.equal((await later.whatsOn.read(PLACE)).status, "ready", "the old answer is given meanwhile");
  await later.quiet();
  assert.deepEqual(titles(await later.whatsOn.read(PLACE)), ["Gospel", "Jazz"]);
});

test("a source that fails later keeps what it gave", async () => {
  const calendar = "https://town.example.org/calendar";
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz")] }) } });
  await state.settled();
  state.pages[calendar] = 500;
  state.now += 13 * HOUR;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.deepEqual(titles(await state.whatsOn.read(PLACE)), ["Jazz"]);
});

test("a source that gives nothing three times rests for a week", async () => {
  const [good, bad] = ["https://town.example.org/calendar", "https://bare.example.org/calendar"];
  const state = world({ directory: directory(good, bad), pages: { [good]: page({ events: [event("Jazz")] }), [bad]: page({}) } });
  await state.settled();
  const again = async (hours) => { state.now += hours * HOUR; await state.whatsOn.read(PLACE); await state.quiet(); };
  for (let turn = 0; turn < 4; turn += 1) await again(13);
  assert.equal(state.asked.filter((url) => url === bad).length, 3);
  assert.equal(state.asked.filter((url) => url === good).length, 5);
});

test("the place's site from Wikidata leads to its calendar, which is remembered", async () => {
  const pages = {
    "https://www.town.example.org/": page({ calendars: ["https://www.town.example.org/events", "https://www.town.example.org/other"] }),
    "https://www.town.example.org/events": page({ events: [event("Jazz")] }),
  };
  const towns = [{ names: "Ystad|Ystad kommun", population: 21000, website: "https://www.town.example.org/", km: 0, lat: 55.43, lng: 13.82 }];
  const state = world({ pages, towns });
  assert.deepEqual(titles(await state.settled()), ["Jazz"]);
  assert.deepEqual(state.asked, Object.keys(pages), "the second link is not needed");
  state.asked.length = 0;
  state.now += 13 * HOUR;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.deepEqual(state.asked, ["https://www.town.example.org/events"]);
});

test("a venue's site is followed to its second link when the first gives nothing", async () => {
  const pages = {
    "https://hall.example.org/": page({ calendars: ["https://hall.example.org/a", "https://hall.example.org/b"] }), "https://hall.example.org/a": page({}),
    "https://hall.example.org/b": page({ events: [event("Evening one", { url: "https://hall.example.org/1" })] }),
  };
  const venues = [{ item: "http://www.wikidata.org/entity/Q1", itemLabel: "The Hall", classes: "http://www.wikidata.org/entity/Q8719053", website: "https://hall.example.org/", lat: 55.43, lng: 13.82, dist: 0.1 }];
  const answer = await world({ pages, venues }).settled();
  assert.deepEqual(answer.events.map((row) => [row.title, row.category, row.source_label, row.venue]), [["Evening one", "music", "The Hall", "The Hall"]], "the hall says what kind it is, and that it is held there");
});

test("a house whose site lists the town's other houses is named as the list it is", async () => {
  const pages = { "https://agenda.example.org/": page({ events: [1, 2, 3, 4, 5].map((number) => event(`Evening ${number} with friends`, { venue: `Club ${number}`, address: `Main street ${number}`, lat: 55.43, lng: 13.82 + number / 1000, url: `https://agenda.example.org/${number}` })) }) };
  const venues = [{ item: "http://www.wikidata.org/entity/Q1", itemLabel: "The Roof", classes: "http://www.wikidata.org/entity/Q8719053", website: "https://agenda.example.org/", lat: 55.43, lng: 13.82, dist: 0.1 }];
  const answer = await world({ pages, venues }).settled();
  assert.deepEqual([answer.events.length, new Set(answer.events.map((row) => row.source_label))], [5, new Set(["agenda.example.org"])]);
});

const hall = (label, website, lat) => ({ item: `http://www.wikidata.org/entity/Q${label.length}`, itemLabel: label, classes: "http://www.wikidata.org/entity/Q8719053", website, lat, lng: 13.82, dist: 0.1 });

test("the big stage is the theatre's, not the amusement park's stage of the same name", async () => {
  const pages = { "https://opera.example/": page({ events: [event("Wicked", { venue: "Stora scenen", url: "https://opera.example/wicked" }), event("Aida", { venue: "Stora scenen, Operan", url: "https://opera.example/aida" })] }) };
  const map = [{ tags: { name: "Stora scenen" }, lat: 55.45, lon: 13.84 }, { tags: { name: "Operan" }, lat: 55.43, lon: 13.82 }];
  const answer = await world({ pages, map, venues: [hall("Operan", "https://opera.example/", 55.43)] }).settled();
  assert.deepEqual(answer.events.map((row) => [row.title, row.venue, row.lat]).sort(), [["Aida", "Stora scenen, Operan", 55.43], ["Wicked", "Operan, Stora scenen", 55.43]]);
});

test("a screening time with a subtitle code cannot displace the cinema or change the start", async () => {
  const url = "https://cinema.example/";
  const pages = { [url]: page({ events: [event("Night Train", { time: "19:15", venue: "11:45 OmU", url: url + "night" })] }) };
  const answer = await world({ pages, venues: [hall("Park Cinema", url, 55.43)] }).settled();
  assert.deepEqual(answer.events.map(({ venue, time, lat }) => [venue, time, lat]), [["Park Cinema", "19:15", 55.43]]);
});

test("a numbered hall belongs to the mapped building that published the concert", async () => {
  const url = "https://arts.example/";
  const pages = { [url]: page({ events: [event("Spring Concert", { time: "18:00", venue: "ホールE1", url: url + "concert" })] }) };
  const map = [{ tags: { name: "ホールE1" }, lat: 55.45, lon: 13.84 }, { tags: { name: "文化会館" }, lat: 55.43, lon: 13.82 }];
  const state = world({ pages, map, directory: { places: [{ ...PLACE, calendars: [{ label: "文化会館", url }] }] } });
  const [concert] = (await state.settled()).events;
  assert.deepEqual([concert.venue, concert.lat, concert.lng], ["文化会館, ホールE1", 55.43, 13.82]);
  const date = "2026-12-27";
  const stops = state.whatsOn.chosen(PLACE, { ids: [`live:${date}:${concert.plan_id}`], date });
  assert.deepEqual(stops.map(({ lat, lng, time_window }) => [lat, lng, time_window.local_start]), [[55.43, 13.82, "18:00"]]);
});

test("a local calendar can name the exact mapped venue in the title when no place field exists", async () => {
  const url = "https://town.example.org/calendar";
  const map = ["Teatro Aurora", "Museo delle Arti", "River Gallery"].map((name, i) => ({ tags: { name }, lat: 55.43 + i / 100, lon: 13.82 }));
  const plays = ["La sera, al Teatro Aurora", 'Al Museo delle Arti "Blu"', "Prints at River Gallery"];
  const pages = { [url]: page({ events: plays.map((title) => event(title, { time: "15:00" })) }) };
  const { events } = await world({ directory: directory(url), pages, map }).settled();
  assert.deepEqual(events.map((row) => [row.title, row.venue, row.lat, row.time]).sort(), [
    ["Blu", "Museo delle Arti", 55.44, "15:00"], ["La sera", "Teatro Aurora", 55.43, "15:00"], [plays[2], "River Gallery", 55.45, "15:00"],
  ]);
});

test("a museum and a city headline naming it before the quoted title describe one exhibition", async () => {
  const [town, house] = ["https://town.example.org/calendar", "https://museum.example.org/calendar"];
  const venue = "Museo delle Arti", title = "Acqua e luce";
  const map = [{ tags: { name: venue }, lat: 55.44, lon: 13.82 }];
  const pages = {
    [town]: page({ events: [event(`Al ${venue} “${title}”`, { ends_on: "2027-01-17" })] }),
    [house]: page({ events: [event(title, { venue, ends_on: "2027-01-17", url: house + "/acqua" })] }),
  };
  const { events } = await world({ directory: directory(town, house), pages, map }).settled();
  assert.deepEqual(events.map((row) => [row.title, row.venue, row.sources.length]), [[title, venue, 2]]);
});

test("a title cannot override another location or turn a partial venue or a generic phrase into a map point", async () => {
  const url = "https://town.example.org/calendar";
  const map = ["Teatro Aurora Grande", "Museo delle Arti", "First Sight", "Main Stage"].map((name) => ({ tags: { name }, lat: 55.43, lon: 13.82 }));
  const pages = { [url]: page({ events: [
    event("La sera, al Teatro Aurora"), event("Love at First Sight"), event("Concert at Main Stage"),
    event("Danza al Museo delle Arti", { venue: "Palazzo Verde" }),
    event("Canto al Museo delle Arti", { address: "Via Nuova 47" }),
    event("Incontro al Museo delle Arti", { city: "Altrove" }),
  ] }) };
  const { events } = await world({ directory: directory(url), pages, map }).settled();
  assert.equal(events.length, 6);
  assert.ok(events.every((row) => row.lat === null));
});

test("three streets on one spot is a postcode, not a place", async () => {
  const at = (number, lat, lng) => event(`Play ${number} by somebody`, { venue: `Theatre ${"ABCD"[number]}`, address: `${number + 1} West ${40 + number}th Street`, lat, lng });
  const answer = await world({ directory: directory("https://town.example.org/"), pages: { "https://town.example.org/": page({ events: [at(0, 55.44, 13.81), at(1, 55.44, 13.81), at(2, 55.44, 13.81), at(3, 55.431, 13.822)] }) } }).settled();
  assert.deepEqual(answer.events.map((row) => row.lat).sort(), [55.431, null, null, null]);
});

test("the clubs of one owner share a site: a party is at the one its address names, or nobody knows", async () => {
  const party = (title, slug) => event(title, { url: `https://owner.example/events/${slug}` });
  const list = page({ events: [party("Midnight at the kitchen", "nye-red-kitchen-2026"), party("Dada and friends", "nye-harbour-2026")] });
  const pages = { "https://owner.example/": list, "https://cellar.example/": list };
  const answer = await world({ pages, venues: [hall("Red Kitchen", "https://owner.example/", 55.43), hall("The Cellar", "https://cellar.example/", 55.432)] }).settled();
  assert.deepEqual(answer.events.map((row) => [row.title, row.venue, row.lat]).sort(), [["Dada and friends", null, null], ["Midnight at the kitchen", "Red Kitchen", 55.43]]);
});

test("a ticket shop with an office here does not bring other towns' evenings with it", async () => {
  const away = ["Hällby", "Dalvik", "Norrmark", "Söderhamn"].map((city, at) => event(`Concert ${at} for everybody`, { city, venue: `Teatern i ${city}`, address: "Main street 1", url: `https://shop.example/${at}` }));
  const answer = await world({ pages: { "https://shop.example/": page({ events: [...away, event("Concert at home", { city: "Ystad", venue: "Teatern", url: "https://shop.example/9" })] }) }, venues: [hall("The Shop", "https://shop.example/", 55.43)] }).settled();
  assert.deepEqual(titles(answer), ["Concert at home"]);
});

test("an abandoned site that sells telephones in Japanese holds no events in Europe", async () => {
  const pages = { "https://town.example.org/": page({ events: [event("在庫限り ２台目として購入。携帯電話本体 Hot!", { url: "https://town.example.org/1" }), event("Spirited Away (千と千尋の神隠し)", { url: "https://town.example.org/2" })] }) };
  assert.deepEqual((await world({ pages, directory: directory("https://town.example.org/") }).settled()).events.map((row) => row.title), ["Spirited Away (千と千尋の神隠し)"]);
});

test("rooms to rent, vacancies and price lists are not events", () => {
  const no = ["PAST | Aron Demetz | Racconti Brevi", "Main Hall 350 m², bis 500 Gäste 48 m² Bühne", "Prossimamente", "Eventos para 29 diciembre", "piątek, sobota, niedziela i święta", "***** 2% added", "Table booking", "Sunday", "Les Expositions"];
  const yes = ["Past Lives", "Friday Night Live", "Archive Fever", "Swan Lake", "Exhibition on Screen", "I, Tonya", "Never on Sunday"];
  assert.deepEqual([no.filter(isEventName), yes.filter((name) => !isEventName(name))], [[], []]);
  assert.deepEqual(["https://a.example/jobs/", "https://a.example/flaechen/main-hall", "https://a.example/jobs-the-musical", "https://jobs.example/show/1"].map(isAboutTheHouse), [true, true, false, false]);
});

test("a calendar is followed until the days are covered, no further", async () => {
  const url = (number) => `https://town.example.org/calendar?page=${number}`;
  const days = ["2026-12-26", "2026-12-30", "2027-01-08", "2027-01-20"];
  const pages = Object.fromEntries(days.map((day, index) => [url(index + 1), page({ events: [event(`Event ${index}`, { starts_on: day })], next: url(index + 2) })]));
  const state = world({ directory: directory(url(1)), pages });
  await state.settled();
  assert.deepEqual(state.asked, [url(1), url(2), url(3)]);
});

test("days further ahead are read when asked for, with the calendar's own way to those days", async () => {
  const calendar = "https://town.example.org/calendar";
  const pages = { [calendar]: page({ events: [event("Jazz")] }), [`${calendar}?from=2027-03-01`]: page({ events: [event("Spring", { starts_on: "2027-03-02" })] }) };
  const state = world({ directory: directory(calendar), pages, datedUrl: ({ url, from }) => (url === calendar && from >= "2027" ? `${calendar}?from=${from}` : null) });
  await state.settled();
  const spring = { ...PLACE, from: "2027-03-01", to: "2027-03-03" };
  assert.equal((await state.whatsOn.read(spring)).status, "collecting");
  assert.deepEqual(titles(await state.settled(spring)), ["Spring"]);
  assert.equal((await state.whatsOn.read(PLACE)).status, "ready");
});

test("days gone by are answered empty without a collection", async () => {
  const state = world();
  const answer = await state.whatsOn.read({ ...PLACE, from: "2026-12-01", to: "2026-12-03" });
  assert.deepEqual([answer.status, answer.total], ["ready", 0]);
});

test("a collection reads at most forty pages, and the venues left over have their turn later", async () => {
  const venues = Array.from({ length: 40 }, (_, index) => ({ item: `http://www.wikidata.org/entity/Q${index + 1}`, itemLabel: `Hall ${index}`, classes: "http://www.wikidata.org/entity/Q24354", website: `https://h${index}.example.org/`, lat: 55.43, lng: 13.82, dist: index }));
  const pages = Object.fromEntries(venues.map(({ website }, index) => [website, page({ events: [event(`Play ${index}`, { url: `${website}1`, starts_on: "2027-01-08" })] })]));
  const calendars = Array.from({ length: 5 }, (_, index) => `https://c${index}.example.org/calendar`);
  for (const [index, url] of calendars.entries()) pages[url] = page({ events: [event(`Fair ${index}`)] });
  const state = world({ directory: directory(...calendars), venues, pages });
  await state.settled();
  assert.equal(state.asked.length, 40);
  state.now += HOUR;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.equal(new Set(state.asked).size, 45);
  assert.equal(state.asked.length, 45, "a site read an hour ago is not read again");
});

test("events elsewhere are dropped by point or by town, those without a place stay", async () => {
  const calendar = "https://town.example.org/calendar";
  const events = [
    event("Here", { lat: 55.43, lng: 13.83 }), event("Point far away", { lat: 57.7, lng: 11.97 }), event("Town far away", { city: "Malmö" }),
    event("Town near", { city: "Ystad" }), event("No place"), event("Known house", { venue: "Ystads teater" }),
    event("Sister gallery", { venue: "National Museum, Athens 10 Dec 2026" }),
  ];
  const towns = [{ names: "Ystad", population: 21000, km: 0, lat: 55.43, lng: 13.82 }, { names: "Malmö", population: 300000, km: 55, lat: 55.6, lng: 13.0 }];
  const names = [{ names: "Ystads teater|Ystad Theatre", lat: 55.427, lng: 13.82 }];
  const answer = await world({ directory: directory(calendar), pages: { [calendar]: page({ events }) }, towns, names }).settled();
  assert.deepEqual(titles(answer), ["Here", "Known house", "No place", "Town near"]);
  assert.equal(answer.events.find((row) => row.title === "Known house").lat, 55.427);
  assert.equal(answer.events.find((row) => row.title === "Town near").lat, null, "a town is not a venue's point");
});

test("a site in the directory is not read again as the place's own site or as a venue", async () => {
  const calendar = "https://town.example.org/calendar";
  const state = world({
    directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz")] }) },
    towns: [{ names: "Ystad", population: 21000, website: "https://www.town.example.org/", km: 0, lat: 55.43, lng: 13.82 }],
    offices: [{ item: "http://www.wikidata.org/entity/Q9", label: "Tourist office", website: "https://town.example.org/tourism", km: 0 }],
  });
  await state.settled();
  assert.deepEqual(state.asked, [calendar]);
});

test("what a house lists without a place, or in one of its rooms, is at the house", async () => {
  const calendar = "https://hall.example.org/program";
  const events = [event("Quartet"), event("Trio", { venue: "Konsert | Lilla salen" }), event("On tour", { venue: "Unknown house" }), event("Away", { city: "Lillköping" }), event("Duo", { venue: "Ystads gamla konserthus, YSTAD" })];
  const own = { places: [{ name: "Ystad", country: "SE", lat: 55.43, lng: 13.82, radius_km: 15, language: "sv", calendars: [{ url: calendar, label: "Ystads Konserthus" }] }] };
  const map = [{ tags: { name: "Ystads gamla konserthus" }, lat: 55.431, lon: 13.821 }];
  const { events: found } = await world({ directory: own, pages: { [calendar]: page({ events }) }, map }).settled();
  assert.deepEqual(Object.fromEntries(found.map((row) => [row.title, [row.venue, row.lat]])), {
    Quartet: ["Ystads Konserthus", 55.431], Trio: ["Ystads Konserthus, Lilla salen", 55.431], "On tour": ["Unknown house", null], Away: [null, null], Duo: ["Ystads gamla konserthus", 55.431],
  });
});

test("a small place reaches forty kilometres, a larger one twenty-five", async () => {
  const calendar = "https://town.example.org/calendar";
  const pages = { [calendar]: page({ events: [event("Thirty away", { lat: 55.70, lng: 13.82 })] }) };
  const total = async (population) => (await world({ directory: directory(calendar), pages, towns: [{ names: "Ystad", population, km: 0, lat: 55.43, lng: 13.82 }] }).settled()).total;
  assert.deepEqual([await total(5000), await total(80000)], [1, 0]);
});

test("the map's venues place what the listings only name, in one question a week", async () => {
  const calendar = "https://town.example.org/calendar";
  const events = [event("At the hall", { venue: "Gamla Rådhuset" }), event("Somewhere", { venue: "Unknown house" })];
  const map = [{ tags: { name: "Gamla rådhuset", "name:en": "Old Town Hall" }, center: { lat: 55.431, lon: 13.821 } }];
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events }) }, map });
  const answer = await state.settled();
  assert.deepEqual(answer.events.map((row) => [row.title, row.lat]), [["At the hall", 55.431], ["Somewhere", null]]);
  assert.equal(state.mapQuestions.length, 1);
  assert.match(state.mapQuestions[0], /around:12000,55\.43,13\.82/);
});

test("nothing cancelled, permanent or private to a school is shown, and refused hosts are not asked", async () => {
  const calendar = "https://town.example.org/calendar";
  const events = [event("Jazz"), event("Off", { cancelled: true }), event("Always open", { starts_on: "2020-01-01", ends_on: "2030-01-01" }), event("Webinar about tax")];
  const state = world({ directory: directory(calendar, "https://www.facebook.com/town/events"), pages: { [calendar]: page({ events }) } });
  assert.deepEqual(titles(await state.settled()), ["Jazz"]);
  assert.deepEqual(state.asked, [calendar]);
});

test("a page that cannot be read, and a city with nothing, end in an honest answer", async () => {
  const calendar = "https://town.example.org/calendar";
  const broken = await world({ directory: directory(calendar), pages: { [calendar]: page({}) }, readPage: () => { throw new Error("broken"); } }).settled();
  assert.deepEqual([broken.status, broken.total, broken.sources[0].status], ["ready", 0, "failed"]);
  const nothing = await world().settled();
  assert.deepEqual([nothing.status, nothing.total, nothing.sources], ["ready", 0, []]);
});

test("at most a thousand events are sent, the counts tell of all", async () => {
  const calendar = "https://town.example.org/calendar";
  const events = Array.from({ length: 1_100 }, (_, index) => event(`Concert number${index}`, { venue: `House number${index}` }));
  const answer = await world({ directory: directory(calendar), pages: { [calendar]: page({ events }) } }).settled();
  assert.deepEqual([answer.events.length, answer.total, answer.counts], [1_000, 1_100, { music: 1_100 }]);
});

test("what a calendar cancels or moves is not shown the old way after a refresh", async () => {
  const calendar = "https://town.example.org/calendar";
  const [concert, gospel, revue] = [event("Julkonsert", { time: "18:00" }), event("Gospel", { time: "18:00" }), event("Revy", { time: "19:00", starts_on: "2026-12-28" })];
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [concert, gospel, revue] }) } });
  await state.settled();
  state.pages[calendar] = page({ events: [{ ...concert, title: "INSTÄLLT: Julkonsert" }, { ...gospel, time: "20:00" }, { ...revue, starts_on: "2026-12-30" }] });
  state.now += 13 * HOUR;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  const { events } = await state.whatsOn.read(PLACE);
  assert.deepEqual(events.map((row) => [row.title, row.time, row.days]).sort(), [["Gospel", "20:00", ["2026-12-27"]], ["Revy", "19:00", ["2026-12-30"]]]);
});

test("events on a later page of the same calendar stay when only the first is read again", async () => {
  const calendar = "https://town.example.org/calendar";
  const second = `${calendar}?page=2`;
  const pages = { [calendar]: page({ events: [event("Jazz"), event("Fair", { starts_on: "2026-12-28" })], next: second }), [second]: page({ events: [event("Revue", { starts_on: "2026-12-30" })] }) };
  const state = world({ directory: directory(calendar), pages });
  assert.deepEqual(titles(await state.settled()), ["Fair", "Jazz", "Revue"]);
  state.pages[second] = 500;
  state.now += 13 * HOUR;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.deepEqual(titles(await state.whatsOn.read(PLACE)), ["Fair", "Jazz", "Revue"]);
});

test("a listing that states another town is not put in a house of the same name here", async () => {
  const calendar = "https://region.example.org/calendar";
  const at = (title, venue, city = null) => event(title, { venue, city });
  const events = [
    at("Here", "Folkets Hus", "Malmö"), at("Here too", "Folkets Hus", "Malmö C"), at("No town", "Folkets Hus"), at("District", "Limhamns Teater", "Limhamn"),
    at("Lund", "Folkets Hus", "Lund"), at("Lund after the venue", "Folkets Hus, Lund"), at("Unknown town", "Folkets Hus", "Skövde"),
    at("Göteborg", "Folkets Hus", "Göteborg"), at("Göteborg after the venue", "Konserthuset, Göteborg"), at("Göteborg, unknown house", "Pustervik", "Göteborg"),
  ];
  const places = [{ name: "Malmö", lat: 55.6, lng: 13.0, radius_km: 12, calendars: [{ url: calendar, label: "The region" }] }, { name: "Göteborg", lat: 57.7, lng: 11.97, radius_km: 18, calendars: [] }];
  const towns = [{ names: "Malmö", population: 300000, km: 0, lat: 55.6, lng: 13.0 }, { names: "Lund", population: 90000, km: 17, lat: 55.7, lng: 13.19 }, { names: "Limhamn", population: 30000, km: 5, lat: 55.58, lng: 12.93 }];
  const map = [["Folkets Hus", 55.601, 13.01], ["Konserthuset", 55.602, 13.02], ["Limhamns Teater", 55.581, 12.931]].map(([name, lat, lon]) => ({ tags: { name }, lat, lon }));
  const malmo = { ...PLACE, lat: 55.6, lng: 13.0, place: "Malmö" };
  const answer = await world({ directory: { places }, pages: { [calendar]: page({ events }) }, towns, map }).settled(malmo);
  assert.deepEqual(Object.fromEntries(answer.events.map((row) => [row.title, row.lat])), {
    Here: 55.601, "Here too": 55.601, "No town": 55.601, District: 55.581, Lund: null, "Lund after the venue": null, "Unknown town": null,
  });
});

test("a hall named where the town should be leaves the event in its house", async () => {
  const calendar = "https://town.example.org/calendar";
  const events = [event("Opera", { venue: "Ystads teater", city: "Linhartova dvorana" })];
  const map = [{ tags: { name: "Ystads teater" }, lat: 55.427, lon: 13.82 }];
  const answer = await world({ directory: directory(calendar), pages: { [calendar]: page({ events }) }, map }).settled();
  assert.equal(answer.events[0].lat, 55.427);
});

test("when Wikidata refuses, the city is read again after ten minutes and not only the next day", async () => {
  const calendar = "https://town.example.org/calendar";
  const towns = [{ names: "Ystad", population: 21000, website: "https://www.ystad.example.org/", km: 0, lat: 55.43, lng: 13.82 }];
  const pages = { [calendar]: page({ events: [event("Jazz")] }), "https://www.ystad.example.org/": page({ events: [event("Fair", { url: "https://www.ystad.example.org/1" })] }) };
  const state = world({ directory: directory(calendar), pages, towns });
  state.refuse = true;
  assert.deepEqual(titles(await state.settled()), ["Jazz"]);
  assert.equal(state.wikidata, 4);
  state.refuse = false;
  state.now += 11 * 60_000;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.deepEqual(titles(await state.whatsOn.read(PLACE)), ["Fair", "Jazz"]);
  assert.equal(state.asked.filter((url) => url === calendar).length, 1, "what was read is not read again");
  state.now += 11 * 60_000;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.equal(state.wikidata, 8, "answered questions are not asked again");
});

test("two cities read at once ask Wikidata one question at a time", async () => {
  const state = world();
  const other = { ...PLACE, lat: 59.0, lng: 15.0, place: "Elsewhere" };
  await Promise.all([state.settled(), state.settled(other)]);
  assert.deepEqual([state.wikidata, state.most], [8, 1]);
});

test("a caller let in to no more cities still gets what is stored, polls and changes days", async () => {
  const calendar = "https://town.example.org/calendar";
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz")] }) } });
  const asked = [];
  const yes = { admit: (city) => { asked.push(city); return { allowed: true }; } };
  const no = { admit: () => ({ allowed: false, retryAfterSec: 90 }) };
  assert.deepEqual(await state.whatsOn.read(PLACE, no), { error: "rate_limited", retry_after_seconds: 90 });
  assert.equal(state.asked.length, 0, "nothing is read for that caller");
  assert.equal((await state.whatsOn.read(PLACE, yes)).status, "collecting");
  assert.equal((await state.whatsOn.read(PLACE, no)).status, "collecting", "a poll starts nothing, so nothing is refused");
  await state.settled();
  for (let day = 25; day <= 31; day += 1) await state.whatsOn.read({ ...PLACE, from: `2026-12-${day}`, to: `2026-12-${day}` }, yes);
  assert.deepEqual(asked, ["55.43_13.82"], "asked for once, when the city was read");
  state.now += 13 * HOUR;
  const stale = await state.whatsOn.read(PLACE, no);
  assert.deepEqual([stale.status, titles(stale)], ["ready", ["Jazz"]]);
});

test("a calendar added to the directory is read at once, not when the city is due", async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "whats-on-"));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const [one, two] = ["https://town.example.org/calendar", "https://stage.example.net/calendar"];
  const pages = { [one]: page({ events: [event("Jazz")] }), [two]: page({ events: [event("Hamlet")] }) };
  await world({ cacheDir, directory: directory(one), pages }).settled();
  const more = world({ cacheDir, directory: directory(one, two), pages });
  assert.equal((await more.whatsOn.read(PLACE)).status, "ready", "what is known is given meanwhile");
  await more.quiet();
  assert.deepEqual(titles(await more.whatsOn.read(PLACE)), ["Hamlet", "Jazz"]);
  const asked = more.asked.length;
  await more.whatsOn.read(PLACE);
  await more.quiet();
  assert.equal(more.asked.length, asked, "and once is enough");
});

test("the day plan finds what the week showed, by the same name", async () => {
  const calendar = "https://town.example.org/calendar", days = ["2026-12-27", "2026-12-28", "2026-12-29"];
  const spot = { lat: PLACE.lat, lng: PLACE.lng, venue: "Theatre House" };
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [event("Hamlet", { ...spot, dates: days, clocks: { [days[1]]: { time: "19:00" }, [days[2]]: { time: "19:00" } } })] }) } });
  const [week] = (await state.settled()).events;
  const names = days.map((date) => state.whatsOn.chosen(PLACE, { ids: [`live:${date}:${week.plan_id}`], date }).map((stop) => stop.time_window.local_start));
  assert.deepEqual([week.time, names], [null, [[], ["19:00"], ["19:00"]]]);
});

test("a missing screening cannot silently move a saved choice to another showing of the film", async () => {
  const date = "2026-12-27", calendar = "https://town.example.org/calendar";
  const show = (time) => event(`${time} Night Train (OmU)`, {
    venue: "Palace Cinema", categories: ["Film"], lat: PLACE.lat, lng: PLACE.lng, time, url: `https://palace.example/tickets/${time}`,
  });
  const state = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [show("15:15"), show("17:00")] }) } });
  const first = (await state.settled()).events.find((row) => row.time === "15:15");
  const chosen = () => state.whatsOn.chosen(PLACE, { ids: [`live:${date}:${first.plan_id}`], date });
  assert.deepEqual(chosen().map((stop) => stop.time_window.local_start), ["15:15"]);
  state.pages[calendar] = page({ events: [{ ...show("15:15"), cancelled: true }, show("17:00")] });
  state.now += 13 * HOUR;
  await state.whatsOn.read(PLACE);
  await state.quiet();
  assert.deepEqual((await state.whatsOn.read(PLACE)).events.map((row) => row.time), ["17:00"]);
  assert.deepEqual(chosen().map((stop) => stop.time_window.local_start), []);
});

test("a map nudged by a metre is the same question", async () => {
  const calendar = "https://town.example.org/calendar";
  const { settled, whatsOn } = world({ directory: directory(calendar), pages: { [calendar]: page({ events: [event("Jazz")] }) } });
  const { events: [first] } = await settled();
  const { events: [second] } = await whatsOn.read({ ...PLACE, lng: PLACE.lng + 0.000001 });
  assert.equal(first, second, "the very same answer, not one worked out anew");
});

test("a calendar that does not answer is asked again after ten minutes, and that is one miss", async () => {
  const [good, away] = ["https://town.example.org/calendar", "https://away.example.org/calendar"];
  const state = world({ directory: directory(good, away), pages: { [good]: page({ events: [event("Jazz")] }), [away]: 503 } });
  const again = async () => { state.now += 11 * 60_000; await state.whatsOn.read(PLACE); await state.quiet(); };
  assert.deepEqual(titles(await state.settled()), ["Jazz"]);
  await again();
  await again();
  state.pages[away] = page({ events: [event("Revue", { url: "https://away.example.org/1" })] });
  await again();
  assert.deepEqual(titles(await state.whatsOn.read(PLACE)), ["Jazz", "Revue"]);
  assert.equal(state.asked.filter((url) => url === good).length, 1, "what was read is not read again");
});

test("the houses only the register knows are read behind the answer, which says that more is coming", async () => {
  let open, asked = 0;
  const gate = new Promise((resolve) => { open = resolve; });
  const { whatsOn, settled, quiet, ...state } = world({
    directory: directory("https://city.example/kalender"),
    pages: { "https://city.example/kalender": { events: [event("Konsert")] }, "https://hall.example/": { calendars: ["https://hall.example/program"] }, "https://hall.example/program": { events: [event("Pjäs")] } },
    register: { places: async () => [], houses: async () => { asked += 1; await gate; return [{ url: "https://hall.example/", label: "Hall", shows: "stage", at: [55.43, 13.82] }]; } },
  });
  const first = await settled();
  assert.deepEqual([titles(first), first.refining], [["Konsert"], true]);
  open();
  await quiet();
  const second = await whatsOn.read(PLACE);
  assert.deepEqual([titles(second), second.refining], [["Konsert", "Pjäs"], false]);
  const play = second.events.find(({ title }) => title === "Pjäs");
  assert.deepEqual([play.category, play.venue, play.lat], ["stage", "Hall", 55.43], "a house's own calendar tells where, and what it shows");
  assert.equal(state.asked.filter((url) => url === "https://city.example/kalender").length, 1, "what is read is not read again");
  state.now += 13 * HOUR;
  await whatsOn.read(PLACE);
  await quiet();
  assert.equal(asked, 1, "the register is asked once a week");
});

test("a register that does not answer leaves the city as it is", async () => {
  const { whatsOn, settled, quiet } = world({ directory: directory("https://city.example/kalender"), pages: { "https://city.example/kalender": { events: [event("Konsert")] } },
    register: { places: async () => { throw new Error("down"); }, houses: async () => { throw new Error("down"); } } });
  assert.deepEqual(titles(await settled()), ["Konsert"]);
  await quiet();
  const later = await whatsOn.read(PLACE);
  assert.deepEqual([titles(later), later.refining], [["Konsert"], false]);
});

test("a house named for another town is there, and what the register calls a cinema shows films", async () => {
  const house = (label, url) => ({ url, label, shows: null, at: [55.43, 13.82] });
  const { whatsOn, settled, quiet } = world({
    directory: { places: [...directory("https://city.example/kalender").places, { name: "Boden", country: "SE", lat: 65.82, lng: 21.69, radius_km: 15, language: "sv", calendars: [] }] },
    pages: {
      "https://city.example/kalender": { events: [event("På turné", { venue: "Musikhuset Boden" }), event("Hemma", { venue: "Musikhuset Ystad" }), event("Klubb", { venue: "Kulturhuset Trappan" })] },
      "https://grand.example/": { calendars: ["https://grand.example/program"] }, "https://grand.example/program": { events: [event("The Blood Countess")] },
    },
    register: { places: async () => [], houses: async () => [{ ...house("Grand", "https://grand.example/"), shows: "film" }] },
  });
  await settled();
  await quiet();
  const answer = await whatsOn.read(PLACE);
  assert.deepEqual(titles(answer), ["Hemma", "Klubb", "The Blood Countess"]);
  assert.equal(answer.events.find(({ title }) => title === "The Blood Countess").category, "film");
});

test("a house whose own site says another town is left out, also when it was read before anyone asked", async () => {
  const register = { places: async () => [], houses: async () => [["Natural History", "https://museum.example/"], ["The Barn", "https://barn.example/"]].map(([label, url]) => ({ url, label, shows: null, at: [55.43, 13.82] })) };
  const asked = [];
  const pages = {
    "https://museum.example/": { calendars: ["https://museum.example/on"] }, "https://museum.example/on": { events: [event("Dinosaurs")] },
    "https://barn.example/": { calendars: ["https://barn.example/on"] }, "https://barn.example/on": { events: [event("Barn dance")] },
  };
  let judging = false;
  const state = world({ pages, register, readPage: ({ url, body, city }) => {
    if (city) asked.push([url, city.names[0]]);
    return { ...page(JSON.parse(body)), elsewhere: judging && city && url === "https://museum.example/" ? "london" : null };
  } });
  await state.settled();
  await state.quiet();
  assert.deepEqual(titles(await state.whatsOn.read(PLACE)), ["Barn dance", "Dinosaurs"]);
  assert.deepEqual(asked.sort(), [["https://barn.example/", "Ystad"], ["https://museum.example/", "Ystad"]], "only a house's first page is asked, once");
  judging = true;
  const again = world({ pages, register, readPage: ({ url, body, city }) => ({ ...page(JSON.parse(body)), elsewhere: city && url === "https://museum.example/" ? "london" : null }) });
  await again.settled();
  await again.quiet();
  const answer = await again.whatsOn.read(PLACE);
  assert.deepEqual(titles(answer), ["Barn dance"]);
  assert.equal(answer.sources.find(({ host }) => host === "museum.example").status, "elsewhere");
  assert.ok(!again.asked.includes("https://museum.example/on"), "its calendar is not read");
});

test("a listing in another country, or in a club's house in another town, is not here", async () => {
  const { settled } = world({
    directory: directory("https://gallery.example/shows", "https://club.example/"),
    pages: {
      "https://gallery.example/shows": { events: [event("Black Bed", { venue: "MUNCH Oslo, Norway" }), event("Moon", { venue: "Galleri Norr, Ystad, Sweden" }), event("Light", { venue: "Norra huset, Sverige" })] },
      "https://club.example/": { events: [event("Improv Glasgow", { venue: "Glasgow" }), event("Improv Ystad", { venue: "Ystad" }), event("Quiz", { venue: "Havanna" })] },
    },
  });
  const answer = await settled({ ...PLACE, country: undefined });
  assert.deepEqual(titles(answer), ["Improv Ystad", "Light", "Moon", "Quiz"]);
  assert.equal(answer.events.find(({ title }) => title === "Improv Ystad").venue, null, "the town is not its house");
});

test("a house that only names itself all year, and hours in the address field, are not shown", async () => {
  const { settled } = world({
    directory: directory("https://museum.example/on"),
    pages: { "https://museum.example/on": { events: [event("Town calendar", { ends_on: "2027-03-01" }), event("Fält", { ends_on: "2027-03-01", address: "täglich, 10:00 – 19:00 Uhr" })] } },
  });
  assert.deepEqual((await settled()).events.map(({ title, address }) => [title, address]), [["Fält", null]]);
});

test("a promoter found among the houses does not fill the day alone, a tourist office may", async () => {
  const parties = Array.from({ length: 30 }, (_, at) => event(`Nyårsfest nummer ${at}`, { starts_on: "2026-12-31", venue: `Klubb ${String.fromCharCode(65 + at)}x`, url: `https://promoter.example/${at}` }));
  const many = Array.from({ length: 30 }, (_, at) => event(`Program ${at} om något`, { starts_on: "2026-12-31", venue: `Sal ${String.fromCharCode(65 + at)}y`, url: `https://city.example/${at}` }));
  const { whatsOn, settled, quiet } = world({
    directory: directory("https://city.example/kalender"),
    pages: { "https://city.example/kalender": { events: many }, "https://promoter.example/": { events: parties } },
    register: { places: async () => [], houses: async () => [{ url: "https://promoter.example/", label: "Promoter", shows: null, at: null }] },
  });
  await settled();
  await quiet();
  const hosts = Map.groupBy((await whatsOn.read(PLACE)).events, ({ link_host: host }) => host);
  assert.deepEqual([hosts.get("city.example").length, hosts.get("promoter.example").length], [30, 6]);
});

test("a city where every page is out of reach at once is asked again before anything is said", async () => {
  const sites = ["one", "two", "three", "four"].map((name) => ({ url: `https://${name}.example/kalender`, label: name, place: "Ystad" }));
  let down = true;
  const state = world({ sleep: async (ms) => { if (ms >= 15_000) down = false; await new Promise(setImmediate); }, directory: { places: [{ lat: PLACE.lat, lng: PLACE.lng, calendars: sites }] } });
  for (const { url } of sites) Object.defineProperty(state.pages, url, { enumerable: true, get: () => { if (down) throw new Error("source_public_address_required"); return page({ events: [event(`Kväll hos ${new URL(url).hostname}`, { url: `${url}/1` })] }); } });
  assert.equal((await state.settled()).total, 4);
});

test("cities asked for at the same time are all read further, in turns", async () => {
  let open = 0, most = 0;
  const houses = async ({ name }) => { most = Math.max(most, open += 1); await new Promise((resolve) => setTimeout(resolve, 5)); open -= 1; return [{ url: `https://hall-${name.toLowerCase()}.example/`, label: `Hall ${name}`, shows: "stage", at: null }]; };
  const towns = ["Aby", "Bby", "Cby", "Dby", "Eby", "Fby"].map((place, at) => ({ ...PLACE, place, lat: 50 + at * 2 }));
  const pages = Object.fromEntries(towns.map(({ place }) => [`https://hall-${place.toLowerCase()}.example/`, { events: [event(`Kväll i ${place}`, { url: `https://hall-${place.toLowerCase()}.example/1` })] }]));
  const { whatsOn, settled } = world({ pages, register: { places: async () => [], houses } });
  const first = await Promise.all(towns.map((town) => settled(town)));
  assert.ok(first.some(({ refining }) => refining), "says that more is coming, also while it waits its turn");
  for (let turn = 0; turn < 200 && (await Promise.all(towns.map((town) => whatsOn.read(town)))).some(({ refining }) => refining); turn += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual((await Promise.all(towns.map((town) => whatsOn.read(town)))).map(({ total }) => total), [1, 1, 1, 1, 1, 1]);
  assert.ok(most <= 3, `at most three at a time, not ${most}`);
});

test("midnight in a form nobody filled in is no hour, except at a club", async () => {
  const { settled } = world({ directory: directory("https://city.example/kalender"), pages: { "https://city.example/kalender": { events: [
    event("Teaterkväll", { url: "https://city.example/1", time: "00:00", category: "stage" }), event("Oscar Mulero DJ set", { url: "https://city.example/2", time: "00:00", category: "nightlife" }),
  ] } } });
  assert.deepEqual(Object.fromEntries((await settled()).events.map(({ title, time }) => [title, time])), { Teaterkväll: null, "Oscar Mulero DJ set": "00:00" });
});

test("a city that could not be read says it is looking while it is asked again, not that nothing is on", async () => {
  const calendar = "https://city.example/kalender";
  const state = world({ directory: directory(calendar), pages: { [calendar]: 503 } });
  assert.equal((await state.settled()).total, 0);
  state.pages[calendar] = page({ events: [event("Jazz")] });
  state.now += 11 * 60_000;
  assert.equal((await state.whatsOn.read(PLACE)).status, "collecting");
  assert.deepEqual(titles(await state.settled()), ["Jazz"]);
});

test("a touring cinema gets its category from the calendar and its location only from a named screening site", async () => {
  const url = "https://screenings.example/program";
  const calendars = [{ label: "Roving Cinema", url, wide: true, shows: "film" }];
  const screens = [["Blue skies", "Evergreen Garden"], ["Hillside", "Orchard Estate"], ["A long walk", null]];
  const pages = { [url]: page({ events: screens.map(([title, venue]) => event(title, { venue, time: "20:30" })) }) };
  const map = [{ tags: { name: "Roving Cinema" }, lat: 55.42, lon: 13.82 },
    { tags: { name: "Evergreen National Botanical Garden" }, lat: 55.44, lon: 13.82 }];
  const state = world({ pages, map, directory: { places: [{ ...PLACE, calendars }] } });
  const answer = await state.settled();
  assert.deepEqual(answer.events.map(e => [e.title, e.venue, e.category, e.lat, e.time]),
    [["Blue skies", "Evergreen Garden", "film", 55.44, "20:30"]]);
  const date = "2026-12-27";
  const stops = state.whatsOn.chosen(PLACE, { ids: [`live:${date}:${answer.events[0].plan_id}`], date });
  assert.deepEqual(stops.map(s => [s.lat, s.time_window.local_start]), [[55.44, "20:30"]]);
});

test("a named auditorium stays with its checked calendar and cannot move other events into the building", async () => {
  const url = "https://picture.example/upcoming", label = "Picture Palace";
  const rooms = { url: "https://picture.example/auditoriums", names: ["Sala Aurora", "Sala Luna"] };
  const calendars = [{ url, label, rooms }];
  const link = "https://picture.example/film";
  const screening = (title, overrides) => event(title, { venue: "Sala Aurora", time: "15:30", url: link, ...overrides });
  const pages = { [url]: page({ events: [
    screening("Morning lights"), screening("Elsewhere", { url: "https://other.example/screen" }),
    screening("Second screen", { venue: "Sala Aurora West" }), screening("A tour", { address: "Unlisted Way 24" }),
    screening("On the road", { city: "Ystad" }), screening("Moonlight", { venue: "Sala Luna" }),
  ] }) };
  const map = [{ tags: { name: label }, lat: 55.44, lon: 13.82 },
    { tags: { name: "Sala Luna" }, lat: 55.42, lon: 13.81 }];
  const state = world({ pages, map, directory: { places: [{ ...PLACE, calendars }] } });
  const answer = await state.settled();
  const byTitle = (name) => answer.events.find(e => e.title === name);
  const own = byTitle("Morning lights");
  assert.deepEqual([own.venue, own.lat, own.lng], ["Picture Palace, Sala Aurora", 55.44, 13.82]);
  assert.equal(byTitle("Moonlight").lat, 55.42);
  for (const name of ["Elsewhere", "Second screen", "A tour", "On the road"]) {
    assert.equal(byTitle(name).lat, null, name);
    assert.equal(byTitle(name).plan_id, null, name);
  }
  const date = "2026-12-27";
  const stops = state.whatsOn.chosen(PLACE, { date, ids: [`live:${date}:${own.plan_id}`] });
  assert.deepEqual(stops.map(s => [s.chosen_event.venue, s.time_window.local_start, s.source.url]),
    [["Picture Palace, Sala Aurora", "15:30", link]]);
});

test("the same room name outside the checked programme gives no location", async () => {
  const url = "https://picture.example/upcoming", label = "Picture Palace";
  const rooms = { url: "https://picture.example/auditoriums", names: ["Sala Aurora"] };
  const entry = event("Winter light", { venue: "Sala Aurora", time: "15:30", url: "https://picture.example/show" });
  const pages = { [url]: page({ events: [entry] }) };
  const map = [{ tags: { name: label }, lat: 55.44, lon: 13.82 }];
  for (const [calendar, points] of [[{ url, label }, map], [{ url, label, rooms }, []], [{ url, label, rooms, wide: true }, map]]) {
    const state = world({ pages, map: points, directory: { places: [{ ...PLACE, calendars: [calendar] }] } });
    const answer = await state.settled();
    assert.deepEqual(answer.events.map(e => e.plan_id), calendar.wide ? [] : [null]);
  }
});

test("a seller for a whole country counts where it says that its event is, and only there", async () => {
  const url = "https://tickets.example/all", told = (title, extra) => event(title, { ...extra, url: `https://tickets.example/e/${title.replace(/ /g, "-")}` });
  const pages = { [url]: page({ events: [
    told("Songs in the park", { venue: "Folkparken", address: "Folkparken, Ystad, Schweden" }), told("Far away", { address: "Stora Arenan, Stockholm, Sverige" }),
    told("Over the sound", { address: "Royal Arena, Copenhagen, Denmark" }), told("Unplaced"), told("A town nobody knows", { address: "Lilla Huset, Obekantby, Sverige" }),
    told("Winter Festival Y-stad"), told("Winter Festival Ystad"), told("Evening play", { venue: "Ystad · Lilla Teatern" }), told("Other play", { venue: "Stockholm · Stora Teatern" }),
  ] }) };
  const state = world({ pages, directory: { places: [], countries: [{ country: "SE", language: "sv", calendars: [{ label: "Tickets", url }] }] } });
  const answer = await state.settled();
  assert.deepEqual(answer.events.map(({ title, venue }) => [title, venue]).sort(), [["Evening play", "Lilla Teatern"], ["Songs in the park", "Folkparken"], ["Winter Festival Ystad", null]]);
});

test("a map pin left where the page's template put it sends nobody across the world", async () => {
  const url = "https://town.example.org/calendar", pins = { Harbour: [55.4301, 13.8202], Template: [40.7128, -74.006] };
  const listed = Object.keys(pins).map((title) => event(title, { venue: `${title} House`, url: `https://town.example.org/e/${title}` }));
  const pages = { [url]: page({ events: listed }), ...Object.fromEntries(listed.map(({ url: own }) => [own, page({})])) };
  const facts = { listed: [], days: [{ date: "2026-12-27", time: null, end_time: null }], ranges: [], over: [], clocks: [], weekly: {}, place: null, address: null, state: null, length: 900, shown: [] };
  const state = world({ pages, directory: directory(url), readOwnPage: ({ url: own }) => ({ ...facts, names: [own.split("/").at(-1)], shown: [own.split("/").at(-1)], spot: pins[own.split("/").at(-1)] || null }) });
  let answer = await state.settled();
  for (let turn = 0; turn < 20 && !answer.events.some(({ lat }) => lat !== null); turn += 1) { await state.quiet(); answer = await state.settled(); }
  assert.deepEqual(answer.events.map(({ title, lat }) => [title, lat]).sort(), [["Harbour", 55.4301], ["Template", null]]);
});
