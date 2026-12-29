import test from "node:test";
import assert from "node:assert/strict";
import { mountPlanner } from "./helpers/planner-harness.mjs";
import { isoDateFromOffset } from "../src/lib/anywhere-payload.mjs";
import { LAST_KEY, SAVED_KEY } from "../src/lib/anywhere-storage.mjs";
import { dayClock } from "../src/lib/day-clock.mjs";

const date = isoDateFromOffset(2);
const point = (id, label, type, pick, lng) => ({
  id, label, type, covered_preferences: [pick], commitment_eligible: true, lat: 55.6, lng, tags: [],
});
const terrace = point("a", "Hilltop", "viewpoint", "views", 13);
const museum = point("b", "The museum", "museum", "culture", 13.01);
const square = point("c", "Market square", "square", "culture", 13.02);
const bakery = point("d", "The bakery", "bakery", "food", 13.03);
const calls = h => h.fetchMock.calls.filter(c => c.url.startsWith("/api/route-recommendations"));
const button = (h, re) => [...h.container.querySelectorAll("button")].find(b => re.test(b.textContent.trim()));
const click = async (h, re) => {
  const b = button(h, re);
  assert.ok(b, "missing action " + re);
  await h.act(() => b.click());
};
const receipt = ref => ({version:1, state:"ready", ref:ref.repeat(48), created_at:"2020-01-01T00:00:00Z", expires_at:"2099-01-01T00:00:00Z"});
function answer(stops = [terrace, museum], walk = 15, edit = null) {
  return {
    days: [{ date, experimental_agnostic_route_applied:true, primary_route: {
      id:"__agnostic_compose__", main_stops: stops, estimated_km:walk/10,
      legs:stops.slice(1).map((s,i)=>({from_label:stops[i].label,to_label:s.label,distance_km:walk/10,estimated_walk_minutes:walk})),
      map_route_points:[], map_path_points:[],
    }, alternatives:[] }],
    agnostic_route_output_experiment: { intake:{status:"resolved",resolved:{label:"Fixture Town"}},
      promotion:{promote:true,readiness:"promotable_limited"},source_status:{status:"loaded:10"},
      context:{time:{timezone_known:true,timezone_trust:"coordinate_boundary",timezone:"Europe/Stockholm",
        now:isoDateFromOffset(0)+"T09:00:00",plan_date:date,plan_start:"16:00",plan_end:"17:00"}},
      ...(edit ? {day_edit:{version:1,action:edit.action,candidate_id:edit.candidate_id,status:"applied",
        retained_candidate_ids:edit.retained_candidate_ids, unavailable_retained_candidate_ids:[],
        replacement_candidate_id:edit.action==="replace" ? stops[edit.slot_index].id : null,
        result_candidate_ids:stops.map(s=>s.id), actual_stop_count:stops.length, target_stop_count:edit.target_stop_count}} : {}),
    }, day_snapshot:receipt(edit ? "b" : "a"),
  };
}
async function start(t, original=answer(), lang="en") {
  const h=await mountPlanner({url:"http://localhost/anywhere?place=Fixture%20Town&prefs=food,culture,views&day="+date+"&from=16%3A00&until=17%3A00&lang="+lang,props:{lang}});
  t.after(()=>h.unmount());
  await h.clock.advance(500);
  await h.fetchMock.respond(calls(h)[0],original);
  return h;
}
async function compare(h) {
  await click(h,/^Compare with the same hours|^Jämför med samma tider/);
  assert.equal(calls(h).length,1,"inspecting options does not ask for a new plan");
  await click(h,/^Show alternative|^Visa förslag/);
  return calls(h)[1];
}

