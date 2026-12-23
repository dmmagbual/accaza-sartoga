// Super Admin review of a stock cost repair. Every figure comes from the server (50b-stock-cost-repair.js).
export function showStockCostErrors(el,data,ui){
  if(el.querySelector('[data-uc-cost]'))return;
  el.insertAdjacentHTML('afterbegin',data.costErrors.map(function(x){return '<div role="alert" style="margin:0 0 .8rem;padding:.8rem 1rem;border:1px solid #f1b7b7;background:#fff5f5;border-radius:10px;font-size:.8rem;"><b style="color:#8b1e1e;">Wrong stock cost: '+ui.esc(x.itemName)+'</b><div style="margin:.25rem 0 .5rem;">A purchase correction left a unit cost of '+ui.peso(x.wrongCost)+'. Sales cost and inventory value in Finance Books need a repair.</div><button class="pz-btn ok" data-uc-cost="'+ui.esc(x.correctionId)+'">Review repair</button></div>';}).join(''));
  el.querySelectorAll('[data-uc-cost]').forEach(function(b){b.onclick=function(){openStockCostRepair(b.getAttribute('data-uc-cost'),Object.assign({canPost:data.canRepairCost},ui));};});
}
export function openStockCostRepair(id,ui){
  var call=ui.call,modal=ui.modal,esc=ui.esc,peso=ui.peso,can=ui.canPost;
  var m=modal('<h3 style="margin-top:0;">Stock cost repair</h3><div data-body>Checking every affected sale…</div>'),body=m.querySelector('[data-body]');
  function shut(){body.querySelector('[data-close]').onclick=function(){m.remove();};}
  call({action:'preview_cost_error',correctionId:id}).then(function(p){
    body.innerHTML='<p style="font-size:.8rem;"><b>'+esc(p.itemName)+'</b>: '+esc(p.boughtQty)+' bought, true cost '+esc(p.trueCost)+' each. '+p.saleCount+' sales used the wrong cost; '+p.unpostedCount+' have no Cost of Sales in Finance Books.</p>'
      +'<table style="width:100%;border-collapse:collapse;font-size:.8rem;"><thead><tr style="text-align:left;"><th>Account</th><th style="text-align:right;">Debit</th><th style="text-align:right;">Credit</th></tr></thead><tbody>'+(p.lines||[]).map(function(l){return '<tr><td>'+esc(l.account)+'</td><td style="text-align:right;">'+(l.debit?peso(l.debit):'')+'</td><td style="text-align:right;">'+(l.credit?peso(l.credit):'')+'</td></tr>';}).join('')+'</tbody></table>'
      +'<p style="font-size:.8rem;">Revaluation gain '+esc(p.revaluationDocument)+': posted '+peso(p.postedGain)+', real '+peso(p.realGain)+'. Missing Cost of Sales: '+peso(p.costMissing)+'.<br><b>Profit goes down by '+peso(p.total)+'.</b> Stock quantities do not change.</p>'
      +(can?'<textarea class="pz-in" data-reason placeholder="Reason (required)" style="width:100%;min-height:48px;"></textarea>':'<p style="font-size:.76rem;">A super admin posts this repair.</p>')+'<p data-msg role="status" style="font-size:.78rem;"></p>'+(can?'<button class="pz-btn ok" data-post>Post repair</button> ':'')+'<button class="pz-btn sec" data-close>Close</button>';shut();
    var go=body.querySelector('[data-post]');if(go)go.onclick=function(){var msg=body.querySelector('[data-msg]');go.disabled=true;msg.textContent='Posting…';
      call({action:'repair_cost_error',correctionId:id,expectedTotal:p.total,expectedExcess:p.excess,reason:body.querySelector('[data-reason]').value.trim()}).then(function(){msg.textContent='Repair posted. '+p.saleCount+' sales corrected.';ui.done(true);}).catch(function(e){msg.textContent=String(e&&e.message||e);go.disabled=false;});};
  }).catch(function(e){body.innerHTML='<p style="color:#8b1e1e;">'+esc(e&&e.message||e)+'</p><button class="pz-btn sec" data-close>Close</button>';shut();});
}
