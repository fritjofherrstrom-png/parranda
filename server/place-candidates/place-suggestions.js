'use strict';

// Photon supports search-as-you-type. Public Nominatim must never serve this lane.
const {createHash}=require('node:crypto');
const {createSourceCache}=require('./source-cache');
const {sanitizeTrustedSpatialScope}=require('./spatial-scope');
const {isValidCoordinate}=require('../planner/agnostic-place-intake');
const {isPlaceSearchQueryEligible}=require('../../shared/place-search-query.mjs');
const {createLazyGazetteer,defaultGazetteerFile}=require('./place-gazetteer');
const {townGuides}=require('./area-towns');
const {areasNamed,countryName:nameOfCountry}=require('./area-names');
const DEFAULT_ENDPOINT='https://photon.komoot.io/api/';
const LAYERS=['city','district','locality','county','state','country'];
const KINDS={city:'settlement',district:'district',locality:'settlement',county:'region',state:'region',country:'region'};
// Photon ranks exact default-name matches ahead of importance, so five hamlets
// called "Malmo" can push Malmö (or every US "Lisbon" push Lisboa) past the
// visible rows. Keep native names canonical, but obtain source-owned English
// matching names when a Latin query leaves a major place in the fuzzy tier.
// A name on another page is evidence only for the same geographic OSM identity.
// Such a verified name is also what a Latin query shows when the native name is
// written in another script; the native name then stays in the context.
const PROVIDER_LIMIT=20;
const VISIBLE_LIMIT=5;
const MAJOR_PLACES=['city','country'];
// The register's foreign and former names carry no language: "Haga" is also The
// Hague and "Salisbury" also Harare. Only a place smaller than these gives way.
const isEstablished=(p,layer)=>p.osm_key==='place'&&['city','town','country'].includes(p.osm_value)||layer==='district'&&!['village','hamlet'].includes(p.osm_value);
const LETTERS={ø:'o',æ:'ae',œ:'oe',ß:'ss',đ:'d',ł:'l',ı:'i',þ:'th'};
const OTHER_SCRIPT=/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
const isLatinQuery=query=>/\p{Script=Latin}/u.test(query)&&!/[^\p{Script=Latin}\p{M}\p{N}\p{P}\p{Zs}]/u.test(query);
const fold=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[øæœßđłıþ]/g,letter=>LETTERS[letter]).replace(/\s+/g,' ').trim();
// A nonprefix title alone never establishes equivalence to the query.
function matchTier(title,query) {
 const t=fold(title),q=fold(query);
 return q&&t===q?0:q&&t.startsWith(q)?1:2;
}
const compact=value=>typeof value==='string' ? value.trim().replace(/\s+/g,' ').slice(0,160) : '';
// Place names stay source-owned (see the request below), but the country in the
// visible context is the reader's: derived from the ISO code, offline, so the
// same answer every time. The query and admin context keep the source's name.
function countryName(code,language,fallback) {
 if(!/^[a-z]{2}$/i.test(code||'')||!/^[a-z]{2}$/.test(language||''))return fallback;
 return nameOfCountry(code,language)||fallback;
}

