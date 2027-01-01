/**
 * Today's line in the hand: walk there, times from now, skip today, needs
 * nearby, the way back and the day as text. The real planner with controlled
 * responses and a held clock.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { STAY_KEY, STREET_KEY } from "../src/lib/street-day.mjs";

const NOW = "2027-01-09T12:10:00Z";
const timezone = "Etc/GMT";
const placeDate = "2027-01-09";

const names = ["Alpha park", "Beta museum", "Gamma garden", "Delta view"];
const types = ["park", "museum", "garden", "viewpoint"];
function day({ time = {}, builtAt = "09:00", museum = {} } = {}) {
  const stops = names.map((label, i) => ({
    id: `s${i}`, label, type: types[i], lat: 50 + i * 0.01, lng: 10, address: `Road ${i + 1}`,
    ...(i === 1 ? museum : {}), provenance: { attribution: [{ provider_id: "osm", label: "OSM" }] },
  }));
  return {
    days: [{ date: placeDate, experimental_agnostic_route_applied: true, primary_route: {
      id: "__agnostic_compose__", title: "Published day", main_stops: stops, estimated_km: 4, map_path_points: [], confidence: "low",
      legs: stops.slice(1).map((stop, i) => ({ from_label: names[i], to_label: stop.label, distance_km: 1.4, estimated_walk_minutes: 17 })),
    }, alternatives: [] }],
    agnostic_route_output_experiment: { promotion: { promote: true }, context: { time: {
      timezone, timezone_known: true, timezone_trust: "resolver_attested", now: `${placeDate}T${builtAt}:00`, ...time } } },
  };
}

async function planner(t, body = day(), options = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(NOW) });
  const h = await mountPlanner({ url: "http://localhost/anywhere?place=Testville&lang=en", ...options });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  await h.fetchMock.respond(h.fetchMock.pending()[0], body);
  const root = h.container;
  const button = (pattern, within = root) => [...within.querySelectorAll("button")].find((b) => pattern.test(b.textContent) || pattern.test(b.getAttribute("aria-label") || ""));
  return Object.assign(h, {
    button,
    link: (pattern, within = root) => [...within.querySelectorAll("a")].find((a) => pattern.test(a.textContent)),
    click: (control) => { assert.ok(control, "control exists"); return h.act(() => { control.focus(); control.dispatchEvent(new h.window.Event("click", { bubbles: true, cancelable: true })); }); },
    rows: () => [...root.querySelectorAll('ol[aria-label="The stops, in order"] > li')],
    times: () => [...root.querySelectorAll('ol[aria-label="The stops, in order"] > li')].map((row) => row.querySelector("[data-stop-time]")?.textContent.replace("about ", "") ?? null),
    async type(input, value) {
      await h.act(() => {
        Object.getOwnPropertyDescriptor(h.window.HTMLInputElement.prototype, "value").set.call(input, value);
        input.dispatchEvent(new h.window.Event("input", { bubbles: true }));
      });
    },
  });
}
const destination = (a) => new URL(a.href).searchParams.get("destination");

test("an opened stop leads with the walk there and keeps its place link", async (t) => {
  const h = await planner(t);
  await h.click(h.rows()[1].querySelector("button"));
  const links = [...h.container.querySelectorAll('[role="group"][aria-label="Go there"] a')];
  assert.deepEqual(links.map((a) => a.textContent), ["Walk here", "Open in Maps"]);
  assert.equal(destination(links[0]), "Beta museum, Road 2, Testville");
  assert.equal(new URL(links[0].href).searchParams.has("origin"), false);
  assert.match(links[1].href, /maps\/search/);
  assert.ok(links.every((a) => /min-h-11/.test(a.className)));
});

test("times from now start again at the place's clock, ask nothing of the network, and can be undone", async (t) => {
  const h = await planner(t, day({ museum: { selected_day_hours: { status: "known", all_day: false, windows: [{ opens: "09:30", closes: "12:20" }] } } }));
  const plan = h.times();
  assert.deepEqual(plan, ["09:00", "09:55", "11:30", "12:25"]);
  const calls = h.fetchMock.calls.length;
  await h.click(h.button(/Update times from now/));
  assert.deepEqual(h.times(), [null, null, "12:10", "13:05"], "on from the stop the plan has reached by now");
  assert.equal(h.document.activeElement, h.button(/Back to the plan's times/), "the pressed control hands its focus on");
  // Follow is off, so the reader can say which stop they go on from.
  const select = h.container.querySelector("[data-times-from-now] select");
  await h.act(() => { select.value = "1"; select.dispatchEvent(new h.window.Event("change", { bubbles: true })); });
  assert.deepEqual(h.times(), [null, "12:10", "13:40", "14:40"]);
  assert.match(h.rows()[1].textContent, /Not enough time for the visit before closing/);
  assert.equal(h.rows().length, names.length, "every stop stays");
  assert.equal(h.fetchMock.calls.length, calls, "no request");
  await h.click(h.button(/Back to the plan's times/));
  assert.deepEqual(h.times(), plan);
  assert.doesNotMatch(h.rows()[1].textContent, /Not enough time/);
});

test("without the place's timezone no times from now are offered", async (t) => {
  const h = await planner(t, day({ time: { timezone: null, timezone_known: false, timezone_trust: "unavailable" } }));
  assert.equal(h.button(/Update times from now/), undefined);
});

test("following, the next stop is a walk there and the times go on from it", async (t) => {
  const geolocation = { watchPosition(done) { done({ coords: { latitude: 50.013, longitude: 10, accuracy: 10 }, timestamp: Date.now() }); return 1; }, clearWatch() {} };
  const h = await planner(t, day(), { geolocation, visibilityState: "visible" });
  await h.click(h.button(/^Follow the day$/));
  const next = h.link(/^Next: Gamma garden · /);
  assert.equal(destination(next), "Gamma garden, Road 3, Testville");
  assert.match(next.className, /min-h-11/);
  await h.click(h.button(/Update times from now/));
  assert.deepEqual(h.times(), [null, null, "12:25", "13:25"], "the walk there counts");
  assert.equal(h.container.querySelector("[data-times-from-now] select"), null, "Follow already says where the reader is");
});

test("a stop skipped today greys and leaves the times and the walk in Maps, on this device only", async (t) => {
  const h = await planner(t);
  await h.click(h.rows()[1].querySelector("button"));
  const calls = h.fetchMock.calls.length;
  await h.click(h.button(/^Skip today$/));
  assert.equal(h.rows().length, names.length);
  assert.match(h.rows()[1].textContent, /Skipped today/);
  assert.equal(h.times()[1], null);
  const route = () => new URL(h.link(/Open route in Maps/).href).searchParams;
  assert.equal(route().get("waypoints"), "Gamma garden, Road 3, Testville");
  assert.match(h.rows()[2].textContent, /Walk from Alpha park/);
  assert.equal(h.fetchMock.calls.length, calls, "no request");
  assert.deepEqual(h.readStorage(STREET_KEY).skipped, ["s1"]);
  assert.doesNotMatch(JSON.stringify(h.readStorage("parranda:anywhere:last")), /skipped/, "the stored day knows nothing of it");
});

test("a skipped stop is still skipped after a reload, and comes back in one tap", async (t) => {
  const again = await planner(t, day(), { storage: { [STREET_KEY]: { date: placeDate, skipped: ["s1"], timesFrom: null } } });
  assert.match(again.rows()[1].textContent, /Skipped today/);
  await again.click(again.button(/^Put it back/));
  assert.doesNotMatch(again.rows()[1].textContent, /Skipped today/);
  assert.ok(again.times()[1]);
  assert.equal(new URL(again.link(/Open route in Maps/).href).searchParams.get("waypoints"), "Beta museum, Road 2, Testville|Gamma garden, Road 3, Testville");
  assert.equal(again.document.activeElement, again.rows()[1].querySelector("button"));
});

test("needs nearby are plain Maps searches in one section with the way back", async (t) => {
  const h = await planner(t);
  const section = h.container.querySelector("[data-on-the-street]");
  const links = [...section.querySelectorAll("a")];
  assert.deepEqual(links.map((a) => a.textContent), ["Toilet", "Drinking water", "Pharmacy", "Cash machine", "Playground"]);
  assert.ok(links.every((a) => a.href.startsWith("https://www.google.com/maps/search/?api=1&query=") && /min-h-11/.test(a.className)));
  const calls = h.fetchMock.calls.length;
  await h.click(h.button(/Head back: add where you're staying/));
  const input = section.querySelector("input");
  assert.equal(h.document.activeElement, input);
  await h.type(input, "  Hotel   Example, Testville ");
  await h.act(() => section.querySelector("form").dispatchEvent(new h.window.Event("submit", { bubbles: true, cancelable: true })));
  const back = h.link(/Head back to Hotel Example, Testville/);
  assert.equal(destination(back), "Hotel Example, Testville");
  assert.equal(new URL(back.href).searchParams.has("travelmode"), false);
  assert.equal(h.readStorage(STAY_KEY), "Hotel Example, Testville");
  assert.equal(h.fetchMock.calls.length, calls, "Parranda never receives it");
  await h.click(h.button(/^Forget Hotel Example/));
  assert.equal(h.window.localStorage.getItem(STAY_KEY), null);
  assert.ok(h.button(/Head back: add where you're staying/));
});

test("a day that is not today's has no street section, no skip and no new times", async (t) => {
  const body = day();
  body.days[0].date = "2099-01-01";
  const h = await planner(t, body);
  await h.click(h.rows()[1].querySelector("button"));
  assert.equal(h.container.querySelector("[data-on-the-street]"), null);
  assert.equal(h.button(/^Skip today$/), undefined);
  assert.equal(h.button(/Update times from now/), undefined);
  assert.ok(h.button(/^Copy as text$/), "the text is for any day");
});

test("a position day heads back to its start, and its text never holds the position", async (t) => {
  let copied = null;
  const h = await planner(t, day(), {
    url: "http://localhost/anywhere?anchor=near&planner=open&lang=en",
    sessionStorage: { "parranda:anchor:coords": { lat: 50.12345, lng: 10.54321 } },
  });
  Object.defineProperty(h.window.navigator, "clipboard", { value: { writeText: async (text) => { copied = text; } }, configurable: true });
  assert.equal(destination(h.link(/Head back to your starting point/)), "50.12345,10.54321");
  await h.click(h.button(/^Copy as text$/));
  assert.match(copied, /^My day · /);
  assert.match(copied, /1\. Alpha park · about 09:00\nRoad 1\n/);
  assert.ok(names.every((name) => copied.includes(name)));
  assert.doesNotMatch(copied, /50\.12345|10\.54321/);
});

test("a refused clipboard shows the text to select", async (t) => {
  const h = await planner(t);
  await h.click(h.button(/^Copy as text$/));
  assert.match(h.container.querySelector("textarea").value, /^Testville · [\s\S]*4\. Delta view/);
});
