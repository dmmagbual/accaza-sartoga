(function(){
  'use strict';
  var base='assets/js/admin/';
  var files={sourcejournal:'source-journal.js',payables:'payables.js',offlinequeue:'offline-queue.js',postabguard:'pos-tab-guard.js',possynlir:'pos-sync-health.js',costing:'../shared/costing.js',pos:'pos.js',channelpricing:'channel-pricing.js',analytics:'analytics.js',saleshistory:'sales-history.js',register:'register.js',registertax:'register-tax.js',rewards:'rewards.js',staff:'staff-access.js',packages:'packages.js',finance:'finance.js',operations:'operations-dashboard.js',liveoperations:'live-operations.js',undeposited:'undeposited.js',inbox:'staff-inbox.js',accountingperiods:'accounting-periods.js',uncostedsales:'uncosted-sales.js',baking:'baking.js'};
  var routes={
    payables:['payables'],
    pos:['inbox','pos'],inventory:['pos'],purchases:['finance','pos'],recipes:['pos','uncostedsales'],usage:['pos'],baking:['pos','baking'],channelpricing:['pos','channelpricing'],dedupe:['pos'],
    saleshistory:['saleshistory'],analytics:['pos','analytics'],payouts:['pos','analytics'],stockvalue:['pos','analytics'],dailyreport:['pos','analytics'],
    ops:['pos','register'],possettings:['pos','register'],companyinfo:['pos','register'],taxcompliance:['pos','register','registertax'],discrepancy:['pos','register'],petty:['finance','pos','register'],packages:['pos','packages'],staffaccounts:['staff'],
    operations:['operations'],liveoperations:['liveoperations'],undeposited:['undeposited'],inbox:['inbox'],accountingperiods:['accountingperiods'],rewards:['rewards']
  };
  var roots={payables:'adminPayablesRoot',pos:'posRoot',inventory:'inventoryRoot',purchases:'purchasesRoot',recipes:'recipesRoot',usage:'usageRoot',baking:'bakingRoot',channelpricing:'channelPricingRoot',dedupe:'dedupeRoot',saleshistory:'salesHistoryRoot',analytics:'analyticsRoot',payouts:'payoutsRoot',stockvalue:'stockValueRoot',dailyreport:'dailyReportRoot',ops:'opsRoot',possettings:'posSettingsRoot',companyinfo:'companyInfoRoot',taxcompliance:'taxComplianceRoot',discrepancy:'discrepancyRoot',petty:'pettyRoot',packages:'packagesRoot',staffaccounts:'accountAccessRoot',operations:'operationsRoot',liveoperations:'liveOperationsRoot',undeposited:'undepositedRoot',inbox:'staffInboxRoot',accountingperiods:'accountingPeriodsRoot',rewards:'rewardsRoot'};
  var promises={},handlers={},requestSerial=0;
  var build=((typeof document.querySelector==='function'&&document.querySelector('meta[name="accaza-admin-build"]')||{}).content||'');

  window.__accazaRegisterModule=function(name,handler){handlers[name]=handler;};

  function load(name){
    if(promises[name])return promises[name];
    if(name==='pos'&&!window.AccazaOfflineQueue)return load('offlinequeue').then(function(){if(!window.AccazaOfflineQueue)throw new Error('Durable offline queue did not initialize.');return load('pos');});
    if(name==='pos'&&!window.AccazaPosTabGuard)return load('postabguard').then(function(){if(!window.AccazaPosTabGuard)throw new Error('POS tab coordination did not initialize.');return load('pos');});
    if(name==='pos'&&!window.AccazaPosSyncHealth)return load('possynlir').then(function(){if(!window.AccazaPosSyncHealth)throw new Error('POS sync health did not initialize.');return load('pos');});
    if(name==='pos'&&!window.AccazaCosting)return load('costing').then(function(){if(!window.AccazaCosting)throw new Error('Shared costing engine did not initialize.');return load('pos');});
    promises[name]=new Promise(function(resolve,reject){
      var started=window.performance&&performance.now?performance.now():Date.now();
      var script=document.createElement('script');
      if(name==='analytics')script.type='module';
      script.src=base+files[name]+(build?'?v='+encodeURIComponent(build):'');script.async=true;script.dataset.accazaModule=name;
      // Audit A-01 (5 Nov 2026): a module that loads but throws while starting used to resolve, leaving the
      // tab on "Loading" forever. An error raised from this module's own file now fails the load.
      var onErr=!!window.addEventListener,startError=function(ev){var file=String(ev&&ev.filename||'').split('?')[0];if(!file||file!==String(script.src).split('?')[0])return;window.removeEventListener('error',startError);delete promises[name];reject(new Error('Module '+name+' failed while starting: '+String(ev.message||'error').slice(0,160)));};
      if(onErr)window.addEventListener('error',startError);
      script.onload=function(){if(onErr)window.removeEventListener('error',startError);try{if(window.AccazaTelemetry)window.AccazaTelemetry.metric('module_load',(window.performance&&performance.now?performance.now():Date.now())-started,true);}catch(_e){}resolve();};
      script.onerror=function(){if(onErr)window.removeEventListener('error',startError);try{if(window.AccazaTelemetry)window.AccazaTelemetry.metric('module_load',(window.performance&&performance.now?performance.now():Date.now())-started,false);}catch(_e){}delete promises[name];reject(new Error('Could not load '+name+' module.'));};
      document.head.appendChild(script);
    });
    return promises[name];
  }
  window.__accazaLoadAdminModule=load;
  window.__openOfflineQueue=function(button){
    var old=button&&button.innerHTML;
    if(button){button.disabled=true;button.setAttribute('aria-busy','true');}
    return load('pos').then(function(){
      if(typeof window.__showOfflineQueue!=='function')throw new Error('Transaction sync queue did not initialize.');
      window.__showOfflineQueue();
    }).catch(function(error){
      console.error('Accaza transaction sync queue failed to open',error);
      alert('The transaction sync queue could not open. Check the connection and try again.');
    }).finally(function(){
      if(button){button.disabled=false;button.removeAttribute('aria-busy');if(old!=null)button.innerHTML=old;}
    });
  };
  function loading(tab){var root=document.getElementById(roots[tab]||'');if(root&&!root.innerHTML.trim())root.innerHTML='<div style="padding:2rem;text-align:center;color:var(--tl);">Loading '+String(tab).replace(/([A-Z])/g,' $1')+'…</div>';}
  /* A page held open across a deploy can end up mixing versions: the loader already in memory predates
     a module that the release moved or renamed, while the network now serves the new files, so a screen
     calls a function that no longer exists. That is how Cash & Controls -> Reconciliation Issues broke
     on 13 Oct 2026 after the register split: the old loader had no companion route, and the old
     versioned URL returned the new register bundle. The screen is unusable either way, so reload once
     per build to pick up a consistent set of files, and only fall back to the message below if that has
     already been tried -- the session flag is what stops a reload loop. */
  function failed(tab,error){
    try{
      var guard='accaza:moduleReload:'+(build||'unknown');
      if(!window.sessionStorage.getItem(guard)){
        window.sessionStorage.setItem(guard,'1');
        console.warn('Accaza module load failed; reloading once for a consistent build',tab,error);
        window.location.reload();
        return;
      }
    }catch(_reloadError){}
    var root=document.getElementById(roots[tab]||'');if(root)root.innerHTML='<div style="padding:1.2rem;border:1px solid #f1b7b7;background:#fff5f5;color:#8b1e1e;border-radius:8px;">This section could not load. Check the connection and open the tab again.</div>';console.error('Accaza module load failed',tab,error);}

  window.posSwitchTab=function(tab,button){
    var serial=++requestSerial;
    if(window.switchTab&&window.switchTab(tab,button)===false)return Promise.resolve(false);
    var needed=routes[tab]||[];
    if(!needed.length)return Promise.resolve();
    loading(tab);
    return needed.reduce(function(chain,name){return chain.then(function(){return load(name);});},Promise.resolve()).then(function(){
      if(serial!==requestSerial)return;
      needed.forEach(function(name){if(typeof handlers[name]==='function')handlers[name](tab,button);});return true;
    }).catch(function(error){failed(tab,error);});
  };

  window.showSourceJournal=function(type,id,label,trigger){
    return load('sourcejournal').then(function(){return window.__showSourceJournal(type,id,label,trigger);})
      .catch(function(error){alert('Could not open the journal: '+(error.message||error));});
  };

  var excelPromise=null;
  window.__accazaLoadExcel=function(){
    if(window.XLSX)return Promise.resolve(window.XLSX);
    if(excelPromise)return excelPromise;
    excelPromise=new Promise(function(resolve,reject){
      var script=document.createElement('script');
      script.src='https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';script.async=true;
      script.onload=function(){window.XLSX?resolve(window.XLSX):reject(new Error('Excel library did not initialize.'));};
      script.onerror=function(){excelPromise=null;reject(new Error('Could not download the Excel library.'));};
      document.head.appendChild(script);
    });
    return excelPromise;
  };

  document.addEventListener('click',function(event){
    if(window.XLSX)return;
    var button=event.target&&event.target.closest?event.target.closest('button'):null;if(!button)return;
    var id=button.id||'',label=(button.textContent||'').toLowerCase();
    var known=/^(stXls|recExport|recTemplate|recImportBtn|invExport|invTemplate|invImportBtn|usageExport|cpExport|cpTemplate|cpImportBtn|drExport|svExport|discExport|pettyExport|shiftExport|cfExport)$/i.test(id);
    if(!known&&!/(excel|xlsx|import template|export)/.test(label))return;
    event.preventDefault();event.stopImmediatePropagation();
    var old=button.textContent;button.disabled=true;button.textContent='Loading Excel…';
    window.__accazaLoadExcel().then(function(){button.disabled=false;button.textContent=old;button.click();}).catch(function(error){button.disabled=false;button.textContent=old;alert(error.message);});
  },true);
})();
