import assert from "node:assert/strict";
import test from "node:test";
import { arrivedSince, canJoinDay, categoryCounts, checkedWords, chooseForCard, chosenEventFacts, clockOn, emptyDayWords, eventsOn, filterEvents, firstRows, fullestDay, gatherScreenings, groupDay, hasBegun,
  onDayWords, openWords, planChoiceId, POLL_DELAYS_MS, priceWords, readSources, readWhatsOn, SLOW_POLL_DELAYS_MS, untilWords, whatsOnAsk, whatsOnRange } from "../src/lib/whats-on.mjs";

const TODAY = "2026-12-25";
let next = 0;
const event = (extra = {}) => ({ id: `e${next += 1}`, title: "Concert", category: "music", kind: "dated", days: ["2026-12-26"], starts_on: "2026-12-26", ends_on: null,
  time: null, end_time: null, venue: null, address: null, lat: null, lng: null, distance_km: null, price: null, url: "https://city.example/e", link_host: "city.example",
  source_label: "City", sources: [], year_inferred: false, ...extra });
const ids = (events) => events.map((row) => row.id);

test("the range is what is left of the trip, or the day and the six after it", () => {
  const trip = ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"];
  assert.deepEqual(whatsOnRange("2026-12-26", trip, TODAY), { from: TODAY, to: "2026-12-27" });
  assert.deepEqual(whatsOnRange("2026-12-30", [], TODAY), { from: "2026-12-30", to: "2027-01-05" });
  assert.deepEqual(whatsOnRange("2027-01-20", trip, TODAY), { from: "2027-01-20", to: "2027-01-26" }, "a day outside the trip is a day of its own");
  assert.equal(whatsOnRange("2026-12-24", trip, TODAY), null, "a day gone by has nothing ahead");
  assert.equal(whatsOnRange(null, [], TODAY), null);
  const long = Array.from({ length: 20 }, (_, i) => new Date(Date.UTC(2026, 11, 25 + i)).toISOString().slice(0, 10));
  assert.deepEqual(whatsOnRange(TODAY, long, TODAY), { from: TODAY, to: "2027-01-07" }, "at most fourteen days");
});

test("the question carries the trusted place, never an exact position", () => {
  const response = { agnostic_route_output_experiment: { source_status: { anchor: { lat: 38.712345, lng: -9.139876 } },
    intake: { resolved: { label: "Lisboa, Portugal", place_ref: "r5400890", country_code: "pt" } } } };
  assert.deepEqual(whatsOnAsk({ response, dayIso: TODAY, todayIso: TODAY }),
    { lat: 38.712, lng: -9.14, place: "Lisboa, Portugal", place_ref: "r5400890", country: "PT", from: TODAY, to: "2026-12-31" });
  assert.equal(whatsOnAsk({ response: {}, dayIso: TODAY, todayIso: TODAY }), null);
});

test("an answer is read strictly: only its contract, only pages that open, only clocks", () => {
  assert.equal(readWhatsOn({ contract: "other", status: "ready" }), null);
  assert.equal(readWhatsOn(null), null);
  assert.equal(readWhatsOn({ contract: "whats_on_v1", status: "off" }).status, "off");
  const answer = readWhatsOn({ contract: "whats_on_v1", status: "ready", from: TODAY, to: "2026-12-31", updated_at: "x", sources: null,
    events: [event({ id: "a", time: "evening", category: "rave" }), event({ id: "b", url: "javascript:alert(1)" }), event({ id: "c", days: [] }), null] });
  assert.deepEqual(ids(answer.events), ["a"]);
  assert.deepEqual([answer.events[0].time, answer.events[0].category, answer.updated_at, answer.sources], [null, "other", null, []]);
});

test("a day reads by the clock, then what has no time, then what runs for weeks", () => {
  const rows = [event({ id: "run", kind: "running", time: "10:00" }), event({ id: "none" }), event({ id: "late", time: "21:00" }), event({ id: "noon", time: "12:00" }),
    event({ id: "same", time: "12:00" }), event({ id: "early", time: "00:30" })];
  assert.deepEqual(groupDay(rows).map((group) => [group.key, ids(group.events)]),
    [["night", ["early"]], ["day", ["noon", "same"]], ["evening", ["late"]], ["untimed", ["none"]], ["running", ["run"]]]);
  assert.deepEqual(firstRows(groupDay(rows), 2).map((group) => [group.key, group.events.length]), [["night", 1], ["day", 1]]);
});

