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
      bar.querySelector('button').onclick=openEventManager;
      root.parentNode.insertBefore(bar,root);
    }
    bar.querySelector('strong').textContent=label+(activeShift?' · '+activeShift.staff+(activeShift.floatSource==='cashless'?' · Cashless':''):'');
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
window.__accazaEventScope={eventLabel:eventLabel,eventAssigned:eventAssigned,selectEventRegister:selectEventRegister,isManager:payVerifyIsManager,staff:function(){return staffList;}};
// The event screens are their own file. The till keeps selling whether or not it loads.
function openEventManager(){
  return window.__accazaLoadAdminModule('registerevents').then(function(){window.__accazaShowEventRegisters();}).catch(function(error){
    alert('Events & registers could not open. Check the connection and try again. '+(error&&error.message||''));
  });
}
