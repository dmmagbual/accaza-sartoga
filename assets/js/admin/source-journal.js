(function(global){
  'use strict';

  function escapeText(value){
    return String(value==null?'':value).replace(/[&<>"']/g,function(character){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character];
    });
  }
  function amount(value){
    return Number(value||0).toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});
  }
  function renderEntry(entry){
    var lines=Array.isArray(entry.lines)?entry.lines:[];
    var rows=lines.map(function(line){
      return '<tr><td>'+escapeText(line.code||'')+' · '+escapeText(line.name||'')+'</td><td class="r">'+(Number(line.debit)?amount(line.debit):'—')+'</td><td class="r">'+(Number(line.credit)?amount(line.credit):'—')+'</td></tr>';
    }).join('');
    var batch=entry.batch?'<p class="pz-sub">Batch payment · amounts cover all bills in the batch.</p>':'';
    var review=entry.needsReview?'<p class="pz-sub">Account mapping needs review.</p>':'';
    var relation=entry.reversalOf?'Reversal of '+entry.reversalOf:entry.correctsMovementId?'Correction of '+entry.correctsMovementId:'';
    return '<section class="pz-card" style="margin-top:.8rem"><div><strong>'+escapeText(entry.date||'')+'</strong> '+escapeText(entry.ref||'')+'</div><p>'+escapeText(entry.memo||'')+'</p>'+batch+review+(relation?'<p class="pz-sub">'+escapeText(relation)+'</p>':'')+'<div style="overflow-x:auto"><table class="pz-table" style="width:100%"><thead><tr><th>Account</th><th class="r">Debit ₱</th><th class="r">Credit ₱</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
  }
  var openDialog=null;
  global.__closeSourceJournal=function(){if(openDialog&&openDialog.open)openDialog.close();};
  global.__showSourceJournal=function(type,id,label,trigger){
    global.__closeSourceJournal();
    var dialog=document.createElement('dialog');
    dialog.setAttribute('aria-labelledby','sourceJournalTitle');
    dialog.style.cssText='width:min(48rem,calc(100% - 2rem));max-height:85vh;overflow:auto;border:1px solid #cfbca9;border-radius:12px;padding:1.25rem;background:#fff;color:#32251c;';
    dialog.innerHTML='<div style="display:flex;justify-content:space-between;gap:1rem;align-items:start"><div><h2 id="sourceJournalTitle" style="margin:0">Journal entries</h2><p class="pz-sub">'+escapeText(label||'')+'</p></div><button type="button" class="pz-btn sec" data-close aria-label="Close journal">✕</button></div><div data-journal-content role="status">Loading journal entries…</div>';
    document.body.appendChild(dialog);
    openDialog=dialog;
    var active=true,uid=global.__accazaAuthz&&global.__accazaAuthz.uid,content=dialog.querySelector('[data-journal-content]');
    function currentSession(){return active&&uid&&global.__accazaAuthz&&global.__accazaAuthz.uid===uid;}
    dialog.querySelector('[data-close]').onclick=function(){dialog.close();};
    dialog.addEventListener('close',function(){active=false;if(openDialog===dialog)openDialog=null;dialog.remove();if(trigger&&trigger.isConnected)trigger.focus();},{once:true});
    dialog.showModal();
    Promise.resolve().then(function(){
      if(!global.__accaza||!global.__accaza.getSourceJournal)throw new Error('Journal service is unavailable. Refresh and try again.');
      return global.__accaza.getSourceJournal({type:type,id:id});
    }).then(function(response){
      if(!currentSession()){if(active)dialog.close();return;}
      var result=response&&response.data||response||{},entries=Array.isArray(result.entries)?result.entries:[];
      var html='<p class="pz-sub">Entries linked to this '+(type==='purchase'?'purchase and its verified payable':'voucher')+' are shown. Related documents can have additional entries.</p>';
      if(!entries.length)html+='<p>No posted journal entries found.</p>';
      else html+=entries.map(renderEntry).join('');
      if(result.missing)html+='<p class="pz-sub">'+escapeText(result.missing)+' linked posting(s) are awaiting journal projection or need review.</p>';
      if(result.incomplete)html+='<p class="pz-sub">A linked posting could not be verified or is still pending. Review the source record.</p>';
      if(result.truncated)html+='<p class="pz-sub">Additional linked entries were not loaded. Review the complete history in Finance Books.</p>';
      content.innerHTML=html;
    }).catch(function(error){
      if(active&&!currentSession()){dialog.close();return;}
      if(active)content.textContent='Could not load journal entries. '+String(error&&error.message||error);
    });
  };
})(window);
