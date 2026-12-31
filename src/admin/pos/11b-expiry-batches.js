/* Expiry / batch dashboard: the screen lives in assets/js/admin/expiry-batches.mjs and loads on demand. */
function openExpiryView(){
  import('./expiry-batches.mjs?v=816').then(function(m){m.openExpiryView({A:A,esc:esc,num:num,items:function(){return inventoryMap;},finalizeAdjust:finalizeAdjust});}).catch(function(e){alert('Could not open expiry dates. Check the connection and try again: '+((e&&e.message)||e));});
}
