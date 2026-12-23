/* Finance Books: bank reconciliation (Dec 2026). Loaded only when its tab opens. The server
   (manageBankReconciliation) decides every match, total and status; this file reads the CSV and draws the
   screen. The CSV functions at the top use no browser API, so tests/bank-reconciliation-check.mjs runs them directly. */

// ---------- CSV ----------
export function parseCsv(input){
  const text=String(input==null?'':input).replace(/^\uFEFF/,''),head=text.split(/\r?\n/).filter(line=>line.trim()).slice(0,15);
  const delimiter=[',',';','\t'].map(mark=>[mark,Math.max(0,...head.map(line=>line.split(mark).length))]).sort((a,b)=>b[1]-a[1])[0][0],rows=[];
  let row=[],cell='',quoted=false,line=1,start=1;
  const endRow=()=>{row.push(cell);if(row.some(value=>value.trim()))rows.push({line:start,cells:row.map(value=>value.trim())});row=[];cell='';};
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else quoted=false;}else{if(ch==='\n')line++;cell+=ch;}}
    else if(ch==='"'&&!cell.trim()){quoted=true;cell='';}
    else if(ch===delimiter){row.push(cell);cell='';}
    else if(ch==='\n'){endRow();line++;start=line;}
    else if(ch!=='\r')cell+=ch;
  }
  if(quoted)throw new Error('A quotation mark in the file is not closed. Save the CSV again.');
  endRow();return rows;
}
const COLUMN_NAMES={
  date:/^(date|transaction date|posting date|posted date|value date|txn date|date and time|date \/ time)$/,
  description:/^(description|details|particulars|transaction|transaction description|transaction details|narrative|remarks|memo)$/,
  reference:/^(reference|ref|reference no|reference number|ref no|check no|check number|transaction id|cheque number)$/,
  moneyIn:/^(money in|credit|credits|deposit|deposits|cash in|amount in|paid in|credit amount)$/,
  moneyOut:/^(money out|debit|debits|withdrawal|withdrawals|cash out|amount out|paid out|debit amount)$/,
  amount:/^(amount|transaction amount|net amount)$/,
  type:/^(type|dr\/cr|cr\/dr|debit\/credit|credit\/debit|transaction type)$/
};
export function guessColumns(headers,saved){
  const clean=headers.map(value=>String(value||'').toLowerCase().replace(/\((php|₱|peso)\)/g,'').replace(/[.:]/g,'').replace(/\s+/g,' ').trim()),out={};
  Object.keys(COLUMN_NAMES).forEach(key=>{const kept=saved&&saved[key]?headers.indexOf(saved[key]):-1;out[key]=kept>=0?kept:clean.findIndex(value=>COLUMN_NAMES[key].test(value));});
  if(out.moneyIn>=0||out.moneyOut>=0)out.amount=-1;
  return out;
}
// The heading row is the first row that names a date column and an amount column; bank files often start with account details.
export function headerIndex(rows){
  const at=rows.slice(0,30).findIndex(row=>{const found=guessColumns(row.cells);return found.date>=0&&(found.moneyIn>=0||found.moneyOut>=0||found.amount>=0);});
  return at<0?0:at;
}
// Returns '' for blank, NaN for unreadable. "(150.00)", "-150", "150.00-" and "150 DR" are all money out.
export function parseAmount(value){
  let s=String(value==null?'':value).trim();if(!s||s==='-'||s==='–')return '';
  let sign=1;if(/^\(.*\)$/.test(s)){sign=-1;s=s.slice(1,-1);}
  s=s.replace(/₱|php/gi,'').trim();
  const mark=s.match(/\s*(cr|dr)\.?$/i);if(mark){if(/dr/i.test(mark[1]))sign=-1;s=s.slice(0,mark.index);}
  if(/-$/.test(s)){sign=-1;s=s.slice(0,-1);}if(/^[+-]/.test(s)){if(s[0]==='-')sign=-1;s=s.slice(1);}
  s=s.trim();if(!/^(\d+|\d{1,3}(,\d{3})+)?(\.\d+)?$/.test(s)||!/\d/.test(s))return NaN;
  return sign*Number(s.replace(/,/g,''));
}
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
export function parseDate(value,format){
  const s=String(value||'').trim(),make=(y,m,d)=>{y=Number(y);m=Number(m);d=Number(d);if(y<100)y+=2000;const at=new Date(Date.UTC(y,m-1,d));return at.getUTCFullYear()===y&&at.getUTCMonth()===m-1&&at.getUTCDate()===d?at.toISOString().slice(0,10):'';};
  let m=s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ,].*)?$/);if(m)return make(m[1],m[2],m[3]);
  m=s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})\.?[-/., ]+(\d{2,4})(?:[ ,].*)?$/);if(m){const at=MONTHS.indexOf(m[2].slice(0,3).toLowerCase());return at<0?'':make(m[3],at+1,m[1]);}
  m=s.match(/^([A-Za-z]{3,9})\.?[ -]+(\d{1,2}),?[ -]+(\d{2,4})(?:[ ,].*)?$/);if(m){const at=MONTHS.indexOf(m[1].slice(0,3).toLowerCase());return at<0?'':make(m[3],at+1,m[2]);}
  m=s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[ ,].*)?$/);if(m)return format==='dmy'?make(m[3],m[2],m[1]):make(m[3],m[1],m[2]);
  return '';
}
// Picks the reading that puts the dates inside the chosen month. The screen still shows the first and last date in words.
export function guessDateFormat(values,month){
  const fits=format=>values.filter(value=>parseDate(value,format).slice(0,7)===month).length;return fits('dmy')>fits('mdy')?'dmy':'mdy';
}
export function mapRows(rows,columns,format){
  const pick=(row,key)=>columns[key]>=0?row.cells[columns[key]]||'':'';
  return rows.map(row=>{
    const date=parseDate(pick(row,'date'),format),raw={moneyIn:parseAmount(pick(row,'moneyIn')),moneyOut:parseAmount(pick(row,'moneyOut'))};let error=date?'':`"${pick(row,'date')}" is not a date`;
    if(columns.amount>=0){let amount=parseAmount(pick(row,'amount'));const type=pick(row,'type').toLowerCase();if(amount!==''&&!Number.isNaN(amount)&&/^(d|dr|debit|withdrawal|cash out|money out|out)\.?$/.test(type))amount=-Math.abs(amount);raw.moneyIn=amount===''?'':Number.isNaN(amount)?NaN:amount>0?amount:'';raw.moneyOut=amount===''?'':Number.isNaN(amount)?NaN:amount<0?-amount:'';}
    else{if(raw.moneyOut!==''&&raw.moneyOut<0)raw.moneyOut=-raw.moneyOut;if(raw.moneyIn===0)raw.moneyIn='';if(raw.moneyOut===0)raw.moneyOut='';}
    if(!error&&(Number.isNaN(raw.moneyIn)||Number.isNaN(raw.moneyOut)))error='the amount could not be read';
    if(!error&&raw.moneyIn!==''&&raw.moneyIn<0)error='money in is negative';
    if(!error&&raw.moneyIn!==''&&raw.moneyOut!=='')error='it has both money in and money out';
    if(!error&&raw.moneyIn===''&&raw.moneyOut==='')error='it has no amount';
    return {row:row.line,date,description:pick(row,'description'),reference:pick(row,'reference'),moneyIn:raw.moneyIn,moneyOut:raw.moneyOut,error};
  });
}
export const TEMPLATE='Date,Description,Reference,Money in,Money out,Balance\r\n2026-12-01,Cash deposit,DEP-0001,2500.00,,12500.00\r\n2026-12-02,Service charge,,,15.00,12485.00\r\n';

