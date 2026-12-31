(function(){
'use strict';
var inventoryMap={}, inventorySkuMap={}, purchaseInvoicesMap={}, purchaseShiftMap={}, purchaseFundAdvanceMap={}, supplierMap={}, recipesMap={}, posMeta={vat:false,vatRate:12}, optRecipesMap={}, usageMap={}, channelPricesMap={}, posAvailMap={}, inventoryMovementsMap={},paymentAccountsMap={},packagingRulesMap={},booksChartMap={};
// One reference per document (3 Nov 2026): purchases, shifts and cash payments held here label
// sources on every screen (inventory history, Finance Books links) through AccazaRef.
if(window.AccazaRef){AccazaRef.provide('purchase',function(){return purchaseInvoicesMap;});AccazaRef.provide('shift',function(){return purchaseShiftMap;});AccazaRef.provide('voucher',function(){return purchaseFundAdvanceMap;});}
// Order reference: PREFIX-XXXXXX (6 base36 chars from a monotonic timestamp).
// Prefix namespaces the channel so IDs never collide across channels; the
// monotonic counter guarantees uniqueness for rapid same-device sales offline.
var _lastRefN=0;
function _shortRef(){var n=Date.now();if(n<=_lastRefN)n=_lastRefN+1;_lastRefN=n;return (n%2176782336).toString(36).toUpperCase().padStart(6,'0');}
function _orderRefPrefix(isPlat,platform){if(isPlat&&platform){if(platform.channel==='grabfood')return 'GF';if(platform.channel==='foodpanda')return 'FP';}return 'POS';}
function posIsAvail(name){return posAvailMap[name]!==false;}
var POS_CHANNELS=[{k:'grabfood',lbl:'GrabFood',rate:0.25,wht:0,vat:0},{k:'foodpanda',lbl:'FoodPanda',rate:0.30,wht:0.005,vat:0.036}];
function channelsCfg(){var c=(window.__posSettings&&window.__posSettings.channels);var out={};POS_CHANNELS.forEach(function(d){var s=(c&&c[d.k])||{};out[d.k]={label:d.lbl,rate:(s.rate!=null?Number(s.rate):d.rate),wht:(s.wht!=null?Number(s.wht):d.wht),vat:(s.vat!=null?Number(s.vat):d.vat),active:s.active!==false};});return out;}
function channelRate(ch){var c=channelsCfg()[ch];return c?Number(c.rate)||0:0;}
function channelWht(ch){var c=channelsCfg()[ch];return c?Number(c.wht)||0:0;}
function channelVat(ch){var c=channelsCfg()[ch];return c?Number(c.vat)||0:0;}
function channelPriceOf(ch,itemKey,size){var cp=(channelPricesMap[ch]||{})[itemKey];return cp?(Number(cp[size])||0):0;}
function channelLabel(ch){var c=channelsCfg()[ch];return c?c.label:ch;}
function posIsPlatform(){return posChannel&&posChannel!=='instore';}
var eventMenuRaw='',eventMenuCache={};
function eventProduct(key){
  var raw=(window.__posShift||{}).eventMenu||'';
  if(raw!==eventMenuRaw){eventMenuCache=JSON.parse(raw||'{}');eventMenuRaw=raw;}
  return eventMenuCache[key];
}
function posBasePrice(item,size){
  size=size||'S';
  if(window.posRegisterId)return ((eventProduct(item.key)||{}).prices||{})[size]||0;
  if(posIsPlatform())return channelPriceOf(posChannel,item.key,size);
  return Number(item['price'+size])||0;
}
function chOptKey(gid,label){return (String(gid)+'::'+String(label)).replace(/[.#$\[\]\/]/g,'_');}
function channelOptPrice(ch,gid,label){var o=(channelPricesMap[ch]||{}).__opt||{};return Number(o[chOptKey(gid,label)])||0;}
function optChoicePrice(gid,label,instorePrice){ return posIsPlatform()?channelOptPrice(posChannel,gid,label):(Number(instorePrice)||0); }
function allOptionChoices(){ var og=(A()&&A().optionGroupsMap)||{}; var out=[]; Object.keys(og).forEach(function(gid){var g=og[gid]||{};(g.choices||[]).forEach(function(c){out.push({gid:gid,gname:g.name||gid,label:c.label,price:Number(c.price)||0});});}); return out; }
window.__accazaChannelPricing={channels:POS_CHANNELS,getPrices:function(){return channelPricesMap;},setPrices:function(value){channelPricesMap=value||{};},channelsCfg:channelsCfg,channelPriceOf:channelPriceOf,channelOptPrice:channelOptPrice,chOptKey:chOptKey,allOptionChoices:allOptionChoices,menuList:function(){return menuList();}};
var usageKind='staff', usageAdhoc=false, usageTypesMap={}, usageManageOpen=false, usageRecipeName='', usageRows={menuaddon:[],base:[],addon:[],cons:[]};
var USAGE_ACCOUNT_OPTIONS=[{code:'6077',name:'Staff Consumption & Welfare'},{code:'6078',name:'Product R&D & Testing'},{code:'5900',name:'Wastage & Spoilage'},{code:'6070',name:'Cleaning & Operating Supplies'},{code:'6075',name:'Office & Administrative Supplies'},{code:'6050',name:'Marketing & Promotions'}];
var DEFAULT_USAGE_TYPES=[{id:'staff',name:'Staff consumption',expenseAccount:'6077',reasons:['Staff Meal','Staff Drink','Management'],order:1},{id:'rnd',name:'R&D / Testing',expenseAccount:'6078',reasons:['Testing','Training','Sampling','Quality Check'],order:2}];
function usageTypesList(){var keys=Object.keys(usageTypesMap);var list=keys.length?keys.map(function(k){return Object.assign({id:k},usageTypesMap[k]);}):DEFAULT_USAGE_TYPES.slice();return list.sort(function(a,b){return (a.order||0)-(b.order||0);});}
function usageTypeName(id){return (usageTypesMap[id]&&usageTypesMap[id].name)||(id==='staff'?'Staff consumption':id==='rnd'?'R&D / Testing':id);}
function usageTypeReasons(id){var t=usageTypesMap[id]||DEFAULT_USAGE_TYPES.filter(function(d){return d.id===id;})[0];return (t&&t.reasons)||[];}
function usageTypeAccount(id){var t=usageTypesMap[id]||DEFAULT_USAGE_TYPES.filter(function(d){return d.id===id;})[0]||{};return String(t.expenseAccount||(id==='rnd'?'6078':id==='waste'?'5900':'6077'));}
function usageAccountOptions(selected){return USAGE_ACCOUNT_OPTIONS.map(function(a){return '<option value="'+a.code+'"'+(a.code===String(selected)?' selected':'')+'>'+a.code+' · '+esc(a.name)+'</option>';}).join('');}
var posCart={},posCat='coffee',posSearch='', posBuilt=false, recipeEditing=false, curRecipeKey=null, recipeDraft=null, recSub='base', recCategory='', recSize='M', posScopedDisc=[], posChannel='instore', posView='counter', onlineOrdersMap={},qrTicketsMap={},posQrTicket=null,knownQrTicketIds=null;
var posDraft={},posChargeBusy=false,posPaymentVerification=null,posCompletedCorrection=null;
function telemetry(){return window.AccazaTelemetry||{start:function(){},end:function(){},metric:function(){},error:function(){}};}
function capturePosDraft(root){if(!root)return;var active=document.activeElement,focusId=active&&root.contains(active)?active.id:'';root.querySelectorAll('input[id],textarea[id],select[id]').forEach(function(el){if(el.id==='posChannelSel')return;posDraft[el.id]={value:el.value,checked:!!el.checked,type:el.type};});posDraft.__focus=focusId;}
// Records every typed entry as it happens: a category tap rebuilds the screen without a capture first.
function trackPosDraft(e){var el=e.target;if(el&&el.id&&el.id!=='posChannelSel')posDraft[el.id]={value:el.value,checked:!!el.checked,type:el.type};}
function restorePosDraft(root){if(!root)return;Object.keys(posDraft).forEach(function(id){if(id.indexOf('__')===0||id==='posChannelSel')return;var el=document.getElementById(id),v=posDraft[id];if(!el||!root.contains(el))return;if(v.type==='checkbox'||v.type==='radio')el.checked=v.checked;else el.value=v.value;});var f=posDraft.__focus&&document.getElementById(posDraft.__focus);if(f&&root.contains(f))setTimeout(function(){try{f.focus();}catch(e){}},0);}
var DISC_TYPES={senior:{label:'Senior Citizen',rate:0.20},pwd:{label:'PWD',rate:0.20},athlete:{label:'National Athlete',rate:0.20},promo5:{label:'5% Drink Promo',rate:0.05}};
/* Effective tax regime right now, mirroring Financial.effectiveTaxFor on the server.
   Returns null before the effective date so statutory discounts keep their old basis. */
function posTaxNow(){
  var ts=window.__taxSettings||{};
  if(ts.mode!=='vat'&&ts.mode!=='percentage')return null;
  if(Number(ts.effectiveAt||0)>Date.now())return null;
  var rate=Number(ts.mode==='vat'?ts.vatRate:ts.percentageRate),fallback=ts.mode==='vat'?12:3;
  return {mode:ts.mode,rate:(isFinite(rate)&&rate>0&&rate<=100)?rate:fallback,inclusive:ts.inclusive!==false};
}

function A(){return window.__accaza;}
/* Platform (Grab/FoodPanda) order-number key — MUST match functions/index.js platformRefKey. */
function platformRefKey(r){return String(r||'').trim().toUpperCase().replace(/[.#$/\[\]\u0000-\u001f\u007f]/g,'_');}
function F(){if(!window.AccazaFormDialog)throw new Error('Form service unavailable. Refresh the portal.');return window.AccazaFormDialog;}
function Costing(){if(!window.AccazaCosting)throw new Error('The shared costing engine did not load. Refresh the portal and try again.');return window.AccazaCosting;}
function costingContext(extra){return Object.assign({inventory:inventoryMap,recipes:recipesMap,menuItems:(A()&&A().menuItemsMap)||{},sharedBaseIngredients:(window.__posSettings&&window.__posSettings.sharedBaseIngredients)||{},optionCosts:optCostStore(),optionRecipes:optRecipesMap,optionGroups:(A()&&A().optionGroupsMap)||{},packagingRules:packagingRulesMap,packagingAssignments:(window.__posSettings&&window.__posSettings.packagingAssignments)||{}},extra||{});}
function movementId(prefix,source,item){return (String(prefix)+'_'+String(source)+'_'+String(item)).replace(/[^A-Za-z0-9_-]/g,'_').slice(0,160);}
function postMovements(rows){var a=A();if(!a||!a.postInventoryMovements)return Promise.reject(new Error('Inventory movement service is not available. Refresh the portal.'));rows=(rows||[]).filter(function(x){return x&&x.itemId;});var chunks=[];while(rows.length)chunks.push(rows.splice(0,100));var out={count:0,duplicates:0,movements:[]},done=0;return chunks.reduce(function(p,chunk){return p.then(function(){return a.postInventoryMovements(chunk);}).then(function(r){done++;r=r&&r.data?r.data:r||{};out.count+=Number(r.count)||0;out.duplicates+=Number(r.duplicates)||0;out.movements=out.movements.concat(r.movements||[]);});},Promise.resolve()).then(function(){return out;}).catch(function(e){if(e&&!done&&e.details&&e.details.stockUnchanged)e.stockUnchanged=true;throw e;});}
/* Purchases and internal usage are saved whole by one server command (31 Dec 2026). A refusal made before
   anything posted carries stockUnchanged; a server still being updated has recorded nothing either. */
function saveStockEntry(command,entry){var a=A();if(!a||!a[command])return Promise.reject(Object.assign(new Error('The save service is not ready. Refresh the page.'),{stockUnchanged:true}));
  return a[command](entry).then(function(r){return r&&r.data?r.data:r||{};}).catch(function(e){var code=String(e&&e.code||'');if(e&&e.details&&e.details.stockUnchanged)e.stockUnchanged=true;else if(code.indexOf('unimplemented')>=0||(code.indexOf('not-found')>=0&&/^not[-_ ]?found$/i.test(String(e.message||''))))e=Object.assign(new Error('The system is being updated. Try again in about 20 minutes.'),{stockUnchanged:true});throw e;});}
/* True only when the server checked the entry and refused it before any stock moved. On any other failure
   (lost connection, a fault while posting) part of it may be recorded, so the screen must not say otherwise. */
function stockUntouched(e){return !!(e&&e.stockUnchanged);}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function peso(n){n=Number(n)||0;return '₱'+n.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});}
function num(n){n=Number(n)||0;return (Math.round(n*1000)/1000).toLocaleString('en-PH');}
function uid(p){return p+Date.now().toString(36)+Math.random().toString(36).slice(2,6);}
function ings(){return Object.keys(inventoryMap).map(function(k){return Object.assign({id:k},inventoryMap[k]);}).sort(function(a,b){return (a.name||'').localeCompare(b.name||'');});}
/* Retired stock items. An archived master keeps its ledger history and stays in valuation,
   exports and name lookups; it only disappears from the pickers that start NEW activity.
   An archived item that is still referenced by a recipe stays selectable so an existing
   recipe can never silently lose its ingredient. */
function ingIsArchived(i){return !!(i&&i.archivedAt);}
function referencedIngredientIds(){
  var out={};
  function walk(v){ if(!v||typeof v!=='object')return;
    if(v.ing)out[v.ing]=true;
    if(Array.isArray(v)){v.forEach(walk);return;}
    Object.keys(v).forEach(function(k){walk(v[k]);}); }
  walk(recipesMap); walk(optRecipesMap); walk(optCostStore());
  walk((window.__posSettings&&window.__posSettings.sharedBaseIngredients)||{});
  return out;
}
function ingsActive(){var refs=referencedIngredientIds();return ings().filter(function(i){return !ingIsArchived(i)||refs[i.id];});}
function activeSkusFor(masterId){return Object.keys(inventorySkuMap).map(function(k){return Object.assign({id:k},inventorySkuMap[k]);}).filter(function(s){return s.masterId===masterId&&s.active!==false;}).sort(function(a,b){return (Number(a.priority)||0)-(Number(b.priority)||0)||(a.brand||'').localeCompare(b.brand||'');});}
function treeUsesIngredient(value,id){if(!value||typeof value!=='object')return false;if(value.ing===id)return true;if(Array.isArray(value))return value.some(function(x){return treeUsesIngredient(x,id);});return Object.keys(value).some(function(k){return treeUsesIngredient(value[k],id);});}
/* "Does a recipe use this item?" is a different question from "may it be one?" above, and it
   drives the approved-brand requirement in Purchases. Actual use always wins; a supply is never a
   recipe item whatever a stored flag says; otherwise the stored intent stands. Classifying an item
   therefore never silently changes what Purchases demands of an item already in use. */
function recipeUsesInventory(id){
  var item=inventoryMap[id]||{};
  if(treeUsesIngredient(recipesMap,id)||treeUsesIngredient(optRecipesMap,id)||treeUsesIngredient(optCostStore(),id))return true;
  if(item.type&&!inventoryIsRecipeType(ingType(item)))return false;
  return item.recipeItem===true||ingType(item)==='consumable';
}
function recipeHasIngredientRows(rec){return !!(rec&&((rec.base||[]).length||(rec.sharedBase||[]).length||Object.keys(rec.choiceAdd||{}).some(function(g){return Object.keys(rec.choiceAdd[g]||{}).some(function(k){return !!(((rec.choiceAdd[g]||{})[k]||{}).ings||[]).length;});})));}
function skuDisplay(s){return ((s&&s.brand)||'Unnamed brand')+((s&&s.supplier)?' · '+s.supplier:'');}
function ingUnit(id){var i=inventoryMap[id];return i?(i.unit||''):'';}
function ingCost(id){var i=inventoryMap[id];return i?(Number(i.cost)||0):0;}
/* P3: Standard cost (pricing lens) vs Actual COGS (weighted-average, unchanged).
   Method 'wac' → standard = live weighted-average; 'manual' → standard = the locked stdCost you set. */
function stdCostMethod(){return (window.__posSettings&&window.__posSettings.stdCostMethod)||'wac';}
function stdCostOf(item){ if(!item)return 0; if(stdCostMethod()==='manual'&&item.stdCost!=null&&item.stdCost!=='')return Number(item.stdCost)||0; return Number(item.cost)||0; }
function stdIngCost(id){return stdCostOf(inventoryMap[id]);}
function recipeStdCost(key,size){ var rec=recipesMap[key]; if(!recipeHasIngredientRows(rec))return {cost:0,covered:false,has:false};var stdInv={};Object.keys(inventoryMap).forEach(function(id){stdInv[id]=Object.assign({},inventoryMap[id],{cost:stdIngCost(id)});});var result=Costing().costRecipe(Object.assign({},costingContext(),{itemKey:key,recipe:rec,inventory:stdInv,item:((A()&&A().menuItemsMap)||{})[key]||{},size:size}));return {cost:result.totalCost,covered:result.cogsCovered,has:true}; }
function ingType(i){return (i&&i.type)||'base';}
function ingsByType(t){return ingsActive().filter(function(i){return ingType(i)===t;});}
function isSupplyType(type){return type==='operating_supply'||type==='office_supply';}
/* One authority for recipe use: the stock item TYPE decides it. Base, optional, both and
   consumable (packaging) are recipe items; operating and office supplies are not. Nothing else
   may set this, so a stored recipeItem flag can never contradict the type a human can see. */
function inventoryIsRecipeType(type){return !isSupplyType(type);}
/* Stock item names are matched on their own key, never on the unit normalizer: an item named
   after a unit alias ("L", "pack") would otherwise match the wrong record. */
function invNameKey(name){return String(name==null?'':name).trim().toLowerCase().replace(/\s+/g,' ');}
function invItemByName(name){var k=invNameKey(name);if(!k)return null;return ings().filter(function(x){return invNameKey(x.name)===k;})[0]||null;}
function inventoryTypeLabel(type){return type==='consumable'?'🧻 Consumable':type==='option'?'➕ Optional ingredient':type==='both'?'🔀 Base and optional':type==='operating_supply'?'🧹 Operating / Cleaning Supply':type==='office_supply'?'🗂 Office / Administrative Supply':'🧪 Base ingredient';}
function inventoryTypeOptions(selected){return [['base','Base ingredient'],['option','Optional ingredient'],['both','Base and optional'],['consumable','Consumable — automatic per-order use'],['operating_supply','Operating / Cleaning Supply'],['office_supply','Office / Administrative Supply']].map(function(p){return '<option value="'+p[0]+'"'+(selected===p[0]?' selected':'')+'>'+p[1]+'</option>';}).join('');}
/* ── Inventory groups ─────────────────────────────────────────────────────────────────────────
   Danilo's seven stock groups, 15 Nov 2026. They are not a free-form list: each one IS an
   inventory control account, so the group a stock item belongs to and the accounts its value
   posts to are the same fact. Choosing the group sets both accounts, which is why the old
   free-form categories are retired - they could say "Bread & Pastries" while the item's value
   sat in Syrups, and nothing reconciled the two.
   01-05 are ingredients; 06 and 07 are overhead supplies, never recipe ingredients. */
var INVENTORY_GROUPS=[
  {code:'01',name:'COFFEE & BEANS',inventoryAccount:'1200',costAccount:'5000',supply:false},
  {code:'02',name:'MILK & DAIRY',inventoryAccount:'1210',costAccount:'5010',supply:false},
  {code:'03',name:'SYRUPS & FLAVORING',inventoryAccount:'1220',costAccount:'5020',supply:false},
  {code:'04',name:'CUPS & PACKAGING',inventoryAccount:'1230',costAccount:'5040',supply:false},
  {code:'05',name:'FOOD & PASTRIES',inventoryAccount:'1240',costAccount:'5030',supply:false},
  {code:'06',name:'OPERATING SUPPLIES',inventoryAccount:'1270',costAccount:'6070',supply:true},
  {code:'07',name:'OFFICE SUPPLIES',inventoryAccount:'1280',costAccount:'6075',supply:true}
];
function inventoryGroupByCode(code){var c=String(code||'');for(var i=0;i<INVENTORY_GROUPS.length;i++)if(INVENTORY_GROUPS[i].code===c)return INVENTORY_GROUPS[i];return null;}
/* An item's group reads from its stored group, and falls back to its inventory account, so every
   existing item resolves correctly before anything is written to it. */
function inventoryGroupFor(item){
  var g=inventoryGroupByCode(item&&item.group); if(g)return g;
  var acct=String(item&&item.inventoryAccount||'');
  for(var i=0;i<INVENTORY_GROUPS.length;i++)if(INVENTORY_GROUPS[i].inventoryAccount===acct)return INVENTORY_GROUPS[i];
  return null;
}
function inventoryGroupLabel(item){var g=inventoryGroupFor(item);return g?g.code+' \u00b7 '+g.name:'';}
function inventoryGroupOptions(selected){return INVENTORY_GROUPS.map(function(g){return '<option value="'+g.code+'"'+(String(selected||'')===g.code?' selected':'')+'>'+g.code+' \u00b7 '+g.name+(g.supply?' (overhead supply)':'')+'</option>';}).join('');}
var ITEM_INVENTORY_ACCOUNTS=INVENTORY_GROUPS.map(function(g){return [g.inventoryAccount,g.code+' \u00b7 '+g.name];});
var ITEM_COST_ACCOUNTS=[['5000','COGS — Coffee & Beans'],['5010','COGS — Milk & Dairy'],['5020','COGS — Syrups & Flavors'],['5030','COGS — Food & Pastries'],['5040','COGS — Cups & Packaging'],['6070','Expense — Cleaning & Operating Supplies'],['6075','Expense — Office & Administrative Supplies']];
function invItemAccounts(i){return{inventoryAccount:String(i&&i.inventoryAccount||''),costAccount:String(i&&(i.costAccount||i.cogsAccount)||'')};}
function catType(cat){var m=(window.__posSettings&&window.__posSettings.catType)||{};return m[cat]||'';}
/* per-size base quantity, with legacy (qty × sizeMult) fallback */
function baseQtyForSize(rec,b,size){
  var per=b['qty'+size];
  if(per!=null&&per!=='')return Number(per)||0;
  var mult=(rec&&rec.sizeMult&&rec.sizeMult[size]!=null)?rec.sizeMult[size]:1;
  return (Number(b.qty)||0)*mult;
}
/* ---- unit conversion (recipe unit → ingredient stock unit) ---- */
function uNorm(u){return Costing().normalizeUnit(u);}
function unitDim(u){var x=Costing().unitInfo(u);return x.error?null:x.dim;}
function itemDim(item){return unitDim(item&&item.unit);}
function compatUnits(item){var dim=itemDim(item),own=uNorm(item&&item.unit),out;if(dim==='volume')out=['ml','l','tsp','tbsp','cup','fl oz'];else if(dim==='weight')out=['mg','g','kg','lb','oz wt'];else if(dim==='count')out=['pc','pcs','ea','each','dozen'];else out=[own||'pcs'];if(own&&out.indexOf(own)<0)out.unshift(own);return out;}
function convertToStock(qty,fromUnit,item){var cv=Costing().convert(Number(qty),fromUnit,item&&item.unit);return cv.ok?cv.qty:NaN;}
/* option → {ing,qty}: prefer legacy per-recipe option, else global optionRecipes by label */
function optRecipeFor(rec,label){
  if(rec&&rec.options){var m=rec.options.filter(function(o){return o.label===label;})[0];if(m&&m.ing)return m;}
  var g=optRecipesMap[label]; if(g&&g.ing)return g;
  return null;
}
/* ── Choice-cost model (size-aware, multi-ingredient, group-scoped) ──
   Store: posSettings.optionCosts[groupId][optKey(label)] = {label, ings:[{ing,qtyS,qtyM,qtyL}]}
   Falls back to legacy optRecipeFor (single flat qty by label) when no entry exists,
   so existing add-on costs and historical (snapshotted) orders are unaffected. */
function optCostStore(){return (window.__posSettings&&window.__posSettings.optionCosts)||{};}
function groupIdForLabel(item,label){
  var groups=(item&&A()&&A().getItemOptionGroups)?A().getItemOptionGroups(item):[];
  for(var i=0;i<(groups||[]).length;i++){var cs=groups[i].choices||[];for(var j=0;j<cs.length;j++){if(cs[j].label===label)return groups[i].id;}}
  return null;
}
/* returns [{ing,qty}] for one selected choice label at a given size */
function choiceIngs(item,rec,label,size){
  size=size||'M';
  var gid=item?groupIdForLabel(item,label):null; var lk=optKey(label);
  var out=[],found=false;
  function push(arr){(arr||[]).forEach(function(r){if(!r||!r.ing)return;var q=r['qty'+size];if(q==null||q==='')q=0;out.push({ing:r.ing,qty:Number(q)||0});});}
  var store=optCostStore(); /* global: shared per-choice cost (cups, ice, milk) */
  if(gid&&store[gid]&&store[gid][lk]&&(store[gid][lk].ings||[]).length){push(store[gid][lk].ings);found=true;}
  /* per-recipe add: drink-specific delta (e.g. Hot → +extra coffee), STACKS on global */
  if(gid&&rec&&rec.choiceAdd&&rec.choiceAdd[gid]&&rec.choiceAdd[gid][lk]&&(rec.choiceAdd[gid][lk].ings||[]).length){push(rec.choiceAdd[gid][lk].ings);found=true;}
  if(found)return out;
  var lg=optRecipeFor(rec,label); /* legacy single-ingredient flat qty, only if nothing above */
  if(lg&&lg.ing)return [{ing:lg.ing,qty:Number(lg.qty)||0}];
  return [];
}
/* Shared read-only recipe-cost helper for isolated reporting modules. */
window.__accazaChoiceIngs=choiceIngs;

// ---- boot (wait for bridge) ----
var tries=0,iv=setInterval(function(){ if(window.__accaza){clearInterval(iv);init();} else if(++tries>150){clearInterval(iv);} },100);

/* Shift crew (Sep 2026): only the shift owner or someone who joined the shift may take
   payment. posActiveShift.crew is a display copy; the server re-checks every sale. */
function posSellerState(){var shift=window.__posShift||null,uid=(window.__accazaAuthz||{}).uid||'';if(!shift)return{ok:false,reason:'noshift'};if(!shift.accountUid||shift.accountUid===uid)return{ok:true,role:'owner',staff:shift.staff||'',staffId:shift.staffId||'',uid:uid};var c=shift.crew&&shift.crew[uid];if(c&&!c.leftAt)return{ok:true,role:'crew',staff:c.staff||'',staffId:c.staffId||'',uid:uid};return{ok:false,reason:'notcrew',owner:shift.staff||'another cashier'};}
function joinPosShift(){var shift=window.__posShift,a=A();if(!shift||!a||!a.callables||!a.callables.managePosShiftCrew){alert('Refresh the POS to load the shift crew service.');return Promise.resolve(null);}return F().run({title:'Join '+(shift.staff||'this')+"'s shift",subtitle:'You will ring sales under your own name. '+(shift.staff||'The shift owner')+' keeps the cash drawer and does the final count.',submitLabel:'Join shift',busyLabel:'Joining…',fields:[{name:'pin',label:'Your POS PIN',type:'password',required:true,maxLength:6,placeholder:'4–6 digits',validate:function(v){return /^[0-9]{4,6}$/.test(v)?'':'Enter a 4–6 digit PIN.';}}]},function(v){return a.callables.managePosShiftCrew({action:'join',shiftId:shift.id,pin:v.pin});}).then(function(r){var d=(r&&r.data)||r||{};if(d.crew&&window.__posShift&&window.__posShift.id===shift.id){window.__posShift.crew=Object.assign({},window.__posShift.crew||{});window.__posShift.crew[(window.__accazaAuthz||{}).uid]=d.crew;if(window.AccazaPosSyncHealth&&window.AccazaPosSyncHealth.refresh)window.AccazaPosSyncHealth.refresh();}if(window.__posLog)window.__posLog('crew-join',shift.id,'joined '+(shift.staff||'')+"'s shift");renderPosCart();return d;}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0)alert('Could not join the shift: '+((e&&e.message)||e));return null;});}
window.__posSellerState=posSellerState;window.__joinPosShift=joinPosShift;
var _offState={pending:0,syncing:0,failed:0,synced:0,total:0,rows:[]};
function offlineQueue(){if(!window.AccazaOfflineQueue)throw new Error('Durable offline storage is unavailable.');return window.AccazaOfflineQueue;}
function queueOfflineOrder(o){return offlineQueue().enqueue(o).then(function(){return refreshOfflineState();}).then(function(){return{mode:'queue'};});}
function persistPosSale(o){
  return queueOfflineOrder(o).catch(function(storageError){
    var q=offlineQueue();if(!q.isQuotaError||!q.isQuotaError(storageError)||window.__online===false)throw storageError;
    var a=A();if(!a||!a.syncOfflinePosSale)throw storageError;
    telemetry().metric('charge_quota_server_recovery',1,true);
    return a.syncOfflinePosSale({transactionId:o.clientTxnId,order:o,drawerDelta:q.drawerDelta(o)}).then(function(response){return{mode:'server',response:response,recoveredFrom:'QuotaExceededError'};}).catch(function(serverError){var combined=new Error('Browser storage is full and the server fallback also failed: '+String(serverError&&serverError.message||serverError));combined.storageError=storageError;combined.serverError=serverError;throw combined;});
  });
}
function refreshOfflineState(){return offlineQueue().summary().then(function(s){_offState=s;renderOfflineUI();sqOnOrdersChanged();if(window.AccazaPosSyncHealth)window.AccazaPosSyncHealth.report(s,false);return s;}).catch(function(e){_offState.error=String(e&&e.message||e);renderOfflineUI();return _offState;});}
function flushOfflineQueue(opts){if(window.__online===false){updateOfflineUI();return Promise.resolve({offline:true});}var t=performance.now();return offlineQueue().flush(function(command){return A().syncOfflinePosSale(command);},refreshOfflineState,opts).then(function(r){telemetry().metric('offline_flush',performance.now()-t,!(r&&r.failed));refreshOfflineState();if(r&&r.synced&&window.__posLog)window.__posLog('offline-sync','batch',r.synced+' sale(s) synced');return r;}).catch(function(e){telemetry().metric('offline_flush',performance.now()-t,false);throw e;});}
// Audit SEC-06 (5 Nov 2026): App Check failure was only logged to the console, so a till could ring and
// queue sales the server then refuses. Show it next to the sync bar before the first refused sale.
function renderAppCheckWarning(){var bar=document.getElementById('posOfflineBar');if(!bar||!bar.parentNode)return;var st=globalThis.__accazaAppCheckStatus||{},failed=Object.keys(st).some(function(k){return st[k]&&st[k].status==='failed';});var el=document.getElementById('posAppCheckWarn');if(!failed){if(el)el.remove();return;}if(!el){el=document.createElement('div');el.id='posAppCheckWarn';el.setAttribute('role','alert');el.style.cssText='background:#fdecea;border:1px solid #f5c2c0;color:#8a1f17;border-radius:6px;padding:0.35rem 0.55rem;font-size:0.78rem;margin:0.25rem 0;';bar.parentNode.insertBefore(el,bar);}el.textContent='This device failed its security check (App Check). Sales are kept on this device but may not sync. Reload the page; if it stays, tell a manager before taking more sales.';}
function renderOfflineUI(){if(window.__refreshWorkspaceStatus)window.__refreshWorkspaceStatus();renderAppCheckWarning();var el=document.getElementById('posOfflineBar');if(!el)return;var pend=(_offState.pending||0)+(_offState.syncing||0),failed=_offState.failed||0,click=' onclick="window.__showOfflineQueue()" title="View transaction sync queue"';if(_offState.error){el.innerHTML='<button'+click+' class="pz-btn" style="background:#fdecea;border:1px solid #f5c6c6;color:#c0392b;border-radius:6px;padding:0.25rem 0.6rem;font-size:0.74rem;font-weight:600;cursor:pointer;">⛔ Offline storage error</button>';}else if(window.__online===false){el.innerHTML='<button'+click+' class="pz-btn" style="background:#fdecea;border:1px solid #f5c6c6;color:#c0392b;border-radius:6px;padding:0.25rem 0.6rem;font-size:0.74rem;font-weight:600;cursor:pointer;">🔴 Offline · '+pend+' Pending Sync'+(failed?' · '+failed+' Failed':'')+'</button>';}else if(failed){el.innerHTML='<button'+click+' class="pz-btn" style="background:#fdecea;border:1px solid #f5c6c6;color:#c0392b;border-radius:6px;padding:0.25rem 0.6rem;font-size:0.74rem;font-weight:600;cursor:pointer;">🔴 '+failed+' Failed · Retry</button>';}else if(pend){el.innerHTML='<button'+click+' class="pz-btn" style="background:#fff8e1;border:1px solid #ffe0a3;color:#8a6d1b;border-radius:6px;padding:0.25rem 0.6rem;font-size:0.74rem;font-weight:600;cursor:pointer;">🟡 Syncing '+pend+' sale(s)…</button>';}else if(_offState.storageWarning){el.innerHTML='<button'+click+' class="pz-btn" style="background:#fff4e5;border:1px solid #f2c078;color:#8a5a00;border-radius:6px;padding:0.25rem 0.6rem;font-size:0.74rem;font-weight:600;cursor:pointer;">🟠 '+esc(_offState.storageWarning)+'</button>';}else{el.innerHTML='<button'+click+' class="pz-btn" style="background:#e8f5ec;border:1px solid #b8dfc4;color:#155724;border-radius:6px;padding:0.25rem 0.6rem;font-size:0.74rem;font-weight:600;cursor:pointer;">🟢 Online · Synced</button>';}}
function updateOfflineUI(){renderOfflineUI();refreshOfflineState();}
function checkPosStorageHealth(){var q;try{q=offlineQueue();}catch(e){_offState.error=String(e&&e.message||e);renderOfflineUI();return Promise.resolve(null);}if(!q.storageHealth)return Promise.resolve(null);return q.storageHealth().then(function(h){_offState.storageHealth=h;if(!h.writable){_offState.error='Browser storage is not writable. Online sales will use server recovery; offline sales are unavailable.';}else if(h.ratio!=null&&h.ratio>=.85){_offState.storageWarning='Browser storage is '+Math.round(h.ratio*100)+'% full. Synced POS records will be cleaned automatically.';}else{delete _offState.storageWarning;}renderOfflineUI();return h;}).catch(function(e){_offState.error=String(e&&e.message||e);renderOfflineUI();return null;});}
window.__showOfflineQueue=function(note){offlineQueue().all().then(function(rows){
  var old=document.getElementById('posSyncQueueMask');if(old)old.remove();
  var m=document.createElement('div');m.id='posSyncQueueMask';m.className='pz-mask show';
  var pending=rows.filter(function(r){return r.status==='pending'||r.status==='failed'||r.status==='syncing';}).length;
  var banner=note?'<div style="background:#e8f5ec;border:1px solid #b8dfc4;color:#155724;border-radius:6px;padding:0.5rem 0.7rem;font-size:0.78rem;line-height:1.4;margin-bottom:0.6rem;">'+esc(note)+'</div>':'';
  var label=pending?('Retry '+pending+' pending / failed now'):'Nothing to sync';
  var body=rows.length?rows.slice().reverse().map(function(r){var col=r.status==='synced'?'#155724':r.status==='failed'?'#c0392b':'#8a6d1b';return '<div style="border-bottom:1px solid #ddd;padding:0.55rem 0;"><div style="display:flex;justify-content:space-between;gap:1rem;"><b>'+esc((r.order&&r.order.id)||r.id)+'</b><b style="color:'+col+';">'+esc(r.status.toUpperCase())+'</b></div><div style="font-size:0.75rem;color:#666;">'+peso((r.order&&r.order.total)||0)+' · attempts '+(r.attempts||0)+'</div>'+(r.lastError?'<div style="font-size:0.72rem;color:#c0392b;margin-top:0.2rem;">'+esc(r.lastError)+'</div>':'')+(r.status==='failed'&&r.nextAttemptAt?'<div style="font-size:0.7rem;color:#666;">Retries automatically '+(Number(r.nextAttemptAt)<=Date.now()?'now':'at '+new Date(Number(r.nextAttemptAt)).toLocaleTimeString('en-PH',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Manila'}))+'</div>':'')+(r.status==='failed'?'<button class="pz-btn sec" data-sync-retry="'+esc(r.id)+'" style="margin-top:0.35rem;">Retry this sale</button>':'')+'</div>';}).join(''):'<p>No queued transactions.</p>';
  m.innerHTML='<div class="pz-modal" style="max-width:560px;"><div style="display:flex;justify-content:space-between;align-items:center;"><div class="pz-h">Transaction Sync Queue</div><button class="pz-btn sec" data-sync-close>✕</button></div><p style="font-size:0.78rem;color:#666;">Pending is stored on this device. Synced means Firebase confirmed it.</p>'+banner+'<div style="max-height:55vh;overflow:auto;">'+body+'</div><button class="pz-btn ok" data-sync-all style="width:100%;margin-top:0.8rem;">'+label+'</button></div>';
  document.body.appendChild(m);
  m.querySelector('[data-sync-close]').onclick=function(){m.remove();};
  var allBtn=m.querySelector('[data-sync-all]');
  allBtn.onclick=function(){
    if(!pending){alert('Nothing to sync.');return;}
    allBtn.disabled=true;allBtn.textContent='Working…';
    flushOfflineQueue().then(function(r){var q=offlineQueue();return(q.compactSynced?q.compactSynced().catch(function(){}):Promise.resolve()).then(function(){return r;});}).then(function(r){var msg;if(r&&r.offline){msg='Offline — sales stay queued on this device until the connection returns.';}else if(r&&r.busy){msg='A sync is already running — give it a moment, then reopen.';}else{var s=(r&&r.synced)||0,f=(r&&r.failed)||0;msg=(s?s+' sale(s) synced. ':'')+(f?f+' still failing — see the errors above. ':'')+((!s&&!f)?'All sales were already confirmed. ':'')+'Confirmed sales cleared from the queue.';}m.remove();window.__showOfflineQueue(msg);}).catch(function(e){m.remove();window.__showOfflineQueue('Could not complete sync: '+String((e&&e.message)||e));});
  };
  m.querySelectorAll('[data-sync-retry]').forEach(function(b){b.onclick=function(){offlineQueue().retry(this.getAttribute('data-sync-retry')).then(flushOfflineQueue).then(function(){m.remove();window.__showOfflineQueue('Retried sale.');});};});
});};
window.__flushOfflineQueue=flushOfflineQueue;
window.__reportPosSyncHealth=function(force){
  if(!window.AccazaPosSyncHealth)return Promise.resolve(null);
  // Shift close is a money-control boundary. Never let an asynchronous queue refresh
  // report the previous in-memory count after the durable queue has already emptied.
  if(force===true)return offlineQueue().summary().then(function(s){_offState=s;renderOfflineUI();return window.AccazaPosSyncHealth.report(s,true);});
  return window.AccazaPosSyncHealth.report(_offState,false);
};
window.__posOfflineState=function(){return _offState;};
function posMethods(){
  var pm=(window.__posSettings&&window.__posSettings.payMethods);
  if(!pm||!pm.length)pm=[{name:'Cash',active:true,cash:true},{name:'Bank Transfer',active:true,cash:false,verificationPolicy:'cashier_manager'},{name:'GCash',active:true,cash:false,verificationPolicy:'cashier_manager'},{name:'PayMaya',active:true,cash:false,verificationPolicy:'cashier_manager'}];
  return pm;
}
function posMethod(name){return posMethods().find(function(m){return String(m&&m.name||'').toLowerCase()===String(name||'').toLowerCase();})||{};}
function defaultPaymentAccountIds(method){var keys=[String(method&&method.name||'').toLowerCase()].concat(Array.isArray(method&&method.aliases)?method.aliases.map(function(x){return String(x||'').toLowerCase();}):[]),ids=[];Object.keys(paymentAccountsMap).forEach(function(id){var a=paymentAccountsMap[id]||{},name=String(a.name||'').toLowerCase(),feeds=Array.isArray(a.feedMethods)?a.feedMethods:[];if(feeds.some(function(x){return keys.indexOf(String(x).toLowerCase())>-1;}))ids.push(id);else if(keys.some(function(key){return key==='bank transfer'&&(name==='bdo'||name==='union bank')||key==='gcash'&&(name==='g-cash'||name==='gcash')||key==='paymaya'&&/paymaya|maya/.test(name);} ))ids.push(id);});return ids;}
function paymentAccountIds(method){var m=posMethod(method),ids=Array.isArray(m.accountIds)?m.accountIds.filter(function(id){return paymentAccountsMap[id]&&paymentAccountsMap[id].active!==false;}):defaultPaymentAccountIds(m);return ids.filter(function(id,i){return ids.indexOf(id)===i;});}
function paymentAccountOptions(method){return paymentAccountIds(method).map(function(id){return{id:id,name:(paymentAccountsMap[id]&&paymentAccountsMap[id].name)||id};});}
function resolvedPayment(method,accountId,amount,ref){var opts=paymentAccountOptions(method),chosen=opts.find(function(a){return a.id===accountId;})||(opts.length===1?opts[0]:null);if(!chosen)return null;return{method:method+' · '+chosen.name,paymentMethod:method,receivingAccountId:chosen.id,receivingAccountName:chosen.name,amount:Number(amount)||0,tendered:0,change:0,ref:String(ref||'').trim()};}
function directPaymentRows(payments){return(payments||[]).filter(function(p){var m=String(p&&p.method||'').trim().toLowerCase();return m&&m!=='cash'&&m!=='grabfood'&&m!=='foodpanda';});}
function defaultPaymentVerificationPolicy(method){return /gcash|maya/i.test(String(method||''))?'cashier_manager':'manager_only';}
function paymentVerificationPolicy(payments){var direct=directPaymentRows(payments),methods=posMethods();if(!direct.length)return null;return direct.some(function(p){var base=p.paymentMethod||p.method,row=methods.find(function(m){return String(m&&m.name||'').trim().toLowerCase()===String(base||'').trim().toLowerCase();}),policy=row&&row.verificationPolicy;return (policy==='cashier_manager'||policy==='manager_only'?policy:defaultPaymentVerificationPolicy(base))==='manager_only';})?'manager_only':'cashier_manager';}
function posActiveMethods(){return posMethods().filter(function(m){return m.active!==false&&(!(window.__posShift&&window.__posShift.floatSource==='cashless')||!isCashMethod(m.name));});}
function isCashMethod(name){if(String(name||'').trim().toLowerCase()==='cash')return true;var m=posMethods().filter(function(x){return x.name===name;})[0];return m?!!m.cash:false;}
window.__isCashMethod=isCashMethod;
function init(){
  var a=A();
  window.__online=(typeof navigator!=='undefined')?navigator.onLine:true;
  a.subscribe('posSettings', function(s){ window.__posSettings=s.val()||{}; if(document.getElementById('posPay'))renderPosCart(); if(isTab('inventory'))renderInventory(); if(isTab('purchases'))renderPurchases(); if(isTab('recipes')&&!recipeEditing)renderRecipes(); updateCostBadge(); });
  a.subscribe('taxSettings', function(s){ window.__taxSettings=s.val()||{}; });
  a.subscribe('cfAccounts',function(s){paymentAccountsMap=s.val()||{};if(document.getElementById('posPay'))renderPosCart();});
  a.subscribe('booksChart',function(s){booksChartMap=s.val()||{};if(isTab('purchases'))renderPurchases();});
  a.subscribe('.info/connected', function(sn){ window.__online=(sn.val()===true); updateOfflineUI(); if(window.__online) flushOfflineQueue(); });
  try{ window.addEventListener('online', function(){ window.__online=true; updateOfflineUI(); flushOfflineQueue(); }); window.addEventListener('offline', function(){ window.__online=false; updateOfflineUI(); }); }catch(e){}
  // Signing in again needs a connection, so a reload without signal would close the till mid-shift.
  window.addEventListener('beforeunload',function(event){if(window.__online===false&&window.__posShift){event.preventDefault();event.returnValue='';}});
  checkPosStorageHealth();
  flushOfflineQueue();
  // Audit REL-01: retry failed sales that are due, every 30 s while online and visible.
  if(!window.__posQueueRetryTimer)window.__posQueueRetryTimer=setInterval(function(){if(window.__online===false||document.hidden)return;flushOfflineQueue({due:true});},30000);
  a.subscribe('availability', function(s){ posAvailMap=s.val()||{}; if(isTab('pos')&&document.getElementById('posItems'))drawPosItems(); });
  a.subscribe('inventory', function(s){ inventoryMap=s.val()||{}; window.inventoryMap=inventoryMap; if(isTab('inventory'))renderInventory(); if(isTab('recipes')&&!recipeEditing)renderRecipes(); updateLowStockBadge(); updateCostBadge(); });
  a.subscribe('inventorySku', function(s){ inventorySkuMap=s.val()||{}; if(isTab('inventory'))renderInventory(); if(isTab('purchases'))renderPurchases(); });
  a.subscribe('inventoryMovements', function(s){ inventoryMovementsMap=s.val()||{}; if(isTab('inventory'))renderInventory(); });
  a.subscribe('purchaseInvoices', function(s){ purchaseInvoicesMap=s.val()||{}; if(isTab('purchases'))renderPurchases(); });
  a.subscribe('shifts', function(s){ purchaseShiftMap=s.val()||{}; if(isTab('purchases'))renderPurchases(); });
  a.subscribe('pettyCashVouchers', function(s){ purchaseFundAdvanceMap=s.val()||{}; if(isTab('purchases'))renderPurchases(); });
  a.subscribe('suppliers', function(s){ supplierMap=s.val()||{}; window.__accazaSuppliers=supplierMap;if(!window.__supplierLegacyInitRequested&&a.manageSupplier){window.__supplierLegacyInitRequested=true;a.manageSupplier({action:'initialize_legacy'}).catch(function(){window.__supplierLegacyInitRequested=false;});} if(isTab('purchases'))renderPurchases(); });
  a.subscribe('packagingRules', function(s){ packagingRulesMap=s.val()||{}; if(isTab('recipes')&&!recipeEditing)renderRecipes(); updateCostBadge(); });
  a.subscribe('menuItems', function(){ if(isTab('recipes')&&!recipeEditing)renderRecipes(); updateCostBadge(); });
  a.subscribe('categories', function(){ if(isTab('recipes')&&!recipeEditing)renderRecipes(); });
  a.subscribe('optionGroups', function(){ if(isTab('recipes')&&!recipeEditing)renderRecipes(); updateCostBadge(); });
  a.subscribe('recipes', function(s){ recipesMap=s.val()||{}; if(isTab('recipes')&&!recipeEditing)renderRecipes(); if(isTab('inventory'))renderInventory(); if(isTab('purchases'))renderPurchases(); updateCostBadge(); });
  a.subscribe('optionRecipes', function(s){ var raw=s.val()||{}; var m={}; Object.keys(raw).forEach(function(k){var v=raw[k]||{}; var lb=v.label||k; m[lb]=v;}); optRecipesMap=m; if(isTab('recipes')&&!recipeEditing)renderRecipes(); if(isTab('inventory'))renderInventory(); if(isTab('purchases'))renderPurchases(); });
  a.subscribe('internalUsage', function(s){ usageMap=s.val()||{}; if(isTab('usage'))renderUsage(); });
  a.subscribe('usageTypes', function(s){ usageTypesMap=s.val()||{}; if(isTab('usage'))renderUsage(); });
  a.subscribe('bakingProducts', function(s){ window.__accazaBakingProducts=s.val()||{}; if(isTab('baking')&&window.__accazaRenderBaking)window.__accazaRenderBaking(); });
  a.subscribe('batchCards', function(s){ window.__accazaBatchCards=s.val()||{}; if(isTab('baking')&&window.__accazaRenderBaking)window.__accazaRenderBaking(); });
  a.subscribe('channelPrices', function(s){ channelPricesMap=s.val()||{}; if(isTab('channelpricing')&&window.__accazaRenderChannelPricing)window.__accazaRenderChannelPricing(); });
  a.subscribe('activeOrders', function(s){ onlineOrdersMap=s.val()||{}; sqOnOrdersChanged(); if(isTab('pos')){updatePosOrderCounts();if(posView==='online')renderOnlineOrders();if(posView==='active')renderActiveOrders();} });
  a.subscribe('activeQrTickets', function(s){ qrTicketsMap=s.val()||{};notifyNewQrTickets();if(isTab('pos')){updatePosOrderCounts();if(posView==='qr')renderQrOrders();} });
  a.subscribe('posSettings', function(s){ var v=s.val(); if(v)posMeta=Object.assign({vat:false,vatRate:12},v); });
  ensureModals();
}
function isTab(name){var el=document.getElementById('tab-'+name);return el&&el.style.display!=='none';}

window.__accazaRegisterModule('pos',function(name){ if(name==='pos'){buildPOS();} if(name==='inventory')renderInventory(); if(name==='purchases')renderPurchases(); if(name==='recipes'){recipeEditing=false;renderRecipes();} if(name==='usage')renderUsage(); if(name==='baking'&&window.__accazaRenderBaking)window.__accazaRenderBaking(); if(name==='dedupe')renderDedupe(); });