function mapFeature(feature,language=null) {
 const p=feature?.properties;
 const coordinates=feature?.geometry?.coordinates;
 if(feature?.geometry?.type!=='Point'||!Array.isArray(coordinates)||coordinates.length!==2||!isValidCoordinate(coordinates[1],coordinates[0]))return null;
 const layer=p?.type || ({city:'city',town:'city',village:'city',hamlet:'locality',suburb:'district',neighbourhood:'district',quarter:'district',borough:'district',municipality:'city',county:'county',state:'state',country:'country'})[p?.osm_value];
 const osmType=({N:'node',W:'way',R:'relation'})[p?.osm_type];
 const title=compact(p?.name);
 if(!title||!LAYERS.includes(layer)||!osmType||!/^\d+$/.test(String(p.osm_id))||!['place','boundary'].includes(p.osm_key))return null;
 const local=compact(p.city)||compact(p.county)||compact(p.state);
 const country=compact(p.country);
 const distinct=values=>[...new Map(values.filter(x=>x&&x.toLowerCase()!==title.toLowerCase()).map(x=>[x.toLowerCase(),x])).values()];
 const qualifiers=distinct([local,compact(p.state),countryName(compact(p.countrycode),language,country)]);
 const hierarchy=distinct([compact(p.city),compact(p.county),compact(p.state),country]);
 const query=[title,...hierarchy].join(', ');
 if(query.length>200)return null;
 const candidate={label:query,lat:coordinates[1],lng:coordinates[0],confidence:'medium',provenance:'photon_osm',osm_ref:`${osmType}/${p.osm_id}`,osm_class:p.osm_key,attribution:'© OpenStreetMap contributors',license:'ODbL',admin_context:{locality:compact(p.city)||null,county:compact(p.county)||null,region:compact(p.state)||null,country:country||null,country_code:compact(p.countrycode).toLowerCase()||null}};
 if(Array.isArray(p.extent)&&p.extent.length===4) {
  const [west,north,east,south]=p.extent;
  const scope=sanitizeTrustedSpatialScope({source:'photon_bounds',kind:KINDS[layer],bounds:{west,north,east,south}});
  if(scope)candidate.spatial_scope=scope;
 }
 return {title,context:qualifiers.join(' · '),query,kind:KINDS[layer],major:p.osm_key==='place'&&MAJOR_PLACES.includes(p.osm_value),established:isEstablished(p,layer),candidate};
}

// "Phra Nakhon Si Ayutthaya Province" and the city it is named after, which lies
// in it. A day is spent in a city, so the city comes first and the province
// stays just below. Only for a province whose own name holds the city's, word
// for word, and that the city's own address names.
const namesOf=choice=>[choice.title,...(choice.matchNames||[])].map(fold).filter(Boolean);
function isNamedAfter(region,city) {
 if(region.kind!=='region'||city.kind!=='settlement'||region.candidate.admin_context.country_code!==city.candidate.admin_context.country_code)return false;
 const regionNames=namesOf(region),{county,region:state}=city.candidate.admin_context;
 return [county,state].map(fold).some(name=>name&&regionNames.includes(name))&&
  regionNames.some(name=>namesOf(city).some(own=>` ${name} `.includes(` ${own} `)));
}
function cityBeforeItsProvince(entries) {
 const ordered=[...entries];
 for(let at=0;at<ordered.length;at++) {
  const city=ordered.findIndex((entry,index)=>index>at&&entry.tier===ordered[at].tier&&isNamedAfter(ordered[at].choice,entry.choice));
  if(city>at)ordered.splice(at,0,...ordered.splice(city,1));
 }
 return ordered;
}

// The map search lists no islands, knows areas by local and English names only,
// and an area has no inhabitants to rank by, so "Bali", "Kreta" and "Italien"
// came after farms of that name or not at all. An area of exactly the typed name
// goes before the places far less is written about, and after a town that is
// written about itself ("New York") or that the area is named after. The map's
// own row for it is used when there is one: its bounds are known. A half-written
// area is offered only while no place is called just what is typed, never first.
const guidesOf=({kind,candidate},names)=>kind==='region'?0:
 townGuides({lat:candidate.lat,lng:candidate.lng,country:candidate.admin_context.country_code,names});
