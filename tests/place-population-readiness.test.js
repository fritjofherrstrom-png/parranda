'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {createLazyGazetteer,buildGazetteer}=require('../server/place-candidates/place-gazetteer');
const {createPlaceSuggestions}=require('../server/place-candidates/place-suggestions');
const row=(id,lat,pop)=>[id,'Same','Same','',lat,13,'P','PPL','SE','','','','','',pop,'','','',''].join('\t');
const feature=(id,lat)=>({geometry:{type:'Point',coordinates:[13,lat]},properties:{name:'Same',countrycode:'SE',country:'Sweden',type:'city',osm_key:'place',osm_value:'city',osm_type:'N',osm_id:id}});
test('cold register cannot lock a namesake misranking into the cache after population becomes ready',async()=>{
 let release,calls=0,reads=0;
 const lazy=createLazyGazetteer('/fixture',{readFile:()=>{reads++;return new Promise(r=>{release=r;});}});
 const suggestions=createPlaceSuggestions({offlinePlaces:lazy,minIntervalMs:0,fetcher:async()=>{calls++;return {ok:true,json:async()=>({features:[feature(10,55),feature(20,56)]})};}});
 assert.equal((await suggestions('Same')).choices[0].candidate.osm_ref,'node/10');
 assert.equal((await suggestions('Same')).choices[0].candidate.osm_ref,'node/10');assert.equal(calls,1,'healthy cold answers remain cached while the file is pending');
 release(JSON.stringify(buildGazetteer({citiesTsv:[row(1,55,1000),row(2,56,900000)].join('\n')})));
 await new Promise(setImmediate);assert.equal(calls,1,'loading alone never starts a provider query');
 assert.equal((await suggestions('Same')).choices[0].candidate.osm_ref,'node/20','next actual search must use available population, not the cold cache');
 await suggestions('Same');assert.equal(calls,2,'warm cache is reused');assert.equal(reads,1);
});

test('the server reads the register before anyone searches, so the first search after a restart has it',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {resolveDefaultPlaceSuggestions}=require('../server/place-candidates/place-suggestions');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'parranda-register-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const file=path.join(directory,'register.json');fs.writeFileSync(file,'{}');
 const reads=[],readFile=fs.promises.readFile;
 fs.promises.readFile=(...args)=>{reads.push(args[0]);return readFile(...args);};
 t.after(()=>{fs.promises.readFile=readFile;});
 assert.equal(typeof resolveDefaultPlaceSuggestions({PARRANDA_PLACE_GAZETTEER:file}),'function');
 await new Promise(setImmediate);
 assert.deepEqual(reads,[file],'read once at start, without a search');
 assert.equal(typeof resolveDefaultPlaceSuggestions({}),'function','no register configured is still a working search');
});
