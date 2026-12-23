/**
 * The day view's hierarchy, as a reader meets it.
 *
 * What the day CONTAINS (its stops, what it did for each pick, a thin day)
 * leads; how the day was ASSEMBLED (estimates, where the places came from, how
 * the local time was known) is stated beside the route evidence it qualifies.
 * Nothing true is dropped — each fact has one place, and it is said once.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { mountPlanner } from "./helpers/planner-harness.mjs";
import { browserStorage } from "./helpers/exact-navigation-observation.mjs";

const PLACE_URL = "http://localhost/anywhere?place=Testville&lang=en";

function stop(id, label, lat, extra = {}) {
  return { id, label, lat, lng: 13, type: "museum", ...extra };
}

/** A composed day with the fields the header and route card read. */
function composedDay({
  stops = [
    stop("a", "Place a", 55.6, { covered_preferences: ["museums"] }),
    stop("b", "Place b", 55.601, { type: "restaurant", covered_preferences: ["food"] }),
    stop("c", "Place c", 55.602, { type: "park", partial_preferences: ["scenic"] }),
  ],
  caps = [],
  pathPoints = null,
  sourceBacked = true,
} = {}) {
  return {
    days: [{
      date: "2026-09-25",
      experimental_agnostic_route_applied: true,
      primary_route: {
        id: "__agnostic_compose__",
        main_stops: stops,
        estimated_km: 2.1,
        legs: [],
        map_route_points: [],
        map_path_points: pathPoints ?? stops.map(({ lat, lng }) => ({ lat, lng })),
        confidence: "low",
      },
      alternatives: [],
    }],
    ...(sourceBacked
      ? {
          place_structure: {
            provenance: "agnostic_anchor",
            area_count: 1,
            district_day: { areas: [{ center: { lat: 55.6, lng: 13 }, stops: [] }], legs: [], covered_intents: [], missing_intents: [] },
          },
        }
      : {}),
    agnostic_route_output_experiment: {
      promotion: caps.length
        ? { promote: true, readiness: "promotable_limited", qualifying_caps: caps }
        : { promote: true, readiness: "promotable" },
    },
  };
}

async function plannerWith(t, response, url = PLACE_URL) {
  const h = await mountPlanner({ url });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  const compose = h.fetchMock.pending().find((call) => call.url.startsWith("/api/route-recommendations"));
  assert.ok(compose, "the planner composes on arrival");
  await h.fetchMock.respond(compose, response);
  await h.clock.advance(50);
  return h;
}

const header = (h) => h.container.querySelector("header");
const routeCard = (h) => h.container.querySelector('section[aria-label="The route"]');
// Linje 2 board: "About this day and map" closes the page, after Live, the
// detours and Blitz; the route renders it into that host.
const aboutDay = (h) => h.container.querySelector('[data-route-about] details');
const picks = (h) =>
  [...(h.container.querySelector('ul[aria-label="Your picks in this day"]')?.children ?? [])].map((li) =>
    li.textContent.replace(/\s+/g, " ").trim(),
  );

// Linje 2: the day's facts are one sentence, then which day and its weather.
const factsBlock = (h) => h.container.querySelector('header [data-day-facts]');
const daySentence = (h) => factsBlock(h)?.querySelector('p')?.textContent.trim() ?? null;
const withWeather = (stale) => {
  const day = composedDay();
  day.days[0].weather_summary = { date: '2026-09-25', max_temp: 11.6, condition: 'rain', source: 'open-meteo', fetched_at: new Date().toISOString(), stale };
  day.days[0].dayflow_context = {
    weather: { kind: "rain", headline: "Rain", provenance: { stale, observed: { condition: "rain", max_temp: 11.6 } } },
  };
  return day;
};

