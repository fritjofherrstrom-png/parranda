'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createNominatimPlaceResolver, composePlaceResolvers} = require('../server/place-candidates/place-resolver');
const {createWikidataPlaceResolver} = require('../server/place-candidates/wikidata-place-resolver');
const {resolveAgnosticIntake} = require('../server/planner/agnostic-place-intake');
const response = data => ({ok:true,json:async()=>data});
const make = fetcher => createNominatimPlaceResolver({fetcher,minIntervalMs:0});
const strong = {label:'Source place',lat:55,lng:13,confidence:'medium',provenance:'fixture'};
const intake = placeResolver => resolveAgnosticIntake({placeQuery:'Somewhere',placeResolver});
const typed = (status,candidates=[]) => Object.assign(async()=>candidates,{resolveWithStatus:async()=>({status,candidates})});
for (const [name,fetcher] of Object.entries({http:async()=>({ok:false,status:500}),network:async()=>{throw Error('offline');},parse:async()=>({ok:true,json:async()=>{throw Error('parse');}}),envelope:async()=>response({}),rows:async()=>response([null]),coordinates:async()=>response([{name:'Bad',lat:null,lon:''}])})) {
 test(`${name}: unavailable is not definitive absence, legacy array retained`,async()=>{
  const resolver=make(fetcher);
  assert.deepEqual((await intake(resolver)).intake.blockers,['place_resolver_error']);
  assert.equal((await resolver.resolveWithStatus('Somewhere')).status,'unavailable');
  assert.deepEqual(await resolver('Somewhere'),[]);
 });
}
test('healthy miss (including bad spelling) cached; callable/status coalesce without a second query',async()=>{
 let calls=0; const resolver=make(async()=>{calls++;return response([]);});
 const [a,b]=await Promise.all([resolver('nonsense spelling'),resolver.resolveWithStatus('nonsense spelling')]);
 assert.deepEqual(a,[]);assert.deepEqual(b,{status:'ok',candidates:[]});
 assert.deepEqual(await resolver.resolveWithStatus('nonsense spelling'),b);assert.equal(calls,1);
 assert.deepEqual((await intake(resolver)).intake.blockers,['place_not_resolved']);
});
test('coalesced failure is uncacheable, recovers on next explicit call, concurrent keys isolate status',async()=>{
 let fail=true,calls=0;
 const resolver=make(async url=>{calls++;return new URL(url).searchParams.get('q')==='Fail'&&fail?{ok:false,status:500}:response([]);});
 const [a,b,c]=await Promise.all([resolver.resolveWithStatus('Fail'),resolver.resolveWithStatus('Fail'),resolver.resolveWithStatus('Good')]);
 assert.equal(a.status,'unavailable');assert.deepEqual(a,b);assert.equal(c.status,'ok');assert.equal(calls,2);
 fail=false; assert.equal((await resolver.resolveWithStatus('Fail')).status,'ok');assert.equal(calls,3);
});
test('bounded queue rejection and timeout retain unavailable',async()=>{
 let release; const resolver=createNominatimPlaceResolver({maxPendingRequests:1,minIntervalMs:0,fetcher:()=>new Promise(r=>{release=r;})});
 const first=resolver.resolveWithStatus('First');await new Promise(setImmediate);
 assert.equal((await resolver.resolveWithStatus('Second')).status,'unavailable');release(response([]));await first;
 const timed=createNominatimPlaceResolver({timeoutMs:5,minIntervalMs:0,fetcher:(_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('timeout'))))});
 assert.equal((await timed.resolveWithStatus('Timeout')).status,'unavailable');
});
test('composition keeps strong primary/ambiguity; fallback success recovers; necessary failure survives empty/weak',async()=>{
 let fallbackCalls=0;const fallback=Object.assign(async()=>{fallbackCalls++;return [];},{resolveWithStatus:async()=>{fallbackCalls++;return {status:'unavailable',candidates:[]};}});
 for(const candidates of [[strong],[strong,{...strong,lng:15}]]) {
  const composed=composePlaceResolvers(typed('ok',candidates),fallback);
  assert.deepEqual(await composed('Somewhere'),candidates);assert.equal(fallbackCalls,0);
 }
 assert.deepEqual(await composePlaceResolvers(typed('unavailable'),typed('ok',[strong])).resolveWithStatus('Somewhere'),{status:'ok',candidates:[strong]});
 for(const [a,b] of [[typed('unavailable'),typed('ok')],[typed('ok'),fallback],[typed('ok',[{...strong,confidence:'low'}]),fallback],[async()=>{throw Error('offline');},async()=>[]]]) {
  const composed=composePlaceResolvers(a,b);
  assert.equal((await composed.resolveWithStatus('Somewhere')).status,'unavailable');
  assert.deepEqual((await intake(composed)).intake.blockers,['place_resolver_error']);
 }
 assert.deepEqual((await intake(composePlaceResolvers(async()=>[],async()=>[]))).intake.blockers,['place_not_resolved']);
});
test('Wikidata failed language or malformed entity envelope cannot be hidden by another healthy empty',async()=>{
 for(const entities of [null,[],{}]) {
  const resolver=createWikidataPlaceResolver({languages:['sv','en'],fetcher:async url=>{
   const p=new URL(url).searchParams;
   if(p.get('action')==='wbgetentities')return response({entities});
   return response({search:p.get('language')==='sv'?[{id:'Q1',label:'Somewhere'}]:[]});
  }});
  assert.equal((await resolver.resolveWithStatus('Somewhere')).status,'unavailable');
 }
 const resolver=createWikidataPlaceResolver({languages:['sv','en'],fetcher:async url=>new URL(url).searchParams.get('language')==='sv'?{ok:false}:response({search:[]})});
 assert.equal((await resolver.resolveWithStatus('Somewhere')).status,'unavailable');
});
test('coordinates bypass status seam; invalid coordinates still validated',async()=>{
 const resolver=typed('unavailable');resolver.resolveWithStatus=async()=>{throw Error('must not resolve');};
 const result=await resolveAgnosticIntake({coords:{lat:55,lng:13},placeQuery:'Somewhere',placeResolver:resolver});
 assert.ok(result.anchor);
 const invalid=await intake(typed('ok',[{...strong,lat:999}]));assert.deepEqual(invalid.intake.blockers,['invalid_resolved_coordinates']);
});
test('Planner HTTP intake reports transient resolver blocker, healthy absence and recovery with one provider call per submission', async () => {
 const {buildApp} = require('../server/app');
 const {requestJson} = require('./helpers/planner-reservoir-compare');
 let calls = 0, healthy = false;
 const resolver = make(async () => { calls++; return healthy ? response([]) : {ok:false,status:500}; });
 const server = buildApp({placeResolver:resolver,openDataLoader:null,weatherProvider:async()=>null,eventSupply:null}).listen(0);
 try {
  const submit = () => requestJson(server, {path:'/api/route-recommendations?experimental_agnostic_route_output=1',body:{city:'unknown-fixture',place:'Somewhere',dates:['2026-12-15'],include_external_candidates:1}});
  const failed = await submit();
  assert.deepEqual(failed.body.agnostic_route_output_experiment.intake.blockers,['place_resolver_error']);
  assert.equal(calls,1,'no automatic retry or second status lookup');
  healthy = true;
  const empty = await submit();
  assert.deepEqual(empty.body.agnostic_route_output_experiment.intake.blockers,['place_not_resolved']);
  assert.equal(calls,2,'failure was not cached');
  await submit(); assert.equal(calls,2,'healthy empty is cached');
 } finally { await new Promise(resolve=>server.close(resolve)); }
});
test('malformed typed status is unavailable; receipt bypasses both callable and status method', async () => {
 const malformed=Object.assign(async()=>[],{resolveWithStatus:async()=>({status:'ok',candidates:null})});
 assert.deepEqual((await intake(malformed)).intake.blockers,['place_resolver_error']);
 const {createPlaceSelectionStore}=require('../server/place-candidates/place-selection');
 const store=createPlaceSelectionStore();const token=store.issue(strong,'Somewhere');
 const resolver=Object.assign(async()=>{assert.fail('callable');},{resolveWithStatus:async()=>{assert.fail('status');}});
 const result=await resolveAgnosticIntake({placeQuery:'Somewhere',placeSelection:token,placeSelectionStore:store,placeResolver:resolver});
 assert.deepEqual(result.anchor,{lat:55,lng:13});
});
