// Menu picker for Grab/FoodPanda orders entered from Platform Payouts (29 Dec 2026): the same
// category buttons, photo rows, sizes and options as the order screens, at the platform's own prices.
// It only collects lines; the caller posts them. It stays open under the caller's form, so
// cancelling or failing there never loses what was entered.
// With d.entry (a missed order, 30 Dec 2026) it also takes the order number and date first, and the
// platform discounts under the items. d.entry.compute and d.entry.check belong to the caller.
const list=v=>(Array.isArray(v)?v:Object.values(v||{})).filter(Boolean);
const money=v=>Math.round((Number(v)||0)*100)/100;
const optKey=(gid,label)=>(String(gid)+'::'+String(label)).replace(/[.#$\[\]\/]/g,'_');
const SIZES=[['S','Small'],['M','Medium'],['L','Large']];

// Payouts does not subscribe to the menu, so anything this page does not hold is read once.
async function menuFor(a){
  const live=window.__accazaChannelPricing&&window.__accazaChannelPricing.getPrices()||{},has=v=>v&&Object.keys(v).length;
  const read=async(path,held)=>has(held)?held:((await a.get(a.ref(a.db,path))).val()||{});
  const [menu,groups,categories,prices]=await Promise.all([read('menuItems',a.menuItemsMap),read('optionGroups',a.optionGroupsMap),read('categories',a.categoriesMap),// Without platform prices the price is typed by hand.
    read('channelPrices',has(live.grabfood)||has(live.foodpanda)?live:null).catch(()=>({}))]);
  if(!has(menu))throw new Error('The menu did not load. Check the connection and try again.');
  return{menu,groups,categories,prices};
}
function entryHtml(e,esc,label){
  return{top:'<div class="pip-entry"><label>'+esc(label)+' order number<span class="pip-ref"><b>'+esc(e.prefix)+'</b><input class="pz-in" data-pip-ref maxlength="56" placeholder="'+esc(e.placeholder)+'" autocomplete="off"/></span></label><label>Order date<input class="pz-in" type="date" data-pip-date max="'+esc(e.maxDate)+'"/></label><p class="pip-error" data-pip-entry-error role="alert"></p></div>',
    side:'<h3>3. '+esc(label)+' discounts</h3><div class="pip-discounts">'+e.rows.map(r=>'<div class="pip-disc"><label>Discount type<input class="pz-in" data-pip-disc-type maxlength="60" placeholder="'+esc(r.fallback)+'" value="'+esc(r.type)+'"/></label><label>Discount '+(r.mode==='percent'?'%':'₱')+'<input class="pz-in" data-pip-disc-value type="number" inputmode="decimal" min="0" step="any" placeholder="0"/></label></div>').join('')+'<small>Enter the deduction labels shown by '+esc(label)+'. Delivery-labelled rows and merchant-funded promos are mapped separately in Finance Books.</small></div><div class="pip-sum" aria-live="polite"></div>'};
}
export async function openPlatformItemPicker(d){
  const a=d.a,esc=d.esc,peso=d.peso,data=await menuFor(a),prices=data.prices[d.channel]||{},availability=a.availability||{},lines=[];
  const price=(key,size)=>money((prices[key]||{})[size]),optPrice=(gid,label)=>money((prices.__opt||{})[optKey(gid,label)]);
  // The same size rule as the POS: three sizes, two named options, or one price.
  const sizesOf=item=>item.labelS&&item.labelL&&item.priceL?[['S',item.labelS],['L',item.labelL]]:item.priceM&&item.priceL?SIZES:[];
  const groupsOf=item=>{const ids=item.options||item.optionsSet?list(item.options):a.getItemOptionGroups?a.getItemOptionGroups(item).map(g=>g.id):[];return ids.map(id=>data.groups[id]&&Object.assign({},data.groups[id],{id})).filter(Boolean).sort((x,y)=>(x.order||0)-(y.order||0));};
  const items=Object.entries(data.menu).filter(([,i])=>i&&i.name).map(([key,i])=>Object.assign({},i,{key})),used=new Set(items.map(i=>i.cat));
  const cats=Object.entries(data.categories).map(([key,c])=>Object.assign({id:key},c)).filter(c=>used.has(c.id)).sort((x,y)=>(x.order||0)-(y.order||0));
  const entry=d.entry||null,extra=entry?entryHtml(entry,esc,d.label):{top:'',side:''};let cat='ALL',query='',sel=null;
  return new Promise((resolve,reject)=>{
    const box=document.createElement('div');box.id='platformItemPicker';box.className=entry?'pip pip-keyed':'pip';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label',d.title);
    box.innerHTML='<div class="pip-box"><header><h2>'+esc(d.title)+'</h2><p>'+esc(d.subtitle||'')+'</p></header>'+extra.top+'<div class="pip-body"><section class="pip-menu"><h3>1. Choose the items</h3><input class="pz-in" type="search" data-pip-search placeholder="Search menu items" aria-label="Search menu items" autocomplete="off"/><div class="pip-cats"></div><div class="pip-list"></div></section><section class="pip-order"><h3>2. Order items</h3><div class="pip-lines"></div>'+extra.side+'</section></div><footer><b data-pip-total></b><span><button type="button" class="pz-btn sec" data-pip-cancel>Cancel</button> <button type="button" class="pz-btn ok" data-pip-done>'+esc(d.submitLabel||'Continue')+'</button></span></footer></div>';
    document.body.appendChild(box);
    const q=s=>box.querySelector(s),all=s=>[...box.querySelectorAll(s)],done=q('[data-pip-done]'),cancel=q('[data-pip-cancel]');
    const stop=()=>{if(done.disabled&&lines.length)return;if(lines.length&&!confirm('Discard the items you entered?'))return;box.remove();const e=new Error('cancelled');e.code='cancelled';reject(e);};
    function drawCats(){q('.pip-cats').innerHTML=[{id:'ALL',icon:'',label:'All'}].concat(cats).map(c=>'<button type="button" class="pip-cat'+(cat===c.id?' on':'')+'" aria-pressed="'+(cat===c.id)+'" data-pip-cat="'+esc(c.id)+'">'+esc(((c.icon||'')+' '+(c.label||c.id)).trim())+'</button>').join('');all('[data-pip-cat]').forEach(b=>{b.onclick=()=>{cat=b.dataset.pipCat;drawCats();drawList();q('.pip-list').scrollTop=0;};});}
    function drawList(){
      const wanted=query.trim().toLowerCase(),shown=items.filter(i=>(cat==='ALL'||i.cat===cat)&&(!wanted||String(i.name).toLowerCase().includes(wanted))),byCat=Object.fromEntries(cats.map(c=>[c.id,c]));
      q('.pip-list').innerHTML=shown.map(i=>{const c=byCat[i.cat]||{},sizes=sizesOf(i),off=i.available===false||availability[i.name]===false,text=sizes.length?sizes.map(s=>s[0]+' '+(price(i.key,s[0])?'₱'+price(i.key,s[0]):'–')).join(' · '):price(i.key,'S')?'₱'+price(i.key,'S'):'No '+d.label+' price';
        return '<button type="button" class="pip-row" data-pip-item="'+esc(i.key)+'">'+(i.img&&/^(https?:\/\/|\/|assets\/|data:image\/)/i.test(i.img)?'<img src="'+esc(i.img)+'" alt="" data-pip-icon="'+esc(c.icon||'☕')+'" loading="lazy" decoding="async"/>':'<span class="pip-noimg" aria-hidden="true">'+esc(c.icon||'☕')+'</span>')+'<span class="pip-text"><b>'+esc(i.name)+'</b><small>'+esc(((c.icon||'')+' '+(c.label||'')).trim())+' · <i>'+esc(text)+'</i>'+(off?' · Not available today':'')+'</small></span><span class="pip-add" aria-hidden="true">+</span></button>';}).join('')||'<p class="az-note">No matching items.</p>';
      all('[data-pip-icon]').forEach(i=>{i.onerror=()=>{const s=document.createElement('span');s.className='pip-noimg';s.textContent=i.dataset.pipIcon;i.replaceWith(s);};});
      all('[data-pip-item]').forEach(b=>{b.onclick=()=>choose(b.dataset.pipItem);});
    }
    const unit=()=>money((sel.size?price(sel.item.key,sel.size):0)+Object.entries(sel.opts).reduce((s,[g,labels])=>s+labels.reduce((n,l)=>n+optPrice(g,l),0),0));
    function choose(key){const item=items.find(i=>i.key===key),sizes=sizesOf(item);sel={item,sizes,groups:groupsOf(item),size:sizes.length?'':'S',opts:{},qty:1,typed:null};drawChoice();}
    function drawChoice(){
      const old=q('.pip-choice');if(old)old.remove();if(!sel)return;
      const panel=document.createElement('div');panel.className='pip-choice';const opt=(on,attrs,label,amount)=>'<button type="button" class="pz-opt'+(on?' on':'')+'" aria-pressed="'+!!on+'" '+attrs+'><span>'+esc(label)+'</span><span>'+amount+'</span></button>';
      panel.innerHTML='<div class="pip-card"><h3>'+esc(sel.item.name)+'</h3>'+(sel.sizes.length?'<h4>Size (required)</h4>'+sel.sizes.map(s=>opt(sel.size===s[0],'data-pip-size="'+s[0]+'"',s[1],price(sel.item.key,s[0])?'₱'+price(sel.item.key,s[0]):'–')).join(''):'')
        +sel.groups.map(g=>'<h4>'+esc(g.name)+(g.type!=='multi'&&g.required!==false?' (required)':'')+'</h4>'+list(g.choices).map(c=>opt((sel.opts[g.id]||[]).includes(c.label),'data-pip-group="'+esc(g.id)+'" data-pip-label="'+esc(c.label)+'"',c.label,optPrice(g.id,c.label)?'+₱'+optPrice(g.id,c.label):'Free')).join('')).join('')
        +'<div class="pip-nums"><label>Quantity<input class="pz-in" type="number" inputmode="numeric" min="1" max="50" step="1" data-pip-qty value="'+sel.qty+'"/></label><label>Price each on '+esc(d.label)+' (₱)<input class="pz-in" type="number" inputmode="decimal" min="0" step="0.01" data-pip-price value="'+(sel.typed==null?unit()||'':sel.typed)+'"/></label></div><p class="pip-error" role="alert"></p><div class="pip-actions"><button type="button" class="pz-btn sec" data-pip-back>Back</button><button type="button" class="pz-btn ok" data-pip-add>Add to order</button></div></div>';
      q('.pip-box').appendChild(panel);
      const keep=()=>{const scroll=panel.querySelector('.pip-card').scrollTop;drawChoice();q('.pip-card').scrollTop=scroll;};
      panel.querySelector('[data-pip-qty]').oninput=function(){sel.qty=this.value;};panel.querySelector('[data-pip-price]').oninput=function(){sel.typed=this.value;};
      panel.querySelectorAll('[data-pip-size]').forEach(b=>{b.onclick=()=>{sel.size=b.dataset.pipSize;sel.typed=null;keep();};});
      panel.querySelectorAll('[data-pip-group]').forEach(b=>{b.onclick=()=>{const g=sel.groups.find(x=>x.id===b.dataset.pipGroup),label=b.dataset.pipLabel,now=sel.opts[g.id]||[];sel.opts[g.id]=now.includes(label)?now.filter(l=>l!==label):g.type==='multi'?now.concat(label):[label];sel.typed=null;keep();};});
      panel.querySelector('[data-pip-back]').onclick=()=>{sel=null;drawChoice();};
      panel.querySelector('[data-pip-add]').onclick=()=>{
        const fail=m=>{panel.querySelector('.pip-error').textContent=m;},qty=Number(sel.qty),typed=String(sel.typed==null?unit():sel.typed).trim(),each=Number(typed);
        if(!sel.size)return fail('Choose a size.');
        const missing=sel.groups.find(g=>g.type!=='multi'&&g.required!==false&&list(g.choices).length&&!(sel.opts[g.id]||[]).length);if(missing)return fail('Choose: '+missing.name+'.');
        if(!Number.isInteger(qty)||qty<1||qty>50)return fail('Quantity must be from 1 to 50.');
        if(typed===''||!Number.isFinite(each)||each<0)return fail('Enter the price each.');
        if(lines.length>=20)return fail('An entry can hold at most 20 lines.');
        lines.push({itemKey:sel.item.key,name:sel.item.name,size:sel.size,sized:sel.sizes.length>0,optLabels:sel.groups.flatMap(g=>sel.opts[g.id]||[]),qty,unitTotal:money(each)});sel=null;drawChoice();drawLines();
      };
      const first=panel.querySelector('button.pz-opt,input');if(first)first.focus();
    }
    function drawLines(){
      const total=money(lines.reduce((s,l)=>s+l.unitTotal*l.qty,0));
      q('.pip-lines').innerHTML=lines.map((l,i)=>'<div class="pip-line"><span><b>'+l.qty+'× '+esc(l.name)+(l.sized?' ('+l.size+')':'')+'</b>'+(l.optLabels.length?'<small>'+esc(l.optLabels.join(' · '))+'</small>':'')+'</span><span>'+peso(l.unitTotal*l.qty)+'</span><button type="button" class="pz-btn warn" data-pip-remove="'+i+'" aria-label="Remove '+esc(l.name)+'">✕</button></div>').join('')||'<p class="az-note">No items yet.</p>';
      q('[data-pip-total]').textContent='Total '+peso(total);done.disabled=!lines.length;drawSum();
      all('[data-pip-remove]').forEach(b=>{b.onclick=()=>{lines.splice(Number(b.dataset.pipRemove),1);drawLines();};});
    }
    const total=()=>money(lines.reduce((s,l)=>s+l.unitTotal*l.qty,0));
    const discounts=()=>all('.pip-disc').map(r=>({type:r.querySelector('[data-pip-disc-type]').value.trim(),value:r.querySelector('[data-pip-disc-value]').value}));
    function drawSum(){
      if(!entry)return;const row=(label,amount,cls)=>'<div'+(cls?' class="'+cls+'"':'')+'><span>'+esc(label)+'</span><span>'+(amount<0?'-'+peso(-amount):peso(amount))+'</span></div>',pct=n=>Math.round(n*10000)/100+'%';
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
    if(entry){q('[data-pip-ref]').onchange=()=>{checkRef(false);};q('[data-pip-ref]').oninput=()=>{refMessage='';entryFail('');};q('[data-pip-date]').oninput=()=>entryFail(refMessage);all('.pip-disc input').forEach(i=>{i.oninput=()=>{entryFail(refMessage);drawSum();};});}
    q('[data-pip-search]').oninput=function(){query=this.value;drawList();};
    cancel.onclick=stop;box.addEventListener('keydown',e=>{if(e.key!=='Escape')return;if(sel){sel=null;drawChoice();}else stop();});
    done.onclick=async()=>{
      const entered=lines.map(l=>({itemKey:l.itemKey,size:l.size,optLabels:l.optLabels.slice(),qty:l.qty,unitTotal:l.unitTotal}));done.disabled=cancel.disabled=true;
      try{const keyed=entry?await readEntry():null;if(entry&&!keyed){done.disabled=cancel.disabled=false;return;}
        const result=await d.onSubmit(entered,money(entered.reduce((s,l)=>s+l.unitTotal*l.qty,0)),keyed);box.remove();resolve(result);}
      catch(e){done.disabled=cancel.disabled=false;if(!(e&&e.code==='cancelled')&&String(e&&e.message).indexOf('cancelled')<0)alert(String(e&&e.message||e));}
    };
    drawCats();drawList();drawLines();q(entry?'[data-pip-ref]':'[data-pip-search]').focus();
  });
}
