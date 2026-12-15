'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createNominatimPlaceResolver}=require('../server/place-candidates/place-resolver');
const {createPlaceSuggestions}=require('../server/place-candidates/place-suggestions');
const captured=require('./fixtures/place-native-admin.json');
const flush=()=>new Promise(setImmediate);
const query='Drottningtorget, Göteborg, Sweden';
for(const [name,native,zero] of [
 ['null row',[null],false],
 ['null coordinates',captured.native.map(r=>({...r,lat:null,lon:null})),true],
 ['blank coordinates',captured.native.map(r=>({...r,lat:'',lon:' '})),true],
 ['out of range',captured.native.map(r=>({...r,lat:91})),false],
])test(`native supplement ${name} is unavailable, cannot promote, and is not cached`,async()=>{
 let calls=0;
 const primary=zero?captured.english.map(r=>({...r,lat:'0',lon:'0'})):captured.english;
 const resolver=createNominatimPlaceResolver({minIntervalMs:0,fetcher:async url=>{
  calls++;return {ok:true,json:async()=>new URL(url).searchParams.has('accept-language')?primary:native};
 }});
 const out=await resolver.resolveWithStatus(query,{language:'en'});
 assert.equal(out.status,'unavailable');
 assert.ok(out.candidates.length>0);assert.ok(out.candidates.every(c=>c.confidence==='low'));
 await resolver.resolveWithStatus(query,{language:'en'});assert.equal(calls,4);
});
test('valid nearby native supplement remains cacheable',async()=>{
 let calls=0;
 const resolver=createNominatimPlaceResolver({minIntervalMs:0,fetcher:async url=>{
  calls++;return {ok:true,json:async()=>new URL(url).searchParams.has('accept-language')?captured.english:captured.native.map(r=>({...r,lat:String(Number(r.lat)+0.0001)}))};
 }});
 const out=await resolver.resolveWithStatus(query,{language:'en'});
 assert.equal(out.status,'ok');assert.equal(out.candidates[0].confidence,'medium');
 await resolver.resolveWithStatus(query,{language:'en'});assert.equal(calls,2);
});
test('partial primary rows retain a legitimate strong anchor through unavailable',async()=>{
 const resolver=createNominatimPlaceResolver({minIntervalMs:0,fetcher:async()=>({ok:true,json:async()=>[captured.english[0],null]})});
 const out=await resolver.resolveWithStatus('Drottningtorget, Gothenburg, Sweden',{language:'en'});
 assert.equal(out.status,'unavailable');assert.equal(out.candidates[0].confidence,'medium');
 const {resolveAgnosticIntake}=require('../server/planner/agnostic-place-intake');
 assert.ok((await resolveAgnosticIntake({placeQuery:'Drottningtorget, Gothenburg, Sweden',placeResolver:resolver})).anchor);
});
function clock(t){
 let time=0;t.mock.timers.enable({apis:['setTimeout']});
 t.mock.method(performance,'now',()=>time);
 return ms=>{time+=ms;t.mock.timers.tick(ms);};
}
for(const mode of ['http500','open','probe'])test(`${mode} hung register respects caller remaining absolute budget`,async t=>{
 const tick=clock(t);let wall=0,calls=0,hung=false,entered=0,rejectFile,release;
 const {createLazyGazetteer}=require('../server/place-candidates/place-gazetteer');
 const register=createLazyGazetteer('/hung-register.json',{readFile:()=>new Promise((_,reject)=>{rejectFile=reject;})});
 const suggest=createPlaceSuggestions({timeoutMs:100,minIntervalMs:0,now:()=>wall,circuitCooldownMs:10,
  fetcher:async()=>{calls++;if(mode==='http500')await new Promise(r=>{release=r;});return {ok:false,status:500};},
  offlinePlaces:(query,context)=>{entered++;return hung?register(query,context):[];}});
 if(mode!=='http500'){await suggest('Seed one');await suggest('Seed two');if(mode==='probe')wall=11;}
 hung=true;let result;
 const pending=suggest('Target').then(v=>{result=v;});await flush();
 if(mode==='http500'){tick(60);release();await flush();}
 assert.ok(entered>0);tick(mode==='http500'?39:99);await flush();assert.equal(result,undefined);
 tick(1);await flush();
 assert.equal(result?.status,'unavailable','hung register must settle at original caller deadline');
 assert.equal(calls,mode==='http500'?1:mode==='open'?2:3);
 rejectFile(Error('late file failure'));await flush();await pending;
});
test('aborted fallback reader settles without cancelling another fallback reader',async t=>{
 clock(t);let rejectFile,calls=0;
 const suggest=createPlaceSuggestions({timeoutMs:100,minIntervalMs:0,fetcher:async()=>{calls++;return {ok:false,status:500};},offlinePlaces:()=>new Promise((_,reject)=>{rejectFile=reject;})});
 const controller=new AbortController();let cancelled,retained;
 const a=suggest('Target',{signal:controller.signal}).then(v=>{cancelled=v;});
 const b=suggest('Target').then(v=>{retained=v;});await flush();controller.abort();await flush();
 assert.equal(cancelled?.status,'unavailable');assert.equal(retained,undefined);assert.equal(calls,1);
 rejectFile(Error('late file failure'));t.mock.timers.tick(100);await flush();await Promise.all([a,b]);
});
test('immediately ready offline answer survives zero remaining budget',async t=>{
 let time=0;t.mock.timers.enable({apis:['setTimeout']});t.mock.method(performance,'now',()=>time);
 const choices=[{title:'register fixture'}];
 const suggest=createPlaceSuggestions({timeoutMs:100,minIntervalMs:0,fetcher:async()=>{time=100;return {ok:false,status:500};},offlinePlaces:async()=>choices});
 assert.deepEqual(await suggest('Target'),{status:'ready',choices,cacheable:false});
});
