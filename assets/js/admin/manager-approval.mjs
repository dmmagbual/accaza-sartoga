import{firebaseConfig,auth,callables,initializeApp,deleteApp,initializeAccazaAppCheck,getAuth,signInWithEmailAndPassword,setPersistence,inMemoryPersistence}from"./firebase-client.mjs";

function createApproval(action,sourceId,amount,reason,managerIdToken,change){return callables.createManagerApproval({action:action,sourceId:String(sourceId),amount:amount==null?null:Number(amount),reason:String(reason||''),managerIdToken:managerIdToken,change:change||null}).then(function(res){return(res&&res.data)||res;});}

function requestManagerApproval(action,sourceId,amount,reason,options){
  var authz=window.__accazaAuthz,current=auth.currentUser;
  if(!(options&&options.requireIndependent)&&authz&&authz.isPrivileged&&current){return current.getIdToken(true).then(function(token){return createApproval(action,sourceId,amount,reason,token,options&&options.change);});}
  return new Promise(function(resolve,reject){
  var mask=document.createElement('div');mask.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.58);z-index:33000;overflow:auto;display:flex;align-items:center;justify-content:center;padding:1rem;';
  mask.innerHTML='<div style="background:#fff;border-radius:12px;max-width:430px;width:100%;padding:1.2rem;box-shadow:0 12px 40px rgba(0,0,0,.25);"><div style="font-weight:700;color:var(--bd);font-size:1rem;">🔐 Privileged approval</div><p style="font-size:.78rem;color:var(--tl);line-height:1.45;">A Super Admin, Admin, or Manager must sign in with their own Firebase portal account. The staff session will remain open.</p><label class="pz-lbl">Approver email</label><input class="pz-in" id="maEmail" type="email" autocomplete="username"/><label class="pz-lbl" style="margin-top:.5rem;">Approver password</label><input class="pz-in" id="maPass" type="password" autocomplete="current-password"/><div id="maErr" style="display:none;color:#b42318;font-size:.75rem;margin-top:.5rem;"></div><div style="display:flex;gap:.5rem;margin-top:1rem;"><button class="pz-btn ok" id="maOk">Approve</button><button class="pz-btn sec" id="maCancel">Cancel</button></div></div>';
  if(action==='booth_opening_float'){
    var details=document.createElement('strong');
    details.textContent=reason+' · PHP '+Number(amount).toFixed(2);
    mask.querySelector('p').appendChild(document.createElement('br'));
    mask.querySelector('p').appendChild(details);
  }
  document.body.appendChild(mask);function close(){if(mask.parentNode)mask.parentNode.removeChild(mask);}
  mask.querySelector('#maCancel').onclick=function(){close();reject(new Error('Privileged approval cancelled.'));};
  mask.querySelector('#maOk').onclick=async function(){var btn=this,email=(mask.querySelector('#maEmail').value||'').trim(),password=mask.querySelector('#maPass').value||'',err=mask.querySelector('#maErr');if(!email||!password){err.textContent='Enter the approver email and password.';err.style.display='block';return;}btn.disabled=true;btn.textContent='Verifying…';var mgrApp=null;try{mgrApp=initializeApp(firebaseConfig,'manager-approval-'+Date.now()+'-'+Math.random().toString(36).slice(2));initializeAccazaAppCheck(mgrApp,'Manager approval');var mgrAuth=getAuth(mgrApp);await setPersistence(mgrAuth,inMemoryPersistence);var cred=await signInWithEmailAndPassword(mgrAuth,email,password),token=await cred.user.getIdToken(true),res=await createApproval(action,sourceId,amount,reason,token,options&&options.change);close();resolve(res);}catch(e){err.textContent='Approval failed: '+((e&&e.message)||(e&&e.code)||e);err.style.display='block';btn.disabled=false;btn.textContent='Approve';}finally{if(mgrApp)try{await deleteApp(mgrApp);}catch(_e){}}};
  setTimeout(function(){var e=mask.querySelector('#maEmail');if(e)e.focus();},50);
});}

export{requestManagerApproval};
