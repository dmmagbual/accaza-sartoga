'use strict';
const {HttpsError} = require('firebase-functions/v2/https');
function activePath(shiftId) {
  const match = /^SH-(R[0-9a-f]{12})-/.exec(shiftId);
  return match ? '/posEventActive/' + match[1] : '/posActiveShift';
}
function check(ok, message) {
  if (!ok) throw new HttpsError('invalid-argument', message);
}
function key(value) {
  check(typeof value==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(value) && !Object.hasOwn(Object.prototype,value),'Invalid event key.');
  return value;
}
function amount(n) {
  check(typeof n==='number' && Number.isFinite(n) && n>=0 && n<=1000000 && Math.round(n*100)/100===n,'Enter a valid amount with at most two decimals.');
  return n;
}
function map(input) {
  const entries=Object.entries(input||{});
  check(entries.length<=300,'Too many selections.');
  return Object.fromEntries(entries.map(([id,v])=>{
    check(v===true,'Invalid selection.');
    return [key(id),v];
  }));
}
// Custom prices are kept per size. A single number (events created before 16 Dec 2026) covers every size.
function customPrices(input) {
  const entries=Object.entries(input||{});
  check(entries.length<=300,'Too many custom prices.');
  return Object.fromEntries(entries.map(([id,v])=>{
    if(typeof v==='number'){check(amount(v)>0,'Invalid custom price.');return [key(id),v];}
    const sizes=Object.entries(v||{});
    check(sizes.length>0&&sizes.every(([size,n])=>['S','M','L'].includes(size)&&amount(n)>0),'Invalid custom price.');
    return [key(id),Object.fromEntries(sizes)];
  }));
}
function label(s) {
  check(typeof s==='string' && s.trim() && s.length<=80,'Enter a name or venue up to 80 characters.');
  return s.trim();
}
function register(data,actor,now) {
  const {start,end,pricing={}}=data;
  for(const day of [start,end])check(/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day,'Invalid event date.');
  check(start<=end,'Check event dates.');
  const {mode}=pricing;
  check(['standard','fixed','percent','custom'].includes(mode),'Invalid pricing mode.');
  const staffIds=map(data.staffIds);
  check(Object.keys(staffIds).length,'Assign a cashier.');
  return {eventId:key(data.eventId),eventName:label(data.eventName),venue:label(data.venue),registerName:label(data.registerName),
    start,end,staffIds,pricing:{mode,amount:['fixed','percent'].includes(mode)?amount(pricing.amount):0,prices:mode==='custom'?customPrices(pricing.prices):{}},
    unavailable:map(data.unavailable),status:'active',createdBy:actor.uid,createdAt:now};
}
function stamp(order,shift) {
  for(const field of ['eventId','eventName','registerId','registerName','venue','eventPriceRule']){
    delete order[field];
    if(shift && shift.registerId && shift[field]!=null)order[field]=shift[field];
  }
}
function price(base,key,rule,size='S'){
  if(rule.mode==='custom'){
    const own=rule.prices?.[key];
    return (own&&typeof own==='object'?own[size]:own)||base;
  }
  // Whole pesos, so a percentage never asks the booth for centavo change.
  if(rule.mode==='percent')return Math.round(Math.round(base*100)*(10000+Math.round(rule.amount*100))/1000000);
  return rule.mode==='fixed'?Math.round((base+rule.amount)*100)/100:base;
}
function validateLines(shift,lines){
  const menu=JSON.parse(shift.eventMenu);
  for(const line of lines){
    const item=menu[line.itemKey],unit=item?.prices?.[line.size||'S'];
    check(Number.isFinite(unit)&&Number.isInteger(line.qty)&&line.qty>0,'Choose a valid event product and size.');
    let cents=Math.round(unit*100);
    for(const label of line.optLabels||[]){
      check(Number.isFinite(item.extras[label]),'Unknown event add-on.');
      cents+=Math.round(item.extras[label]*100);
    }
    check(cents===Math.round(line.unitTotal*100),'This price does not match the event shift.');
  }
}
// The customer has already paid when a sale reaches the server, so a price or add-on that differs
// from the opening menu is reported for review and never refused (owner rule, 3 Nov 2026).
function lineIssues(shift,lines){
  if(!shift||!shift.eventMenu)return [];
  const issues=[];
  for(const line of lines){
    if(line.pkg)continue;
    try{validateLines(shift,[line]);}
    catch(error){issues.push(String(line.name||'Item').slice(0,80)+': '+error.message);}
  }
  return issues.slice(0,10);
}
// A closed shift keeps only the total in payOuts; its rows live in the Z report.
function releasedCents(shift){
  const rows=[shift?.payOuts,shift?.zReport?.payOutEntries,shift?.provisionalZReport?.payOutEntries].find(v=>v&&typeof v==='object')||[];
  return Object.values(rows).reduce((sum,p)=>sum+(p?.eventShiftId?Math.round((Number(p.amount)||0)*100):0),0);
}
// Café cash moved to a booth stays in account 1000, so no journal records it. These are the centavos
// each shift gained or gave: the booth's opening float, less floats the café drawer released.
function cashTransferCents(shift){
  const received=shift?.registerId&&shift.floatSource==='cash'?Math.round((Number(shift.openingFloat)||0)*100):0;
  return received-releasedCents(shift);
}
module.exports={price,validateLines,lineIssues,releasedCents,cashTransferCents,activePath,register,stamp,map,key,check,amount};