test("what has begun today comes last, unless its page prints an end still ahead", () => {
  assert.equal(hasBegun(event({ time: "10:00" }), "15:00"), true);
  assert.equal(hasBegun(event({ time: "10:00", end_time: "18:00" }), "15:00"), false);
  assert.equal(hasBegun(event({ time: "10:00", end_time: "14:00" }), "15:00"), true);
  assert.equal(hasBegun(event({ time: "22:00", end_time: "03:00" }), "23:30"), false, "it ends after midnight");
  assert.equal(hasBegun(event({ time: "10:00" }), null), false, "another day, or a place whose clock is not known");
  assert.deepEqual(groupDay([event({ id: "gone", time: "09:00" }), event({ id: "x" })], "15:00").map((group) => group.key), ["untimed", "begun"]);
});

test("a day gone by at the place has begun, one to come has not", () => {
  const now = { date: "2026-12-26", clock: "00:20" };
  assert.deepEqual(["2026-12-25", "2026-12-26", "2026-12-27"].map((day) => clockOn(day, now)), ["24:00", "00:20", null]);
  assert.equal(clockOn(TODAY, null), null);
  assert.equal(hasBegun(event({ time: "23:30" }), clockOn("2026-12-25", now)), true);
  assert.equal(hasBegun(event({ time: "22:00", end_time: "03:00" }), clockOn("2026-12-25", now)), false, "it still goes on");
});

test("the card takes the reader's interests first and varies the kinds", () => {
  const music = Array.from({ length: 9 }, (_, i) => event({ id: `m${i}`, time: "20:00" }));
  const rows = [event({ id: "show", category: "exhibition", kind: "running" }), ...music, event({ id: "play", category: "stage", time: "19:00" }), event({ id: "fair", category: "market", time: "10:00" })];
  assert.deepEqual(ids(chooseForCard(rows, { interests: ["live_music"] })), ["fair", "play", "m0", "m1"]);
  assert.deepEqual(ids(chooseForCard(rows, { interests: ["culture"] })), ["play", "m0", "m1", "show"]);
  assert.ok(ids(chooseForCard(rows, { interests: ["live_music"], kept: ["m5", "gone"] })).includes("m5"), "a pick already seen stays");
  assert.equal(chooseForCard([event({ time: "09:00" })], { clock: "12:00" }).length, 0, "nothing that has begun");
});

test("filters count only the kinds there are, and find names without their accents", () => {
  const rows = [event({ id: "a", title: "Noite de São João", venue: "Praça" }), event({ id: "b", category: "market", title: "Feira" })];
  assert.deepEqual(categoryCounts(rows), [{ category: "music", count: 1 }, { category: "market", count: 1 }]);
  assert.deepEqual(categoryCounts(rows, ["sport"]).at(-1), { category: "sport", count: 0 }, "a chosen kind can always be let go");
  assert.deepEqual(ids(filterEvents(rows, { query: "sao praca" })), ["a"]);
  assert.deepEqual(ids(filterEvents(rows, { categories: ["music", "market"] })), ["a", "b"]);
});

test("a held list knows what arrived after it", () => {
  const shown = [event({ id: "a" }), event({ id: "b" })];
  assert.deepEqual(ids(arrivedSince(shown, [event({ id: "c" }), ...shown])), ["c"]);
  assert.deepEqual(arrivedSince(shown, shown), []);
});

test("days are said as a traveller says them, in both languages", () => {
  assert.deepEqual(["2026-12-25", "2026-12-26", "2026-12-28", "2027-01-23"].map((day) => onDayWords(day, TODAY, "sv")), ["idag", "imorgon", "på måndag", "på lördag 23 januari"]);
  assert.deepEqual(["2026-12-25", "2026-12-26", "2026-12-28", "2027-01-23"].map((day) => onDayWords(day, TODAY, "en")), ["today", "tomorrow", "on Monday", "on Saturday 23 January"]);
  assert.equal(untilWords(event({ category: "exhibition", ends_on: "2027-02-14" }), TODAY, "sv"), "Till och med 14 feb");
  assert.equal(untilWords(event({ category: "exhibition", ends_on: "2028-02-14" }), TODAY, "en"), "Until 14 Feb 2028");
  assert.equal(untilWords(event({ category: "stage", kind: "running", starts_on: "2026-12-26", ends_on: "2027-06-20" }), TODAY, "sv"), "Till och med 20 juni, kolla speldagarna på sidan");
  assert.equal(untilWords(event({ category: "exhibition", ends_on: "2027-06-20" }), TODAY, "en"), "Until 20 Jun");
  assert.equal(untilWords(event({ category: "stage", kind: "running", days_named: true, starts_on: "2026-12-26", ends_on: "2027-06-20" }), TODAY, "sv"), "Till och med 20 juni");
  assert.equal(untilWords(event(), TODAY, "sv"), "", "no end on the page, none here");
  assert.equal(openWords({ total: 47, shown: 4, where: "i Lissabon", dayIso: "2026-12-28", todayIso: TODAY, lang: "sv" }), "Se alla 47 i Lissabon på måndag");
  assert.equal(openWords({ total: 2, shown: 2, where: "in Lisbon", dayIso: TODAY, todayIso: TODAY, lang: "en" }), "See more days in Lisbon");
  // The day's only event has begun: one is not "all 1".
  assert.deepEqual(["sv", "en"].map((lang) => openWords({ total: 1, shown: 0, where: lang === "sv" ? "nära dig" : "near you", dayIso: TODAY, todayIso: TODAY, lang })),
    ["Se händelsen nära dig idag", "See the one event near you today"]);
});

