"use strict";
/* ============================================================
   Accaza Books — standalone double-entry accounting (P1)
   Data model:
     account = {code, name, type, note}
       type ∈ Asset, Liability, Equity, Income, COGS, Expense
       normal balance: Asset/COGS/Expense = debit; Liability/Equity/Income = credit
       (contra accounts handled by sign of their balance, no special flag needed in P1)
     entry = {id, date:'YYYY-MM-DD', ref, memo, lines:[{code, debit, credit}],
              createdAt, reversed:false, reversalOf:null}
   All amounts stored in centavos-free floats but rounded to 2dp on posting.
   ============================================================ */

const TYPES = ["Asset","Liability","Equity","Income","COGS","Expense"];
const DEBIT_NORMAL = {Asset:true, COGS:true, Expense:true, Liability:false, Equity:false, Income:false};
const TYPE_ORDER = {Asset:1, Liability:2, Equity:3, Income:4, COGS:5, Expense:6};
// Server-authoritative: the same postingRule/correctionMessage fields the
// server enforces in postFinancialCommand live on each /booksChart record
// and are synced verbatim into window.__booksChart (see live-pos.mjs). No
// separate client-side list to keep in sync by hand.
const systemAccountWorkflow = code => { const chart=window.__booksChart||{}, row=chart[String(code)]; return (row&&row.correctionMessage)||""; };

/* Display-only control accounts. They never enter the journal or stored ledger. */
const ACCOUNT_GROUPS = [
  {code:"10",prefix:"10",name:"Cash and Cash Equivalents",type:"Asset",note:"Main account · calculated from cash subaccounts"},
  {code:"11",prefix:"11",name:"Receivables",type:"Asset",note:"Main account · calculated from receivable subaccounts"},
  {code:"12",prefix:"12",name:"Inventories",type:"Asset",note:"Main account · calculated from inventory subaccounts",matches:a=>/^(120|121|122|123|124|127|128|129)/.test(String(a.code))},
  {code:"125",prefix:"12",name:"Recoverable Taxes",type:"Asset",note:"Main account · calculated from VAT and withholding-tax credit subaccounts",matches:a=>/^(125|126)/.test(String(a.code))&&!isMainAccount(a.code)},
  {code:"15",prefix:"15",name:"Property, Plant and Equipment",type:"Asset",note:"Main account · calculated from fixed-asset and accumulated-depreciation subaccounts"},
  {code:"20",prefix:"20",name:"Payables and Related Obligations",type:"Liability",note:"Main account · calculated from payable subaccounts"},
  {code:"21",prefix:"21",name:"Payroll Liabilities",type:"Liability",note:"Main account · calculated from payroll-liability subaccounts"},
  {code:"22",prefix:"22",name:"Tax Liabilities",type:"Liability",note:"Main account · calculated from tax-liability subaccounts"},
  {code:"23",prefix:"23",name:"Loans Payable",type:"Liability",note:"Main account · calculated from loan subaccounts"},
  {code:"30",prefix:"30",name:"Owner's Equity",type:"Equity",note:"Main account · calculated from capital, float-clearing, and drawings subaccounts"},
  {code:"40",prefix:"40",name:"Sales Revenue",type:"Income",note:"Main account · calculated from sales-channel subaccounts"},
  {code:"49",prefix:"49",name:"Revenue Adjustments and Other Income",type:"Income",note:"Main account · calculated from contra-revenue and other-income subaccounts"},
  {code:"50",prefix:"50",name:"Cost of Sales",type:"COGS",note:"Main account · calculated from cost-of-sales subaccounts"},
  {code:"59",prefix:"59",name:"Inventory Losses",type:"COGS",note:"Main account · calculated from wastage and inventory-loss subaccounts"},
  {code:"60",prefix:"60",name:"Operating Expenses",type:"Expense",note:"Main account · calculated from operating-expense subaccounts"},
  {code:"61",prefix:"61",name:"Other Operating Expenses",type:"Expense",note:"Main account · calculated from miscellaneous and variance subaccounts"}
];

const STORE_KEY = "accaza_books_v1";
window.__booksLiveLoading = true;

/* ---------- default coffee-shop chart of accounts ---------- */
function defaultAccounts(){
  return [
    // Assets
    ["1000","Cash on Hand","Asset"],["1005","Register Cash Float","Asset","Fixed imprest tied to POS Settings"],["1010","Other Bank Accounts","Asset"],["1011","Union Bank","Asset"],["1012","BDO","Asset"],
    ["1013","Security Bank – 4538","Asset"],["1014","Security Bank – 4389","Asset"],["1020","GCash / Maya Wallet","Asset"],["1021","FoodPanda GCash Wallet","Asset","Dedicated FoodPanda payout destination"],["1050","Platform Payouts in Transit","Asset","Temporary platform payout clearing account"],
    ["1100","Accounts Receivable – Platforms","Asset","Grab/Panda settlements owed to us"],["1115","Supplier Advances","Asset","Unallocated supplier payments; controlled by Cash Payments and Purchases"],["1120","Staff Advances","Asset","Amounts advanced to staff pending liquidation or return"],
    ["1200","Inventory – Coffee & Beans","Asset"],["1210","Inventory – Milk & Dairy","Asset"],
    ["1220","Inventory – Syrups & Flavors","Asset"],["1230","Inventory – Cups & Packaging","Asset"],
    ["1240","Inventory – Food & Pastries","Asset"],["1270","Inventory – Operating & Cleaning Supplies","Asset"],["1280","Inventory – Office Supplies","Asset"],["1290","Inventory Receiving Clearing","Asset","Received inventory awaiting complete posting"],
    ["1500","Equipment","Asset","Espresso machine, grinders"],["1510","Furniture & Fixtures","Asset"],
    ["1590","Accumulated Depreciation","Asset","Contra-asset (credit balance)"],
    // Liabilities
    ["2000","Accounts Payable – Suppliers","Liability"],["2020","Due to Platforms","Liability","Negative Grab/FoodPanda settlements owed to the platform"],["2050","Due to Owner / Partners","Liability","Personally funded business costs awaiting reimbursement"],["2090","Unrecorded Payables Clearing","Liability","Supplier obligations awaiting complete posting"],["2100","Cash Overage Under Review","Liability","Pending manager reconciliation"],["2120","Accrued Salaries","Liability"],
    ["2200","Taxes Payable","Liability"],["2300","Loans Payable","Liability"],["2310","Loan 2","Liability"],["2320","Loan 3","Liability"],
    // Equity
    ["3000","Owner's Capital","Equity"],["3100","Owner's Drawings","Equity","Contra-equity (debit balance)"],
    ["3900","Retained Earnings","Equity"],
    // Income
    ["4000","Sales – In-store","Income"],["4010","Sales – Online (own)","Income"],
    ["4020","Sales – GrabFood","Income"],["4030","Sales – FoodPanda","Income"],
    ["4900","Discounts & Comps","Income","Contra-income (debit balance)"],
    ["4910","Sales Returns & Refunds","Income","Existing void and refund adjustments"],
    // COGS
    ["5000","COGS – Coffee & Beans","COGS"],["5010","COGS – Milk & Dairy","COGS"],
    ["5020","COGS – Syrups & Flavors","COGS"],["5030","COGS – Food & Pastries","COGS"],
    ["5040","COGS – Cups & Packaging","COGS"],["5090","Unposted COGS Clearing","COGS","Costs awaiting complete item-level posting"],["5900","Wastage & Spoilage","COGS","Physical spoilage, expiry, spillage, or discard only"],["5905","Inventory Reconciliation Gain / (Loss)","COGS","Count or valuation variance only: debit is loss, credit is gain"],
    // Expenses
    ["6000","Salaries & Wages","Expense"],["6010","Rent","Expense"],["6020","Utilities","Expense","Electricity, water"],
    ["6030","Internet & Phone","Expense"],["6040","Platform Commissions","Expense","Grab/Panda fees"],
    ["6050","Marketing & Promotions","Expense"],["6060","Repairs & Maintenance","Expense"],
    ["6070","Cleaning & Operating Supplies","Expense"],["6075","Office & Administrative Supplies","Expense"],["6076","Transportation & Delivery","Expense"],["6077","Staff Consumption & Welfare","Expense","Inventory consumed by staff"],["6078","Product R&D & Testing","Expense","Inventory consumed for product development, testing, training, or sampling"],["6080","Bank & Payment Fees","Expense"],
    ["6085","Platform Penalties & Adjustments","Expense"],["6086","Percentage Tax","Expense","Non-VAT percentage tax on gross receipts"],["6090","Depreciation","Expense"],["6100","Miscellaneous","Expense"]
  ].map(a=>a[0]==='1000'?['1000','Cash on Hand - Cash in Register','Asset']:a[0]==='1030'?['1001','Cash on Hand - Undeposited Collection','Asset','Cash awaiting bank deposit; controlled by cash custody']:a).map(a=>({code:a[0],name:a[1],type:a[2],note:a[3]||""}));
}

/* ---------- remove the original browser-only demo journal ---------- */
const SAMPLE_ENTRY_IDS = new Set(["E1","E2","E3","E4","E5","E6","E7","E8","E9","E10"]);
function stripSampleEntries(p){
  const removed=(p.entries||[]).filter(e=>SAMPLE_ENTRY_IDS.has(e.id)||SAMPLE_ENTRY_IDS.has(e.reversalOf));
  if(!removed.length)return p;
  try{if(!localStorage.getItem(STORE_KEY+"_sample_backup"))localStorage.setItem(STORE_KEY+"_sample_backup",JSON.stringify({removedAt:Date.now(),entries:removed}));}catch(_e){}
  p.entries=(p.entries||[]).filter(e=>!SAMPLE_ENTRY_IDS.has(e.id)&&!SAMPLE_ENTRY_IDS.has(e.reversalOf));
  p.meta=Object.assign({},p.meta||{},{sampleEntriesRemovedAt:Date.now()});
  return p;
}

/* ---------- state ---------- */
let DB = load();
function migrate(p){
  p.accounts=p.accounts||defaultAccounts(); p.entries=p.entries||[]; p.meta=p.meta||{name:"Accaza Coffee House",created:Date.now()};
  // Local recovery data may still carry the previous display code. Move the
  // chart and projection together, leaving the server-side financial account
  // identity and Admin cash-custody link untouched.
  p.accounts=p.accounts.map(a=>a&&a.code==='1030'?Object.assign({},a,{code:'1001',name:'Cash on Hand - Undeposited Collection',note:'Cash awaiting bank deposit; controlled by cash custody'}):a);
  p.entries=p.entries.map(e=>Object.assign({},e,{lines:(e.lines||[]).map(l=>l&&l.code==='1030'?Object.assign({},l,{code:'1001'}):l)}));
  p.accounts=p.accounts.filter((a,index,all)=>a&&all.findIndex(x=>x&&x.code===a.code)===index);
  // accounts the POS→journal bridge maps into, plus VAT-activation accounts (kept even while Non-VAT)
  var need=[
    ["1001","Cash on Hand - Undeposited Collection","Asset","Cash awaiting bank deposit; controlled by cash custody"],
    ["1005","Register Cash Float","Asset","Fixed imprest tied to POS Settings"],
    ["1001","Cash on Hand - Undeposited Collection","Asset","Cash awaiting bank deposit; controlled by cash custody"],
    ["1040","Revolving Fund","Asset"],["1050","Platform Payouts in Transit","Asset","Settled platform payouts awaiting bank deposit"],
    ["1011","Union Bank","Asset"],["1012","BDO","Asset"],["1013","Security Bank – 4538","Asset"],["1014","Security Bank – 4389","Asset"],["1021","FoodPanda GCash Wallet","Asset","Dedicated FoodPanda payout destination"],
    ["1110","Other Receivables","Asset"],["1115","Supplier Advances","Asset","Unallocated supplier payments; controlled by Cash Payments and Purchases"],["1120","Staff Advances","Asset","Amounts advanced to staff pending liquidation or return"],["1190","Cash Shortage Under Review","Asset","Pending manager reconciliation"],
    ["1250","Input VAT (creditable)","Asset","Used when VAT-registered"],
    ["1260","Creditable Withholding Tax","Asset","CWT withheld by platforms/customers"],
    ["1900","Suspense","Asset","Post-cutover unmapped Finance sources only; every item must retain its source and clear through the controlled mapping workflow"],
    ["1290","Inventory Receiving Clearing","Asset","Received inventory awaiting complete posting"],
    ["1270","Inventory – Operating & Cleaning Supplies","Asset"],["1280","Inventory – Office Supplies","Asset"],
    ["2020","Due to Platforms","Liability","Negative Grab/FoodPanda settlements owed to the platform"],["2050","Due to Owner / Partners","Liability","Personally funded business costs awaiting reimbursement"],
    ["2030","Customer Change / Refund Payable","Liability","Customer-related cash overages awaiting refund"],["2090","Unrecorded Payables Clearing","Liability","Supplier obligations awaiting complete posting"],["2100","Cash Overage Under Review","Liability","Pending manager reconciliation"],["2120","Accrued Salaries","Liability"],
    ["2210","Output VAT Payable","Liability","Used when VAT-registered"],
    ["2220","Percentage Tax Payable","Liability","Non-VAT percentage tax on gross receipts"],
    ["2230","Withholding Tax Payable","Liability","EWT withheld from payments"],
    ["3050","Cash Float Clearing","Equity","POS shift float source"],
    ["4910","Sales Returns & Refunds","Income","Existing void and refund adjustments"],
    ["4990","Other Income","Income"],
    ["5090","Unposted COGS Clearing","COGS","Costs awaiting complete item-level posting"],["5905","Inventory Reconciliation Gain / (Loss)","COGS","Single net valuation adjustment: debit is loss, credit is gain"],
    ["6045","Platform Discounts","Expense","Grab/Panda-funded or shared discounts"],
    ["6046","Platform Service VAT","Expense"],
    ["6085","Platform Penalties & Adjustments","Expense"],
    ["6086","Percentage Tax","Expense","Non-VAT percentage tax on gross receipts"],
    ["6075","Office & Administrative Supplies","Expense"],["6076","Transportation & Delivery","Expense"],["6077","Staff Consumption & Welfare","Expense","Inventory consumed by staff"],["6078","Product R&D & Testing","Expense","Inventory consumed for product development, testing, training, or sampling"],
    ["6110","Cash Over / Short","Expense","Net register variance: overages credit, shortages debit. P&L shows a net credit as other income and a net debit as other expense."]
  ];
  need.forEach(function(n){ if(!p.accounts.find(function(a){return a.code===n[0];})) p.accounts.push({code:n[0],name:n[1],type:n[2],note:n[3]||""}); });
  var canonical={"6110":["Cash Over / Short","Expense","Net register variance: overages credit, shortages debit. P&L shows a net credit as other income and a net debit as other expense."],"1115":["Supplier Advances","Asset","Unallocated supplier payments; controlled by Cash Payments and Purchases"],"1120":["Staff Advances","Asset","Amounts advanced to staff pending liquidation or return"],"5900":["Wastage & Spoilage","COGS","Physical spoilage, expiry, spillage, or discard only"],"5905":["Inventory Reconciliation Gain / (Loss)","COGS","Count or valuation variance only: debit is loss, credit is gain"],"6077":["Staff Consumption & Welfare","Expense","Inventory consumed by staff"],"6078":["Product R&D & Testing","Expense","Inventory consumed for product development, testing, training, or sampling"]};Object.keys(canonical).forEach(function(code){var a=p.accounts.find(function(row){return row.code===code;}),v=canonical[code];if(a){a.name=v[0];a.type=v[1];a.note=v[2];}});p.accounts=p.accounts.filter(function(a){return a.code!=='4995';});(p.entries||[]).forEach(function(e){(e.lines||[]).forEach(function(line){if(String(line.code)==='4995')line.code='5905';});});
  var supplies=p.accounts.find(function(a){return a.code==='6070';});if(supplies)supplies.name='Cleaning & Operating Supplies';
  p.accounts.sort(function(x,y){return String(x.code).localeCompare(String(y.code));});
  return p;
}
function load(){
  try{ const raw = localStorage.getItem(STORE_KEY); if(raw){ const p=JSON.parse(raw); if(p&&p.accounts&&p.entries) return migrate(stripSampleEntries(p)); } }catch(e){}
  return migrate({ accounts: defaultAccounts(), entries: [], meta:{name:"Accaza Coffee House", created:Date.now()} });
}
function save(){ try{ localStorage.setItem(STORE_KEY, JSON.stringify(DB)); }catch(e){ alert("Could not save to this browser: "+e.message); } }
save();

/* ---------- helpers ---------- */
const peso = n => "₱"+ (Math.round((Number(n)||0)*100)/100).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const pesoNoDec = n => "₱"+ Math.round(Number(n)||0).toLocaleString();
const r2 = n => Math.round((Number(n)||0)*100)/100;
const esc = s => String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const acc = code => DB.accounts.find(a=>a.code===code);
// Bank / e-wallet ledger accounts (1010-1039, 1030 retired) are created with the cash account they belong to.
const isBankLedgerCode = code => /^\d{4}$/.test(String(code||"")) && String(code)!=="1030" && Number(code)>=1010 && Number(code)<=1039;
const bankAccountsForCode = code => { const map=window.__cashAccountMap||{}, accounts=window.__cfAccounts||{}; return Object.keys(map).filter(id=>String(map[id])===String(code)&&accounts[id]).map(id=>Object.assign({id},accounts[id])); };
const accName = code => { const a=acc(code); return a?a.name:("? "+code); };
const isMainAccount = code => ACCOUNT_GROUPS.some(g=>g.code===code);
const accountMatchesGroup = (account,group) => group.type===account.type&&!isMainAccount(account.code)&&(group.matches?group.matches(account):String(account.code).startsWith(group.prefix));
const accountGroupFor = account => ACCOUNT_GROUPS.find(g=>accountMatchesGroup(account,g))||null;
const groupChildren = group => DB.accounts.filter(a=>accountMatchesGroup(a,group));
function groupBalance(group, entries){
  return r2(groupChildren(group).reduce((sum,a)=>sum+normalBalanceFor(a.code,entries),0));
}
function todayStr(){ return window.AccazaDate.key(); }

