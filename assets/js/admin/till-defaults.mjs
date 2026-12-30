// Till default set-up panel on the Recipes screen (30 Dec 2026). The rules and the pre-ticking itself live in
// src/admin/pos/29b-till-defaults.js, which passes them in as x; this file only edits /menuItems/{key}/tillDefaults.
function tillText(x,it,d){
  if(!d)return 'none, cashier chooses everything';
  var sizes=x.sizes(it),out=Object.keys(sizes).length?['Size: '+(sizes[d.size]||'ask')]:[];
  x.groups(it).forEach(function(g){out.push(g.name+': '+((d.options||{})[g.id]||'ask'));});
  return out.join(' · ');
}
export function tillDraft(x,item){
  var raw={options:{}},sel=window.__recCostSel||{};if(!x.ask.size)raw.size=x.size;
  x.groups(item).forEach(function(g){if(!x.ask[g.id])raw.options[g.id]=sel[g.id];});
  return x.from(item,raw);
}
/* Copy one item's default to another: groups both items have follow the source, anything else on the target is kept. */
export function tillCopy(x,from,to){
  var d=x.from(from,from.tillDefaults)||{},own=to.tillDefaults||{},raw={size:own.size,options:Object.assign({},own.options)};
  if(JSON.stringify(x.sizes(from))===JSON.stringify(x.sizes(to)))raw.size=d.size;
  x.groups(from).forEach(function(g){delete raw.options[g.id];if(d.options&&d.options[g.id])raw.options[g.id]=d.options[g.id];});
  return x.from(to,raw);
}
/* The action log lives in the Register module, which Recipes may not have loaded. A log failure never undoes a saved default. */
function tillLog(ref,detail){return Promise.resolve(window.__accazaLoadAdminModule('register')).then(function(){return window.__posLog('till-default',ref,detail);}).catch(function(e){console.warn('till default saved but not logged',e);});}
function tillWrite(x,updates,ref,detail,done){
  var a=x.A();a.update(a.ref(a.db),updates).then(function(){done();return tillLog(ref,detail);}).catch(function(e){done(e);alert('Default not saved: '+((e&&e.code)||e)+'. Only a manager or owner login can change menu items.');});
}
export function drawTillDefaults(item,x){
  var box=document.getElementById('tillDefaults');if(!box)return;
  item=Object.assign({key:item.key},x.A().menuItemsMap[item.key]);
  var sizes=x.sizes(item),groups=x.groups(item),sel=window.__recCostSel||{},live=x.from(item,item.tillDefaults);
  if(!groups.length&&!Object.keys(sizes).length){box.innerHTML='';return;}
  function row(id,name,label,free){return '<label style="display:inline-flex;gap:.3rem;align-items:center;margin:.35rem 1.1rem 0 0;font-size:.8rem"><input type="checkbox" data-tillask="'+x.esc(id)+'"'+(x.ask[id]?' checked':'')+'> Always ask '+x.esc(name)+(x.ask[id]?'':' <b>('+(free?x.esc(label):label?x.esc(label)+' is a paid choice, will ask':'nothing ticked, will ask')+')</b>')+'</label>';}
  box.innerHTML='<div style="border:1px solid var(--cd);border-radius:8px;padding:.6rem .7rem;margin:.2rem 0 .7rem"><b>Till default</b> <span class="pz-sub">Live now: '+x.esc(tillText(x,item,live))+'</span><div>'
    +(Object.keys(sizes).length?row('size','Size',sizes[x.size],!!sizes[x.size]):'')+groups.map(function(g){return row(g.id,g.name,sel[g.id],x.free(g,sel[g.id]));}).join('')
    +'</div><div style="margin-top:.55rem"><button class="pz-btn ok" data-tillsave>Save as default</button> '+(live?'<button class="pz-btn sec" data-tillcopy>Apply to category…</button>':'')+'</div><div data-tilllist></div></div>';
  box.querySelectorAll('[data-tillask]').forEach(function(c){c.onchange=function(){x.ask[c.getAttribute('data-tillask')]=c.checked;drawTillDefaults(item,x);};});
  box.querySelector('[data-tillsave]').onclick=function(){
    if(!x.A().menuItemsMap[item.key]){alert('This item was deleted, so no default was saved.');return;}
    var d=tillDraft(x,item),u={};this.disabled=true;u['menuItems/'+item.key+'/tillDefaults']=d;
    tillWrite(x,u,item.key,tillText(x,item,d),function(){if(box.isConnected)drawTillDefaults(item,x);});
  };
  if(live)box.querySelector('[data-tillcopy]').onclick=function(){drawTillCopy(item,box,x);};
}
function drawTillCopy(item,box,x){
  var map=x.A().menuItemsMap,list=box.querySelector('[data-tilllist]');
  var rows=Object.keys(map).filter(function(k){return k!==item.key&&map[k]&&map[k].cat===item.cat;}).map(function(k){var to=Object.assign({key:k},map[k]);return {to:to,now:x.from(to,to.tillDefaults),next:tillCopy(x,item,to)};}).filter(function(r){return r.next&&tillText(x,r.to,r.next)!==tillText(x,r.to,r.now);});
  if(!rows.length){list.innerHTML='<p class="pz-sub">Every matching item in this category already has this default.</p>';return;}
  list.innerHTML='<p class="pz-sub">Tick the items to change. Items that already have their own default start unticked.</p>'+rows.map(function(r,i){return '<label style="display:block;font-size:.8rem;margin:.25rem 0"><input type="checkbox" data-tillitem="'+i+'"'+(r.now?'':' checked')+'> <b>'+x.esc(r.to.name)+'</b> · '+x.esc(tillText(x,r.to,r.next))+(r.now?' <span style="color:var(--tl)">(now '+x.esc(tillText(x,r.to,r.now))+')</span>':'')+'</label>';}).join('')+'<button class="pz-btn ok" data-tillapply>Apply to ticked items</button>';
  list.querySelector('[data-tillapply]').onclick=function(){
    var u={},names=[];list.querySelectorAll('[data-tillitem]:checked').forEach(function(c){var r=rows[Number(c.getAttribute('data-tillitem'))];if(!x.A().menuItemsMap[r.to.key])return;u['menuItems/'+r.to.key+'/tillDefaults']=r.next;names.push(r.to.name);});
    if(!names.length){alert('Tick at least one item.');return;}
    this.disabled=true;tillWrite(x,u,item.key,'copied to '+names.join(', '),function(){if(box.isConnected)drawTillDefaults(item,x);});
  };
}
