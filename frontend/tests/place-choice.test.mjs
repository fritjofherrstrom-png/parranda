import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnywherePayload } from '../src/lib/anywhere-payload.mjs';
import { buildLiveEventQueryPayload } from '../src/lib/live-event-query.mjs';
import { buildSavedEntry } from '../src/lib/anywhere-storage.mjs';
import { anchorKey } from '../src/lib/recompose-retention.mjs';
import { mountPlanner } from './helpers/planner-harness.mjs';
const selected = { label:'Harbour, Second City, Country',lat:51.5,lng:2.32,selection_id:'selected-token' };
const response={days:[],agnostic_route_output_experiment:{intake:{query:'Harbour',status:'resolved',resolved:selected},source_status:{anchor:{lat:51.5,lng:2.32},status:'healthy_empty'}}};
const ambiguous={days:[],agnostic_route_output_experiment:{intake:{query:'Harbour',status:'unresolved',resolved:null,blockers:['ambiguous_place'],candidates:[{label:'Harbour, First City, Country',selection_id:'first-token',attribution:'© OpenStreetMap contributors',license:'ODbL'},{label:selected.label,selection_id:'selected-token'}]},source_status:{status:'no_anchor'}}};
const composed={...response,days:[{date:'2026-10-07',experimental_agnostic_route_applied:true,primary_route:{id:'__agnostic_compose__',main_stops:[{id:'a',label:'Place A',lat:51.5,lng:2.32,type:'museum'},{id:'b',label:'Place B',lat:51.501,lng:2.32,type:'restaurant'}],estimated_km:1,legs:[],map_route_points:[],map_path_points:[],confidence:'low'},alternatives:[]}]};
const button=(h,text)=>[...h.container.querySelectorAll('button')].find(x=>x.textContent.includes(text));
const click=(h,element)=>h.act(()=>element.dispatchEvent(new h.window.MouseEvent('click',{bubbles:true,cancelable:true,button:0})));

test('a place choice takes precedence over day settings on a direct arrival', async t => {
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-07T10:00:00Z')});
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&day=1&prefs=culture&lang=en'});
 t.after(()=>h.unmount());
 const initialAdjust=button(h,'Adjust');
 initialAdjust.focus();
 await h.fetchMock.respond(h.fetchMock.pending()[0], ambiguous);
 const heading=h.container.querySelector('main h1');
 const choices=h.container.querySelector('section[aria-label="Choose place"]');
 const adjust=h.container.querySelector('section[aria-label="Your day\'s starting point"]');
 assert.equal(heading.textContent,'Harbour');
 assert.equal(heading.classList.contains('sr-only'),false);
 assert.ok(choices.compareDocumentPosition(adjust) & h.window.Node.DOCUMENT_POSITION_FOLLOWING);
 assert.equal(h.container.querySelectorAll('main h1').length,1);
 assert.ok(button(h,'Adjust'));
 assert.ok(h.document.activeElement === button(h,'Adjust'),'an in-flight result should preserve keyboard focus on settings');
 assert.match(adjust.textContent,/Tomorrow.*Culture/);
 await click(h,button(h,'Harbour, Second City'));
 const request=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(request.body.place_selection,'selected-token');
 assert.deepEqual(request.body.dates,['2026-10-08']);
 assert.deepEqual(request.body.preferences,['culture']);
});

test('choice and advisory coordinates reach only typed-place requests',()=>{
 const typed=buildAnywherePayload({place:'Harbour',placeSelection:'selected-token',placeBias:{lat:51.5,lng:2.32}});
 assert.equal(typed.place_selection,'selected-token');assert.deepEqual(typed.place_bias,{lat:51.5,lng:2.32});
 const gps=buildAnywherePayload({place:'Harbour',coords:{lat:10,lng:20},placeSelection:'selected-token',placeBias:{lat:51.5,lng:2.32}});
 assert.equal(gps.place_selection,undefined);assert.equal(gps.place_bias,undefined);
});
test('Live keeps selected identity for place scopes and excludes it for position scopes',()=>{
 assert.equal(buildLiveEventQueryPayload({scope:'in_place',response}).place_selection,'selected-token');
 assert.equal(buildLiveEventQueryPayload({scope:'near_me',response,nearMeCoords:{lat:10,lng:20}}).place_selection,undefined);
});
test('saved days and commitment anchors distinguish same-name geographic choices',()=>{
 const a={place:'Harbour',placeLabel:'Harbour, First City',dateIso:'2026-10-07',inputs:{place:'Harbour',placeLabel:'Harbour, First City'}};
 const b={...a,placeLabel:selected.label,inputs:{...a.inputs,placeLabel:selected.label,placeSelection:'selected-token'}};
 assert.notEqual(buildSavedEntry(a).id,buildSavedEntry(b).id);
 assert.notEqual(anchorKey({place:'Harbour',selectionLabel:a.placeLabel}),anchorKey({place:'Harbour',selectionLabel:selected.label}));
});

