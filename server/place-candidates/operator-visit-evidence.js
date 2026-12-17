"use strict";

// Bounded corroboration of an existing source-owned website, not place
// discovery or a general crawler. Payloads cannot select URLs or supply facts.
const dns = require('node:dns/promises');
const {createHash}=require('node:crypto');
const { parse } = require('parse5');
const { createSourceCache } = require('./source-cache');
const { publicAddressesForUrl, pinnedHttpsFetch } = require('./simpleview-europe-place-detail-source');
const { normalizeOpeningHours } = require('./opening-hours');
const { parseSelectedPlaceHours, selectedPlaceHoursKey, selectedPlaceHoursSourceMatches } = require('./selected-place-hours');
const { parseSelectedPlaceHoursCalendar, selectedPlaceHtmlHoursLink } = require('./selected-place-html-hours');
const { CALENDAR_CONTRACT, selectedHoursCalendarKey, normalizeSelectedHoursCalendar } = require('./opening-hours-calendar');
const { normalizeSchemaOrgOpeningHours } = require('./schema-org-opening-hours');
const { SITE_VISIT_CONTRACT, SITE_VISIT_MAX_AGE_MS, SITE_VISIT_TYPES, siteVisitIdentityKey, parseSiteVisitStatus, parseVisitLocationConflict, validSiteVisitStatus } = require('./site-visit-status');
const MAX_CANDIDATES = 4;
const MAX_BYTES = 512 * 1024;
const TOTAL_MS = 6000;
const EXCLUDED_HOSTS = /(^|\.)(facebook|instagram|google|tripadvisor|yelp|tiktok)\./i;
const fold = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');

function selectedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
// Parser semantics changed: persisted pre-season calendars must not be reused.
// This revision affects only HTML interpretation, not weekly JSON-LD or supply.
const HTML_HOURS_REVISION = 'html-hours-month-seasons-v2';
function htmlHoursKey(record) {
  return createHash('sha256').update(JSON.stringify([CALENDAR_CONTRACT, HTML_HOURS_REVISION, selectedHoursCalendarKey(record)])).digest('hex');
}

function sourceUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port || url.search || EXCLUDED_HOSTS.test(url.hostname)) return null;
    url.protocol = 'https:'; url.hash = '';
    return url.toString();
  } catch { return null; }
}
function attr(node, name) { return node.attrs?.find(a => a.name === name)?.value || ''; }
function visible(node) {
  return !['script', 'style', 'nav', 'header', 'footer', 'form', 'noscript', 'template'].includes(node.tagName) &&
    !node.attrs?.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'));
}
function text(node) {
  if (!visible(node)) return '';
  if (node.nodeName === '#text') return node.value || '';
  return (node.childNodes || []).map(text).join(' ').replace(/\s+/g, ' ').trim();
}
function walk(node, fn) { fn(node); for (const child of node.childNodes || []) walk(child, fn); }