function withAreas(choices,query,areas) {
 let listed=[...choices];
 const placed=new Set();
 const tierOf=choice=>Math.min(matchTier(choice.title,query),...(choice.matchNames||[]).map(name=>matchTier(name,query)));
 for(const {exact,guides,...area} of [...areas].reverse()) {
  if(!exact&&listed.some(choice=>tierOf(choice)===0))continue;
  // In Swedish the State of Mexico is called what the country is: two rows, not one.
  const same=choice=>choice.candidate.osm_ref===area.candidate.osm_ref||!placed.has(choice)&&choice.kind==='region'&&fold(choice.title)===fold(area.title)&&
   choice.candidate.admin_context.country_code===area.candidate.admin_context.country_code;
  const row=listed.find(choice=>same(choice)&&tierOf(choice)<=(exact?0:1))||area;
  listed=listed.filter(choice=>!same(choice));
  // "Hongkong" is the city too, though the map writes it "Hong Kong".
  const before=listed.findLastIndex(choice=>isNamedAfter({...row,kind:'region'},choice)||
   2*guidesOf(choice,tierOf(choice)<=(exact?0:1)?[choice.title,...(choice.matchNames||[])]:[query])>=guides);
  listed.splice(Math.max(exact?0:1,before+1),0,row);
  placed.add(row);
 }
 return listed.slice(0,VISIBLE_LIMIT);
}

// Match tier before population: a huge prefix never displaces an exact place.
// The optional register lookup is synchronous, never awaited on healthy answers.
// `major` is the register's city for this exact query (see exactMajor): its row
// is an exact match although Photon spells the name in another language. When it
// has the name only there, an established place's own name comes first.
function rankChoices(choices,query,populationFor,major) {
 const entries=choices.map((choice,index)=>{
  let population=0;
  try {const value=populationFor?.(choice);if(Number.isFinite(value)&&value>0)population=value;}catch{}
  const tier=Math.min(matchTier(choice.title,query),...(choice.matchNames||[]).map(name=>matchTier(name,query)));
  const own=tier===0&&choice.established;
  if(major?.matches(choice))return {choice,index,population:Math.max(population,major.population),tier:0,own,borrowed:major.alternate&&tier>0};
  return {choice,index,population,tier,own};
 });
 const borrowed=entries.some(entry=>entry.borrowed);
 entries.sort((a,b)=>a.tier-b.tier||(borrowed?Number(b.own)-Number(a.own):0)||(a.tier<2 ? b.population-a.population||Number(b.choice.major)-Number(a.choice.major) : 0)||a.index-b.index);
 return cityBeforeItsProvince(entries)
  .map(entry=>entry.choice).slice(0,VISIBLE_LIMIT);
}

function needsEnglishNames(choices,query,saturated) {
 return isLatinQuery(query)&&
  choices.some(choice=>OTHER_SCRIPT.test(choice.title)||((choice.major||choice.kind==='settlement')&&matchTier(choice.title,query)===2)||(saturated&&choice.kind==='settlement'));
}
function joinMatchingNames(choices,translated,query) {
 const names=new Map(translated.map(choice=>[choice.candidate.osm_ref,choice]));
 return choices.map(choice=>{
  const alternate=names.get(choice.candidate.osm_ref);
  if(!alternate||alternate.kind!==choice.kind||alternate.candidate.osm_class!==choice.candidate.osm_class||
   !choice.candidate.admin_context.country_code||choice.candidate.admin_context.country_code!==alternate.candidate.admin_context.country_code||
   Math.abs(alternate.candidate.lat-choice.candidate.lat)>.001||Math.abs(alternate.candidate.lng-choice.candidate.lng)>.001)return choice;
  if(!isLatinQuery(query)||!OTHER_SCRIPT.test(choice.title)||OTHER_SCRIPT.test(alternate.title))return {...choice,matchNames:[alternate.title]};
  // Field, receipt and day title are all cut from these, so they change together.
  return {...choice,title:alternate.title,context:[choice.title,alternate.context].filter(Boolean).join(' · '),query:alternate.query,
   matchNames:[choice.title],candidate:{...choice.candidate,label:alternate.query}};
 });
}

