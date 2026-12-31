import fs from 'node:fs';
import path from 'node:path';

const root=process.cwd();
const bundles=[
  {source:'src/admin/pos',target:'assets/js/admin/pos.js'},
  {source:'src/admin/register',target:'assets/js/admin/register.js',exclude:['02-event-manager.js','72-tax-compliance.js']},
  {source:'src/admin/register',target:'assets/js/admin/register-tax.js',include:['72-tax-compliance.js']},
  {source:'src/admin/register',target:'assets/js/admin/register-events.js',include:['02-event-manager.js']},
  {source:'src/admin/rewards',target:'assets/js/admin/rewards.js'},
  {source:'src/admin/analytics',target:'assets/js/admin/analytics.js'},
  {source:'src/admin/finance',target:'assets/js/admin/finance.js'},
  {source:'src/customer/core',target:'assets/js/customer/core.mjs'},
  {source:'src/books/app',target:'assets/js/books/app.js',exclude:['40-subledgers.js','50-controlled-transactions.js','55-payable-batch.js']},
  {source:'src/books/app',target:'assets/js/books/subledgers.js',include:['40-subledgers.js','55-payable-batch.js']},
  {source:'src/books/app',target:'assets/js/books/controlled-transactions.js',include:['50-controlled-transactions.js']},
  {source:'src/functions',target:'functions/index.js'}
];

for(const bundle of bundles){
  const sourceDir=path.join(root,bundle.source);
  const files=fs.readdirSync(sourceDir).filter(name=>/\.m?js$/.test(name)&&(!bundle.include||bundle.include.includes(name))&&(!bundle.exclude||!bundle.exclude.includes(name))).sort();
  const expected=files.map(name=>fs.readFileSync(path.join(sourceDir,name),'utf8')).join('');
  const actual=fs.readFileSync(path.join(root,bundle.target),'utf8');
  if(actual!==expected)throw new Error(`${bundle.target} has drifted from ${bundle.source}. Run npm run build:runtime.`);
}
console.log('PASS: POS, Admin operations, Rewards admin, customer core, Finance Books core and deferred subledger/transaction bundles, and Functions runtime bundles exactly match their ordered source sections.');

const retiredLargeSections=[
  'src/admin/pos/11-inventory-skus.js',
  'src/admin/pos/50-register-checkout.js',
  'src/functions/42-financial-commands.js',
  'src/functions/43-purchases-platform.js'
];
for(const file of retiredLargeSections)if(fs.existsSync(path.join(root,file)))throw new Error(`Retired large source section returned: ${file}`);
for(const folder of ['src/admin/pos','src/functions'])for(const name of fs.readdirSync(path.join(root,folder)).filter(name=>/\.m?js$/.test(name))){
  const bytes=fs.statSync(path.join(root,folder,name)).size;
  if(bytes>70000)throw new Error(`Financially sensitive source section exceeds the 70 KB Phase 9 ceiling: ${folder}/${name}. Split it at a function boundary into a new section that sorts right after it; the built bundle stays byte-identical.`);
  // Early warning (Sep 2026): above 95% of the ceiling, split before the next feature blocks a release.
  if(bytes>66500){const message=`${folder}/${name} is ${bytes} bytes, ${(bytes/700).toFixed(1)}% of the 70 KB section ceiling. Split it at a function boundary before the next feature.`;console.warn('SECTION SIZE WARNING: '+message);if(process.env.GITHUB_ACTIONS)console.log(`::warning file=${folder}/${name}::${message}`);}
}
console.log('PASS: retired checkout/inventory/financial monoliths remain decomposed and no guarded source section exceeds 70 KB.');

