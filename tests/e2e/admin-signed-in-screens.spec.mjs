import {test,expect} from '@playwright/test';

// Opens every Admin screen as a signed-in Super Admin with a stand-in Firebase. The build
// environment cannot sign in for real, so without this a removed element that one screen still
// needs would only be found by staff. 31 Dec 2026: added when the hidden copy of the public
// website was taken out of admin.html.
const FIREBASE='https://www.gstatic.com/firebasejs/10.12.0/';
const DATA={
  'admins/e2e-admin':{role:'superadmin',name:'Test Admin'},
  '.info/connected':true,
  categories:{coffee:{id:'coffee',label:'Coffee Based',icon:'C',order:0}},
  optionGroups:{og_temp:{name:'Temperature',type:'single',required:true,order:0,choices:[{label:'Hot',price:0},{label:'Iced',price:0}]}},
  menuItems:{latte:{cat:'coffee',name:'Cafe Latte',desc:'Espresso and milk.',priceS:175,priceM:185,priceL:195,optionsSet:true,options:['og_temp']}},
  availability:{'Cafe Latte':true},
  payment:{gcashNum:'09123456789',gcashName:'Accaza',bdoNum:'0011',ubNum:'0022',mayaNum:'0933',mayaName:'Accaza Maya',bank3Num:'0044',bank3Label:'BPI',bank3Name:'Accaza BPI',bank4Num:'0055',bank4Label:'Metrobank',bank4Name:'Accaza MB'},
  reviews:{r1:{name:'Test Customer',stars:5,date:'August 2026',text:'Excellent coffee.'}},
  feedbacks:{f1:{name:'Ana',contact:'0917',type:'Contact',message:'Hello',status:'Unread',date:'1 Dec 2026',timestamp:1}},
  reservations:{res1:{id:'res1',name:'Ben',phone:'0917',guests:4,date:'2030-01-05',time:'9:00 AM',status:'Pending',timestamp:1,contactMethod:'call'}},
  calBlocks:{'2030-01-06':{blocked:true}},
  activeOrders:{'ORD-1':{id:'ORD-1',name:'Cara',items:'Cafe Latte (M) x1',total:185,payment:'GCash',type:'Pickup',status:'Pending',timestamp:1767100000000,contact:'0917',contactMethod:'sms'}}
};
const MODULES={
  'firebase-app.js':'export const initializeApp=()=>({}),deleteApp=async()=>{};',
  'firebase-app-check.js':"export class ReCaptchaEnterpriseProvider{} export const initializeAppCheck=()=>({}),getToken=async()=>({token:'t'});",
  'firebase-auth.js':"const user={uid:'e2e-admin',email:'admin@test',isAnonymous:false,getIdToken:async()=>'t',getIdTokenResult:async()=>({authTime:new Date().toISOString(),claims:{}})};const auth={currentUser:user};export const getAuth=()=>auth,onAuthStateChanged=(_a,cb)=>{setTimeout(()=>cb(user),50);return()=>{};},signInWithEmailAndPassword=async()=>({user}),signOut=async()=>{},sendPasswordResetEmail=async()=>{},updatePassword=async()=>{},reauthenticateWithCredential=async()=>{},setPersistence=async()=>{};export const EmailAuthProvider={credential:()=>({})},browserLocalPersistence={},inMemoryPersistence={};",
  'firebase-functions.js':'export const getFunctions=()=>({}),httpsCallable=()=>async()=>({data:{}});',
  'firebase-messaging.js':"export const getMessaging=()=>({}),getToken=async()=>'',onMessage=()=>()=>{},isSupported=async()=>false;",
  'firebase-database.js':`const DATA=${JSON.stringify(DATA)};
    const snap=(value,key=null)=>({key,val:()=>value===undefined?null:value,exists:()=>value!=null,child:p=>snap(value&&value[p],p),numChildren:()=>Object.keys(value||{}).length,forEach:cb=>{Object.keys(value||{}).forEach(k=>cb(snap(value[k],k)));}});
    export const getDatabase=()=>({}),ref=(_d,path='')=>({path:String(path||'')}),query=t=>t,serverTimestamp=()=>Date.now(),onDisconnect=()=>({set:async()=>{},remove:async()=>{},update:async()=>{},cancel:async()=>{}}),increment=n=>n;
    export const orderByChild=()=>({}),orderByKey=()=>({}),equalTo=()=>({}),limitToFirst=()=>({}),limitToLast=()=>({}),startAt=()=>({}),endAt=()=>({}),endBefore=()=>({}),startAfter=()=>({});
    export const get=async t=>snap(DATA[t.path],t.path),set=async()=>{},update=async()=>{},remove=async()=>{},push=()=>({key:'k'}),runTransaction=async()=>({committed:false,snapshot:snap(null)});
    export const onValue=(t,cb)=>{setTimeout(()=>cb(snap(DATA[t.path],t.path)),0);return()=>{};};
    export const onChildAdded=(t,cb)=>{setTimeout(()=>snap(DATA[t.path]).forEach(cb),0);return()=>{};},onChildChanged=()=>()=>{},onChildRemoved=()=>()=>{},onChildMoved=()=>()=>{};`
};

test('every Admin screen opens for a signed-in Super Admin',async({page})=>{
  test.setTimeout(90000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>{errors.push('dialog: '+dialog.message());dialog.dismiss();});
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4173)/,route=>{
    const url=route.request().url(),body=url.startsWith(FIREBASE)&&MODULES[url.split('/').pop()];
    return body?route.fulfill({contentType:'text/javascript',headers:{'access-control-allow-origin':'*'},body}):route.abort();
  });
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await expect(page.locator('#adminDash')).toBeVisible({timeout:20000});
  await page.waitForTimeout(500);
  const screens=await page.evaluate(()=>[...document.querySelectorAll('.admin-tab')].map(button=>({call:button.getAttribute('onclick')||'',label:button.textContent.trim()})).filter(row=>/(?:[sS]witchTab|showAdminSection)\('/.test(row.call)));
  expect(screens.length).toBeGreaterThan(30);
  for(const screen of screens){
    const id=screen.call.match(/\('([^']+)'/)[1],panel=/showAdminSection/.test(screen.call)?id:'tab-'+id,before=errors.length;
    await page.evaluate(call=>{const button=[...document.querySelectorAll('.admin-tab')].find(row=>row.getAttribute('onclick')===call);button.click();},screen.call);
    await expect(page.locator('#'+panel),`${screen.label} shows its panel`).toHaveCSS('display','block',{timeout:15000});
    await page.waitForTimeout(150);
    expect(errors.slice(before),`${screen.label} opens without a browser error`).toEqual([]);
  }
  // What the shared code fills in for staff.
  await expect(page.locator('#editGcashNum')).toHaveValue('09123456789');
  await expect(page.locator('#editMayaName')).toHaveValue('Accaza Maya');
  await expect(page.locator('#editBank3Label')).toHaveValue('BPI');
  await expect(page.locator('#editBank4Num')).toHaveValue('0055');
  await expect(page.locator('#newItemCat option')).toHaveText(['C Coffee Based']);
  await expect(page.locator('#adminReviewsList')).toContainText('Test Customer');
  await expect(page.locator('#resList')).toContainText('Ben');
  await expect(page.locator('#fbListContact')).toContainText('Hello');
});
