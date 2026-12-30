(function(root,factory){
  var api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.AccazaPlatformChannels=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  /* Accaza - delivery platform commission defaults (3 Nov 2026).
     POS Settings may override each rate. Pages outside the POS bundle (platform payout
     reconciliation) could not see the POS copy of these defaults, so the "about N% of gross" hint
     on a re-keyed missed order never showed. tests/cash-change-check.mjs keeps this list equal to
     POS_CHANNELS in src/admin/pos/00-shared-state.js.
     Since 30 Dec 2026 it also holds the deduction rules for a missed order re-keyed from Platform
     Payouts: the same discount rows, labels and amounts as the till. The server keeps a
     byte-identical copy at functions/lib/platform-channels.js and works the figures out again, and
     tests/platform-rekey-discounts-check.mjs compares both with the till's own calculation. */
  var CHANNELS=[
    {k:'grabfood',lbl:'GrabFood',rate:0.25,wht:0,vat:0},
    {k:'foodpanda',lbl:'FoodPanda',rate:0.30,wht:0.005,vat:0.036}
  ];
  function find(ch){for(var i=0;i<CHANNELS.length;i++)if(CHANNELS[i].k===ch)return CHANNELS[i];return null;}
  // Commission rate for a channel: the POS Settings value when set, otherwise the default; 0 for
  // anything that is not a delivery platform.
  function setting(ch,channelSettings,name){
    var d=find(ch);if(!d)return 0;
    var s=channelSettings&&channelSettings[ch];
    var v=s&&s[name]!=null?Number(s[name]):d[name];
    return Number.isFinite(v)&&v>=0&&v<1?v:d[name];
  }
  function rate(ch,channelSettings){return setting(ch,channelSettings,'rate');}
  // Discount rows, in the order the till shows them.
  var DISCOUNT_ROWS={
    grabfood:[{type:'Delivery / Pickup',fallback:'Percentage discount 1',mode:'percent'},{type:'',fallback:'Percentage discount 2',mode:'percent'},{type:'',fallback:'Amount discount 1',mode:'amount'},{type:'',fallback:'Amount discount 2',mode:'amount'}],
    foodpanda:[{type:'Delivery / Pickup',fallback:'Percentage discount',mode:'percent'},{type:'',fallback:'Amount discount 1',mode:'amount'},{type:'',fallback:'Amount discount 2',mode:'amount'},{type:'',fallback:'Amount discount 3',mode:'amount'}]
  };
  function discountRows(ch){return (DISCOUNT_ROWS[ch]||[]).map(function(r){return Object.assign({},r);});}
  function cents(n){return Math.round((Number(n)||0)*100)/100;}
  function sum(rows){return cents(rows.reduce(function(s,r){return s+r.amount;},0));}
  // What the platform keeps from one order. `discounts` holds {type,value} in row order. Commission
  // is worked out from the rate unless the amount shown by the platform is given. GrabFood commission
  // is on gross less merchant-funded promo; FoodPanda commission, withholding tax and VAT are on gross.
  // Throws a message for the user when the figures cannot be right.
  function deductions(ch,grossAmount,discounts,channelSettings,commissionAmount){
    var defs=DISCOUNT_ROWS[ch];if(!defs)throw new Error('Choose GrabFood or FoodPanda.');
    var gross=cents(grossAmount),given=Array.isArray(discounts)?discounts:[];
    if(given.length>defs.length)throw new Error('An order can hold at most '+defs.length+' discounts.');
    var lines=defs.map(function(d,i){
      var row=given[i]||{},label=String(row.type==null?'':row.type).trim().slice(0,60)||d.fallback,raw=row.value,v=raw==null||raw===''?0:Number(raw);
      if(!Number.isFinite(v)||v<0)throw new Error(label+' must be zero or more.');
      if(d.mode==='percent'&&v>100)throw new Error(label+' cannot be more than 100%.');
      return {category:/delivery/i.test(label)?'delivery_fee_discount':'merchant_funded_promo',type:label,mode:d.mode,value:v,amount:d.mode==='percent'?Math.round(gross*v)/100:cents(v)};
    }).filter(function(l){return l.value>0;});
    var promo=lines.filter(function(l){return l.category==='merchant_funded_promo';}),merchantPromo=sum(promo),discount=sum(lines);
    if(discount>gross)throw new Error('Total discounts cannot be more than the gross amount.');
    var r=rate(ch,channelSettings),whtRate=setting(ch,channelSettings,'wht'),vatRate=setting(ch,channelSettings,'vat');
    var commission=commissionAmount==null||commissionAmount===''?cents((ch==='grabfood'?cents(gross-merchantPromo):gross)*r):cents(commissionAmount);
    var wht=cents(gross*whtRate),vat=cents(gross*vatRate),net=cents(gross-commission-discount-wht-vat);
    if(commission<0)throw new Error('Commission cannot be negative.');
    if(net<0)throw new Error('Commission, discounts and taxes cannot be more than the gross amount.');
    return {gross:gross,lines:lines,discount:discount,discountPct:promo.filter(function(l){return l.mode==='percent';}).reduce(function(s,l){return s+l.value;},0),merchantPromo:merchantPromo,deliveryFeeDiscount:cents(discount-merchantPromo),netSales:cents(gross-discount),commission:commission,commissionRate:r,wht:wht,whtRate:whtRate,vat:vat,vatRate:vatRate,net:net};
  }
  // The platform's order number with its prefix, whether or not the prefix was typed.
  function prefix(ch){return ch==='grabfood'?'GF-':ch==='foodpanda'?'FP-':'';}
  function reference(ch,value){var p=prefix(ch),v=String(value==null?'':value).trim();if(v.slice(0,p.length).toUpperCase()===p)v=v.slice(p.length).trim();return v?p+v:'';}
  // Key of an order number in /platformRefIndex: the same rule as the server's platformRefKey.
  function refKey(ref){return String(ref||'').trim().toUpperCase().replace(/[.#$/\[\]\x00-\x1f\x7f]/g,'_');}
  return {CHANNELS:CHANNELS.map(function(c){return Object.assign({},c);}),rate:rate,discountRows:discountRows,deductions:deductions,prefix:prefix,reference:reference,refKey:refKey};
});
