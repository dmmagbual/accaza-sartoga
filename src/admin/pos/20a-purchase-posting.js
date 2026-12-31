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
function purchaseTyped(P){return JSON.stringify([P.supplierId,P.ref,P.date,P.due,P.pay,P.inputVat,P.lines]);}
function postPurchases(){
  if(window.__purchPosting)return; var P=window.__purch; if(!P)return;
  /* An attempt whose answer never came back is finished exactly as it was sent, before any other check: the
     item it created, the advance it used or the cost it moved would otherwise stop its own retry. */
  if(P.pending){if(P.pending.typed!==purchaseTyped(P)&&!confirm('Your first attempt was not confirmed, so it will be finished exactly as you first entered it. Changes made since then are not included; use Amend afterwards.\n\nFinish it now?'))return;sendPurchase(P,P.pending);return;}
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
  /* Confirmed once per content: a retry after stock posted (which moves the average cost) keeps the first answer. */
  var costKey=JSON.stringify(lines.map(function(ln){var c=purchCalc(ln);return [ln.mode,ln.ing,c&&c.stockAdd,c&&c.lineTotal];})),costChecked=P.costCheck&&P.costCheck.key===costKey?P.costCheck:null,costChanges=costChecked?[]:purchaseCostChanges(lines);
  if(costChanges.length){
    F().run({title:'⚠ Unit cost changed',subtitle:purchaseCostWarning(costChanges),submitLabel:'Cost is correct, post',fields:[{name:'reason',label:'Why is the cost different?',required:true,maxLength:200,placeholder:'For example: supplier raised the price'}]}).then(function(v){P.costCheck={key:costKey,reason:v.reason,items:costChanges.map(function(x){return {itemId:x.itemId,itemName:x.itemName,before:x.before,entered:x.entered};})};postPurchases();}).catch(function(){});return;
  }
  /* The entry number is kept for every attempt, so a retry continues the same purchase and cannot post twice.
     Blank reference = no supplier reference; the server gives the purchase its PUR number when it is entered. */
  var invoiceId=P.invoiceId||(P.invoiceId=uid('pinv_')),date=P.date||window.AccazaDate.key(),invTotal=0;
  var entryLines=lines.map(function(ln){
    var c=purchCalc(ln);invTotal+=c.lineTotal;
    if(ln.mode==='asset')return {lineType:'fixed_asset',itemName:(ln.assetName||'').trim(),assetCategory:ln.assetCategory==='furniture'?'furniture':'equipment',qty:Number(ln.qty)||0,total:c.lineTotal,usefulLifeMonths:Math.round(Number(ln.assetLifeMonths)||0),salvagePerUnit:Math.round((Number(ln.assetSalvage)||0)*100)/100,inServiceDate:ln.assetInServiceDate||date,location:(ln.assetLocation||'').trim(),custodian:(ln.assetCustodian||'').trim()};
    if(ln.mode==='expense')return {lineType:'expense',itemName:(ln.expenseDescription||'').trim(),expenseAccount:ln.expenseAccount,qty:Number(ln.qty)||0,total:c.lineTotal};
    var sku=inventorySkuMap[ln.skuId],row={stockQty:c.stockAdd,qty:c.qty,recvUnit:c.recvUnit,total:c.lineTotal,expiry:ln.expiry||'',lot:ln.lot||'',brand:(ln.brand||'').trim()};
    if(ln.mode==='new')row.newItem={name:(ln.newName||'').trim(),unit:ln.newUnit||'',type:ln.newType||'base',inventoryAccount:ln.newInventoryAccount||'',costAccount:ln.newCostAccount||''};
    else{row.itemId=ln.ing;row.skuId=sku&&sku.masterId===ln.ing&&sku.active!==false?ln.skuId:'';}
    return row;
  });
  invTotal=Math.round(invTotal*100)/100;
  var inputVat=Math.max(0,Math.round((Number(P.inputVat)||0)*100)/100);if(inputVat>0){if(inputVat>=invTotal){alert('Input VAT must be less than the line amounts. Enter the line costs net of VAT and the VAT shown on the supplier invoice.');return;}invTotal=Math.round((invTotal+inputVat)*100)/100;}
  if(P.pay==='paid'){var selectedCash=((window.__cf&&window.__cf.accounts&&window.__cf.accounts())||[]).find(function(x){return x.id===P.acct;});if(!selectedCash||selectedCash.disabled){alert('Choose an available cash account. Register Cash Float cannot be used for purchases.');return;}if(invTotal>(Number(selectedCash.balance)||0)+0.009){alert('Purchase total '+peso(invTotal)+' exceeds available '+selectedCash.name+' of '+peso(selectedCash.balance)+'. The protected cash float cannot cover the difference.');return;}}
  sendPurchase(P,{typed:purchaseTyped(P),total:invTotal,entry:{action:'save',invoiceId:invoiceId,supplierId:P.supplierId,ref:(P.ref||'').trim(),date:date,due:P.due||'',by:(P.by||'').trim(),description:(P.description||'').trim(),payMode:P.pay,accountId:P.acct||'',advanceId:P.advanceId||'',ownerName:(P.ownerName||'').trim(),ownerTreatment:P.ownerTreatment==='reimburse'?'reimburse':'capital',inputVat:inputVat,lines:entryLines,costCheck:costChecked?{reason:costChecked.reason,items:costChecked.items}:null}});
}
function sendPurchase(P,attempt){
  var entry=attempt.entry,count=entry.lines.length;window.__purchPosting=true;
  saveStockEntry('savePurchase',entry).then(function(saved){
    if((entry.payMode==='paid'||entry.payMode==='advance')&&window.__cf&&window.__cf.retryBalances)window.__cf.retryBalances();
    if(window.__posLog)window.__posLog('purchase',(P.supplier||'Supplier'),count+' line(s) · '+peso(attempt.total)+(entry.payMode==='paid'?' · paid':entry.payMode==='owner_funded'?' · paid personally by '+(entry.ownerName||'owner/partner')+' · '+(entry.ownerTreatment==='reimburse'?'reimburse later':'capital contribution'):entry.payMode==='account'?' · on account':' · supplier advance'));
    window.__purchPosting=false;window.__purch=null;renderPurchases();
    var m=document.getElementById('purMsg');if(m)m.textContent='✓ Posted '+(saved.documentNo?saved.documentNo+' · ':'')+count+' purchase line(s), invoice total '+peso(attempt.total)+' at '+new Date().toLocaleTimeString();
    alert('Purchase posted'+(saved.documentNo?' as '+saved.documentNo:'')+'. Stock, expense, and fixed-asset treatments were linked to the same Finance Books entry. ✅');
  }).catch(function(e){var why=(e&&e.message)||e,settled=stockUntouched(e)||/already-exists/.test(String(e&&e.code||''));
    window.__purchPosting=false;P.pending=settled?null:attempt;
    alert(stockUntouched(e)?'Purchase was NOT posted. Nothing was recorded by this attempt: '+why:settled?why:'The purchase could not be confirmed: '+why+'\n\nPress Post again when the connection is back. It finishes the same purchase and cannot post twice.');});
}