test("a comparison preserves the original, applies the exact reviewed answer once and restores the original on Undo",async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY), url=h.window.location.href;
  assert.match(h.text(),/17:45/);
  const request=await compare(h);
  assert.deepEqual(request.body.day_window,{start:"16:00",end:"17:00"});
  assert.deepEqual(request.body.dates,[date]);
  assert.deepEqual(request.body.day_edit,{version:1,action:"replace",candidate_id:"b",retained_candidate_ids:["a"],
    slot_index:1,target_stop_count:2,replacement_preference:"culture",removed_candidate_ids:[]});
  assert.equal(new URL(request.url,h.window.location.href).searchParams.get("include_day_snapshot"),"1");
  await h.fetchMock.respond(request,answer([terrace,square],26,request.body.day_edit));
  const preview=h.container.querySelector("[data-time-comparison]").textContent;
  for(const re of [/The museum/,/Market square/,/16:55/,/11 min/,/Hilltop/]) assert.match(preview,re);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
  assert.equal(h.window.location.href,url);
  assert.equal(h.readStorage(SAVED_KEY),null);
  await click(h,/^Use alternative/);
  await h.clock.advance(1000);
  assert.equal(calls(h).length,2,"accepting never races a new composition");
  const kept=h.readStorage(LAST_KEY);
  assert.equal(kept.safeResponse.day_snapshot.ref,"b".repeat(48));
  assert.deepEqual(kept.inputs.dayWindow,{start:"16:00",end:"17:00"});
  assert.equal(kept.inputs.dayEdit.action,"remove","persist the result, not a second replacement");
  assert.deepEqual(kept.inputs.dayEdit.retained_candidate_ids,["a","c"]);
  assert.match(h.text(),/16:55/);
  await click(h,/^Undo/);
  await h.clock.advance(1000);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
  assert.equal(calls(h).length,2);
  assert.match(h.text(),/17:45/);
});

test("cancel while loading aborts the request and a late reply cannot replace the original",async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY);
  const pending=await compare(h);
  await h.fetchMock.respond(pending,answer([terrace,square],26,pending.body.day_edit),200,{deferBody:true});
  await click(h,/^Cancel/);
  assert.equal(pending.aborted,true);
  await h.fetchMock.releaseBody(pending);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
});

test("the optional walking ceiling is applied to the returned route before it can be accepted",async t=>{
  const h=await start(t);
  await click(h,/^Compare with the same hours/);
  const limit=h.container.querySelector("[data-time-comparison] input[type=checkbox]");
  assert.ok(limit);
  await h.act(()=>limit.click());
  await click(h,/^Show alternative/);
  const req=calls(h)[1];
  assert.equal(req.body.day_edit.walk_limit_minutes,15);
  await h.fetchMock.respond(req,answer([terrace,square],26,req.body.day_edit));
  assert.match(h.container.querySelector("[data-time-comparison]").textContent,/26 min.*15 min/);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  assert.match(h.text(),/17:45/);
  assert.equal(Boolean(button(h,/^Show alternative/)),false,"do not repeat an identical rejected query");
  await click(h,/^Show without the limit/);
  assert.ok(button(h,/^Use alternative/));
  assert.equal(calls(h).length,2,"relaxing the limit shows that same offer without a second request");
  assert.match(h.text(),/17:45/);
  await click(h,/^Keep current day/);
  assert.equal(h.readStorage(LAST_KEY).safeResponse.days[0].primary_route.main_stops[1].id,"b");
});

test("changing the ceiling cancels the comparison and a new one uses the new value",async t=>{
  const h=await start(t);
  const pending=await compare(h);
  await h.fetchMock.respond(pending,answer([terrace,square],26,pending.body.day_edit),200,{deferBody:true});
  await h.act(()=>h.container.querySelector("[data-time-comparison] input[type=checkbox]").click());
  assert.equal(pending.aborted,true);
  await h.fetchMock.releaseBody(pending);
  await click(h,/^Show alternative/);
  const retry=calls(h)[2];
  assert.equal(retry.body.day_edit.walk_limit_minutes,15);
  assert.deepEqual(retry.body.excluded_candidate_ids,["b"]);
  await h.fetchMock.respond(retry,answer([terrace,square],9,retry.body.day_edit));
  assert.match(h.container.querySelector("[data-time-comparison]").textContent,/9 min on foot/);
  await click(h,/^Use alternative/);
  await h.clock.advance(500);
  assert.equal(calls(h).length,3);
  assert.equal(h.readStorage(LAST_KEY).inputs.dayEdit.walk_limit_minutes,undefined);
  assert.deepEqual(h.readStorage(LAST_KEY).inputs.dayEdit.retained_candidate_ids,["a","c"]);
  await click(h,/^Undo/);
  assert.match(h.text(),/17:45/);
});

