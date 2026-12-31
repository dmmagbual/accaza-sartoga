// Server authority, deployment, cache, and release wiring.
import {BUNDLE_BUDGETS} from '../bundle-budgets.mjs';
export function run(context){
const {fs,path,vm,spawnSync,root,require,htmlFiles,temp,state,fail,section,adminScripts,customerScripts,booksScripts,adminStyles,customerStyles,adminHtml,customerHtml,booksPageHtml,adminSource,customerSource,booksSource,financialSource}=context;
const {rulesRaw}=context;
const functionsSource=fs.readFileSync(path.join(root,'functions','index.js'),'utf8');
for(const marker of ['exports.manageStaffMessage = onCall','Please wait 15 seconds','senderUid:actor.uid','staffMessageReceipts','notifyStaff(db,priority','staffMessages'])if(!functionsSource.includes(marker))fail(`Server Staff Inbox control missing: ${marker}`);
for(const marker of ['exports.manageIncident = onCall','incidentCommandClaims','resolutionEvidence','different management reviewer','Incident evidence only; no order, stock, subledger, Finance movement, or Books journal changed.'])if(!functionsSource.includes(marker))fail(`Phase 14 incident-response control missing: ${marker}`);
const booksBridgeSource=fs.readFileSync(path.join(root,'functions','lib','books-bridge.js'),'utf8');
if(!functionsSource.includes('exports.createOnlineOrder = onCall'))fail('createOnlineOrder callable missing');
if(functionsSource.includes('defineBoolean("ENFORCE_APP_CHECK"'))fail('App Check enforcement must be passed to CallableOptions as a real Boolean, not a truthy parameter object');
if(!functionsSource.includes('process.env.ENFORCE_APP_CHECK'))fail('App Check enforcement environment Boolean guard missing');
// The flags live in src/functions/00-app-check-flags.js. That section must sort ahead of every
// section that reads them: the bundle is a plain concatenation, so a const referenced by an
// earlier onCall options object is still in the temporal dead zone and throws at load time.
const staffFlagDecl=functionsSource.search(/const ENFORCE_APP_CHECK = String\(\(APP_CHECK_PRODUCTION \? "" : APP_CHECK_ENV_STAFF\) \|\| "(?:true|false)"\)/);
if(!functionsSource.includes('const APP_CHECK_PRODUCTION = process.env.GCLOUD_PROJECT === "accaza-sartoga";'))fail('Production must ignore a runtime ENFORCE_APP_CHECK override: a live Cloud Run value of false once silently disabled staff enforcement');
{const flagSrc=fs.readFileSync(path.join(root,'src','functions','00-app-check-flags.js'),'utf8');const run=(env)=>new Function('process','console',flagSrc+'\nreturn {ENFORCE_APP_CHECK,ENFORCE_APP_CHECK_ORDERS};')({env},{warn(){}});
const prodFalse=run({GCLOUD_PROJECT:'accaza-sartoga',ENFORCE_APP_CHECK:'false'}),uatFalse=run({GCLOUD_PROJECT:'accazacoffeepos-uat',ENFORCE_APP_CHECK:'false'}),prodUnset=run({GCLOUD_PROJECT:'accaza-sartoga'});
if(prodFalse.ENFORCE_APP_CHECK!==prodUnset.ENFORCE_APP_CHECK)fail('App Check staff flag must not change with a runtime ENFORCE_APP_CHECK value in production');if(prodFalse.ENFORCE_APP_CHECK_ORDERS!==false)fail('Order flag must stay in monitor mode by default');if(uatFalse.ENFORCE_APP_CHECK!==false)fail('UAT and local runs must still be able to switch staff enforcement off through the environment');} // either committed default, so a one-line rollback stays one line
if(staffFlagDecl<0)fail('App Check staff flag must be declared from its committed default in src/functions/00-app-check-flags.js');
if(!functionsSource.includes('const ENFORCE_APP_CHECK_ORDERS = String(process.env.ENFORCE_APP_CHECK_ORDERS || "false")'))fail('App Check order flag must be declared from its own committed default, not derived from the staff flag');
if(staffFlagDecl>functionsSource.indexOf('enforceAppCheck:'))fail('App Check flags must be declared before the first onCall options object reads them');
if(/const ENFORCE_APP_CHECK_ORDERS = ENFORCE_APP_CHECK\b/.test(functionsSource))fail('ENFORCE_APP_CHECK_ORDERS must stay independent so the staff surface can enforce while the public order path stays in monitor mode');
const appCheckEnvReads=functionsSource.split('process.env.ENFORCE_APP_CHECK').length-1;
if(appCheckEnvReads!==2)fail(`App Check flags must read process.env exactly twice, once per flag, in src/functions/00-app-check-flags.js (found ${appCheckEnvReads}); every callable must use the shared constant so one committed default flips the whole staff surface`);
const portalAuthSection=section(functionsSource,'async function requirePortalUser(db, request) {','async function requirePortalPermission(db, request, permissions) {');
if(!portalAuthSection.includes('logger.info("Staff App Check status", {uid: request.auth.uid, role, appCheck: Boolean(request.app)});'))fail('staff authorization must log privacy-safe App Check presence for the enforcement readiness review');
if(!functionsSource.includes('pricingVersion: "server-v1"'))fail('server pricing stamp missing');
if(!functionsSource.includes('ownerUid: uid'))fail('server order owner stamp missing');
if(!functionsSource.includes('exports.confirmOrderReceived = onCall'))fail('confirmOrderReceived callable missing');
if(!functionsSource.includes('exports.autoCompleteReadyOnlineOrders = onSchedule')||!functionsSource.includes('READY_AUTO_COMPLETE_MS = 2 * 60 * 60 * 1000')||!functionsSource.includes('completionReason: "ready_timeout"'))fail('Two-hour Ready-order fallback is incomplete');
if(!functionsSource.includes('const storageModule = lazyAdminModule("firebase-admin/storage");')||!functionsSource.includes('const getStorage = (...args) => storageModule().getStorage(...args);'))fail('server Storage integration missing');
if(!functionsSource.includes('exports.getPaymentProof = onCall'))fail('authorized on-demand proof retrieval callable missing');
if(!functionsSource.includes('order.proofPath = proofPath'))fail('orders do not store the compact proof path');
const createOrderFn=section(functionsSource,'exports.createOnlineOrder = onCall','exports.getPaymentProof = onCall');
if(/source:\s*"online",\s*proof\b/.test(createOrderFn))fail('raw payment proof is still stored in the order record');
if(!adminSource.includes("'getPaymentProof'")||!adminSource.includes('getPaymentProof:getPaymentProofCall')||!adminSource.includes('data-prooforder'))fail('admin proof viewing is not lazy-loaded through the authorized callable');
if(!functionsSource.includes('enforceOrderRateLimit'))fail('online order rate limit missing');
if(!functionsSource.includes('exports.ensureActiveOrders = onCall'))fail('active-order migration callable missing');
if(!functionsSource.includes('exports.syncActiveOrderProjection = onValueWritten'))fail('active-order synchronization trigger missing');
if(!functionsSource.includes('exports.onPosActiveShiftWritten = onValueWritten')||!functionsSource.includes('async function pruneClosedShiftOrders(db, before, after)')||!functionsSource.includes('pruneClosedShiftOrders(db, before, event.data.after.val())'))fail('closed-shift projection cleanup trigger missing');
if(!functionsSource.includes('async function syncPublicOrderStatus(db, after)')||!functionsSource.includes('syncPublicOrderStatus(db, after)]')||!functionsSource.includes('const ref = db.ref("/publicOrderStatus"), current = (await ref.get()).val();')||!functionsSource.includes('await ref.set({acceptingOrders, updatedAt: now});'))fail('public order availability projection missing');
if(!customerSource.includes("ref(db,'publicOrderStatus')")||!customerSource.includes("OPEN FOR ONLINE ORDERS")||!customerHtml.includes('id="orderServiceStatus"'))fail('customer online-order status banner missing');
if(!customerSource.includes('orderStatusGreenBlink 1.15s step-end infinite')||!customerSource.includes('orderStatusRedBlink 1.15s step-end infinite'))fail('customer order status dots are not configured to blink');
if(!customerSource.includes("'Checking order availability…':'Online Orders Closed'")||!customerHtml.includes('disabled aria-disabled="true">Checking order availability'))fail('Place Order is not safely disabled while online ordering is closed or unknown');
if(!customerSource.includes("publicOrdersOpen=null,customerLiveConnected=null")||!customerSource.includes("'CHECKING ORDER AVAILABILITY'")||!customerHtml.includes('id="orderServiceHeadline">CHECKING ORDER AVAILABILITY'))fail('Customer startup can still misreport an unknown live status as closed');
if(!functionsSource.includes('if (!shift || shift.status === "closed") throw new HttpsError("failed-precondition", "Online orders are closed right now.'))fail('server does not reject online orders without an open shift');
if(!rulesRaw.includes('"publicOrderStatus": { ".read": true, ".write": false }'))fail('public order status rules missing');
if(!functionsSource.includes('[`activeOrders/${orderId}`]: activeOrderProjection(order)'))fail('online orders do not enter the live projection atomically');
// 24 Sep 2026: sale-time costing goes through the tolerant wrapper, which runs the same shared
// engine per order (and per line only when a recipe is missing or broken).
{const uncostedLib=fs.readFileSync(path.join(root,'functions','lib','uncosted-sales.js'),'utf8');if(!functionsSource.includes('UncostedSales.costOrderTolerant(')||!uncostedLib.includes('Costing.costOrder(ctx)')||!uncostedLib.includes('require("./costing")'))fail('Release 3B server-authoritative costing engine is not used at finalization');}
if(!functionsSource.includes('exports.validateRecipeDefinition = onCall'))fail('Release 3B server recipe validator missing');
if(!functionsSource.includes('exports.saveSharedChoiceIngredients = onCall')||!adminSource.includes('saveSharedChoiceIngredients:function(optionCosts)'))fail('Shared choice ingredients are not routed through the authenticated server save');
if(!functionsSource.includes('SharedChoiceValidation.validate(optionCosts,inventory,groups)'))fail('Shared choice serving-style scopes are not validated server-side');
if(!functionsSource.includes('cogsDetailSource: {')||!functionsSource.includes('path: `orderInventoryPlans/${orderId}`')||!/lines:costing\.lines/.test(functionsSource))fail('Release 3B traceable COGS snapshot missing: the order must point at its immutable plan, which keeps every costed line');
if(!adminSource.includes("'validateRecipeDefinition'")||!adminSource.includes('validateRecipeDefinition:validateRecipeDefinitionCall'))fail('admin recipe save is not connected to the server validator');
if(!adminSource.includes('Costing().normalizeRecipe(raw,inventoryMap)'))fail('admin recipe save does not run shared normalization');
for(const marker of ['exports.postFinancialCommand = onCall','exports.settlePlatformPayout = onCall','exports.processOrderAdjustment = onCall','exports.ensureFinancialLedger = onCall','exports.ensureBooksJournal = onCall','exports.onOrderFinancialPosting = onValueWritten','exports.preservePostedOrderOnDelete = onValueDeleted'])if(!functionsSource.includes(marker))fail(`Release 3C server marker missing: ${marker}`);
for(const marker of ['Financial.platformPayoutPosting','platform_payout_movement_rebuilt','payout_order_missing','platformAr','platform_ar_control_mismatch','void_balance_correction','voided_platform_order_balance_corrected'])if(!functionsSource.includes(marker))fail(`Platform AR reconciliation marker missing: ${marker}`);
for(const marker of ['destinationAccountId','payout_deposit_${payoutId}','platform_payout_auto_deposit','depositMovementId:payoutRecord.depositMovementId'])if(!functionsSource.includes(marker))fail(`Direct platform payout deposit marker missing: ${marker}`);
for(const marker of ['Deposited directly to','select receiving account','payoutCashAccounts','Bank transaction / payout reference','platformStatementReference:v.platformStatementReference','depositReference:v.depositReference'])if(!adminSource.includes(marker))fail(`Selectable payout destination or reference marker missing: ${marker}`);
for(const marker of ['if(actual>0&&!depositReference)','The bank transaction or payout reference is required.','reference=depositReference','platformStatementReference:platformStatementReference||null'])if(!functionsSource.includes(marker))fail(`Settlement-time payout reference safeguard missing: ${marker}`);
for(const marker of ['accountingOccurredAt:accountingTimestamp(payoutDate,settledAt)','platformPayoutDateEditLocks','platformPayoutDateRevisions','linked_dates_updated','Linked Finance Books journal','bank-reconciled','assertAccountingPeriodOpen(db,oldDate','safeFinancialUpdate(db,writes,"platform payout date edit")'])if(!functionsSource.includes(marker))fail(`Synchronized platform payout-date control missing: ${marker}`);
for(const marker of ['<th>Record Date</th>','All linked Finance Books dates were updated','Payout date and all linked Finance Books records updated.'])if(!adminSource.includes(marker))fail(`Platform payout-date Admin control missing: ${marker}`);
if(!functionsSource.includes('["1021","FoodPanda GCash Wallet"')||!booksSource.includes('["1021","FoodPanda GCash Wallet"'))fail('Dedicated FoodPanda GCash chart account is missing');
if(!booksBridgeSource.includes('asset:platform_clearing:')||!booksBridgeSource.includes('code: "1050"'))fail('Platform payout clearing is not separated from account 1100');
for(const marker of ['action === "inventory_opening_balance"','inventoryReconciliations/openingBalance','expectedDifference','movementId="inventory_opening_balance"'])if(!functionsSource.includes(marker))fail(`Inventory opening-balance control missing: ${marker}`);
if(adminSource.includes('function reconcileAuto()'))fail('retired browser-authored financial reconciliation still exists');
if(!adminSource.includes("'postFinancialCommand'")||!adminSource.includes("'settlePlatformPayout'")||!adminSource.includes('postFinancialCommand:postFinancialCommandCall'))fail('Release 3C callable bridge missing');
for(const node of ['financialMovements','cfLedger','receivables','payables','platformPayouts'])if(!rulesRaw.includes(`"${node}"`))fail(`Release 3C rules missing ${node}`);
if(!rulesRaw.includes('"financialMovements": { ".indexOn": ["occurredAt", "sourceId"')||!rulesRaw.includes('"cfLedger":')||!rulesRaw.includes('"platformPayouts":'))fail('Financial projections require posting-date and source-reference indexes');
for(const marker of ['exports.createManagerApproval = onCall','exports.consumeManagerApproval = onCall','exports.manageChartAccount = onCall','exports.auditFinancialControls = onCall','exports.onShiftOpenFinancial = onValueWritten'])if(!functionsSource.includes(marker))fail(`Release 3D server marker missing: ${marker}`);
for(const marker of ['resolvedPaymentMappings=new Set()','m.type==="payment_account_reclassification"','if(!resolved)issues.push'])if(!functionsSource.includes(marker))fail(`Resolved payment-mapping audit marker missing: ${marker}`);
for(const node of ['financialApprovals','chartOfAccounts','cashCustody'])if(!rulesRaw.includes(`"${node}"`))fail(`Release 3D rules missing ${node}`);
if(!adminSource.includes("'createManagerApproval'")||!adminSource.includes('callables.createManagerApproval')||!adminSource.includes('inMemoryPersistence'))fail('Release 3D independent Firebase manager approval is missing');
if(!adminSource.includes('authz&&authz.isPrivileged&&current')||!adminSource.includes("['owner','superadmin','admin','manager'].indexOf(effectiveRole)>-1"))fail('Release 7G privileged Admin approval path is missing');
if(!adminSource.includes("a.managerApproval('refund'")||!adminSource.includes('refundPayments:refundPayments'))fail('Release 3D actual refund-tender approval flow is missing');
if(!adminSource.includes("financeCommand('cash_deposit'")||!adminSource.includes('auditFinancialControls'))fail('Release 3D custody deposit or controls audit UI is missing');
for(const marker of ['exports.manageOrderArchive = onCall','exports.reviewDiscrepancy = onCall','exports.managePettyVoucher = onCall','exports.archiveActivityLog = onCall'])if(!functionsSource.includes(marker))fail(`Release 3E server marker missing: ${marker}`);
for(const marker of ['cash_recovered_to_undeposited','recover_shift_shortage_to_undeposited','undeposited_subledger_mismatch','financialControlLinks/correctionMovements','shortage_recovery_${id}','source:"cash_shortage_recovery"','newFinancialMovement:false'])if(!functionsSource.includes(marker))fail(`Undeposited Collection recovery control missing: ${marker}`);
for(const marker of ["value:'cash_recovered'",'Return / acknowledgement reference','creates the matching cash-custody source automatically','Finish incomplete resolution','No linked Finance outcome was recorded.'])if(!adminSource.includes(marker))fail(`End-to-end recovered-cash workflow missing from Admin: ${marker}`);
for(const marker of ['Recovered cash requires a return','source:"cash_shortage_recovery"','record.details={destination,date:financeDate','reference,discrepancyId:id'])if(!functionsSource.includes(marker))fail(`End-to-end recovered-cash authority missing: ${marker}`);
if(adminSource.includes('Correct reviewed record'))fail('Reviewed discrepancies must show their outcome or a specific incomplete-resolution action, not a generic correction button');
if(!functionsSource.includes('REJECTED_ORDER_RETENTION_MS')||!functionsSource.includes('deletionAudit/orders/'))fail('Release 3E rejected-order retention control missing');
for(const marker of ["'manageOrderArchive'","'reviewDiscrepancy'","'managePettyVoucher'","'archiveActivityLog'"])if(!adminSource.includes(marker))fail(`Release 3E browser bridge missing: ${marker}`);
// 2 Nov 2026: a cache-busting query (?v=735) is part of the import URL, not of the module boundary,
const adminSourceSansVersion=adminSource.replace(/\?v=\d+/g,'');
for(const boundary of ['from"./firebase-client.mjs"','from"./realtime-hub.mjs"','from"./history-pager.mjs"','from"./manager-approval.mjs"','from"./portal-auth.mjs"','from"./admin-orders.mjs','from"./order-display.mjs"','from"./customer-registry.mjs"','from"./reservations.mjs"',"'./catalog-admin.mjs'",'from"./shared-ui.mjs"'])if(!adminSourceSansVersion.includes(boundary))fail(`Phase 4 explicit module boundary missing: ${boundary}`);
if((adminSource.match(/window\.renderAppCustomers=/g)||[]).length!==1)fail('Phase 4 customer registry must have one renderer owner');
if((adminSource.match(/function renderReservations\(\)/g)||[]).length!==1)fail('Phase 4B reservations must have one renderer owner');
if((adminSource.match(/function buildAvail\(\)/g)||[]).length!==1)fail('Phase 4B availability administration must have one renderer owner');
if((adminSource.match(/function renderChannelPricing\(\)/g)||[]).length!==1)fail('Phase 4B channel pricing must have one renderer owner');
if(!adminSource.includes("channelpricing:['pos','channelpricing']")||!adminSource.includes("channelpricing:'channel-pricing.js'"))fail('Phase 4B channel pricing is not independently lazy-loaded');
if(adminSource.includes('printOrder:printOrder')||!adminSource.includes('printOrder:function(id){if(window.printOrder)'))fail('Phase 4B login startup can be blocked by an eager receipt callback');
// 31 Dec 2026: Admin's hidden copy of the public website was removed; it must not come back with its customer session, tracker, menu or cart.
for(const publicPart of ['id="orderTracker"','id="menuGrid"','id="gallery"','id="appLoginOverlay"','maps.google.com','googletagmanager.com'])if(adminHtml.includes(publicPart))fail(`Admin carries the public website again: ${publicPart}`);
const phase4cCore=adminScripts.find(item=>item.name==='core.mjs');
if(phase4cCore&&(/function isAppMode\(\)|\bmyOrderIds\b|const statusConfig=/.test(phase4cCore.source)))fail('Phase 4C customer session or tracker state leaked back into admin core');
if(!adminSource.includes('const callableNames=')||!adminSource.includes('function createSubscriptionHub(database,ops)'))fail('Phase 4 service registry or subscription engine missing');
const adminCoreItem=adminScripts.find(item=>item.name==='core.mjs');
if(!adminCoreItem)fail('Phase 4C core module is missing from its guard');
else if(Buffer.byteLength(adminCoreItem.source,'utf8')>BUNDLE_BUDGETS['assets/js/admin/core.mjs'])console.warn('BUDGET WARNING: Phase 4C core module is past its review ceiling (gauge only; see tests/bundle-budgets.mjs)');
const firebaseImportOwners=adminScripts.filter(item=>item.source.includes('gstatic.com/firebasejs')).map(item=>item.name);
if(firebaseImportOwners.length!==1||firebaseImportOwners[0]!=='firebase-client.mjs')fail('Firebase SDK imports must be centralized in firebase-client.mjs');
for(const item of adminScripts){for(const match of item.source.matchAll(/from["']\.\/([^"']+)["']/g)){var importedFile=match[1].split('?')[0];if(!fs.existsSync(path.join(root,'assets','js','admin',importedFile)))fail(`${item.name} imports missing local module ${match[1]}`);}}
const visibleAdminBuild=(adminHtml.match(/<meta name="accaza-admin-build" content="(\d+)"\/>/)||[])[1];
if(!visibleAdminBuild||!adminHtml.includes(`assets/js/admin/core.mjs?v=${visibleAdminBuild}`)||!adminCoreItem.source.includes(`from"./overview-insights.mjs?v=${visibleAdminBuild}"`))fail('Admin Overview module graph is not tied to the visible Admin build');
if(!adminCoreItem.source.includes('mergeOverviewOrders(active,historyOrders,archived)'))fail('Overview does not preserve authoritative order-history precedence over active projections');
if(adminSource.includes("remove(ref(db,'archivedOrders/'")||adminSource.includes("a.update(a.ref(a.db,'discrepancies/'+id)"))fail('Release 3E retired browser authority remains');
if(!rulesRaw.includes('"archivedOrders":')||!rulesRaw.includes('"operationalAudit":')||!rulesRaw.includes('"deletionAudit":'))fail('Release 3E controlled archive/audit rules missing');
for(const marker of ['function archiveIngredient(id)','function restoreIngredient(id)','data-inv-archive','data-inv-restore','function ingsActive()','archivedAt:Date.now()','Take the balance to zero through Adjust stock first'])if(!adminSource.includes(marker))fail(`Stock-item archiving safeguard missing: ${marker}`);
if(!rulesRaw.includes("newData.exists() || !data.hasChild('ledgerVersion')"))fail('Ledger inventory items can still be deleted outright: the rules delete guard is missing');

const storageRules=fs.readFileSync(path.join(root,'storage.rules'),'utf8');
if(!storageRules.includes('allow read, write: if false'))fail('Storage is not locked to server-only access');
const firebaseConfig=JSON.parse(fs.readFileSync(path.join(root,'firebase.json'),'utf8'));
if(!firebaseConfig.storage||firebaseConfig.storage.rules!=='storage.rules')fail('Storage rules are not wired into Firebase deployment');
if(firebaseConfig.hosting)fail('Firebase Hosting must not be configured while production is published by GitHub Pages');

const pagesConfig=fs.readFileSync(path.join(root,'_config.yml'),'utf8');
for(const privatePath of ['functions','src/admin','src/customer','src/functions','src/html','src/books/app','ops','docs','database.rules.json','storage.rules','firebase.json','release-manifest.json']){
  if(!pagesConfig.includes(`- ${privatePath}`))fail(`GitHub Pages exclusion missing: ${privatePath}`);
}
// Finance Books loads a few files straight from src/books, so an exclusion must never hide a file a page asks for.
const pagesExcluded=pagesConfig.split(/\r?\n/).map(row=>(row.match(/^\s+-\s+"?([^"*]+)"?\s*$/)||[])[1]).filter(Boolean);
for(const page of ['index.html','admin.html','books.html','ai.html','sw.js'])for(const match of fs.readFileSync(path.join(root,page),'utf8').matchAll(/["'(]\/?((?:src|assets|docs|ops)\/[\w./-]+)/g))if(pagesExcluded.some(entry=>match[1]===entry||match[1].startsWith(entry+'/')))fail(`${page} loads ${match[1]}, which GitHub Pages does not publish`);
const deployWorkflow=fs.readFileSync(path.join(root,'.github','workflows','deploy-functions.yml'),'utf8');
if(!deployWorkflow.includes('branches: [main]'))fail('production Firebase deployment is not restricted to main');
const retireCustodyTriggerAt=deployWorkflow.indexOf('name: Retire obsolete custody projection trigger'), deployFunctionsAt=deployWorkflow.indexOf('name: Deploy Functions and rules');
const retireCustodyTriggerBlock=retireCustodyTriggerAt>=0&&deployFunctionsAt>retireCustodyTriggerAt?deployWorkflow.slice(retireCustodyTriggerAt,deployFunctionsAt):'';
if(!retireCustodyTriggerBlock.includes('firebase functions:list --project accaza-sartoga --json')||!retireCustodyTriggerBlock.includes('fn.id==="syncCashCustodyPageIndex"&&fn.region==="asia-southeast1"')||!retireCustodyTriggerBlock.includes('firebase functions:delete syncCashCustodyPageIndex --region asia-southeast1 --project accaza-sartoga --force --non-interactive')||retireCustodyTriggerBlock.includes('continue-on-error: true')||retireCustodyTriggerBlock.includes('set +e')||retireCustodyTriggerBlock.includes('|| true'))fail('the removed custody trigger must be retired idempotently by exact name and region before the normal deployment, and list/delete failures must stop the workflow');
const forcedDeployLines=deployWorkflow.split(/\r?\n/).filter(line=>line.includes('firebase deploy')&&line.includes('--force'));
const retryPolicyFunctions=['preservePostedOrderOnDelete','replicateArchivedOrderToFirestore','refreshHistoricalOrderAfterJournal','refreshHistoricalOrderAfterInventoryPlan','updateBooksMonthlyNet','updateCashBalanceSummary','updatePublicCatalogVersionOnCategories','updatePublicCatalogVersionOnMenuItems','updatePublicCatalogVersionOnOptionGroups','updatePublicCatalogVersionOnPackages','onShiftCloseAssurance','syncUndepositedLedgerPageIndex','syncPettyVoucherAttentionIndex','mirrorPosMovementToBooks','mirrorPosCogsToBooks','onArchivedOrderInventoryReversal','onOrderRejectionFinancial'];
// The acknowledgement step deploys the idempotent retry functions in small batches (PR #730/#732 hit
// the region Cloud Run CPU quota with a single --force pass), so this guard requires that the --force
// deploy targets the shared "$batch_list" built by splitting "$only", and that "$only" is exactly the
// idempotent retry functions: a retry must never widen the scope of --force.
const forcedScopes=[...new Set(forcedDeployLines.map(line=>(line.match(/--only\s+([^\s]+)/)||[])[1]||''))].join('|');
const onlyAssignment=(deployWorkflow.match(/^\s*only="([^"]+)"/m)||[])[1]||'';
const expectedForcedTargets=retryPolicyFunctions.map(name=>`functions:${name}`).sort();
if(!forcedDeployLines.length||forcedScopes!=='"$batch_list"'||JSON.stringify(onlyAssignment.split(',').sort())!==JSON.stringify(expectedForcedTargets))fail('retry-policy acknowledgement must deploy with --force scoped to the exact idempotent retry functions batched from the shared "$only" list');
const fullDeployLines=deployWorkflow.split(/\r?\n/).filter(line=>line.includes('firebase deploy')&&line.includes('--only functions,database,firestore,storage'));
if(!fullDeployLines.length||fullDeployLines.some(line=>line.includes('--force')))fail('full production Firebase deployment must never use --force');
for(const name of retryPolicyFunctions)if(!functionsSource.includes(`exports.${name} = `)&&!functionsSource.includes(`exports.${name}=`))fail(`retry-policy deployment target is not exported: ${name}`);
// The region Cloud Run CPU quota is per project per region and was exhausted repeatedly while
// freshly created revisions health-checked (PR #730/#732, #739 attempt 1, runs 411/412). A small
// batch with a pause between bursts, plus a low instance ceiling on the catalog-version triggers
// that failed every time, keeps a production deploy reproducible instead of needing a manual re-run.
const batchSize=(deployWorkflow.match(/^\s*batch_size=(\d+)\s*$/m)||[])[1];
if(!batchSize||Number(batchSize)>8)fail(`the retry acknowledgement must deploy in small batches (batch_size is ${batchSize||'missing'}); a wide burst over the region Cloud Run CPU quota fails the run and skips the production deploy`);
const batchPause=(deployWorkflow.match(/^\s*batch_pause=(\d+)\s*$/m)||[])[1];
if(!batchPause||Number(batchPause)<5)fail('each acknowledgement batch must pause before the next burst so revisions finish health-checking');
if(!/deploy_batch\(\)\s*\{[\s\S]*?sleep "\$batch_pause"/.test(deployWorkflow))fail('the batch pause must actually be used between batches');
for(const name of ['updatePublicCatalogVersionOnCategories','updatePublicCatalogVersionOnMenuItems','updatePublicCatalogVersionOnOptionGroups','updatePublicCatalogVersionOnPackages'])if(!new RegExp(`exports\\.${name}\\s*=\\s*onValueWritten\\(\\{[^}]*maxInstances`).test(functionsSource))fail(`${name} must cap maxInstances so a catalog edit cannot demand a burst of instances against the shared region quota`);
for(const marker of ['exports.backupDatabaseDaily = onSchedule(','exports.runDatabaseBackupNow = onCall(']){
  const backupDeclaration=section(functionsSource,marker,');');
  /* AP 13 Oct 2026: the backup assembles the whole snapshot in memory, and the database outgrew 512 MiB --
     the container was killed with 517 MiB and 555 MiB used, so the manual backup returned "internal" and
     the callable could not be run at all. Both backup declarations now run with 1 GiB. The safeguard this
     asserts is a FLOOR, not the old literal, so memory may be raised again without weakening the check. */
  const backupMemory=(backupDeclaration.match(/memory:\s*"(\d+)(MiB|GiB)"/)||[]);
  const backupMiB=backupMemory.length?Number(backupMemory[1])*(backupMemory[2]==='GiB'?1024:1):0;
  if(!(backupMiB>=512))fail(`database backup memory safeguard missing: ${marker}`);
}
if(!deployWorkflow.includes('concurrency:')||!deployWorkflow.includes('environment: production'))fail('production Firebase deployment safeguards are incomplete');
if(/actions\/(?:checkout|setup-node|setup-java)@v4/.test(deployWorkflow))fail('Firebase deployment workflow still uses deprecated Node 20-based actions');
const qualityWorkflow=fs.readFileSync(path.join(root,'.github','workflows','quality-gate.yml'),'utf8');
if(/actions\/(?:checkout|setup-node|setup-java)@v4/.test(qualityWorkflow))fail('quality workflow still uses deprecated Node 20-based actions');
// 24 Dec 2026: the quality gate moved to Java 25 but the deployment stayed on 21, so PR #951 merged and Functions never deployed.
const javaOf=(text)=>(text.match(/java-version:\s*"(\d+)"/)||[])[1];if(!javaOf(deployWorkflow)||javaOf(deployWorkflow)!==javaOf(qualityWorkflow))fail('the deployment and quality workflows must use the same Java version');
if(adminHtml.includes("document.querySelector('.admin-tab:nth-child(3)')"))fail('reservation navigation still depends on fragile DOM position');
if(!adminHtml.includes("openAdminWorkspaceTab('reservations')"))fail('reservation banner is not routed through the named workspace navigator');

const swSource=fs.readFileSync(path.join(root,'sw.js'),'utf8');
const assetMatch=swSource.match(/const ASSETS=(\[[^;]+\])/);
if(!assetMatch)fail('service-worker precache manifest missing');
const precache=vm.runInNewContext(assetMatch[1]);
const adminAssetMatch=swSource.match(/const ADMIN_ASSETS=(\[[^;]+\])/);
if(!adminAssetMatch)fail('admin service-worker precache manifest missing');
const adminPrecache=vm.runInNewContext(adminAssetMatch[1]);
for(const url of precache.concat(adminPrecache)){
  if(url==='/')continue;
  const local=path.join(root,String(url).split('?')[0].replace(/^\//,''));
  if(!fs.existsSync(local))fail(`service-worker precache file does not exist: ${url}`);
}
for(const manifestName of ['manifest.json','manifest-admin.json','manifest-rewards.json']){
  const manifest=JSON.parse(fs.readFileSync(path.join(root,manifestName),'utf8'));
  if(!manifest.id||!manifest.start_url||manifest.display!=='standalone')fail(`Phase 5A invalid PWA manifest: ${manifestName}`);
  if(!Array.isArray(manifest.icons)||!manifest.icons.some(icon=>icon.sizes==='192x192')||!manifest.icons.some(icon=>icon.sizes==='512x512'))fail(`Phase 5A required PWA icons missing: ${manifestName}`);
  for(const icon of manifest.icons){if(!fs.existsSync(path.join(root,icon.src.replace(/^\//,''))))fail(`Phase 5A manifest icon file missing: ${icon.src}`);}
}
const pwaRegister=fs.readFileSync(path.join(root,'assets','js','pwa-register.js'),'utf8');
if(!adminHtml.includes('/manifest-admin.json')||!customerHtml.includes('/manifest.json'))fail('Phase 5A customer/admin manifests are not separated');
if(!adminHtml.includes('assets/js/pwa-register.js')||!customerHtml.includes('assets/js/pwa-register.js'))fail('Phase 5A service worker is not registered by both entry pages');
if(!pwaRegister.includes("serviceWorker.register('/sw.js'"))fail('Phase 5A shared service-worker registration missing');
if(!pwaRegister.includes('if(isAdmin())')||!pwaRegister.includes("type:'ACCAZA_PRECACHE_ADMIN'")||!pwaRegister.includes("addEventListener('controllerchange',warmAdminShell)"))fail('Admin offline shell must be requested only from Admin and survive worker upgrades');
const booksRelease=JSON.parse(fs.readFileSync(path.join(root,'release-manifest.json'),'utf8')).builds.books;
for(const adminOnlyAsset of ['/admin.html','/books.html','/assets/js/admin/core.mjs','/assets/js/books/app.js',`/assets/js/books/subledgers.js?v=${booksRelease}`,`/assets/js/books/controlled-transactions.js?v=${booksRelease}`])if(precache.includes(adminOnlyAsset)||!adminPrecache.includes(adminOnlyAsset))fail(`Back-office asset must be excluded from customer install and retained in Admin cache: ${adminOnlyAsset}`);
if(precache.includes('/favicon_512x512.png')||precache.includes('/')||precache.includes('/assets/img/payment/gcash-qr.jpg')||precache.includes('/assets/img/payment/bdo-qr.jpg'))fail('Customer install must not eagerly download oversized, duplicate, or on-demand assets');
if(fs.readFileSync(path.join(root,'assets','js','customer','navigation.js'),'utf8').includes('serviceWorker.register'))fail('Phase 5A duplicate customer service-worker registration remains');
if((pwaRegister.match(/beforeinstallprompt/g)||[]).length!==1||!pwaRegister.includes('window.accazaInstallApp=function'))fail('Phase 5C shared install controller missing or duplicated');
if(!adminHtml.includes('data-accaza-install')||!adminHtml.includes('Install Accaza POS App'))fail('Phase 5C visible POS install controls missing');
if(fs.readFileSync(path.join(root,'assets','js','customer','navigation.js'),'utf8').includes('beforeinstallprompt'))fail('Phase 5C legacy customer install owner remains');
if(!pwaRegister.includes("window.addEventListener('appinstalled'")||!pwaRegister.includes("new CustomEvent('accaza:update-ready')"))fail('Phase 5C install completion or update-ready UX missing');
for(const shellAsset of ['/admin.html','/assets/js/admin/core.mjs','/assets/js/admin/pos.js','/assets/js/admin/register.js'])if(!adminPrecache.includes(shellAsset))fail(`Phase 5A POS shell asset missing from Admin cache: ${shellAsset}`);
if(!swSource.includes("url.pathname.indexOf('/admin')===0?'/admin.html':'/index.html'"))fail('Phase 5A navigation fallback can redirect admin/POS to the customer shell');
if(!swSource.includes("new Response('Offline asset unavailable',{status:503"))fail('Phase 5A missing offline asset failure response');
Object.assign(context,{functionsSource,booksBridgeSource,adminCoreItem,precache:precache.concat(adminPrecache),customerPrecache:precache,adminPrecache,swSource});
}
