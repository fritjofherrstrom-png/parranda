'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createPlaceSuggestions}=require('../server/place-candidates/place-suggestions');
const recorded=require('./fixtures/photon-city-and-province-20270101.json');

const suggest=(pages,query)=>createPlaceSuggestions({minIntervalMs:0,fetcher:async url=>({ok:true,
 json:async()=>structuredClone(pages[new URL(url).searchParams.get('lang')||'native']||pages.native)})})(query,{language:'sv'});
const row=(name,type,id,properties={})=>({type:'Feature',geometry:{type:'Point',coordinates:[12,43]},
 properties:{name,type,osm_type:'R',osm_id:id,osm_key:'boundary',osm_value:'administrative',country:'Land',countrycode:'IT',...properties}});
const order=async rows=>(await suggest({native:{features:rows}},'Lunaria')).choices.map(choice=>Number(choice.candidate.osm_ref.split('/')[1]));

test('typing Ayutthaya offers the city first and its province next',async()=>{
 const {choices}=await suggest(recorded,'Ayutthaya');
 assert.deepEqual(choices.slice(0,2).map(choice=>[choice.title,choice.kind,choice.candidate.osm_ref]),[
  ['Phra Nakhon Si Ayutthaya','settlement','relation/10839539'],
  ['Phra Nakhon Si Ayutthaya Province','region','relation/1908806'],
 ]);
});

test('only the city a province is named after goes before it',async()=>{
 // None is marked as a major city, so nothing but this rule moves a row.
 const state=(name,extra)=>row(name,'state',1,extra),city=(name,extra)=>row(name,'city',2,extra);
 assert.deepEqual(await order([state('Lunaria'),city('Lunaria',{state:'Lunaria'})]),[2,1],'the same name');
 assert.deepEqual(await order([state('Lunaria Province'),city('Lunaria Pro',{state:'Lunaria Province'})]),[1,2],'part of a word is no name');
 assert.deepEqual(await order([state('Lunaria'),city('Lunaria',{state:'Another Province'})]),[1,2],'a city elsewhere');
 assert.deepEqual(await order([state('Lunaria'),city('Lunaria',{state:'Lunaria',countrycode:'FR'})]),[1,2],'another country');
 assert.deepEqual(await order([state('Lunaria'),row('Lunaria','district',2,{state:'Lunaria'})]),[1,2],'a quarter is not the city');
});