for (const [outcome, result] of [['without a day', response], ['with a composed day', composed]]) {
 test(`ambiguous place retains selected identity for an adjustment ${outcome}`,async t=>{
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 await h.clock.advance(500);
 await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 assert.match(h.text(),/Which place/);assert.match(h.text(),/© OpenStreetMap contributors · ODbL/);assert.ok(button(h,'Harbour, Second City'));
 await click(h,button(h,'Harbour, Second City'));
 const chosen=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(chosen.body.place,'Harbour');assert.equal(chosen.body.place_selection,'selected-token');
 await h.fetchMock.respond(chosen,result);await h.clock.advance(30);
 const stored=JSON.parse(h.window.localStorage.getItem('parranda:anywhere:last'));
 if (result === response) {
  assert.equal(stored, null, 'a selected identity without a composed day must not become Continue');
 } else {
  assert.equal(stored.inputs.placeSelection,'selected-token');
 }
 await click(h,button(h,'Adjust'));await click(h,button(h,'Relaxed'));await h.clock.advance(500);
 const adjusted=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(adjusted.body.place_selection,'selected-token');
 });
}
test('restored saved day rebuild retains its selected identity',async t=>{
 const entry=buildSavedEntry({place:'Harbour',placeLabel:selected.label,dateIso:'2026-10-07',savedAt:'2026-10-07T09:00:00Z',safeResponse:composed,classification:{status:'composed',placeLabel:selected.label},inputs:{place:'Harbour',placeLabel:selected.label,placeSelection:'selected-token',mode:'typed',selected:['food'],walkKey:'balanced',dayOffset:0}});
 const h=await mountPlanner({url:'http://localhost/anywhere?restore=last&lang=en',storage:{'parranda:anywhere:last':entry}});t.after(()=>h.unmount());
 await h.clock.advance(500);
 const rebuild=[...h.container.querySelectorAll('button')].find(x=>/rebuild/i.test(x.textContent));assert.ok(rebuild);
 await click(h,rebuild);await h.clock.advance(30);
 const sent=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(sent.body.place_selection,'selected-token');
});

test('choice handoff is consumed once for language arrival and reused by Blitz', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en',sessionStorage:{'parranda:place-choice':{place:'Harbour',selection:'selected-token',label:selected.label,at:Date.now()}}});t.after(()=>h.unmount());
 await h.clock.advance(500);
 const arrival=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(arrival.body.place_selection,'selected-token');
 assert.equal(h.window.sessionStorage.getItem('parranda:place-choice'),null);
 await h.fetchMock.respond(arrival,response);await h.clock.advance(30);
 await click(h,button(h,'Blitz right now'));
 assert.equal(h.fetchMock.pending().find(x=>x.url.startsWith('/api/blitz')).body.place_selection,'selected-token');
});

test('search narrowing asks only on consent and keeps a typed anchor', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 let count=0;Object.defineProperty(h.window.navigator,'geolocation',{configurable:true,value:{getCurrentPosition(ok){count++;ok({coords:{latitude:51.5,longitude:2.32}});}}});
 await h.clock.advance(500);await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 assert.equal(count,0);await click(h,button(h,'Use my location to narrow'));
 const narrowed=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(count,1);assert.equal(narrowed.body.place,'Harbour');assert.deepEqual(narrowed.body.place_bias,{lat:51.5,lng:2.32});
 assert.equal(narrowed.body.lat,undefined);assert.equal(narrowed.body.lng,undefined);
});

