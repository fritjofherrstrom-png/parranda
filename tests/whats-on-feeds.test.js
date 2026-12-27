"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { FEEDS, feedsFor, readFeed } = require("../server/whats-on/feeds");
const { clock, rawEvent } = require("../server/whats-on/raw-event");

const QUERY = { point: { lat: 45.76, lng: 4.84 }, from: "2026-12-25", to: "2027-01-08", today: "2026-12-25", timezone: "Europe/Paris", names: ["Lyon"] };
const feed = (id) => FEEDS.find((row) => row.id === id);

// Replies by a piece of the address, first match wins.
function serving(replies) {
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    const found = replies.find(([part]) => url.includes(part));
    if (!found) return { status: "failed", reason: "http_404" };
    const reply = typeof found[1] === "function" ? found[1](url) : found[1];
    return reply.status ? reply : { status: "ok", url, contentType: "application/json", body: typeof reply === "string" ? reply : JSON.stringify(reply) };
  };
  return { asked, get };
}
const read = async (id, replies, query = {}, more = {}) => {
  const served = serving(replies);
  return { ...(await readFeed(feed(id), { ...QUERY, ...query }, { get: served.get, ...more })), asked: served.asked };
};

test("a clock is read only when the text is one time and nothing else", () => {
  for (const [text, time] of [["21h", "21:00"], ["20.30 h", "20:30"], ["9:05", "09:05"], ["19:00:00", "19:00"], ["vários horários", null], ["sex 21h, dom 17h", null], ["21", null], ["25:00", null], [null, null]]) {
    assert.equal(clock(text), time, String(text));
  }
});

test("a raw event keeps what the source said and leaves the rest empty", () => {
  assert.equal(rawEvent({ title: "No link", starts_on: "2026-12-26" }), null);
  assert.equal(rawEvent({ title: "No day", url: "https://a.example.org" }), null);
  const event = rawEvent({ title: "Mat &amp; vin<br>", url: "www.example.org/x", starts_on: "2026-12-26", ends_on: "2026-12-26", time: "soon", lat: 0, lng: 0 });
  assert.deepEqual([event.title, event.url, event.ends_on, event.time, event.venue, event.lat], ["Mat & vin", "https://www.example.org/x", null, null, null, null]);
  const sessions = rawEvent({ title: "Hamlet", url: "https://a.example.org", dates: ["2026-12-28", "2026-12-26", "2026-12-26"], ends_on: "2027-03-01" });
  assert.deepEqual([sessions.starts_on, sessions.ends_on, sessions.dates], ["2026-12-26", null, ["2026-12-26", "2026-12-28"]]);
});

test("feeds are chosen by where the point is", () => {
  const ids = (lat, lng, timezone) => feedsFor({ point: { lat, lng }, timezone }).map((row) => row.id);
  assert.deepEqual(ids(45.76, 4.84, "Europe/Paris"), ["openagenda"]);
  assert.deepEqual(ids(38.71, -9.14, "Europe/Lisbon"), ["agenda-lisboa"]);
  assert.deepEqual(ids(52.52, 13.4, "Europe/Berlin"), ["kulturdaten-berlin"]);
  assert.deepEqual(ids(-33.9, 151.2, "Australia/Sydney"), []);
});

test("OpenAgenda reads the national lists and the place's own, and one row per clock time", async () => {
  const listing = {
    title: { fr: "Le Cid" }, canonicalUrl: "https://openagenda.com/x/events/le-cid", attendanceMode: 1, keywords: { fr: ["théâtre"] }, conditions: { fr: "12 €" },
    location: { name: "Célestins", address: "4 rue Charles Dullin", city: "Lyon", latitude: 45.759, longitude: 4.831 },
    timings: [
      { begin: "2026-12-20T20:00:00+01:00", end: "2026-12-20T22:00:00+01:00" }, { begin: "2026-12-26T20:00:00+01:00", end: "2026-12-26T22:00:00+01:00" },
      { begin: "2026-12-27T20:00:00+01:00", end: "2026-12-27T22:00:00+01:00" }, { begin: "2026-12-27T15:00:00+01:00", end: "2026-12-27T17:00:00+01:00" },
    ],
  };
  const { status, complete, events, asked } = await read("openagenda", [
    ["agendas.json", { agendas: [
      { uid: 77, title: "Ville de Lyon", summary: { publishedEvents: { upcoming: 40 } } },
      { uid: 78, title: "Lyonnais", summary: { publishedEvents: { upcoming: 90 } } }, { uid: 79, title: "Lyon vide", summary: { publishedEvents: { upcoming: 1 } } },
    ] }],
    ["/agendas/77/", { events: [listing, { ...listing, attendanceMode: 2 }] }], ["/events.v2.json", { events: [] }],
  ]);
  assert.equal(status, "ok");
  assert.equal(complete, true);
  assert.deepEqual(asked.slice(1).map((url) => /agendas\/(\d+)/.exec(url)[1]), ["1681273", "9364747", "9969608", "77"]);
  assert.deepEqual(events.filter((event) => !event.cancelled).map(({ time, end_time, dates, starts_on }) => ({ time, end_time, dates, starts_on })), [
    { time: "20:00", end_time: "22:00", dates: ["2026-12-26", "2026-12-27"], starts_on: "2026-12-26" },
    { time: "15:00", end_time: "17:00", dates: null, starts_on: "2026-12-27" },
  ]);
  assert.deepEqual([events[0].venue, events[0].city, events[0].price, events[0].lat], ["Célestins", "Lyon", "12 €", 45.759]);
  assert.equal(events.filter((event) => event.cancelled).length, 2, "an online event is marked as unusable");
});

