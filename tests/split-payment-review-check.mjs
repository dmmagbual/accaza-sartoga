import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('src/admin/register/50-cash-movements.js', 'utf8');
const start = source.indexOf('function paymentReviewDetails(');
const end = source.indexOf('function recordRejectionRefund(', start);
assert.ok(start >= 0 && end > start);
const context = {cashAccountsMap:{wallet:{name:'G-Cash'}}, esc:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'), peso:n=>'₱'+Number(n).toFixed(2), paysOf:o=>o.payments?.length?o.payments:[{method:o.payment,amount:o.total}], verificationPolicyForOrder:()=> 'cashier_manager', payVerifyIsManager:()=>true};
vm.createContext(context);
vm.runInContext(source.slice(start,end), context);
const order={id:'sale',total:670,payment:'Split',payments:[{method:'Cash',amount:300},{paymentMethod:'E-Wallet',method:'E-Wallet · G-Cash',receivingAccountId:'wallet',amount:370,ref:'28e8'}]};
for (const status of ['pending','cashier_verified']) {
  context.ordersMap={sale:{...order,paymentStatus:status}};
  const html=context.pendingPanel();
  for (const part of ['Cash · ₱300.00','E-Wallet · ₱370.00','Receiving account: G-Cash','Ref 28e8']) assert.ok(html.includes(part),status+': '+part);
}
assert.match(context.paymentReviewDetails({payments:[{method:'Cash',amount:1},{method:'Bank',amount:2,ref:'<ref>'}]}),/Receiving account not recorded.*&lt;ref&gt;/);
assert.equal(context.paymentReviewDetails({payment:'Cash',total:5}), 'Cash');
context.cashAccountsMap={};
const saved={method:'Bank Transfer · Union Bank',paymentMethod:'Bank Transfer',receivingAccountId:'bank',receivingAccountName:'Union Bank',amount:235,ref:'0273'};
context.ordersMap={sale:{...order,total:235,paymentStatus:'cashier_verified',payments:[saved]}};
const review=context.pendingPanel();
assert.match(review,/Receiving account: Union Bank/);
assert.equal(review.match(/data-account="bank"/g)?.length,2,'single and bulk validation retain checkout ID');
assert.match(context.paymentReviewDetails({payments:[{...saved,receivingAccountName:''}]}),/Receiving account: bank/);
context.cashAccountsMap={other:{name:'Other',feedMethods:['Bank Transfer']}};
assert.equal(context.payVerifyMappedAccount({...saved,receivingAccountId:''}),'','a name without ID must not validate against another account');
assert.equal(context.payVerifyQueueAccount({accountIds:['bank'],methods:'Bank Transfer'}),'bank');
assert.equal(context.payVerifyQueueAccount({accountIds:['bank','other'],methods:'Bank Transfer'}),'');
assert.equal(context.payVerifyQueueAccount({accountIds:['asset:unmapped_payment:bank'],methods:'Bank Transfer'}),'');
assert.equal(context.payVerifyQueueAccount({methods:'Bank Transfer'}),'other');
context.window={};
vm.runInContext(fs.readFileSync('src/admin/register/52-payment-verification.js','utf8'),context);
vm.runInContext(fs.readFileSync('src/admin/register/52a-payment-correction.js','utf8'),context);
let reads=0,form,payload;
Object.assign(context,{
  cashAccountsMap:{},window:{__accazaAuthz:{role:'manager'}},
  payVerifyLoadOrder:async()=>({...context.ordersMap.sale,paymentPostingMode:'receiving_account'}),
  directRows:o=>o.payments,paymentReviewAmount:o=>o.total,
  A:()=>({ref:(_,path)=>path,get:async path=>{assert.equal(path,'cfAccounts');reads++;return {val:()=>({bank:{name:'Union Bank'}})};},
    managerApproval:async()=>({approvalId:'approved'}),processOrderAdjustment:async data=>{payload=data;}}),
  F:()=>({run:async options=>{form=options;}})
});
await context.payVerifyRun('sale',null,null,false,{accountId:'bank',method:saved.method,amount:235,reference:'0273'},true);
assert.equal(payload.expectedPayment.accountId,'bank');
assert.equal(payload.receivingAccountId,'');
assert.equal(reads,0);
await context.payVerifyRun('sale',null,null,true);
assert.equal(reads,1);
assert.equal(form.fields[0].options[1].label,'Union Bank');
console.log('split-payment-review-check: ok');

await import('./bulk-payment-ui-check.mjs');
