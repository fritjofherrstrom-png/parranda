import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { isoDateFromOffset as date } from "../src/lib/anywhere-payload.mjs";

// The guide asks once the reader comes near it; jsdom has no layout to say so.
let near = true;
globalThis.IntersectionObserver = class {
  constructor(callback) { this.callback = callback; }
  observe() { if (near) this.callback([{ isIntersecting: true }]); }
  disconnect() {}
};

const stop = (id, i) => ({ id, label: `Place ${id}`, lat: 55.6 + i / 1000, lng: 13, type: "museum", tags: [], covered_preferences: ["culture"] });
const day = (offset = 0) => ({
  days: [{ date: date(offset), experimental_agnostic_route_applied: true, primary_route: { id: "__agnostic_compose__", main_stops: ["a", "b"].map(stop), estimated_km: 0.9,
    legs: [], map_route_points: [], map_path_points: [] }, alternatives: [] }],
  agnostic_route_output_experiment: { intake: { status: "resolved", query: "Testville", resolved: { label: "Testville, Testland", lat: 55.6, lng: 13, place_ref: "r123", country_code: "se" } },
    promotion: { promote: true, readiness: "promotable_limited" }, source_status: { status: "loaded:10", anchor: { lat: 55.6, lng: 13 } } },
});
const event = (id, extra = {}) => ({ id, title: `Event ${id}`, category: "music", kind: "dated", days: [date(0)], starts_on: date(0), ends_on: null, time: "23:59", end_time: null,
  venue: "The Hall", address: null, lat: 55.6, lng: 13, distance_km: 1.24, price: null, url: `https://city.example/${id}`, link_host: "city.example", source_label: "City calendar",
  sources: [], year_inferred: false, ...extra });
const source = (label, status = "ok") => ({ label, host: "city.example", url: "https://city.example", events: 1, status });
const found = (events, status = "ready", sources = [source("City calendar"), source("Tourist office", "empty"), source("Old hall", "failed")]) =>
  ({ contract: "whats_on_v1", status, updated_at: new Date().toISOString(), from: date(0), to: date(6), events, total: events.length, counts: {}, sources });

const asked = (h) => h.fetchMock.calls.filter((call) => call.url === "/api/whats-on");
const card = (h) => h.container.querySelector("[data-whats-on-card]");
const sheet = (h) => h.container.querySelector('[role="dialog"]');
const show = (h, state) => h.act(() => {
  Object.defineProperty(h.document, "visibilityState", { value: state, configurable: true });
  h.document.dispatchEvent(new h.window.Event("visibilitychange"));
});
const type = (h, field, text) => h.act(() => {
  Object.getOwnPropertyDescriptor(h.window.HTMLInputElement.prototype, "value").set.call(field, text);
  field.dispatchEvent(new h.window.Event("input", { bubbles: true }));
});
const button = (h, name, within = h.container) => [...within.querySelectorAll("button")].find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent.trim()));
const click = (h, control) => { assert.ok(control, "control exists"); return h.act(() => control.dispatchEvent(new h.window.Event("click", { bubbles: true }))); };
const titles = (root) => [...root.querySelectorAll("[data-event-row] a")].map((a) => a.textContent);

/** The clock stands at a time the test chooses, on a device in a timezone it chooses. */
function setClock(t, iso, timezone = "Europe/Copenhagen") {
  const own = process.env.TZ;
  process.env.TZ = timezone;
  t.after(() => { if (own === undefined) delete process.env.TZ; else process.env.TZ = own; });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(iso) });
}
/** A day in Copenhagen, with what its own Live found. */
function copenhagen(dateIso, tonight = []) {
  const answer = day();
  answer.days[0].date = dateIso;
  answer.agnostic_route_output_experiment.context = { time: { timezone_known: true, timezone_trust: "coordinate_boundary", timezone: "Europe/Copenhagen" } };
  if (tonight.length) answer.live_events = { selected_date: dateIso, coverage: "covered", pending: false, tonight, this_week: [],
    acquisition: { source_health: { status: "healthy", result: "events_found", reasons: [], selected_source_count: 1, responding_source_count: 1, accepted_event_count: 1 } } };
  return answer;
}