// ---------- screen ----------
const S={node:null,root:null,month:'',view:'list',list:null,data:null,file:null,picked:{lines:new Set(),items:new Set()},filter:'open',search:'',busy:false,error:'',message:'',opening:null};
const esc=value=>String(value==null?'':value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const peso=cents=>(cents<0?'-':'')+'₱'+(Math.abs(Number(cents)||0)/100).toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});
const words=date=>/^\d{4}-\d{2}-\d{2}$/.test(date||'')?new Date(date+'T00:00:00Z').toLocaleDateString('en-PH',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'}):'';
const monthWords=month=>new Date(month+'-01T00:00:00Z').toLocaleDateString('en-PH',{timeZone:'UTC',month:'long',year:'numeric'});
const STATUS={not_started:['Not started',''],in_progress:['In progress','t-expense'],reconciled:['Reconciled','t-income'],finished_with_difference:['Finished with difference','t-expense'],needs_recheck:['Needs recheck','t-expense']};
const pill=status=>{const row=STATUS[status]||[status,''];return `<span class="type-pill ${row[1]}">${esc(row[0])}</span>`;};
const thisMonth=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,7);
const moveMonth=(month,by)=>{const at=new Date(month+'-01T00:00:00Z');at.setUTCMonth(at.getUTCMonth()+by);return at.toISOString().slice(0,7);};

function call(payload){if(!window.__bankReconciliation)return Promise.reject(new Error('Sign in to Finance Books and wait for the live connection.'));return window.__bankReconciliation(Object.assign({month:S.month},payload));}
function run(work){
  if(S.busy)return Promise.resolve();S.busy=true;S.error='';S.message='';draw();
  return Promise.resolve().then(work).catch(error=>{
    S.error=(error&&error.message)||String(error);
    if(S.view==='account'&&S.data&&/another window|Refresh/.test(S.error))return call({action:'open',accountId:S.data.account.accountId||S.data.account.id}).then(data=>{S.data=data;clearPicked();}).catch(()=>{});
  }).finally(()=>{S.busy=false;draw();});
}
const clearPicked=()=>{S.picked.lines.clear();S.picked.items.clear();};
const send=payload=>run(()=>call(Object.assign({accountId:S.data.account.id,revision:S.data.revision},payload)).then(data=>{S.data=data;clearPicked();S.opening=null;}));
function loadList(){S.view='list';S.data=null;return run(()=>call({action:'list'}).then(data=>{S.list=data;}));}
function openAccount(accountId){S.view='account';S.file=null;S.opening=null;S.filter='open';S.search='';clearPicked();return run(()=>call({action:'open',accountId}).then(data=>{S.data=data;}));}