test("cancel while the comparison is warming releases only that request",async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY);
  const pending=await compare(h);
  const token="f".repeat(48);
  await h.fetchMock.respond(pending,{planner_lifecycle:{version:1,state:"warm_pending",token,
    retry_after_ms:3000,remaining_ms:50000,max_polls:20}},202);
  await click(h,/^Cancel/);
  await h.clock.advance(5000);
  const lifecycle=h.fetchMock.calls.filter(c=>c.url==="/api/planner-status");
  assert.equal(lifecycle.length,1);
  assert.equal(lifecycle[0].method,"DELETE");
  assert.deepEqual(lifecycle[0].body,{token});
  assert.deepEqual(h.readStorage(LAST_KEY),original);
});

test("do not round a 17:01 finish down to a fit when comparing against 17:00",()=>{
  const question={stops:[terrace,square],walks:[0,31],date,now:isoDateFromOffset(0)+"T12:00:00",planStart:"16:00",planEnd:"17:00"};
  assert.equal(dayClock(question).done,"17:00");
  assert.equal(dayClock({...question,strictEnd:true}),null);
});

test("one fewer stop keeps the order and applies only after confirmation, in Swedish",async t=>{
  const h=await start(t,answer([terrace,museum,square],10),"sv");
  const req=await compare(h);
  assert.deepEqual(req.body.day_edit.retained_candidate_ids,["a","c"]);
  assert.equal(req.body.day_edit.action,"remove");
  const next=answer([terrace,square],9,req.body.day_edit);
  await h.fetchMock.respond(req,next);
  const panel=h.container.querySelector("[data-time-comparison]").textContent;
  assert.match(panel,/16:40/);
  assert.match(panel,/11 min/);
  assert.match(panel,/The museum/);
  await click(h,/^Behåll dagen/);
  assert.equal(h.readStorage(LAST_KEY).safeResponse.days[0].primary_route.main_stops.length,3);
  assert.equal(calls(h).length,2);
});

for (const [why,modify] of [
  ["changed day",r=>r.days[0].date=isoDateFromOffset(3)],
  ["changed start",r=>r.agnostic_route_output_experiment.context.time.plan_start="15:00"],
  ["too late within the usual grace",r=>r.days[0].primary_route.legs[0].estimated_walk_minutes=35],
  ["unreported walk",r=>r.days[0].primary_route.legs=[]],
  ["lost retained stop",r=>r.days[0].primary_route.main_stops[0].id="other"],
  ["closed",r=>r.days[0].primary_route.main_stops[1].selected_day_hours={status:"closed"}],
  ["conflicting edit receipt",r=>r.agnostic_route_output_experiment.day_edit.result_candidate_ids.reverse()],
  ["unexpected extra day",r=>r.days.push(r.days[0])],
  ["refusal",r=>r.agnostic_route_output_experiment.day_edit.status="refused"],
  ["unpromoted plan",r=>r.agnostic_route_output_experiment.promotion.promote=false],
  ["changed place",r=>r.agnostic_route_output_experiment.intake.resolved.label="Another town"],
]) test("never offer an unsafe alternative – "+why,async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY);
  const req=await compare(h);
  const response=structuredClone(answer([terrace,square],15,req.body.day_edit));
  modify(response);
  await h.fetchMock.respond(req,response);
  assert.match(h.container.querySelector("[data-time-comparison]").textContent,/couldn.t find/i);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
});

test("unknown opening hours and zero margin are visible before accepting the swap",async t=>{
  const h=await start(t);
  const req=await compare(h);
  await h.fetchMock.respond(req,answer([terrace,bakery],25,req.body.day_edit));
  const panel=h.container.querySelector("[data-time-comparison]").textContent;
  assert.match(panel,/no time to spare/i);
  assert.match(panel,/opening hours.*unconfirmed/i);
  assert.ok(button(h,/^Use alternative/));
});

test("adjusting the day while comparing retires the offer before a new date is sent",async t=>{
  const h=await start(t);
  const req=await compare(h);
  await click(h,/^Adjust/);
  await click(h,/^Tomorrow$/);
  await h.clock.advance(500);
  assert.ok(req.aborted);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  assert.deepEqual(calls(h)[2].body.dates,[isoDateFromOffset(1)]);
  assert.equal(calls(h)[2].body.day_edit,undefined);
});