/* Shared statement periods: current month is always the initial view. */
const REPORT_PERIOD_KEY = "accaza-report-period";
let PERIOD = (window.AccazaReportPeriod&&window.AccazaReportPeriod.get?window.AccazaReportPeriod.get().mode:"month");
/* Browser entries are retained only as a recovery backup. Authoritative
   statements consume shared server entries exclusively, on every device. */
function ENTRIES(){ return (window.__posEntries||[]).slice(); }
function periodBounds(){const p=window.AccazaReportPeriod&&window.AccazaReportPeriod.get?window.AccazaReportPeriod.get():{from:todayStr(),to:todayStr()};return{start:p.from,end:p.to};}
function entryInPeriod(e){const d=String(e&&e.date||"").slice(0,10),r=periodBounds();return !!d&&(!r.start||d>=r.start)&&d<=r.end;}
function entriesInPeriod(){ return ENTRIES().filter(entryInPeriod); }
/* Balance-sheet accounts carry forward. Their displayed balance is the opening
   balance plus every posting through the selected end date, never just the
   activity inside the report range. */
function entriesThroughPeriodEnd(){const end=periodBounds().end;return ENTRIES().filter(e=>{const d=String(e&&e.date||"").slice(0,10);return !!d&&(!end||d<=end);});}
function isBalanceSheetType(type){return type==='Asset'||type==='Liability'||type==='Equity';}
function accountReportEntries(code){const a=acc(code);return isBalanceSheetType(a&&a.type)?entriesThroughPeriodEnd():entriesInPeriod();}
function monthLabel(ym){ if(!ym) return "Current month"; const [y,m]=ym.split("-"); return ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m-1]+" "+y; }
function periodLabel(){var p=window.AccazaReportPeriod&&window.AccazaReportPeriod.get?window.AccazaReportPeriod.get():{};return p.label||'This month';}
function periodOptions(){return '<option value="month">Monthly</option><option value="quarter">Quarterly</option><option value="year">Annually</option><option value="custom">Custom dates</option>';}
function periodButtons(){return '<div class="report-periods" aria-label="Financial reporting period"><span class="tiny muted">Shared period: '+esc(periodLabel())+'</span></div>';}
function linkedCustomerPayableId(entry){const payables=window.__apMap||{},exact=Object.keys(payables).filter(id=>{const p=payables[id]||{};return p.type==='customer_change_refund'&&p.status==='open'&&(id===entry.linkedPayableId||p.movementId===entry.id||(entry.sourceId&&p.discrepancyId===entry.sourceId));});return exact.length===1?exact[0]:'';}

/* Append-only journal authority: originals and reversing entries are both posted lines. */
function postedAccountNet(code, entries){
  let bal=0;
  (entries||[]).forEach(e=>{ (e.lines||[]).forEach(l=>{ if(l.code===code) bal+=(Number(l.debit)||0)-(Number(l.credit)||0); }); });
  return r2(bal);
}
/* signed balance in the account's NORMAL direction (debits positive for debit-normal) */
function accountBalance(code, uptoPeriodOnly){
  const a=acc(code);
  const bal=postedAccountNet(code,uptoPeriodOnly?accountReportEntries(code):ENTRIES());
  return DEBIT_NORMAL[a?a.type:"Asset"] ? bal : -bal; // positive = normal side
}
/* raw debit-minus-credit (for balance sheet math) */
function accountNet(code, periodEntries){
  return postedAccountNet(code,periodEntries||ENTRIES());
}
function normalBalanceFor(code, entries){
  const a=acc(code),net=postedAccountNet(code,entries);
  return DEBIT_NORMAL[a?a.type:"Asset"]?net:-net;
}

/* Working capital is a balance-sheet measure as of the selected end date.
   Current assets occupy 1000–1499; current liabilities occupy 2000–2299.
   Fixed assets (1500+) and loans (2300+) are deliberately excluded. */
function workingCapitalAt(end){
  const entries=ENTRIES().filter(e=>{const d=String(e&&e.date||"").slice(0,10);return !!d&&(!end||d<=end);});
  const sum=(type,min,max)=>r2(DB.accounts.filter(a=>a.type===type&&Number(a.code)>=min&&Number(a.code)<max).reduce((total,a)=>total+normalBalanceFor(a.code,entries),0));
  const currentAssets=sum("Asset",1000,1500),currentLiabilities=sum("Liability",2000,2300);
  return {currentAssets,currentLiabilities,amount:r2(currentAssets-currentLiabilities)};
}

/* 6110 Cash Over / Short carries the net register variance (overages credit,
   shortages debit). It is never an operating expense line: the period's net
   shows under Other income when it is a credit and under Other expenses when
   it is a debit (owner decision, 23 Oct 2026). */
const CASH_OVER_SHORT_CODE="6110";
function cashOverShortRow(ents){
  const a=DB.accounts.find(x=>x.code===CASH_OVER_SHORT_CODE)||{code:CASH_OVER_SHORT_CODE,name:"Cash Over / Short",type:"Expense"};
  const net=r2(normalBalanceFor(CASH_OVER_SHORT_CODE,ents));
  if(Math.abs(net)<=0.005)return null;
  return net<0?{side:"income",a,bal:r2(-net)}:{side:"expense",a,bal:net};
}

/* P&L numbers for the current period */
function plData(){
  const ents = entriesInPeriod();
  const salesCodes = new Set(["4000","4010","4020","4030","4900","4910"]);
  const authoritativeEntries=ents.filter(e=>e&&e.source==="pos"),manualEntries=ents.filter(e=>!e||e.source!=="pos");
  const sum = type => DB.accounts.filter(a=>a.type===type).map(a=>({a, bal:normalBalanceFor(a.code,ents)})).filter(x=>Math.abs(x.bal)>0.005);
  const income = sum("Income"), cogs = sum("COGS"), expense = sum("Expense").filter(x=>x.a.code!==CASH_OVER_SHORT_CODE);
  const overShort = cashOverShortRow(ents), otherExpense = overShort&&overShort.side==="expense"?[overShort]:[];
  const sales = DB.accounts.filter(a=>a.type==="Income"&&salesCodes.has(a.code)).map(a=>({a,bal:normalBalanceFor(a.code,authoritativeEntries)})).filter(x=>Math.abs(x.bal)>0.005);
  const otherIncome = income.filter(x=>!salesCodes.has(x.a.code));
  const manualSales=salesCodes.size?Array.from(salesCodes).reduce((s,code)=>s+normalBalanceFor(code,manualEntries),0):0;
  if(overShort&&overShort.side==="income")otherIncome.push(overShort);
  if(Math.abs(manualSales)>0.005)otherIncome.push({a:{code:"REVIEW",name:"Unverified manual sales — excluded from net sales",type:"Income"},bal:r2(manualSales),synthetic:true});
  const netSales = sales.reduce((s,x)=>s+x.bal,0);
  const totalOtherIncome = otherIncome.reduce((s,x)=>s+x.bal,0);
  const totalIncome = netSales+totalOtherIncome;
  const totalCogs = cogs.reduce((s,x)=>s+x.bal,0);
  const totalExp = expense.reduce((s,x)=>s+x.bal,0);
  const totalOtherExpense = otherExpense.reduce((s,x)=>s+x.bal,0);
  const gross = netSales-totalCogs;
  const net = gross+totalOtherIncome-totalExp-totalOtherExpense;
  return {income,sales,otherIncome,otherExpense,cogs,expense,totalIncome,netSales,totalOtherIncome,totalOtherExpense,totalCogs,totalExp,gross,net,ents};
}

/* ============================================================ TABS ============================================================ */
const TABS = [
  /* Release compatibility markers: {id:"cashflow",label:"Cash Flow"} {id:"settings",label:"Settings"} {id:"close",label:"Financial Close"} {id:"coa",label:"Chart of Accounts"} */
  {id:"dashboard",label:"Dashboard",group:"overview"},
  {id:"insights",label:"Key Metrics",group:"overview"},
  {id:"transactions",label:"Transactions",group:"entries"},
  {id:"fixedassets",label:"Fixed assets",group:"entries",hidden:true},
  {id:"purchases",label:"Purchases",group:"entries",hidden:true},
  {id:"journal",label:"Journal",group:"entries"},
  {id:"ledger",label:"General Ledger",group:"ledgers"},
  {id:"receivables",label:"Receivables",group:"ledgers"},
  {id:"payables",label:"Payables",group:"ledgers"},
  {id:"bankrec",label:"Bank Reconciliation",group:"ledgers"},
  {id:"pl",label:"Profit & Loss",group:"statements"},
  {id:"bs",label:"Balance Sheet",group:"statements"},
  {id:"cashflow",label:"Cash Flow",group:"statements"},
  {id:"tb",label:"Trial Balance",group:"statements"},
  {id:"close",label:"Financial Close",group:"controls",settingsSection:"close"},
  {id:"coa",label:"Chart of Accounts",group:"controls",settingsSection:"coa"},
  {id:"settings",label:"Settings",group:"controls",settingsSection:"general"},
  {id:"data",label:"Backup & Restore",group:"controls",settingsSection:"data"}
];
const TAB_GROUPS = [
  {id:"overview",label:"Overview"},
  {id:"entries",label:"Entries"},
  {id:"ledgers",label:"Ledgers"},
  {id:"statements",label:"Statements"},
  {id:"controls",label:"Controls"}
];
let CURRENT = "dashboard";

