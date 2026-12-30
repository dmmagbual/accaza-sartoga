// The part of the platform item picker used only for a missed order (split from
// platform-item-picker.mjs, 30 Dec 2026): the order number and date above the items, and the
// platform discounts and net receivable under them. entry.compute and entry.check belong to the
// caller; q, all and total come from the open picker.
export function entryHtml(e,esc,label){
  return{top:'<div class="pip-entry"><label>'+esc(label)+' order number<span class="pip-ref"><b>'+esc(e.prefix)+'</b><input class="pz-in" data-pip-ref maxlength="56" placeholder="'+esc(e.placeholder)+'" autocomplete="off"/></span></label><label>Order date<input class="pz-in" type="date" data-pip-date max="'+esc(e.maxDate)+'"/></label><p class="pip-error" data-pip-entry-error role="alert"></p></div>',
    side:'<h3>3. '+esc(label)+' discounts</h3><div class="pip-discounts">'+e.rows.map(r=>'<div class="pip-disc"><label>Discount type<input class="pz-in" data-pip-disc-type maxlength="60" placeholder="'+esc(r.fallback)+'" value="'+esc(r.type)+'"/></label><label>Discount '+(r.mode==='percent'?'%':'₱')+'<input class="pz-in" data-pip-disc-value type="number" inputmode="decimal" min="0" step="any" placeholder="0"/></label></div>').join('')+'<small>Enter the deduction labels shown by '+esc(label)+'. Delivery-labelled rows and merchant-funded promos are mapped separately in Finance Books.</small></div><div class="pip-sum" aria-live="polite"></div>'};
}
export function bindOrderEntry({d,entry,q,all,total}){
  const esc=d.esc,peso=d.peso;
  const discounts=()=>all('.pip-disc').map(r=>({type:r.querySelector('[data-pip-disc-type]').value.trim(),value:r.querySelector('[data-pip-disc-value]').value}));
  function drawSum(){
    const row=(label,amount,cls)=>'<div'+(cls?' class="'+cls+'"':'')+'><span>'+esc(label)+'</span><span>'+(amount<0?'-'+peso(-amount):peso(amount))+'</span></div>',pct=n=>Math.round(n*10000)/100+'%';
    try{const x=entry.compute(total(),discounts());
      q('.pip-sum').innerHTML=row('Gross',x.gross)+x.lines.map(l=>row(l.type+(l.mode==='percent'?' ('+l.value+'%)':''),-l.amount,'less')).join('')+row('Commission ('+pct(x.commissionRate)+(d.channel==='grabfood'&&x.merchantPromo?' after promo':'')+')',-x.commission,'less')+(x.wht?row('Withholding tax ('+pct(x.whtRate)+')',-x.wht,'less'):'')+(x.vat?row('VAT on services ('+pct(x.vatRate)+')',-x.vat,'less'):'')+row('Net receivable',x.net,'net');}
    catch(e){q('.pip-sum').innerHTML='<p class="pip-error" role="alert">'+esc(e.message)+'</p>';}
  }
  // An order number already recorded is refused before the items are keyed, and again on Continue.
  // The server makes the final check.
  // A used number stays on screen until the number changes; any other message clears on the next edit.
  let refMessage='';const entryFail=(message,field)=>{q('[data-pip-entry-error]').textContent=message||'';if(message&&field)q(field).focus();return !message;};
  async function checkRef(focus){const typed=q('[data-pip-ref]').value,hold=focus?q('.pip-box'):null;let message='';
    // On Continue nothing can be edited while the number is checked.
    if(hold)hold.inert=true;try{message=typed.trim()?await entry.check(typed):'';}finally{if(hold)hold.inert=false;}
    if(typed!==q('[data-pip-ref]').value)return false;refMessage=message;return entryFail(message,focus&&'[data-pip-ref]');}
  async function readEntry(){
    const platformRef=entry.reference(q('[data-pip-ref]').value),date=q('[data-pip-date]').value;
    if(!platformRef){entryFail('Enter the '+d.label+' order number.','[data-pip-ref]');return null;}
    if(!date){entryFail('Enter the order date.','[data-pip-date]');return null;}
    if(date>entry.maxDate){entryFail('The order date cannot be in the future.','[data-pip-date]');return null;}
    if(!(total()>0)){entryFail('The order total must be more than zero.');return null;}
    const typed=discounts();try{entry.compute(total(),typed);}catch(e){entryFail(e.message);return null;}
    return await checkRef(true)?{platformRef,date,discounts:typed}:null;
  }
  q('[data-pip-ref]').onchange=()=>{checkRef(false);};q('[data-pip-ref]').oninput=()=>{refMessage='';entryFail('');};q('[data-pip-date]').oninput=()=>entryFail(refMessage);all('.pip-disc input').forEach(i=>{i.oninput=()=>{entryFail(refMessage);drawSum();};});
  return{drawSum,readEntry};
}