const DAYS = { mandag:'Mo', tisdag:'Tu', onsdag:'We', torsdag:'Th', fredag:'Fr', lordag:'Sa', sondag:'Su', monday:'Mo', tuesday:'Tu', wednesday:'We', thursday:'Th', friday:'Fr', saturday:'Sa', sunday:'Su' };
const DAY = Object.keys(DAYS).join('|');
function parseHours(value) {
  const normalized = String(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const pattern = new RegExp(`\\b(${DAY})(?:\\s*[-–—]\\s*(${DAY}))?\\s*:?\\s*(\\d{1,2})(?:[.:](\\d{2}))?\\s*[-–—]\\s*(\\d{1,2})(?:[.:](\\d{2}))?`, 'g');
  const parts = []; const covered=new Set(); const order=['Mo','Tu','We','Th','Fr','Sa','Su']; let m;
  if (/appointment|tidsbokning|efter överenskommelse/i.test(value)) return null;
  while ((m = pattern.exec(normalized))) {
    const open = Number(m[3])*60+Number(m[4]||0), close = Number(m[5])*60+Number(m[6]||0);
    if (open >= close || open >= 1440 || close > 1440 || Number(m[4]||0)>59 || Number(m[6]||0)>59) return null;
    const clock = minutes => `${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
    let day=order.indexOf(DAYS[m[1]]), end=order.indexOf(DAYS[m[2]||m[1]]);
    for(let n=0;n<7;n++,day=(day+1)%7){if(covered.has(day))return null;covered.add(day);if(day===end)break}
    parts.push(`${DAYS[m[1]]}${m[2] ? '-'+DAYS[m[2]] : ''} ${clock(open)}-${clock(close)}`);
  }
  // Ambiguous duplicate day assertions must not get collapsed into one fact.
  if (parts.length === 0 || parts.length > 7 || new Set(parts.map(p=>p.split(' ')[0])).size !== parts.length) return null;
  return parts.join('; ');
}
function identityNames(html) {
  const result=[];
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const root=JSON.parse(match[1]); const queue=[root];let count=0;
      while(queue.length && count++<100) {
        const v=queue.shift();if(!v||typeof v!=='object')continue;
        if (['WebSite','Organization','LocalBusiness'].includes(v['@type']) && typeof v.name==='string') result.push(v.name);
        if(Array.isArray(v['@graph']))queue.push(...v['@graph']);
      }
    } catch {}
  }
  return result;
}
// Negative evidence only: a complete, unambiguous weekly statement at the
// operator's sole mapped branch can disprove a visit on an explicitly closed
// weekday. It cannot corroborate existence, coordinates, or an open window.
function closedWeekdayEvidence(main, record, exactIdentity, url) {
  if (!exactIdentity || !main) return null;
  const branchLinks=[];
  walk(main,n=>{
    if(n.tagName!=='a')return;
    try {
      const link=new URL(attr(n,'href'));
      if(link.protocol==='https:' && /^(maps\.)?google\.[a-z.]+$/i.test(link.hostname) && link.searchParams.get('daddr'))branchLinks.push(link.searchParams.get('daddr'));
    } catch {}
  });
  const addressWords=value=>String(value).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,' ').replace(/\s+/g,' ').trim();
  const addresses=[...new Set(branchLinks.map(addressWords))];
  if(addresses.length!==1)return null;
  if(record.source_address?.street && record.source_address?.house_number && !(addresses[0]+' ').startsWith(addressWords(record.source_address.street+' '+record.source_address.house_number)+' '))return null;
  const schedules=[];
  walk(main,n=>{
    if(n.tagName!=='p' || !visible(n))return;
    const value=text(n).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
    if(/appointment|tidsbokning|overenskommelse/.test(value))return;
    const pattern=new RegExp(`\\b(${DAY})\\s*[, :]*\\s*(closed|stangt|\\d{1,2}[.:]\\d{2}\\s*[-–—]\\s*\\d{1,2}[.:]\\d{2})(?=\\s|$)`,'g');
    const assertions=[...value.matchAll(pattern)];
    if(assertions.length!==7 || new Set(assertions.map(m=>DAYS[m[1]])).size!==7)return;
    let scope=n.parentNode;
    while(scope && scope!==main) {
      if(['div','section','article','li'].includes(scope.tagName) && text(scope).length<4000) {
        let ownsBranch=false;walk(scope,child=>{if(child.tagName==='a' && branchLinks.some(address=>{try{return new URL(attr(child,'href')).searchParams.get('daddr')===address}catch{return false}}))ownsBranch=true});
        if(ownsBranch)break;
      }
      scope=scope.parentNode;
    }
    if(!scope || scope===main)return;
    if(assertions.some(m=>!['closed','stangt'].includes(m[2])&&!parseHours(m[1]+' '+m[2])))return;
    const closed=assertions.filter(m=>['closed','stangt'].includes(m[2])).map(m=>DAYS[m[1]]);
    if(closed.length)schedules.push(closed);
  });
  if(schedules.length!==1)return null;
  return {status:'closed_weekdays',source_url:url,closed_weekdays:schedules[0],visit_function:'shopping_schedule',scope:'sole_operator_branch'};
}
function operatorClosureForWindow(candidate, {weekday}={}) {
  const fact=candidate?.operator_visit_evidence;
  if(fact?.status!=='closed_weekdays' || !Number.isInteger(weekday) || weekday<0 || weekday>6 || !fact.closed_weekdays?.includes(['Su','Mo','Tu','We','Th','Fr','Sa'][weekday]))return null;
  return {status:'closed_for_window',eligible:false,reason:'operator_closed_for_query_day',selected_day_hours:{status:'closed',all_day:false,windows:[]}};
}
function parseOperatorVisitEvidence(html, record, url) {
  if (SITE_VISIT_TYPES.has(record.type)) return parseSiteVisitStatus(html, record, url) || {status:'unresolved',source_url:url};
  const document=parse(String(html)); const units=[];walk(document,n=>{if(visible(n)&&n.tagName)units.push(n)});
  const descriptions=units.filter(n=>n.tagName==='meta' && ['description','og:description'].includes(attr(n,'name')||attr(n,'property'))).map(n=>attr(n,'content'));
  const categoryText=descriptions.join(' ');
  const sourceCategory=/\b(second[ -]?hand|vintage|reuse|resale|thrift|loppis)\b/i.test(categoryText)?'second_hand':/\b(antik(?:viteter)?|antiques)\b/i.test(categoryText)?'antiques':null;
  const operatorNames = [...identityNames(html), ...units.filter(n => n.tagName === 'meta' && attr(n, 'property') === 'og:site_name').map(n => attr(n, 'content'))];
  const genericNameWords = new Set(['second', 'hand', 'secondhand', 'vintage', 'reuse', 'resale', 'thrift', 'shop', 'store', 'butik', 'antik', 'antiques']);
  const brandWords = String(record.name || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3 && !genericNameWords.has(word));
  const operatorIdentity = brandWords.length > 0 && operatorNames.some(name => {
    const words = String(name).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/);
    return brandWords.every(brand => words.some(word => word === brand || (brand.length >= 6 && word.startsWith(brand))));
  });
  const address=record.source_address;
  if(address?.street && address?.house_number) {
    const words = value => String(value).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,' ').replace(/\s+/g,' ').trim();
    const wanted=words(address.street)+' '+words(address.house_number);
    const addressMatches = value => (' '+words(value)+' ').includes(' '+wanted+' ');
    const containers=new Set(['div','section','article','li']);
    const leafUnit=node=>containers.has(node.tagName) && !(node.childNodes||[]).some(child=>{
      let nested=false;walk(child,n=>{if(containers.has(n.tagName))nested=true});return nested;
    });
    const candidates=units.filter(leafUnit).map(n=>({n,t:text(n)})).filter(({t})=>t.length<4000 && addressMatches(t)).sort((a,b)=>a.t.length-b.t.length);
    for(const {t} of candidates) {
      const hours=parseHours(t);
      if(!hours || !sourceCategory || !operatorIdentity || !/\b(butiken|butik|store|shop)\b/i.test(t))continue;
      // One card's assertions only. Never borrow another branch's address or
      // opening hours from the enclosing store list.
      if((t.match(/(?:öppettider|opening hours)/gi)||[]).length!==1)continue;
      return {status:'confirmed_storefront',source_url:url,address:{...address},opening_hours:hours,visit_function:'shopping',source_category:sourceCategory};
    }
  }
  const main=units.find(n=>n.tagName==='main') || units.find(n=>n.tagName==='body');
  const content=text(main || document);
  const exactIdentity=identityNames(html).some(name=>fold(name)===fold(record.name));
  const closure=closedWeekdayEvidence(main,record,operatorNames.some(name=>fold(name)===fold(record.name)),url);
  if(closure)return closure;
  // Closed purpose vocabulary. Valuation/intake at an auction office is not
  // an antique-shopping visit, even when the business itself remains active.
  const valuation=/\b(värdering|valuation)\b/i.test(content), intake=/\b(inlämning|intake)\b/i.test(content);
  const office=/\b(kontor|office)\b|inför försäljning/i.test(content);
  const shopping=/\b(butik|butiken|shop|store|shopping)\b/i.test(content);
  if(exactIdentity && valuation && intake && office && !shopping) {
    const addresses=[];
    for (const node of units) {
      if (!/^h[1-6]$/.test(node.tagName) || !/^(adress|address)$/i.test(text(node))) continue;
      const siblings=node.parentNode?.childNodes||[];
      const next=siblings.slice(siblings.indexOf(node)+1).find(n=>n.tagName);
      const match=text(next||{}).match(/^([\p{L} .-]{3,80}?)\s+(\d{1,4}[a-z]?)(?=\s|,|$)/iu);
      if(match)addresses.push({street:match[1].trim(),house_number:match[2]});
    }
    const schedules=[];
    for(const node of units){
      if(!/^h[1-6]$/.test(node.tagName)||!/^(öppet|öppettider|opening hours)$/i.test(text(node)))continue;
      const siblings=node.parentNode?.childNodes||[];
      const next=siblings.slice(siblings.indexOf(node)+1).find(n=>n.tagName);
      const hours=parseHours(text(next||{}));if(hours)schedules.push(hours);
    }
    return {status:'non_shopping_visit',source_url:url,visit_function:'valuation_intake',opening_hours:schedules.length===1?schedules[0]:null,current_address:addresses.length===1?addresses[0]:null};
  }
  return {status:'unresolved',source_url:url};
}
function contactLink(html, root) {
  const doc=parse(html);const links=[];
  walk(doc,n=>{
    if(n.tagName!=='a')return;
    const label=text(n); const href=attr(n,'href');let url;
    try{url=new URL(href,root)}catch{return}
    if(url.origin!==new URL(root).origin || url.search || url.hash || !/^(?:våra butiker|butiker|öppettider|kontakt|contact|store finder|our stores|stores|opening hours)$/i.test(label))return;
    links.push({url:url.toString(),rank:/butik|store/i.test(label)?0:/öppet|opening/i.test(label)?1:2});
  });
  return links.sort((a,b)=>a.rank-b.rank || a.url.localeCompare(b.url))[0]?.url || null;
}

function createOperatorVisitEnricher({
  env=process.env,fetcher=pinnedHttpsFetch,resolveHost=dns.lookup,now=()=>Date.now(),
  cache=createSourceCache({namespace:'operator-visit-evidence-v3',dir:env.PARRANDA_CACHE_DIR,ttlMs:6*60*60*1000,now}),
  hoursCache=createSourceCache({namespace:'selected-place-hours-v1',dir:env.PARRANDA_CACHE_DIR,ttlMs:6*60*60*1000,now}),
  maxMs=TOTAL_MS,
}={}) {
  const abortable=(work,signal)=>new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason || new Error('aborted'));
    if(signal.aborted)return abort();
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(work).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
  async function read(url, signal, deadline, outcomes, canonicalHop=false) {
    const remaining=deadline-now();if(remaining<=0 || signal?.aborted)return null;
    const controller=new AbortController();const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,Math.max(1,deadline-now()));const started=now();
    try {
      const addresses=await abortable(publicAddressesForUrl(url,url,resolveHost,Math.min(remaining,1500)),controller.signal);
      if(!addresses || deadline-now()<=0 || signal?.aborted)return null;
      const fetching=Promise.resolve(fetcher(url,{redirect:'manual',signal:controller.signal,validatedAddresses:addresses,headers:{'User-Agent':'Parranda/1.0 (bounded operator fact check)',Accept:'text/html'}}));
      fetching.then(response=>{if(controller.signal.aborted)Promise.resolve(response?.body?.cancel?.()).catch(()=>{});},()=>{});
      const response=await abortable(fetching,controller.signal);
      outcomes.push({url,status:response.status,elapsed_ms:now()-started});
      if([301,302,307,308].includes(response.status) && !canonicalHop) {
        let target;
        try{target=new URL(response.headers?.get?.('location'),url)}catch{}
        const original=new URL(url);
        await response.body?.cancel?.();
        // Only the operator's exact www/apex alias, same HTTPS path, no query,
        // credentials, port or second redirect. DNS is validated/pinned again.
        if(target && target.protocol==='https:' && !target.username && !target.password && !target.port && !target.search && !target.hash && target.pathname===original.pathname && target.hostname!==original.hostname && target.hostname.replace(/^www\./,'')===original.hostname.replace(/^www\./,''))return read(target.toString(),signal,deadline,outcomes,true);
        // A descriptor, never a shared HTML page. Only the cultural conflict
        // consumer may spend its sole hop on this permanent same-origin alias.
        if(target && [301,308].includes(response.status) && target.protocol==='https:' &&
          !/[?#]/.test(target.href) && !/^(?:https?:)?[/\\]{2,}[^/?#]*:\d+(?:[/?#]|$)/i.test((response.headers?.get?.('location') || '').trim()) &&
          !target.username && !target.password && !target.port && !target.search && !target.hash &&
          target.origin===original.origin && target.pathname!==original.pathname) {
          return {conflict_alias:target.href,edge:{from:url,to:target.href,status:response.status}};
        }
        return null;
      }
      if(response.status!==200 || (response.url&&response.url!==url) || !/^(text\/html|application\/xhtml\+xml)/i.test(response.headers?.get?.('content-type')||'')) {await response.body?.cancel?.();return null}
      const declared=Number(response.headers?.get?.('content-length'));if(declared>MAX_BYTES){await response.body?.cancel?.();return null;}
      const reader=response.body?.getReader?.();if(!reader)return null;
      let size=0;const chunks=[];
      try {for(;;){const {done,value}=await abortable(reader.read(),controller.signal);if(done)break;size+=value.length;if(size>MAX_BYTES){await reader.cancel();return null}chunks.push(Buffer.from(value));}}finally{if(controller.signal.aborted)Promise.resolve(reader.cancel()).catch(()=>{});reader.releaseLock()}
      if(controller.signal.aborted||now()>deadline)return null;
      return {html:Buffer.concat(chunks).toString('utf8'),url};
    } catch {outcomes.push({url,status:'unavailable',elapsed_ms:now()-started});return null;}
    finally {clearTimeout(timer);signal?.removeEventListener('abort',abort)}
  }
  const factKey=record=>createHash('sha256').update(JSON.stringify([
    sourceUrl(record.website),record.name,record.source_address||null,
    // Narrow migration: only newly supported cultural visit semantics change.
    // Retail, selected-hours and provider supply cache keys remain untouched.
    ...(SITE_VISIT_TYPES.has(record.type)?[SITE_VISIT_CONTRACT,record.type]:[]),
  ])).digest('hex');
  const newSession=()=>({deadline:null,identities:new Set(),hops:new Map(),targets:new Map(),facts:new Map(),selectedFacts:new Map(),pages:new Map(),outcomes:[]});
  const reserveHop=(record,url,session)=>{
    const key=selectedPlaceHoursKey(record),existing=session.hops.get(key);
    if(existing && existing!==url)return false;
    session.hops.set(key,url);return true;
  };
  const reserve=(record,session)=>{
    const key=selectedPlaceHoursKey(record);
    if(session.identities.has(key))return true;
    if(session.identities.size>=MAX_CANDIDATES)return false;
    session.identities.add(key);return true;
  };
  const deadlineFor=(session,context)=>{
    if(session.deadline===null)session.deadline=now()+maxMs;
    return Math.min(session.deadline,Number.isFinite(context.deadline)?context.deadline-5000:Infinity);
  };
  const pageFor=(session,url,context,deadline)=>{
    if(!session.pages.has(url))session.pages.set(url,read(url,context.signal,deadline,session.outcomes));
    return session.pages.get(url);
  };
  async function enrichOperatorVisits(records, context={}, session=newSession()) {
    if(!Array.isArray(records))return records;
    // A cultural site without a full physical binding cannot yield this fact;
    // do not spend selected-hours' shared budget on an impossible negative read.
    for(const record of records.filter(r=>(r.type==='vintage-shop'||siteVisitIdentityKey(r))&&sourceUrl(r.website))) {
      const key=factKey(record);
      if(!session.targets.has(key) && reserve(record,session))session.targets.set(key,record);
    }
    const targets=[...session.targets.values()];
    const deadline=targets.length?deadlineFor(session,context):now();
    const {facts,outcomes}=session;
    const page = url => pageFor(session,url,context,deadline);
    // Bounded two-wide acquisition; no unbounded request-time fan-out.
    let cursor=0;
    await Promise.all([0,1].map(async()=>{
      while(cursor<targets.length && now()<deadline && !context.signal?.aborted) {
        const record=targets[cursor++],url=sourceUrl(record.website);
        const key=factKey(record);
        if(facts.has(key))continue; // Includes failed/unresolved attempts in this request.
        const fact=await cache.get(key,async()=>{
          const initial=await page(url);if(!initial)return null;
          let fact;
          if(initial.conflict_alias) {
            if(!siteVisitIdentityKey(record) || !reserveHop(record,initial.conflict_alias,session))return null;
            // No pageFor here: alias HTML must never leak to selected-hours.
            // canonicalHop=true forbids ANY second redirect, including www.
            const next=await read(initial.conflict_alias,context.signal,deadline,outcomes,true);
            fact=next?.html ? parseVisitLocationConflict(next.html,record,next.url,initial.edge) : null;
            if(!fact)return null;
          } else fact=parseOperatorVisitEvidence(initial.html,record,initial.url);
          if(fact.status==='unresolved' && !initial.conflict_alias) {
            const link=contactLink(initial.html,initial.url);
            if(link&&link!==initial.url&&reserveHop(record,link,session)){const next=await page(link);if(next?.html)fact=parseOperatorVisitEvidence(next.html,record,next.url)}
          }
          const observed=now();
          return {...fact,observed_at:new Date(observed).toISOString(),
            ...(['ordinary_visit_unavailable','visit_location_conflict'].includes(fact.status)?{valid_until:new Date(observed+SITE_VISIT_MAX_AGE_MS).toISOString()}:{}),
          };
        },{signal:context.signal,shouldStore:v=>!!v && v.status!=='unresolved',
          validateCached:v=>!SITE_VISIT_TYPES.has(record.type)||validSiteVisitStatus(v,record,now()),
        }).catch(()=>null);
        facts.set(key,fact);
      }
    }));
    context.signal?.throwIfAborted();
    const output=records.map(record=>{
      const fact=facts.get(factKey(record)) || targets.map(other=>({record:other,fact:facts.get(factKey(other))}))
        .find(({record:other,fact:f})=>f?.status==='non_shopping_visit' && fold(other.name)===fold(record.name) &&
          sourceUrl(other.website)===sourceUrl(record.website))?.fact;
      if(!fact||fact.status==='unresolved')return record;
      if(['non_shopping_visit','closed_weekdays','ordinary_visit_unavailable','visit_location_conflict'].includes(fact.status))return {...record,operator_visit_evidence:fact};
      return {...record,opening_hours:fact.opening_hours,operator_visit_evidence:fact,
        sources:[...(record.sources||[]),{provider:'operator-website',family:'official',tier:'official',url:fact.source_url,observed_at:fact.observed_at}],
      };
    });
    for(const name of ['loader_status','loader_error'])if(records[name]!==undefined)Object.defineProperty(output,name,{value:records[name]});
    Object.defineProperty(output,'loader_metadata',{value:{...(records.loader_metadata||{}),operator_evidence:{
      attempted:targets.length,confirmed:[...facts.values()].filter(f=>f?.status==='confirmed_storefront').length,
      excluded:[...facts.values()].filter(f=>['non_shopping_visit','closed_weekdays','ordinary_visit_unavailable'].includes(f?.status)).length,
      location_conflicts:[...facts.values()].filter(f=>f?.status==='visit_location_conflict').length,
      outcomes, candidates:targets.map(t=>({id:t.id,status:facts.get(factKey(t))?.status||'not_observed'})),
    }}});
    return output;
  }
  async function enrichSelected(records,context={},session=newSession()) {
    if(!Array.isArray(records))return records;
    context.signal?.throwIfAborted();
    const ids=new Set(Array.isArray(context.selectedIds)?context.selectedIds:[]);
    const date=selectedDate(context.date);
    const targets=records.filter(record=>ids.has(record.id) && !normalizeOpeningHours(record.opening_hours) && sourceUrl(record.website));
    const validFact=(fact,key,record)=>!!fact && fact.valid_for_date===undefined && fact.contract===undefined && fact.identity_key===key &&
      normalizeSchemaOrgOpeningHours({openingHours:fact.opening_hours})===fact.opening_hours &&
      selectedPlaceHoursSourceMatches(record,fact.url) && sourceUrl(fact.url)===fact.url && Number.isFinite(Date.parse(fact.observed_at)) &&
      Date.parse(fact.observed_at)<=now() && now()-Date.parse(fact.observed_at)<6*60*60*1000;
    const calendarFact=(fact,record)=>date ? normalizeSelectedHoursCalendar(fact,{record,now:now()}) : null;
    const pending=[];
    for(const record of targets) {
      const key=date?htmlHoursKey(record):selectedPlaceHoursKey(record);
      if(session.selectedFacts.has(key))continue;
      const supplied=calendarFact(record.selected_hours_calendar,record);
      if(supplied){session.selectedFacts.set(key,supplied);continue;}
      const weekly=hoursCache.peek?.(selectedPlaceHoursKey(record));
      if(validFact(weekly,selectedPlaceHoursKey(record),record)){session.selectedFacts.set(key,weekly);continue;}
      const cached=date?hoursCache.peek?.(key):null;
      const validated=calendarFact(cached,record);
      if(validated){session.selectedFacts.set(key,validated);continue;}
      if(reserve(record,session))pending.push(record);
      else session.selectedFacts.set(key,null);
    }
    const deadline=pending.length?deadlineFor(session,context):now();
    let cursor=0;
    await Promise.all([0,1].map(async()=>{
      while(cursor<pending.length && now()<deadline && !context.signal?.aborted) {
        const record=pending[cursor++],key=date?htmlHoursKey(record):selectedPlaceHoursKey(record);
        if(session.selectedFacts.has(key))continue;
        // Acquisition belongs to this request's signal and shared visit budget.
        // Share only completed positive facts; another request must never inherit
        // a producer whose owning Planner can cancel it.
        const fact=await (async()=>{
          const page=await pageFor(session,sourceUrl(record.website),context,deadline);
          if(!page?.html || context.signal?.aborted || now()>=deadline)return null;
          const parsed=parseSelectedPlaceHours(page.html,record,page.url);
          if(parsed) {
            const weeklyKey=selectedPlaceHoursKey(record);
            const observed={...parsed,identity_key:weeklyKey,observed_at:new Date(now()).toISOString()};
            if(validFact(observed,weeklyKey,record) && now()<deadline && !context.signal?.aborted)hoursCache.set(weeklyKey,observed);
            return observed;
          }
          if(!date)return null;
          const link=selectedPlaceHtmlHoursLink(page.html,record,page.url);
          if(link && !reserveHop(record,link,session))return null;
          // The sole optional hop comes from the selected identity's actual
          // hours section. It consumes this request's original deadline and
          // public-DNS-pinned transport; no contact or secondary crawl follows.
          const factPage=link?await pageFor(session,link,context,deadline):page;
          if(!factPage?.html || context.signal?.aborted || now()>=deadline)return null;
          const html=parseSelectedPlaceHoursCalendar(factPage.html,record,{sourceUrl:factPage.url,
            ...(link?{entryHtml:page.html,entrySourceUrl:page.url}:{})});
          const observed=html?calendarFact({...html,contract:CALENDAR_CONTRACT,identity_key:selectedHoursCalendarKey(record),
            observed_at:new Date(now()).toISOString()},record):null;
          if(observed && now()<deadline && !context.signal?.aborted)hoursCache.set(key,observed);
          return observed;
        })().catch(()=>null);
        session.selectedFacts.set(key,fact);
      }
    }));
    context.signal?.throwIfAborted();
    const output=records.map(record=>{
      if(!ids.has(record.id) || normalizeOpeningHours(record.opening_hours))return record;
      const key=date?htmlHoursKey(record):selectedPlaceHoursKey(record);
      const fact=session.selectedFacts.get(key);
      if(validFact(fact,selectedPlaceHoursKey(record),record))return {...record,opening_hours:fact.opening_hours,
        opening_hours_source:{url:fact.url,observed_at:fact.observed_at}};
      const calendar=calendarFact(fact,record);
      return calendar?{...record,selected_hours_calendar:calendar}:
        Object.prototype.hasOwnProperty.call(record,'selected_hours_calendar') ? {...record,selected_hours_calendar:null}:record;
    });
    for(const name of ['loader_status','loader_error','loader_metadata'])if(records[name]!==undefined)Object.defineProperty(output,name,{value:records[name]});
    return output;
  }
  // Partial readiness and final composition share one bounded check: at most
  // four identities and the original six-second window, including failures.
  // Serialize overlapping snapshots so settlement cannot duplicate acquisition.
  enrichOperatorVisits.forRequest=()=>{
    const session=newSession();let tail=Promise.resolve();
    const enqueue=operation=>{
      const work=tail.then(operation);
      tail=work.catch(()=>{});
      return work;
    };
    const request=(records,context)=>enqueue(()=>enrichOperatorVisits(records,context,session));
    request.enrichSelected=(records,context)=>enqueue(()=>enrichSelected(records,context,session));
    return request;
  };
  enrichOperatorVisits.enrichSelected=(records,context)=>enrichSelected(records,context);
  return enrichOperatorVisits;
}
module.exports={createOperatorVisitEnricher,parseOperatorVisitEvidence,parseHours,contactLink,sourceUrl,operatorClosureForWindow};
