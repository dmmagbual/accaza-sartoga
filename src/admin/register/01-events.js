// A register is bound to the page for its lifetime. A second tab must never
// silently redirect an in-progress drawer or an offline sale.
var eventDrawerReady=false;
window.posRegisterId='';
try{
  var savedRegister=window.localStorage.getItem('accazaEventRegister');
  if(/^R[0-9a-f]{12}$/.test(savedRegister||''))window.posRegisterId=savedRegister;
}catch(_){}
window.posRegisterPath=window.posRegisterId?'posEventActive/'+window.posRegisterId:'posActiveShift';
window.posEventRegisters={};

function eventUser(){return (window.__accazaAuthz||{}).uid||(A().currentUser||{}).uid;}
function eventAssigned(r){
  return Object.keys(r.staffIds||{}).some(function(id){return r.staffIds[id]&&staffList[id]&&eventUser()&&staffList[id].accountUid===eventUser();});
}
function eventLabel(r){return r.eventName+' · '+r.registerName;}
function showRegisterBars(){
  var id=window.posRegisterId,r=window.posEventRegisters[id]||activeShift;
  var label=!id?'Main café':r&&r.eventName?eventLabel(r):'Event register · '+id;
  ['opsRoot','posRoot'].forEach(function(target){
    var root=document.getElementById(target);
    if(!root||!root.parentNode||!root.parentNode.insertBefore)return;
    var bar=document.getElementById(target+'Register');
    if(!bar){
      bar=document.createElement('div');
      bar.id=target+'Register';
      bar.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap;margin-bottom:.7rem;padding:.45rem .75rem;border-radius:9px;color:#fff;background:'+(id?'#245d3b':'#503529');
      bar.innerHTML='<strong></strong><button type="button" class="pz-btn sec">Events &amp; registers</button>';
      bar.querySelector('button').onclick=showEventRegisters;
      root.parentNode.insertBefore(bar,root);
    }
    bar.querySelector('strong').textContent=label+(activeShift?' · '+activeShift.staff:'');
  });
}
function eventSwitchBlock(){
  if(!eventDrawerReady||!eventUser()||window.__online===false||navigator.onLine===false)return 'Connect and wait for the register to load before switching.';
  var crew=activeShift&&activeShift.crew&&activeShift.crew[eventUser()];
  if(activeShift&&(!activeShift.accountUid||activeShift.accountUid===eventUser()||(crew&&!crew.leftAt)))return 'Close or leave your current shift before switching registers.';
  var pos=window.__pos;
  if(pos&&(pos.hasItems()||pos.busy()))return 'Finish the current sale before switching registers.';
}
async function selectEventRegister(id){
  var reason=eventSwitchBlock();
  if(reason)throw new Error(reason);
  if(!window.AccazaOfflineQueue||!window.AccazaOfflineQueue.summary)throw new Error('Cannot check the offline queue. Stay on this register.');
  var queue=await window.AccazaOfflineQueue.summary();
  if(!Array.isArray(queue.rows)||queue.rows.some(function(row){return row.status!=='synced';}))throw new Error('Sync all pending sales before switching registers.');
  reason=eventSwitchBlock();
  if(reason)throw new Error(reason);
  if(id)window.localStorage.setItem('accazaEventRegister',id);
  else window.localStorage.removeItem('accazaEventRegister');
  window.location.reload();
}
function eventMenuRows(unavailable){
  var menu=A().menuItemsMap||{};
  return Object.keys(menu).filter(function(k){return menu[k]&&menu[k].name;}).sort(function(a,b){return menu[a].name.localeCompare(menu[b].name);}).map(function(k){
    var input=unavailable?'<input type="checkbox" name="out" value="'+esc(k)+'" '+(unavailable[k]?'checked':'')+'>':
      '<input type="number" step="0.01" min="0.01" data-price="'+esc(k)+'" placeholder="Standard" style="width:8em">';
    return '<label style="display:flex;justify-content:space-between;align-items:center;gap:1em;padding:.3em 0">'+esc(menu[k].name)+input+'</label>';
  }).join('');
}
function eventSetupForm(r){
  var staff=Object.keys(staffList).filter(function(k){return staffList[k].accountUid;}).map(function(k){
    return '<label style="display:block"><input type="checkbox" name="staff" value="'+esc(k)+'"> '+esc(staffList[k].name)+'</label>';
  }).join('');
  var today=window.AccazaDate.key();
  return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:.75rem">'+
    (r?'<strong>'+esc(r.eventName)+'<br>'+esc(r.start)+' – '+esc(r.end)+'</strong>':
    '<label>Event name<input name="eventName" required maxlength="80"></label><label>Venue<input name="venue" maxlength="80" required></label>'+
    '<label>Start date<input name="start" type="date" value="'+today+'" required></label><label>End date<input name="end" type="date" value="'+today+'" required></label>')+
    '<label>Register name<input name="registerName" placeholder="Booth 01" maxlength="60" required></label>'+
    '<label>Opening float (₱)<input type="number" name="openingFloat" required min="0" step=".01" value="'+esc(fixedFloatCfg||0)+'"></label>'+
    '<label>Float source<select name="floatSource"><option value="cash">Cash on Hand</option><option value="undeposited">Undeposited Collection</option></select></label>'+
    '<label>Menu pricing<select name="mode"><option value="standard">Standard café prices</option><option value="fixed">Fixed increase (₱)</option><option value="percent">Percentage increase (%)</option><option value="custom">Custom prices</option></select></label>'+
    '<label hidden id="eventAmount">Increase<input name="amount" type="number" min=".01" step=".01"></label></div>'+
    '<fieldset hidden id="eventPrices"><legend>Base prices in pesos · leave blank for standard</legend>'+(eventMenuRows()||'Open POS to load the product menu.')+'</fieldset>'+
    '<fieldset><legend>Assigned staff</legend>'+(staff||'Link staff accounts in POS Settings first.')+'</fieldset>';
}
function eventCreateRequest(form,r){
  var values=new FormData(form),mode=values.get('mode'),prices={},staffIds={};
  values.getAll('staff').forEach(function(k){staffIds[k]=true;});
  if(!Object.keys(staffIds).length)throw new Error('Assign at least one cashier.');
  if(mode==='custom'){
    form.querySelectorAll('[data-price]').forEach(function(input){if(input.value)prices[input.dataset.price]=Number(input.value);});
    if(!Object.keys(prices).length)throw new Error('Enter at least one custom price.');
  }
  var data={action:'create',registerName:values.get('registerName').trim(),staffIds:staffIds,openingFloat:Number(values.get('openingFloat')),floatSource:values.get('floatSource'),
    pricing:{mode:mode,amount:Number(values.get('amount'))||0,prices:prices}};
  ['eventName','venue','start','end'].forEach(function(k){data[k]=r?r[k]:values.get(k).trim();});
  if(r)data.eventId=r.eventId;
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
        '<p>'+esc(r.venue)+' · '+esc(r.start)+' – '+esc(r.end)+'<br>Opening float '+peso(r.openingFloat)+' · '+(r.floatSource==='cash'?'Cash on Hand':'Undeposited Collection')+'</p>'+
        '<div style="display:flex;gap:.4rem;flex-wrap:wrap;align-items:center">';
      if(manager)html+=button('Event results','results',r.eventId);
      if(selected)html+='<b>Selected</b>';
      if(r.status==='active'){
        if(!selected&&(assigned||manager))html+=button('Use register','switch',id);
        if(manager)html+=button('Availability','availability',id)+button('Add register','create',id)+button('End selling','pending',id);
      }else html+='<span>Pending reconciliation</span>'+(manager?button('Complete register','complete',id):'');
      html+='</div></section>';
    });
    return html+(manager?'<p>'+button('Create event','create','')+button('Recent events','history','')+'</p>':'');
  }
  function page(action,id){
    var r=window.posEventRegisters[id],setup=action==='create',availability=action==='availability',editing=setup||availability;
    var title=setup?(r?'Add register':'Create event'):availability?'Unavailable at '+eventLabel(r):'Events & registers';
    var body=setup?eventSetupForm(r):availability?'<p>Check products to hide at this booth only.</p>'+eventMenuRows(r.unavailable||{}):list();
    dialog.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:.5rem"><h2 id="eventHeading" style="font-size:1.2rem">'+esc(title)+'</h2>'+button('Close','close','')+'</div>'+
      '<form>'+body+'<p role="alert" style="color:#97381d"></p>'+(editing?button('Back','back','')+' <button class="pz-btn ok" type="submit">'+(setup?'Create register':'Save availability')+'</button>':'')+'</form>';
    dialog.scrollTop=0;
    var form=dialog.querySelector('form'),error=form.querySelector('[role=alert]');
    if(setup){
      form.querySelectorAll('input:not([type=checkbox]),select').forEach(function(el){el.style.cssText+=';display:block;max-width:100%;padding:.5rem;border-radius:6px;border:1px solid #b8aa9c;box-sizing:border-box';});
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
      if(op==='complete'||op==='pending'){
        if(confirm((op==='complete'?'Complete reconciliation for ':'Stop new shifts at ')+eventLabel(window.posEventRegisters[key])+'?'))
          run(function(){return A().managePosEvent({action:op,registerId:key});});
        return;
      }
      page(op,key);
    };
    form.onsubmit=function(event){
      event.preventDefault();
      if(!editing||!payVerifyIsManager())return;
      run(function(){
        if(setup)return A().managePosEvent(eventCreateRequest(form,r));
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

async function showEventResults(eventId){
  const result=await A().managePosEvent({action:'results',eventId:eventId});
  var data=result.data||result,t=data.totals,dialog=document.createElement('dialog');
  dialog.style.cssText='width:min(94vw,680px);max-height:85vh;overflow:auto;border:none;border-radius:14px;padding:1.25rem;color:#392922';
  document.body.appendChild(dialog);
  dialog.onclose=function(){dialog.remove();};
  dialog.innerHTML='<form method="dialog"><button style="float:right" class="pz-btn sec">Close</button></form><h3>Event '+esc(eventId)+'</h3>'+
    '<p>'+t.orders+' sales · Posted net sales '+peso(t.net)+' · Recorded cost '+peso(t.cost)+'</p>'+
    '<p>Tagged expenses '+peso(t.expenses)+'</p><h3>'+(t.unresolved?t.unresolved+' sales need posting or cost review':'Estimated contribution '+peso(t.net-t.cost-t.expenses))+'</h3>'+
    '<p>Includes synced sales only. Review adjustments and tag each direct expense and reversal before relying on the estimate.</p>'+
    data.shifts.map(function(s){return '<p><b>'+esc(s.register)+' · '+esc(s.staff)+'</b> · '+esc(s.status)+' · '+s.orders+' sales · '+peso(s.net)+'<br><small>'+esc(s.id)+'</small></p>';}).join('')+
    '<h4>Direct expenses</h4>'+data.expenses.map(function(e){return '<p>'+esc(e.key)+' · '+peso(e.amount)+' <button class="pz-btn sec" data-untag="'+esc(e.key)+'">Remove tag</button></p>';}).join('')+
    '<form id="eventCost"><input required placeholder="Posted movement ID" aria-label="Posted expense movement ID"><button class="pz-btn ok">Tag expense</button></form><p role="alert"></p>';
  async function change(action,key){
    if(dialog.inert)return;
    dialog.inert=true;
    try{await A().managePosEvent({action:action,eventId:eventId,movementId:key});await showEventResults(eventId);dialog.close();}
    catch(e){dialog.querySelector('[role=alert]').textContent=e.message;}
    finally{dialog.inert=false;}
  }
  dialog.querySelector('#eventCost').onsubmit=function(e){e.preventDefault();change('tag',this.elements[0].value.trim());};
  dialog.querySelectorAll('[data-untag]').forEach(function(b){b.onclick=function(){change('untag',b.dataset.untag);};});
  dialog.showModal();
}