async function open(t, { lang = "en", answer = day() } = {}) {
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Testville&prefs=culture&lang=${lang}`, props: { lang } });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  await h.fetchMock.respond(h.fetchMock.calls[0], answer);
  await h.clock.advance(50);
  return h;
}

test("collecting, then events, a filter, another day, an empty day and the way back", async (t) => {
  const h = await open(t);
  assert.equal(asked(h).length, 1);
  assert.deepEqual(asked(h)[0].body, { lat: 55.6, lng: 13, place: "Testville, Testland", place_ref: "r123", country: "SE", from: date(0), to: date(6) });
  await h.fetchMock.respond(asked(h)[0], found([], "collecting", []));
  assert.match(h.text(), /Looking through the city's calendars/);
  assert.equal(card(h), null, "nothing found is not shown as a list");

  await h.clock.advance(2000);
  const first = [event("m1"), event("m2"), event("m3"), event("show", { category: "exhibition", kind: "running", time: null, days: [0, 1, 2].map((n) => date(n)), ends_on: date(40) }),
    event("play", { category: "stage", time: "23:58" }), event("fair", { category: "market", time: null, days: [date(0), date(1)] })];
  await h.fetchMock.respond(asked(h)[1], found(first, "collecting"));
  assert.equal(titles(card(h)).length, 4);
  assert.ok(titles(card(h)).includes("Event play") && titles(card(h)).includes("Event show"), "culture first, and varied");
  assert.match(card(h).textContent, /23:58/);
  assert.match(card(h).textContent, /The Hall · 1.2 km/);
  assert.match([...card(h).querySelectorAll("span")].find((one) => one.textContent === "1.2 km").className, /whitespace-nowrap/, "the number keeps its unit beside it");
  assert.match(card(h).textContent, /running/);
  assert.doesNotMatch(card(h).textContent, /all day/i, "a missing clock is never a whole day");
  const link = card(h).querySelector("a");
  assert.deepEqual([link.target, link.rel, /^https:\/\/city\.example\//.test(link.href)], ["_blank", "noopener noreferrer", true]);

  await click(h, button(h, /^See all 6 in Testville today$/));
  await h.clock.advance(50);
  assert.match(sheet(h).querySelector("h3").textContent, /What's on in Testville/);
  assert.equal(h.document.activeElement, button(h, /^Close$/, sheet(h)), "focus enters the guide");
  assert.deepEqual([...sheet(h).querySelectorAll("h4")].map((h4) => h4.textContent), ["Evening", "No time given, check the page", "Running"]);
  assert.match(sheet(h).textContent, /No time given, check the page/);
  assert.match(sheet(h).textContent, /Until /);
  assert.equal(sheet(h).querySelectorAll('[role="group"][aria-label="Day"] button').length, 7);
  assert.equal(sheet(h).querySelector('input[type="search"]'), null, "six events need no search");

  // Until the reader has scrolled, what arrives joins the list in its order.
  await h.clock.advance(3000);
  await h.fetchMock.respond(asked(h)[2], found([event("new1", { time: "23:57" }), ...first], "collecting"));
  assert.equal(titles(sheet(h))[0], "Event new1");
  // After that it waits behind a button.
  await h.act(() => { sheet(h).scrollTop = 200; sheet(h).dispatchEvent(new h.window.Event("scroll")); });
  await h.clock.advance(4000);
  await h.fetchMock.respond(asked(h)[3], found([event("new2", { time: "23:56" }), event("new1", { time: "23:57" }), ...first]));
  assert.equal(titles(sheet(h))[0], "Event new1", "the list holds still");
  await click(h, button(h, /^Show 1 more$/, sheet(h)));
  assert.equal(titles(sheet(h))[0], "Event new2");
  assert.equal(h.document.activeElement.textContent, "Event new2", "focus follows the button that went away");
  await h.clock.advance(120000);
  assert.equal(asked(h).length, 4, "a ready answer ends the questions");

  await click(h, button(h, /^Music\s*5$/, sheet(h)));
  assert.equal(titles(sheet(h)).length, 5);
  await click(h, button(h, /^Stage\s*1$/, sheet(h)));
  assert.equal(titles(sheet(h)).length, 6, "several kinds may be chosen");
  assert.match(sheet(h).textContent, /6 of 8 events today/);
  await click(h, button(h, /^Stage\s*1$/, sheet(h)));

  const strip = () => [...sheet(h).querySelectorAll('[role="group"][aria-label="Day"] button')];
  assert.match(strip()[1].getAttribute("aria-label"), /, 2 events$/);
  await click(h, strip()[1]);
  assert.match(sheet(h).textContent, /Nothing we found tomorrow matches your choices/);
  await click(h, button(h, /^Show all 2$/, sheet(h)));
  assert.deepEqual(titles(sheet(h)), ["Event fair", "Event show"]);
  assert.equal(h.document.activeElement.textContent, "Event fair", "the button is gone, and focus is in the list");

  await click(h, strip()[5]);
  assert.match(sheet(h).textContent, /Nothing found on \w+ in the 2 calendars we read\./);
  await click(h, button(h, /^See .*, 8 events$/, sheet(h)));
  assert.equal(strip()[0].getAttribute("aria-pressed"), "true");
  assert.equal(titles(sheet(h)).length, 8);
  assert.equal(h.document.activeElement.textContent, "Event new2", "here too");
  assert.match(sheet(h).querySelector("footer").textContent, /Read: City calendar and Tourist office\. Last read .*One calendar could not be read\./);
  assert.equal([...sheet(h).querySelectorAll("*")].some((node) => node.hasAttribute("disabled")), false);
  assert.equal(sheet(h).querySelector("img"), null);

  await h.act(() => h.window.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" })));
  assert.equal(sheet(h), null);
  assert.equal(h.document.activeElement, button(h, /^See all 8 in Testville today$/), "focus returns to where it opened");
});

test("a long day shows thirty rows, then more, and can be searched", async (t) => {
  const h = await open(t);
  await h.fetchMock.respond(asked(h)[0], found([...Array.from({ length: 47 }, (_, i) => event(`n${i}`, i === 40 ? { title: "Noite de São João" } : {})),
    event("short", { days: [date(1)] })]));
  await click(h, button(h, /^See all 47/));
  assert.equal(titles(sheet(h)).length, 30);
  await click(h, button(h, /^Show more, 17 left$/, sheet(h)));
  assert.equal(titles(sheet(h)).length, 47);
  assert.equal(h.document.activeElement.textContent, "Event n30");
  const search = sheet(h).querySelector('input[type="search"]');
  await type(h, search, "sao joao");
  assert.deepEqual(titles(sheet(h)), ["Noite de São João"]);
  // On a short day of the same answer the field stays under the reader's fingers.
  await click(h, sheet(h).querySelectorAll('[role="group"][aria-label="Day"] button')[1]);
  await type(h, search, "");
  assert.equal(search.isConnected, true);
  assert.deepEqual(titles(sheet(h)), ["Event short"]);
});

test("Swedish reads as Swedish", async (t) => {
  const h = await open(t, { lang: "sv" });
  await h.fetchMock.respond(asked(h)[0], found([], "collecting", []));
  assert.match(h.text(), /Letar i stadens kalendrar/);
  await h.clock.advance(2000);
  await h.fetchMock.respond(asked(h)[1], found(["a", "b", "c", "d", "e"].map((id) => event(id))));
  await click(h, button(h, /^Se alla 5 i Testville idag$/));
  assert.match(sheet(h).textContent, /Det händer i Testville/);
  assert.match(sheet(h).textContent, /Kvällen/);
  assert.match(sheet(h).textContent, /Läst: City calendar och Tourist office\. Senast/);
});

test("off and an empty answer leave the day's own Live as it was and are asked once, an error twice more", async (t) => {
  for (const [body, status, questions] of [[{ contract: "whats_on_v1", status: "off" }, 200, 1], [{ error: "x" }, 500, 3], [found([]), 200, 1]]) {
    const h = await open(t);
    assert.match(h.text(), /Live in Testville/);
    const before = h.text();
    for (let i = 0; i < questions; i += 1) {
      await h.fetchMock.respond(asked(h)[i], body, status);
      await h.clock.advance(20000);
    }
    await h.clock.advance(120000);
    assert.equal(asked(h).length, questions);
    assert.equal(card(h), null);
    assert.equal(h.text(), before);
    await click(h, button(h, /^(Explore live|See)/));
    assert.equal(sheet(h).getAttribute("aria-label"), "Live events", "the Live sheet still opens");
    await h.unmount();
  }
});

test("the search is said for two minutes, goes on quietly, and starts over with the reader", async (t) => {
  const h = await open(t);
  const answerAll = async (ms, body = found([event("a")], "collecting")) => { for (let at = 0; at < ms; at += 1000) {
    const call = asked(h).find((c) => !c.answered && !c.aborted);
    if (call) await h.fetchMock.respond(call, body);
    await h.clock.advance(1000);
  } };
  await answerAll(5000);
  await show(h, "hidden");
  const hidden = asked(h).length;
  await answerAll(60000);
  assert.equal(asked(h).length, hidden, "nothing is asked behind another tab");
  await show(h, "visible");
  assert.equal(asked(h).length, hidden + 1);
  await answerAll(110000);
  assert.match(card(h).textContent, /Still looking/);
  await answerAll(10000);
  assert.doesNotMatch(card(h).textContent, /Still looking/);
  await answerAll(400000);
  const all = asked(h).length;
  assert.ok(all <= hidden + 17, `${all} questions`);
  await answerAll(400000);
  assert.equal(asked(h).length, all, "the questions end");

  // A city that waited its turn is ready when the reader looks again.
  await show(h, "hidden");
  await show(h, "visible");
  assert.equal(asked(h).length, all + 1);
  await answerAll(1000, found([event("late")]));
  assert.deepEqual(titles(card(h)), ["Event late"]);
  await show(h, "visible");
  await h.clock.advance(120000);
  assert.equal(asked(h).length, all + 1, "a whole answer is not asked for again");
});

test("the day's own events stay until the calendars have something for that day", async (t) => {
  setClock(t, "2026-11-10T14:00:00Z");
  const concert = { id: "own", title: "Verified concert", timezone: "Europe/Copenhagen", starts_at: "2026-11-10T19:00:00Z",
    source_label: "Official calendar", source_url: "https://calendar.example/concert" };
  const h = await open(t, { answer: copenhagen("2026-11-10", [concert]) });
  assert.match(h.text(), /Verified concert/);
  await h.fetchMock.respond(asked(h)[0], found([event("later", { days: [date(3)] })], "collecting"));
  assert.match(h.text(), /Verified concert/);
  assert.match(h.text(), /Official calendar/, "and say where they are from");
  assert.doesNotMatch(h.text(), /Nothing found/);

  // The other days are one press away, and the day's own Live sheet from there.
  await click(h, button(h, /^See more days in Testville$/));
  assert.match(sheet(h).textContent, /What's on in Testville/);
  await click(h, button(h, /^Explore live in Testville$/, sheet(h)));
  assert.equal(sheet(h).getAttribute("aria-label"), "Live events");
  await h.act(() => h.window.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" })));

  await h.clock.advance(2000);
  await h.fetchMock.respond(asked(h)[1], found([event("today", { time: "18:00" })]));
  assert.deepEqual(titles(card(h)), ["Event today"]);
  assert.doesNotMatch(h.text(), /Verified concert/);
  // Once that has begun, the concert still ahead is what the day has.
  t.mock.timers.setTime(Date.parse("2026-11-10T17:30:00Z"));
  await h.clock.advance(60000);
  assert.match(h.text(), /Verified concert/);
  assert.ok(button(h, /^See the one event in Testville today$/));
});

test("time passes on the card and in the guide, and midnight does not close it", async (t) => {
  setClock(t, "2026-11-10T14:00:00Z");
  const h = await open(t, { answer: copenhagen("2026-11-10") });
  const first = found([event("early", { time: "17:00" }), event("late", { time: "23:30" })], "collecting");
  await h.fetchMock.respond(asked(h)[0], first);
  assert.deepEqual(titles(card(h)), ["Event early", "Event late"]);
  await click(h, button(h, /^See more days in Testville$/));
  const headings = () => [...sheet(h).querySelectorAll("h4")].map((h4) => h4.textContent);
  assert.deepEqual(headings(), ["Evening"]);
  await h.act(() => sheet(h).querySelector("[data-event-row] a").focus());

  t.mock.timers.setTime(Date.parse("2026-11-10T19:30:00Z"));
  await h.act(() => h.window.dispatchEvent(new h.window.Event("focus")));
  assert.deepEqual(titles(card(h)), ["Event late"]);
  assert.deepEqual(headings(), ["Evening", "Already begun"]);
  assert.deepEqual(titles(sheet(h)), ["Event late", "Event early"]);
  assert.equal(h.document.activeElement.textContent, "Event early", "focus moves with its row");

  t.mock.timers.setTime(Date.parse("2026-11-10T23:10:00Z"));
  // The next answer has the whole page read the new date.
  await h.clock.advance(2000);
  await h.fetchMock.respond(asked(h)[1], { ...first, status: "ready" });
  await h.clock.advance(60000);
  assert.deepEqual(headings(), ["Already begun"]);
  assert.match(sheet(h).textContent, /2 events on Tuesday 10 November/);
  assert.equal(asked(h).length, 2);
});

test("a day still going on at the place is asked for from a device a date ahead", async (t) => {
  setClock(t, "2026-11-10T18:00:00Z", "Asia/Tokyo");
  const h = await open(t, { answer: copenhagen("2026-11-10") });
  assert.deepEqual(asked(h).map((call) => [call.body.from, call.body.to]), [["2026-11-10", "2026-11-16"]]);
});

test("a day the reader has not come near Live on asks for nothing", async (t) => {
  near = false;
  t.after(() => { near = true; });
  const h = await open(t);
  await h.clock.advance(5000);
  assert.equal(asked(h).length, 0);
});

test("many cities in a few minutes are said to wait, and the city is asked for again", async (t) => {
  const h = await open(t);
  await h.fetchMock.respond(asked(h)[0], { error: "rate_limited", retry_after_seconds: 120 }, 429);
  assert.match(h.text(), /You have opened many places in a short time/);
  await h.clock.advance(100000);
  assert.equal(asked(h).length, 1, "not before it may");
  await h.clock.advance(25000);
  assert.equal(asked(h).length, 2);
  await h.fetchMock.respond(asked(h)[1], found([event("a")]));
  assert.doesNotMatch(h.text(), /many places/);
  assert.deepEqual(titles(card(h)), ["Event a"]);
});

test("once the city is read, hours from the events' own pages come in quietly", async (t) => {
  const h = await open(t);
  await h.fetchMock.respond(asked(h)[0], { ...found([event("a", { time: null })]), refining: true });
  assert.doesNotMatch(card(h).textContent, /Still looking/);
  await h.clock.advance(11000);
  assert.equal(asked(h).length, 2);
  await h.fetchMock.respond(asked(h)[1], { ...found([event("a", { time: "23:59" })]), refining: false });
  assert.match(card(h).textContent, /23:59/);
  await h.clock.advance(300000);
  assert.equal(asked(h).length, 2, "a whole answer ends the questions");
});

test("an event is put in the day with one press, and the day's other stops stand", async (t) => {
  const h = await open(t);
  const plan = "b".repeat(32), name = `live:${date(0)}:${plan}`;
  await h.fetchMock.respond(asked(h)[0], found([event("gig", { plan_id: plan }), event("nowhere", { lat: null, lng: null, plan_id: "c".repeat(32) })]));
  const add = button(h, /^Add Event gig to the day$/, card(h));
  assert.ok(add);
  assert.equal(button(h, /^Add Event nowhere/, card(h)), undefined, "without a place it is read, not walked to");
  await click(h, add);
  await h.clock.advance(1000);
  const compose = h.fetchMock.calls.filter((call) => call.url.startsWith("/api/route-recommendations")).at(-1);
  assert.deepEqual(compose.body.live_event_choices, [{ occurrence_id: name, action: "keep" }]);
  assert.deepEqual(compose.body.standing_candidate_ids, ["a", "b"]);
});

for (const lang of ["sv", "en"]) test(`${lang} counts screenings, distinguishes repeated titles and only explains available actions`, async t => {
  setClock(t, "2026-11-16T08:00:00Z");
  const h = await open(t, { lang });
  const films = ["11:00", "12:00", "13:45", "14:00"].map((time, i) =>
    event("film" + i, { title: ["Sun", "Blue", "Sun", "Sea"][i], time, category: "film", plan_id: String(i).repeat(32) }));
  await h.fetchMock.respond(asked(h)[0], found([...films, ...Array.from({ length: 40 }, (_, i) => event("other" + i))]));
  await click(h, button(h, /^(See all|Se alla) 44/));
  const cinema = button(h, /^The Hall/, sheet(h));
  assert.match(cinema.textContent, lang === "sv" ? /4 visningar/ : /4 screenings/);
  await click(h, cinema);
  const names = [...sheet(h).querySelectorAll("[data-event-plan]")].map(b => b.getAttribute("aria-label")).filter(label => label.includes("Sun"));
  assert.equal(names.length, 2);
  assert.match(names[0], /Sun.*11:00.*The Hall/);
  assert.match(names[1], /Sun.*13:45.*The Hall/);
  const hint = /Plusset|The plus/;
  assert.match(sheet(h).textContent, hint);
  await type(h, sheet(h).querySelector('input[type="search"]'), "other");
  assert.doesNotMatch(sheet(h).textContent, hint);
});