test("the header says what the route did for each pick, in the pick's own words", async (t) => {
  const h = await plannerWith(t, composedDay());

  assert.deepEqual(picks(h), [
    "Food & drink — in this day",
    "Culture — in this day",
    "Views · partly",
  ]);
  // Said once: the old foot-of-card line is gone.
  assert.doesNotMatch(h.text(), /Partly covered by today's route/);
});

test("pick coverage reads as status, never as a selected chip", async (t) => {
  // An ink-filled "✓ Food & drink" looked exactly like a chosen pill in Adjust
  // (7fb8c10 design-system audit). Covered and partial are quiet labels.
  const h = await plannerWith(t, composedDay());
  const items = [...h.container.querySelector('ul[aria-label="Your picks in this day"]').children];
  for (const li of items) {
    assert.doesNotMatch(li.className, /(^|\s)bg-parranda-ink(\s|$)|text-parranda-paper/, li.textContent);
  }
});

test("a pick no stop covers is named as missing, not silently dropped", async (t) => {
  const h = await plannerWith(
    t,
    composedDay({
      stops: [
        stop("a", "Place a", 55.6, { covered_preferences: ["museums"] }),
        stop("b", "Place b", 55.601, { type: "restaurant", covered_preferences: ["food"] }),
      ],
    }),
  );

  assert.deepEqual(picks(h), ["Food & drink — in this day", "Culture — in this day", "Views · not in this day"]);
});

test("when every pick is in the day, one line says so instead of repeating the picks", async (t) => {
  const h = await plannerWith(
    t,
    composedDay({
      stops: [
        stop("a", "Place a", 55.6, { covered_preferences: ["museums"] }),
        stop("b", "Place b", 55.601, { type: "restaurant", covered_preferences: ["food"] }),
        stop("c", "Place c", 55.602, { type: "park", covered_preferences: ["scenic"] }),
      ],
    }),
  );

  // Linje 2: one quiet row names each pick with its mark; a covered pick
  // says "in this day" to a screen reader, never as a second line of copy.
  assert.deepEqual(picks(h), ["Food & drink — in this day", "Culture — in this day", "Views — in this day"]);
  assert.equal(daySentence(h), "Three stops, about 2.1 km on foot.");
  assert.doesNotMatch(h.text(), /All picks included/);
});

test("on a phone the header reads title, the day in a sentence, the picks row, then the map", async (t) => {
  // The approved Linje 2 boards (16 Nov): the place sign, one sentence of
  // facts with the date and weather, the picks row with Adjust, then the map
  // and the stops. "About this day and map" closes the line it qualifies.
  const h = await plannerWith(t, composedDay());
  const map = header(h).querySelector('[data-map-overview]');
  const picksLine = header(h).querySelector('section[aria-label="Your day\'s starting point"]');
  const facts = factsBlock(h);
  assert.ok(map && picksLine && facts, "the facts, the picks line and the overview are all in the day's header");
  const FOLLOWING = h.window.Node.DOCUMENT_POSITION_FOLLOWING;
  assert.ok(header(h).querySelector("h1").compareDocumentPosition(facts) & FOLLOWING, "the title comes first");
  assert.ok(facts.compareDocumentPosition(picksLine) & FOLLOWING, "then the day's sentence");
  assert.ok(picksLine.compareDocumentPosition(map) & FOLLOWING, "then the picks line, before the map");
  const route = routeCard(h);
  const stops = route.querySelector('ol[aria-label="The stops, in order"]');
  const about = aboutDay(h);
  assert.equal(route.querySelector('[data-map-overview], [data-route-map]'), null, "one map, in the header");
  assert.ok(stops.compareDocumentPosition(about) & FOLLOWING, "About this day and map comes after the line it qualifies");
  assert.equal(route.querySelector("details"), null, "and not inside it: it closes the page (Linje 2 board)");
  // No card around the map: it is the map's own frame, edge to edge in the
  // column, and its canvas is the one "Map of the day" landmark.
  assert.doesNotMatch(map.className, /\bp-4\b|bg-parranda-ink\/4/);
  assert.equal(h.container.querySelector('[role="region"][aria-label="Map of the day"]'), null, "no second landmark around the canvas");
});

test("the header states the day's facts as one sentence, without the longest stretch", async (t) => {
  const h = await plannerWith(t, composedDay());
  assert.equal(daySentence(h), "Three stops, about 2.1 km on foot.");
  // Which day is its own line under the sentence; each stop says its own walk.
  assert.doesNotMatch(daySentence(h), /Today|Tomorrow/);
  assert.doesNotMatch(header(h).textContent, /longest stretch/);
});

// The selected date's forecast follows the date in the facts: the sky's icon
// and the high, its full reading as its name, then the sky in words.
const forecast = (h) => header(h).querySelector('[aria-label*="Forecast high"]');

test("the day's weather follows the date: the sky's icon, the high, then the sky in words", async (t) => {
  const h = await plannerWith(t, withWeather(false));
  assert.equal(daySentence(h), "Three stops, about 2.1 km on foot.");
  assert.equal(forecast(h).textContent, "12°", "the named reading is the high; the icon is the sky");
  assert.ok(forecast(h).querySelector("svg"), "the sky's icon leads the reading");
  assert.match(forecast(h).getAttribute('aria-label'), /12.*Rain/);
  assert.ok(forecast(h).closest('[data-day-facts]'), "among the facts");
  assert.match(forecast(h).parentElement.textContent, /, 12° and rain\.( Balanced pace\.)?$/);
});

test('a day in the city leads the heading, with the selected date directly below it', async t => {
  const h = await plannerWith(t, composedDay());
  assert.equal(header(h).querySelector('h1').textContent, 'A day in Testville');
  const date = header(h).querySelector('time');
  assert.equal(date?.dateTime, '2026-09-25');
  // Weekday, day, month: the design system's one date form. No comma, and
  // the year only outside the current one. The fixture day (25 Sep 2026) is
  // in the past, so no "Today": that word belongs to today's date only.
  assert.match(date?.textContent, /^Fri 25 Sept?( 2026)?$/);
  assert.ok(header(h).querySelector('h1').compareDocumentPosition(date) & h.window.Node.DOCUMENT_POSITION_FOLLOWING);
});

test('the compact heading: ink title beside Change place, then the picks row with Adjust, never the place or date twice', async t => {
  const h = await plannerWith(t, composedDay());
  const title = header(h).querySelector('h1');
  const change = header(h).querySelector('a[aria-label="Change place"]');
  assert.ok(change, "Change place is in the heading");
  assert.match(title.textContent.trim(), /^A day in Testville$/);
  assert.match(title.className, /\btype-title\b/);
  assert.equal(title.querySelector(".text-parranda-ember"), null, "the city does not take the route colour");
  assert.equal(change.parentElement, title.parentElement, "Change stays next to the title");
  assert.equal(change.textContent.trim(), 'Change place');
  const card = header(h).querySelector('section[aria-label="Your day\'s starting point"]');
  assert.ok(title.compareDocumentPosition(card) & h.window.Node.DOCUMENT_POSITION_FOLLOWING, "title before the picks");
  // One row: the picks with their marks, then the rhythm. The date is said
  // once, in the facts; the place only in the title.
  assert.match(card.textContent, /Food & drink.*Culture.*Views.*Day rhythm: /);
  assert.equal(card.querySelector('time'), null, "the date is not repeated in the picks row");
  assert.equal(header(h).querySelectorAll('time').length, 1);
  assert.doesNotMatch(card.textContent, /Testville/);
  const adjust = card.querySelector('button[aria-expanded="false"]');
  assert.equal(adjust?.textContent.trim(), 'Adjust', "Adjust stays with the picks, in words");
  assert.equal(card.querySelector('a[aria-label="Change place"]'), null, "Change is not repeated");
  assert.equal(h.container.querySelectorAll('section[aria-label="Your day\'s starting point"]').length, 1);
});

test('opening Adjust keeps which day and the picks in view, with Done in Adjust\'s place', async t => {
  // A restored day that is not today's is named only in the facts; the
  // panel's When control has no button for it, so that line must stay.
  const h = await plannerWith(t, composedDay());
  const card = header(h).querySelector('section[aria-label="Your day\'s starting point"]');
  await h.act(() => card.querySelector('button[aria-expanded="false"]').click());
  const done = card.querySelector('button[aria-expanded="true"]');
  assert.equal(done?.textContent.trim(), 'Done');
  assert.equal(done.parentElement, card.querySelector('ul[aria-label="Your picks in this day"]').parentElement.parentElement, "Done stands at the end of the picks row");
  assert.equal(h.window.document.activeElement, done, "focus moves to Done");
  assert.ok(h.window.document.getElementById(done.getAttribute('aria-controls')), "Done names the open panel");
  assert.equal(card.querySelectorAll('button[aria-expanded]').length, 1, "one Done, not two");
});

test('the high is named for the rest of the day only when the forecast covers just that', async t => {
  for (const [lang, fromHour, name, title, words] of [
    ['en', 18, 'Forecast high for the rest of the day, from 18:00: 12°C. Clear', 'Clear', ', 12° and clear.'],
    ['sv', 18, 'Prognosens högsta temperatur resten av dagen, från kl. 18: 12°C. Klart', 'Klart', ', 12° och klart.'],
    ['en', undefined, 'Forecast high: 12°C. Sun', 'Sun', ', 12° and sun.'],
    ['sv', undefined, 'Prognosens högsta temperatur: 12°C. Sol', 'Sol', ', 12° och sol.'],
    ['en', '18', 'Forecast high: 12°C. Sun', 'Sun', ', 12° and sun.'],
  ]) {
    const body = withWeather(false);
    Object.assign(body.days[0].weather_summary, { condition: 'sun', from_hour: fromHour });
    const h = await mountPlanner({ url: PLACE_URL.replace('lang=en', `lang=${lang}`) });
    try {
      await h.clock.advance(500);
      await h.fetchMock.respond(h.fetchMock.pending()[0], body);
      await h.clock.advance(50);
      const chip = header(h).querySelector('[data-day-facts] [role="img"]');
      assert.equal(chip.getAttribute('aria-label'), name);
      assert.equal(chip.title, title);
      assert.equal(chip.textContent, '12°', 'the visible reading and its place are unchanged');
      assert.ok(chip.parentElement.textContent.includes(words), chip.parentElement.textContent);
    } finally { await h.unmount(); }
  }
});

test('a weather summary for another day is not shown beside the selected date', async t => {
  const body = withWeather(false);
  body.days[0].weather_summary.date = '2026-09-26';
  const h = await plannerWith(t, body);
  assert.equal(forecast(h), null);
});

test('the compact weather badge distinguishes thunderstorms and keeps a zero high', async t => {
  const body = withWeather(false);
  body.days[0].weather_summary.condition = 'thunderstorm';
  body.days[0].weather_summary.max_temp = 0;
  const h = await plannerWith(t, body);
  assert.equal(forecast(h).textContent, '0°');
  assert.match(forecast(h).getAttribute('aria-label'), /0.*Thunderstorms/);
});

test("a stale forecast is not shown as the day's weather", async (t) => {
  const h = await plannerWith(t, withWeather(true));
  assert.equal(forecast(h), null);
});

test('a forecast with missing temperature never becomes zero degrees', async t => {
  const body = withWeather(false);
  body.days[0].weather_summary.max_temp = null;
  const h = await plannerWith(t, body);
  assert.equal(forecast(h), null);
  assert.doesNotMatch(header(h).textContent, /0°/);
});

test('a forecast expires on the open day without changing or reacquiring the route', async t => {
  const h = await plannerWith(t, withWeather(false));
  assert.equal(forecast(h).textContent, '12°');
  const calls = h.fetchMock.calls.length;
  await h.clock.advance(30 * 60 * 1000);
  assert.equal(forecast(h), null);
  assert.equal(h.fetchMock.calls.length, calls, 'expiry is presentation only, never a fresh acquisition');
  assert.equal(header(h).querySelector('h1').textContent, 'A day in Testville');
});

test('restoring a saved day does not present an expired or undated forecast as fresh', async t => {
  for (const fetchedAt of [new Date(Date.now() - 60 * 60 * 1000).toISOString(), null]) {
    let first = await mountPlanner({url: PLACE_URL});
    let restored;
    try {
      await first.clock.advance(500);
      const body = withWeather(false);
      body.days[0].weather_summary.fetched_at = fetchedAt;
      await first.fetchMock.respond(first.fetchMock.pending()[0], body);
      await first.clock.advance(50);
      const storage = browserStorage(first.window.localStorage);
      assert.equal(storage['parranda:anywhere:last'].safeResponse.days[0].weather_summary.stale, false);
      await first.unmount(); first = null;
      restored = await mountPlanner({url:'http://localhost/anywhere?restore=last&lang=en', storage});
      await restored.clock.advance(500);
      assert.match(restored.text(), /Saved day/);
      assert.equal(daySentence(restored), 'Three stops, about 2.1 km on foot.');
      assert.equal(forecast(restored), null);
      assert.equal(restored.fetchMock.calls.length, 0);
    } finally {
      if (first) await first.unmount();
      if (restored) await restored.unmount();
    }
  }
});

test("a saved day restored the next day shows its own date, never Today", async t => {
  // Found in review (29→30 Oct): a saved day from yesterday was headed
  // "Today · Thu 29 Oct". "Today" belongs to the shown date only when that
  // date is today's, whatever offset the day was first composed with.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-25T12:00:00Z") });
  let first = await mountPlanner({ url: PLACE_URL });
  let restored;
  try {
    await first.clock.advance(500);
    await first.fetchMock.respond(first.fetchMock.pending()[0], composedDay());
    await first.clock.advance(50);
    assert.equal(header(first).querySelector("time").textContent, "Today");
    const storage = browserStorage(first.window.localStorage);
    await first.unmount(); first = null;
    t.mock.timers.setTime(new Date("2026-09-26T12:00:00Z").getTime());
    restored = await mountPlanner({ url: "http://localhost/anywhere?restore=last&lang=en", storage });
    await restored.clock.advance(500);
    assert.match(restored.text(), /Saved day/);
    const shown = header(restored).querySelector("time").textContent;
    assert.match(shown, /^Fri 25 Sept?$/);
    assert.equal(restored.fetchMock.calls.length, 0);
  } finally {
    if (first) await first.unmount();
    if (restored) await restored.unmount();
  }
});

test("without stop-level coverage evidence the header claims nothing about the picks", async (t) => {
  const h = await plannerWith(
    t,
    composedDay({ stops: [stop("a", "Place a", 55.6), stop("b", "Place b", 55.601)] }),
  );

  assert.equal(h.container.querySelector('ul[aria-label="Your picks in this day"]'), null);
});

test("how the day was assembled sits with the route evidence, said once", async (t) => {
  const h = await plannerWith(
    t,
    composedDay({ caps: ["capped_by_external_only_sources", "capped_by_derived_timezone", "capped_by_heuristic_walking"] }),
  );

  // Nothing about how the day was assembled stacks under the title...
  assert.doesNotMatch(header(h).textContent, /source-backed|Local time|external sources|estimates/);
  // ...it is one "About this day and map" line beside the map, every fact
  // still stated once: the trust line first, then the estimates and context.
  const about = aboutDay(h);
  assert.ok(about, "the assembly notes are one disclosure");
  assert.match(about.querySelector("summary").textContent, /About this day and map/);
  assert.equal(about.open, false, "closed until asked for");
  const card = about.textContent;
  assert.match(card, /Places come from external sources; coverage may be limited/);
  assert.match(card, /Distances and walking times are estimates\./);
  assert.match(card, /Local time is inferred from the location\./);
  assert.doesNotMatch(card, /walking distances are estimates/i);
});

test("a day without source-backed provenance still names where its places came from", async (t) => {
  const h = await plannerWith(
    t,
    composedDay({ caps: ["capped_by_external_only_sources"], sourceBacked: false }),
  );

  assert.doesNotMatch(h.text(), /Built from source-backed places/);
  assert.match(aboutDay(h).textContent, /Places come from external sources\./);
});

test("what the day contains still leads: a thin day says so under the title", async (t) => {
  const h = await plannerWith(
    t,
    composedDay({
      stops: [stop("a", "Place a", 55.6), stop("b", "Place b", 55.601)],
      caps: ["capped_by_thin_day", "capped_by_derived_timezone"],
    }),
  );

  assert.match(header(h).textContent, /A shorter day — 2 stops we can stand behind\./);
  assert.doesNotMatch(header(h).textContent, /Local time/);
});

test("the map explanation names pins-only geometry without implying a walking path", async (t) => {
  const h = await plannerWith(t, composedDay());
  assert.match(aboutDay(h).textContent, /The pins show the stops\. A walking path has not been confirmed on the map\./);
  assert.doesNotMatch(aboutDay(h).textContent, /dotted line|not the streets/);
  assert.match(aboutDay(h).textContent, /Distances and walking times are estimates\./);
});

test("dense OSRM geometry without a walking mode retains the unconfirmed-path explanation", async (t) => {
  const path = Array.from({ length: 14 }, (_, i) => ({ lat: 55.6 + i * 0.0002, lng: 13 + (i % 3) * 0.0002 }));
  const response = composedDay({ pathPoints: path });
  response.days[0].primary_route.geometry_source = "osrm";
  const h = await plannerWith(t, response);
  assert.match(aboutDay(h).textContent, /A walking path has not been confirmed on the map\./);
  assert.match(aboutDay(h).textContent, /Distances and walking times are estimates\./);
});

test("a short explicit walking path makes no unconfirmed-path claim and keeps time estimates honest", async (t) => {
  const stops = [stop("a", "Place a", 55.6), stop("b", "Place b", 55.601)];
  const response = composedDay({ stops, pathPoints: [{lat:55.6,lng:13}, {lat:55.601,lng:13}] });
  Object.assign(response.days[0].primary_route, { geometry_source: "osrm", geometry_mode: "walking" });
  const h = await plannerWith(t, response);
  assert.doesNotMatch(aboutDay(h).textContent, /walking path has not been confirmed|dotted line/);
  assert.match(aboutDay(h).textContent, /Distances and walking times are estimates\./);
});

test("saved days follow the day instead of pushing it down", async (t) => {
  const h = await plannerWith(t, composedDay());
  const save = h.container.querySelector('button[aria-label="Save this day"]');
  assert.ok(save, "the day can be saved");
  await h.act(() => save.dispatchEvent(new h.window.Event("click", { bubbles: true })));

  const saved = [...h.container.querySelectorAll("section")].find((section) => /Saved days/.test(section.textContent));
  assert.ok(saved, "the saved list renders");
  const FOLLOWING = h.window.Node.DOCUMENT_POSITION_FOLLOWING;
  assert.ok(header(h).compareDocumentPosition(saved) & FOLLOWING, "after the day header");
  assert.ok(routeCard(h).compareDocumentPosition(saved) & FOLLOWING, "after the route");
  assert.ok(h.container.querySelector('button[aria-label="Day is saved"]'), "and the save control says so");
});

test("switching language keeps the exact accepted answer and its own inputs", async (t) => {
  let h = await mountPlanner({ url: "http://localhost/anywhere?place=Testville&prefs=food,culture&lang=en" });
  let translated;
  t.after(async () => { if (translated) await translated.unmount(); if (h) await h.unmount(); });
  h.document.addEventListener("click", event => event.preventDefault());
  await h.clock.advance(500);
  const call = h.fetchMock.pending().find(call => call.url.startsWith("/api/route-recommendations"));
  assert.ok(call, "a genuinely fresh input URL still acquires a day");
  const body = composedDay();
  body.days[0].date = call.body.dates[0];
  await h.fetchMock.respond(call, body);
  await h.clock.advance(50);
  const before = h.readStorage("parranda:anywhere:last");
  const languages = h.container.querySelector('[role="group"][aria-label="Language"]');
  assert.ok(languages, "the planner offers a language switch");
  const swedish = [...languages.querySelectorAll("a")].find((a) => a.textContent === "SV");
  const target = new URL(swedish.getAttribute("href"), h.window.location.href);
  assert.equal(target.pathname, "/anywhere");
  assert.ok(target.searchParams.get("view"), "the language link binds this publication instance, not just its inputs");
  assert.equal(target.searchParams.get("lang"), "sv");
  const english = [...languages.querySelectorAll("a")].find((a) => a.textContent === "EN");
  assert.equal(english.getAttribute("aria-current"), "true", "the current language is marked");
  await h.act(() => swedish.dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
  const storage = browserStorage(h.window.localStorage);
  const sessionStorage = browserStorage(h.window.sessionStorage);
  await h.unmount(); h = null;
  translated = await mountPlanner({ url: target.href, storage, sessionStorage, props: { lang: "sv" }, navigationType: "navigate" });
  await translated.clock.advance(2000);
  assert.equal(translated.fetchMock.calls.length, 0, "language is presentation only, not new acquisition");
  assert.match(translated.container.querySelector("header h1").textContent, /^En dag i Testville$/);
  assert.match(translated.text(), /Place a/);
  assert.match(translated.text(), /Place b/);
  assert.deepEqual(translated.readStorage("parranda:anywhere:last"), before,
    "absolute date, full response, inputs and commitment verdict remain exactly the accepted answer");
  assert.deepEqual(before.inputs.selected, ["food", "culture"]);
});

const pendingLifecycle = (token) => ({
  planner_lifecycle: {
    version: 1,
    state: "warm_pending",
    token,
    retry_after_ms: 3000,
    remaining_ms: 50000,
    max_polls: 20,
  },
});

test("leaving through the wordmark cancels server work, as Change place does", async (t) => {
  const token = "d".repeat(48);
  const h = await mountPlanner({ url: PLACE_URL });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  await h.fetchMock.respond(h.fetchMock.pending()[0], pendingLifecycle(token), 202);

  const home = h.container.querySelector('a[aria-label="Parranda — home"]');
  assert.ok(home, "the wordmark leads home");
  assert.equal(home.getAttribute("href"), "/?lang=en");
  h.document.addEventListener("click", (event) => event.preventDefault());
  await h.act(() => {
    home.dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });

  const deletes = h.fetchMock.calls.filter((call) => call.url === "/api/planner-status" && call.method === "DELETE");
  assert.deepEqual(deletes.map(({ body, keepalive }) => ({ body, keepalive })), [{ body: { token }, keepalive: true }]);
});

test("a day planned for tomorrow never calls its route today's", async (t) => {
  const response = composedDay();
  response.days[0].primary_route.main_stops.push({
    id: "live-event-ev-1",
    label: "Quay concert",
    lat: 55.603,
    lng: 13,
    daypart: "evening",
    is_live_event: true,
    event_id: "ev-1",
    starts_at: "2026-09-26T18:00:00Z",
    timezone: "Europe/Stockholm",
  });
  response.live_events = { coverage: "covered", tonight: [], this_week: [] };
  const h = await plannerWith(t, response, "http://localhost/anywhere?place=Testville&day=1&lang=en");

  assert.match(routeCard(h).textContent, /Live in your route/);
  assert.match(h.text(), /Quay concert · Included in tomorrow's route/);
  assert.doesNotMatch(h.text(), /today's route/);
});

test('a nearby curated day does not claim Parranda lacks full curation', async t => {
  const body = composedDay();
  body.days[0].primary_route.trust_summary = { human_verified: true, source_tiers: ['curated'] };
  const h = await plannerWith(t, body);
  assert.doesNotMatch(h.text(), /does not have full curation here yet/);
  assert.match(aboutDay(h).textContent, /Distances and walking times are estimates/);
});
