'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createPlaceSuggestions}=require('../server/place-candidates/place-suggestions');
const {createPlaceSelectionStore}=require('../server/place-candidates/place-selection');
const {buildApp}=require('../server/app');
const {requestJson}=require('./helpers/planner-reservoir-compare');
const {captures}=require('./fixtures/photon-exonyms-20261101.json');
const expected={Kyoto:['Kyoto','relation/357794'],Athens:['Athens','node/441183'],Copenhagen:['København','node/13707878'],Munich:['München','relation/62428']};
function replay(query,alter=page=>page) {
 const urls=[];
 const suggestions=createPlaceSuggestions({minIntervalMs:0,fetcher:async url=>{
  const parsed=new URL(url);urls.push(parsed);
  const language=parsed.searchParams.get('lang')||'default';
  return {ok:true,json:async()=>alter(structuredClone(captures[query][language]),language)};
 }});
 return {suggestions,urls};
}
for(const [query,[title,ref]] of Object.entries(expected))test(`${query} finds its source-backed city under a name its reader can read`,async()=>{
 for(const language of ['en','sv']) {
  const {suggestions,urls}=replay(query);
  const result=await suggestions(query,{language});
  assert.equal(result.status,'ready');
  assert.equal(result.choices[0].candidate.osm_ref,ref);
  assert.equal(result.choices[0].title,title);
  assert.equal(result.choices.length,5);
  assert.ok(result.choices.some(c=>c.candidate.admin_context.country_code!==result.choices[0].candidate.admin_context.country_code),'same-name alternatives remain selectable');
  assert.deepEqual(urls.map(u=>u.searchParams.get('lang')),[null,'en']);
  await suggestions(query,{language});assert.equal(urls.length,2,'the complete result is cached');
 }
});
test('alternate names never join across another OSM identity, class, kind or geographic point',async()=>{
 for(const change of [p=>{p.properties.osm_id=999;},p=>{p.geometry.coordinates=[0,0];},p=>{p.properties.osm_key='boundary';},p=>{p.properties.type='county';}]) {
  const {suggestions}=replay('Kyoto',(page,lang)=>{if(lang==='en')change(page.features.find(f=>f.properties.osm_id===357794));return page;});
  const result=await suggestions('Kyoto');
  assert.equal(result.choices[0].candidate.osm_ref,'way/1268003379');
 }
});
test('alternate page failure keeps canonical choices and does not cache degraded ranking',async()=>{
 let english=0;
 const suggestions=createPlaceSuggestions({minIntervalMs:0,fetcher:async url=>{
  const lang=new URL(url).searchParams.get('lang');
  if(lang&&++english===1)return {ok:false,status:503};
  return {ok:true,json:async()=>captures.Kyoto[lang||'default']};
 }});
 const first=await suggestions('Kyoto');assert.equal(first.status,'ready');assert.equal(first.choices[0].title,'Kyoto');
 const recovered=await suggestions('Kyoto');assert.equal(recovered.choices[0].title,'Kyoto');assert.equal(recovered.choices[0].candidate.osm_ref,'relation/357794');
 assert.equal(english,2);
});
test('the ranked native identity stays bound to its qualified receipt at the HTTP boundary',async()=>{
 const {suggestions}=replay('Athens');const store=createPlaceSelectionStore();
 const server=buildApp({placeSuggestions:suggestions,placeSelectionStore:store,openDataLoader:null,eventSupply:null}).listen(0);
 try {
  const {body}=await requestJson(server,{path:'/api/place-suggestions?lang=en',body:{query:'Athens',aliases:['forged'],lat:0,lng:0}});
  const city=body.choices[0];assert.equal(city.place_ref,'n441183');assert.equal(city.title,'Athens');assert.match(city.context,/^Αθήνα · /);
  assert.equal(store.read(city.selection_id,city.query).osm_ref,'node/441183');
  assert.equal(store.read(city.selection_id,'Athens'),null);
  assert.equal('aliases' in city,false);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('cancellation during the alternate page retains the native serial slot until transport settles',async()=>{
 let release,entered;const blocked=new Promise(resolve=>{release=resolve;});const secondStarted=new Promise(resolve=>{entered=resolve;});
 const urls=[];let alternateSignal;
 const suggestions=createPlaceSuggestions({minIntervalMs:0,timeoutMs:80,fetcher:async(url,{signal})=>{
  const language=new URL(url).searchParams.get('lang');urls.push(url);
  if(language){alternateSignal=signal;entered();await blocked;}
  return {ok:true,json:async()=>captures.Kyoto[language||'default']};
 }});
 const controller=new AbortController();const first=suggestions('Kyoto',{signal:controller.signal});
 await secondStarted;
 try {
  const queued=suggestions('newest');controller.abort();
  assert.equal((await first).status,'unavailable');assert.equal(alternateSignal.aborted,true);
  assert.equal((await queued).status,'unavailable');
  assert.equal(urls.length,2,'a second native query must not overlap the unsettled alternate request');
 }finally{release();}
 assert.equal((await suggestions('newest')).status,'ready','settled cancellation releases the native slot for subsequent work');
 assert.equal(urls.length,4,'the fresh query can complete both bounded pages after the expired queued owner');
});

const intake=require('../server/planner/agnostic-place-intake');
const {captures:recent}=require('./fixtures/photon-swedish-exonyms-20261223.json');
const settlement=(id,name,extra={})=>({type:'Feature',geometry:{type:'Point',coordinates:[139.7,35.6]},properties:{name,countrycode:'JP',country:'日本',type:'city',osm_key:'place',osm_value:'city',osm_type:'R',osm_id:id,...extra}});
const paged=(native,english,calls=[])=>createPlaceSuggestions({minIntervalMs:0,fetcher:async url=>{
 const lang=new URL(url).searchParams.get('lang');calls.push(lang);
 return {ok:true,json:async()=>({features:lang?english:native})};
}});
test('a Latin query names a native-script place in English everywhere the choice is used',async()=>{
 const suggestions=createPlaceSuggestions({minIntervalMs:0,fetcher:async url=>({ok:true,json:async()=>recent.Tokyo[new URL(url).searchParams.get('lang')||'default']})});
 for(const [language,country] of [['en','Japan'],['sv','Japan']]) {
  const [tokyo]=(await suggestions('Tokyo',{language})).choices;
  assert.equal(tokyo.title,'Tokyo');
  assert.equal(tokyo.context,`東京都 · ${country}`,'the native name stays visible');
  assert.equal(tokyo.query,'Tokyo, Japan');
  assert.equal(tokyo.candidate.label,tokyo.query);
  assert.equal(tokyo.candidate.osm_ref,'relation/1543125');
  assert.equal(tokyo.candidate.admin_context.country,'日本','administrative facts stay the native source record');
  const store=createPlaceSelectionStore();
  const chosen=await intake.resolveAgnosticIntake({placeQuery:tokyo.query,placeSelection:store.issue(tokyo.candidate,tokyo.query),placeSelectionStore:store});
  assert.equal(chosen.intake.resolved.label,'Tokyo, Japan','the receipt titles the day with the name the reader chose');
  assert.deepEqual(chosen.anchor,{lat:tokyo.candidate.lat,lng:tokyo.candidate.lng});
 }
});
test('Latin native names and native-script queries keep the native name',async()=>{
 const munich=(await replay('Munich').suggestions('Munich',{language:'en'})).choices[0];
 assert.deepEqual([munich.title,munich.query.split(',')[0]],['München','München']);
 const native=(await paged([settlement(1,'東京都')],[settlement(1,'Tokyo')])('東京都',{language:'en'})).choices[0];
 assert.deepEqual([native.title,native.query],['東京都','東京都, 日本']);
 const okina=(await paged([settlement(1,'Oʻahu')],[settlement(1,'Oahu')])('Oahu',{language:'en'})).choices.find(choice=>choice.kind==='settlement');
 assert.equal(okina.title,'Oʻahu','a modifier letter is not another script');
});
test('a native-script area asks for its English page even when the page is short',async()=>{
 const area={type:'state',osm_key:'boundary',osm_value:'administrative'},calls=[];
 const [region]=(await paged([settlement(1,'京都府',area)],[settlement(1,'Kyoto Prefecture',area)],calls)('Kyoto pref',{language:'en'})).choices;
 assert.deepEqual([region.title,region.context,region.kind],['Kyoto Prefecture','京都府 · Japan','region']);
 assert.deepEqual(calls,[null,'en']);
});
test('without a readable verified English name the native name stands',async()=>{
 for(const english of [[settlement(2,'Tokyo')],[settlement(1,'東京都')],[settlement(1,'Tokyo',{countrycode:'KR'})]]) {
  const [choice]=(await paged([settlement(1,'東京都')],english)('Tokyo',{language:'en'})).choices;
  assert.deepEqual([choice.title,choice.query,choice.candidate.label],['東京都','東京都, 日本','東京都, 日本']);
 }
});
