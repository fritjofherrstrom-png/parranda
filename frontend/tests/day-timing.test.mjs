import test from "node:test";
import assert from "node:assert/strict";
import { dayClock } from "../src/lib/day-clock.mjs";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { isoDateFromOffset } from "../src/lib/anywhere-payload.mjs";
import { LAST_KEY } from "../src/lib/anywhere-storage.mjs";

const date = isoDateFromOffset(2);
const now = isoDateFromOffset(0) + "T09:00:00";
const stop = (id, label, type, i) => ({ id, label, type, lat:55.6, lng:13+i/100, tags:[] });
const gallery = stop("a","New Gallery","gallery",0);
const square = stop("b","Town Square","square",1);
const restaurant = stop("c","Corner Table","restaurant",2);
const opened = (opens,closes) => ({status:"known",windows:[{opens,closes}]});

test("the optional breakdown accounts for waiting and keeps the unrounded walk",()=>{
  const input={stops:[square,{...gallery,selected_day_hours:opened("11:00","16:00")}],
    walks:[0,12],date,now,planStart:"10:00"};
  assert.equal(dayClock(input).breakdown,undefined);
  assert.equal(dayClock(input).done,undefined);
  const timed=dayClock({...input,includeBreakdown:true});
  assert.deepEqual(timed.breakdown,{done:"11:45",walk:12,visits:60,wait:33});
  assert.deepEqual(timed.times,["10:00","11:00"]);
  const rounded=dayClock({...input,stops:[square,gallery],includeBreakdown:true});
  assert.deepEqual(rounded.breakdown,{done:"11:10",walk:12,visits:60,wait:0});
});

test("a full visit that would spill past closing, midnight or an end is not a fitting day",()=>{
  const plan={walks:[0,10],date,now,planStart:"10:00",includeBreakdown:true};
  const short=dayClock({...plan,stops:[square,{...gallery,selected_day_hours:opened("09:00","11:00")}]});
  assert.ok(short?.times,"a short visit still has a place on the timeline");
  assert.equal(short.breakdown,undefined);
  assert.equal(dayClock({...plan,stops:[square,restaurant],planStart:"23:00"})?.breakdown,undefined);
  assert.equal(dayClock({...plan,stops:[square,gallery],planEnd:"11:07"})?.breakdown,undefined);
});

function day() {
  const stops=[gallery,square,restaurant];
  const legs=stops.slice(1).map((s,i)=>({from_label:stops[i].label,to_label:s.label,
    estimated_walk_minutes:[9,16][i],distance_km:0.6}));
  return {days:[{date,experimental_agnostic_route_applied:true,primary_route:{
    id:"__agnostic_compose__",main_stops:stops,legs,estimated_km:1.2,map_route_points:[],map_path_points:[],
  },alternatives:[]}],agnostic_route_output_experiment:{
    intake:{status:"resolved",resolved:{label:"Fixture Town"}},promotion:{promote:true,readiness:"promotable"},
    context:{time:{now,plan_date:date,timezone_known:true,timezone_trust:"coordinate_boundary",timezone:"Europe/Stockholm"}},
    source_status:{status:"loaded:15"},
  }};
}
const plans=h=>h.fetchMock.calls.filter(c=>c.url.startsWith("/api/route-recommendations"));
async function open(t,lang,modify=()=>{}) {
  const h=await mountPlanner({url:`http://localhost/anywhere?place=Fixture%20Town&prefs=food,culture&day=${date}&lang=${lang}`,props:{lang}});
  t.after(()=>h.unmount());
  await h.clock.advance(500);
  const result=structuredClone(day());
  modify(result.days[0].primary_route,result.agnostic_route_output_experiment.context.time);
  await h.fetchMock.respond(plans(h)[0],result);
  return h;
}

for(const lang of ["en","sv"]) test(lang+" shows a timed day without asking for an end and opens existing hour controls without a new route",async t=>{
  const h=await open(t,lang);
  const old=h.readStorage(LAST_KEY);
  const panel=h.container.querySelector("header [data-day-timing]");
  assert.ok(panel);
  assert.equal(panel.open,false);
  const title=panel.querySelector("summary");
  assert.match(title.textContent,/10:15.*12:40.*25 min/);
  assert.match(title.textContent,lang==="sv"?/till fots/:/on foot/);
  await h.act(()=>title.click());
  assert.equal(panel.open,true);
  assert.match(panel.textContent,lang==="sv"?/2 tim 25 min/:/2 h 25 min/);
  assert.match(panel.textContent,lang==="sv"?/Öppettider.*obekräftade/:/Opening hours.*unconfirmed/);
  assert.doesNotMatch(panel.textContent,/Väntetid|Waiting/);
  await h.act(()=>panel.querySelector("button").click());
  await h.clock.advance(500);
  assert.equal(h.document.activeElement.tagName,"SELECT");
  assert.equal(panel.open,false);
  assert.equal(plans(h).length,1);
  assert.deepEqual(h.readStorage(LAST_KEY),old);
});

