(function(){
'use strict';
// Events & registers screens. Loaded on demand (register-events.js), so the till never carries them.
// A separate file cannot see the register closure: the till shares what is needed in __accazaEventScope.
function A(){return window.__accaza;}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function peso(n){n=Number(n)||0;return '₱'+n.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});}
var till=window.__accazaEventScope,eventLabel=till.eventLabel,eventAssigned=till.eventAssigned,selectEventRegister=till.selectEventRegister,payVerifyIsManager=till.isManager;
function staffRows(){return till.staff();}
function eventMenuKeys(){
  var menu=A().menuItemsMap||{};
  return Object.keys(menu).filter(function(k){return menu[k]&&menu[k].name;}).sort(function(a,b){return menu[a].name.localeCompare(menu[b].name);});
}
function eventStockRows(unavailable){
  var menu=A().menuItemsMap||{};
  return eventMenuKeys().map(function(k){
    return '<label style="display:flex;justify-content:space-between;align-items:center;gap:1em;padding:.3em 0">'+esc(menu[k].name)+'<input type="checkbox" name="out" value="'+esc(k)+'" '+(unavailable[k]?'checked':'')+'></label>';
  }).join('');
}
// One box per size the product really has, with the café price shown as the starting point.
function eventSizes(item){
  if(item.labelS&&item.labelL&&item.priceL)return [['S',item.labelS],['L',item.labelL]];
  if(item.priceM&&item.priceL)return [['S','Small'],['M','Medium'],['L','Large']];
  return [['S','Price']];
}
function eventPriceRows(prices){
  var menu=A().menuItemsMap||{};
  return eventMenuKeys().map(function(k){
    var item=menu[k],own=prices[k];
    return '<div style="padding:.4em 0;border-top:1px solid #eee3d8"><b>'+esc(item.name)+'</b><div style="display:flex;gap:.5em;flex-wrap:wrap">'+eventSizes(item).map(function(size){
      var value=own&&typeof own==='object'?own[size[0]]:own;
      return '<label style="font-size:.8rem">'+esc(size[1])+'<input type="number" step="0.01" min="0.01" data-price="'+esc(k)+'" data-size="'+size[0]+'" value="'+(value||'')+'" placeholder="'+esc(item['price'+size[0]]||'')+'" style="width:6.5em"></label>';
    }).join('')+'</div></div>';
  }).join('');
}
function eventSetupForm(r,edit){
  var cfg=edit?r:{},pricing=cfg.pricing||{mode:'standard'};
  var staff=Object.keys(staffRows()).filter(function(k){return staffRows()[k].accountUid;}).map(function(k){
    return '<label style="display:block"><input type="checkbox" name="staff" value="'+esc(k)+'"'+(cfg.staffIds&&cfg.staffIds[k]?' checked':'')+'> '+esc(staffRows()[k].name)+'</label>';
  }).join('');
  var today=window.AccazaDate.key(),traded=!!cfg.lastShiftId;
  function text(name,label,value,max,more){return '<label>'+label+'<input type="text" name="'+name+'" value="'+esc(value||'')+'" maxlength="'+max+'" required '+(more||'')+(traded&&value?' readonly style="opacity:.6"':'')+'></label>';}
  return (traded?'<p>The names are fixed because this event has already traded. New prices start from the next shift.</p>':'')+
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:.75rem">'+
    (r&&!edit?'<strong>'+esc(r.eventName)+'<br>'+esc(r.start)+' – '+esc(r.end)+'</strong>':
    text('eventName','Event name',cfg.eventName,80)+text('venue','Venue',cfg.venue,80)+
    '<label>Start date<input name="start" type="date" value="'+esc(cfg.start||today)+'" required></label><label>End date<input name="end" type="date" value="'+esc(cfg.end||today)+'" required></label>')+
    text('registerName','Register name',cfg.registerName,60,'placeholder="Booth 01" ')+
    '<label>Menu pricing<select name="mode">'+[['standard','Standard café prices'],['fixed','Fixed increase (₱)'],['percent','Percentage increase, whole pesos (%)'],['custom','Custom prices per size']].map(function(m){return '<option value="'+m[0]+'"'+(pricing.mode===m[0]?' selected':'')+'>'+m[1]+'</option>';}).join('')+'</select></label>'+
    '<label hidden id="eventAmount">Increase<input name="amount" type="number" min=".01" step=".01" value="'+(pricing.amount||'')+'"></label></div>'+
    '<fieldset hidden id="eventPrices"><legend>Prices in pesos · leave blank for the café price shown</legend>'+(eventPriceRows(pricing.prices||{})||'Open POS to load the product menu.')+'</fieldset>'+
    '<fieldset><legend>Assigned staff</legend>'+(staff||'Link staff accounts in POS Settings first.')+'</fieldset>';
}
function eventRequest(form,r,edit){
  var values=new FormData(form),mode=values.get('mode'),prices={},staffIds={};
  values.getAll('staff').forEach(function(k){staffIds[k]=true;});
  if(!Object.keys(staffIds).length)throw new Error('Assign at least one cashier.');
  if(mode==='custom'){
    form.querySelectorAll('[data-price]').forEach(function(input){if(input.value)(prices[input.dataset.price]=prices[input.dataset.price]||{})[input.dataset.size]=Number(input.value);});
    if(!Object.keys(prices).length)throw new Error('Enter at least one custom price.');
  }
  var data={action:edit?'update':'create',registerName:values.get('registerName').trim(),staffIds:staffIds,
    pricing:{mode:mode,amount:Number(values.get('amount'))||0,prices:prices}},adding=r&&!edit;
  ['eventName','venue','start','end'].forEach(function(k){data[k]=adding?r[k]:values.get(k).trim();});
  if(adding)data.eventId=r.eventId;
  if(!edit){
    // Start from what the café has run out of; from then on the booth keeps its own list.
    var menu=A().menuItemsMap||{},available=window.__pos&&window.__pos.available;
    data.unavailable={};
    if(available)eventMenuKeys().forEach(function(k){if(!available(menu[k].name))data.unavailable[k]=true;});
  }
  if(data.end<data.start)throw new Error('Choose an end date on or after the start date.');
  return data;
}

