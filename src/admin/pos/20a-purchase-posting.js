/* One preview authority for a purchase line, used by the full render and by live typing, so an
   expense or equipment line never shows the stock average-cost wording. Plain text; callers escape. */
function purchaseLinePreview(ln,c){
  if(!c)return '';
  if(ln.mode==='asset')return 'Fixed asset · '+peso(c.lineTotal)+' · '+num(Number(ln.qty)||0)+' card(s) created after posting';
  if(ln.mode==='expense')return 'Expense · '+peso(c.lineTotal)+(ln.expenseAccount?' · charged to '+ln.expenseAccount:'')+' · no inventory created';
  var change=purchaseCostChange(ln,c);
  return (change?'⚠ Check cost: '+purchaseCostChangeText(change)+' · ':'')+'+'+num(c.stockAdd)+' '+c.stockUnit+' · new avg '+peso(c.newCost)+'/'+c.stockUnit+' · line '+peso(c.lineTotal);
}
/* Unit cost check (Danilo, 31 Dec 2026): a wrong pack size or unit once booked tissue at 591 times its
   cost and straws at 6 times. A stock line whose cost per unit is more than 50% above or below the
   item's current cost shows a warning sign and asks for a reason before posting. It never blocks. */
function unitCostText(n){return '₱'+(Number(n)||0).toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:n<1?4:2});}
function purchaseCostChange(ln,c){
  if(!c||!c.inv||ln.mode==='new'||!(c.stockAdd>0)||!(c.lineTotal>0)||!(c.oldCost>0))return null;
  var cost=c.lineTotal/c.stockAdd,ratio=cost/c.oldCost;if(ratio>=0.5&&ratio<=1.5)return null;
  return {itemId:ln.ing,itemName:c.inv.name||'',unit:c.stockUnit,before:c.oldCost,entered:Math.round(cost*1000000)/1000000,ratio:ratio};
}
function purchaseCostChangeText(x){return unitCostText(x.entered)+' per '+(x.unit||'unit')+', current cost '+unitCostText(x.before)+' ('+(x.ratio>=2?num(Math.round(x.ratio*10)/10)+' times higher':Math.round(Math.abs(x.ratio-1)*100)+'% '+(x.ratio>1?'higher':'lower'))+')';}
function purchaseCostChanges(lines){return lines.map(function(ln){return purchaseCostChange(ln,purchCalc(ln));}).filter(Boolean);}
function purchaseCostWarning(changes){return '⚠ Check the quantity, unit and amount:\n'+changes.map(function(x){return '• '+x.itemName+': '+purchaseCostChangeText(x);}).join('\n');}
function purchUpdatePrev(){
  var P=window.__purch; if(!P)return; var tot=0;
  P.lines.forEach(function(ln,i){var c=purchCalc(ln);if(c)tot+=c.lineTotal;var el=document.querySelector('[data-pprev="'+i+'"]');if(el){el.textContent=purchaseLinePreview(ln,c);el.style.color=purchaseCostChange(ln,c)?'#a8321e':'';}});
  var t=document.getElementById('purTotal');if(t)t.textContent=peso(Math.round((tot+Math.max(0,Number(P.inputVat)||0))*100)/100);
}
/* A retry must be the same purchase: stock lines post under fixed numbers, so changed lines would move stock
   that the saved purchase does not show. Once a payment or bill is linked, the settlement must match too. */