test("an empty day says what was read, not that nothing happens", () => {
  assert.equal(emptyDayWords({ dayIso: "2026-12-28", todayIso: TODAY, read: 9, searching: false, lang: "sv" }), "Inget hittat på måndag i de 9 kalendrar vi läst.");
  assert.equal(emptyDayWords({ dayIso: TODAY, todayIso: TODAY, read: 1, searching: false, lang: "en" }), "Nothing found today in the one calendar we read.");
  assert.match(emptyDayWords({ dayIso: TODAY, todayIso: TODAY, read: 9, searching: true, lang: "sv" }), /läses fortfarande/);
  const source = (label, status) => ({ label, status });
  assert.deepEqual(readSources([source("A", "ok"), source("B", "empty"), source("A", "ok"), source("C", "failed"), source("D", "blocked")]), { names: ["A", "B"], read: 3, unread: 2 });
  const rows = [event(), event(), event({ days: ["2026-12-27"] })];
  assert.deepEqual(fullestDay(rows, ["2026-12-25", "2026-12-26", "2026-12-27"], "2026-12-25"), { date: "2026-12-26", count: 2 });
  assert.equal(fullestDay([], ["2026-12-25"], "2026-12-26"), null);
  assert.equal(eventsOn(rows, "2026-12-27").length, 1);
});

test("the page says it is looking for about two minutes, and asks for a few more", () => {
  const sum = (delays) => delays.reduce((total, ms) => total + ms, 0);
  assert.ok(sum(POLL_DELAYS_MS) <= 120000);
  assert.ok(sum(SLOW_POLL_DELAYS_MS) <= 300000);
  const all = [...POLL_DELAYS_MS, ...SLOW_POLL_DELAYS_MS];
  assert.deepEqual([...all].sort((a, b) => a - b), all, "the pauses only grow");
});

test("a day opens its own evening's page", () => {
  const url = (day) => `https://tickets.example.org/aladdin-${day}`;
  const event = { id: "a", title: "Aladdin", days: ["2026-12-28", "2026-12-31"], url: url(28), links: { "2026-12-28": url(28), "2026-12-31": url(31) } };
  assert.deepEqual(["2026-12-28", "2026-12-31"].map((day) => eventsOn([event], day)[0].url), [url(28), url(31)]);
});

test("a day shows its own clock when the days differ", () => {
  const event = { id: "a", title: "Hamlet", days: ["2026-12-26", "2026-12-31", "2027-01-01"], time: null, end_time: null,
    times: { "2026-12-26": { time: "20:15", end_time: "22:15" }, "2026-12-31": { time: "20:00", end_time: null } } };
  const on = (day) => eventsOn([event], day).map((row) => [row.time, row.end_time]);
  assert.deepEqual(on("2026-12-26"), [["20:15", "22:15"]]);
  assert.deepEqual(on("2026-12-31"), [["20:00", null]]);
  assert.deepEqual(on("2027-01-01"), [[null, null]]);
});

test("free is said in the reader's language, a machine's price as money, others as printed", () => {
  const words = (lang) => ["gratuito", "Entrée libre", "0.00 EUR", "12 EUR", "42.75 EUR", "ab 12 Euro", null].map((price) => priceWords(price, lang).replace(/\s/g, " "));
  assert.deepEqual(words("sv"), ["gratis", "gratis", "gratis", "12 €", "42,75 €", "ab 12 Euro", ""]);
  assert.deepEqual(words("en"), ["free", "free", "free", "€12", "€42.75", "ab 12 Euro", ""]);
});