test("a kept stop cannot be chosen for a swap or lost on Apply or Undo",async t=>{
  const h=await start(t);
  const card=[...h.container.querySelectorAll('button[aria-expanded]')].find(b=>/Hilltop/.test(b.textContent));
  assert.ok(card);
  await h.act(()=>card.click());
  await click(h,/^Keep this one/);
  await h.clock.advance(500);
  const before=h.readStorage(LAST_KEY);
  await click(h,/^Compare with the same hours/);
  const names=[...h.container.querySelectorAll("[data-time-comparison] option")].map(o=>o.textContent);
  assert.deepEqual(names,["The museum"]);
  await click(h,/^Show alternative/);
  const req=calls(h)[1];
  assert.deepEqual(req.body.pinned_candidate_ids,["a"]);
  await h.fetchMock.respond(req,answer([terrace,square],14,req.body.day_edit));
  await click(h,/^Use alternative/);
  assert.deepEqual(h.readStorage(LAST_KEY).commitments.appliedPins.map(p=>p.id),["a"]);
  await click(h,/^Undo/);
  assert.deepEqual(h.readStorage(LAST_KEY),before);
});

test("do not offer a typical full visit if a venue closes halfway through it",async t=>{
  const h=await start(t);
  const req=await compare(h);
  const exhibition=point("gallery","Exhibition","gallery","culture",13.02);
  exhibition.selected_day_hours={status:"known",windows:[{opens:"10:00",closes:"16:48"}]};
  const next=answer([terrace,exhibition],0,req.body.day_edit);
  await h.fetchMock.respond(req,next);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
});

test("choosing another stop while waiting cancels the previous offer and preserves keyboard focus",async t=>{
  const h=await start(t,answer([terrace,{...museum,type:"cafe"}],25));
  const pending=await compare(h);
  const chooser=h.container.querySelector("[data-time-comparison] select");
  assert.equal(chooser.disabled,false);
  await h.act(()=>{
    chooser.focus();
    chooser.value="1";
    chooser.dispatchEvent(new h.window.Event("change",{bubbles:true}));
  });
  assert.equal(pending.aborted,true);
  assert.ok(h.window.document.activeElement===chooser);
  await click(h,/^Show alternative/);
  const current=calls(h)[2];
  assert.equal(current.body.day_edit.candidate_id,"a");
  assert.deepEqual(current.body.day_edit.retained_candidate_ids,["b"]);
  await click(h,/^Cancel/);
  assert.equal(current.aborted,true);
});

test("keeping a 75-minute visit in a 60-minute window explains the conflict before a request and opens the existing hours",async t=>{
  const h=await start(t,answer(),"sv");
  const original=h.readStorage(LAST_KEY);
  await click(h,/^Jämför med samma tider/);
  const panel=h.container.querySelector("[data-time-comparison]");
  const chooser=panel.querySelector("select");
  await h.act(()=>{
    chooser.value="1";
    chooser.dispatchEvent(new h.window.Event("change",{bubbles:true}));
  });
  assert.match(panel.querySelector('[role=status]').textContent,/The museum.*75 min.*60 min/);
  assert.equal(Boolean(button(h,/^Visa förslag/)),false);
  assert.equal(Boolean(panel.querySelector("input[type=checkbox]")),false);
  await click(h,/^Ändra tider/);
  await h.clock.advance(500);
  assert.equal(calls(h).length,1);
  assert.equal(h.window.document.activeElement.tagName,"SELECT");
  assert.equal(h.window.document.activeElement.value,"16:00");
  assert.deepEqual(h.readStorage(LAST_KEY),original);
});

test("retained visits add up before walking and choosing another stop clears that conflict",async t=>{
  const h=await start(t,answer([terrace,museum,square],10));
  await click(h,/^Compare with the same hours/);
  const panel=h.container.querySelector("[data-time-comparison]");
  const chooser=panel.querySelector("select");
  const select=async i=>h.act(()=>{
    chooser.value=String(i);
    chooser.dispatchEvent(new h.window.Event("change",{bubbles:true}));
  });
  await select(1);
  assert.match(panel.querySelector('[role=status]').textContent,/90 min.*60 min/);
  assert.equal(Boolean(button(h,/^Show alternative/)),false);
  await select(0);
  assert.ok(button(h,/^Show alternative/));
  assert.equal(calls(h).length,1);
});