function listHtml(){
  const rows=(S.list&&S.list.accounts||[]).map(row=>`<tr><td><b>${esc(row.name)}</b><div class="tiny muted">${esc(row.code)}${row.lastReconciled?' · last reconciled '+esc(monthWords(row.lastReconciled)):''}</div></td><td class="num">${peso(row.ledger)}</td><td class="num">${row.closing==null?'':peso(row.closing)}</td><td class="num">${row.difference==null?'':peso(row.difference)}</td><td>${pill(row.status)}${row.openFlags?` <span class="type-pill t-expense">${row.openFlags} to correct</span>`:''}${row.reviewed?' <span class="tiny muted">Reviewed</span>':''}</td><td><button class="btn sm" data-act="open" data-id="${esc(row.accountId)}">Open</button></td></tr>`).join('');
  return `<div class="page-head"><div><h2>Bank Reconciliation</h2><p>Compare each bank and e-wallet statement with Finance Books</p></div><div class="btn-row"><button class="btn ghost" data-act="template">CSV template</button></div></div>${bar()}
    <div class="card card-pad"><div class="field" style="max-width:220px"><label>Month<input type="month" id="brMonth" value="${esc(S.month)}" min="${esc(S.list&&S.list.startMonth||'2026-09')}" max="${thisMonth()}"/></label></div>
    <div class="tbl-wrap"><table><thead><tr><th>Account</th><th class="num">Finance Books</th><th class="num">Statement</th><th class="num">Difference</th><th>Status</th><th></th></tr></thead><tbody>${rows||`<tr><td colspan="6">${S.busy?'Loading…':'No bank or e-wallet accounts.'}</td></tr>`}</tbody></table></div></div>`;
}
const bar=()=>(S.error?`<div class="balance-bar off" role="alert">${esc(S.error)}</div>`:'')+(S.message?`<div class="balance-bar ok" role="status">${esc(S.message)}</div>`:'')+(S.busy?'<div class="hint" role="status">Working…</div>':'');