test("of two alike the card takes the nearer one", () => {
  const show = (id, distance_km) => ({ id, category: "stage", kind: "dated", time: "11:00", end_time: null, distance_km });
  assert.deepEqual(chooseForCard([show("far", 7.4), show("near", 0.4)], { limit: 1 }).map((event) => event.id), ["near"]);
});

const DAY = "2026-12-26", PLAN = "a".repeat(32);
const placed = (extra = {}) => event({ plan_id: PLAN, lat: 59.33, lng: 18.07, time: "19:00", ...extra });
const near = [{ lat: 59.335, lng: 18.07 }];

test("an event can join the day when it has a place near it, an hour ahead and seats left", () => {
  const joins = (extra, more = {}) => canJoinDay(placed(extra), { dayIso: DAY, clock: "14:00", stops: near, ...more });
  assert.equal(joins({}), true);
  assert.equal(planChoiceId(placed(), DAY), `live:${DAY}:${PLAN}`);
  for (const [why, extra] of [["no place", { lat: null, lng: null }], ["no name for it", { plan_id: null }], ["no hour", { time: null }], ["begun", { time: "13:00" }],
    ["a club after midnight", { time: "01:00" }], ["sold out", { tickets: "sold_out" }], ["another day", { days: ["2026-12-27"] }], ["another trip", { lat: 59.6 }]]) assert.equal(joins(extra), false, why);
  assert.equal(joins({}, { stops: [] }), false);
  // A market that is open all day can still be gone to; a concert that has begun cannot.
  assert.equal(joins({ category: "market", time: "10:00", end_time: "18:00" }), true);
  assert.equal(joins({ category: "music", time: "10:00", end_time: "18:00" }), false);
  // What runs for weeks needs no hour, but a play in repertory does.
  assert.equal(joins({ kind: "running", time: null, category: "exhibition", ends_on: "2027-02-01" }), true);
  assert.equal(joins({ kind: "running", time: null, category: "stage", ends_on: "2027-02-01" }), false);
});

test("a cinema with many screenings is one line, a few stay as they are", () => {
  const films = Array.from({ length: 5 }, (_, i) => event({ id: `f${i}`, category: "film", venue: `Zita Salong ${i + 1}`, time: `1${i}:00` }));
  const rows = gatherScreenings([films[0], event({ id: "gig", venue: "Zita" }), ...films.slice(1), event({ id: "other", category: "film", venue: "Rio" })]);
  assert.deepEqual(rows.map((row) => row.events?.length ?? row.event.id), [5, "gig", "other"]);
  assert.deepEqual(gatherScreenings(films.slice(0, 3)).map((row) => row.event.id), ["f0", "f1", "f2"]);
});

test("the day says of a chosen event what its page says, and when it was last asked", () => {
  const stop = (chosen, window, extra = {}) => ({ address: "Rua A 1", source: { label: "Venue", url: "https://venue.example/e" }, time_window: window, chosen_event: { category: "music", venue: "Capela", price: null, ...chosen }, ...extra });
  const gig = chosenEventFacts(stop({ price: "12 EUR", tickets: "few_left" }, { local_start: "19:00", local_end: "21:00" }), DAY, "sv");
  assert.deepEqual([gig.starts, gig.when, gig.venue, gig.address, gig.tickets, gig.url], ["19:00", "19:00–21:00", "Capela", "Rua A 1", "få biljetter kvar", "https://venue.example/e"]);
  assert.equal(chosenEventFacts(stop({}, { local_start: "19:00" }), DAY, "sv").when, "Börjar 19:00", "no end is made up");
  const market = chosenEventFacts(stop({ category: "market" }, { local_start: "10:00", local_end: "18:00" }), DAY, "en");
  assert.deepEqual([market.starts, market.when], [null, "Open 10:00–18:00"]);
  assert.match(chosenEventFacts(stop({ category: "exhibition" }, { kind: "period" }, { starts_on: "2026-11-01", ends_on: "2027-02-14" }), DAY, "en").when, /check the opening hours/);
  assert.equal(chosenEventFacts(stop({}, {}, { source: { label: "X", url: "javascript:alert(1)" } }), DAY, "en").url, null);

  const noon = new Date(2026, 11, 26, 14, 20);
  assert.equal(checkedWords(noon.toISOString(), "sv", new Date(2026, 11, 26, 18, 0)), "kontrollerad 14:20");
  assert.match(checkedWords(noon.toISOString(), "en", new Date(2026, 11, 28, 18, 0)), /^checked 26 Dec/);
  assert.equal(checkedWords(null, "sv"), "");
});