const expectedFunctionExports=[
  'notifyOnComplete','notifyStaffOnOrder','notifyStaffOnReservation','notifyOnContactMessage','mirrorPosMovementToBooks','mirrorPosCogsToBooks','ensureBooksJournal','syncRegisterCashFloat','manageCashAccount','indexPlatformOrderRef','manageAccountingPeriod','manageStaffMessage','recordClientTelemetry','getOperationalExceptions','repairOrderInventoryMarker','updateOrderStatus','acceptOnlineOrder','createManagerApproval','consumeManagerApproval','manageOrderArchive','reviewDiscrepancy','reopenDiscrepancy','managePettyVoucher','retireRevolvingFund','getUndepositedControlSnapshot','repairClosedShiftTurnover','reconcileUndepositedCustody','legacyOwnerCapitalReset','runFinancialClose','reopenFinancialCloseOnMovement','reopenFinancialCloseOnOrderChange','repairReversedPayoutDeposit','setUndepositedOpeningBalance','repairPettyVoucherFinancial','repairReversalAccountingDate','archiveActivityLog','syncOfflinePosSale','createOnlineOrder','getPaymentProof','confirmOrderReceived','ensureActiveOrders','syncActiveOrderProjection','onPosActiveShiftWritten','validateRecipeDefinition','saveSharedChoiceIngredients','onOrderFinancialPosting','preservePostedOrderOnDelete','onShiftPayInsFinancial','onShiftPayOutsFinancial','onShiftOpenFinancial','ensureShiftReference','onShiftCloseFinancial','repairPettyExpenseClassifications','onPettyVoucherFinancial','onPettyReplenishmentFinancial','manageFixedAsset','postFinancialCommand','reconcilePurchasePayable','managePurchaseCorrection','correctPlatformPresettlement','settlePlatformPayout','reversePlatformPayout','setPlatformPayoutDate','processOrderAdjustment','recordPlatformCatchup','ensureFinancialLedger','manageBooksAccount','manageChartAccount','autoRepairFinanceDateOnCashLedgerCreate','repairFinanceDates','auditFinancialControls','apIntegrityBaseline','postInventoryMovements','ensureInventoryLedger','onOrderFinalize','onOrderInventoryReversal','pruneEphemeralNodes','autoCompleteReadyOnlineOrders','backupDatabaseDaily','runDatabaseBackupNow','evaluateProductionHealth','replicateArchivedOrderToFirestore','readHistoricalOrders','readHistoricalSalesRollup','refreshHistoricalOrderAfterJournal','refreshHistoricalOrderAfterInventoryPlan','manageHistoricalOrderArchive'
];
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageStaffMessage')+1,0,'manageIncident');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('notifyOnContactMessage')+1,0,'updateBooksMonthlyNet');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('apIntegrityBaseline')+1,0,'backfillPurchaseDocumentNumbers');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageAccountingPeriod'),0,'manageSupplier');
// 3 Nov 2026: refund-due rejections post to 2030 (onOrderRejectionFinancial, after processOrderAdjustment).
expectedFunctionExports.splice(expectedFunctionExports.indexOf('processOrderAdjustment')+1,0,'onOrderRejectionFinancial');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageOrderArchive'),0,'managePosStaffIdentity','openLinkedPosShift');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('autoCompleteReadyOnlineOrders')+1,0,'sweepOrderArchive');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('openLinkedPosShift')+1,0,'managePosEvent','managePortalAccount');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('getOperationalExceptions')+1,0,'getProductionCertification');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('getProductionCertification')+1,0,'getProductionValidation');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('syncOfflinePosSale'),0,'getCurrentCashBalances','updateCashBalanceSummary','updatePublicCatalogVersionOnCategories','updatePublicCatalogVersionOnMenuItems','updatePublicCatalogVersionOnOptionGroups','updatePublicCatalogVersionOnPackages');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('syncOfflinePosSale'),0,'reportPosDeviceHealth','verifyShiftCloseReadiness','onShiftCloseAssurance','manageShiftHandover');
// Sep 2026 shift crew: crew membership and management recovery of refused POS sales.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageShiftHandover')+1,0,'managePosShiftCrew','managePosSaleRecovery');
// 24 Sep 2026: every close ends with a Z report; pending handovers are resolved by the server.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('managePosShiftCrew'),0,'resolvePendingShiftHandovers','onShiftEndResolveEarlierHandovers');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('syncOfflinePosSale')+1,0,'getSupplierAdvanceDetails');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('createOnlineOrder'),0,'createQrOrderTicket','manageQrOrderTicket');
// 29 Sep 2026: Loyalty Program (Red/Yellow Stamps) Phase 1 backend foundation —
// signup/OTP, badge scan, earning-rules engine, redemption claims, admin CRUD/reports.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('managePosSaleRecovery')+1,0,'startLoyaltySignup','completeLoyaltySignup','scanLoyaltyBadge','getLoyaltyMemberCard','lookupLoyaltyMemberByPhone','claimLoyaltyReward','finalizeLoyaltyRedemption','releaseLoyaltyClaim','startLoyaltyRedeemOtp','manageLoyaltyEarningRule','manageLoyaltyRewardCatalog','manageLoyaltyMemberStatus','getLoyaltyReports');
// 30 Sep 2026: customer account <-> membership link (device -> durable membership) + own-card read.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('lookupLoyaltyMemberByPhone')+1,0,'getMyLoyaltyCard','linkLoyaltyByBadge','startLoyaltyLinkOtp','confirmLoyaltyLinkOtp','unlinkLoyaltyFromDevice');
// 30 Sep 2026: stamp currencies are configurable (label/colour/daily cap), so the two
// seeded stamps are config rather than code. Add/relabel/recolour/enable/disable only --
// never delete or rename, because a code names the field holding real member balances.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageLoyaltyRewardCatalog')+1,0,'manageLoyaltyCurrency');
// 30 Sep 2026: loyalty member management — support search (exact phone via the private
// hash index, or member id; single-record reads only), badge recovery for a member who
// lost their device (OTP to their own number + secret rotation), and one-way anonymize
// (PII stripped, ledger/balances kept for accounting).
expectedFunctionExports.splice(expectedFunctionExports.indexOf('getLoyaltyReports')+1,0,'searchLoyaltyMembers','startLoyaltyBadgeRecovery','confirmLoyaltyBadgeRecovery','manageLoyaltyMemberAnonymize');
// Oct 2026: Dragon Brew Quest reads customer state through callables, advances only
// from completed POS orders, and keeps campaign editing behind loyaltyAdmin.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageLoyaltyMemberAnonymize')+1,0,'getDragonQuest','enrollDragonQuest','manageDragonQuest');
// Sep 2026: owner emergency sign-out of every portal session.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('onShiftCloseAssurance'),0,'signOutAllPortalSessions');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('getUndepositedControlSnapshot')+1,0,'syncUndepositedLedgerPageIndex','syncPettyVoucherAttentionIndex','getUndepositedPage');
// 17 Oct 2026: the Sep 2026 incremental-backup marker triggers and the pre-launch loyalty order
// triggers (onOrderLoyaltyEarning, onOrderDragonQuestProgress) are retired; see src/functions/60-maintenance.js.
// 24 Sep 2026: sales without a usable recipe are flagged and costed later by a manager.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('recordPlatformCatchup')+1,0,'manageUncostedSales');
// 29 Sep 2026: serving queue — served / not collected / close-of-shift review.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageUncostedSales')+1,0,'manageOrderService');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('manageOrderService')+1,0,'getSourceJournal');
// Homemade pastry batch cards (admin 683): three new callables in src/functions/50a-baking.js, which
// sorts after 50-inventory.js and before the 51-* sections. All three are portal-gated and
// server-authoritative for inventory value; production movements are server-only.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('onOrderInventoryReversal')+1,0,'checkBakingMapping','postBatchCard','reverseBatchCard');
// 31 Dec 2026: purchases and internal usage saved whole by the server (src/functions/50aa-stock-entries.js).
expectedFunctionExports.splice(expectedFunctionExports.indexOf('reverseBatchCard')+1,0,'savePurchase','saveInternalUsage');
// 28 Sep 2026: manager repair for Z-declared tips that pre-date the automatic close posting.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('repairClosedShiftTurnover')+1,0,'repairShiftDeclaredTips');
expectedFunctionExports.push('askAccazaAI');
expectedFunctionExports.push('manageAccazaAiKnowledge');
expectedFunctionExports.push('manageAccazaAiIssue');
// Sep 2026: separate installable Accaza AI app (general chat only, no cap) — independent
// callable, admin's askAccazaAI/manageAccazaAiKnowledge/manageAccazaAiIssue untouched.
// Sep 2026: management business profile + campaign log (own Firestore collections only).
expectedFunctionExports.push('manageAccazaAiBusiness');
expectedFunctionExports.push('askAccazaAIStandalone');
// 25 Sep 2026: evidence-based closing of background-task dead letters from System Health.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('getOperationalExceptions')+1,0,'resolveBackgroundFailure');
expectedFunctionExports.splice(expectedFunctionExports.indexOf('evaluateProductionHealth')+1,0,'scanOperationalHealthDaily');
// 30 Dec 2026: daily check of Firebase's own backup file, with our full backup as its fallback.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('runDatabaseBackupNow')+1,0,'verifyFirebaseBackupDaily');
// Oct 2026: BIR tax compliance Phase 1 — owner-only VAT / percentage tax regime with the
// server-side BIR requirement checklist gate and effective-date wall (completed sales never recomputed).
expectedFunctionExports.splice(expectedFunctionExports.indexOf('managePortalAccount')+1,0,'setTaxSettings');
// Oct 2026: BIR quarterly returns — 2550Q/2551Q prepared from close summaries and the
// annual accountant export (1701/1702), gated on reconciled closes.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('setTaxSettings')+1,0,'prepareQuarterlyTaxReturn');
// Oct 2026: Settings restructure — Company Information tab with the owner-only setCompanyInfo
// callable; TIN/branch/structure single-homed in /companyInfo and stamped into taxSettings at activation.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('prepareQuarterlyTaxReturn')+1,0,'setCompanyInfo');
// Oct 2026: a void re-dated to its sale date can return stock for an archived order, so the
// inventory reversal has a second trigger on /archivedOrders (same handler, same idempotency).
expectedFunctionExports.splice(expectedFunctionExports.indexOf('onOrderInventoryReversal')+1,0,'onArchivedOrderInventoryReversal');
// Read-only audit registers: menu price history and cancelled invoice numbers (5 Nov 2026).
expectedFunctionExports.splice(expectedFunctionExports.indexOf('updatePublicCatalogVersionOnPackages')+1,0,'getAuditRegisters');
const functionsSource=fs.readFileSync(path.join(root,'functions/index.js'),'utf8');
if(!functionsSource.includes('"x-goog-api-key":key')||functionsSource.includes('generateContent?key='))throw new Error('Accaza AI must authenticate Gemini requests with the current x-goog-api-key header, not a URL query key.');
if(!functionsSource.includes('const ACCAZA_AI_QUERY_ROLES = ["owner","superadmin","admin","manager","cashier"]')||!functionsSource.includes('ACCAZA_AI_QUERY_ROLES.includes(actor.role)'))throw new Error('Accaza AI must authorize cashiers through the server-side query-role allowlist.');
if(functionsSource.includes('tools:[{google_search:{}}]')||!functionsSource.includes('const ACCAZA_AI_GENERAL_CHAT_INSTRUCTION=')||/ACCAZA_AI_GENERAL_CHAT_INSTRUCTION="[^"]*Accaza/.test(functionsSource)||!functionsSource.includes('accazaAiProseAnswer(')||!functionsSource.includes('Web chat never receives Accaza data')||!functionsSource.includes('accazaAiWebQuestionBlocked(question)'))throw new Error('Accaza AI general chat must avoid billable search grounding and keep Accaza business questions out of public requests.');
if(!functionsSource.includes('const ACCAZA_AI_RELEASE_VERSION = "2.2"')||!functionsSource.includes('releaseVersion:ACCAZA_AI_RELEASE_VERSION')||!functionsSource.includes('ACCAZA_AI_QWEN_URL')||!functionsSource.includes('QWEN_API_KEY')||functionsSource.includes('OLLAMA_ACCESS_CLIENT_SECRET')||functionsSource.includes('https://ollama.accazacoffee.com/api/chat')||!functionsSource.includes('accazaAiWithFallback'))throw new Error('Accaza AI must expose its release, retain direct Qwen, and remove the local Ollama fallback.');
// Sep 2026: staff Accaza AI has no message cap; general chat replies never name Accaza and
// the admin General chat view carries no Accaza helper text; Enter sends like Ask.
if(/claimAccazaAiAllowance|ACCAZA_AI_HOURLY_LIMIT|ACCAZA_AI_DAILY_LIMIT/.test(functionsSource))throw new Error('Accaza AI must not cap authorized staff messages.');
{const aiClient=fs.readFileSync(path.join(root,'assets/js/admin/accaza-ai.js'),'utf8');if(aiClient.includes('General Gemini chat')||aiClient.includes('General chat is ready')||!aiClient.includes("hint.style.display=isWeb?'none':''")||!aiClient.includes('accazaAiMessagesWeb')||!/ev\.key==='Enter'&&!ev\.shiftKey/.test(aiClient)||aiClient.includes('hourRemaining'))throw new Error('Admin Accaza AI General chat must stay free of Accaza helper text, keep its own conversation, send on Enter, and show no message allowance.');}
// Oct 2026: owner/superadmin may choose one provider per admin chat; Auto remains default.
{const aiClient=fs.readFileSync(path.join(root,'assets/js/admin/accaza-ai.js'),'utf8');if(!aiClient.includes("PROVIDER='auto'")||!aiClient.includes("provider:PROVIDER")||!aiClient.includes("['qwen','Qwen (Cloud)']")||/OrcaRouter|DeepSeek|'jev'|Ashna/.test(aiClient)||!aiClient.includes("width:min(760px,100vw)"))throw new Error('Admin Accaza AI must default model selection to Auto, include direct Qwen, offer no retired providers, and keep the wider responsive chat workspace.');}
if(!functionsSource.includes('function accazaAiSelectedProviders(')||!functionsSource.includes('Manual AI model selection is available to owner and superadmin accounts only.')||!functionsSource.includes('requestedProvider'))throw new Error('Accaza AI manual provider selection must remain request-scoped and server-authorized.');
// Sep 2026 fallback reliability: every provider call is individually timed and any timeout,
// network error or empty answer moves on to the next provider.
// 6 Oct 2026: DeepSeek, Jev/OpenRouter, Ashna and OrcaRouter were removed (dead keys or plans).
{const aiFallback=functionsSource.slice(functionsSource.indexOf('async function accazaAiFetchJson('));
if(!functionsSource.includes('controller.abort()')||(functionsSource.match(/await accazaAiFetchJson\(/g)||[]).length<4||/await fetch\("https:\/\/(api\.deepseek|api\.ashna)/.test(functionsSource)||functionsSource.includes('ollama.accazacoffee.com')||/await fetch\(`https:\/\/generativelanguage/.test(functionsSource))throw new Error('Every Accaza AI provider call must go through the timed accazaAiFetchJson wrapper.');
if(!functionsSource.includes('throw accazaAiProviderFailure("The provider returned an empty answer.")'))throw new Error('An empty AI answer must fall through to the next provider.');
if(!/exports\.askAccazaAI=onCall\(\{[^}]*timeoutSeconds:120[^}]*secrets:\[GEMINI_API_KEY,CLOUDFLARE_AI_TOKEN,CLOUDFLARE_ACCOUNT_ID,GROQ_API_KEY,QWEN_API_KEY,OPENROUTER_API_KEY,ACCAZA_AI_HISTORY_KEY\]\}/.test(functionsSource)||!/exports\.askAccazaAIStandalone=onCall\(\{[^}]*timeoutSeconds:120[^}]*secrets:\[GEMINI_API_KEY,CLOUDFLARE_AI_TOKEN,CLOUDFLARE_ACCOUNT_ID,GROQ_API_KEY,QWEN_API_KEY,OPENROUTER_API_KEY\]\}/.test(functionsSource))throw new Error('Both Accaza AI callables need the 120 s limit and their required provider and history secrets.');
// 31 Oct 2026: Danilo brought OpenRouter back (free models, last backup); Jev stays removed.
if(/DEEPSEEK_API_KEY|ASHNA_API_KEY|ORCAROUTER_API_KEY|api\.deepseek\.com|api\.ashna\.ai|api\.orcarouter\.ai|askJev/.test(functionsSource))throw new Error('The removed AI providers (DeepSeek, Jev, Ashna, OrcaRouter) must not return without a decision.');
const analysis=functionsSource.slice(functionsSource.indexOf('function accazaAiAnalysisProviders('),functionsSource.indexOf('function accazaAiGeneralChatProviders('));
const general=functionsSource.slice(functionsSource.indexOf('function accazaAiGeneralChatProviders('),functionsSource.indexOf('async function accazaAiRecordProviderHealth('));
// Groq is a bounded fact-pack fallback in analysis, never a record-tool provider.
for(const [label,list,expected,text] of [['analysis',analysis,'gemini>cloudflare>groq>qwen>openrouter','Gemini > Cloudflare > Groq > Qwen Cloud > OpenRouter'],['general chat',general,'gemini>groq>cloudflare>qwen>openrouter','Gemini > Groq > Cloudflare > Qwen Cloud > OpenRouter']]){const order=[...list.matchAll(/\{name:"([a-z]+)"/g)].map(m=>m[1]).join('>');if(order!==expected)throw new Error(`Accaza AI ${label} provider order must be ${text} (got ${order}).`);}
if(!functionsSource.slice(functionsSource.indexOf('function accazaAiAnalysisProviders('),functionsSource.indexOf('function accazaAiGeneralChatProviders(')).includes('askGroqAccazaAi')||/askOpenAiCompatibleAccazaAgent\("Groq"/.test(fs.readFileSync(path.join(root,'src/functions/62a-accaza-ai-records.js'),'utf8')))throw new Error('Groq analysis must stay fact-pack-only and out of record-tool code.');
{const agentList=functionsSource.slice(functionsSource.indexOf('function accazaAiAgentProviders('));const agentOrder=[...agentList.slice(0,agentList.indexOf('];}')).matchAll(/\{name:"([a-z]+)"/g)].map(m=>m[1]).join('>');if(agentOrder!=='gemini>cloudflare>groq>qwen>openrouter')throw new Error(`Accaza AI record-reading provider order must be Gemini > Cloudflare > Groq > Qwen Cloud > OpenRouter (got ${agentOrder}).`);
// 31 Oct 2026: Cerebras was removed (prepaid credit ran out); Cloudflare Workers AI took its slot.
if(/CEREBRAS_API_KEY|api\.cerebras\.ai|accazaAiCerebras/.test(functionsSource))throw new Error('Cerebras was removed from Accaza AI; it must not return without a decision.');}
if(!aiFallback.includes('accazaAiProviderHealth'))throw new Error('Backup answers and total failures must be recorded for the Exception Center.');}
// Sep 2026 record-reading AI: tools are read-only, capped and management-only.
{const tools=fs.readFileSync(path.join(root,'src/functions/62a-accaza-ai-records.js'),'utf8');
if(/\.(set|update|remove|transaction|setWithPriority|setPriority)\(/.test(tools)||/\.ref\([^)]*\)\.push\(/.test(tools))throw new Error('Accaza AI record tools must be read-only (get() only).');
if(!tools.includes('const ACCAZA_AI_TOOL_ROLES = ["owner","superadmin","admin","manager"]')||!functionsSource.includes('ACCAZA_AI_TOOL_ROLES.includes(actor.role)?accazaAiToolContext(db):null'))throw new Error('Record tools must stay limited to management roles.');
const reads=[...tools.matchAll(/db\.ref\([^)]*\)((?:\.[a-zA-Z]+\([^)]*\))*)\.get\(\)/g)];if(!reads.length||reads.some(m=>!/limitTo(First|Last)\(/.test(m[1])&&!/\$\{/.test(m[0])&&!/booksChart|posStaff/.test(m[0])))throw new Error('Every collection read in the Accaza AI record tools must be bounded by limitToFirst/limitToLast.');
if(!tools.includes('ACCAZA_AI_TOOL_RECORD_BUDGET')||!tools.includes('ACCAZA_AI_TOOL_SKIP_KEY'))throw new Error('Record tools need the per-question record budget and the sensitive-field filter.');}
// Sep 2026 analytics tools: read the existing reporting rollup; the only write allowed is the
// AI's own Firestore read-allowance counter. No Realtime Database writes, no POS/admin paths.
{const analytics=fs.readFileSync(path.join(root,'src/functions/62b-accaza-ai-analytics.js'),'utf8');
if(/\.ref\([^)]*\)\.(set|update|push|remove|transaction)\(/.test(analytics)||/\.(update|delete|add|batch|bulkWriter|create)\(/.test(analytics))throw new Error('Accaza AI analytics must not write to the database or delete anything.');
const firestoreWrites=analytics.match(/transaction\.set\(/g)||[];if(firestoreWrites.length!==1||!analytics.includes('collection("aiAnalyticsUsage")'))throw new Error('The only write in Accaza AI analytics is the aiAnalyticsUsage read-allowance counter.');
if(!analytics.includes('ACCAZA_AI_FIRESTORE_DAILY_READ_CAP')||!analytics.includes('.limit(ACCAZA_AI_PAIRS_MAX_ORDERS)'))throw new Error('Accaza AI analytics needs its daily Firestore read cap and bounded order query.');}
// Business profile / campaign log: writes only its own Firestore collections, never deletes,
// never writes the Realtime Database, and is management-only.
{const business=fs.readFileSync(path.join(root,'src/functions/62c-accaza-ai-business.js'),'utf8');
if(/\.ref\([^)]*\)\.(set|update|push|remove|transaction)\(/.test(business)||/\.(delete|update|add|batch|bulkWriter|create)\(/.test(business))throw new Error('The Accaza AI campaign log must not write the Realtime Database or delete anything.');
const writes=[...business.matchAll(/(firestore\.collection\("([a-zA-Z]+)"\)\.doc\([^)]*\)\.set\(|transaction\.set\(ref)/g)];if(!writes.length||writes.some(m=>m[2]&&m[2]!=='aiBusiness'))throw new Error('The Accaza AI campaign log may only write aiBusiness/aiCampaigns.');
if(!/firestore\.collection\("aiCampaigns"\)\.doc\(/.test(business)||!business.includes('if(!ACCAZA_AI_TOOL_ROLES.includes(actor.role))throw new HttpsError("permission-denied"'))throw new Error('The campaign log must stay management-only and use the aiCampaigns collection.');}
expectedFunctionExports.splice(expectedFunctionExports.indexOf('setTaxSettings'),0,'manageHrWorkspace','recordHrAttendance');
const actualFunctionExports=[...functionsSource.matchAll(/^exports\.([A-Za-z0-9_]+)\s*=/gm)].map(match=>match[1]);
// 24 Dec 2026: bank reconciliation. A user-called function only (no trigger or schedule); it reads the ledger and writes
// its own four server-only nodes. Removing it leaves every posting path untouched.
expectedFunctionExports.splice(expectedFunctionExports.indexOf('backfillPurchaseDocumentNumbers')+1,0,'manageBankReconciliation');
if(JSON.stringify(actualFunctionExports)!==JSON.stringify(expectedFunctionExports))throw new Error('The public Firebase Functions export contract changed. Review deployment, trigger, callable, and removal consequences explicitly.');
if(new Set(actualFunctionExports).size!==actualFunctionExports.length)throw new Error('A Firebase Function export is registered more than once.');
console.log(`PASS: all ${actualFunctionExports.length} Firebase Function exports retain their names and registration order.`);