test('delayed consent after navigation cannot start a place request', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 let answer;Object.defineProperty(h.window.navigator,'geolocation',{configurable:true,value:{getCurrentPosition(ok){answer=ok;}}});
 await h.clock.advance(500);await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 await click(h,button(h,'Use my location to narrow'));
 const count=h.fetchMock.calls.length;
 await h.act(()=>h.window.dispatchEvent(new h.window.Event('pagehide')));
 await h.act(()=>answer({coords:{latitude:51.5,longitude:2.32}}));await h.clock.advance(500);
 assert.equal(h.fetchMock.calls.length,count);
});

test('expired stored choice asks for confirmation before selecting a fresh candidate', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 await h.clock.advance(500);
 await h.fetchMock.respond(h.fetchMock.pending()[0],{...ambiguous,agnostic_route_output_experiment:{...ambiguous.agnostic_route_output_experiment,intake:{...ambiguous.agnostic_route_output_experiment.intake,blockers:['place_selection_invalid']}}});
 await h.clock.advance(30);assert.match(h.text(),/needs confirming again/);
 await click(h,button(h,'Harbour, Second City'));assert.equal(h.fetchMock.pending()[0].body.place_selection,'selected-token');
});

test('choosing a place cancels an older adjustment debounce', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 await h.clock.advance(500);await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 await click(h,button(h,'Adjust'));await click(h,button(h,'Relaxed'));
 await click(h,button(h,'Harbour, Second City'));await h.clock.advance(500);
 const calls=h.fetchMock.calls.filter(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(calls.length,2);assert.equal(calls[1].body.place_selection,'selected-token');assert.equal(calls[1].aborted,false);
});

test('restoring another selected place cancels old Blitz and requests the restored receipt', async t => {
 const entry=buildSavedEntry({place:'Harbour',placeLabel:selected.label,label:'Saved Second City',savedAt:'2026-10-07T09:00:00Z',safeResponse:composed,classification:{status:'composed',placeLabel:selected.label},inputs:{place:'Harbour',placeLabel:selected.label,placeSelection:'selected-token',mode:'typed',selected:['food'],walkKey:'balanced',dayOffset:0}});
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en',storage:{'parranda:anywhere:saved':[entry]}});t.after(()=>h.unmount());
 await h.clock.advance(500);
 await h.fetchMock.respond(h.fetchMock.pending()[0],{...response,agnostic_route_output_experiment:{...response.agnostic_route_output_experiment,intake:{query:'Harbour',status:'resolved',resolved:{...selected,label:'Harbour, First City, Country',selection_id:'first-token'}}}});
 await h.clock.advance(30);await click(h,button(h,'Blitz right now'));
 const old=h.fetchMock.pending().find(x=>x.url.startsWith('/api/blitz'));assert.equal(old.body.place_selection,'first-token');
 await click(h,button(h,'Saved Second City'));assert.equal(old.aborted,true);
 await click(h,button(h,'Blitz right now'));
 const fresh=h.fetchMock.pending().find(x=>x.url.startsWith('/api/blitz'));assert.equal(fresh.body.place_selection,'selected-token');
});

test('declined narrowing preserves the typed request and reports only the location failure', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 Object.defineProperty(h.window.navigator,'geolocation',{configurable:true,value:{getCurrentPosition(ok,deny){deny({code:1,message:'denied'});}}});
 await h.clock.advance(500);await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 const count=h.fetchMock.calls.length;const address=h.window.location.search;
 await click(h,button(h,'Use my location to narrow'));await h.clock.advance(30);
 assert.equal(h.fetchMock.calls.length,count);assert.equal(h.window.location.search,address);
 assert.match(h.text(),/location could not be obtained/);assert.ok(button(h,'Harbour, Second City'));
});

test('a location denial after navigation cannot publish a stale narrowing error', async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 let deny;Object.defineProperty(h.window.navigator,'geolocation',{configurable:true,value:{getCurrentPosition(ok,no){deny=no;}}});
 await h.clock.advance(500);await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 await click(h,button(h,'Use my location to narrow'));const count=h.fetchMock.calls.length;
 await h.act(()=>h.window.dispatchEvent(new h.window.Event('pagehide')));
 await h.act(()=>deny({code:1,message:'denied'}));await h.clock.advance(30);
 assert.equal(h.fetchMock.calls.length,count);assert.doesNotMatch(h.text(),/location could not be obtained/);
});