function uploadHtml(){
  const d=S.data,f=S.file,st=d.statement,columns=f&&f.headers.map((name,index)=>`<option value="${index}">${esc(name||'Column '+(index+1))}</option>`).join('');
  const select=(key,label)=>`<label>${label}<select data-column="${key}"><option value="-1">Not in the file</option>${columns.replace(`value="${f.columns[key]}"`,`value="${f.columns[key]}" selected`)}</select></label>`;
  let preview='';
  if(f){const bad=f.mapped.filter(row=>row.error),dates=f.mapped.map(row=>row.date).filter(Boolean).sort(),total=f.mapped.reduce((sum,row)=>sum+(row.error?0:Math.round(((row.moneyIn||0)-(row.moneyOut||0))*100)),0);
    preview=`<div class="grid2" style="margin-top:.7rem">${select('date','Date')}${select('description','Description')}${select('reference','Reference')}${select('moneyIn','Money in')}${select('moneyOut','Money out')}${select('amount','Single amount (minus = money out)')}${select('type','Debit or credit column, if any')}<label>Dates are written<select id="brFormat"><option value="mdy"${f.format==='mdy'?' selected':''}>Month / day / year</option><option value="dmy"${f.format==='dmy'?' selected':''}>Day / month / year</option></select></label></div>
    <div class="hint">${esc(f.name)}: ${f.mapped.length} rows${dates.length?`, from <b>${esc(words(dates[0]))}</b> to <b>${esc(words(dates[dates.length-1]))}</b>`:''}. Total movement ${peso(total)}.</div>${bad.length?`<div class="balance-bar off">${bad.slice(0,5).map(row=>`Row ${row.row}: ${esc(row.error)}.`).join(' ')}${bad.length>5?` And ${bad.length-5} more.`:''} Correct the file or the columns. Remove opening-balance and total rows.</div>`:''}
    <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Description</th><th>Reference</th><th class="num">In</th><th class="num">Out</th></tr></thead><tbody>${f.mapped.slice(0,5).map(row=>`<tr><td>${esc(words(row.date)||'?')}</td><td>${esc(row.description)}</td><td>${esc(row.reference)}</td><td class="num">${row.moneyIn===''?'':esc(row.moneyIn)}</td><td class="num">${row.moneyOut===''?'':esc(row.moneyOut)}</td></tr>`).join('')}</tbody></table></div>`;}
  return `<details class="card card-pad"${!st||f?' open':''}><summary><b>Statement</b>${st?` · opening ${peso(st.opening)} · closing ${peso(st.closing)} · ${d.lines.filter(line=>!line.carried).length} lines`:' · not uploaded yet'}</summary>
    <div class="grid2" style="margin-top:.7rem"><label>Opening balance on the statement<input id="brOpening" inputmode="decimal" value="${esc(f&&f.opening!=null?f.opening:st?(st.opening/100).toFixed(2):'')}"/></label><label>Closing balance on the statement<input id="brClosing" inputmode="decimal" value="${esc(f&&f.closing!=null?f.closing:st?(st.closing/100).toFixed(2):'')}"/></label><label>CSV file for ${esc(monthWords(S.month))}<input id="brFile" type="file" accept=".csv,text/csv"/></label></div>${preview}
    <div class="btn-row"><button class="btn primary" data-act="upload">${f?'Save statement':st?'Save balances':'Save balances only (no transactions this month)'}</button>${st&&d.lines.some(line=>!line.carried)?'<button class="btn ghost" data-act="clear">Remove all statement lines</button>':''}</div></details>`;
}
function proofHtml(){
  const d=S.data,p=d.editable?d.proof:d.savedProof||d.proof;if(!p)return '';
  const row=(label,value,strong)=>`<tr><td>${strong?`<b>${label}</b>`:label}</td><td class="num">${strong?`<b>${peso(value)}</b>`:peso(value)}</td></tr>`;
  return `<div class="card card-pad"><div class="section-label">Proof</div><div class="tbl-wrap"><table><tbody>${row('Statement closing balance',p.closing)}${row('In Finance Books, not yet in the bank',p.timing)}${row('Reverse bank lines not yet in Finance Books',-p.unrecorded)}${row('Finance Books should be',p.expected,true)}${row('Finance Books balance',p.ledger,true)}</tbody></table></div><div class="balance-bar ${p.clean?'ok':'off'}"><span>Difference ${peso(p.difference)}</span><span>${p.unrecordedCount?p.unrecordedCount+' bank line(s) not matched':p.statementGap?'The statement lines do not add up':p.doubts?'A matched entry was reversed':p.clean?'Ready to finish':''}</span></div></div>`;
}
function matchHtml(){
  const d=S.data,matchOf={};d.matches.forEach(match=>{match.lines.concat(match.items).forEach(id=>{matchOf[id]=match.id;});});
  const hint={};d.suggestions.forEach((row,index)=>row.lines.concat(row.items).forEach(id=>{if(row.kind!=='choose'&&hint[id]==null)hint[id]=index;}));
  const find=S.search.toLowerCase(),show=row=>(S.filter==='all'||(S.filter==='matched')===!!matchOf[row.id])&&(!find||`${row.date} ${row.description} ${row.reference} ${(row.amount/100).toFixed(2)}`.toLowerCase().includes(find));
  const cell=(row,side)=>`<tr${hint[row.id]!=null&&!matchOf[row.id]?' style="background:rgba(167,122,57,.10)"':''}><td>${d.editable?(matchOf[row.id]?`<button class="btn sm ghost" data-act="unmatch" data-id="${esc(matchOf[row.id])}">Unmatch</button>`:`<input type="checkbox" data-pick="${side}" value="${esc(row.id)}" aria-label="Select ${esc(row.date)} ${esc(peso(row.amount))}"${S.picked[side].has(row.id)?' checked':''}/>`):matchOf[row.id]?'✓':''}</td><td>${esc(words(row.date))}${row.carried?'<div class="tiny muted">From an earlier month</div>':''}${row.late&&!matchOf[row.id]?'<div class="tiny" style="color:#9d3028">Late</div>':''}</td><td>${esc(row.description||row.type||'')}<div class="tiny muted">${esc(row.reference||'')}</div>${side==='lines'&&!matchOf[row.id]&&d.editable?lineActions(row):''}${d.canReview&&d.status!=='not_started'?` <button class="btn sm ghost" data-act="flag" data-id="${esc(row.id)}">Flag</button>`:''}</td><td class="num">${peso(row.amount)}</td></tr>`;
  const table=(title,side,rows)=>{const list=rows.filter(show);return `<div class="card card-pad" style="min-width:0"><div class="section-label">${title} · ${list.length}</div><div class="tbl-wrap" style="max-height:60vh;overflow:auto"><table><thead><tr><th></th><th>Date</th><th>Details</th><th class="num">Amount</th></tr></thead><tbody>${list.slice(0,400).map(row=>cell(row,side)).join('')||'<tr><td colspan="4">Nothing to show.</td></tr>'}</tbody></table></div>${list.length>400?'<div class="tiny muted">Showing the first 400. Use search to narrow the list.</div>':''}</div>`;};
  const exact=d.suggestions.filter(row=>row.kind==='exact').length,other=d.suggestions.map((row,index)=>[row,index]).filter(([row])=>row.kind==='group'||row.kind==='pair');
  const byId={};d.lines.concat(d.items).forEach(row=>{byId[row.id]=row;});
  return `<div class="card card-pad"><div class="btn-row"><select id="brFilter" aria-label="Show">${[['open','Not matched'],['matched','Matched'],['all','All']].map(([value,label])=>`<option value="${value}"${S.filter===value?' selected':''}>${label}</option>`).join('')}</select><input id="brSearch" placeholder="Search amount, date or reference" aria-label="Search" value="${esc(S.search)}"/>${d.editable?`<button class="btn primary" data-act="accept" ${exact?'':'disabled'}>Accept ${exact} exact match${exact===1?'':'es'}</button><button class="btn" data-act="match" id="brMatch" disabled>Match selected</button><span id="brPicked" class="tiny muted"></span>`:''}</div>
    ${d.editable&&other.length?`<div class="hint"><b>Check these before accepting</b>${other.slice(0,20).map(([row,index])=>`<div style="margin-top:.35rem">${esc(row.reason)}: ${row.items.length} transactions${row.lines.length?', '+peso(byId[row.lines[0]].amount):' ('+row.items.map(id=>peso(byId[id].amount)).join(', ')+')'} <button class="btn sm" data-act="accept-one" data-id="${index}">Accept</button></div>`).join('')}</div>`:''}</div>
    <div class="grid2">${table('Bank statement','lines',d.lines)}${table('Finance Books','items',d.items)}</div>`;
}
function lineActions(line){
  const d=S.data,out=[];
  if(line.amount<0)out.push(d.canPost&&!d.periodClosed&&!line.carried?`<button class="btn sm ghost" data-act="charge" data-id="${esc(line.id)}">Record bank charge</button>`:'');
  else out.push(d.canPost&&!d.periodClosed&&!line.carried?`<button class="btn sm ghost" data-act="interest" data-id="${esc(line.id)}">Record interest</button>`:'');
  if(!line.carried)out.push(`<button class="btn sm ghost" data-act="remove" data-id="${esc(line.id)}">Remove</button>`);
  return `<div class="btn-row">${out.join('')}</div>`;
}
function flagsHtml(){
  const d=S.data;if(!d.flags.length)return '';
  return `<div class="card card-pad"><div class="section-label">Review comments</div>${d.flags.map(flag=>`<div style="padding:.45rem 0;border-top:1px solid var(--line)"><b>${flag.doneAt?'Corrected':'To correct'}</b> · ${esc(flag.comment)}${flag.target?`<div class="tiny muted">${esc(flag.target)}</div>`:''}<div class="tiny muted">${esc(flag.name||'')}${flag.reply?' · Reply: '+esc(flag.reply):''}</div>${flag.doneAt?'':`<button class="btn sm" data-act="flag-done" data-id="${esc(flag.id)}">Mark corrected</button>`}</div>`).join('')}</div>`;
}
function openingHtml(){
  const d=S.data;if(!d.editable||d.previousFinished)return '';
  if(!S.opening)return `<div class="card card-pad"><div class="section-label">Waiting from the month before</div><p class="tiny muted">${d.openingItems} selected. Pick the ${esc(monthWords(moveMonth(S.month,-1)))} transactions that were in Finance Books but had not reached the bank by month end.</p><button class="btn" data-act="opening-load">Select transactions</button></div>`;
  return `<div class="card card-pad"><div class="section-label">Not yet in the bank at the end of ${esc(monthWords(S.opening.fromMonth))}</div><div class="tbl-wrap" style="max-height:50vh;overflow:auto"><table><tbody>${S.opening.items.map(item=>`<tr><td><input type="checkbox" data-opening value="${esc(item.id)}" aria-label="Select ${esc(item.date)} ${esc(peso(item.amount))}"${S.opening.selected.includes(item.id)?' checked':''}/></td><td>${esc(words(item.date))}</td><td>${esc(item.description||item.type)}<div class="tiny muted">${esc(item.reference)}</div></td><td class="num">${peso(item.amount)}</td></tr>`).join('')||'<tr><td>No transactions in that month.</td></tr>'}</tbody></table></div><div class="btn-row"><button class="btn primary" data-act="opening-save">Save selection</button><button class="btn ghost" data-act="opening-cancel">Cancel</button></div></div>`;
}
function accountHtml(){
  const d=S.data;if(!d)return `<div class="page-head"><div><h2>Bank Reconciliation</h2></div><button class="btn ghost" data-act="back">Back</button></div>${bar()}`;
  const notes=d.notes.filter(note=>note.kind!=='previous'||d.editable).map(note=>note.message.replace(/\b\d{4}-(0[1-9]|1[0-2])\b/g,month=>monthWords(month)));if(d.postingGap)notes.push(`Finance Books and the cash transactions for this account differ by ${peso(d.postingGap)}. This is a posting problem, not a bank difference. Run the control audit.`);
  const finish=d.editable?(d.statement?`<button class="btn primary" data-act="finish">${d.proof&&d.proof.clean?'Finish: reconciled':'Finish with a note'}</button>`:''):`<button class="btn" data-act="reopen">Reopen</button>`;
  return `<div class="page-head"><div><h2>${esc(d.account.name)} · ${esc(monthWords(d.month))}</h2><p>${esc(d.account.code)} · ${pill(d.status)}${d.finishedAt?' · finished by '+esc(d.finishedByName):''}${d.review?' · reviewed by '+esc(d.review.name):''}${d.periodClosed?' · month closed':''}</p></div><div class="btn-row"><button class="btn ghost" data-act="back">Back</button><button class="btn ghost" data-act="refresh">Refresh</button>${d.statement?'<button class="btn ghost" data-act="csv">CSV</button><button class="btn ghost" data-act="print">Print</button>':''}${d.canReview&&!d.editable&&!d.review?'<button class="btn" data-act="review">Mark reviewed</button>':''}${d.canReview&&d.status!=='not_started'?'<button class="btn" data-act="flag">Flag month</button>':''}${finish}</div></div>${bar()}
    ${d.changes.length?`<div class="balance-bar off" role="alert"><div><b>Changed after it was finished.</b> Reopen the month and match these again.<ul>${d.changes.slice(0,12).map(change=>`<li>${esc(change)}</li>`).join('')}</ul>${d.changes.length>12?`And ${d.changes.length-12} more.`:''}</div></div>`:''}
    ${notes.map(note=>`<div class="hint">${esc(note)}</div>`).join('')}${d.note?`<div class="hint"><b>Note:</b> ${esc(d.note)}</div>`:''}${flagsHtml()}${d.editable?uploadHtml():''}${openingHtml()}${proofHtml()}${d.statement?matchHtml():''}
    ${d.statement&&d.editable&&!d.canPost?'<div class="hint">A journal that touches a bank account needs a manager. Record a bank charge in Admin, Cash Payments (Bank fees), or ask a manager to use Record bank charge here. Customer payments, payouts, deposits and supplier payments are recorded in their own screens, then appear here.</div>':''}`;
}
function draw(){
  if(!S.node)return;const active=document.activeElement&&S.node.contains(document.activeElement)?document.activeElement.id:'';
  S.node.innerHTML=S.view==='account'?accountHtml():listHtml();S.node.setAttribute('aria-busy',S.busy?'true':'false');
  if(S.busy)S.node.querySelectorAll('button,input,select').forEach(el=>{el.disabled=true;});else showPicked();
  if(active){const el=document.getElementById(active);if(el)el.focus();}
}
function showPicked(){
  const button=document.getElementById('brMatch'),label=document.getElementById('brPicked');if(!button||!S.data)return;
  const total=(rows,set)=>rows.filter(row=>set.has(row.id)).reduce((sum,row)=>sum+row.amount,0),bank=total(S.data.lines,S.picked.lines),book=total(S.data.items,S.picked.items),count=S.picked.lines.size+S.picked.items.size;
  button.disabled=!count||bank!==book;label.textContent=count?`Bank ${peso(bank)} · Books ${peso(book)}${bank===book?'':' · difference '+peso(bank-book)}`:'';
}
function keepBalances(){if(S.file){S.file.opening=(document.getElementById('brOpening')||{}).value;S.file.closing=(document.getElementById('brClosing')||{}).value;}}
function remap(){S.file.mapped=mapRows(S.file.rows,S.file.columns,S.file.format);}
async function readFile(file){
  const text=await file.text(),rows=parseCsv(text);if(!rows.length)throw new Error('The file is empty.');
  const at=headerIndex(rows),headers=rows[at].cells,saved=S.data.columns||null,columns=guessColumns(headers,saved),body=rows.slice(at+1);
  if(body.length>2000)throw new Error('The file has more than 2,000 lines. Upload it in parts.');
  let hash='';try{hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).map(b=>b.toString(16).padStart(2,'0')).join('');}catch(_e){}
  const opening=document.getElementById('brOpening'),closing=document.getElementById('brClosing');
  S.file={name:file.name,hash,headers,rows:body,columns,format:guessDateFormat(body.map(row=>row.cells[columns.date]||''),S.month),opening:opening&&opening.value,closing:closing&&closing.value};remap();
}
function balance(id,label){const value=parseAmount((document.getElementById(id)||{}).value);if(value===''||Number.isNaN(value))throw new Error(`Enter the ${label} balance shown on the statement.`);return value;}
function upload(){
  const f=S.file;let payload;
  try{
    payload={action:'upload',opening:balance('brOpening','opening'),closing:balance('brClosing','closing'),rows:[]};
    if(f){if(f.mapped.some(row=>row.error))throw new Error('Correct the rows shown before saving.');const name=key=>f.columns[key]>=0?f.headers[f.columns[key]]:'';
      Object.assign(payload,{rows:f.mapped.map(row=>({row:row.row,date:row.date,description:row.description,reference:row.reference,moneyIn:row.moneyIn,moneyOut:row.moneyOut})),fileName:f.name,fileHash:f.hash,columns:{date:name('date'),description:name('description'),reference:name('reference'),moneyIn:name('moneyIn'),moneyOut:name('moneyOut'),amount:name('amount'),type:name('type'),dateFormat:f.format}});}
  }catch(error){keepBalances();S.error=error.message;draw();return;}
  const typed=[payload.opening,payload.closing];if(f){f.opening=typed[0];f.closing=typed[1];}
  send(payload).then(()=>{if(!S.error&&f){const last=S.data.statement.files.slice().sort((a,b)=>b.at-a.at)[0];S.file=null;S.message=`${last.added} line(s) added${last.skipped?`, ${last.skipped} already uploaded and skipped`:''}.`;draw();}});
}
// Uses the existing journal command. The ID comes from the statement line, so a retry cannot post twice.
function record(line,kind){
  const charge=kind==='charge',cents=Math.abs(line.amount),value=cents/100,memo=(charge?'Bank charge':'Interest earned')+(line.description?' · '+line.description:'');
  if(!confirm(`${charge?'Record bank charge':'Record interest'} of ${peso(cents)} dated ${words(line.date)}?\n\n${charge?'Debit 6080 Bank & Payment Fees, credit':'Credit 4990 Other Income, debit'} ${S.data.account.code} ${S.data.account.name}.`))return;
  const bank={code:S.data.account.code,debit:charge?0:value,credit:charge?value:0},other={code:charge?'6080':'4990',debit:charge?value:0,credit:charge?0:value};
  run(()=>window.__financeCmd({action:'manual_journal',commandId:line.postId,date:line.date,ref:line.reference||`${S.data.account.code} statement ${line.date}`,memo:memo.slice(0,240),lines:[other,bank]}).then(posted=>call({action:'open',accountId:S.data.account.id}).then(data=>{S.data=data;return call({action:'match',accountId:data.account.id,revision:data.revision,groups:[{lines:[line.id],items:[posted.movementId||line.postId],kind:'recorded'}]});})).then(data=>{S.data=data;clearPicked();S.message=(charge?'Bank charge':'Interest')+' recorded and matched. The Finance Books balance updates within a few seconds.';})).then(()=>{
    // The ledger total is projected by a background function just after the journal posts.
    if(S.error)return;const accountId=S.data.account.id,revision=S.data.revision;setTimeout(()=>{if(S.busy||S.view!=='account'||!S.data||S.data.account.id!==accountId||S.data.revision!==revision)return;const message=S.message;run(()=>call({action:'open',accountId}).then(data=>{S.data=data;S.message=message;}));},4000);
  });
}
function reportRows(){
  const d=S.data,p=d.editable?d.proof:d.savedProof||d.proof,done=new Set(d.matches.flatMap(match=>match.lines.concat(match.items))),n=cents=>Number(cents||0)/100,open=rows=>rows.filter(row=>!done.has(row.id)).map(row=>[row.date,row.reference||'',row.description||'',n(row.amount)]);
  return {p,proof:[['Statement closing balance',n(p.closing)],['In Finance Books, not yet in the bank',n(p.timing)],['Reverse bank lines not yet in Finance Books',n(-p.unrecorded)],['Finance Books should be',n(p.expected)],['Finance Books balance',n(p.ledger)],['Difference',n(p.difference)]],items:open(d.items),lines:open(d.lines)};
}
function exportCsv(){const d=S.data,r=reportRows(),rows=[['Account',d.account.code,d.account.name,''],['Month',d.month,(STATUS[d.status]||[d.status])[0],''],['Finished by',d.finishedByName,d.note||'','']].concat(r.proof.map(row=>['Proof','',row[0],row[1]]),r.items.map(row=>['Not yet in the bank '+row[0],row[1],row[2],row[3]]),r.lines.map(row=>['Not yet in Finance Books '+row[0],row[1],row[2],row[3]]));csvDownload('bank-reconciliation-'+d.account.code,['Section','Reference','Description','Amount'],rows,d.month);}
function print(){
  const d=S.data,r=reportRows(),popup=window.open('','_blank','width=900,height=720');if(!popup){S.error='Allow pop-ups for Finance Books to print.';draw();return;}popup.opener=null;
  const money=value=>peso(Math.round(value*100)),table=(title,rows)=>`<h2>${title} (${rows.length})</h2><table>${rows.map(row=>`<tr><td>${esc(row[0])}</td><td>${esc(row[1])}</td><td>${esc(row[2])}</td><td class="n">${money(row[3])}</td></tr>`).join('')||'<tr><td>None</td></tr>'}</table>`;
  popup.document.write(`<!doctype html><html><head><title>Bank reconciliation ${esc(d.account.code)} ${esc(d.month)}</title><style>body{font-family:Arial,sans-serif;margin:28px;color:#28211c}h1{font-size:20px}h2{font-size:14px;margin-top:22px}table{border-collapse:collapse;width:100%;font-size:12px}td{border-bottom:1px solid #ddd;padding:6px;vertical-align:top}.n{text-align:right;white-space:nowrap}</style></head><body><h1>Accaza Coffee House · Bank reconciliation</h1><p>${esc(d.account.code)} ${esc(d.account.name)} · ${esc(monthWords(d.month))} · ${esc((STATUS[d.status]||[d.status])[0])}${d.finishedByName?' · finished by '+esc(d.finishedByName):''}${d.review?' · reviewed by '+esc(d.review.name):''}</p><table>${r.proof.map(row=>`<tr><td>${esc(row[0])}</td><td class="n">${money(row[1])}</td></tr>`).join('')}</table>${d.note?`<p>Note: ${esc(d.note)}</p>`:''}${table('In Finance Books, not yet in the bank',r.items)}${table('In the bank, not yet in Finance Books',r.lines)}</body></html>`);popup.document.close();popup.focus();popup.print();
}
const ACTIONS={
  open:id=>openAccount(id),back:()=>loadList(),refresh:()=>openAccount(S.data.account.id),upload,csv:exportCsv,print,
  template(){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\uFEFF'+TEMPLATE],{type:'text/csv;charset=utf-8'}));a.download='bank-statement-template.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);},
  clear(){if(confirm('Remove every uploaded line for this month? Their matches are removed too. Finance Books is not changed.'))send({action:'clear_statement'});},
  remove(id){if(confirm('Remove this line from the uploaded statement? Do this only if the line is wrong.'))send({action:'remove_line',lineId:id});},
  accept(){send({action:'match',groups:S.data.suggestions.filter(row=>row.kind==='exact').slice(0,500).map(row=>({lines:row.lines,items:row.items,kind:'exact'}))});},
  'accept-one'(index){const row=S.data.suggestions[Number(index)];send({action:'match',groups:[{lines:row.lines,items:row.items,kind:row.kind}]});},
  match(){send({action:'match',groups:[{lines:[...S.picked.lines],items:[...S.picked.items],kind:'manual'}]});},
  unmatch:id=>send({action:'unmatch',matchId:id}),
  charge:id=>record(S.data.lines.find(line=>line.id===id),'charge'),interest:id=>record(S.data.lines.find(line=>line.id===id),'interest'),
  'opening-load':()=>run(()=>call({action:'opening_candidates',accountId:S.data.account.id}).then(data=>{S.opening=data;})),
  'opening-save'(){send({action:'opening_items',items:Array.from(S.node.querySelectorAll('[data-opening]:checked')).map(el=>el.value)});},
  'opening-cancel'(){S.opening=null;draw();},
  finish(){const clean=S.data.proof&&S.data.proof.clean;let note='';if(!clean){note=prompt(`The difference is ${peso(S.data.proof?S.data.proof.difference:0)} and ${S.data.proof?S.data.proof.unrecordedCount:0} bank line(s) are not matched.\nWrite a note explaining it:`,'')||'';if(!note.trim())return;}send({action:'finish',note});},
  reopen(){const reason=prompt('Why is this month being reopened?','')||'';if(reason.trim())send({action:'reopen',reason});},
  review:()=>send({action:'review'}),
  flag(id){const comment=prompt('What needs to be corrected?','')||'';if(comment.trim())send({action:'flag',comment,targetId:id||''});},
  'flag-done'(id){const reply=prompt('What was corrected? (optional)','');if(reply!==null)send({action:'flag_done',flagId:id,reply});}
};
function wire(node){
  node.addEventListener('click',event=>{const el=event.target.closest('[data-act]');if(el&&!S.busy&&ACTIONS[el.dataset.act])ACTIONS[el.dataset.act](el.dataset.id);});
  node.addEventListener('change',event=>{
    const el=event.target;
    if(el.id==='brMonth'){if(/^\d{4}-\d{2}$/.test(el.value)){S.month=el.value;loadList();}}
    else if(el.id==='brFile'&&el.files&&el.files[0]){S.error='';readFile(el.files[0]).catch(error=>{S.file=null;S.error='Could not read the file: '+error.message;}).then(draw);}
    else if(el.dataset.column){keepBalances();S.file.columns[el.dataset.column]=Number(el.value);if(el.dataset.column==='amount'&&Number(el.value)>=0){S.file.columns.moneyIn=-1;S.file.columns.moneyOut=-1;}else if(/^money/.test(el.dataset.column)&&Number(el.value)>=0)S.file.columns.amount=-1;remap();draw();}
    else if(el.id==='brFormat'){keepBalances();S.file.format=el.value;remap();draw();}
    else if(el.dataset.pick){S.picked[el.dataset.pick][el.checked?'add':'delete'](el.value);showPicked();}
    else if(el.id==='brFilter'){S.filter=el.value;keepBalances();draw();}
    else if(el.id==='brSearch'){S.search=el.value;keepBalances();draw();}
  });
}
// Finance Books redraws its page whenever live figures change. The screen keeps its own element, so typing,
// ticks and an open file are never lost to a redraw.
export function mount(root){
  if(!S.node){S.node=document.createElement('div');S.node.id='bankRecScreen';S.node.style.cssText='display:grid;grid-template-columns:minmax(0,1fr);gap:1rem';wire(S.node);S.month=thisMonth();}
  if(S.node.parentNode!==root)root.replaceChildren(S.node);
  if(!S.list&&!S.busy)loadList();else if(!S.busy&&S.view==='list')loadList();else draw();
}