function showEventRegisters(){
  var dialog=document.createElement('dialog'),manager=payVerifyIsManager();
  dialog.setAttribute('aria-labelledby','eventHeading');
  dialog.style.cssText='width:min(92vw,620px);max-height:88vh;overflow:auto;border:0;border-radius:14px;color:#38291f;padding:1.2rem;box-shadow:0 14px 64px #22170d55';
  document.body.appendChild(dialog);
  dialog.onclose=function(){dialog.remove();};
  function button(text,action,id){
    return '<button type="button" class="pz-btn sec" data-action="'+action+'" data-id="'+esc(id)+'">'+esc(text)+'</button>';
  }
  function list(){
    var regs=window.posEventRegisters;
    var html='<p>Choose a register for this device. Switching reloads the POS.</p>'+
      (window.posRegisterId?button('Use main café','switch',''):'<strong>Current register · Main café</strong>');
    Object.keys(regs).forEach(function(id){
      var r=regs[id],selected=id===window.posRegisterId,assigned=eventAssigned(r);
      if(!manager&&!assigned&&!selected)return;
      html+='<section style="border-top:1px solid #ddd1c5;margin-top:.85rem;padding:.85rem 0"><strong>'+esc(eventLabel(r))+'</strong>'+
        '<p>'+esc(r.venue)+' · '+esc(r.start)+' – '+esc(r.end)+'<br>Count cash or choose cashless when opening each shift.</p>'+
        '<div style="display:flex;gap:.4rem;flex-wrap:wrap;align-items:center">';
      if(manager)html+=button('Event results','results',r.eventId);
      if(selected)html+='<b>Selected</b>';
      if(r.status==='active'){
        if(!selected&&(assigned||manager))html+=button('Use register','switch',id);
        if(manager||assigned)html+=button('Sold out list','availability',id);
        if(manager)html+=button('Edit','edit',id)+button('Add register','create',id)+button('End selling','pending',id);
      }else html+='<span>Pending reconciliation</span>'+(manager?button('Reopen selling','reopen',id)+button('Complete register','complete',id):'');
      html+='</div></section>';
    });
    return html+(manager?'<p>'+button('Create event','create','')+button('Recent events','history','')+'</p>':'');
  }
  function page(action,id){
    var r=window.posEventRegisters[id],edit=action==='edit',setup=edit||action==='create',availability=action==='availability',editing=setup||availability;
    var title=edit?'Edit '+eventLabel(r):setup?(r?'Add register':'Create event'):availability?'Sold out at '+eventLabel(r):'Events & registers';
    var body=setup?eventSetupForm(r,edit):availability?'<p>Check what this booth has run out of. The café list is separate.</p>'+eventStockRows(r.unavailable||{}):list();
    dialog.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:.5rem"><h2 id="eventHeading" style="font-size:1.2rem">'+esc(title)+'</h2>'+button('Close','close','')+'</div>'+
      '<form>'+body+'<p role="alert" style="color:#97381d"></p>'+(editing?button('Back','back','')+' <button class="pz-btn ok" type="submit">'+(edit?'Save changes':setup?'Create register':'Save list')+'</button>':'')+'</form>';
    dialog.scrollTop=0;
    var form=dialog.querySelector('form'),error=form.querySelector('[role=alert]');
    if(setup){
      form.querySelectorAll('input:not([type=checkbox]):not([data-price]),select').forEach(function(el){el.style.cssText+=';display:block;max-width:100%;padding:.5rem;border-radius:6px;border:1px solid #b8aa9c;box-sizing:border-box';});
      var mode=form.elements.mode;
      mode.onchange=function(){
        form.querySelector('#eventAmount').hidden=!(mode.value==='fixed'||mode.value==='percent');
        form.elements.amount.disabled=form.querySelector('#eventAmount').hidden;
        form.elements.amount.required=!form.elements.amount.disabled;
        form.querySelector('#eventPrices').hidden=mode.value!=='custom';
        form.querySelector('#eventPrices').disabled=mode.value!=='custom';
      };
      mode.onchange();
    }
    async function run(task){
      if(dialog.inert)return;
      dialog.inert=true;
      try{await task();dialog.close();}
      catch(e){error.textContent=e.message||String(e);error.scrollIntoView({block:'nearest'});}
      finally{dialog.inert=false;}
    }
    dialog.onclick=async function(event){
      var b=event.target.closest('[data-action]');
      if(!b)return;
      var key=b.dataset.id,op=b.dataset.action;
      if(op==='results')return run(function(){return showEventResults(key);});
      if(op==='history'){
        try{
          var response=await A().managePosEvent({action:'history'}),seen={};
          var rows=Object.values((response.data||response).registers||{}).sort(function(a,b){return b.createdAt-a.createdAt;}).filter(function(row){if(seen[row.eventId])return false;seen[row.eventId]=true;return true;});
          form.innerHTML='<h3>Events from the 50 latest registers</h3>'+rows.map(function(row){return '<p>'+button(row.eventName+' · '+row.start,'results',row.eventId)+'</p>';}).join('')+button('Back','back','')+'<p role="alert"></p>';
          error=form.querySelector('[role=alert]');
        }catch(e){error.textContent=e.message;}
        return;
      }
      if(op==='close')return dialog.close();
      if(op==='switch')return run(function(){return selectEventRegister(key);});
      if(op==='complete'||op==='pending'||op==='reopen'){
        if(confirm((op==='complete'?'Complete reconciliation for ':op==='reopen'?'Allow new shifts again at ':'Stop new shifts at ')+eventLabel(window.posEventRegisters[key])+'?'))
          run(function(){return A().managePosEvent({action:op,registerId:key});});
        return;
      }
      page(op,key);
    };
    form.onsubmit=function(event){
      event.preventDefault();
      if(!editing||(setup&&!payVerifyIsManager()))return;
      run(function(){
        if(setup)return A().managePosEvent(Object.assign(eventRequest(form,r,edit),edit?{registerId:id}:{}));
        if(!form.querySelector('input[name=out]'))throw new Error('Open POS to load products first.');
        var unavailable={};
        new FormData(form).getAll('out').forEach(function(k){unavailable[k]=true;});
        return A().managePosEvent({action:'availability',registerId:id,unavailable:unavailable});
      });
    };
  }
  page();
  dialog.showModal();
}

