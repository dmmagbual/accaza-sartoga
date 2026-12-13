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
function map(input,prices=false) {
  const entries=Object.entries(input||{});
  check(entries.length<=160,'Too many selections.');
  return Object.fromEntries(entries.map(([id,v])=>{
    check(prices ? amount(v)>0 : v===true,'Invalid selection.');
    return [key(id),v];
  }));
}
function label(s) {
  check(typeof s==='string' && s.trim() && s.length<=80,'Enter a name or venue up to 80 characters.');
  return s.trim();
}
function register(data,actor,now) {
  const {start,end,floatSource,pricing={},openingFloat}=data;
  for(const day of [start,end])check(/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day,'Invalid event date.');
  check(start<=end && ['cash','undeposited'].includes(floatSource),'Check dates and float source.');
  const {mode}=pricing;
  check(['standard','fixed','percent','custom'].includes(mode),'Invalid pricing mode.');
  const staffIds=map(data.staffIds);
  check(Object.keys(staffIds).length,'Assign a cashier.');
  return {eventId:key(data.eventId),eventName:label(data.eventName),venue:label(data.venue),registerName:label(data.registerName),
    start,end,staffIds,pricing:{mode,amount:['fixed','percent'].includes(mode)?amount(pricing.amount):0,prices:mode==='custom'?map(pricing.prices,true):{}},
    unavailable:map(data.unavailable),floatSource,openingFloat:amount(openingFloat),status:'active',createdBy:actor.uid,createdAt:now};
}
function stamp(order,shift) {
  for(const field of ['eventId','eventName','registerId','registerName','venue','eventPriceRule']){
    delete order[field];
    if(shift && shift.registerId && shift[field]!=null)order[field]=shift[field];
  }
}
function price(base,key,rule){
  if(rule.mode==='custom')return rule.prices?.[key]||base;
  if(rule.mode==='percent')return Math.round(Math.round(base*100)*(10000+Math.round(rule.amount*100))/10000)/100;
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
module.exports={price,validateLines,activePath,register,stamp,map,key,check};
