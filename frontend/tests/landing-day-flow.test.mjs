import test from "node:test";
import assert from "node:assert/strict";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { isoDateFromOffset } from "../src/lib/anywhere-payload.mjs";
import { LAST_KEY } from "../src/lib/anywhere-storage.mjs";

async function open(t, lang="en") {
  const h = await mountPlanner({ entry: "components/LandingHero.tsx", url: "http://localhost/?lang="+lang,
    props: { lang }, navigationType: "reload" });
  t.after(() => h.unmount());
  return h;
}
const submit = h => h.act(() => h.container.querySelector("form").dispatchEvent(new h.window.Event("submit", { bubbles: true, cancelable: true })));
const button = (h, text) => [...h.container.querySelectorAll("button")].find(b => b.textContent.trim() === text);
const click = (h, text) => h.act(() => button(h,text).click());
const set = (h, field, value) => h.act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
  for(const name of ["input","change"]) field.dispatchEvent(new h.window.Event(name,{bubbles:true}));
});
const plans = h => h.fetchMock.calls.filter(c=>c.url.startsWith('/api/route-recommendations'));
const travel = (h,url,state=null) => h.act(() => {
  h.window.history.replaceState(state,"",url);
  h.window.dispatchEvent(new h.window.PopStateEvent("popstate",{state}));
});

test("no work on empty submit, with a persistent explanation that clears when typing",async t=>{
  const h=await open(t,"sv");
  await submit(h);
  assert.match(h.container.querySelector('[role="alert"]')?.textContent ?? "",/Skriv en/);
  assert.equal(h.document.activeElement.id,"landingCity");
  await set(h,h.document.activeElement,"Ort");
  assert.equal(h.container.querySelector('[role="alert"]'),null);
  assert.equal(plans(h).length,0);
});

test("one search becomes one editable day in this document, Back keeps the query and aborts in-flight work", async t=>{
  const h=await open(t);
  await set(h,h.document.querySelector("#landingCity"),"Testville");
  await click(h,"Tomorrow");
  assert.equal(plans(h).length,0);
  await submit(h);
  const target=h.window.location.href;
  assert.equal(h.window.location.pathname,"/anywhere");
  assert.equal(h.container.querySelectorAll('main').length,1);
  assert.ok(!h.container.querySelector('form'));
  assert.match(h.container.querySelector('main').textContent,/Testville/);
  assert.ok(h.container.querySelector('[data-day-shape="map"]'));
  assert.equal(plans(h).length,1);
  assert.deepEqual(plans(h)[0].body.dates,[isoDateFromOffset(1)]);
  await travel(h,"/?lang=en");
  assert.equal(plans(h)[0].aborted,true);
  assert.equal(h.document.querySelector("#landingCity").value,"Testville");
  assert.equal(button(h,"Tomorrow").getAttribute("aria-pressed"),"true");
  await h.fetchMock.respond(plans(h)[0],{days:[]});
  assert.equal(h.readStorage(LAST_KEY),null);
  await travel(h,target);
  assert.equal(plans(h).length,2);
  assert.ok(!h.container.querySelector('form'));
});

test("single-day hours are optional before building and independent of trip dates",async t=>{
  const h=await open(t);
  const input=h.container.querySelector("#landingCity");
  assert.ok(!h.container.querySelector("select"));
  await set(h,input,"Testville");
  await click(h,"Tomorrow");
  await click(h,"Set hours");
  const hours=()=>[...h.container.querySelectorAll("select")];
  await set(h,hours()[1],"17:00");
  await set(h,hours()[0],"16:00");
  await click(h,"16:00 – 17:00");
  await click(h,"Several days");
  assert.equal(hours().length,1);
  await set(h,hours()[0],"2");
  assert.ok(button(h,"Plan my trip"));
  await set(h,hours()[0],"0");
  await click(h,"16:00 – 17:00");
  assert.deepEqual(hours().slice(0,2).map(s=>s.value),["16:00","17:00"]);
  await submit(h);
  assert.match(h.container.querySelector("[data-arrival]").textContent, /16:00 – 17:00/);
  assert.deepEqual(plans(h)[0]?.body.day_window,{start:"16:00",end:"17:00"});
});

test("Forward restores the accepted result without planning again, even from a reloaded landing", async t => {
  const h = await open(t);
  const date = isoDateFromOffset(1);
  await set(h, h.document.querySelector("#landingCity"), "Testville");
  await click(h, "Tomorrow");
  await submit(h);
  const stops = [
    { id: "a", label: "Market square", type: "square", lat: 55.6, lng: 13, tags: [] },
    { id: "b", label: "Harbour", type: "museum", lat: 55.601, lng: 13, tags: [] },
  ];
  await h.fetchMock.respond(plans(h)[0], {
    days: [{ date, experimental_agnostic_route_applied: true, primary_route: {
      id: "__agnostic_compose__", main_stops: stops, estimated_km: 0.9,
      legs: [{ to_label: "Harbour", distance_km: 0.2, estimated_walk_minutes: 3 }], map_route_points: [], map_path_points: [],
    }, alternatives: [] }],
    agnostic_route_output_experiment: { intake: { status: "resolved", resolved: { label: "Testville" } },
      promotion: { promote: true, readiness: "promotable_limited" }, source_status: { status: "loaded:10" } },
  });
  const { href } = h.window.location;
  const { state } = h.window.history;
  assert.ok(state?.parrandaDayView);
  await travel(h, "/?lang=en");
  assert.equal(h.document.querySelector("#landingCity").value, "Testville");
  await travel(h, href, state);
  await h.clock.advance(500);
  assert.equal(plans(h).length, 1);
  assert.ok(h.container.querySelector("[data-day-facts]"));
  assert.match(h.text(), /Market square/);
});
