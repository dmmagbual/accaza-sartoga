#!/usr/bin/env node
/* Till defaults: which saved choices may pre-tick the POS item window, and how they copy across a category. */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {tillDraft,tillCopy} from '../assets/js/admin/till-defaults.mjs';
const groups={
  temp:{name:'Temperature',type:'single',required:true,choices:[{label:'Hot',price:0},{label:'Iced',price:0}]},
  sweet:{name:'Sweetness',type:'single',required:true,choices:[{label:'Less Sweet',price:0},{label:'Regular',price:0}]},
  milk:{name:'Choice of Milk',type:'single',required:true,choices:[{label:'Whole Milk',price:0},{label:'Oat',price:65}]},
  shot:{name:'Shot',type:'multi',required:false,choices:[{label:'Add 1 Shot',price:55},{label:'Free note',price:0}]}
};
const box={console,window:{},recSize:'M',A:()=>({getItemOptionGroups:it=>(it.options||[]).map(id=>({id,...groups[id]}))})};
vm.createContext(box);vm.runInContext(fs.readFileSync('src/admin/pos/29b-till-defaults.js','utf8'),box);globalThis.window=box.window;
const rules=()=>({A:box.A,sizes:box.tillSizes,groups:box.tillGroups,free:box.tillFree,from:box.tillDefaultsFrom,ask:box.tillAsk,size:box.recSize});
const plain=v=>JSON.parse(JSON.stringify(v));
const latte={key:'l',cat:'coffee',priceS:1,priceM:2,priceL:3,options:['temp','sweet','milk','shot']};
const from=(it,raw)=>plain(box.tillDefaultsFrom(it,raw));
assert.deepEqual(from(latte,{size:'M',options:{temp:'Hot',sweet:'Regular',milk:'Whole Milk'}}),{size:'M',options:{temp:'Hot',sweet:'Regular',milk:'Whole Milk'}});
assert.equal(from(latte,{size:'XL',options:{sweet:'Renamed',milk:'Oat',shot:'Free note',gone:'x'}}),null,'stale, paid and add-on choices never default');
for(const bad of [null,undefined,'x',7,[],{options:null},{options:'x'}])assert.equal(from(latte,bad),null);
assert.equal(from({key:'c',priceS:9},{size:'S'}),null,'a one-size item has no size default');
assert.equal(from({key:'b',priceS:9,priceL:10,labelS:'Slice',labelL:'Whole'},{size:'M'}),null);

const sel={temp:'Hot'};box.tillOpen(latte,sel);box.window.__recCostSel=sel;
assert.deepEqual(plain(box.tillAsk),{size:false,temp:true,sweet:false,milk:false},'temperature starts on Always ask');
sel.sweet='Regular';sel.milk='Oat';
assert.deepEqual(plain(tillDraft(rules(),latte)),{size:'M',options:{sweet:'Regular'}},'the automatic Hot preview tick and the paid milk are not saved');
box.tillOpen({...latte,options:['temp']},{});assert.equal(box.tillAsk.temp,true);
const again={temp:'Hot'};box.tillOpen({...latte,tillDefaults:{size:'S',options:{temp:'Iced'}}},again);
assert.equal(again.temp,'Iced');assert.equal(box.recSize,'S');assert.equal(box.tillAsk.temp,false);assert.equal(box.tillAsk.sweet,true,'a group left out of a saved default stays on ask');

const source={...latte,options:['temp','sweet'],tillDefaults:{size:'M',options:{sweet:'Regular'}}};
assert.deepEqual(plain(tillCopy(rules(),source,{...latte,tillDefaults:{size:'S',options:{temp:'Hot',milk:'Whole Milk'}}})),{size:'M',options:{sweet:'Regular',milk:'Whole Milk'}},'shared groups follow the source, others are kept');
assert.deepEqual(plain(tillCopy(rules(),source,{priceS:1,priceL:2,labelS:'A',labelL:'B',options:['sweet'],tillDefaults:{size:'L'}})),{size:'L',options:{sweet:'Regular'}},'a differently sized item keeps its own size');
assert.ok(!fs.readFileSync('assets/js/customer/core.mjs','utf8').includes('tillDefaults'),'the website must not pre-tick (owner decision 30 Dec 2026)');
console.log('PASS: till defaults accept only current, free, single choices and copy safely.');