function distanceMeters(a,b) {
 const radians=value=>value*Math.PI/180;
 const dlat=radians(a.lat-b.lat),dlng=radians(a.lng-b.lng);
 const h=Math.sin(dlat/2)**2+Math.cos(radians(a.lat))*Math.cos(radians(b.lat))*Math.sin(dlng/2)**2;
 return 6371000*2*Math.asin(Math.sqrt(Math.min(1,h)));
}
function augmentCanonical(choices,translated,query,saturated,populationFor,requested) {
 const joined=joinMatchingNames(choices,translated,query);
 // Seen refs cannot re-enter through this fallback after a failed alias join.
 const seen=new Set(choices.map(choice=>choice.candidate.osm_ref));
 // `requested` is the register's city when this page was asked for by its name.
 if(requested&&!joined.some(requested.matches)) {
  const found=translated.filter(choice=>!seen.has(choice.candidate.osm_ref)&&requested.matches(choice)&&
   !choices.some(native=>distanceMeters(native.candidate,choice.candidate)<=150));
  const city=found.find(choice=>choice.candidate.osm_class==='place')||found[0];
  if(city){joined.push(city);seen.add(city.candidate.osm_ref);}
 }
 if(!saturated)return joined;
 for(const choice of translated) {
  if(seen.has(choice.candidate.osm_ref)||choice.kind!=='settlement'||matchTier(choice.title,query)>1||
   !choice.candidate.admin_context.country_code||choices.some(native=>distanceMeters(native.candidate,choice.candidate)<=150))continue;
  let population=0;
  try {population=populationFor?.(choice);}catch{}
  if(!Number.isFinite(population)||population<=0)continue;
  // Only a ready, unique same-name/country/5km register match permits retrieval.
  // No register label, coordinates or trust are copied. When the native page
  // omitted this identity, its display label is the English source-owned label;
  // rows the native page did return are named by joinMatchingNames.
  joined.push(choice);seen.add(choice.candidate.osm_ref);
 }
 return joined;
}

// Race caller settlement, while still observing a transport that ignores abort.
function untilAbort(work,signal) {
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(new Error('suggestions_cancelled'));
  signal.addEventListener('abort',abort,{once:true});
  Promise.resolve(work).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  if(signal.aborted)abort();
 });
}

