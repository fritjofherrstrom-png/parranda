import assert from "node:assert/strict";
import test from "node:test";
import { stopReservationLabel, stopVisitFactLines } from "../src/lib/visit-facts.mjs";
import { foodNeedNote, readFoodNeeds, writeFoodNeeds, FOOD_NEEDS_KEY } from "../src/lib/food-needs.mjs";
import { buildAnywherePayload } from "../src/lib/anywhere-payload.mjs";

const osm = value => ({ value, source: "osm" });
const texts = (facts, lang) => stopVisitFactLines({ visit_facts: facts }, lang).map(line => line.text);

test("each line names its source, with access on its own line", () => {
  const facts = { wheelchair: osm("limited"), wheelchair_toilet: osm("yes"), fee: osm("no"), reservation: osm("required"),
    vegetarian: osm("yes"), vegan: osm("yes"), price: { value: "$$", source: "catalog" } };
  assert.deepEqual(texts(facts, "sv"), [
    "Bokning krävs · Fri entré · Vegetariskt och veganskt på menyn · enligt OpenStreetMap",
    "Prisnivå $$ av $$$$ · enligt Parrandas katalog",
    "Rullstol: delvis · Rullstolsanpassad toalett · enligt OpenStreetMap",
  ]);
  assert.deepEqual(texts(facts, "en"), [
    "Booking required · Free admission · Vegetarian and vegan on the menu · according to OpenStreetMap",
    "Price level $$ of $$$$ · according to Parranda’s catalog",
    "Wheelchair: partly · Wheelchair-accessible toilet · according to OpenStreetMap",
  ]);
  assert.deepEqual(texts({ vegetarian: osm("yes"), vegan: osm("only"), fee: osm("yes") }, "sv"), ["Entré kostar · Bara veganskt · enligt OpenStreetMap"]);
});

test("nothing is said for a fact that is absent, unknown, unsourced or a stated no to a diet", () => {
  for (const stop of [null, {}, { visit_facts: null }, { visit_facts: { vegan: osm("no"), fee: osm("maybe"), wheelchair: { value: "yes" }, price: osm("cheap") } }]) {
    assert.deepEqual(stopVisitFactLines(stop, "sv"), []);
    assert.equal(stopReservationLabel(stop, "sv"), null);
  }
  assert.equal(stopReservationLabel({ visit_facts: { reservation: osm("recommended") } }, "sv"), "Bokning rekommenderas");
});

const meal = (label, visit_facts, type = "restaurant") => ({ label, type, visit_facts });
test("the day says which needs its tables leave unstated, and only for the needs it was built with", () => {
  const museum = { label: "Museet", type: "museum" };
  assert.equal(foodNeedNote([museum, meal("Krogen")], ["vegan"], "sv"), "Inget matställe här anger veganskt. Fråga innan du går.");
  assert.equal(foodNeedNote([meal("Krogen")], ["halal", "gluten_free"], "sv"), "Inget matställe här anger glutenfritt eller halal. Fråga innan du går.");
  assert.equal(foodNeedNote([meal("Krogen")], ["vegan"], "en"), "No place to eat here states vegan food. Ask before you go.");
  assert.equal(foodNeedNote([meal("Grönt", { vegan: osm("yes") }), meal("Krogen", { vegan: osm("no") })], ["vegan", "kosher"], "sv"),
    "Krogen har inget veganskt enligt OpenStreetMap. Inget matställe här anger kosher. Fråga innan du går.");
  // Vegan food is vegetarian; a stated need, no meal, or a day built without needs says nothing.
  assert.equal(foodNeedNote([meal("Grönt", { vegan: osm("only") })], ["vegetarian"], "sv"), null);
  assert.equal(foodNeedNote([museum], ["vegan"], "sv"), null);
  for (const needs of [undefined, [], ["nuts"]]) assert.equal(foodNeedNote([meal("Krogen")], needs, "sv"), null);
});

test("needs are kept on this device, and still reach the request when storage is refused", t => {
  const stored = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const use = value => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  t.after(() => (before ? Object.defineProperty(globalThis, "localStorage", before) : delete globalThis.localStorage));
  use({ getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) });
  writeFoodNeeds(["vegan", "nuts", "vegetarian"]);
  assert.deepEqual(readFoodNeeds(), ["vegetarian", "vegan"]);
  writeFoodNeeds([]);
  assert.equal(stored.has(FOOD_NEEDS_KEY), false);
  const refuse = () => { throw new Error("quota"); };
  use({ getItem: () => null, setItem: refuse, removeItem: refuse });
  writeFoodNeeds(["halal"]);
  assert.deepEqual(readFoodNeeds(), ["halal"]);
});

test("the request carries known needs apart from the interests, and nothing when there are none", () => {
  const body = buildAnywherePayload({ place: "Testville", dates: ["2026-11-07"], preferences: ["culture"], foodNeeds: ["vegan", "nuts"] });
  assert.deepEqual(body.food_needs, ["vegan"]);
  assert.deepEqual(body.preferences, ["culture"]);
  assert.equal("food_needs" in buildAnywherePayload({ place: "Testville", dates: ["2026-11-07"] }), false);
});
