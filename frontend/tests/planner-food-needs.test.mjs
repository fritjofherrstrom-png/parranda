import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";

const DATE = "2026-11-07";
const compose = h => h.fetchMock.calls.filter(call => call.url.startsWith("/api/route-recommendations"));
const chooser = h => h.container.querySelector('[aria-label="All interests"]');
const button = (root, name) => [...root.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent.trim()) === name);
const osm = value => ({ value, source: "osm" });

function day(name, { needs = null, facts = null } = {}) {
  return {
    days: [{ date: DATE, experimental_agnostic_route_applied: true,
      primary_route: { id: "__agnostic_compose__", main_stops: [
        { id: "one", type: "restaurant", label: name, lat: 55.6, lng: 13, covered_preferences: ["food"], ...(facts ? { visit_facts: facts } : {}) },
        { id: "two", type: "museum", label: "Other stop", lat: 55.602, lng: 13, covered_preferences: ["museums"] },
      ], estimated_km: 1, legs: [], confidence: "low" } }],
    agnostic_route_output_experiment: { intake: { status: "resolved", resolved: { label: "Testville", lat: 55.6, lng: 13 } },
      promotion: { promote: true }, ...(needs ? { food_needs: needs } : {}) },
  };
}
async function start(t, response) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(DATE + "T10:00:00Z") });
  const h = await mountPlanner({ url: "http://localhost/anywhere?place=Testville&prefs=food,culture&lang=en" });
  t.after(() => h.unmount());
  await h.fetchMock.respond(compose(h)[0], response);
  return h;
}
async function click(h, name, root = h.container) {
  const target = button(root, name);
  assert.ok(target, `expected ${name}`);
  await h.act(() => target.click());
}

test("a food need is asked for beside the interests, stays on the device, rebuilds the day and is answered honestly", async t => {
  const h = await start(t, day("The Steakhouse"));
  assert.equal(compose(h)[0].body.food_needs, undefined);
  await click(h, "Adjust");
  await click(h, "All interests");
  assert.match(chooser(h).textContent, /2 of 7 selected/);
  await click(h, "Vegan", chooser(h));
  assert.match(chooser(h).textContent, /2 of 7 selected/, "a need is not an interest");
  await h.clock.advance(1000);
  assert.equal(compose(h).length, 1, "a draft never composes");
  await click(h, "Update day", chooser(h));
  await h.clock.advance(1000);
  assert.equal(compose(h).length, 2);
  const { body } = compose(h)[1];
  assert.deepEqual(body.food_needs, ["vegan"]);
  assert.deepEqual(body.preferences, ["food", "culture"]);
  assert.deepEqual(body.dates, [DATE]);
  await h.fetchMock.respond(compose(h)[1], day("The Steakhouse", { needs: ["vegan"] }));
  assert.equal(h.container.querySelector("[data-food-note]")?.textContent, "No place to eat here states vegan food. Ask before you go.");
  assert.doesNotMatch(h.window.location.href, /vegan/);
  assert.equal(h.readStorage("parranda:anywhere:last").inputs.foodNeeds, undefined);
  assert.deepEqual(h.readStorage("parranda:food-needs"), ["vegan"]);
  // The standing answer is there when the chooser opens again, and can be taken back.
  await click(h, "All interests");
  assert.equal(button(chooser(h), "Vegan").getAttribute("aria-pressed"), "true");
  assert.equal(button(chooser(h), "Update day").getAttribute("aria-disabled"), "true");
  await click(h, "Vegan", chooser(h));
  await click(h, "Update day", chooser(h));
  await h.clock.advance(1000);
  assert.equal(compose(h)[2].body.food_needs, undefined);
});

test("a stop that must be booked says so closed; its other facts wait in the opened stop", async t => {
  const h = await start(t, day("The Bistro", { facts: { reservation: osm("required"), wheelchair: osm("limited"), vegan: osm("yes") } }));
  const row = h.container.querySelector("[data-stop-reservation]");
  assert.equal(row?.textContent, "Booking required");
  assert.equal(h.container.querySelectorAll("[data-stop-reservation]").length, 1, "the museum states nothing");
  assert.equal(h.container.querySelector("[data-visit-fact]"), null);
  assert.doesNotMatch(h.text(), /Wheelchair/);
  await h.act(() => row.closest("button").click());
  assert.deepEqual([...h.container.querySelectorAll("[data-visit-fact]")].map(node => node.textContent), [
    "Booking required · Vegan on the menu · according to OpenStreetMap", "Wheelchair: partly · according to OpenStreetMap"]);
  assert.equal(h.container.querySelector("[data-food-note]"), null, "a day built without needs says nothing about them");
});

test("food in the day puts the food needs one tap away, and names the ones already set", async t => {
  const h = await start(t, day("The Steakhouse"));
  await click(h, "Adjust");
  await click(h, "Add food needs, such as vegetarian");
  assert.equal(h.window.document.activeElement.textContent, "Vegetarian", "it opens at the needs, not at the top");
  await click(h, "Vegetarian", chooser(h));
  await click(h, "Update day", chooser(h));
  await h.clock.advance(1000);
  await h.fetchMock.respond(compose(h)[1], day("The Steakhouse", { needs: ["vegetarian"] }));
  assert.equal(h.container.querySelector("[data-food-needs-entry]").textContent, "Food needs: vegetarian");
});