test("OpenAgenda: moved online, postponed and called off are unusable, moved to a new day and full are not", async () => {
  const listing = (status) => ({ title: { fr: `Statut ${status}` }, canonicalUrl: `https://openagenda.com/x/events/${status}`, attendanceMode: 1, status, timings: [{ begin: "2026-12-27T20:00:00+01:00", end: "2026-12-27T22:00:00+01:00" }] });
  const { events } = await read("openagenda", [["agendas.json", {}], ["/agendas/1681273/", { events: [1, 2, 3, 4, 5, 6].map(listing) }], ["/events.v2.json", { events: [] }]]);
  assert.deepEqual(events.map((event) => [event.title.at(-1), event.cancelled]), [["1", false], ["2", false], ["3", true], ["4", true], ["5", false], ["6", true]]);
});

test("Lisbon's agenda is read page by page and shown as it comes", async () => {
  const row = (number, fields) => ({ title: { rendered: `Peça ${number}` }, link: `https://www.agendalx.pt/events/${number}`, occurences: ["2026-12-20", "2026-12-27"], string_times: "21h", venue: { x: { name: "Teatro" } }, subject: "teatro", ...fields });
  const shown = [];
  const { events, asked } = await read("agenda-lisboa", [["&page=1", [row(1), row(2, { string_times: "vários horários" })]], ["&page=2", [row(3)]], ["&page=3", []]], {}, { onPage: (found) => shown.push(found.length) });
  assert.equal(asked.length, 3);
  assert.deepEqual(shown, [2, 3, 3]);
  assert.deepEqual(events.map((event) => [event.title, event.starts_on, event.time]), [["Peça 1", "2026-12-27", "21:00"], ["Peça 2", "2026-12-27", null], ["Peça 3", "2026-12-27", "21:00"]]);
});

test("Berlin's listings wait for their public link, which is remembered", async () => {
  const listing = (id) => ({ attractions: [{ referenceId: id, referenceLabel: { de: `Schau ${id}` } }], locations: [{ referenceLabel: { de: "Haus" } }], schedule: { startDate: "2026-12-26", endDate: "2026-12-26", startTime: "19:00:00", endTime: "21:00:00" }, scheduleStatus: "event.scheduled", admission: {} });
  const replies = [["/events?", { data: { page: 1, pageSize: 500, totalCount: 2, events: [listing("a"), listing("b")] } }], ["/attractions/a", { data: { attraction: { website: "https://a.example.org/", tags: ["attraction.category.Exhibitions"] } } }], ["/attractions/b", { data: { attraction: {} } }]];
  const memory = {};
  const first = await read("kulturdaten-berlin", replies, {}, { memory });
  assert.deepEqual(first.events.map(({ title, url, time, end_time, categories }) => ({ title, url, time, end_time, categories })), [{ title: "Schau a", url: "https://a.example.org/", time: "19:00", end_time: "21:00", categories: ["Exhibitions"] }]);
  const second = await read("kulturdaten-berlin", replies, {}, { memory });
  assert.equal(second.asked.length, 1, "nothing is looked up twice");
  assert.equal(second.events.length, 1);
});

test("a feed that breaks half way says so and keeps what it gave", async () => {
  const row = { title: { rendered: "Peça" }, link: "https://www.agendalx.pt/events/1", occurences: ["2026-12-27"] };
  const half = await read("agenda-lisboa", [["&page=1", [row]], ["&page=2", { status: "failed", reason: "timeout" }]]);
  assert.deepEqual([half.status, half.complete, half.events.length], ["ok", false, 1]);
  assert.equal((await read("agenda-lisboa", [["&page=1", { status: "blocked", reason: "robots_disallowed" }]])).status, "blocked");
  assert.deepEqual((({ status, reason }) => [status, reason])(await read("agenda-lisboa", [["&page=1", "<html>down</html>"]])), ["failed", "unexpected_reply"]);
  assert.equal((await read("agenda-lisboa", [["&page=1", []]])).status, "empty");
});