function purchaseLinked(p){return !!(p&&(p.payableId||p.paymentMovementId||p.fundingMovementId));}
function purchaseContent(p,settled){return JSON.stringify([(Number(p.total)||0).toFixed(2),Object.values(p.lines||[]).map(function(l){return [l.itemId||l.itemName||'',(Number(l.qty)||0).toFixed(5),(Number(l.total)||0).toFixed(2)];}),settled?[p.payMode||'',p.accountId||'',p.purchaseAdvanceId||'']:'']);}
function postPurchases(){
  if(window.__purchPosting)return; var P=window.__purch; if(!P)return;
  /* No payment option is preselected and "Invoice pending" (2090 GRNI) is retired for new purchases (5 Nov 2026):
     an unpaid delivery is a normal supplier bill (On account), as in Xero/QuickBooks. Checked before any stock posts. */
  if(['paid','account','owner_funded','advance'].indexOf(P.pay)<0){alert('Choose how this purchase is settled: Paid now, On account, Paid personally by owner/partner, or Apply supplier advance. Not paid yet? Choose On account.');return;}
  var masterSupplier=purchaseSupplierById(P.supplierId);if(!masterSupplier){alert('Select an active supplier from the shared supplier database.');return;}P.supplier=masterSupplier.name;
  var lines=P.lines.filter(function(ln){return (ln.mode==='asset'?(ln.assetName||'').trim():ln.mode==='expense'?(ln.expenseDescription||'').trim():(ln.mode==='new'?(ln.newName||'').trim():ln.ing))&&(Number(ln.qty)||0)>0;});
  if(!lines.length){alert('Add at least one line with an item and a quantity.');return;}
  /* Danilo, 15 Nov 2026: a purchase may never open a second record for an item already in stock.
     This runs before the account-mapping prompt below, so a refused line cannot rewrite the existing
     item's accounts on its way through. */
  for(var di=0;di<lines.length;di++)if(lines[di].mode==='new'){
    var dup=invItemByName(lines[di].newName);
    if(dup){alert(ingIsArchived(dup)?'“'+dup.name+'” is already a stock item, currently archived. Restore it under Stock Items, then choose it on this line.':'“'+dup.name+'” is already a stock item ('+inventoryTypeLabel(ingType(dup))+'). Choose it as an existing item on this line instead of recording it again.');return;}
  }
  var purchaseByName={};ings().forEach(function(x){purchaseByName[invNameKey(x.name)]=x;});
  var missingMapping=null;
  for(var mi=0;mi<lines.length;mi++)if(lines[mi].mode==='new'){
    var pendingLine=lines[mi],matchedItem=purchaseByName[invNameKey(pendingLine.newName)]||null,accounts=matchedItem?invItemAccounts(matchedItem):{inventoryAccount:pendingLine.newInventoryAccount||'',costAccount:pendingLine.newCostAccount||''};
    if(!validPurchaseAccounts(accounts.inventoryAccount,accounts.costAccount)){missingMapping={line:pendingLine,item:matchedItem};break;}
  }
  if(missingMapping){promptPurchaseItemMapping(missingMapping.line,missingMapping.item).then(function(){renderPurchases();postPurchases();}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0)alert('Could not save the item mapping: '+((e&&e.message)||e));});return;}
  for(var i=0;i<lines.length;i++){
    var line=lines[i],c0=purchCalc(line);if(line.mode==='asset'){var aq=Number(line.qty)||0,unitAssetCost=c0&&aq>0?c0.lineTotal/aq:0;if(!Number.isInteger(aq)||aq<1||aq>100){alert('Equipment quantity must be a whole number from 1 to 100.');return;}if(!c0||!(c0.lineTotal>0)){alert('Equipment needs a cost greater than zero.');return;}if(!(Number(line.assetLifeMonths)>=1)){alert('Enter the equipment useful life in months.');return;}if((Number(line.assetSalvage)||0)<0||(Number(line.assetSalvage)||0)>=unitAssetCost){alert('Salvage value per asset must be zero or less than its unit cost.');return;}if(!(line.assetInServiceDate||P.date)){alert('Enter the in-service date.');return;}if(!(line.assetLocation||'').trim()||!(line.assetCustodian||'').trim()){alert('Enter the equipment location and custodian.');return;}continue;}if(line.mode==='expense'){if(!purchaseExpenseAccount(line.expenseAccount)){alert('Choose an active 6000-series operating-expense account for every one-time expense. Cash Over / Short is controlled separately.');return;}if(!c0||!(c0.lineTotal>0)){alert('A one-time expense needs a quantity and cost greater than zero.');return;}continue;}if(!c0||!(c0.stockAdd>0)){alert('A stock line has an invalid quantity/unit — check the measures.');return;}
    if(line.mode==='new'&&inventoryIsRecipeType(line.newType)&&!(line.brand||'').trim()){alert('Enter the first approved brand for new recipe item “'+((line.newName||'').trim()||'unnamed item')+'”.');return;}
    if(line.mode!=='new'&&recipeUsesInventory(line.ing)){var validSku=inventorySkuMap[line.skuId];if(!validSku||validSku.masterId!==line.ing||validSku.active===false){alert('Select an active approved brand for recipe item “'+((inventoryMap[line.ing]||{}).name||line.ing)+'” before receiving this purchase. If it is really a cleaning or office supply, change its type under Stock Items instead.');return;}}
  }
  if(P.pay==='paid'){ var availableAccounts=(window.__cf&&window.__cf.accounts?window.__cf.accounts():[]).filter(function(x){return !x.disabled;});if(!availableAccounts.length){alert('No available Balance Sheet cash account. Choose another payment option.');return;} if(!P.acct||!availableAccounts.some(function(x){return x.id===P.acct;}))P.acct=availableAccounts[0].id; }
  if(P.pay==='advance'&&!P.advanceId){alert('Select an approved advance payment for this supplier.');return;}
  if(P.pay==='advance'&&!openPurchaseAdvances(P.supplierId,P.supplier).some(function(x){return x.id===P.advanceId;})){alert('The selected advance is unavailable or belongs to another supplier. Refresh and select the correct supplier advance.');return;}
  if(P.pay==='owner_funded'&&!(P.ownerName||'').trim()){alert('Enter the owner or partner who paid personally.');return;}
  if(P.pay==='owner_funded'&&!(A()&&A().postFinancialCommand)){alert('Owner/partner funding service is not ready. Refresh the portal and try again.');return;}
  if(P.pay==='account'&&!(A()&&A().reconcilePurchasePayable)){ alert('Purchase liability service is not ready. Refresh the portal and try again.'); return; }
  /* Confirmed once per content: a retry after stock posted (which moves the average cost) keeps the first answer. */
  var costKey=JSON.stringify(lines.map(function(ln){var c=purchCalc(ln);return [ln.mode,ln.ing,c&&c.stockAdd,c&&c.lineTotal];})),costChecked=P.costCheck&&P.costCheck.key===costKey?P.costCheck:null,costChanges=costChecked?[]:purchaseCostChanges(lines);
  if(costChanges.length){
    F().run({title:'⚠ Unit cost changed',subtitle:purchaseCostWarning(costChanges),submitLabel:'Cost is correct, post',fields:[{name:'reason',label:'Why is the cost different?',required:true,maxLength:200,placeholder:'For example: supplier raised the price'}]}).then(function(v){P.costCheck={key:costKey,reason:v.reason,items:costChanges.map(function(x){return {itemId:x.itemId,itemName:x.itemName,before:x.before,entered:x.entered};})};postPurchases();}).catch(function(){});return;
  }
  /* a "new" line whose name already exists (or repeats within this invoice) blends into that item — no duplicate SKU */
  var byName={}; ings().forEach(function(x){byName[invNameKey(x.name)]=x.id;});
  window.__purchPosting=true;
  var a=A(),retry=!!P.invoiceId,linked=false; var invoiceId=P.invoiceId||(P.invoiceId=uid('pinv_')); var date=P.date||window.AccazaDate.key(), effectiveRef=(P.ref||'').trim(); /* blank = no supplier reference; the server gives the purchase its PUR number when it is entered */
  var updates={}, seedUpdates={}, invTotal=0, receiptIds=[], invoiceLines=[], agg={}, newByName={}, newSkuByKey={};
  lines.forEach(function(ln,lineIndex){
    if(ln.mode==='asset'){var ac=purchCalc(ln),assetQty=Number(ln.qty)||0;invTotal+=ac.lineTotal;invoiceLines.push({lineType:'fixed_asset',itemName:(ln.assetName||'').trim(),assetCategory:ln.assetCategory==='furniture'?'furniture':'equipment',qty:assetQty,unit:'asset',unitCost:Math.round((ac.lineTotal/assetQty)*100)/100,total:ac.lineTotal,usefulLifeMonths:Math.round(Number(ln.assetLifeMonths)||0),depreciationMethod:'straight-line',salvagePerUnit:Math.round((Number(ln.assetSalvage)||0)*100)/100,inServiceDate:ln.assetInServiceDate||date,location:(ln.assetLocation||'').trim(),custodian:(ln.assetCustodian||'').trim()});return;}
    if(ln.mode==='expense'){var ec=purchCalc(ln),expenseQty=Number(ln.qty)||0,expenseName=(ln.expenseDescription||'').trim();invTotal+=ec.lineTotal;invoiceLines.push({lineType:'expense',itemName:expenseName,expenseAccount:ln.expenseAccount,qty:expenseQty,unit:'use',unitCost:expenseQty>0?Math.round((ec.lineTotal/expenseQty)*100000)/100000:0,total:ec.lineTotal});return;}
    var requestedNew=ln.mode==='new';
    if(ln.mode==='new'){ var mt=byName[invNameKey(ln.newName)]; if(mt)ln=Object.assign({},ln,{mode:'existing',ing:mt}); }
    var c=purchCalc(ln); var ingId=ln.ing; var nm;
    if(ln.mode==='new'){
      var nk=invNameKey(ln.newName);
      if(newByName[nk]){ ingId=newByName[nk]; }
      else { ingId='ing_'+invoiceId+'_'+lineIndex; newByName[nk]=ingId; agg[ingId]={before:0,oldCost:0,stock:0,value:0,newItem:true,recipeItem:inventoryIsRecipeType(ln.newType),name:(ln.newName||'').trim(),unit:ln.newUnit||'',type:ln.newType||'base',inventoryAccount:ln.newInventoryAccount||'',costAccount:ln.newCostAccount||''}; }
      agg[ingId].stock+=c.stockAdd; agg[ingId].value+=c.lineTotal; nm=(ln.newName||'').trim();
    } else {
      var inv=inventoryMap[ingId]||{}; nm=inv.name||'';
      if(!agg[ingId])agg[ingId]={before:Number(inv.stock)||0,oldCost:Number(inv.cost)||0,stock:0,value:0};
      agg[ingId].stock+=c.stockAdd; agg[ingId].value+=c.lineTotal;
    }
    var rid='rcpt_'+invoiceId+'_'+lineIndex; receiptIds.push(rid); invTotal+=c.lineTotal;
    var lineUnitCost=(c.stockAdd>0?Math.round((c.lineTotal/c.stockAdd)*100000)/100000:0);
    var selectedSku=inventorySkuMap[ln.skuId]&&inventorySkuMap[ln.skuId].masterId===ingId&&inventorySkuMap[ln.skuId].active!==false?inventorySkuMap[ln.skuId]:null;
    var skuId=selectedSku?ln.skuId:'', skuBrand=selectedSku?(selectedSku.brand||''):(ln.brand||'').trim();
    if(requestedNew&&!selectedSku&&skuBrand){selectedSku=activeSkusFor(ingId).filter(function(s){return uNorm(s.brand)===uNorm(skuBrand);})[0]||null;if(selectedSku)skuId=selectedSku.id;}
    var needsNewSku=requestedNew&&inventoryIsRecipeType(ln.newType)&&!skuId;
    if(needsNewSku&&skuBrand){var skuKey=ingId+'::'+uNorm(skuBrand);skuId=newSkuByKey[skuKey]||('sku_'+invoiceId+'_'+lineIndex);newSkuByKey[skuKey]=skuId;updates['inventorySku/'+skuId]={masterId:ingId,brand:skuBrand,supplierId:P.supplierId,supplier:(P.supplier||'').trim(),purchaseUnit:c.recvUnit,packSize:null,purchaseCost:null,convToBase:1,costPerBase:lineUnitCost,active:true,priority:activeSkusFor(ingId).length,branchAvail:['main'],seededFrom:'purchase',createdAt:Date.now(),updatedAt:Date.now()};}
    if(requestedNew&&inventoryMap[ingId])seedUpdates['inventory/'+ingId+'/recipeItem']=inventoryIsRecipeType(ln.newType);
    updates['stockReceipts/'+rid]={ing:ingId,skuId:skuId,skuBrand:skuBrand,name:nm,unit:c.stockUnit,qty:c.stockAdd,recvQty:c.qty,recvUnit:c.recvUnit,unitCost:lineUnitCost,total:c.lineTotal,supplierId:P.supplierId,supplier:(P.supplier||'').trim(),brand:skuBrand,ref:effectiveRef,date:date,receivedBy:(P.by||'').trim(),payMode:P.pay,invoiceId:invoiceId,ts:Date.now()};
    /* P2: a batch/lot per line for expiry + brand tracking (does NOT drive costing — WAC pool stays authoritative) */
    var bid='bat_'+invoiceId+'_'+lineIndex; updates['inventoryBatch/'+bid]={skuId:skuId,masterId:ingId,brand:skuBrand,supplierId:P.supplierId,supplier:(P.supplier||'').trim(),qtyRecv:c.stockAdd,qtyRemaining:c.stockAdd,unit:c.stockUnit,unitCost:lineUnitCost,recvDate:date,expiry:(ln.expiry||''),lot:(ln.lot||''),branch:'main',source:'purchase',invoiceId:invoiceId,receiptId:rid,createdAt:Date.now()};
    invoiceLines.push({receiptId:rid,itemId:ingId,itemName:nm,recipeItem:requestedNew?inventoryIsRecipeType(ln.newType):recipeUsesInventory(ingId),skuId:skuId,skuBrand:skuBrand,qty:c.stockAdd,unit:c.stockUnit,unitCost:lineUnitCost,total:c.lineTotal});
  });
  var movementRows=[];
  Object.keys(agg).forEach(function(id){ var g=agg[id];
    if(g.newItem){ var ni={name:g.name,unit:g.unit,type:g.type,recipeItem:g.recipeItem===true,inventoryAccount:g.inventoryAccount,costAccount:g.costAccount,stock:0,cost:0,reorder:0,updatedAt:Date.now()}; if(g.type==='consumable'){ni.serves='both';ni.size='';ni.qtyPerOrder=1;} seedUpdates['inventory/'+id]=ni; }
    movementRows.push({movementId:movementId('purchase',invoiceId,id),itemId:id,type:'purchase',qty:Math.round(g.stock*1000000)/1000000,unitCost:g.stock>0?Math.round((g.value/g.stock)*1000000)/1000000:0,sourceType:'purchase-invoice',sourceId:invoiceId,note:(P.supplier||'Supplier')+(effectiveRef?' · '+effectiveRef:''),actorName:(P.by||'').trim()||'Admin',occurredAt:Date.now()});
  });
  invTotal=Math.round(invTotal*100)/100;
  var inputVat=Math.max(0,Math.round((Number(P.inputVat)||0)*100)/100);if(inputVat>0){if(inputVat>=invTotal){window.__purchPosting=false;alert('Input VAT must be less than the line amounts. Enter the line costs net of VAT and the VAT shown on the supplier invoice.');return;}invTotal=Math.round((invTotal+inputVat)*100)/100;}
  if(P.pay==='paid'){var selectedCash=((window.__cf&&window.__cf.accounts&&window.__cf.accounts())||[]).find(function(x){return x.id===P.acct;});if(!selectedCash||selectedCash.disabled){window.__purchPosting=false;alert('Choose an available cash account. Register Cash Float cannot be used for purchases.');return;}if(invTotal>(Number(selectedCash.balance)||0)+0.009){window.__purchPosting=false;alert('Purchase total '+peso(invTotal)+' exceeds available '+selectedCash.name+' of '+peso(selectedCash.balance)+'. The protected cash float cannot cover the difference.');return;}}
  updates['purchaseInvoices/'+invoiceId]={supplierId:P.supplierId,supplier:(P.supplier||'').trim(),ref:effectiveRef,date:date,due:(P.pay==='account'?(P.due||''):''),by:(P.by||'').trim(),description:(P.description||'').trim(),payMode:P.pay,ownerName:(P.pay==='owner_funded'?(P.ownerName||'').trim():''),ownerTreatment:(P.pay==='owner_funded'?(P.ownerTreatment==='reimburse'?'reimburse':'capital'):''),accountId:(P.pay==='paid'?P.acct:''),purchaseAdvanceId:(P.pay==='advance'?P.advanceId:''),payableId:'',total:invTotal,inputVat:inputVat,lineCount:lines.length,expenseLineCount:invoiceLines.filter(function(x){return x.lineType==='expense';}).length,lines:invoiceLines,receiptIds:receiptIds,movementIds:movementRows.map(function(x){return x.movementId;}),ts:Date.now(),schemaVersion:2};
  /* New item shells must exist before the server can post their first movement. Movement IDs make retries safe. */
  if(costChecked)updates['purchaseInvoices/'+invoiceId].costCheck={reason:costChecked.reason,items:costChecked.items};
  (retry?a.get(a.ref(a.db,'purchaseInvoices/'+invoiceId)).then(function(s){return s.val();}):Promise.resolve(null)).then(function(saved){
    linked=purchaseLinked(saved);
    if(saved&&purchaseContent(saved,linked)!==purchaseContent(updates['purchaseInvoices/'+invoiceId],linked))throw new Error('this purchase is already saved with different details. '+(linked?'It is in the purchase list: clear this entry and use Amend to change it.':'Put back the original items, quantities and amounts and post again, then use Amend to change it.')+' Nothing was added by this attempt');
    return a.manageSupplier({action:'validate',supplierId:P.supplierId,name:P.supplier});
  }).then(function(){return Object.keys(seedUpdates).length?a.update(a.ref(a.db),seedUpdates):null;}).then(function(){return postMovements(movementRows);}).then(function(){/* once the payment or bill is linked, the saved record and its links stay as they are */return linked?null:a.update(a.ref(a.db),updates);}).then(function(){
    if(P.pay==='paid'&&window.__cf&&window.__cf.postOut)return window.__cf.postOut({commandId:'purchase_cash_'+invoiceId,date:date,accountId:P.acct,amount:invTotal,party:(P.supplier||'').trim()||'Supplier',ref:effectiveRef,category:'Purchases',source:'purchase',linkId:invoiceId,note:lines.length+' item(s) received'});
    if(P.pay==='owner_funded'&&a.postFinancialCommand)return a.postFinancialCommand({action:'purchase_owner_funded',commandId:'purchase_owner_'+invoiceId,invoiceId:invoiceId,date:date,ownerName:(P.ownerName||'').trim(),ownerTreatment:P.ownerTreatment==='reimburse'?'reimburse':'capital'});
    if(P.pay==='advance'&&window.__cf&&window.__cf.postOut)return window.__cf.postOut({commandId:'purchase_cash_'+invoiceId,date:date,accountId:'',advanceId:P.advanceId,amount:invTotal,party:(P.supplier||'').trim()||'Supplier',ref:effectiveRef,category:'Purchases',source:'purchase',linkId:invoiceId,note:lines.length+' item(s) received from purchase cash advance'});
    if(P.pay==='account')return a.reconcilePurchasePayable({invoiceId:invoiceId,due:P.due||''});
    return null;
  }).then(function(){
    if(invoiceLines.some(function(x){return x.lineType==='fixed_asset';})){if(!a.manageFixedAsset)throw new Error('Fixed Asset registration service is unavailable. Refresh and retry this purchase.');return a.manageFixedAsset({action:'register_purchase',commandId:'fa_purchase_'+invoiceId,invoiceId:invoiceId});}
    return null;
  }).then(function(){
    if(window.__posLog)window.__posLog('purchase',(P.supplier||'Supplier'),lines.length+' line(s) · '+peso(invTotal)+(P.pay==='paid'?' · paid':P.pay==='owner_funded'?' · paid personally by '+(P.ownerName||'owner/partner')+' · '+(P.ownerTreatment==='reimburse'?'reimburse later':'capital contribution'):P.pay==='account'?' · on account':' · supplier advance'));
    window.__purchPosting=false; window.__purch=null; renderPurchases();
    var m=document.getElementById('purMsg'); if(m)m.textContent='✓ Posted '+lines.length+' purchase line(s), invoice total '+peso(invTotal)+' at '+new Date().toLocaleTimeString();
    alert('Purchase posted. Stock, expense, and fixed-asset treatments were linked to the same Finance Books entry. ✅');
  }).catch(function(e){ window.__purchPosting=false; alert('Purchase post FAILED: '+((e&&e.message)||e)+'. The same invoice is safe to retry; inventory movements cannot double-post.'); });
}