// When Photon cannot answer, an earlier answer to the same query comes first,
// then the offline register (`offlinePlaces`). Neither ever replaces a healthy
// empty answer, and neither is cached as Photon's. Consecutive provider
// failures open a circuit (one failure still lets the next query try): for a
// cooldown no query is sent and readers get the offline answer at once; then
// one query probes Photon in the background while its reader also gets the
// offline answer. A reader who moves on is never a provider failure.
const CIRCUIT_THRESHOLD=2;
const CIRCUIT_COOLDOWN_MS=30*1000;
const STALE_MS=7*24*60*60*1000;
const LAST_GOOD_LIMIT=256;
const WARM_AFTER_MS=1500;
function createPlaceSuggestions({endpoint=DEFAULT_ENDPOINT,fetcher=globalThis.fetch,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),minIntervalMs=750,timeoutMs=5000,offlinePlaces=null,circuitThreshold=CIRCUIT_THRESHOLD,circuitCooldownMs=CIRCUIT_COOLDOWN_MS,staleMs=STALE_MS}={}) {
 const cache=createSourceCache({namespace:'place-suggestions-v6',ttlMs:60*60*1000,maxEntries:256,now});
 const jobs=new Map();
 const budgetMs=Math.max(1,Math.min(5000,Number(timeoutMs)||5000));
 let pending=0,lastStarted=-Infinity,tail=Promise.resolve();
 let failures=0,openUntil=0,probing=false;
 const lastGood=new Map();
 const providerFailed=()=>{failures++;if(failures>=circuitThreshold)openUntil=now()+circuitCooldownMs;};
 const providerAnswered=()=>{failures=0;openUntil=0;};
 // closed: ask Photon. open: do not. probe: this one request may ask.
 function circuit() {
  if(failures<circuitThreshold)return 'closed';
  if(probing||now()<openUntil)return 'open';
  return 'probe';
 }
 function remember(key,value) {
  if(value?.status!=='ready'||value.cacheable===false)return;
  lastGood.delete(key);lastGood.set(key,{value,at:now()});
  while(lastGood.size>LAST_GOOD_LIMIT)lastGood.delete(lastGood.keys().next().value);
 }
 async function degraded(key,query,context,original,deadline,signal) {
  if(signal?.aborted)return {status:'unavailable',choices:[]};
  const stale=lastGood.get(key);
  if(stale&&now()-stale.at<=staleMs)return {...stale.value,cacheable:false};
  if(typeof offlinePlaces==='function') {
   try {
    const choices=await new Promise((resolve,reject)=>{
     let timer,settled=false;
     const finish=(value,error)=>{
      if(settled)return;settled=true;
      clearTimeout(timer);signal?.removeEventListener('abort',cancel);
      if(error)reject(error);else resolve(value);
     };
     const cancel=()=>finish(null);
     signal?.addEventListener('abort',cancel,{once:true});
     // Even at zero remaining time, an already-ready register can win the
     // microtask turn. This timer grants no additional provider allowance.
     timer=setTimeout(()=>finish(null),Math.max(0,deadline-performance.now()));
     Promise.resolve().then(()=>signal?.aborted?null:offlinePlaces(query,context))
      .then(value=>finish(value),error=>finish(null,error));
     if(signal?.aborted)cancel();
    });
    if(signal?.aborted)return {status:'unavailable',choices:[]};
    if(Array.isArray(choices)&&choices.length)return {status:'ready',choices,cacheable:false};
   }catch(_){/* the register is optional; Photon's own answer stands */}
  }
  return original;
 }
 async function acquire(query,context,ownerSignal,deadline,rememberFallback) {
  if(pending>=4)return {status:'busy',choices:[],retry_after_ms:1000};
  pending++;
  let started=false,released=false;
  const releaseCount=()=>{if(!released){released=true;pending--;}};
  const cancelQueued=()=>{if(!started)releaseCount();};
  ownerSignal.addEventListener('abort',cancelQueued,{once:true});
  if(ownerSignal.aborted)cancelQueued();
  const work=tail.catch(()=>{}).then(async()=>{
   started=true;let transport=null,response=null,fallback=null,awaiting=false;
   try {
    let canonical=[],saturated=false,major=null,requested=null;
    for(const language of [null,'en']) {
     if(ownerSignal.aborted || performance.now()>=deadline)return fallback||{status:'unavailable',choices:[]};
     // The second page answers a search already under way, so it goes at once;
     // the pause it skipped is added before the next search.
     const wait=language?0:Math.max(0,lastStarted+minIntervalMs-performance.now());
     if(wait)await untilAbort(sleep(wait),ownerSignal);
     if(ownerSignal.aborted || performance.now()>=deadline)return fallback||{status:'unavailable',choices:[]};
     lastStarted=language?Math.max(lastStarted+minIntervalMs,performance.now()):performance.now();
     const url=new URL(endpoint);url.searchParams.set('q',requested?requested.name:query);url.searchParams.set('limit',String(PROVIDER_LIMIT));
     LAYERS.forEach(layer=>url.searchParams.append('layer',layer));
     // Never force the UI language on the canonical page (Göteborg != Gothenburg).
     if(language)url.searchParams.set('lang',language);
     if(context.near){url.searchParams.set('lat',String(context.near.lat));url.searchParams.set('lon',String(context.near.lng));url.searchParams.set('zoom','12');}
     awaiting=true;
     transport=Promise.resolve().then(()=>fetcher(url.toString(),{
      headers:{'User-Agent':'Parranda/1.0 (+https://github.com/fritjofherrstrom-png/parranda)'},signal:ownerSignal,
     }));
     response=await untilAbort(transport,ownerSignal);
     if(response.status===429)return fallback||{status:'busy',choices:[],retry_after_ms:1000};
     if(!response.ok){awaiting=false;if(response.status>=500)providerFailed();return fallback||{status:'unavailable',choices:[]};}
     const data=await untilAbort(response.json(),ownerSignal);
     awaiting=false;
     if(!Array.isArray(data?.features)){providerFailed();return fallback||{status:'unavailable',choices:[]};}
     providerAnswered();
     if(ownerSignal.aborted || performance.now()>=deadline)return fallback||{status:'unavailable',choices:[]};
     const seen=new Set();const choices=[];
     for(const feature of data.features.slice(0,30)) {
      const choice=mapFeature(feature,context.language);if(!choice||seen.has(choice.candidate.osm_ref))continue;
      seen.add(choice.candidate.osm_ref);choices.push(choice);
     }
     if(language)return {status:'ready',choices:rankChoices(augmentCanonical(canonical,choices,query,saturated,offlinePlaces?.populationFor,requested),query,offlinePlaces?.populationFor,major)};
     canonical=choices;
     try{major=offlinePlaces?.exactMajor?.(query)||null;}catch{}
     // The page lacks the city this name means: spend the second page on it,
     // unless the name is only borrowed and an established place owns it.
     if(major&&fold(major.name)!==fold(query)&&!choices.some(major.matches)&&
      !(major.alternate&&choices.some(choice=>choice.established&&matchTier(choice.title,query)===0)))requested=major;
     saturated=data.features.length>=PROVIDER_LIMIT;
     if(requested||needsEnglishNames(choices,query,saturated)) {
      // Without matching names the native city may appear fuzzy. Keep Photon
      // order instead of hiding it behind five exact-name smaller places,
      // unless the register already knows which of these rows is meant.
      fallback={status:'ready',cacheable:false,choices:major&&choices.some(major.matches)
       ? rankChoices(choices,query,offlinePlaces.populationFor,major) : choices.slice(0,VISIBLE_LIMIT)};
      rememberFallback(fallback);
     } else return {status:'ready',choices:rankChoices(choices,query,offlinePlaces?.populationFor,major)};
    }
   }catch(_){
    // A transport that failed or outlived the deadline is a provider failure;
    // a reader who moved on is not.
    if(awaiting&&(!ownerSignal.aborted||ownerSignal.reason==='suggestions_deadline'))providerFailed();
    return !ownerSignal.aborted&&fallback?fallback:{status:'unavailable',choices:[]};
   }finally{
    if(ownerSignal.aborted && response?.body){
     try{Promise.resolve(response.body.cancel()).catch(()=>{});}catch{}
    }
    // Settling the consumer must not create an extra native provider slot.
    // A transport ignoring abort retains this serial slot until it settles.
    if(transport)await transport.catch(()=>{});
    ownerSignal.removeEventListener('abort',cancelQueued);releaseCount();
   }
  });
  tail=work.then(()=>{},()=>{});return work;
 }
 return async function suggestions(raw,options={}) {
  const result=await fromMap(raw,options);
  // Without the map an area's own full name can still be answered.
  if(result.status!=='ready'&&(result.status!=='unavailable'||options.signal?.aborted))return result;
  const query=typeof raw==='string'?raw.trim().replace(/\s+/g,' '):'';
  if(!isPlaceSearchQueryEligible(query))return result;
  const areas=areasNamed(query,options);
  if(!areas.length||result.status!=='ready'&&!areas[0].exact)return result;
  return {...result,status:'ready',choices:withAreas(result.choices,query,areas)};
 };
 async function fromMap(raw,{language,near,signal,explicit=false}={}) {
  const callerDeadline=performance.now()+budgetMs;
  if(signal?.aborted)return {status:'unavailable',choices:[]};
  const query=typeof raw==='string'?raw.trim().replace(/\s+/g,' '):'';
  if(!isPlaceSearchQueryEligible(query))return {status:'ready',choices:[]};
  const context={language:/^[a-z]{2}$/.test(language||'')?language:null,near:near&&isValidCoordinate(near.lat,near.lng)?{lat:Math.round(near.lat*100)/100,lng:Math.round(near.lng*100)/100}:null};
  const populationReady=typeof offlinePlaces?.populationReady==='function'?offlinePlaces.populationReady():true;
  const key=createHash('sha256').update(JSON.stringify([endpoint,query.toLowerCase(),context,populationReady])).digest('hex');
  let job=jobs.get(key);
  if(!job){
   const cached=cache.peek(key);
   if(cached)return cached;
   // A reader's own retry asks the provider even while the circuit rests.
   const state=explicit===true?'closed':circuit();
   const closed={status:'unavailable',choices:[],retryable:false};
   if(state==='open')return degraded(key,query,context,closed,callerDeadline,signal);
   if(state==='probe')probing=true;
   const controller=new AbortController();
   const deadline=callerDeadline;
   const timer=setTimeout(()=>controller.abort('suggestions_deadline'),Math.max(0,deadline-performance.now()));
   // A slow provider is the first sign of an outage: have the register ready.
   const warmer=typeof offlinePlaces?.warm==='function'?setTimeout(()=>offlinePlaces.warm(),Math.min(WARM_AFTER_MS,budgetMs/2)):null;
   job={controller,owners:new Set(),done:false,promise:null,fallback:null};
   jobs.set(key,job);
   const currentJob=job;
   const produced=cache.get(key,()=>acquire(query,context,controller.signal,deadline,value=>{currentJob.fallback=value;}),{
    shouldStore:value=>value.status==='ready' && value.cacheable!==false && performance.now()<deadline,signal:controller.signal,
   });
   job.promise=untilAbort(produced,controller.signal)
   .then(value=>{job.done=true;return value;},()=>{
    job.done=true;
    // Only our deadline may retain a completed page. Explicitly abandoned
    // owners still settle unavailable and never populate the ready cache.
    return controller.signal.reason==='suggestions_deadline'&&job.fallback?job.fallback:{status:'unavailable',choices:[]};
   }).finally(()=>{
    clearTimeout(timer);clearTimeout(warmer);
    if(state==='probe')probing=false;
    if(jobs.get(key)===job)jobs.delete(key);
   });
   job.promise.then(value=>remember(key,value));
   // The probe has no reader waiting on it; it only decides the circuit.
   if(state==='probe')return degraded(key,query,context,closed,callerDeadline,signal);
  }
  const result=await new Promise(resolve=>{
   const owner={};let settled=false;
   const finish=value=>{
    if(settled)return;settled=true;
    signal?.removeEventListener('abort',cancel);job.owners.delete(owner);resolve(value);
   };
   const cancel=()=>{
    finish({status:'unavailable',choices:[]});
    if(!job.done && job.owners.size===0){
     if(jobs.get(key)===job)jobs.delete(key);
     job.controller.abort();
    }
   };
   job.owners.add(owner);signal?.addEventListener('abort',cancel,{once:true});
   if(signal?.aborted)cancel();
   job.promise.then(finish);
  });
  if(result.status!=='unavailable'||signal?.aborted)return result;
  return degraded(key,query,context,circuit()==='open'?{...result,retryable:false}:result,callerDeadline,signal);
 }
}
function resolveDefaultPlaceSuggestions(env=process.env) {
 if(['disabled','0','false'].includes(String(env.PARRANDA_PLACE_SUGGESTIONS||'').toLowerCase()))return null;
 const offlinePlaces=createLazyGazetteer(defaultGazetteerFile(env));
 // Read now: a search never waits for the register, so a lazy first read would
 // leave the first visitor after every restart without it.
 offlinePlaces?.warm();
 return createPlaceSuggestions({endpoint:env.PARRANDA_PLACE_SUGGESTIONS_ENDPOINT||DEFAULT_ENDPOINT,offlinePlaces});
}
module.exports={createPlaceSuggestions,resolveDefaultPlaceSuggestions,mapFeature,matchTier};
