/* Till defaults (Danilo, 30 Dec 2026): /menuItems/{key}/tillDefaults = {size, options:{groupId:label}} pre-ticks the POS item
   window. Till only: the website never reads it. A group left out means the cashier must choose. Only free, single choices
   qualify, and a default that no longer matches the menu is ignored, so the till simply asks again. */
var tillAsk={};
function tillSizes(it){return it.labelS&&it.labelL&&it.priceL?{S:it.labelS,L:it.labelL}:(it.priceM&&it.priceL?{S:'Small',M:'Medium',L:'Large'}:{});}
function tillGroups(it){return ((A().getItemOptionGroups&&A().getItemOptionGroups(it))||[]).filter(function(g){return g.type!=='multi'&&g.required!==false;});}
function tillFree(g,label){return !!label&&(g.choices||[]).some(function(c){return c&&c.label===label&&!Number(c.price);});}
function tillDefaultsFrom(it,raw){
  var out={},opts={},saved=(raw&&raw.options)||{};
  if(raw&&tillSizes(it)[raw.size])out.size=raw.size;
  tillGroups(it).forEach(function(g){if(tillFree(g,saved[g.id]))opts[g.id]=saved[g.id];});
  if(Object.keys(opts).length)out.options=opts;
  return Object.keys(out).length?out:null;
}
/* Opening an item previews its saved default. With none saved yet, a real Hot/Iced choice starts on "Always ask". */
function tillOpen(item,sel){
  var raw=item.tillDefaults,d=tillDefaultsFrom(item,raw)||{},opts=d.options||{};
  tillAsk={size:!!raw&&!d.size};if(d.size)recSize=d.size;
  tillGroups(item).forEach(function(g){tillAsk[g.id]=raw?!opts[g.id]:/^temperature$/i.test(g.name||'')&&(g.choices||[]).length>1;if(opts[g.id])sel[g.id]=opts[g.id];});
}
/* The set-up panel loads only on the Recipes screen, so the till never carries it. */
function drawTillDefaults(item){
  import('./till-defaults.mjs?v=815').then(function(m){m.drawTillDefaults(item,{A:A,esc:esc,sizes:tillSizes,groups:tillGroups,free:tillFree,from:tillDefaultsFrom,ask:tillAsk,size:recSize||'M'});}).catch(function(){var box=document.getElementById('tillDefaults');if(box)box.textContent='Till default panel did not load. Reopen this recipe to retry.';});
}
/* Runs when the till opens an item. Goes through toggleOpt, so price and cart behave exactly as if the cashier had tapped. */
function applyTillDefaults(item){
  try{
    var d=tillDefaultsFrom(item,item.tillDefaults);if(!d)return;
    document.querySelectorAll('#pzItemBody .pz-opt').forEach(function(o){
      var size=o.getAttribute('data-size'),price=Number(o.getAttribute('data-price'))||0;
      if(size?!(size===d.size&&price>0):!(price===0&&d.options&&d.options[o.getAttribute('data-g')]===o.getAttribute('data-label')))return;
      toggleOpt(o);o.firstChild.insertAdjacentHTML('beforeend',' <small>· default</small>');
    });
  }catch(e){console.warn('till defaults skipped',e);}
}