const App = {
  exportCsv(kind){return exportFinanceCsv(kind);},
  init(){
    // period selector
    this.rebuildPeriodSel();
    const requested=new URLSearchParams(location.search).get("tab"); if(TABS.some(t=>t.id===requested))CURRENT=requested;
    window.__booksCurrentTab=CURRENT;
    const selected=TABS.find(t=>t.id===CURRENT);if(selected&&selected.settingsSection)window.__booksSettingsSection=selected.settingsSection;
    this.renderTabs(); this.render();
  },
  setPeriod(v){ var p=window.AccazaReportPeriod&&window.AccazaReportPeriod.set?window.AccazaReportPeriod.set({mode:v}):{mode:'month'};PERIOD=p.mode||'month';this.rebuildPeriodSel();this.render(); },
  setPeriodCount(v){ var p=window.AccazaReportPeriod&&window.AccazaReportPeriod.set?window.AccazaReportPeriod.set({count:v}):{};PERIOD=p.mode||PERIOD;this.rebuildPeriodSel();this.render(); },
  setPeriodEnd(v){ var p=window.AccazaReportPeriod&&window.AccazaReportPeriod.set?window.AccazaReportPeriod.set({endMonth:v}):{};PERIOD=p.mode||PERIOD;this.rebuildPeriodSel();this.render(); },
  applyDateRange(){var from=(document.getElementById('periodFrom')||{}).value,to=(document.getElementById('periodTo')||{}).value;try{var p=window.AccazaReportPeriod.set({mode:'custom',customFrom:from,customTo:to});PERIOD=p.mode||PERIOD;if(window.AccazaReportPagination)window.AccazaReportPagination.reset('books-'+CURRENT);this.render();}catch(e){alert(e.message||e);}},
  applyReportMonth(){var month=(document.getElementById('periodMonth')||{}).value;try{window.AccazaReportPeriod.setMonth(month);if(window.AccazaReportPagination)window.AccazaReportPagination.reset('books-'+CURRENT);this.render();}catch(e){alert(e.message||e);}},
  resetCurrentMonth(){try{window.AccazaReportPeriod.setMonth(todayStr().slice(0,7));if(window.AccazaReportPagination)window.AccazaReportPagination.reset('books-'+CURRENT);this.render();}catch(e){alert(e.message||e);}},
  applyAsOf(){var date=(document.getElementById('periodAsOf')||{}).value;try{window.AccazaReportPeriod.validate(date.slice(0,7)+'-01',date);window.AccazaReportPeriod.set({mode:'custom',customFrom:date.slice(0,7)+'-01',customTo:date});if(window.AccazaReportPagination)window.AccazaReportPagination.reset('books-'+CURRENT);this.render();}catch(e){alert(e.message||e);}},
  renderTabs(){
    const selected=TABS.find(t=>t.id===CURRENT)||TABS[0],activeGroup=selected.group;
    document.getElementById("bookGroups").innerHTML=TAB_GROUPS.map(g=>`<button class="book-group ${g.id===activeGroup?'active':''}" ${g.id===activeGroup?'aria-current="true"':''} onclick="App.openGroup('${g.id}')">${g.label}</button>`).join("");
    document.getElementById("tabs").innerHTML = TABS.filter(t=>t.group===activeGroup&&!t.hidden).map(t=>`<button class="tab ${t.id===CURRENT?'active':''}" ${t.id===CURRENT?'aria-current="page"':''} onclick="App.go('${t.id}')">${t.label}</button>`).join("");
  },
  openGroup(id){const first=TABS.find(t=>t.group===id);if(first)this.go(first.id);},
  go(id){ const selected=TABS.find(t=>t.id===id);if(!selected)return;CURRENT=id;window.__booksCurrentTab=CURRENT;if(selected.settingsSection)window.__booksSettingsSection=selected.settingsSection;this.renderTabs();this.render();if(typeof window!=='undefined'&&window.dispatchEvent)window.dispatchEvent(new CustomEvent('accaza-books-tab',{detail:{id:CURRENT}}));window.scrollTo(0,0); },
  settingsSection(id){ const selected=TABS.find(t=>t.settingsSection===id);this.go(selected?selected.id:'settings'); },
  needsControlledTransactions(){return ['transactions','fixedassets','purchases','receivables','payables','journal','coa','settings'].includes(CURRENT);},
  loadControlledTransactions(){
    if(window.__booksSubledgersReady&&window.__booksControlledTransactionsReady)return Promise.resolve();
    if(this._controlledTransactionsPromise)return this._controlledTransactionsPromise;
    const self=this,load=function(id,src,ready,message){if(ready())return Promise.resolve();return new Promise(function(resolve,reject){var script=document.getElementById(id);if(script)script.remove();script=document.createElement('script');script.id=id;script.src=src;script.onload=function(){if(!ready()){script.remove();return reject(new Error(message+' did not initialize.'));}resolve();};script.onerror=function(){script.remove();reject(new Error('Could not load '+message+'.'));};document.head.appendChild(script);});};
    this._controlledTransactionsPromise=load('booksSubledgers','assets/js/books/subledgers.js?v=168',function(){return typeof PAGES.receivables==='function'&&typeof PAGES.payables==='function'&&typeof App.showPayableTrace==='function';},'Finance Books subledgers').then(function(){window.__booksSubledgersReady=true;return load('booksControlledTransactions','assets/js/books/controlled-transactions.js?v=168',function(){return typeof PAGES.transactions==='function'&&typeof App.txnPay==='function';},'Finance Books transaction tools');}).then(function(){window.__booksControlledTransactionsReady=true;self._controlledTransactionsPromise=null;}).catch(function(error){self._controlledTransactionsPromise=null;throw error;});return this._controlledTransactionsPromise;
  },
  retryControlledTransactions(){this._controlledTransactionsPromise=null;this.render();},
  reportFilter(){var selected=TABS.find(t=>t.id===CURRENT);if(!selected||selected.group==='controls'||CURRENT==='bankrec')return'';var p=window.AccazaReportPeriod.get();if(CURRENT==='bs')return '<div class="report-filter as-of"><label>As of<input id="periodAsOf" type="date" value="'+esc(p.to)+'" max="'+todayStr()+'"/></label><button type="button" onclick="App.applyAsOf()">Apply</button><button type="button" onclick="App.resetCurrentMonth()">Today</button></div>';return '<div class="report-filter"><label>From<input id="periodFrom" type="date" value="'+esc(p.from)+'" max="'+todayStr()+'"/></label><label>To<input id="periodTo" type="date" value="'+esc(p.to)+'" max="'+todayStr()+'"/></label><label>Month<input id="periodMonth" type="month" value="'+esc(p.mode==='custom'?'':(p.endMonth||p.to.slice(0,7)))+'" max="'+todayStr().slice(0,7)+'" onchange="App.applyReportMonth()"/></label><button type="button" onclick="App.applyDateRange()">Apply</button><button type="button" onclick="App.resetCurrentMonth()">Current month</button></div>';},
  // Bank Reconciliation is its own module and owns its element: a live-figure redraw must not reset it.
  mountBankReconciliation(page){let root=document.getElementById('bankRecRoot');if(root&&root.dataset.ready)return;page.innerHTML='<div id="bankRecRoot"><div class="hint">Loading Bank Reconciliation…</div></div>';root=document.getElementById('bankRecRoot');root.dataset.ready='1';import('./bank-reconciliation.mjs?v=168').then(module=>{if(root.isConnected)module.mount(root);}).catch(()=>{if(root.isConnected){delete root.dataset.ready;root.innerHTML='<div class="balance-bar off">Bank Reconciliation could not load. Check the connection, then open the tab again.</div>';}});},
  render(){ const page=document.getElementById("page"),selected=TABS.find(t=>t.id===CURRENT);if(window.__booksLiveLoading){page.innerHTML='<div class="page-head"><div><h2>Refreshing Finance Books…</h2><p>Restoring the shared journal and statement balances</p></div></div><div class="hint">Finance figures are reconnecting. Existing balances are being preserved and will appear automatically when the ledger is ready.</div>';return;}if(CURRENT==='bankrec')return this.mountBankReconciliation(page);if(this.needsControlledTransactions()&&!window.__booksControlledTransactionsReady){page.innerHTML=this.reportFilter()+'<div class="page-head"><div><h2>Loading Finance Books tools…</h2><p>Preparing controlled transactions and source-linked actions</p></div></div>';if(!this._controlledTransactionsRenderPending){this._controlledTransactionsRenderPending=true;this.loadControlledTransactions().then(()=>{this._controlledTransactionsRenderPending=false;this.render();}).catch(()=>{this._controlledTransactionsRenderPending=false;page.innerHTML=this.reportFilter()+'<div class="balance-bar off">Finance Books tools could not load. Check the connection, then retry.<div style="margin-top:.6rem"><button class="btn" onclick="App.retryControlledTransactions()">Retry</button></div></div>';});}return;}page.innerHTML = this.reportFilter()+(selected&&selected.settingsSection?PAGES.settings():PAGES[CURRENT]());if(window.AccazaReportPagination)window.AccazaReportPagination.apply(page,'books-'+CURRENT);const openLedger=document.querySelector('#modalBg.show #modal [data-drill-code]');if(openLedger)this.drill(openLedger.getAttribute('data-drill-code')); },

  /* ---- backup / restore ---- */
  exportJSON(){
    const blob=new Blob([JSON.stringify(DB,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob); const a=document.createElement("a");
    a.href=url; a.download="accaza-books-backup-"+todayStr()+".json"; a.click(); URL.revokeObjectURL(url);
  },
  importJSON(file){
    if(!file) return; const rd=new FileReader();
    rd.onload=()=>{ try{ const p=JSON.parse(rd.result); if(!p.accounts||!p.entries) throw new Error("Not an Accaza Books backup"); if(!confirm("Replace all current books with this backup?")) return; DB=p; save(); App.init(); alert("Backup restored."); }catch(e){ alert("Could not import: "+e.message); } };
    rd.readAsText(file);
  },

  /* ---- journal entry modal ---- */
  newEntry(prefill){ this.openEntryModal(prefill||null,null); },
  openEntryModal(pf,edit){
    pf = pf || {date:todayStr(), ref:"", memo:"", lines:[{code:"",debit:"",credit:""},{code:"",debit:"",credit:""}]};
    const m=document.getElementById("modal");
    const linkedPayableId=(edit&&edit.linkedPayableId)||pf.linkedPayableId||"",linkedDiscrepancyId=(edit&&edit.linkedDiscrepancyId)||pf.linkedDiscrepancyId||"",payables=window.__apMap||{},payableOptions='<option value="">— select the exact open payable —</option>'+Object.keys(payables).filter(id=>(payables[id]||{}).status==='open'||id===linkedPayableId).map(id=>{const p=payables[id]||{};return `<option value="${esc(id)}" ${id===linkedPayableId?'selected':''}>${esc(p.party||'Payable')} · ${esc(window.AccazaRef?AccazaRef.bill(p):'')} · ${peso(p.remainingAmount!=null?p.remainingAmount:p.amount)}</option>`;}).join(''),discrepancies=window.__cashDiscrepancies||{},discrepancyOptions='<option value="">— select the exact open cash variance —</option>'+Object.keys(discrepancies).filter(id=>{const d=discrepancies[id]||{};return d.kind==='cash'&&(d.status!=='reviewed'||id===linkedDiscrepancyId);}).map(id=>{const d=discrepancies[id]||{},left=Number(d.remainingAmount!=null?d.remainingAmount:Math.abs(Number(d.variance)||0));return `<option value="${esc(id)}" ${id===linkedDiscrepancyId?'selected':''}>${Number(d.variance)<0?'Shortage':'Overage'} · ${peso(left)} · ${esc(window.AccazaRef?AccazaRef.discrepancy(d):'')}${d.staff?' · '+esc(d.staff):''}</option>`;}).join('');
    const optHtml = sel => '<option value="">— account —</option>' +
      TYPES.map(t=>{ const rows=DB.accounts.filter(a=>a.type===t&&!isMainAccount(a.code)&&a.active!==false); if(!rows.length) return ""; return `<optgroup label="${t}">`+rows.map(a=>`<option value="${a.code}" ${a.code===sel?'selected':''}>${a.code} · ${esc(a.name)}${systemAccountWorkflow(a.code)?' · SYSTEM CONTROLLED':''}</option>`).join("")+`</optgroup>`; }).join("");
    const lineRow = (l,i)=>`<div class="jl-row" data-i="${i}">
        <select onchange="App.lineEdit(${i},'code',this.value)">${optHtml(l.code)}</select>
        <input type="number" step="0.01" min="0" placeholder="0.00" value="${l.debit||""}" oninput="App.lineEdit(${i},'debit',this.value)"/>
        <input type="number" step="0.01" min="0" placeholder="0.00" value="${l.credit||""}" oninput="App.lineEdit(${i},'credit',this.value)"/>
        <button class="jl-x" onclick="App.lineDel(${i})" title="Remove line">×</button></div>`;
    this._draft = JSON.parse(JSON.stringify(pf));this._edit=edit||null;
    m.innerHTML = `
      <div class="modal-head"><h3>${edit?'Correct journal entry':'New journal entry'}</h3><button class="x" onclick="App.closeModal()">×</button></div>
      <div class="modal-body">
        <div class="hint"><b>System-controlled accounts are marked in the account list.</b> Their balances come from Admin or a dedicated Finance workflow. Correct the source record there so its supplier, customer, cash, inventory, or payable detail changes with the General Ledger.</div>
        ${edit?'<div class="hint">Eligible open-period cash/Undeposited transfers save in place with revision history and a synchronized pooled balance—no void/repost. Keep the same cash account and direction. A privileged Finance role and reason are required. Closed periods, bank reconciliation locks, or insufficient cash block the save. Standalone income/expense/capital reclassifications also save in place when the date and every operational balance stay unchanged. Inventory quantities and value are not adjusted.</div><div class="field"><label>Correction reason</label><input id="e_reason" value="'+esc(edit.reason||'')+'" placeholder="Required · explain what was wrong" oninput="App._edit.reason=this.value"/></div>':''}
        <div class="grid2">
          <div class="field"><label>Date</label><input type="date" id="e_date" value="${pf.date}" oninput="App._draft.date=this.value"/></div>
          <div class="field"><label>Reference (optional)</label><input id="e_ref" value="${esc(pf.ref)}" placeholder="Receipt, invoice, transfer or approval ID" oninput="App._draft.ref=this.value"/></div>
        </div>
        <div class="field"><label>Memo / description</label><input id="e_memo" value="${esc(pf.memo)}" placeholder="What this entry is for" oninput="App._draft.memo=this.value"/></div>
        <div class="field"><label>Journal purpose</label><select id="e_purpose" onchange="document.getElementById('e_variance_wrap').style.display=this.value==='cash_variance'?'block':'none'"><option value="normal">Normal journal</option><option value="cash_variance" ${linkedDiscrepancyId?'selected':''}>Correct an Admin cash variance</option></select></div>
        <div class="field" id="e_variance_wrap" style="display:${linkedDiscrepancyId?'block':'none'}"><label>Linked Admin shortage / overage</label><select id="e_discrepancy">${discrepancyOptions}</select><div class="tiny muted">Posting verifies the variance amount and control-account direction, links the journal, updates cash custody when applicable, and closes or partially resolves the Admin discrepancy.</div></div>
        <div class="field"><label>Linked bill / payable <span class="muted">(required when account 2000 is used)</span></label><select id="e_payable">${payableOptions}</select><div class="tiny muted">Debiting Accounts Payable closes the selected bill in both the supplier register and General Ledger. To create a new AP credit, use New bill or Purchases.</div></div>
        <div class="section-label">Lines · debits must equal credits</div>
        <div class="jl-head"><span>Account</span><span>Debit</span><span>Credit</span><span></span></div>
        <div id="jlLines">${pf.lines.map(lineRow).join("")}</div>
        <div class="btn-row" style="margin-top:.3rem"><button class="btn sm ghost" onclick="App.lineAdd()">+ Add line</button></div>
        <div id="balBar"></div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" onclick="App.closeModal()">Cancel</button>
        <button class="btn primary" id="postBtn" onclick="App.postEntry()">${edit?'Save correction':'Post entry'}</button>
      </div>`;
    document.getElementById("modalBg").classList.add("show");
    this.refreshBalBar();
  },
  _draft:null,_edit:null,
  lineEdit(i,f,v){ this._draft.lines[i][f] = (f==='code')?v:(v===""?"":Number(v)); this.refreshBalBar(); },
  lineAdd(){ this._draft.lines.push({code:"",debit:"",credit:""}); this.rerenderLines(); },
  lineDel(i){ if(this._draft.lines.length<=1) return; this._draft.lines.splice(i,1); this.rerenderLines(); },
  rerenderLines(){ // re-open preserving draft
    const pf=this._draft,edit=this._edit,payable=document.getElementById('e_payable'),discrepancy=document.getElementById('e_discrepancy');if(payable)pf.linkedPayableId=payable.value;if(discrepancy)pf.linkedDiscrepancyId=discrepancy.value;this.openEntryModal(pf,edit);
  },
  refreshBalBar(){
    const d=this._draft; let dr=0,cr=0; d.lines.forEach(l=>{dr+=Number(l.debit)||0;cr+=Number(l.credit)||0;});
    dr=r2(dr);cr=r2(cr); const diff=r2(dr-cr); const ok=(diff===0 && dr>0);
    const bar=document.getElementById("balBar"); if(!bar) return;
    bar.className="balance-bar "+(ok?"ok":"off");
    bar.innerHTML = ok ? `<span>✓ Balanced</span><span>Debits ${peso(dr)} · Credits ${peso(cr)}</span>`
      : `<span>${dr===0?'Enter amounts':'Out of balance by '+peso(Math.abs(diff))}</span><span>Debits ${peso(dr)} · Credits ${peso(cr)}</span>`;
    const btn=document.getElementById("postBtn"); if(btn) btn.disabled=!ok, btn.style.opacity=ok?1:.5;
  },
  postEntry(){
    const d=this._draft;
    if(window.__isAccountingPeriodClosed&&window.__isAccountingPeriodClosed(d.date||todayStr()))return alert('This accounting month is closed. Reopen it in Admin Settings before posting or correcting a dated journal.');
    const lines = d.lines.map(l=>({code:l.code, debit:r2(l.debit||0), credit:r2(l.credit||0)}))
                         .filter(l=>l.code && (l.debit>0||l.credit>0));
    if(lines.length<2) return alert("Need at least two lines.");
    if(lines.some(l=>isMainAccount(l.code))) return alert("Main accounts are calculated rollups. Post to a subaccount instead.");
    if(lines.some(l=>l.debit>0&&l.credit>0)) return alert("A line can't have both a debit and a credit.");
    const dr=r2(lines.reduce((s,l)=>s+l.debit,0)), cr=r2(lines.reduce((s,l)=>s+l.credit,0));
    if(dr!==cr||dr<=0) return alert("Entry is not balanced.");
    if(!window.__financeCmd) return alert("Live connection not ready — sign in first.");
    if(!(d.memo||"").trim()) return alert("Memo / description is required.");
    if(this._edit&&!(this._edit.reason||"").trim())return alert("Correction reason is required.");
    const usesAp=lines.some(l=>l.code==='2000'),linkedPayableId=(document.getElementById('e_payable')||{}).value||'',variancePurpose=(document.getElementById('e_purpose')||{}).value==='cash_variance',linkedDiscrepancyId=variancePurpose?((document.getElementById('e_discrepancy')||{}).value||''):'';if(usesAp&&!linkedPayableId)return alert('Select the exact open bill or payable for account 2000.');if(variancePurpose&&!linkedDiscrepancyId)return alert('Select the exact Admin cash shortage or overage this journal corrects.');
    const btn=document.getElementById("postBtn");btn.disabled=true;btn.textContent="Posting…";
    const commandId=this._edit?(this._edit.commandId||(this._edit.commandId="books_edit_"+crypto.randomUUID())):"books_manual_"+Date.now(),payload={action:this._edit?"correct_manual_journal":"manual_journal",commandId,date:d.date||todayStr(),ref:d.ref||"",memo:d.memo||"",lines,linkedPayableId,linkedDiscrepancyId};if(this._edit){payload.originalMovementId=this._edit.originalMovementId;payload.expectedRevision=this._edit.expectedRevision;payload.reason=this._edit.reason.trim();payload.correctionDate=todayStr();}
    const saved=()=>{this.closeModal();CURRENT="journal";this.renderTabs();this.rebuildPeriodSel();this.render();},failed=e=>{alert("Could not save journal: "+((e&&e.message)||e));btn.disabled=false;btn.textContent=this._edit?"Save correction":"Post entry";};
    window.__financeCmd(payload).then(()=>{
      saved();
    }).catch(e=>{if(!this._edit)return failed(e);window.__financeCmd({action:'cash_journal_edit_status',commandId:'edit_status_'+Date.now(),editCommandId:commandId,originalMovementId:this._edit.originalMovementId}).then(status=>{if(status&&status.committed){saved();alert('The journal was saved, although the original confirmation was interrupted. Revision '+status.revision+' is recorded.');}else failed(e);}).catch(()=>failed(e));});
  },
  rebuildPeriodSel(){
    const p=window.AccazaReportPeriod&&window.AccazaReportPeriod.get?window.AccazaReportPeriod.get():{from:todayStr(),to:todayStr()},from=document.getElementById("periodFrom"),to=document.getElementById("periodTo");if(from)from.value=p.from||p.customFrom||todayStr();if(to)to.value=p.to||p.customTo||todayStr();
  },
  editEntry(id){const e=ENTRIES().find(x=>x.id===id);if(!e||e.reversalOf||e.reversedByMovementId)return;const usesCustomerPayable=(e.lines||[]).some(l=>l.code==='2030'),customerPayableId=usesCustomerPayable?linkedCustomerPayableId(e):'';if(customerPayableId)return App.correctPayable(customerPayableId);if(usesCustomerPayable){CURRENT='payables';this.renderTabs();this.render();return alert('This journal belongs to Customer Change / Refund Payable. Use its Close to capital button so account 2030 and the exact customer subledger close together.');}if(window.__isAccountingPeriodClosed&&window.__isAccountingPeriodClosed(e.date||todayStr()))return alert('This journal belongs to a closed month. Reopen that month in Admin Settings to create its controlled correction.');this.openEntryModal({date:e.date||todayStr(),ref:e.ref||"",memo:e.memo||"",linkedPayableId:e.linkedPayableId||"",linkedDiscrepancyId:e.linkedDiscrepancyId||"",lines:(e.lines||[]).map(l=>({code:l.code,debit:Number(l.debit)||"",credit:Number(l.credit)||""}))},{originalMovementId:id,expectedRevision:Number(e.revision||0),linkedPayableId:e.linkedPayableId||"",linkedDiscrepancyId:e.linkedDiscrepancyId||"",reason:""});},
  explainSystemEntry(id){const e=ENTRIES().find(x=>x.id===id)||{},advance=e.sourceType==='pettyVoucher'&&/purchase advance/i.test(e.memo||'')||(e.lines||[]).some(l=>l.code==='1115'),staffAdvance=e.sourceType==='pettyVoucher'&&/staff advance/i.test(e.memo||'')||(e.lines||[]).some(l=>l.code==='1120'||l.code==='6079');if(advance)return alert('SYSTEM CONTROLLED · Supplier Advances\n\nCorrect the original payment in Admin > Cash Payments. Allocate delivered items in Admin > Purchases. The system will update the supplier advance, inventory or expense, cash account, General Ledger, and audit trail together.\n\nDo not edit this journal directly.');if(staffAdvance)return alert('SYSTEM CONTROLLED · Staff Advances\n\nCorrect the original payment or its liquidation in Admin > Cash Payments. The system will update the staff advance, cash, payroll expense or write-off account, and General Ledger together.\n\nDo not edit this journal directly.');const routes=[...new Set((e.lines||[]).map(l=>systemAccountWorkflow(l.code)).filter(Boolean))];alert('SYSTEM CONTROLLED JOURNAL\n\n'+(routes.length?routes.join('\n'):'Use the source workflow shown in the Chart of Accounts.')+'\n\nCorrect the originating Admin or Finance record so its detailed record and General Ledger remain linked.');},
  reverseEntry(id,voidIt){
    const e=ENTRIES().find(x=>x.id===id); if(!e||e.reversedByMovementId||e.reversalOf) return;
    if(voidIt&&window.__isAccountingPeriodClosed&&window.__isAccountingPeriodClosed(e.date||todayStr()))return alert('A void uses the original accounting date. Reopen that month in Admin Settings first, or use a current-month reversal to preserve the closed history.');
    if(!window.__financeCmd) return alert("Live connection not ready — sign in first.");
    const defaultDate=voidIt?(e.date||todayStr()):todayStr();App._txnModal(voidIt?'Void journal':'Reverse journal','<div class="grid2"><div class="field"><label>Posting date</label><input id="rev_date" type="date" value="'+esc(defaultDate)+'"/></div></div><div class="field"><label>Reason</label><textarea id="rev_reason" maxlength="300" placeholder="Required"></textarea></div><div class="hint">The original stays in the audit history.</div>',voidIt?'Void journal':'Reverse journal',function(btn){const date=fval('rev_date'),reason=fval('rev_reason');if(!date||!reason)return alert('Enter the posting date and reason.');if(window.__isAccountingPeriodClosed&&window.__isAccountingPeriodClosed(date))return alert('This accounting month is closed. Reopen it in Finance Settings first.');App._txnRun(btn,{action:voidIt?"void_manual_journal":"reverse_manual_journal",commandId:(voidIt?"books_void_":"books_reverse_")+id,originalMovementId:id,date:date,reason:reason},function(){App.render();});});
  },
  closeModal(){ document.getElementById("modalBg").classList.remove("show"); document.getElementById("modal").innerHTML=""; },
  viewEntry(id){
    const e=ENTRIES().find(x=>x.id===id);if(!e)return alert('This journal entry is no longer available. Refresh Finance Books and try again.');
    const lines=(e.lines||[]),dr=r2(lines.reduce((sum,line)=>sum+(Number(line.debit)||0),0)),cr=r2(lines.reduce((sum,line)=>sum+(Number(line.credit)||0),0)),status=csvEntryStatus(e),lineRows=lines.map(line=>`<tr><td><span class="acc-code">${esc(line.code||'')}</span> ${esc(accName(line.code)||'Unknown account')}</td><td class="num">${Number(line.debit)?peso(line.debit):''}</td><td class="num">${Number(line.credit)?peso(line.credit):''}</td></tr>`).join('');
    const m=document.getElementById('modal');
    m.innerHTML=`<div class="modal-head"><h3>Journal entry</h3><button class="x" onclick="App.closeModal()">×</button></div>
      <div class="modal-body ledger-modal-body"><div class="ledger-current-balance"><span>Reference</span><strong>${esc(financeRef(e))}</strong></div>
      <div class="tiny muted ledger-period-note">${esc(e.date||'')} · ${esc(status)}${e.sourceType||e.source?` · ${esc(e.sourceType||e.source)}`:''}</div>
      <div class="card card-pad" style="margin:.8rem 0"><b>${esc(financeMemo(e.memo||e.description)||'No description')}</b>${e.reversalOf?`<div class="tiny muted">Reversal of ${esc(financeMovementRef(e.reversalOf))}</div>`:''}</div>
      <div class="tbl-wrap"><table class="account-ledger-table journal-entry-lines"><thead><tr><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>${lineRows||'<tr><td colspan="3" class="empty">No journal lines are available.</td></tr>'}</tbody><tfoot><tr><th>Total</th><th class="num">${peso(dr)}</th><th class="num">${peso(cr)}</th></tr></tfoot></table></div>
      <div class="tiny muted ledger-period-note">${dr===cr?'Balanced double-entry journal.':'Journal totals require review before relying on this entry.'}</div></div>
      <div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Close</button></div>`;
    document.getElementById('modalBg').classList.add('show');
  },
  cashJournalHistory(id){
    if(!window.__financeCmd)return alert('Sign in before viewing revision history.');
    window.__financeCmd({action:'cash_journal_history',commandId:'history_'+Date.now(),originalMovementId:id}).then(result=>{
      const revisions=Object.values(result.revisions||{}).filter(Boolean).sort((a,b)=>b.revision-a.revision),lines=m=>(m.lines||[]).map(l=>esc(l.account)+' · Dr '+peso(l.debit)+' / Cr '+peso(l.credit)).join('<br>');
      const detail=m=>esc(new Date(m.occurredAt||m.postedAt).toLocaleDateString('en-PH',{timeZone:'Asia/Manila'}))+' · '+esc(m.reference||m.sourceId||'')+'<p>'+esc(m.memo||'')+'</p>'+lines(m);
      document.getElementById('modal').innerHTML='<div class="modal-head"><h3>Journal revision history</h3><button class="x" onclick="App.closeModal()">×</button></div><div class="modal-body">'+revisions.map(r=>'<div class="card card-pad"><b>Revision '+r.revision+'</b><p>'+esc(r.reason)+' · '+esc(r.changedByRole)+' · '+esc(r.changedBy)+'</p><p class="tiny">'+esc(new Date(r.changedAt).toLocaleString('en-PH',{timeZone:'Asia/Manila'}))+' · Philippine time</p><div class="tiny">Before · '+detail(r.before)+'<hr>After · '+detail(r.after)+(r.kind==='classification_only'?'<p>Classification only — operational balances unchanged.</p>':'<p>Undeposited pool: '+peso(r.poolBefore)+' → '+peso(r.poolAfter)+'</p>')+'</div></div>').join('')+'</div>';
      document.getElementById('modalBg').classList.add('show');
    }).catch(e=>alert('Could not load revision history: '+e.message));
  },

  /* ---- drill through: show entries touching an account ---- */
  drill(code){
    // Running balance uses the reconciled normal-side rule: running += DEBIT_NORMAL[a.type]?(dr-crd):(crd-dr)
    const detail=accountLedgerDetail(code),a=detail.account,ents=detail.rows,opening=detail.opening;
    const rows = ents.map(e=>{
      const entryLink=`<button type="button" class="linkish ledger-entry-link" onclick="App.viewEntry('${esc(e.id)}')" title="View the complete journal entry">`;
      return `<tr class="${e.reversalOf?'reversed':''}"><td>${entryLink}${esc(e.date)}</button></td><td>${esc(e.reference)} ${e.reversalOf?'<span class=badge-rev>rev</span>':''}</td><td>${esc(financeMemo(e.memo))}</td>
        <td class="num">${e.debit?peso(e.debit):''}</td><td class="num">${e.credit?peso(e.credit):''}</td><td class="num">${peso(e.balance)}</td></tr>`;
    }).join("");
    const m=document.getElementById("modal");
    m.innerHTML=`<div class="modal-head"><h3>${a.code} · ${esc(a.name)} <span class="type-pill t-${a.type.toLowerCase()}">${a.type}</span></h3><button class="x" onclick="App.closeModal()">×</button></div>
      <div class="modal-body ledger-modal-body"><div class="ledger-current-balance"><span>Latest balance</span><strong>${peso(detail.closing)}</strong></div><div class="tiny muted ledger-period-note">${periodLabel()} · ${detail.carry?'opening balance '+peso(opening):'period activity only; prior periods are not carried forward'} · ${ents.length} entr${ents.length===1?'y':'ies'} · newest first · running balance in ${detail.normalDirection} (normal) direction</div>
      <div class="ledger-date-filter" data-drill-code="${esc(code)}" style="display:flex;flex-wrap:wrap;align-items:flex-end;gap:.5rem;margin:.55rem 0 .65rem"><label class="tiny">From<br><input type="date" id="drillFrom" class="input" value="${esc(detail.bounds.start)}" max="${esc(todayStr())}"></label><label class="tiny">To<br><input type="date" id="drillTo" class="input" value="${esc(detail.bounds.end)}" max="${esc(todayStr())}"></label><button type="button" class="btn ghost" onclick="App.drillDates('${esc(code)}')">Show entries</button><span class="tiny muted">Opening balance is carried to the From date. These dates also become the Finance Books reporting period.</span></div>
      <div class="tbl-wrap"><table class="account-ledger-table"><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
      <tbody>${rows||'<tr><td colspan=6 class="empty">No entries in this period</td></tr>'}</tbody></table></div></div>
      <div class="modal-foot"><button class="btn ghost" onclick="App.printLedger('${esc(code)}')">Print</button><button class="btn primary" onclick="App.exportAccountLedgerCsv('${esc(code)}')">↓ Download CSV</button><button class="btn ghost" onclick="App.closeModal()">Close</button></div>`;
    document.getElementById("modalBg").classList.add("show");if(window.AccazaReportPagination)window.AccazaReportPagination.apply(m,'ledger-'+code,true);
  },
  /* Ledger date filter: drives the shared reporting period (the bounded journal query Books already
     uses), so the entries, opening balance, print and CSV all come from one authority. The open
     ledger redraws itself in render() once the period's journal has loaded. */
  drillDates(code){
    var from=(document.getElementById('drillFrom')||{}).value,to=(document.getElementById('drillTo')||{}).value;
    try{window.AccazaReportPeriod.validate(from,to);}catch(e){return alert(e.message||e);}
    var body=document.querySelector('#modal .account-ledger-table tbody');if(body)body.innerHTML='<tr><td colspan="6" class="empty">Loading entries for '+esc(from)+' to '+esc(to)+'…</td></tr>';
    if(window.AccazaReportPagination){window.AccazaReportPagination.reset('ledger-'+code);window.AccazaReportPagination.reset('books-'+CURRENT);}
    try{var p=window.AccazaReportPeriod.set({mode:'custom',customFrom:from,customTo:to});PERIOD=p.mode||PERIOD;}catch(e){alert(e.message||e);this.drill(code);}
  },
  exportAccountLedgerCsv(code){exportAccountLedgerCsv(code);},
  printLedger(code){printAccountLedger(code);},
  printFinancePage(title){printFinancePage(title);}
};

/* ---------- live Cash Flow (authoritative Finance movements) ---------- */
let CF_TO=todayStr(), CF_FROM=CF_TO.slice(0,8)+'01';
function cfAccounts(){const m=window.__cfAccounts||{};return Object.keys(m).map(id=>Object.assign({id},m[id]||{})).sort((a,b)=>(a.order||0)-(b.order||0)||String(a.name||'').localeCompare(String(b.name||'')));}
function cfMovements(){const m=window.__financialMovements||{};return Object.keys(m).map(id=>Object.assign({id},m[id]||{})).sort((a,b)=>Number(a.occurredAt||0)-Number(b.occurredAt||0));}
function cfDay(ts){const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(Number(ts)||Date.now())),v={};parts.forEach(p=>v[p.type]=p.value);return v.year+'-'+v.month+'-'+v.day;}
function cfDeltas(m){const out={};(m.lines||[]).forEach(l=>{const a=String(l.account||''),v=(Number(l.debit)||0)-(Number(l.credit)||0);let k='';if(a.indexOf('asset:cash_account:')===0)k=a.slice(19);else if(a==='asset:register_cash')k='register';else if(a==='asset:cash_awaiting_deposit')k='undeposited';else if(a==='asset:petty_cash')k='petty';if(k)out[k]=r2((out[k]||0)+v);});return out;}
function cfCashDelta(m){return r2(Object.values(cfDeltas(m)).reduce((s,v)=>s+v,0));}
function cfIsCorrection(m){return String(m&&m.sourceType||'')==='booksManualJournal'||/^manual_books_journal/.test(String(m&&m.type||''));}
function cfMovementDay(m,accounts){const ledgerDay=cfDay(m&&m.occurredAt),opening=/^opening_balance/.test(String(m&&m.type||''))&&String(m&&m.sourceType||'')==='cashAccount',account=opening&&(accounts||{})[String(m&&m.sourceId||'')],effective=String(account&&account.openingDate||'').slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(effective)?effective:ledgerDay;}
function cfJournalBalance(code,cutoff,inclusive){return r2(ENTRIES().filter(e=>{const d=String(e&&e.date||'').slice(0,10);return d&&(inclusive?d<=cutoff:d<cutoff);}).reduce((s,e)=>s+(e.lines||[]).reduce((n,l)=>n+(l.code===code?(Number(l.debit)||0)-(Number(l.credit)||0):0),0),0));}
function cfCategory(m,net){const x={order_sale:'Sales',order_refund:'Refunds',order_void:'Voided sales',platform_payout_deposit:'Platform payouts received',receivable_collected:'Receivable collections',payable_paid:'Supplier / bill payments',payable_paid_batch:'Supplier / bill payments',shift_payin:'Register cash-ins',shift_tips_declared:'Customer tips declared in Z report',shift_payout:'Register pay-outs',shift_cash_variance:net>0?'Cash overage':'Owner cash withdrawal',petty_cash_expense:'Cash expenses from Undeposited Collection',petty_cash_void:'Cash-expense reversals',revolving_fund_owner_withdrawal:'Owner withdrawals from Undeposited Collection',revolving_fund_owner_withdrawal_void:'Owner-withdrawal reversals',petty_cash_replenishment:'Historical Revolving Fund replenishment',revolving_fund_purchase_advance:'Supplier payments pending inventory allocation',revolving_fund_purchase_advance_void:'Supplier-payment allocation reversals',revolving_fund_supplier_payment_return:'Supplier payments returned to Undeposited Collection',register_cash_deposit:'Internal cash transfer',opening_balance:'Opening funds introduced'};return x[m.type]||(net>0?'Other cash received':'Other cash paid');}
// Opening cash comes from server day/month cash indexes plus the cash-account opening
// movements; only the selected period's movements are downloaded (AccazaCashFlowBasis).
function cfBasisInput(from,to){return {from:from,to:to,accounts:window.__cfAccounts||{},movements:window.__cashFlowPeriodReady?(window.__financialMovements||{}):null,monthly:window.__cashFlowMonthlyReady?(window.__cashFlowMonthly||{}):null,daily:window.__cashFlowDailyMonth?(window.__cashFlowDaily||{}):null,dailyMonth:window.__cashFlowDailyMonth||'',openings:window.__cashFlowOpeningsReady?(window.__cashFlowOpenings||{}):null,groups:window.__cashFlowGroups||{},meta:window.__cashFlowIndexMeta||null,categoryOf:cfCategory,isCorrection:cfIsCorrection};}
function cfStatement(){
  const selected=typeof periodBounds==='function'?periodBounds():{start:CF_FROM,end:CF_TO};CF_FROM=selected.start;CF_TO=selected.end;
  const accs=cfAccounts(),input=cfBasisInput(CF_FROM,CF_TO),ready=!!(window.AccazaCashFlowBasis&&window.AccazaCashFlowBasis.ready(input));
  const basis=ready?window.AccazaCashFlowBasis.statement(input):{begin:{},ending:{},add:{},ded:{},detail:[],corrections:0,correctionDetail:[],openingSources:[]};
  const begin=basis.begin,ending=basis.ending,add=basis.add,ded=basis.ded,openingSources=new Set(basis.openingSources);
  function bump(target,k,v){target[k]=r2((target[k]||0)+v);}
  accs.forEach(a=>{if(openingSources.has(a.id))return;const d=a.openingDate||CF_FROM,v=Number(a.opening)||0;if(d<CF_FROM)bump(begin,a.id,v);if(d<=CF_TO)bump(ending,a.id,v);if(d>=CF_FROM&&d<=CF_TO&&Math.abs(v)>=.005){bump(v>0?add:ded,'Opening funds introduced',Math.abs(v));}});
  const floatBegin=cfJournalBalance('1005',CF_FROM,false),floatEnd=cfJournalBalance('1005',CF_TO,true);begin.register=r2((begin.register||0)-floatBegin);ending.register=r2((ending.register||0)-floatEnd);begin.float=floatBegin;ending.float=floatEnd;
  const keys=accs.map(a=>a.id).concat(['register','float','undeposited','petty']),sum=o=>r2(Object.values(o).reduce((s,v)=>s+(Number(v)||0),0));return {loading:!ready,accs,keys,begin,ending,add,ded,detail:basis.detail,corrections:r2(basis.corrections),correctionDetail:basis.correctionDetail,totBegin:sum(begin),totEnd:sum(ending),totAdd:sum(add),totDed:sum(ded)};
}
function cfName(k){const a=cfAccounts().find(x=>x.id===k);return a?a.name:k==='register'?'Cash on Hand':k==='float'?'Register Cash Float':k==='undeposited'?'Undeposited Collection':'Revolving Fund';}
function cfAccountLedgerBalance(id){return window.AccazaCashFlowBasis?r2(window.AccazaCashFlowBasis.ledgerBalance(id,window.__cashFlowMonthly||{},window.__cashFlowOpenings||{})):0;}
App.cashAccountEdit=function(id,loadedCurrent){const a=(window.__cfAccounts||{})[id]||{},isNew=!id,m=document.getElementById('modal');if(!isNew&&loadedCurrent==null){if(!window.__booksCashBalances)return alert('Current cash balances are not ready. Refresh Finance Books before editing this account.');m.innerHTML='<div class="modal-head"><h3>Loading current ledger cash…</h3><button class="x" onclick="App.closeModal()">×</button></div><div class="modal-body"><div class="hint">Reading the maintained cash-balance summary before allowing an opening-balance correction.</div></div>';document.getElementById('modalBg').classList.add('show');return window.__booksCashBalances().then(function(result){if(!result||result.source!=='cashBalanceSummary'||!result.balances||!Object.prototype.hasOwnProperty.call(result.balances,id)||!Number.isFinite(result.balances[id]))throw new Error('The authoritative cash summary is unavailable for this account.');App.cashAccountEdit(id,result.balances[id]);}).catch(function(error){App.closeModal();alert('Could not load the current cash balance: '+((error&&error.message)||error));});}const current=isNew?0:Number(loadedCurrent)||0;App._cashOpening={id:id||'',oldOpening:Number(a.opening)||0,current};m.innerHTML=`<div class="modal-head"><h3>${isNew?'Add cash account':'Correct cash-account opening'}</h3><button class="x" onclick="App.closeModal()">×</button></div><div class="modal-body"><div class="field"><label>Account name</label><input id="cfa_name" value="${esc(a.name||'')}"/></div><div class="grid2"><div class="field"><label>Type</label><select id="cfa_type"><option value="bank" ${a.type==='bank'?'selected':''}>Bank</option><option value="ewallet" ${a.type==='ewallet'?'selected':''}>E-wallet</option></select></div><div class="field"><label>Opening balance date</label><input id="cfa_date" type="date" value="${a.openingDate||todayStr()}"/></div></div><div class="field"><label>Correct opening balance</label><input id="cfa_open" type="number" step=".01" value="${Number(a.opening)||0}" oninput="App.cashOpeningPreview()"/></div><div id="cfa_preview" class="balance-bar"></div><div class="grid2"><div class="field"><label>Supporting reference</label><input id="cfa_ref" placeholder="Cash count, bank statement or approval ID"/></div><div class="field"><label>Reason for correction</label><input id="cfa_reason" placeholder="Required when the opening changes"/></div></div><div class="field"><label>Payment methods routed here (comma-separated)</label><input id="cfa_feed" value="${esc((a.feedMethods||[]).join(', '))}" placeholder="GCash, Bank Transfer"/></div><div class="field"><label>Account number</label><input id="cfa_number" value="${esc(a.number||'')}" placeholder="e.g. 0927 692 4831"/><div class="hint">Digits identify this account. GCash, G-Cash and Gcash are the same wallet, so the number - not the name - is what tells the customer's payment which account it reached.</div></div><div class="hint">The difference posts once to this cash account against Owner's Capital. If its date is the report's first day, it appears as opening funds introduced during the period—not as cash held before that day. Later receipts and payments are never rewritten.</div></div><div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.cashAccountSave('${id||''}',this)">Save correction</button></div>`;document.getElementById('modalBg').classList.add('show');App.cashOpeningPreview();};
// One form creates a bank / e-wallet: its Finance Books ledger account and the cash account every payment screen lists (Xero-style).
App.nextBankCode=function(kind){const taken=new Set(DB.accounts.map(a=>String(a.code)).concat(Object.values(window.__cashAccountMap||{}).map(String))),ranges=kind==='ewallet'?[[1022,1029]]:[[1010,1019],[1031,1039]];for(const [a,b] of ranges)for(let n=a;n<=b;n++)if(!taken.has(String(n)))return String(n);return '';};
App.bankAccountForm=function(code,typedCode){if(!window.__booksUser)return alert('Sign in to Finance Books first.');const existing=code?acc(code):null,m=document.getElementById('modal'),kind='bank',suggested=code||typedCode||App.nextBankCode(kind);m.innerHTML=`<div class="modal-head"><h3>${existing?'Make '+esc(existing.code)+' a bank account':'Add bank account'}</h3><button class="x" onclick="App.closeModal()">×</button></div><div class="modal-body"><div class="grid2"><div class="field"><label>Name</label><input id="ba_name" value="${esc(existing?existing.name:'')}" placeholder="e.g. Maribank"/></div><div class="field"><label>Type</label><select id="ba_kind" ${code||typedCode?'':'onchange="App.bankKindChanged()"'}><option value="bank">Bank</option><option value="ewallet">E-wallet</option></select></div></div><div class="grid2"><div class="field"><label>Finance Books code</label><input id="ba_code" value="${esc(suggested)}" ${code?'readonly':''} placeholder="1010-1039"/></div><div class="field"><label>Opening balance date</label><input id="ba_date" type="date" value="${todayStr()}"/></div></div><div class="field"><label>Opening balance (money already in the account)</label><input id="ba_open" type="number" step=".01" value="0"/></div><div class="grid2"><div class="field"><label>Bank statement reference</label><input id="ba_ref" placeholder="Required when opening is not zero"/></div><div class="field"><label>Reason</label><input id="ba_reason" placeholder="e.g. Existing balance when the account was added"/></div></div><div class="hint">This creates the ledger account <b>and</b> the bank account in one step. It appears right away in Purchases, Cash Payments, Payables, deposits and POS payment routing. The opening balance posts once to this account against Owner's Capital.${existing?' A code that already has journals must have them voided first; post them again after converting so the money lands in the bank account.':''}</div></div><div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.bankAccountCreate(this,${code?'true':'false'})">${existing?'Make bank account':'Add bank account'}</button></div>`;document.getElementById('modalBg').classList.add('show');};
App.bankKindChanged=function(){const k=document.getElementById('ba_kind').value,c=document.getElementById('ba_code');if(c)c.value=App.nextBankCode(k);};
App.bankAccountCreate=function(btn,converting){if(!window.__cashAccountSave)return alert('Live Finance service is not ready.');const name=document.getElementById('ba_name').value.trim(),kind=document.getElementById('ba_kind').value,code=document.getElementById('ba_code').value.trim(),opening=Number(document.getElementById('ba_open').value)||0,reference=document.getElementById('ba_ref').value.trim(),reason=document.getElementById('ba_reason').value.trim();if(!name)return alert('Enter the bank or e-wallet name.');if(code&&!isBankLedgerCode(code))return alert('Use a Finance Books code from 1010 to 1039 (1030 is retired).');if(!converting&&code&&acc(code))return alert('Finance Books '+code+' already exists. Use "Make bank account" on that row in Chart of Accounts.');if(Math.abs(opening)>=.005&&(!reference||!reason))return alert('Enter the bank statement reference and reason for the opening balance.');btn.disabled=true;window.__cashAccountSave({action:'upsert',commandId:'bankacct_'+Date.now(),accountId:'acc_'+Date.now().toString(36),booksCode:code,name,type:kind,opening,openingDate:document.getElementById('ba_date').value||todayStr(),reference,reason,feedMethods:[]}).then(r=>{App.closeModal();alert(name+' is ready as Finance Books '+((r&&r.booksCode)||code)+'. It can now be selected in every payment screen.');}).catch(e=>{alert('Could not add bank account: '+((e&&e.message)||e));btn.disabled=false;});};
App.cashOpeningPreview=function(){const p=App._cashOpening||{oldOpening:0,current:0},target=Number((document.getElementById('cfa_open')||{}).value)||0,adjustment=r2(target-p.oldOpening),result=r2(p.current+adjustment),el=document.getElementById('cfa_preview');if(el){el.className='balance-bar '+(Math.abs(adjustment)<.005?'ok':'off');el.innerHTML='<span>Ledger cash '+peso(p.current)+' · adjustment '+(adjustment>=0?'+':'−')+peso(Math.abs(adjustment))+'</span><span>Resulting cash '+peso(result)+'</span>';}};
App.cashAccountSave=function(id,btn){if(!window.__cashAccountSave)return alert('Live Finance service is not ready.');const name=document.getElementById('cfa_name').value.trim(),opening=Number(document.getElementById('cfa_open').value)||0,p=App._cashOpening||{oldOpening:0},changed=Math.abs(r2(opening-p.oldOpening))>=.005,reference=document.getElementById('cfa_ref').value.trim(),reason=document.getElementById('cfa_reason').value.trim();if(!name)return alert('Enter an account name.');if(changed&&!reference)return alert('Enter the cash count, bank statement or approval reference.');if(changed&&!reason)return alert('Explain why the opening balance is being corrected.');btn.disabled=true;window.__cashAccountSave({action:'upsert',commandId:'cashacct_'+Date.now(),accountId:id||('acc_'+Date.now().toString(36)),name,type:document.getElementById('cfa_type').value,opening,openingDate:document.getElementById('cfa_date').value||todayStr(),reference,reason,feedMethods:document.getElementById('cfa_feed').value.split(',').map(x=>x.trim()).filter(Boolean),number:(document.getElementById('cfa_number')||{}).value||''}).then(()=>App.closeModal()).catch(e=>{alert('Could not save account: '+((e&&e.message)||e));btn.disabled=false;});};
App.runControlAudit=function(btn){if(!window.__auditControls){alert('Live Finance service is not ready — sign in and refresh.');return;}if(btn){btn.disabled=true;btn.textContent='Auditing…';}window.__auditControls().then(function(r){window.__controlAudit=r||{};if(window.App&&App.render)App.render();}).catch(function(e){if(btn){btn.disabled=false;btn.textContent='Run control audit';}alert('Audit failed: '+((e&&e.message)||e));});};
App.repairCashPaymentBankLedger=function(id,btn){
  if(!window.__booksRepairCashLedger)return alert('Repair service is not ready — sign in and refresh Accaza Books.');
  if(!confirm('Rebuild the missing bank or e-wallet cash-register row from the existing Finance Books posting? This does not create a new expense, cash payment, or Finance journal.'))return;
  btn.disabled=true;const old=btn.textContent;btn.textContent='Repairing…';
  window.__booksRepairCashLedger({voucherId:id}).then(function(r){if(!r||!r.cashLedgerRepaired)throw new Error('The register row was not rebuilt. Refresh the audit and verify the original posting.');alert('Cash register repaired from the existing Finance Books posting. No Finance journal was changed.');return window.__auditControls();}).then(function(audit){window.__controlAudit=audit||{};if(window.App&&App.render)App.render();}).catch(function(e){alert('Could not repair cash register: '+((e&&e.message)||e));btn.disabled=false;btn.textContent=old;});
};
App.controlAuditAction=function(issue){if(issue&&issue.repairAction==='repair_cash_payment_bank_ledger')return '<button class="btn sm" onclick="App.repairCashPaymentBankLedger(\''+esc(issue.source||'')+'\',this)">Repair cash register</button>';return issue&&issue.actionTarget?'<button class="btn sm" onclick="App.openControlResolution(\''+esc(issue.actionTarget)+'\',\''+esc(issue.source||'')+'\',this)">'+esc(issue.actionLabel||'Open solution')+'</button>':'';};
App.openControlResolution=function(target,source,btn){
  if(target==='repair_reversed_payout')return App.repairPayoutDeposit(source,btn);
  if(target==='repair_finance_dates')return App.repairFinanceDates(btn);
  if(target==='edit_payout_reference'){try{sessionStorage.setItem('accazaOpenPayoutMetadata',source);}catch(e){}window.location.href='admin.html';return;}
  if(target&&target.indexOf('admin_')===0){window.location.href='admin.html';return;}
  if(target==='books_transactions'){App.go('transactions');return;}
  App.go('cashflow');
};
App.cfRecordDeposit=function(kind,id){if(kind!=='payout')return App.cfRecordCustodyDeposit();const accs=cfAccounts();if(!accs.length)return alert('Add a cash account first.');const source=(window.__platformPayouts||{})[id];if(!source)return;const amount=Number(source.actualPayout)||0,m=document.getElementById('modal');m.innerHTML=`<div class="modal-head"><h3>Record platform payout deposit</h3><button class="x" onclick="App.closeModal()">×</button></div><div class="modal-body"><div class="field"><label>Deposit to</label><select id="cfd_acct">${accs.map(a=>`<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></div><div class="grid2"><div class="field"><label>Date</label><input id="cfd_date" type="date" value="${todayStr()}"/></div><div class="field"><label>Amount</label><input value="${amount}" disabled/></div></div><div class="field"><label>Bank transaction / platform statement reference</label><input id="cfd_ref" placeholder="Required"/></div></div><div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.cfSaveDeposit('payout','${id}',this)">Record deposit</button></div>`;document.getElementById('modalBg').classList.add('show');};
App.cfSaveDeposit=function(kind,id,btn){const reference=document.getElementById('cfd_ref').value.trim();if(!reference)return alert('Enter the deposit or bank transaction reference.');btn.disabled=true;window.__financeCmd({action:'payout_deposit',commandId:'payoutdep_'+Date.now(),payoutId:id,date:document.getElementById('cfd_date').value,accountId:document.getElementById('cfd_acct').value,ref:reference}).then(()=>App.closeModal()).catch(e=>{alert('Could not record deposit: '+((e&&e.message)||e));btn.disabled=false;});};
App.cfCustodyDepositTotal=function(){const total=Array.from(document.querySelectorAll('[data-cfd-allocation]')).reduce((sum,input)=>sum+(Number(input.value)||0),0),el=document.getElementById('cfd_total');if(el)el.textContent=peso(r2(total));};
App.cfRecordCustodyDeposit=function(){const ids=Array.from(document.querySelectorAll('[data-cf-custody]:checked')).map(input=>input.getAttribute('data-cf-custody')).filter(Boolean),custody=window.__cashCustody||{},rows=ids.map(id=>Object.assign({id},custody[id]||{})).filter(row=>Number(row.remaining)>0),accs=cfAccounts();if(!rows.length)return alert('Select the custody sources that are physically included in this deposit.');if(!accs.length)return alert('Add a cash account first.');const m=document.getElementById('modal');m.innerHTML=`<div class="modal-head"><h3>Record register-cash deposit</h3><button class="x" onclick="App.closeModal()">×</button></div><div class="modal-body"><div class="hint">Use one bank-deposit reference for the cash actually handed over. Each amount is limited to its current available balance after approved cash payments and prior deposits.</div><div class="field"><label>Deposit to</label><select id="cfd_acct">${accs.map(a=>`<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></div><div class="grid2"><div class="field"><label>Deposit date</label><input id="cfd_date" type="date" value="${todayStr()}"/></div><div class="field"><label>Deposit slip / transfer reference</label><input id="cfd_ref" placeholder="Required"/></div></div><div class="tbl-wrap"><table><thead><tr><th>Cash custody source</th><th class="num">Available now</th><th class="num">Amount in this deposit</th></tr></thead><tbody>${rows.map(row=>`<tr><td><b>${esc(financeCustodyRef(row))}</b><div class="tiny muted">${row.closedAt?new Date(row.closedAt).toLocaleDateString('en-PH'):''}</div></td><td class="num">${peso(row.remaining)}</td><td class="num"><input data-cfd-allocation="${esc(row.id)}" type="number" min="0.01" max="${Number(row.remaining)}" step="0.01" value="${Number(row.remaining)}" oninput="App.cfCustodyDepositTotal()" style="max-width:9rem;text-align:right"/></td></tr>`).join('')}</tbody></table></div><div class="balance-bar ok"><span>Actual cash being deposited</span><b id="cfd_total"></b></div></div><div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.cfSaveCustodyDeposit(this)">Record selected deposit</button></div>`;document.getElementById('modalBg').classList.add('show');App.cfCustodyDepositTotal();};
App.cfSaveCustodyDeposit=function(btn){const custody=window.__cashCustody||{},allocations={},inputs=Array.from(document.querySelectorAll('[data-cfd-allocation]'));let total=0;for(const input of inputs){const id=input.getAttribute('data-cfd-allocation'),use=r2(Number(input.value)||0),available=r2(Number((custody[id]||{}).remaining)||0);if(!(use>0))continue;if(use>available+.009)return alert('The available cash for one selected source has changed. Refresh Cash Flow and review the physical cash before recording this deposit.');allocations[id]=use;total=r2(total+use);}if(!(total>0))return alert('Enter the cash amount actually included in this deposit.');const reference=document.getElementById('cfd_ref').value.trim();if(!reference)return alert('Enter the deposit slip or transfer reference.');btn.disabled=true;window.__financeCmd({action:'cash_deposit',commandId:'cashdep_'+Date.now(),allocations,date:document.getElementById('cfd_date').value,accountId:document.getElementById('cfd_acct').value,reference}).then(()=>App.closeModal()).catch(e=>{alert('Could not record deposit: '+((e&&e.message)||e)+'. Refresh Cash Flow before retrying; no partial deposit was posted.');btn.disabled=false;});};
App.repairPayoutDeposit=function(id,btn){
  const payout=(window.__platformPayouts||{})[id];
  if(!payout||!payout.reversed||!payout.depositMovementId||payout.depositReversalMovementId)return alert('This payout no longer has an orphaned deposit to repair.');
  if(!window.__booksRepairPayout)return alert('Repair service is not ready — sign in and refresh Accaza Books.');
  const reason=prompt('Correction reason','Deposit was recorded after the payout had already been reversed.');
  if(!reason||!reason.trim())return;
  if(!confirm('Post an audited correction for '+peso(payout.actualPayout)+'? This will restore Platform Payouts in Transit and remove the orphaned receipt from '+cfName(payout.accountId)+'. Original entries will remain visible.'))return;
  btn.disabled=true;const old=btn.textContent;btn.textContent='Repairing…';
  window.__booksRepairPayout({payoutId:id,amount:Number(payout.actualPayout)||0,reason:reason.trim()}).then(function(r){alert((r.duplicate?'This deposit was already repaired.':'Repair posted: '+peso(r.amount)+'.')+' The control exception will disappear when live Books refreshes.');}).catch(function(e){alert('Could not repair payout deposit: '+((e&&e.message)||e));btn.disabled=false;btn.textContent=old;});
};
App.repairLateJournalCorrection=function(id,btn){
  if(!window.__financeCmd)return alert('Live Finance service is not ready — sign in and refresh Accaza Books.');
  const reason=prompt('Correction reason','Move the mechanical correction reversal back to the original accounting period.');if(!reason||!reason.trim())return;
  if(!confirm('Repair the correction-period mismatch? The original audit history will remain, two controlled offsetting entries will restore the proper dates, and total cash will not change.'))return;
  btn.disabled=true;const old=btn.textContent;btn.textContent='Repairing…';
  window.__financeCmd({action:'repair_late_manual_journal_correction',commandId:'periodrepair_'+id,originalMovementId:id,reason:reason.trim()}).then(function(r){alert((r.duplicate?'This correction was already repaired.':'Correction periods repaired.')+' Security Bank and Cash on Hand will refresh after the audited entries reach Books.');}).catch(function(e){alert('Could not repair correction periods: '+((e&&e.message)||e));btn.disabled=false;btn.textContent=old;});
};

App.repairFinanceDates=function(btn){
  if(!window.__repairFinanceDates)return alert('Live Finance service is not ready — sign in and refresh Accaza Books.');
  if(btn){btn.disabled=true;btn.textContent='Loading preview…';}
  window.__repairFinanceDates({action:'preview'}).then(function(r){
    if(btn){btn.disabled=false;btn.textContent='Repair date mismatches';}
    var list=(r&&r.mismatches)||[],count=(r&&r.count)||0,ambiguous=(r&&r.ambiguous)||0;
    if(!count)return alert('No finance-date mismatches to repair. Every finance movement matches its cash-ledger date and every void posts on its sale date.');
    // A void belongs on its sale date (owner decision 16 Oct 2026); cash movements on their cash-ledger date.
    var rows=list.map(function(m){var amb=m.ambiguous,locked=amb||!!m.locked,isVoid=m.basis==='void_sale_date',note=amb?'ambiguous — skipped':(m.locked?String(m.locked)+' — skipped':'');return '<tr'+(locked?' style="opacity:.5"':'')+'><td><input type="checkbox" class="rfd-chk" value="'+esc(m.movementId)+'" '+(locked?'disabled':'checked')+'/></td><td><div class="tiny">'+esc(isVoid?'Void → sale date':'Cash → cash-ledger date')+'</div><div class="tiny muted">'+esc(financeMovementRef(m.movementId))+(m.voidReason?' · '+esc(m.voidReason):'')+'</div></td><td>'+esc(m.currentDate||'')+'</td><td>'+esc(m.targetDate||'')+(note?' <span class="tiny muted">('+esc(note)+')</span>':'')+'</td><td class="num">'+peso(Math.abs(Number(m.amount)||0))+'</td><td>'+(isVoid&&m.restockable&&!locked?'<label class="tiny"><input type="checkbox" class="rfd-restock" value="'+esc(m.orderId)+'"/> Return stock</label>':'')+'</td></tr>';}).join('');
    var m=document.getElementById('modal');
    m.innerHTML='<div class="modal-head"><h3>Repair finance-date mismatches</h3><button class="x" onclick="App.closeModal()">×</button></div>'+
      '<div class="modal-body">'+
      '<div class="hint">Each checked movement is re-dated: a cash movement to its cash-ledger date, a void to its original sale date (so Finance Books and Admin net sales agree). Tick <b>Return stock</b> only for a duplicate or wrong entry whose drink was never made. Nothing is edited in place — the system posts a net-zero immutable reversal at the wrong date and a matching repost at the correct date. Original entries stay in the audit trail; total cash and balances do not change.</div>'+
      (ambiguous?'<div class="tiny" style="color:#9d3028">'+ambiguous+' movement(s) map to more than one cash date and are skipped — review those manually.</div>':'')+
      '<div class="tbl-wrap" style="max-height:42vh;overflow:auto"><table><thead><tr><th></th><th>Movement</th><th>From</th><th>To (correct date)</th><th class="num">Amount</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
      '<div class="field"><label>Correction reason (required)</label><input id="rfd_reason" placeholder="e.g. Re-date platform-payout deposits to their cash-settlement dates"/></div>'+
      '</div>'+
      '<div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.repairFinanceDatesApply(this)">Repair checked movements</button></div>';
    document.getElementById('modalBg').classList.add('show');
  }).catch(function(e){if(btn){btn.disabled=false;btn.textContent='Repair date mismatches';}alert('Could not load preview: '+((e&&e.message)||e));});
};
App.repairFinanceDatesApply=function(btn){
  var reason=((document.getElementById('rfd_reason')||{}).value||'').trim();
  if(!reason)return alert('Enter a correction reason.');
  var ids=Array.prototype.slice.call(document.querySelectorAll('.rfd-chk:checked')).map(function(c){return c.value;});
  if(!ids.length)return alert('Select at least one movement to repair.');
  var restock=Array.prototype.slice.call(document.querySelectorAll('.rfd-restock:checked')).map(function(c){return c.value;});
  if(!confirm('Re-date '+ids.length+' movement(s) to their correct dates'+(restock.length?' and return stock for '+restock.length+' order(s)':'')+'? This posts audited reverse-and-repost entries; nothing is edited in place.'))return;
  btn.disabled=true;var old=btn.textContent;btn.textContent='Repairing…';
  window.__repairFinanceDates({action:'apply',reason:reason,movementIds:ids,restockOrderIds:restock}).then(function(r){
    App.closeModal();
    alert('Re-dated '+((r&&r.repaired)||0)+' movement(s)'+((r&&r.skipped)?' · '+r.skipped+' skipped':'')+'. Re-running the control audit…');
    if(App.runControlAudit)App.runControlAudit();
  }).catch(function(e){alert('Could not repair dates: '+((e&&e.message)||e));btn.disabled=false;btn.textContent=old;});
};

/* Dashboard totals (Receivables open, Payables open, Working capital) render on the startup path, so
   these helpers must stay in the always-loaded bundle. The receivables/payables pages that also use
   them live in subledgers.js, which loads only on controlled routes. */
function openDocs(map){ return Object.keys(map||{}).map(function(k){return Object.assign({id:k}, map[k]||{});}).filter(function(d){return (d.status||'open')==='open' && (Number(d.remainingAmount!=null?d.remainingAmount:d.amount)||0)>0;}); }
function adminSalesAr(){
  var combined=Object.assign({},window.__booksArchivedOrders||{},window.__booksActiveOrders||{}),rows=[];
  Object.keys(combined).forEach(function(id){var o=combined[id]||{},channel=String(o.channel||'').toLowerCase();if(o.source!=='pos'||(channel!=='grabfood'&&channel!=='foodpanda')||o.voided===true||(o.settlementStatus||'unsettled')==='settled')return;var gross=Number(o.grossPlatform||o.subtotal||o.total)||0,net=o.netPlatform!=null?(Number(o.netPlatform)||0):r2(gross-(Number(o.commission)||0)-(Number(o.platformDiscount)||0)-(Number(o.platformWht)||0)-(Number(o.platformVat)||0)-(Number(o.platformAdsMarketing)||0)-(Number(o.platformMarketingFee)||0));if(Math.abs(net)<.005)return;rows.push({id:id,channel:channel,date:String(o.completedAt||o.receivedAt||o.createdAt||o.timestamp||''),ref:o.platformOrderRef||o.orderNumber||id,amount:r2(net)});});
  rows.sort(function(a,b){return String(b.date).localeCompare(String(a.date));});var byChannel={grabfood:0,foodpanda:0};rows.forEach(function(x){byChannel[x.channel]=r2(byChannel[x.channel]+x.amount);});return{rows:rows,byChannel:byChannel,total:r2(byChannel.grabfood+byChannel.foodpanda)};
}
function arApTotals(){
  var ar=r2(adminSalesAr().total+openDocs(window.__arMap).reduce(function(s,d){return s+(Number(d.remainingAmount!=null?d.remainingAmount:d.amount)||0);},0));
  var ap=openDocs(window.__apMap).reduce(function(s,d){return s+(Number(d.remainingAmount!=null?d.remainingAmount:d.amount)||0);},0);
  return {ar:ar, ap:ap, net:ar-ap};
}

/* ============================================================ PAGES ============================================================ */
const PAGES = {
  dashboard(){
    const pl=plData();
    const cash = ["1000","1010","1011","1012","1013","1014","1020","1021"].reduce((s,c)=>s+accountBalance(c,false),0); // cash across all time
    const ar = accountBalance("1100",false);
    const ap = accountBalance("2000",false);
    const workingCapital = workingCapitalAt(periodBounds().end);
    const cogsPct = pl.netSales>0 ? (pl.totalCogs/pl.netSales*100) : 0;
    const grossPct = pl.netSales>0 ? (pl.gross/pl.netSales*100) : 0;
    const topExp = pl.expense.slice().sort((a,b)=>b.bal-a.bal)[0];
    const kpi=(lbl,val,sub,cls)=>`<div class="kpi ${cls||''}"><div class="lbl">${lbl}</div><div class="val">${val}</div><div class="sub">${sub||''}</div></div>`;
    return `<div class="page-head"><div><h2>Dashboard</h2><p>${periodLabel()} · ${DB.meta&&DB.meta.name||''}</p></div>
        <div class="btn-row">${window.__booksUser?'<button class="btn" onclick="App.syncBooks(this)">↻ Sync all Finance transactions</button>':''}<button class="btn primary" onclick="App.newEntry()">+ New entry</button></div></div>
      <div class="hint">Live double-entry books. When signed in, POS sales, COGS, and cash post automatically, and receivables/payables read from your finance subledgers. Set opening balances to make the balance sheet and cash flow tie out.</div>
      <div class="kpis">
        ${kpi("Cash position", pesoNoDec(cash), "On hand + bank + wallet (all-time)", cash>=0?'good':'bad')}
        ${kpi("Sales ("+periodLabel()+")", pesoNoDec(pl.netSales), "Completed sales less refunds and voids")}
        ${kpi("Gross profit", pesoNoDec(pl.gross), grossPct.toFixed(1)+"% margin", pl.gross>=0?'good':'bad')}
        ${kpi("Net income", pesoNoDec(pl.net), pl.net>=0?'Profit':'Loss', pl.net>=0?'good':'bad')}
        ${kpi("COGS ratio", cogsPct.toFixed(1)+"%", "of sales")}
        ${(function(){var t=arApTotals(); return window.__booksUser
          ? kpi("Receivables (open)", pesoNoDec(t.ar), "Owed to us", 'good')+kpi("Payables (open)", pesoNoDec(t.ap), "We owe", 'bad')+kpi("Working capital", pesoNoDec(workingCapital.amount), "Current assets "+pesoNoDec(workingCapital.currentAssets)+" − current liabilities "+pesoNoDec(workingCapital.currentLiabilities), workingCapital.amount>=0?'good':'bad')
          : kpi("Receivable (Grab/Panda)", pesoNoDec(ar), "From journal")+kpi("Payables", pesoNoDec(ap), "From journal");})()}
        ${kpi("Top expense", topExp?topExp.a.name:"—", topExp?pesoNoDec(topExp.bal):"")}
      </div>
      <div class="two-col">
        <div class="card card-pad">
          <div class="section-label">Quick post</div>
          <p class="tiny muted" style="margin-top:-.2rem">Pre-filled, balanced entries for the transactions you run daily. Adjust the amounts, then post.</p>
          <div class="btn-row">
            ${QUICK.map((q,i)=>`<button class="chip" onclick="App.newEntry(QUICK[${i}].build())">${q.label}</button>`).join("")}
          </div>
        </div>
        <div class="card card-pad">
          <div class="section-label">This period at a glance</div>
          <table><tbody>
            <tr><td>Net sales</td><td class="num">${peso(pl.netSales)}</td></tr>
            <tr><td>Cost of goods sold</td><td class="num neg">(${peso(pl.totalCogs)})</td></tr>
            <tr class="sub-row"><td>Gross profit</td><td class="num">${peso(pl.gross)}</td></tr>
            <tr><td>Other income</td><td class="num">${peso(pl.totalOtherIncome)}</td></tr>
            <tr><td>Operating expenses</td><td class="num neg">(${peso(pl.totalExp)})</td></tr>
            ${pl.totalOtherExpense>0.005?`<tr><td>Other expenses</td><td class="num neg">(${peso(pl.totalOtherExpense)})</td></tr>`:''}
            <tr class="total-row"><td>Net ${pl.net>=0?'income':'loss'}</td><td class="num ${pl.net>=0?'pos':'neg'}">${peso(pl.net)}</td></tr>
          </tbody></table>
        </div>
      </div>`;
  },

  cashflow(){
    if(!window.__booksUser)return `<div class="page-head"><div><h2>Cash Flow</h2><p>Bank, wallet and cash movements</p></div></div><div class="empty"><div class="big">🏦</div><b>Sign in for live Cash Flow</b><br><span class="tiny">Cash Flow now lives in Finance / Books.</span></div>`;
    // The control audit reads the whole order archive and ledger on the server, so it runs
    // only from the "Run control audit" button, never on opening this tab.
    const s=cfStatement(),receiptRows=Object.keys(s.add).sort().map(k=>`<tr><td><span class="account-child">${esc(k)}</span></td><td class="num pos">${peso(s.add[k])}</td></tr>`).join('')||'<tr><td><span class="account-child muted">No receipts</span></td><td class="num muted">—</td></tr>',deductionRows=Object.keys(s.ded).sort().map(k=>`<tr><td><span class="account-child">${esc(k)}</span></td><td class="num neg">(${peso(s.ded[k])})</td></tr>`).join('')||'<tr><td><span class="account-child muted">No deductions</span></td><td class="num muted">—</td></tr>',correctionRows=s.correctionDetail.map(x=>`<tr><td><span class="account-child">${esc(x.type)}</span><div class="tiny muted">${esc(x.date)} · ${esc(financeMovementRef(x.id))}</div></td><td class="num">${x.net<0?'−':''}${peso(Math.abs(x.net))}</td></tr>`).join('')||'<tr><td><span class="account-child muted">No balance corrections</span></td><td class="num muted">—</td></tr>',balRows=obj=>s.keys.filter((k,i,a)=>a.indexOf(k)===i).map(k=>`<tr><td><span class="account-child">${esc(cfName(k))}</span></td><td class="num">${peso(obj[k]||0)}</td></tr>`).join(''),expected=r2(s.totBegin+s.totAdd-s.totDed+s.corrections),ties=Math.abs(expected-s.totEnd)<.01;
    const cards=s.accs.map(a=>`<div class="kpi"><div class="lbl">${esc(a.name)} · ${esc(a.type||'bank')}</div><div class="val">${peso(s.ending[a.id]||0)}</div><div class="sub">Closing balance · ${esc(CF_TO)}</div></div>`).join('');
    const activity=s.detail.slice().reverse().slice(0,100).map(x=>`<tr><td>${x.date}</td><td>${esc(x.type)}<div class="tiny muted">${esc(financeMovementRef(x.id))}</div></td><td class="num ${x.net>=0?'pos':'neg'}">${x.net>=0?peso(x.net):'('+peso(-x.net)+')'}</td></tr>`).join('');
    const allPayouts=Object.keys(window.__platformPayouts||{}).map(id=>Object.assign({id},window.__platformPayouts[id]||{})),payouts=allPayouts.filter(p=>!p.reversed&&!p.depositMovementId&&Number(p.actualPayout)>0),orphanedPayoutDeposits=allPayouts.filter(p=>p.reversed&&p.depositMovementId&&!p.depositReversalMovementId&&Number(p.actualPayout)>0),custody=Object.keys(window.__cashCustody||{}).map(id=>Object.assign({id},window.__cashCustody[id]||{})).filter(c=>Number(c.remaining)>0),payoutDepositRows=payouts.map(p=>`<tr><td>Platform payout · ${esc(p.channel||'')}</td><td>${p.settledAt?new Date(p.settledAt).toLocaleDateString('en-PH'):'—'}</td><td class="num">${peso(p.actualPayout)}</td><td><button class="btn sm" onclick="App.cfRecordDeposit('payout','${p.id}')">Deposit</button></td></tr>`).join(''),custodyDepositRows=custody.map(c=>`<tr><td>Register custody · <b>${esc(financeCustodyRef(c))}</b></td><td>${c.closedAt?new Date(c.closedAt).toLocaleDateString('en-PH'):'—'}</td><td class="num">${peso(c.remaining)}</td><td><label class="tiny"><input type="checkbox" data-cf-custody="${esc(c.id)}"/> Include</label></td></tr>`).join(''),exceptionRows=orphanedPayoutDeposits.map(p=>`<tr><td><b>Deposit recorded after payout reversal</b><div class="tiny muted">${esc(p.channel||'platform')} · ${esc(window.AccazaRef?AccazaRef.payout(p):'')}</div></td><td>${esc(cfName(p.accountId))}</td><td class="num neg">(${peso(p.actualPayout)})</td><td><button class="btn sm" onclick="App.repairPayoutDeposit('${p.id}',this)">Repair deposit</button></td></tr>`).join('');
    const movementById=new Map(cfMovements().map(m=>[m.id,m])),lateCorrections=cfMovements().filter(original=>{if(original.type!=='manual_books_journal'||!original.correctionReplacementId||!original.reversedByMovementId||original.lateCorrectionRepairId)return false;const reversal=movementById.get(original.reversedByMovementId),replacement=movementById.get(original.correctionReplacementId);if(!reversal||reversal.type!=='manual_books_journal_correction_reversal'||reversal.reversalOf!==original.id||!replacement||replacement.correctsMovementId!==original.id)return false;const lines=original.lines||[],cashOnly=lines.length>=2&&lines.every(l=>{const a=String(l.account||'');return a==='asset:register_cash'||a==='asset:cash_awaiting_deposit'||a==='asset:petty_cash'||a.indexOf('asset:cash_account:')===0;});return cashOnly&&Math.abs(cfCashDelta(original))<.005&&cfDay(reversal.occurredAt)>cfDay(original.occurredAt);}),lateCorrectionRows=lateCorrections.map(original=>{const reversal=movementById.get(original.reversedByMovementId),amount=(original.lines||[]).reduce((max,l)=>Math.max(max,Number(l.debit)||0,Number(l.credit)||0),0);return `<tr><td><b>Correction reversal posted in a later period</b><div class="tiny muted">${esc(window.AccazaRef?AccazaRef.movement(original):'')} · original ${cfDay(original.occurredAt)} · reversal ${cfDay(reversal.occurredAt)}</div></td><td>Cash-to-cash correction</td><td class="num neg">${peso(amount)}</td><td><button class="btn sm" onclick="App.repairLateJournalCorrection('${original.id}',this)">Repair periods</button></td></tr>`;}).join('');
    return `<div class="page-head"><div><h2>Cash Flow</h2><p>Authoritative cash statement · moved from Admin</p></div><div class="btn-row">${csvButton('cashflow')}<button class="btn" onclick="App.go('transactions')">Record transaction</button><button class="btn" onclick="App.go('settings')">Manage cash accounts</button></div></div>
      ${s.loading?'<div class="hint">Loading cash balances for this period…</div>':''}<div class="hint">Opening cash is the amount held at the end of the day before this report starts. Funds first recorded on the From date appear as cash received during the period. Transfers between Register Cash, Undeposited Collection and a bank stay in the audit trail but are excluded here because they do not increase or reduce total cash.</div>
      ${(function(){var audit=window.__controlAudit,maintenance=audit&&audit.systemDateMaintenance,issues=Array.isArray(audit&&audit.issues)?audit.issues:[];if(!audit)return '';var maintenanceText=maintenance&&maintenance.repaired?'<div class="tiny" style="color:#155724;margin-bottom:.55rem">System maintenance aligned '+maintenance.repaired+' historical Finance date'+(maintenance.repaired===1?'':'s')+' to their verified cash dates. No cash amount, account, or source record changed.</div>':'';if(!issues.length&&!maintenanceText)return '';var rows=issues.map(function(i){var action=App.controlAuditAction?App.controlAuditAction(i):'';return '<tr><td><b>'+esc(i.title||i.kind||'Control exception')+'</b><div class="tiny muted">'+esc(i.sourceLabel||'')+'</div></td><td>'+esc(i.solution||'Open the linked source record and use its controlled correction workflow.')+'</td><td>'+action+'</td></tr>';}).join('');return '<div class="card" style="margin-bottom:1rem"><div class="card-pad"><div class="section-label">Resolution guide</div><div class="tiny muted">Every remaining exception has a controlled next step. System-only date maintenance is completed automatically and is not a manager task.</div>'+maintenanceText+'</div>'+(rows?'<div class="tbl-wrap"><table><thead><tr><th>Exception</th><th>How to resolve it</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div>':'')+'</div>';})()}
      ${(function(){var a=window.__controlAudit;var b='<button class="btn primary" onclick="App.runControlAudit(this)">Run control audit</button> <button class="btn" onclick="App.repairFinanceDates(this)">Repair date mismatches</button>';if(!a)return '<div class="card" style="margin-bottom:1rem"><div class="card-pad"><div class="section-label">Financial control audit</div><div class="tiny muted">Server check for unbalanced entries, missing sale postings, suspense/clearing balances, off-chart balances, and unreviewed cash discrepancies.</div><div style="margin-top:.6rem">'+b+'</div></div></div>';var issues=Array.isArray(a.issues)?a.issues:[];/* Repair date mismatches is always in b: it must never depend on which issue the audit happens to find. */var rows=issues.map(function(i){var action=App.controlAuditAction?App.controlAuditAction(i):'';return '<tr><td>'+esc(i.severity||'')+'</td><td>'+esc(i.title||i.kind||'Control exception')+'</td><td>'+esc(i.sourceLabel||'')+'</td><td>'+esc(i.detail||'')+'</td><td class="num">'+(i.amount!=null?peso(i.amount):'')+'</td><td>'+action+'</td></tr>';}).join('');return '<div class="card" style="margin-bottom:1rem'+(issues.length?';border-color:#c96b62':'')+'"><div class="card-pad"><div class="section-label"'+(issues.length?' style="color:#9d3028"':'')+'>Financial control audit &middot; '+(a.issueCount||0)+' exception(s)</div><div class="tiny muted" style="margin-bottom:.4rem">'+b+'</div></div>'+(issues.length?'<div class="tbl-wrap"><table><thead><tr><th>Severity</th><th>Issue</th><th>Source</th><th>Detail</th><th class="num">Amount</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<div class="card-pad" style="color:#155724">No exceptions found.</div>')+'</div>';})()}
      ${orphanedPayoutDeposits.length?`<div class="card" style="margin-bottom:1rem;border-color:#c96b62"><div class="card-pad"><div class="section-label" style="color:#9d3028">Financial control exceptions · ${orphanedPayoutDeposits.length}</div><div class="tiny muted">These deposits were posted after their payouts had already been reversed. Repairing appends an approved correction; original entries remain in the audit trail.</div></div><div class="tbl-wrap"><table><thead><tr><th>Issue</th><th>Cash account</th><th class="num">Amount</th><th></th></tr></thead><tbody>${exceptionRows}</tbody></table></div></div>`:''}
      ${lateCorrections.length?`<div class="card" style="margin-bottom:1rem;border-color:#c96b62"><div class="card-pad"><div class="section-label" style="color:#9d3028">Journal period exceptions · ${lateCorrections.length}</div><div class="tiny muted">These corrected cash journals used a later date for their mechanical reversal. Repairing appends two matched entries so the original and late periods both net correctly; the corrected replacement and full audit history remain.</div></div><div class="tbl-wrap"><table><thead><tr><th>Issue</th><th>Scope</th><th class="num">Amount</th><th></th></tr></thead><tbody>${lateCorrectionRows}</tbody></table></div></div>`:''}
      <div class="kpis">${cards}</div>
      <div class="card card-pad" style="margin-bottom:1rem"><div class="page-head" style="margin-bottom:.6rem"><div><div class="section-label">Cash flow statement</div></div><div class="tiny">${esc(periodLabel())}</div></div>
        <div class="tbl-wrap"><table><thead><tr><th>Cash movement</th><th class="num">Amount</th></tr></thead><tbody>
          <tr class="group-account"><td>Opening cash · before ${CF_FROM}</td><td class="num">${peso(s.totBegin)}</td></tr>${balRows(s.begin)}
          <tr class="sub-row"><td>Cash received from outside the business</td><td class="num pos">${peso(s.totAdd)}</td></tr>${receiptRows}
          <tr class="sub-row"><td>Cash paid outside the business</td><td class="num neg">(${peso(s.totDed)})</td></tr>${deductionRows}
          <tr class="sub-row"><td>Cash-balance corrections <span class="tiny muted">not receipts, payments or internal transfers</span></td><td class="num">${s.corrections<0?'−':''}${peso(Math.abs(s.corrections))}</td></tr>${correctionRows}
          <tr class="total-row"><td>Calculated closing cash</td><td class="num">${peso(expected)}</td></tr>
          <tr class="group-account"><td>Closing cash by location · ${CF_TO}</td><td class="num">${peso(s.totEnd)}</td></tr>${balRows(s.ending)}
        </tbody></table></div>
        <div class="balance-bar ${ties?'ok':'off'}">${ties?'✓ Beginning cash + receipts − deductions ± corrections agrees with ending cash':'✗ Cash statement differs by '+peso(Math.abs(expected-s.totEnd))}<span>${peso(s.totBegin)} + ${peso(s.totAdd)} − ${peso(s.totDed)} ${s.corrections<0?'−':'+'} ${peso(Math.abs(s.corrections))} = ${peso(expected)}</span></div></div>
      <div class="card"><div class="card-pad"><div class="section-label">Cash activity · selected period</div></div><div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Movement</th><th class="num">Net cash</th></tr></thead><tbody>${activity||'<tr><td colspan="3" class="empty">No cash activity in this period.</td></tr>'}</tbody></table></div></div>`;
  },

  journal(){
    const all=ENTRIES(),byId=new Map(all.map(e=>[e.id,e])),children={};
    all.forEach(e=>{if(e.reversalOf)(children[e.reversalOf]=children[e.reversalOf]||[]).push(e);});
    const replacements={};all.forEach(e=>{if(e.correctsMovementId)replacements[e.correctsMovementId]=e;});
    const mechanics=new Set();all.forEach(e=>{if(e.reversalOf)mechanics.add(e.id);if(e.correctsMovementId)mechanics.add(e.id);});
    const display=all.filter(e=>!mechanics.has(e.id)).map(original=>{
      const replacement=replacements[original.id]||null,reversal=(children[original.id]||[])[0]||null,primary=replacement||original;
      return {original,reversal,replacement,primary,date:replacement?replacement.date:original.date};
    }).filter(g=>entryInPeriod({date:g.date})).sort((a,b)=>(b.date+b.primary.id).localeCompare(a.date+a.primary.id));
    const entryLines=e=>(e.lines||[]).map(l=>`<div style="display:flex;justify-content:space-between;gap:1rem">
          <span style="${(Number(l.credit)||0)>0?'padding-left:1.1rem':''}"><span class="acc-code">${l.code}</span> ${esc(accName(l.code))}</span>
          <span class="num">${(Number(l.debit)||0)>0?peso(l.debit):'<span class="muted">'+peso(l.credit)+' cr</span>'}</span></div>`).join("");
    const historyEntry=(label,e)=>e?`<div style="padding:.45rem 0;border-top:1px solid var(--cd)"><b>${label}</b> · ${esc(e.date||'')} · ${esc(financeRef(e))}<div style="margin-top:.25rem">${entryLines(e)}</div></div>`:'';
    const rows = display.map(g=>{
      const e=g.primary,dr=r2((e.lines||[]).reduce((s,l)=>s+(Number(l.debit)||0),0)),cr=r2((e.lines||[]).reduce((s,l)=>s+(Number(l.credit)||0),0)),corrected=!!g.replacement,closed=!corrected&&!!g.reversal,status=corrected?'Corrected':closed?(g.reversal&&g.reversal.voided?'Voided':'Reversed'):'';
      const history=(corrected||closed)?`<details style="margin-top:.45rem"><summary class="tiny linkish">View posting history</summary>${historyEntry('Original posting',g.original)}${historyEntry(g.reversal&&g.reversal.voided?'Void entry':'Reversal entry',g.reversal)}${historyEntry('Corrected replacement',g.replacement)}</details>`:'';
      const posLocked=e.sourceType==='order'||/^order_|^pos_/i.test(e.type||'')||/^POS-/i.test(e.ref||''),manualEntry=e.sourceType==='booksManualJournal'||e.sourceType==='manual'||e.sourceType==='transfer'||['manual_books_journal','manual_cash','cash_transfer'].includes(e.type),customerPayableId=linkedCustomerPayableId(e),customerPayableControl=(e.lines||[]).some(l=>l.code==='2030'),suspenseLines=(e.lines||[]).filter(l=>l.code==='1900'&&Number(l.debit)>0&&!Number(l.credit)),cashLines=(e.lines||[]).filter(l=>!Number(l.debit)&&Number(l.credit)>0&&(l.accountKey==='register_cash'||l.accountKey==='cash_awaiting_deposit'||l.accountKey==='petty_cash'||String(l.accountKey||'').startsWith('cash_account:'))),suspenseAdvanceEligible=manualEntry&&!e.supplierAdvanceConversionId&&(e.lines||[]).length===2&&suspenseLines.length===1&&cashLines.length===1&&Math.abs(Number(suspenseLines[0].debit)-Number(cashLines[0].credit))<.005,systemControlled=!manualEntry&&(e.source==='pos-bridge'||(e.lines||[]).some(l=>systemAccountWorkflow(l.code)));
      const actions=`${e.revision?`<button class="btn sm ghost" onclick="App.cashJournalHistory(\'${e.id}\')">History · r${e.revision}</button>`:""}${!closed&&suspenseAdvanceEligible?`<button class="btn sm primary" onclick="App.convertSuspenseAdvance('${e.id}')">Convert to supplier advance</button> `:''}${!closed&&customerPayableId?`<button class="btn sm primary" onclick="App.correctPayable('${customerPayableId}')">Close linked payable</button>`:!closed&&customerPayableControl?`<button class="btn sm ghost" onclick="App.editEntry('${e.id}')">Open customer payable</button>`:!closed&&systemControlled?`<button class="btn sm ghost" onclick="App.explainSystemEntry('${e.id}')">SYSTEM CONTROLLED · how to correct</button>`:!closed&&!posLocked&&!e.reversalOf&&!e.reversedByMovementId?`<button class="btn sm ghost" onclick="App.editEntry('${e.id}')">Edit / correct</button> ${(!e.revision)&&manualEntry?`<button class="btn sm ghost" onclick="App.reverseEntry('${e.id}',false)">Reverse</button> <button class="btn sm ghost" onclick="App.reverseEntry('${e.id}',true)">Void</button>`:''}`:'<span class="tiny muted">'+(status||(posLocked?'POS locked':'Automatic posting'))+'</span>'}`;
      return `<tr><td class="journal-date">${e.date}</td><td class="journal-reference">${esc(financeRef(e))||'—'}<div class="tiny">${e.source==='pos'?'<span class="badge-rev" style="color:#28576b;background:#e9f2f6">POS</span>':''}${status?'<span class="badge-rev">'+status+'</span>':''}</div></td><td class="journal-entry"><b>${esc(financeMemo(e.memo))||'(no description)'}</b>${e.linkedDiscrepancyId?`<div class="tiny"><span class="badge-rev">Admin variance · ${esc(e.linkedDiscrepancyId)}</span></div>`:''}<div class="journal-lines">${entryLines(e)}</div>${history}<div class="journal-actions">${actions}</div></td><td class="num journal-amount">${closed?peso(0):peso(dr)}</td><td class="num journal-amount">${closed?peso(0):peso(cr)}</td><td class="num journal-balance">${peso(r2(dr-cr))}</td></tr>`;
    }).join("");
    return `<div class="page-head"><div><h2>Journal</h2><p>${periodLabel()} · ${display.length} displayed entr${display.length===1?'y':'ies'} · correction mechanics grouped into posting history</p></div>
        <div class="btn-row"><button class="btn ghost" onclick="App.printFinancePage('Journal')">Print</button>${csvButton('journal')}<button class="btn primary" onclick="App.newEntry()">+ New entry</button></div></div>
      <div class="hint"><b>SYSTEM CONTROLLED</b> journals must be corrected through the named Admin or Finance workflow. The Balance column is the journal-entry difference and must remain zero; account running balances are available by opening an account in General Ledger.</div>
      <div class="card"><div class="tbl-wrap"><table class="journal-table">
        <thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
        <tbody>${rows||'<tr><td colspan=6><div class="empty"><div class="big">📓</div>No entries in this period.<br><button class="btn primary" style="margin-top:.8rem" onclick="App.newEntry()">Post your first entry</button></div></td></tr>'}</tbody>
      </table></div></div>`;
  },

  ledger(){
    const groups = TYPES.map(t=>({t, rows:DB.accounts.filter(a=>a.type===t)}));
    const body = groups.map(g=>{
      const rws = g.rows.map(a=>{ const bal=accountBalance(a.code,true); const has=Math.abs(bal)>0.005;
        return `<tr><td><span class="acc-code">${a.code}</span></td>
          <td><span class="linkish" onclick="App.drill('${a.code}')">${esc(a.name)}</span></td>
          <td class="num">${has?peso(bal):'<span class="muted">'+peso(0)+'</span>'}</td></tr>`; }).join("");
      return `<tr class="sub-row"><td colspan="3"><span class="type-pill t-${g.t.toLowerCase()}">${g.t}</span></td></tr>`+rws;
    }).join("");
    return `<div class="page-head"><div><h2>General Ledger</h2><p>Assets, liabilities and equity through ${periodBounds().end}; income, COGS and expenses for ${periodLabel()} only</p></div><div class="btn-row"><button class="btn ghost" onclick="App.printFinancePage('General Ledger')">Print</button>${csvButton('ledger')}</div></div>
      <div class="card"><div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Account</th><th class="num">Balance (normal side)</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
  },

  tb(){
    let totDr=0, totCr=0;
    const rows = DB.accounts.map(a=>{
      const net = accountNet(a.code, entriesInPeriod()); // selected-period debit-positive activity
      const dr = net>0?net:0, cr=net<0?-net:0; totDr+=dr; totCr+=cr;
      return `<tr><td><span class="acc-code">${a.code}</span></td>
        <td><span class="linkish" onclick="App.drill('${a.code}')">${esc(a.name)}</span> <span class="type-pill t-${a.type.toLowerCase()}">${a.type}</span></td>
        <td class="num">${dr?peso(dr):'<span class="muted">—</span>'}</td><td class="num">${cr?peso(cr):'<span class="muted">—</span>'}</td></tr>`;
    }).join("");
    const balanced = Math.abs(r2(totDr)-r2(totCr))<0.005;
    return `<div class="page-head"><div><h2>Trial Balance</h2><p>${periodLabel()} activity · debits and credits posted inside the selected period</p></div>${csvButton('tb')}</div>
      <div class="card"><div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
      <tbody>${rows}<tr class="total-row"><td></td><td>Totals</td><td class="num">${peso(totDr)}</td><td class="num">${peso(totCr)}</td></tr></tbody></table></div>
      <div class="card-pad ${balanced?'':''}" style="border-top:1px solid var(--line)"><span class="balance-bar ${balanced?'ok':'off'}" style="display:inline-flex">${balanced?'✓ In balance — debits equal credits':'✗ Out of balance by '+peso(Math.abs(totDr-totCr))}</span></div></div>`;
  },

  pl(){
    const pl=plData();
    const line=(x,contra)=>`<tr><td><span class="acc-code">${x.a.code}</span> ${x.synthetic?'<span>'+esc(x.a.name)+'</span> <span class="tiny muted">· review the browser journal</span>':'<span class="linkish" onclick="App.drill(\''+x.a.code+'\')">'+esc(x.a.name)+'</span>'}</td><td class="num ${contra?'neg':''}">${contra?'('+peso(Math.abs(x.bal))+')':peso(x.bal)}</td></tr>`;
    // contra: Income accounts with debit-normal balance (4900) show as negative already via bal sign
    const salesRows = pl.sales.map(x=> line(x, x.bal<0)).join("");
    const otherIncomeRows = pl.otherIncome.map(x=> line(x, x.bal<0)).join("");
    const cogsRows = pl.cogs.map(x=>x.bal<0
      ?`<tr><td><span class="acc-code">${x.a.code}</span> <span class="linkish" onclick="App.drill('${x.a.code}')">Less: ${esc(x.a.name)} · gain reduces COGS</span></td><td class="num pos">${peso(Math.abs(x.bal))}</td></tr>`
      :line(x,true)).join("");
    const expRows = pl.expense.map(x=>line(x,true)).join("");
    const otherExpRows = pl.otherExpense.map(x=>line(x,true)).join("");
    const grossPct = pl.netSales>0?(pl.gross/pl.netSales*100):0;
    const netPct = pl.netSales>0?(pl.net/pl.netSales*100):0;
    return `<div class="page-head"><div><h2>Profit &amp; Loss</h2><p>${periodLabel()}</p></div>
      <div class="btn-row">${csvButton('pl')}<button class="btn primary" onclick="App.newEntry()">+ New entry</button></div></div>
      <div class="card"><div class="tbl-wrap"><table>
        <thead><tr><th>Account</th><th class="num">Amount</th></tr></thead>
        <tbody>
          <tr class="sub-row"><td colspan="2">Recognized sales <span class="tiny muted">· Admin-authorized bridge entries only; fully voided transactions excluded</span></td></tr>
          ${salesRows||'<tr><td colspan=2 class="muted">No completed sales in this period</td></tr>'}
          <tr class="total-row"><td>Net sales</td><td class="num">${peso(pl.netSales)}</td></tr>
          <tr class="sub-row"><td colspan="2">Cost of goods sold</td></tr>
          ${cogsRows||'<tr><td colspan=2 class="muted">—</td></tr>'}
          <tr class="total-row"><td>${pl.totalCogs<0?'Net inventory gain after COGS':'Total COGS'}</td><td class="num ${pl.totalCogs<0?'pos':'neg'}">${pl.totalCogs<0?peso(Math.abs(pl.totalCogs)):'('+peso(pl.totalCogs)+')'}</td></tr>
          <tr class="total-row"><td>Gross profit <span class="tiny muted">${grossPct.toFixed(1)}%</span></td><td class="num ${pl.gross>=0?'pos':'neg'}">${peso(pl.gross)}</td></tr>
          <tr class="sub-row"><td colspan="2">Other income</td></tr>
          ${otherIncomeRows||'<tr><td colspan=2 class="muted">—</td></tr>'}
          <tr class="total-row"><td>Total other income</td><td class="num">${peso(pl.totalOtherIncome)}</td></tr>
          <tr class="sub-row"><td colspan="2">Operating expenses</td></tr>
          ${expRows||'<tr><td colspan=2 class="muted">—</td></tr>'}
          <tr class="total-row"><td>Total operating expenses</td><td class="num neg">(${peso(pl.totalExp)})</td></tr>
          ${otherExpRows?`<tr class="sub-row"><td colspan="2">Other expenses</td></tr>${otherExpRows}<tr class="total-row"><td>Total other expenses</td><td class="num neg">(${peso(pl.totalOtherExpense)})</td></tr>`:''}
          <tr class="total-row"><td>Net ${pl.net>=0?'income':'loss'} <span class="tiny muted">${netPct.toFixed(1)}%</span></td><td class="num ${pl.net>=0?'pos':'neg'}" style="font-size:1.05rem">${peso(pl.net)}</td></tr>
        </tbody></table></div></div>`;
  },

  bs(){
    // Balance sheet uses ALL entries up to and including selected period (cumulative), not just the month.
    const ents = entriesThroughPeriodEnd();
    const grp = type => DB.accounts.filter(a=>a.type===type).map(a=>{ const net=accountNet(a.code,ents); const bal = DEBIT_NORMAL[type]?net:-net; return {a,bal}; }).filter(x=>Math.abs(x.bal)>0.005);
    const assets=grp("Asset"), liab=grp("Liability"), equity=grp("Equity");
    const totAssets=assets.reduce((s,x)=>s+x.bal,0);
    const totLiab=liab.reduce((s,x)=>s+x.bal,0);
    let totEquity=equity.reduce((s,x)=>s+x.bal,0);
    // Calendar-year close: completed years roll into retained earnings at Dec 31;
    // only the current year's result remains current net income.
    const currentYear=String(periodBounds().end||todayStr()).slice(0,4),yearStart=currentYear+"-01-01";
    const resultFor = rows => {
      const inc=DB.accounts.filter(a=>a.type==="Income").reduce((s,a)=>s+-postedAccountNet(a.code,rows),0);
      const cog=DB.accounts.filter(a=>a.type==="COGS").reduce((s,a)=>s+postedAccountNet(a.code,rows),0);
      const exp=DB.accounts.filter(a=>a.type==="Expense").reduce((s,a)=>s+postedAccountNet(a.code,rows),0);
      return r2(inc-cog-exp);
    };
    const retainedFromClosedYears=resultFor(ents.filter(e=>String(e&&e.date||"").slice(0,10)<yearStart));
    const currentNetIncome=resultFor(ents.filter(e=>String(e&&e.date||"").slice(0,10)>=yearStart));
    const netIncome=r2(retainedFromClosedYears+currentNetIncome);
    const totEquityWithNI = totEquity + netIncome;
    const totLE = totLiab + totEquityWithNI;
    const balanced = Math.abs(r2(totAssets)-r2(totLE))<0.005;
    const rows = (arr,type) => {
      const balances=new Map(arr.map(x=>[x.a.code,x])), rendered=new Set(), out=[];
      ACCOUNT_GROUPS.filter(g=>g.type===type).forEach(main=>{
        const children=groupChildren(main).map(a=>balances.get(a.code)).filter(Boolean);
        if(!children.length)return;
        const total=r2(children.reduce((sum,x)=>sum+x.bal,0));
        out.push(`<tr class="group-account"><td><span class="acc-code">${main.code}</span> ${esc(main.name)} <span class="type-pill t-${type.toLowerCase()}">Main</span></td><td class="num">${peso(total)}</td></tr>`);
        children.forEach(x=>{rendered.add(x.a.code);out.push(`<tr><td><span class="account-child"><span class="acc-code">${x.a.code}</span> <span class="linkish" onclick="App.drill('${x.a.code}')">${esc(x.a.name)}</span></span></td><td class="num">${peso(x.bal)}</td></tr>`);});
      });
      arr.filter(x=>!rendered.has(x.a.code)).forEach(x=>out.push(`<tr><td><span class="acc-code">${x.a.code}</span> <span class="linkish" onclick="App.drill('${x.a.code}')">${esc(x.a.name)}</span></td><td class="num">${peso(x.bal)}</td></tr>`));
      return out.join("");
    };
    return `<div class="page-head"><div><h2>Balance Sheet</h2><p>Cumulative balance as of ${periodBounds().end}</p></div>${csvButton('bs')}</div>
      <div class="hint">Opening balances are Owner's Capital. Completed calendar-year profit or loss closes to Retained Earnings at December 31; the active year's result remains Current-year net income.</div>
      <div class="two-col">
        <div class="card"><div class="card-pad"><div class="section-label"><span class="type-pill t-asset">Assets</span></div></div><div class="tbl-wrap"><table><tbody>
          ${rows(assets,"Asset")||'<tr><td class="muted">—</td><td></td></tr>'}
          <tr class="total-row"><td>Total assets</td><td class="num">${peso(totAssets)}</td></tr></tbody></table></div></div>
        <div class="card"><div class="card-pad"><div class="section-label"><span class="type-pill t-liability">Liabilities</span> &amp; <span class="type-pill t-equity">Equity</span></div></div><div class="tbl-wrap"><table><tbody>
          <tr class="sub-row"><td colspan="2">Liabilities</td></tr>
          ${rows(liab,"Liability")||'<tr><td class="muted">—</td><td></td></tr>'}
          <tr><td><b>Total liabilities</b></td><td class="num"><b>${peso(totLiab)}</b></td></tr>
          <tr class="sub-row"><td colspan="2">Equity</td></tr>
          ${rows(equity,"Equity")||''}
          <tr><td>Retained earnings (closed through Dec 31, ${Number(currentYear)-1})</td><td class="num ${retainedFromClosedYears>=0?'pos':'neg'}">${peso(retainedFromClosedYears)}</td></tr>
          <tr><td>Current-year net ${currentNetIncome>=0?'income':'loss'} (${currentYear})</td><td class="num ${currentNetIncome>=0?'pos':'neg'}">${peso(currentNetIncome)}</td></tr>
          <tr><td><b>Total equity</b></td><td class="num"><b>${peso(totEquityWithNI)}</b></td></tr>
          <tr class="total-row"><td>Total liabilities &amp; equity</td><td class="num">${peso(totLE)}</td></tr></tbody></table></div></div>
      </div>
      <div class="card-pad center"><span class="balance-bar ${balanced?'ok':'off'}" style="display:inline-flex">${balanced?'✓ Balanced — Assets = Liabilities + Equity':'✗ Out of balance by '+peso(Math.abs(totAssets-totLE))}</span></div>`;
  },

  coa(){
    const entries=ENTRIES(), groups = TYPES.map(t=>({t, rows:DB.accounts.filter(a=>a.type===t)}));
    const accountRow = a=>{const workflow=systemAccountWorkflow(a.code),banks=bankAccountsForCode(a.code),convertible=!banks.length&&!workflow&&a.type==='Asset'&&a.active!==false&&isBankLedgerCode(a.code)&&window.__booksUser;return `<tr><td><span class="acc-code">${a.code}</span></td><td><span class="${accountGroupFor(a)?'account-child':''}"><b>${esc(a.name)}</b></span>${workflow?' <span class="type-pill t-expense">SYSTEM CONTROLLED</span>':''}${banks.length?' <span class="type-pill t-asset">BANK</span>':''}${convertible?' <span class="type-pill t-expense">NOT A BANK ACCOUNT YET</span>':''}</td><td class="tiny muted">${esc(a.note)}${workflow?'<br><b>'+esc(workflow)+'</b>':''}${banks.length?'<br>Selectable in Purchases, Cash Payments and Payables as <b>'+banks.map(b=>esc(b.name)).join(', ')+'</b>':''}${convertible?'<br>Payment screens can\'t use this code until it is converted.':''}</td><td class="num">${peso(normalBalanceFor(a.code,entries))}</td>
        <td style="white-space:nowrap">${workflow?'<span class="tiny muted">Source-managed</span>':`${convertible?`<button class="btn sm" onclick="App.bankAccountForm('${a.code}')">Make bank account</button> `:''}<button class="btn sm ghost" onclick="App.editAccount('${a.code}')">Edit</button>`}</td></tr>`;};
    const body = groups.map(g=>{
      const rows=[], emitted=new Set();
      ACCOUNT_GROUPS.filter(x=>x.type===g.t).forEach(main=>{
        rows.push(`<tr class="group-account"><td><span class="acc-code">${main.code}</span></td><td>${esc(main.name)} <span class="type-pill t-asset">Main</span></td><td class="tiny muted">${esc(main.note)}</td><td class="num">${peso(groupBalance(main,entries))}</td><td><span class="tiny muted">Protected</span></td></tr>`);
        groupChildren(main).forEach(a=>{rows.push(accountRow(a));emitted.add(a.code);});
      });
      g.rows.filter(a=>!emitted.has(a.code)).forEach(a=>rows.push(accountRow(a)));
      return `<tr class="sub-row"><td colspan="5"><span class="type-pill t-${g.t.toLowerCase()}">${g.t}</span> <span class="tiny muted">· normal balance: ${DEBIT_NORMAL[g.t]?'Debit':'Credit'}</span></td></tr>`+rows.join("");
    }).join("");
    return `<div class="page-head"><div><h2>Chart of Accounts</h2><p>${DB.accounts.length} posting accounts · ${ACCOUNT_GROUPS.length} protected main accounts · balances as of latest entry</p></div>
      ${(!window.__booksUser||window.__booksChartManager)?`<div class="btn-row" style="gap:.5rem">${(window.__booksUser&&window.__booksChartManager)?'<button class="btn" onclick="App.importLocalChart()">⬆ Import local accounts</button>':''}<button class="btn" onclick="App.bankAccountForm('')">+ Add bank account</button><button class="btn primary" onclick="App.editAccount()">+ Add account</button></div>`:'<span class="tiny muted">Chart is managed by the finance owners</span>'}</div>
      <div class="hint"><b>Main accounts are read-only totals.</b> <b>SYSTEM CONTROLLED</b> posting accounts are updated through the named Admin or Finance workflow so the detailed record and General Ledger always agree. Unmarked accounts may be used for ordinary manual journals. <b>Bank and e-wallet accounts</b> (codes 1010-1039) are added with <b>+ Add bank account</b>: one step creates the ledger account and the bank that every payment screen can select.</div>
      <div class="card"><div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Account</th><th>Note</th><th class="num">Balance</th><th></th></tr></thead><tbody>${body}</tbody></table></div></div>`;
  }
};
/* The analytics engine is kept outside the core Books bundle so ordinary
   accounting pages retain their startup performance budget. */
PAGES.insights=function(){
  return window.AccazaBusinessIntelligencePage
    ? window.AccazaBusinessIntelligencePage()
    : '<div class="empty"><b>Key Metrics is loading…</b></div>';
};

/* ---- quick-post templates (pre-filled balanced entries) ---- */
const QUICK = [
  {label:"☕ Record day's sales + cash", build:()=>({date:todayStr(),ref:"DAY-"+Number(todayStr().slice(8)),memo:"Sales for the day",
    lines:[{code:"1000",debit:0,credit:""},{code:"1020",debit:0,credit:""},{code:"4000",debit:"",credit:0},{code:"4010",debit:"",credit:0}]
      .map(l=>({code:l.code,debit:l.debit,credit:l.credit}))})},
  {label:"🛵 Grab/Panda sales", build:()=>({date:todayStr(),ref:"PLT-"+Number(todayStr().slice(8)),memo:"Platform sales net of commission",
    lines:[{code:"1100",debit:"",credit:0},{code:"6040",debit:"",credit:0},{code:"4020",debit:0,credit:""},{code:"4030",debit:0,credit:""}]})},
  {label:"📦 Record COGS (recipe use)", build:()=>({date:todayStr(),ref:"COGS-"+Number(todayStr().slice(8)),memo:"Cost of goods sold — inventory consumed",
    lines:[{code:"5000",debit:"",credit:0},{code:"5010",debit:"",credit:0},{code:"1200",debit:0,credit:""},{code:"1210",debit:0,credit:""}]})},
  {label:"🧾 Pay / receive supplier stock", build:()=>({date:todayStr(),ref:"PO-",memo:"Stock received from supplier (on account)",
    lines:[{code:"1200",debit:"",credit:0},{code:"2000",debit:0,credit:""}]})},
  {label:"🗑️ Wastage / spoilage", build:()=>({date:todayStr(),ref:"WASTE-"+Number(todayStr().slice(8)),memo:"Spoilage / waste written off",
    lines:[{code:"5900",debit:"",credit:0},{code:"1210",debit:0,credit:""}]})},
  {label:"👥 Pay salaries", build:()=>({date:todayStr(),ref:"PAY-"+Number(todayStr().slice(8)),memo:"Barista salaries",
    lines:[{code:"6000",debit:"",credit:0},{code:"1010",debit:0,credit:""}]})},
  {label:"💸 Owner drawing", build:()=>({date:todayStr(),ref:"DRAW-"+Number(todayStr().slice(8)),memo:"Owner personal drawing",
    lines:[{code:"3100",debit:"",credit:0},{code:"1000",debit:0,credit:""}]})}
];

/* ---- live POS sign-in (email/password) ---- */
App.signInPrompt=function(){
  if(window.__booksUser){ if(confirm("Signed in as "+window.__booksUser+". Sign out of live POS sync?")) window.__booksSignOut&&window.__booksSignOut(); return; }
  if(!window.__booksAuthReady){ alert("Live sync is still starting. If this page is opened directly from a file it can't reach Firebase — deploy it to your Accaza domain (e.g. accazacoffee.com/books.html) so it shares your admin login."); return; }
  const m=document.getElementById("modal");
  m.innerHTML=`<div class="modal-head"><h3>Sign in to live POS sync</h3><button class="x" onclick="App.closeModal()">×</button></div>
    <div class="modal-body"><p class="tiny muted" style="margin-top:0">Use your Accaza admin account. When this app is served from the same domain as the POS, you're signed in automatically.</p>
      <div class="field"><label>Email</label><input id="si_email" type="email" autocomplete="username"/></div>
      <div class="field"><label>Password</label><input id="si_pw" type="password" autocomplete="current-password"/></div></div>
    <div class="modal-foot"><button class="btn ghost" onclick="App.closeModal()">Cancel</button>
      <button class="btn primary" onclick="window.__booksSignIn(document.getElementById('si_email').value,document.getElementById('si_pw').value)">Sign in</button></div>`;
  document.getElementById("modalBg").classList.add("show");
};
App.syncBooks=function(btn){
  if(!window.__booksSync){alert("Live sync is not ready — sign in first.");return;}
  if(!confirm("Reconcile Finance sales to authoritative Admin Sales History, then rebuild Books? Missing postings and balanced corrections are captured in Finance. This is idempotent and safe to rerun."))return;
  btn.disabled=true;const old=btn.textContent;btn.textContent="Syncing…";
  window.__booksSync().then(function(r){
    alert("Sales reconciled and Books rebuilt. Orders and records checked: "+r.ordersScanned+" · new Finance postings: "+r.financePosted+" · orphaned sales corrected: "+r.orphanReversed+" · existing postings: "+r.financeDuplicates+" · Finance movements: "+r.movements+" · authoritative net sales: "+peso(r.netSales)+" · COGS posted: "+r.cogsPosted+" · COGS awaiting review: "+r.missingCogs+" · review items: "+r.reviewItems);
    btn.disabled=false;btn.textContent=old;
  }).catch(function(e){alert("Books sync stopped: "+((e&&e.message)||e)+" Safe to retry.");btn.disabled=false;btn.textContent=old;});
};

/* The live /booksChart listener (live-pos.mjs) calls this from startup and on every chart change,
   so it must stay in the always-loaded app bundle. On 8 Oct 2026 it moved into the lazy
   controlled-transactions bundle; the listener found nothing to call and every server-only account
   (1060, 1130, loans 2315-2340, 6005...) dropped out of the chart and the reports. Fixed in Books 164. */
App.applyServerChart=function(){
  var map=window.__booksChart; if(!map||typeof map!=='object')return;
  var list=Object.keys(map).map(function(code){var a=map[code]||{};return {code:String(a.code||code),name:a.name||('? '+code),type:a.type||'Expense',note:a.note||'',active:a.active!==false,system:a.system===true};});
  if(!list.length)return;
  list.sort(function(x,y){return String(x.code).localeCompare(String(y.code));});
  DB.accounts=list; window.__booksChartLive=true;
  try{save();}catch(_e){}
  if(this.render)this.render();
};

window.App = App; // expose for the live-POS reader module below
// If the Firebase SDK can't load at all (opened offline / from a file), downgrade the pill.
setTimeout(function(){ var el=document.getElementById('liveStatus'); if(el && /Connecting/.test(el.textContent) && !window.__booksAuthReady){ el.textContent='● Offline (local only)'; el.className='live-pill off';window.__booksLiveLoading=false;if(window.App&&App.render)App.render(); } },5000);
window.addEventListener('accaza-report-period',function(e){const p=(e&&e.detail)||(window.AccazaReportPeriod&&window.AccazaReportPeriod.get?window.AccazaReportPeriod.get():{});PERIOD=p.mode||'month';if(window.__booksRebindPeriod)window.__booksRebindPeriod();if(window.App){App.rebuildPeriodSel&&App.rebuildPeriodSel();App.render();}});
App.init();