test("a known opening wait is visibly separate from walking and from visits",async t=>{
  const h=await open(t,"sv",(r,time)=>{
    time.plan_start="09:30";
    r.main_stops[0].selected_day_hours=opened("10:00","17:00");
  });
  const panel=h.container.querySelector("[data-day-timing]");
  assert.ok(panel);
  assert.match(panel.textContent,/09:30.*12:25.*25 min/);
  assert.match(panel.textContent,/Väntetid.*30 min/);
});

for(const [reason,modify] of [
  ["wrong date",(_,time)=>time.plan_date=isoDateFromOffset(3)],
  ["weak clock",(_,time)=>time.timezone_trust="guess"],
  ["missing walking time",r=>delete r.legs[0].estimated_walk_minutes],
  ["mismatched leg",r=>r.legs[1].from_label="Other square"],
  ["malformed label",r=>r.legs[1].from_label=42],
  ["fractional walk",r=>r.legs[1].estimated_walk_minutes=1.5],
  ["duplicated label",r=>r.main_stops[2].label=r.main_stops[0].label],
  ["external endpoint",r=>r.map_route_points=[{role:"end",label:"Home"}]],
  ["live stop",r=>r.main_stops[1].is_live_event=true],
  ["late finish",(_,time)=>{time.plan_start="11:00";time.plan_end="12:00";}],
]) test("the overview leaves the existing day alone for a "+reason,async t=>{
  const h=await open(t,"en",modify);
  assert.ok(h.container.querySelector("header [data-day-facts]"));
  assert.equal(h.container.querySelector("[data-day-timing]"),null);
  assert.equal(plans(h).length,1);
});

const suggestion = h => h.container.querySelector("[data-time-suggestion]");
for (const lang of ["sv","en"]) test(lang+" offers a later start only after checking the whole day, and waits for consent",async t=>{
  const h=await open(t,lang,(route,time)=>{
    time.plan_start="09:30";
    route.main_stops[0].selected_day_hours=opened("10:00","17:00");
  });
  assert.ok(suggestion(h));
  assert.match(suggestion(h).textContent,/30 min/);
  assert.match(suggestion(h).textContent,/10:00/);
  assert.match(suggestion(h).textContent,/12:25/);
  assert.equal(plans(h).length,1);
  await h.act(()=>suggestion(h).querySelector("button").click());
  await h.clock.advance(900);
  assert.deepEqual(plans(h)[1].body.day_window,{start:"10:00",end:null});
  assert.equal(suggestion(h),null);
});

test("no later start if the wait is too short to save at the next half hour",async t=>{
  const h=await open(t,"sv",(route,time)=>{
    time.plan_start="09:30";
    route.main_stops[0].selected_day_hours=opened("09:55","17:00");
  });
  assert.match(h.text(),/Väntetid/);
  assert.equal(suggestion(h),null);
});

function longLastWalk(route) {
  route.main_stops[0].covered_preferences=["culture"];
  route.main_stops[1].covered_preferences=["food"];
  Object.assign(route.main_stops[2],{label:"The Tower",type:"tower",covered_preferences:["culture"]});
  Object.assign(route.legs[1],{to_label:"The Tower",estimated_walk_minutes:24});
}
test("a long last walk can be left out explicitly when interests are preserved",async t=>{
  const h=await open(t,"en",longLastWalk);
  assert.ok(suggestion(h));
  assert.match(suggestion(h).textContent,/24 min/);
  assert.match(suggestion(h).textContent,/The Tower/);
  assert.equal(plans(h).length,1);
  await h.act(()=>suggestion(h).querySelector("button").click());
  await h.clock.advance(900);
  const edit=plans(h)[1].body.day_edit;
  assert.equal(edit.action,"remove");
  assert.equal(edit.candidate_id,"c");
  assert.deepEqual(edit.retained_candidate_ids,["a","b"]);
});
for(const [why,change] of [
  ["a unique interest",route=>delete route.main_stops[0].covered_preferences],
  ["an ordinary short walk",route=>route.legs[1].estimated_walk_minutes=12],
  ["a meal",route=>route.main_stops[2].type="restaurant"],
  ["missing evidence",route=>{for(const s of route.main_stops)delete s.covered_preferences;}],
]) test("never recommend dropping the final stop for "+why,async t=>{
  const h=await open(t,"sv",route=>{longLastWalk(route);change(route)});
  assert.ok(h.container.querySelector("[data-day-timing]"));
  assert.equal(suggestion(h),null);
});