test("every row with a reply of nothing useful gives no event and does not break", async () => {
  for (const row of FEEDS) {
    const result = await readFeed(row, QUERY, { get: serving([["", {}]]).get });
    assert.equal(result.events.length, 0, row.id);
  }
});

test("a city with more than a thousand rows is read to its last day, and a show's evenings are one listing", async () => {
  const tickets = feedsFor({ point: QUERY.point, timezone: QUERY.timezone, keys: { ticketmaster: "test-key" } }).find((row) => row.id === "ticketmaster");
  const evening = (date) => ({ name: "Aladdin", url: `https://www.ticketmaster.com/aladdin-${date}`, dates: { start: { localDate: date, localTime: "19:00:00" } }, _embedded: { venues: [{ name: "Amsterdam" }] } });
  const answer = (number, totalPages, dates) => ({ page: { size: 200, number, totalPages }, _embedded: { events: dates.map(evening) } });
  const asked = [];
  const get = async (address) => {
    const params = new URL(address).searchParams, from = params.get("localStartDateTime").slice(0, 10), page = Number(params.get("page") || 0);
    asked.push(`${from} ${page}`);
    const body = from === "2026-12-25" ? answer(page, 8, ["2026-12-26", "2026-12-28"]) : answer(page, 1, ["2026-12-28", "2026-12-31"]);
    return { status: "ok", contentType: "application/json", body: JSON.stringify(body) };
  };
  const { events, complete } = await readFeed(tickets, QUERY, { get });
  assert.deepEqual(asked, ["2026-12-25 0", "2026-12-25 1", "2026-12-25 2", "2026-12-25 3", "2026-12-25 4", "2026-12-28 0"]);
  assert.deepEqual([events.length, complete, events[0].dates, events[0].links["2026-12-31"]], [1, true, ["2026-12-26", "2026-12-28", "2026-12-31"], "https://www.ticketmaster.com/aladdin-2026-12-31"]);
});

test("a page that does not answer is asked once more, and half a list is not taken for the whole", async () => {
  const tickets = feedsFor({ point: QUERY.point, timezone: QUERY.timezone, keys: { ticketmaster: "test-key" } }).find((row) => row.id === "ticketmaster");
  const show = (name) => ({ name, url: `https://www.ticketmaster.com/${name}`, dates: { start: { localDate: "2026-12-28" } } });
  const reading = async (fails) => {
    let asked = 0;
    const get = async (address) => {
      const page = Number(new URL(address).searchParams.get("page") || 0);
      if (page === 1 && (asked += 1) <= fails) return { status: "failed", reason: "unreachable" };
      return { status: "ok", contentType: "application/json", body: JSON.stringify({ page: { size: 200, number: page, totalPages: 3 }, _embedded: { events: [show(`show-${page}`)] } }) };
    };
    const { events, complete, more } = await readFeed(tickets, QUERY, { get });
    return [events.length, complete, more];
  };
  assert.deepEqual([await reading(1), await reading(2)], [[3, true, false], [1, false, true]]);
});

test("Ticketmaster is read only with a key, page by page, and never invents a clock", async () => {
  const place = { point: QUERY.point, timezone: QUERY.timezone };
  assert.equal(feedsFor(place).some((row) => row.id === "ticketmaster"), false);
  const tickets = feedsFor({ ...place, keys: { ticketmaster: "test-key" } }).find((row) => row.id === "ticketmaster");
  const show = (name, start, more = {}) => ({
    name, url: `https://www.ticketmaster.fr/${name}`, dates: { start, status: { code: "onsale" }, ...more },
    classifications: [{ segment: { name: "Music" }, genre: { name: "Undefined" } }],
    _embedded: { venues: [{ name: "Halle", city: { name: "Lyon" }, address: { line1: "1 rue" }, location: { latitude: "45.76", longitude: "4.85" } }] },
  });
  const replies = [
    ["page=1", { page: { number: 1, totalPages: 2 }, _embedded: { events: [show("off", { localDate: "2026-12-28" }, { status: { code: "cancelled" } })] } }],
    ["discovery", { page: { number: 0, totalPages: 2 }, _embedded: { events: [
      show("a", { localDate: "2026-12-27", localTime: "20:00:00" }), show("b", { localDate: "2026-12-27", localTime: "00:00:00", timeTBA: true }), show("c", { localDate: "2026-12-27", dateTBA: true })] } }],
  ];
  const served = serving(replies);
  const { status, events } = await readFeed(tickets, QUERY, { get: served.get });
  assert.equal(status, "ok");
  assert.deepEqual(events.map((row) => [row.title, row.time, row.lat, row.categories, row.cancelled]), [["a", "20:00", 45.76, ["Music"], false], ["b", null, 45.76, ["Music"], false], ["off", null, 45.76, ["Music"], true]]);
  assert.equal(served.asked.length, 2);
  assert.match(served.asked[0], /localStartDateTime=2026-12-25T00%3A00%3A00%2C2027-01-08T23%3A59%3A59/);
});