const completionReads = h => h.fetchMock.calls.filter(c=>c.url==="/api/planner-live-completion");
const waitingText = h => h.container.querySelector("[data-time-comparison] [role=status]")?.textContent || "";
const token = "comparison-only-token";
const live = (pending = false) => ({ selected_date:date, pending, coverage:"covered", tonight:[], this_week:[] });
const terminal = () => ({ live_events:live(), day_snapshot:receipt("c"),
  live_completion:{version:1,state:"ready",route_upgrade:"explicit_request"} });
async function pendingComparison(h, req, walk = 9) {
  await h.fetchMock.respond(req,{...answer([terrace,square],walk,req.body.day_edit),
    live_events:live(true), live_completion:{version:1,token,expires_in_ms:60000}});
}

test("a cold comparison follows just its own events and applies the terminal receipt without upgrading the route",async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY);
  const req=await compare(h);
  const query=new URL(req.url,h.window.location.href).searchParams;
  assert.equal(query.get("include_live_completion"),"1");
  assert.equal(query.has("include_live_route_upgrade"),false);
  await pendingComparison(h,req);
  assert.match(h.text(),/Checking events/);
  assert.match(waitingText(h),/Estimate.*9 min on foot.*16:40.*Checking events/);
  assert.doesNotMatch(waitingText(h),/Market square|comparison-only-token/);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  await h.clock.advance(2000);
  const read=completionReads(h)[0];
  assert.deepEqual(read.body,{token});
  await h.fetchMock.respond(read,{},202);
  await h.clock.advance(3000);
  assert.match(waitingText(h),/9 min on foot.*16:40/);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
  await h.fetchMock.respond(completionReads(h)[1],terminal());
  assert.equal(waitingText(h),"");
  assert.equal(h.fetchMock.calls.some(c=>c.url.includes("live-route-upgrade")),false);
  assert.equal(calls(h).length,2);
  assert.ok(button(h,/^Use alternative/));
  assert.deepEqual(h.readStorage(LAST_KEY),original);
  await click(h,/^Use alternative/);
  await h.clock.advance(1000);
  const accepted=h.readStorage(LAST_KEY);
  assert.equal(accepted.safeResponse.day_snapshot.ref,"c".repeat(48));
  assert.equal(accepted.safeResponse.live_events.pending,false);
  assert.equal(JSON.stringify(accepted).includes(token),false);
  assert.equal(calls(h).length,2);
  await click(h,/^Undo/);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
});

test("cancel while Live is settling aborts the private read and a late reply stays out of the day",async t=>{
  const h=await start(t,answer(),"sv");
  const original=h.readStorage(LAST_KEY);
  await pendingComparison(h,await compare(h));
  assert.match(h.text(),/Hämtar evenemang/);
  assert.match(waitingText(h),/Preliminärt.*9 min till fots.*16:40.*Hämtar evenemang/);
  await h.clock.advance(2000);
  const read=completionReads(h)[0];
  assert.ok(read);
  await h.fetchMock.respond(read,terminal(),200,{deferBody:true});
  await click(h,/^Avbryt/);
  assert.equal(read.aborted,true);
  await h.fetchMock.releaseBody(read);
  await h.clock.advance(10000);
  assert.equal(waitingText(h),"");
  assert.equal(completionReads(h).length,1);
  assert.equal(Boolean(button(h,/^Använd förslaget/)),false);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
});