var EVENT_FLOAT_SOURCES={cash:'from café cash',undeposited:'from Undeposited Collection',cashless:'cashless'};
async function showEventResults(eventId){
  const result=await A().managePosEvent({action:'results',eventId:eventId});
  var data=result.data||result,t=data.totals,dialog=document.createElement('dialog'),found={};
  dialog.setAttribute('aria-labelledby','eventResultHeading');
  dialog.style.cssText='width:min(94vw,720px);max-height:85vh;overflow:auto;border:none;border-radius:14px;padding:1.25rem;color:#392922';
  document.body.appendChild(dialog);
  dialog.onclose=function(){dialog.remove();};
  function line(label,amount,strong){return '<tr'+(strong?' style="font-weight:700;border-top:1px solid #ccb9a8"':'')+'><td style="padding:.25rem 0">'+label+'</td><td style="text-align:right">'+peso(amount)+'</td></tr>';}
  dialog.innerHTML='<form method="dialog"><button style="float:right" class="pz-btn sec">Close</button></form><h3 id="eventResultHeading">'+esc(data.eventName||'Event')+'</h3>'+
    '<p>'+esc([data.venue,data.start&&data.start+' – '+data.end,t.orders+' sales'].filter(Boolean).join(' · '))+'</p>'+
    '<table style="width:100%;border-collapse:collapse">'+line('Net sales',t.net)+line('Cost of items sold',-t.cost)+line('Event expenses',-t.expenses)+line('Cash over / short',t.variance)+line('Event profit',t.contribution,true)+'</table>'+
    (t.unresolved?'<p style="color:#97381d"><b>'+t.unresolved+' sale(s) still need posting or a cost, so the profit is not final.</b></p>':'')+
    '<h4 style="margin:1rem 0 .35rem">Shifts</h4>'+(data.shifts.map(function(s){return '<p><b>'+esc(s.reference||'Reference pending')+'</b> · '+esc(s.register)+' · '+esc(s.staff)+' · '+esc(s.status==='handover_pending'?'handover pending':s.status)+'<br><small>'+new Date(s.openAt).toLocaleString('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'})+' · opened with '+peso(s.openingFloat)+' '+(EVENT_FLOAT_SOURCES[s.floatSource]||'')+' · '+s.orders+' sales · '+peso(s.net)+(s.variance?' · over / short '+peso(s.variance):'')+'</small></p>';}).join('')||'<p>No shifts yet.</p>')+
    '<h4 style="margin:1rem 0 .35rem">Event expenses</h4>'+(data.expenses.map(function(e){return '<p>'+esc(e.reference)+' · '+esc(e.date)+' · '+peso(e.amount)+(e.amount!==e.posted?' of '+peso(e.posted):'')+' <button type="button" class="pz-btn sec" data-untag="'+esc(e.key)+'">Remove</button><br><small>'+esc(e.detail)+'</small></p>';}).join('')||'<p>None yet.</p>')+
    '<form id="eventCost" style="margin:.8rem 0;display:flex;gap:.5rem;align-items:end;flex-wrap:wrap"><label>Add an expense posted on<input type="date" name="date" required value="'+esc(data.start||window.AccazaDate.key())+'" style="display:block;padding:.45rem"></label><button class="pz-btn ok">Show expenses</button></form><div id="eventChoices" aria-live="polite"></div><p role="alert" style="color:#97381d"></p>';
  var alertLine=dialog.querySelector('[role=alert]'),choices=dialog.querySelector('#eventChoices');
  async function work(task){
    if(dialog.inert)return;
    dialog.inert=true;alertLine.textContent='';
    try{await task();}
    catch(e){alertLine.textContent=e.message||String(e);}
    finally{dialog.inert=false;}
  }
  function change(action,key,amount){
    return work(async function(){await A().managePosEvent(Object.assign({action:action,eventId:eventId,movementId:key},amount==null?{}:{amount:amount}));await showEventResults(eventId);dialog.close();});
  }
  dialog.querySelector('#eventCost').onsubmit=function(e){
    e.preventDefault();
    var date=this.elements.date.value;
    work(async function(){
      var reply=await A().managePosEvent({action:'expenses',eventId:eventId,date:date}),rows=(reply.data||reply).expenses;
      found={};rows.forEach(function(row){found[row.key]=row;});
      choices.innerHTML=rows.map(function(row){return '<p>'+esc(row.reference)+' · '+peso(row.amount)+' · <small>'+esc(row.detail)+'</small> '+(row.tagged?'<i>'+(row.tagged==='this'?'Already added':'Used by another event')+'</i>':'<input type="number" step="0.01" min="0.01" max="'+row.amount+'" value="'+row.amount+'" aria-label="Event share of '+esc(row.reference)+'" style="width:7em"> <button type="button" class="pz-btn ok" data-tag="'+esc(row.key)+'">Add</button>')+'</p>';}).join('')||'<p>No posted expenses on that date.</p>';
    });
  };
  dialog.addEventListener('click',function(event){
    var add=event.target.closest('[data-tag]'),remove=event.target.closest('[data-untag]');
    if(remove)change('untag',remove.dataset.untag);
    if(add){var key=add.dataset.tag,share=Number(add.parentNode.querySelector('input').value);change('tag',key,share===found[key].amount?null:share);}
  });
  dialog.showModal();
}
window.__accazaShowEventRegisters=showEventRegisters;
})();
