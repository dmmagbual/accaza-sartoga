import{initializeApp,deleteApp}from"https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import{getDatabase,ref,set,get,push,update,remove,onValue,onDisconnect,serverTimestamp,onChildAdded,onChildChanged,onChildRemoved,runTransaction,query,orderByChild,orderByKey,equalTo,limitToFirst,limitToLast,startAt,endAt,endBefore}from"https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
// 2 Nov 2026 (Danilo): Firebase Messaging is only needed when a device registers for push, so it is
// imported on demand instead of on every Admin boot. That keeps one cross-origin SDK download and its
// execution off the POS launch path; callers await loadFirebaseMessaging().
let firebaseMessagingModule=null;
function loadFirebaseMessaging(){
  if(!firebaseMessagingModule)firebaseMessagingModule=import("https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js");
  return firebaseMessagingModule;
}
import{getAuth,signInWithEmailAndPassword,signOut,onAuthStateChanged,sendPasswordResetEmail,updatePassword,reauthenticateWithCredential,EmailAuthProvider,setPersistence,browserLocalPersistence,inMemoryPersistence}from"https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import{getFunctions,httpsCallable}from"https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js";
import{initializeAccazaAppCheck}from"../shared/firebase-app-check.mjs";
import{accazaFirebaseConfig,markUatPage}from"../shared/firebase-env.mjs";

const firebaseConfig=accazaFirebaseConfig(globalThis.location&&globalThis.location.hostname);
markUatPage('Admin');
const app=initializeApp(firebaseConfig);
const appCheck=initializeAccazaAppCheck(app,'Admin');
const db=getDatabase(app),auth=getAuth(app),functions=getFunctions(app,'asia-southeast1');
const callableNames=['getUndepositedControlSnapshot','getCurrentCashBalances','getPaymentProof','confirmOrderReceived','ensureActiveOrders','updateOrderStatus','acceptOnlineOrder','getOperationalExceptions','repairOrderInventoryMarker','resolveBackgroundFailure','runDatabaseBackupNow','readHistoricalOrders','readHistoricalSalesRollup','manageHistoricalOrderArchive','postInventoryMovements','savePurchase','saveInternalUsage','ensureInventoryLedger','validateRecipeDefinition','saveSharedChoiceIngredients','postFinancialCommand','reconcilePurchasePayable','managePurchaseCorrection','manageFixedAsset','settlePlatformPayout','processOrderAdjustment','ensureFinancialLedger','manageCashAccount','createManagerApproval','consumeManagerApproval','manageChartAccount','auditFinancialControls','manageOrderArchive','reviewDiscrepancy','reopenDiscrepancy','managePettyVoucher','manageSupplier','setUndepositedOpeningBalance','repairPettyVoucherFinancial','retireRevolvingFund','repairClosedShiftTurnover','repairReversedPayoutDeposit','reconcileUndepositedCustody','runFinancialClose','archiveActivityLog','syncOfflinePosSale','recordClientTelemetry','recordPlatformCatchup','correctPlatformPresettlement','reversePlatformPayout','setPlatformPayoutDate','ensureShiftReference','manageStaffMessage','manageIncident','getProductionCertification','getProductionValidation','scanLoyaltyBadge','lookupLoyaltyMemberByPhone','claimLoyaltyReward','finalizeLoyaltyRedemption','releaseLoyaltyClaim','startLoyaltyRedeemOtp'];
callableNames.unshift('manageQrOrderTicket');
callableNames.unshift('reportPosDeviceHealth','verifyShiftCloseReadiness');
callableNames.unshift('getUndepositedPage','manageShiftHandover');
callableNames.unshift('signOutAllPortalSessions');
callableNames.unshift('askAccazaAI');
callableNames.unshift('manageAccazaAiKnowledge');
callableNames.unshift('getDragonQuest','enrollDragonQuest','manageDragonQuest','manageLoyaltyEarningRule','manageLoyaltyRewardCatalog','manageLoyaltyMemberStatus','getLoyaltyReports','searchLoyaltyMembers','manageLoyaltyMemberAnonymize');
callableNames.unshift('manageAccazaAiIssue');
callableNames.unshift('managePosEvent','managePosStaffIdentity','openLinkedPosShift');
// Homemade pastry batch cards (admin 686). Without these three names the screen renders but every
// action fails with "Refresh the page to load the baking service", because callables wraps this list.
callableNames.unshift('postBatchCard','reverseBatchCard','checkBakingMapping');
// 30 Sep 2026: Rewards stamp types are admin-configurable (label/colour/daily limit).
callableNames.unshift('manageLoyaltyCurrency');
callableNames.unshift('managePosShiftCrew','managePosSaleRecovery');
callableNames.unshift('manageUncostedSales');
callableNames.unshift('getAuditRegisters');
callableNames.unshift('getSourceJournal');
callableNames.unshift('manageOrderService');
callableNames.unshift('repairShiftDeclaredTips');
callableNames.unshift('repairReversalAccountingDate');
callableNames.unshift('setTaxSettings');
callableNames.unshift('prepareQuarterlyTaxReturn');
callableNames.unshift('setCompanyInfo');
callableNames.unshift('managePortalAccount');
// Accaza AI may try up to four providers inside its 120 s server limit; the SDK default
// (70 s) would abandon an answer a backup provider is still producing.
const CALLABLE_TIMEOUTS={askAccazaAI:130000};
const callables=Object.fromEntries(callableNames.map(function(name){return [name,CALLABLE_TIMEOUTS[name]?httpsCallable(functions,name,{timeout:CALLABLE_TIMEOUTS[name]}):httpsCallable(functions,name)];}));

export{firebaseConfig,app,appCheck,db,auth,callables,initializeApp,deleteApp,initializeAccazaAppCheck,ref,set,get,push,update,remove,onValue,onDisconnect,serverTimestamp,onChildAdded,onChildChanged,onChildRemoved,runTransaction,query,orderByChild,orderByKey,equalTo,limitToFirst,limitToLast,startAt,endAt,endBefore,loadFirebaseMessaging,getAuth,signInWithEmailAndPassword,signOut,onAuthStateChanged,sendPasswordResetEmail,updatePassword,reauthenticateWithCredential,EmailAuthProvider,setPersistence,browserLocalPersistence,inMemoryPersistence};
