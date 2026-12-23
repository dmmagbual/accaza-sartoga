// A split sale's receipt must list every tender and the tenders must add up to the total.
// Regression (POS-0699UZ, 23 Dec 2026): it printed only "Split", cash received and change.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const core=fs.readFileSync('assets/js/admin/core.mjs','utf8').replace(/\r\n/g,'\n');
const start=core.indexOf('window.printOrder = function'),end=core.indexOf('\n};',start)+3;
assert.ok(start>=0&&end>start,'printOrder must ship in core.mjs');
const esc=fs.readFileSync('assets/js/admin/shared-ui.mjs','utf8').split(/\r?\n/).find(line=>line.startsWith('function escHtml('));
let html='';
const context={adminOrdersMap:{},setTimeout(){},window:{open:()=>({document:{write:value=>{html=String(value);},close(){}},focus(){},print(){}})}};
vm.runInNewContext(esc+'\n'+core.slice(start,end),context);
const rows=order=>{
  context.window.printOrder(order);
  return [...html.matchAll(/<tr><td[^>]*>(.*?)<\/td><td[^>]*>(.*?)<\/td><\/tr>/g)].map(m=>[m[1],m[2].replace('&#8369;','')]);
};
const wallet={method:'E-Wallet · G-Cash',paymentMethod:'E-Wallet',receivingAccountId:'gcash',receivingAccountName:'G-Cash',amount:440,ref:'9012345671234'};
const cash={method:'Cash',amount:225,tendered:425,change:200,ref:''};
const sale={id:'POS-1',subtotal:665,total:665,payment:'Split',tendered:425,change:200,payments:[cash,wallet]};
const tail=[['Payment','Split'],['Cash','225.00'],['E-Wallet · G-Cash<br>Ref: ****1234','440.00'],['Cash received','425.00'],['Change','200.00']];

assert.deepEqual(rows(sale).slice(-5),tail);
assert.ok(!html.includes('9012345671234'),'the full reference must not print');
assert.deepEqual(rows({...sale,payments:{0:cash,1:wallet}}).slice(-5),tail,'payments stored as an object print the same');
assert.deepEqual(rows({...sale,tendered:0,change:0,payments:[wallet,{method:'Bank · BDO',amount:225,ref:'77'}]}).slice(-3),
  [['Payment','Split'],['E-Wallet · G-Cash<br>Ref: ****1234','440.00'],['Bank · BDO<br>Ref: 77','225.00']],'a split without cash has no cash rows');
assert.equal(rows({...sale,payments:[cash,{...wallet,receivingAccountId:'maya',receivingAccountName:undefined}]}).at(-3)[0],'E-Wallet<br>Ref: ****1234','an amended account must not print the old account name');
rows({...sale,payments:[cash,{method:'<img src=x>',amount:440,ref:'<b>'}]});
assert.ok(!html.includes('<img')&&html.includes('&lt;img src=x&gt;')&&html.includes('Ref: &lt;b&gt;'),'payment text is escaped');

// Single-payment and older sales without saved payments keep the previous layout.
const single=[['Payment','Cash'],['Cash','1,000.00'],['Change','50.00']];
assert.deepEqual(rows({id:'A',total:950,payment:'Cash',tendered:1000,change:50,payments:[{method:'Cash',amount:950}]}).slice(-3),single);
assert.deepEqual(rows({id:'B',total:950,payment:'Cash',tendered:1000,change:50}).slice(-3),single);
assert.deepEqual(rows({id:'C',total:665,payment:'Split',tendered:425,change:200}).slice(-3),[['Payment','Split'],['Cash','425.00'],['Change','200.00']]);
console.log('split-receipt-check: ok');