for (const granted of [true, false]) test(`a ${granted ? 'granted' : 'denied'} old location callback cannot refine a newer day intent`, async t => {
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 let allow,deny;Object.defineProperty(h.window.navigator,'geolocation',{configurable:true,value:{getCurrentPosition(ok,no){allow=ok;deny=no;}}});
 await h.clock.advance(500);await h.fetchMock.respond(h.fetchMock.pending()[0],ambiguous);await h.clock.advance(30);
 await click(h,button(h,'Use my location to narrow'));await click(h,button(h,'Adjust'));await click(h,button(h,'Tomorrow'));
 const count=h.fetchMock.calls.length;
 await h.act(()=>granted?allow({coords:{latitude:51.5,longitude:2.32}}):deny({code:1,message:'denied'}));
 assert.equal(h.fetchMock.calls.length,count,'no biased compose before the newer intent debounce');
 assert.doesNotMatch(h.text(),/location could not be obtained/);
 await h.clock.advance(500);
 const newest=h.fetchMock.calls.filter(c=>c.url.startsWith('/api/route-recommendations')).at(-1);
 assert.equal(newest.body.place_bias,undefined,'the new day request keeps its own typed anchor');
});
test('an offered place reads as a short name over its context; the full label still identifies the choice',async t=>{
 const labelled={...ambiguous,agnostic_route_output_experiment:{...ambiguous.agnostic_route_output_experiment,intake:{...ambiguous.agnostic_route_output_experiment.intake,candidates:[
  {label:'Gamla stan, Stockholm, Stockholms län, 111 29, Sweden',title:'Gamla stan',context:'Stockholm · Sweden',selection_id:'short-token'},
  {label:selected.label,selection_id:'selected-token'}]}}};
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Gamla%20stan&lang=en'});t.after(()=>h.unmount());
 await h.clock.advance(500);
 await h.fetchMock.respond(h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations')),labelled);await h.clock.advance(50);
 const short=button(h,'Gamla stan');assert.ok(short);
 assert.equal(short.textContent,'Gamla stanStockholm · Sweden');
 assert.ok(!short.textContent.includes('111 29'),'no postcode or full provider hierarchy on the button');
 assert.ok(button(h,selected.label),'a choice without structured context keeps its full label');
 await click(h,short);await h.clock.advance(30);
 const sent=h.fetchMock.pending().find(x=>x.url.startsWith('/api/route-recommendations'));
 assert.equal(sent.body.place_selection,'short-token');
});

test('the choices are one plain list: rows with separators, never boxes inside the card',async t=>{
 const h=await mountPlanner({url:'http://localhost/anywhere?place=Harbour&lang=en'});t.after(()=>h.unmount());
 await h.clock.advance(500);
 const intake={...ambiguous.agnostic_route_output_experiment.intake,candidates:[
  {label:'Harbour, First City, Country',title:'Harbour',context:'First City · Country',selection_id:'first-token'},
  {label:'Harbour, Second City, Country',title:'Harbour',context:'Second City · Country',selection_id:'second-token'}]};
 await h.fetchMock.respond(h.fetchMock.pending()[0],{...ambiguous,agnostic_route_output_experiment:{...ambiguous.agnostic_route_output_experiment,intake}});await h.clock.advance(30);
 const section=h.container.querySelector('section[aria-label="Choose place"]');
 assert.doesNotMatch(section.className,/border|shadow|\bbg-/,'the card around it is the one frame');
 const rows=[...section.querySelectorAll('ul > li')];
 assert.equal(rows.length,2);
 for(const row of rows) assert.match(row.className,/border-t-line border-parranda-line-faint/);
 for(const control of section.querySelectorAll('button')){
  assert.doesNotMatch(control.className,/\bborder-line\b/,'no control draws its own frame');
  assert.match(control.className,/min-h-(11|14)/);assert.match(control.className,/\bw-\[calc\(100%\+1rem\)\]/);
 }
 const [name,context]=rows[1].querySelectorAll('button > span');
 assert.equal(name.textContent,'Harbour');assert.match(name.className,/block .*font-bold/);
 assert.equal(context.textContent,'Second City · Country');assert.match(context.className,/block .*text-13/);
 assert.ok(button(h,'Use my location to narrow'));
});