for (const why of ["expired","missing capability","other date"]) test("a temporary Live failure is not a no-fit verdict – "+why,async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY);
  const req=await compare(h);
  if(why==="missing capability") {
    await h.fetchMock.respond(req,{...answer([terrace,square],9,req.body.day_edit),live_events:live(true)});
  } else {
    await pendingComparison(h,req);
    await h.clock.advance(2000);
    const read=completionReads(h)[0];
    assert.ok(read);
    if(why==="expired") await h.fetchMock.respond(read,{},410);
    else await h.fetchMock.respond(read,{...terminal(),live_events:{...live(),selected_date:isoDateFromOffset(3)}});
  }
  assert.match(h.text(),/Couldn’t compare right now/);
  assert.doesNotMatch(waitingText(h),/9 min on foot|16:40/);
  assert.doesNotMatch(h.text(),/Couldn’t find an alternative/);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
  assert.ok(button(h,/^Show alternative/));
});

test("a terminal event list cannot override the selected walking cap",async t=>{
  const h=await start(t);
  await click(h,/^Compare with the same hours/);
  await h.act(()=>h.container.querySelector("[data-time-comparison] input[type=checkbox]").click());
  await click(h,/^Show alternative/);
  const req=calls(h)[1];
  await pendingComparison(h,req,26);
  assert.match(waitingText(h),/Checking events/);
  assert.doesNotMatch(waitingText(h),/26 min|16:55|Estimate/);
  await h.clock.advance(2000);
  const read=completionReads(h)[0];
  assert.ok(read);
  await h.fetchMock.respond(read,terminal());
  assert.match(h.text(),/26 min.*15 min/);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  await click(h,/^Show without the limit/);
  assert.ok(button(h,/^Use alternative/));
  assert.equal(calls(h).length,2);
});

test("a missing final share receipt never inherits the preliminary one",async t=>{
  const h=await start(t);
  await pendingComparison(h,await compare(h));
  await h.clock.advance(2000);
  const completed=terminal();
  delete completed.day_snapshot;
  await h.fetchMock.respond(completionReads(h)[0],completed);
  await click(h,/^Use alternative/);
  const entry=h.readStorage(LAST_KEY);
  assert.deepEqual(entry.inputs.dayEdit.retained_candidate_ids,["a","c"]);
  assert.equal(entry.safeResponse.day_snapshot?.ref,undefined);
  assert.equal(JSON.stringify(entry).includes(token),false);
});

test("the early estimate qualifies uncertain hours and a tight finish without offering to apply",async t=>{
  const h=await start(t);
  const original=h.readStorage(LAST_KEY);
  const req=await compare(h);
  await h.fetchMock.respond(req,{...answer([terrace,bakery],25,req.body.day_edit),
    live_events:live(true),live_completion:{version:1,token,expires_in_ms:60000}});
  assert.match(waitingText(h),/Estimate.*25 min on foot.*17:00.*no time to spare.*opening hours unconfirmed/i);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  assert.deepEqual(h.readStorage(LAST_KEY),original);
  await click(h,/^Cancel/);
});

test("changing the cap retires the early estimate and cancels its pending read",async t=>{
  const h=await start(t);
  await pendingComparison(h,await compare(h));
  assert.match(waitingText(h),/9 min on foot/);
  await h.clock.advance(2000);
  const read=completionReads(h)[0];
  await h.act(()=>h.container.querySelector("[data-time-comparison] input[type=checkbox]").click());
  assert.equal(read.aborted,true);
  assert.equal(waitingText(h),"");
  await h.clock.advance(6000);
  assert.equal(completionReads(h).length,1);
  assert.equal(calls(h).length,2);
});

for (const [why,modify] of [
  ["wrong calendar date",r=>r.live_events.selected_date=isoDateFromOffset(3)],
  ["missing leg",r=>r.days[0].primary_route.legs=[]],
  ["unconfirmed swap",r=>r.agnostic_route_output_experiment.day_edit.status="refused"],
  ["too late",r=>r.days[0].primary_route.legs[0].estimated_walk_minutes=35],
]) test("wait without a premature time estimate for a route with "+why,async t=>{
  const h=await start(t);
  const req=await compare(h);
  const response={...answer([terrace,square],9,req.body.day_edit),
    live_events:live(true),live_completion:{version:1,token,expires_in_ms:60000}};
  modify(response);
  await h.fetchMock.respond(req,response);
  assert.match(waitingText(h),/^Checking events/);
  assert.doesNotMatch(waitingText(h),/on foot|16:40|Estimate/);
  assert.equal(Boolean(button(h,/^Use alternative/)),false);
  await click(h,/^Cancel/);
});
