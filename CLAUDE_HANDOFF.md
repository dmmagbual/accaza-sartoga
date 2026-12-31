# Accaza Coffee House — Authoritative Project Handoff

**Prepared:** 10 August 2026 (Release 7H); header refreshed 28 September 2026  
**Current builds:** read `release-manifest.json` → `builds` (14 Oct 2026: admin v675, Finance Books v153, customer v100, service-worker cache v670). Build numbers in older sections of this file are historical.  
**Truth source:** current workspace plus `release-manifest.json`  
**Pending production evidence:** see `docs/PRODUCTION_EVIDENCE_CHECKLIST.md`

## Deployment truth

The current source and complete CI-equivalent suite are validated locally. Danilo confirmed releases through 5D were deployed and production-tested, and confirmed the GitHub Quality Gate passed during Release 6B troubleshooting. Later releases including this 7H package must not be described as production-verified until the corresponding fields in `release-manifest.json` are changed from `pending` using real evidence.

Do not infer production status from a build number in a local file. Confirm the live site, Firebase deployment output, System Health data, and smoke-test record.

## System at a glance

```mermaid
flowchart LR
  C[Customer PWA] -->|Anonymous Firebase Auth| F[Callable Cloud Functions]
  P[POS and Back Office PWA] -->|Firebase staff authentication| D[Realtime Database]
  P --> F
  F --> D
  F --> S[Private Firebase Storage]
  G[GitHub repository] -->|Publishes static site| W[accazacoffee.com]
  Q[GitHub Quality Gate] -->|Tests pass before deployment| F
```

- Static website/PWA: GitHub repository `dmmagbual/accaza-sartoga`; production domain `https://accazacoffee.com`.
- Firebase project: `accaza-sartoga`.
- Realtime Database: `asia-southeast1` URL configured in the frontend.
- Cloud Functions: Node.js 22, region `asia-southeast1`.
- Storage: private default bucket; payment proofs are retrieved through an authorized Function, not public URLs.
- Authentication: Firebase email/password for portal users and Anonymous Auth for customers.
- PWA: separate customer and POS manifests; one service worker with coordinated cache v77.
- Currency: Philippine peso (PHP/₱) in the current Accaza application.

## Authoritative file map

| Responsibility | Authoritative files |
|---|---|
| Customer application | `src/html/customer/` and `src/customer/core/` (built into `index.html` and `assets/js/customer/core.mjs`), other `assets/js/customer/` files, `manifest.json` |
| POS/back office shell | `src/html/admin/` and `src/admin/<bundle>/` (built into `admin.html` and `assets/js/admin/<bundle>.js`), other `assets/js/admin/` files, `manifest-admin.json` |
| Finance Books | `books.html`, `src/books/app/` (built into `assets/js/books/app.js`, `subledgers.js`, `controlled-transactions.js`), other `assets/js/books/` files |
| Shared costing authority | `assets/js/shared/costing.js`, byte-identical `functions/lib/costing.js` |
| Cloud Functions | `src/functions/` (built into `functions/index.js`; edit the source, never the 1.6 MB bundle), `functions/lib/financial.js`, `functions/lib/offline-sync.js`, `functions/lib/order-status.js` |
| Firebase deployment | `firebase.json`, `database.rules.json`, `storage.rules` |
| PWA cache | `sw.js`, favicon PNG/ICO files, `assets/js/pwa-register.js` |
| Automated controls | `tests/`, `.github/workflows/`, root and Functions package files |
| Release truth | `release-manifest.json`, this file, release ADRs/runbooks |

Never edit or deploy `admin-backup.html`, `index backup*.html`, `index-pos.html`, `Firebase rules - backup.txt`, database exports, ZIP archives, spreadsheets, `PRICING and COSTING/`, `pictures/`, or `video animation/`. These are local references or retired copies and are excluded by `.gitignore`.

## Runtime architecture

Topic detail is split into the `Runtime:` sections below; read only the one the task needs.

The application intentionally remains a lightweight native HTML/JavaScript Firebase PWA rather than a framework rewrite. `admin.html` loads a small shared core and the lightweight Overview command center, then lazy-loads POS, register, inventory, recipes, analytics, finance, staff access, channel pricing, packages, and System Health modules only when needed.

`/orders` is authoritative. `/activeOrders` is a bounded projection for live screens. Closed/resolved orders leave the active projection while authoritative history remains available through bounded/paginated reads.

The browser previews prices and COGS. Cloud Functions are authoritative for customer pricing, portal order-status transitions, inventory movements, COGS snapshots, financial movements, sensitive approvals, payout settlement, archive decisions, and offline sale replay. Existing order status can no longer be changed directly by a browser; `updateOrderStatus` records the actor, transition history, idempotency claim, and operational audit.

## Runtime: orders and POS

Till defaults (admin 809, SW 814, 30 Dec 2026): `/menuItems/{key}/tillDefaults = {size, options:{groupId:label}}` pre-ticks the POS item window through `toggleOpt` (`src/admin/pos/29b-till-defaults.js`; the set-up panel `assets/js/admin/till-defaults.mjs` loads only on Recipes), so pricing, cart, posting and stock are unchanged. Set from Recipes with "Save as default" (ticks alone save nothing) and copied with "Apply to category". Only size and free required single choices qualify; a group left out means the cashier is asked, and temperature starts that way. Stale, paid, platform-unpriced and booth-missing choices are ignored. The website deliberately does not read it (owner decision). Test: `test:till-defaults`, `tests/e2e/till-defaults.spec.mjs`.

Re-keyed platform orders (functions only, 29 Oct 2026): a missed Grab/FoodPanda order recorded from Payout Reconciliation (`recordPlatformCatchup`, `enteredVia: payout-rekey`, no `shiftId`) is a back-office record. `isPlatformRekeyOrder` keeps it out of `/activeOrders`; it is not archived the instant it is written (`archivesWhenNotLive`) because stock and Books posting are still running, so the posting-gated `sweepOrderArchive` (or a manager's Archive) moves it to `/archivedOrders`. `orderArchiveCheck` exempts it from the closed-shift rule only when its `catchupApprovalId` is a used `rekey_platform_order` approval in server-only `/financialApprovals` bound to that order (`usedForOrderId`, stamped by `recordPlatformCatchup`; earlier re-keys fall back to approved ref = order ref and `/platformRefIndex` naming the order). Re-key fields never hide an order that is still open or awaiting payment review. Payout Reconciliation and settlement read live and archived orders, so it stays settle-able. Proof: `tests/platform-rekey-lifecycle-check.mjs`, `tests/active-orders-check.mjs`.

Serving queue (admin 618, 29 Sep 2026): every POS sale the server accepts (`syncOfflinePosSale`) is stamped `service.state: queued` and appears in the queue immediately after Charge & Complete. Each row has a blue PREPARE action; it opens a centered order-detail card with SERVED (PICKED UP NOW for GrabFood/FoodPanda) and BACK TO QUEUE. Staff clear it through `manageOrderService`, or record it as not collected (manager review). The Shift Orders badge counts every order assigned to the open shift, including served orders; the separate Serving Queue shows only orders still waiting. Queued and unreviewed not-collected orders stay in `/orders` and `/activeOrders` across shift close (`OrderService.keepsOrderLive` in `shouldProjectOrder`). Shift close asks for an outcome for every unserved order before the cash count and prints it on the Z report; it never blocks the close. Serving state is operational only: no revenue, tender, inventory, COGS or Finance Books effect. Website orders complete through `updateOrderStatus`. Logic: `functions/lib/order-service.js`, `src/admin/pos/50a-register-shell.js`, `src/admin/pos/51-serve-queue.js`; tests `tests/serving-queue-check.mjs` and `tests/serving-queue-runtime-check.mjs` (executes the built POS bundle). Every POS section must sit inside the bundle IIFE, which closes at the end of the last section.

Dead POS code removed (admin 647, SW 636, 6 Oct 2026): the Recipes screens retired on 6 Sep (Share choices/option library, Repair & restore incl. the duplicated-COGS correction, Optional ingredients, Consumables) and the Receive Stock and brand-breakdown dialogs had no caller left. Their code is deleted (`pos.js` 584,513 -> 527,670 bytes) and admin no longer downloads `recipe-temperature-plan.js`, `cogs-duplication-audit.js` or `option-library-plan.js`. The planners stay for offline use (`tools/recipe-temperature-repair.mjs`, `tools/option-library.mjs`). Danilo confirmed the early-Sep COGS correction was posted. Restore any screen from git history (before PR for admin 647) if it is ever needed again.

POS start-up and AI providers (admin 648, SW 637, 6 Oct 2026): `admin.html` keeps the customer-site sections hidden by `portal.css`, but their hero and 9 gallery photos (16.6 MB from postimg.cc) had no `loading="lazy"`, so every POS/admin load downloaded them and the load event waited (POS launch averaged 11-17 s against a 3 s target). They and the menu/order item images rendered by `core.mjs` are now lazy, so hidden images never load (`tests/e2e/smoke.spec.mjs` asserts zero postimg requests). Accaza AI no longer uses DeepSeek, Jev/OpenRouter, Ashna or OrcaRouter (Danilo, 6 Oct: keys invalid or paid plan required). Order is now General chat Gemini > Groq > Cerebras > Qwen; analysis and record reading Gemini > Cerebras > Qwen.

## Runtime: bundles and Firebase load

Monthly sales charts (admin 802, SW 807, 29 Dec 2026): Sales Analytics shows **Monthly sales** and **Monthly sales by channel** (channels side by side per month, one panel per channel, and an exact table; `assets/js/admin/monthly-sales.mjs`), drawn from the compact daily rows the weekly controller (`weekly-sales.mjs`) already holds, so there is no extra read. The controller and the current-month read now cover this month plus the previous 11 (the server's 12-month maximum) instead of January to date; the weekly chart still shows the current year only. This keeps last year on the monthly charts in January and gives the January "vs prev" figure its December comparison. Channels always add up to net sales: a sale saved without a channel (only the July 2026 trial period) counts as In-store, and Online Orders is the last channel shown (Danilo, admin 805, SW 810). A failed summary read now stops and says "Press Apply to retry"; before, its own redraw restarted it in a loop. The unreachable raw-order Analytics renderer (`renderAnalyticsBody` and its helpers) was deleted, which frees about 15 KB in `analytics.js`; it was the only Analytics user of `reviews`, `feedbacks` and `appCustomers`, so opening Analytics no longer downloads those three nodes (their own tabs still do). Covered by `tests/monthly-sales-check.mjs`.

Runtime bundle sections (admin 616, 29 Sep 2026): `tools/build-runtime-bundles.mjs` joins `src/admin/<bundle>/*.js` in file-name order. The POS closure now closes in its own last section, `src/admin/pos/99-module-close.js` (the 616 hotfix first moved it to the end of `51-serve-queue.js`); build 615 put `51-serve-queue.js` after the old closing line, so the POS tab failed with "This section could not load" (`onlineOrdersMap is not defined`). `tests/bundle-closure-check.mjs` fails the build if any closure bundle closes early or leaks a section function to the global scope. New POS sections must sort before `99-`.

Firebase load guards and bundle split (admin 646, customer 96, SW 635, 6 Oct 2026):
- Accaza AI record tools (`src/functions/62a-accaza-ai-records.js`) meter every Realtime Database read by its JSON size. One question stops at 8 MB and all questions stop at 50 MB per Manila day (`aiAnalyticsUsage/{day}.rtdbBytes`). Each tool reserves its maximum row count before it reads, so parallel calls cannot overshoot the 2,500-record budget. `get_sales` reads archived sales from the Firestore replica (salesAt, under the 3,000-read AI allowance) once `systemHealth/historicalArchive/salesAtReady` is true.
- `createQrOrderTicket`, `manageQrOrderTicket` and `createOnlineOrder` rate-limit first and read only `/posActiveShift/id` and `/status` (`readActiveShiftHead`), never the whole growing shift record.
- Firebase's own daily backup (30 Dec 2026): `verifyFirebaseBackupDaily` (12:00 Manila, `checkFirebaseBackup` in `60-maintenance.js`, rules in `functions/lib/firebase-backup.js`) checks the file from storage and runs our full backup only when neither is good. The 03:00 job stays until `systemHealth/backups/firebase/cleanDays` is at least 7 and Danilo approves. See `BACKUP_RESTORE_RUNBOOK.md`.
- Backup (17 Oct 2026): the nightly backup is a full copy again and covers `loyaltyLedger`, `loyaltyRewards`, `dragonQuestLedger`, `dragonQuestOrderIndex` and `archivedQrTickets` like every other non-excluded node. The Sep 2026 incremental mode, its 34 `markBackupDirty*` marker triggers and the pre-launch loyalty order triggers (`onOrderLoyaltyEarning`, `onOrderDragonQuestProgress`) are retired (see `src/functions/60-maintenance.js`, `src/functions/26-loyalty.js`). `qrOrderLocks`, `loyaltyOtp` and `loyaltyLinkThrottle` stay excluded from backup. `pruneEphemeralNodes` clears expired OTPs, SMS throttles, QR locks, QR queue counters (7 days), AI guest usage and provider health (30 days) and daily stamp counters (3 days).
- Bundle budgets: the Order Archive panel moved to `assets/js/admin/order-archive-panel.mjs` and 109 double-encoded characters in `core.mjs` were repaired. The Daily Report print and Excel export moved to `assets/js/admin/daily-report-output.mjs`, and the customer help chat to `assets/js/customer/chatbot.mjs`. No ceiling was raised.

## Runtime: site, telemetry and sign-in

Site photos moved in-house (admin 649, customer 97, SW 638, 6 Oct 2026): the hero, latte and 11 gallery photos were 1280px PNG/JPEG files on postimg.cc (19.7 MB for 13 photos, up to 2.7 MB each). They are now WebP files in `assets/img/gallery` (1.2 MB full-size in total; 640px versions for the grid and hero on phones via `srcset`). The lightbox lists in `src/customer/core/16-startup-ui.mjs` and `assets/js/admin/core.mjs` point at the full-size files. `tests/gallery-photo-check.mjs` caps each file (260 KB full, 80 KB at 640px, 1.4 MB total), keeps the card and lightbox order matched, and fails on unused or missing files. Menu item photos still come from postimg.cc, so the customer preconnect stays. To change a gallery photo, export it at 1280px wide as WebP (quality about 78), keep the file name and run `npm test`.

Admin telemetry waits for sign-in (admin 650, SW 639, 6 Oct 2026): `assets/js/admin/telemetry.js` sent `recordClientTelemetry` as soon as `admin.html` loaded, before a staff account was authorized. On the login screen, or with the public site's anonymous session on the same origin, the server refused it (`requirePortalUser`: 391 permission-denied and 97 unauthenticated in 24 h) and the client re-queued the batch every 30 s. It now sends only while `window.__accazaAuthz.uid` is set, keeps at most 40 waiting events, drops a batch the server refuses, and retries only connection-type failures. POS launch timings recorded before sign-in are sent after sign-in, not lost. `tests/telemetry-signin-check.mjs` runs the real file.

Finance Books ignores the public site's anonymous session (books 143, SW 640, 6 Oct 2026): the customer site signs visitors in anonymously, and `books.html` shares that session because it is on the same origin. `live-pos.mjs` treated any user as signed in, so on 1-2 Oct a café Mac showed "● Live · synced" while the server refused 30 `manageSupplier` and `readHistoricalSalesRollup` calls and the database rules blocked the live feeds. Books now treats an anonymous user as signed out (`staffUser()`, the same rule as `portal-auth.mjs`): it shows "Sign in for live POS", calls no function and attaches no feed. `tests/e2e/books-anonymous-session.spec.mjs` covers both the anonymous and the staff case; the Books fixture takes `{anonymous:true}` and records callable names and read paths.

## Runtime: purchases and payables

Unclaimed customer refunds close to 6110 (admin 812, SW 817, functions, 31 Dec 2026). A till overage reviewed as "customer refund" opens a 2030 payable (`type customer_change_refund`, `sourceType discrepancy`) that also lists in Supplier Bills & Payables. `close_customer_payable_to_over_short` posts Dr 2030 / Cr 6110 for the remaining balance, sets `status over_short_closed`, and is manager-only, open-month only and audited. Website-order refunds (`order_rejection`) are refused. Guard `tests/refund-to-over-short-check.mjs`.

Stock entry safety and unit cost warning (admin 811, SW 816, functions and rules, 31 Dec 2026). `postInventoryMovements` runs `prepareInventoryMovement` for every line before any stock moves; a refusal carries `details.stockUnchanged`, the only case where a screen may say that stock was not changed (`stockUntouched` in `00-shared-state.js`). Internal usage keeps its entry number only for a retry of the same content. Purchases show a warning when a line's unit cost is more than 50% above or below the item's current cost and ask for a reason, stored in `purchaseInvoices/{id}/costCheck`; it never blocks. Database rules: `purchaseInvoices`, `stockReceipts`, `inventoryBatch` and `internalUsage` are written record by record, never deleted by a client, and a purchase linked to a payment or bill is closed to clients (a delete skips `.validate`, so the guard is in `.write`). The expiry view moved from `pos.js` to `assets/js/admin/expiry-batches.mjs`. Tests: `test:stock-entry-safety`, `rules-ownership-check.mjs`, `tests/e2e/stock-entry-safety.spec.mjs`.

Partly paid purchases cannot be reversed or amended (AP Integrity Remediation step 0.1; books 144, SW 641, 6 Oct 2026): `managePurchaseCorrection` reverse/Amend checked only `status === "paid"`, so a partly paid bill was reversed for its full total, leaving the paid part as an orphaned AP debit that an Amend could pay twice; a partly settled owner reimbursement had the same gap and was also checked only after stock had already been reversed. Both now refuse, before any stock moves, through the shared `Financial.payableHasSettlement` (`functions/lib/financial.js`), pointing to Payables → Show settled → Reverse payment. Duplicate clean-up (which relinks the bill) is unchanged. The daily close raises `payable_balance_out_of_range` for an open supplier bill outside 0..amount, and Finance Books Payables lists negative bills and bills reversed through their purchase after payment instead of hiding them (a bill reversed on its own for its unpaid remainder is correct and not listed). A payment from Undeposited Collection still cannot be reversed (AP-14, step 0.6), so such a bill cannot be amended until then. Guard: `tests/purchase-reversal-partly-paid-check.mjs` (`test:purchase-reversal-partly-paid`, in `npm test`). Existing damaged bills are reported by step 0.3, not repaired here.

AP integrity baseline report (AP Integrity Remediation step 0.3; books 145, SW 642, 6 Oct 2026): Finance Books → Payables → **AP integrity check** calls the Super-Admin-only callable `apIntegrityBaseline` (`src/functions/44b-ap-integrity.js`, logic in `functions/lib/ap-integrity.js`). It is read-only (its only write is one `operationalAudit` row) and run by hand. It lists bills paid more than their amount or below zero, bills cleared by a purchase reversal after payment, on-account/pending purchases with no live bill (missing or reversed), purchase totals that differ from posted stock value plus expense/asset lines and input VAT (purchases with no stock movement links counted separately), Undeposited Collection custody vs GL 1030 (including custody rows below zero), duplicate supplier invoice references (matched by supplier ID and by name), and Purchases payment status that disagrees with the bill. It does not compare each bill with its own ledger lines (that would need a full `/financialMovements` download); the daily close's `payables_control` covers the total. Findings are corrected later with documented reversals, never by editing balances. Guard: `tests/ap-integrity-baseline-check.mjs` (`test:ap-integrity-baseline`).

One settlement claim per supplier bill (AP Integrity Remediation step 0.4, Functions only, 6 Oct 2026): `claimPayables` (`src/functions/42-ap-settlement-claims.js`) claims every bill a command touches (sorted, all-or-nothing), RE-READS the bills inside the claim, and releases the claims in the commit and again in a `finally` on failure or duplicate; the lease is 3 minutes (longer than the slowest caller, 120 s). A retried payment that already posted returns `duplicate`. Used by single payments and customer refunds, `reverse_payable`, `pay_payable_batch`, `reverse_payable_payment`, `reverse_payable_batch_payment`, close-to-capital, supplier opening-balance reversal, manual journals, journal corrections and voids linked to a bill, personal-funding reimbursement reversal, and purchase reversal/Amend (`43b`, claimed per request before stock moves). Bills carry a `rev` counter; single payments now write an `operationalAudit` row. Not yet claimed: fixed-asset acquisition bills (`41-expense-assets.js`, a separate callable). Undeposited custody locking is step 0.5. Guard: `tests/payable-settlement-claims-check.mjs`.

One claim for the Undeposited Collection custody pool (AP Integrity Remediation step 0.5, Functions only, 6 Oct 2026): custody rows are allocated FIFO with absolute `remaining` writes, so two cash-outs a moment apart could spend the same peso and leave Σ `cashCustody.remaining` ≠ GL 1030. `claimCustodyPool` / `withCustodyPool` (`src/functions/40-sales-finance.js`) hold `/financialControlLocks/cashCustodyPool` from the custody read until the posting is saved; waiters retry for about 10 s, then get "Undeposited Collection is being updated by another payment"; lease 3 minutes; a live claim is never taken over (not even by a retry of the same command), one call reuses the claim it holds; released in `finally` (`postFinancialCommand` releases the pool first and keeps releasing if one release fails). Taken by: single and batch bill payments, batch payment reversal, cash purchases, cash deposits, cash-journal edits, voiding a journal linked to recovered cash (all inside `postFinancialCommand`, lock order bills → pool), purchase reversal/Amend of a purchase paid from Undeposited Collection (before stock moves), cash-payment edit and repayment reversal (`managePettyVoucher`), missing-posting repair, recount correction and recovered cash on an existing row (`reviewDiscrepancy`), the cash-payment approval trigger, controlled cash payments and the backfill. Shift close, Z report and every path that only CREATES a custody row never take or wait for it. Cost: one tiny transaction to claim and one to release per cash-out; nothing downloaded. `commitFinancial`'s custody-delta check stays as a second guard. Guard: `tests/custody-pool-claim-check.mjs` (reproduces the race without the claim, proves custody = GL 1030 with it, and counts every custody call site).

Each purchase has a short number PUR-YYYY-NNNN (simple references, books 146 / admin 651 / SW v643, 7 Oct 2026): the Purchases list and Books Payables showed a purchase's raw key (`pinv_…`) wherever the supplier typed no invoice reference, because a purchase's only document number (PI-/JE-) lived on the hidden posting. `purchaseDocumentNumber(db, invoice, dateStr)` (`src/functions/40-sales-finance.js`) draws PUR-YYYY-NNNN from the same `nextDocumentNumber` counter as the finance numbers and is called in every terminal posting path — `reconcilePurchasePayable` (on-account, all three write branches), `purchase_cash` (cash/advance) and `purchase_owner_funded` — stamping `purchaseInvoices/{id}/documentNo` and the bill's `documentNo` in the same atomic write (object field on a new bill, child path on an existing one; purchase record is always child paths, so no overlapping paths). Retry-safe: an existing number is reused, never reallocated; numbers are unique (one atomic counter), a failed write leaves a harmless gap. Displays show `ref || documentNo || id` (Purchases list/popup `11h`, Books Payables `40-subledgers`); a supplier's own typed reference still wins. `backfillPurchaseDocumentNumbers` (`src/functions/44c-purchase-doc-numbers.js`, Super Admin, Finance Books → Payables → "Number old purchases") numbers purchases made before this, mirrors onto each linked bill (by payableId or back-linked by purchaseInvoiceId, never a phantom), idempotent, preview allocates nothing; two bounded reads + one write. No posting/account/amount/GL change. Run the backfill right after deploy, before posting new purchases, for clean order. Guard: `tests/purchase-document-number-check.mjs`.

Purchases & Payments navigation consolidation (admin 656 / SW 648, 7 Oct 2026): Admin groups the existing Purchases and Cash Payments screens under one work area and provides a management-only shortcut to the existing Finance Books Payables page. The three accounting lifecycles, lazy modules, Firebase scopes, server commands and permissions remain separate. A central fail-closed Admin route guard now stops hidden or direct staff routes before module loading, keeps business routes closed until saved permissions resolve, and lands Finance users on their first permitted Purchases & Payments or Cash & Controls screen. A Purchases-only account cannot use the supplier-advance cross-link to open Cash Payments, and no staff permission implies Payables access. The UI grouping adds no RTDB/Firestore read, listener, Function, trigger or poll.

Supplier contact and tax details (admin 701 / SW 698, 20 Oct 2026): the supplier master now carries an optional registered name, TIN + 5-digit branch code, VAT status (vat / non_vat / unknown), registered address, contact person, phone, email and notes, for the BIR purchase listing and supplier contact. `manageSupplier` create/update validate them (`normalizeSupplierDetails` in `functions/lib/supplier-master.js`); a VAT-registered supplier must have a TIN; one supplier per TIN + branch through the server-only `supplierTaxIdIndex` claim (a claim from a merged/deleted record or an unfinished save is stale and taken over; merge and delete release it); the audit row records each changed field before/after; a name-only update leaves the details untouched. The Purchases → Suppliers list (`src/admin/pos/11i-supplier-master.js`) has search, filters (active / missing TIN / inactive / all), contact and TIN columns and one Actions dropdown per row. Nothing posts to Finance Books. Not yet done (separate approval under the Purchases & Payments plan): snapshotting the supplier TIN onto each posted purchase, and warning when input VAT is claimed from a Non-VAT or TIN-less supplier.

Purchase Amend replaces Edit in the Actions menu (admin 707 / SW 704, 22 Oct 2026): Danilo: "Amend reopens the purchase details on the entry card and Save updates the same purchase in place, with no reversal" (like Xero/QuickBooks). `amendPurchase` (`src/functions/43l-purchase-amend.js`, `managePurchaseCorrection` action `amend`, under the purchase correction lock) lets a Super Admin add, remove or change stock and expense lines, input VAT and description while the purchase month is open; equipment lines stay fixed. Stock moves by the difference only (`purchase` in, `purchase_reversal` out capped at stock on hand, `purchase_cost_correction` for price); Books inventory follows the stock ledger valuation exactly and each item's remaining change goes to its COGS account, so removing stock that was already sold credits COGS (Danilo's decision 22 Oct). A bill with any payment is refused until the payment is reversed (Xero rule). One `purchase_amend_{invoiceId}_r{n}` journal dated on the purchase date; the bill amount or bank payment (with `cfLedger`) follows the new total; the stock plan is stored in `pendingEdit` so a retry replays it. Removed lines keep their receipt (`removed:true`, qty 0); `movementIds` is rebuilt so Void still finds one movement per item. Not yet supported: changing the payment method, and purchases paid from Cash on Hand, Undeposited Collection, a supplier advance or by the owner (next increment). Void now marks the purchase's `stockReceipts` reversed; `mark_void_receipts` (Purchases → repair tools → "Show voided purchases on stock cards") labels older voids. The stock card hides removed lines and shows a Void row for a voided purchase. `edit_lines` remains as a server action without a menu entry.

Event shifts (admin 790 / SW v795, 16 Dec 2026): booth cashiers open without manager approval, sales that differ from the frozen booth menu are saved and flagged, electronic payments are accepted without signal for later manager verification, and the control audit covers café and booth drawers together. Rules and code map: `docs/EVENT_SHIFTS.md`. Split register files (`register-events.js`, `register-tax.js`) are sealed and carry their own helpers; Tax Compliance had thrown since its 5 Nov split. Guards: `tests/event-register-check.mjs`, `tests/e2e/booth-opening.spec.mjs`, `tests/bundle-closure-check.mjs`.

## Runtime: payments and cash accounts

The customer's chosen receiving account decides where an online payment posts (admin 675 / customer 100 / SW 670, 14 Oct 2026): a walk-in sale stored the account the cashier picked, but an online order stored none, so the ledger resolved it through `Financial.accountForMethod` — the account whose `feedMethods` claims the method. That is configuration and it drifted: Bank Transfer was taken at the till on Union Bank while every online Bank Transfer posted to BDO, which the payment-routing guard reported. The customer now chooses the bank or wallet at checkout: `/payment` carries one linked Finance account per customer-facing row (`bdoAccountId`, `ubAccountId`, `bank3AccountId`, `bank4AccountId`, `gcashAccountId`, `mayaAccountId`, set in POS Settings → Payment methods with a red "offered but not linked" warning), the checkout offers a row only when it is linked, and `createOnlineOrder` resolves the row key (`Financial.receivingAccountForCustomerChoice`), refuses an unlinked, switched-off, wrong-method or dead account, and stamps `receivingAccountId`/`receivingAccountName` plus `paymentAccountName` on the order. Posting, proofs, the POS online card, Z-report per-account rows, refunds and voids all use the stamped account; a refund tender that names only a method inherits the order's account (`reversalPosting`). A stamped account that no longer exists is left unmapped and raised (`unmappedOrderPayments`) instead of silently reverting to the feed claimant, and `accountForPayment` no longer falls back for it. An older cached customer bundle that sends no row resolves from the linked rows for that method (`receivingAccountForMethodFallback`): exactly one linked account decides, none or several stamp nothing and the guard reports it. New checks in `paymentRoutingIssues` cover visible-but-unlinked rows, links to missing or deactivated accounts, and an online account the till does not offer. The link picker lives in `assets/js/admin/payment-account-links.mjs` (admin 675 split) and its `values()` returns the stored link for a select that was never hydrated, so saving the whole `/payment` object cannot wipe a link. Cost: three small one-time reads per online order (`/posSettings/payMethods`, `/payment`, `/cfAccounts`) and one extra `/payment` read in the manual health scan; no new listener, callable or trigger. Guard: `tests/online-order-routing-check.mjs` (`test:online-order-routing`). Cutover: link each customer-facing row to its receiving account before the deploy is announced — until a row is linked the checkout keeps its previous single-account behaviour and the guard shows the warning.

Every bank / e-wallet Books code has a Cash Flow account (admin 718 / SW 719, 29 Oct 2026): 1021 FoodPanda GCash Wallet was seeded into the chart only, so the FoodPanda payout dialog (which lists `/cfAccounts`) could never select it. The manual paths were already guarded (`chartChangeGuard` refuses 1010-1039 outside "+ Add bank account"; deactivation is refused while the bank holds money); the gaps were the chart seed and Admin → Cash Flow writing `/cfAccounts` directly. `BankLedgerLink.cashLedgerCoverage` is the rule (excluding 1010, the name-rule fallback bucket): every active bank-range Asset code needs exactly one active Cash Flow account, and every active Cash Flow account must resolve to an active bank code (explicit link → `booksCode` on the row → name rule). `ensureSeededCashAccounts` runs on Finance Books initialize: for a seeded system code with no account ever, no Books balance and ready monthly totals it creates `cfAccounts/acc_books_{code}` (opening 0, `createdFrom: books_chart_seed`) with the code claim, map link, `bankAccountId` and audit; a code with a balance, a deactivated account or a non-system code is returned in `cashAccountsBlocked`, never recreated. The Exception Center (`cashLedgerCoverageIssues`, `cash_account_coverage`) reports orphan codes (warning), shared codes and unlinked accounts (critical); the manual scan adds two small reads (`/booksChart`, `/books/config/cashAccountMap`). Admin Cash Flow no longer adds or deletes bank accounts (Finance Books owns them); the FoodPanda payout defaults to the account linked to 1021. Guard: `tests/bank-ledger-link-check.mjs`.

Stock cost after a purchase quantity correction (24 Dec 2026): when stock is at or below zero, `purchase_quantity_correction` takes the corrected line's own unit cost, like a purchase; it used to spread the oversold value and left brown tissue at -96.01. An entry that would create a negative cost, and any revaluation of an item already negative, is refused; a sale never is. Sales with a negative total cost post no Cost of Sales, and the daily close now lists them. `src/functions/50b-stock-cost-repair.js` (Recipes > Sales awaiting cost, super admin posts) finds such corrections, previews and posts the missing cost per sale, one difference entry per day for sales already posted, and the reduction of the false revaluation gain (`costfix_*`). Original cost figures stay on each order in `costRepair.before`.

Platform Payouts access (29 Dec 2026): Platform Payouts is a tick per account (`payouts`, off by default), not Manager-only. The tick is the permission (Danilo, 30 Dec 2026, admin 808 / SW 813): settling, reversing, correcting, adding items, re-keying and voiding a GrabFood/foodpanda order need no manager sign-in. `platformPayoutAuthority` (`src/functions/20-portal-operations.js`) rereads the tick on every action and writes a used `/financialApprovals` record (`basis: platform_payouts_access`) naming who did it. `withPlatformPayoutLock` lets one payout action per platform save at a time (two at once could settle or re-key an order twice); the other is refused and can be repeated. Receivables or Shift & Register alone still need a manager, and the tick never voids an in-store sale. Changing a payout date and editing variance accounts stay Manager and above.

Payout settlement messages (29 Dec 2026): every order that stops a settlement is named by platform number, sale date and time, amount and till reference (`describePayoutOrder`, `43d-platform-settlement.js`), all at once. Platform Payouts lists orders sharing a platform number above the table before settling, with Go to order (`table.reportReveal` opens the right page). The browser key `payoutRefKey` must stay the same rule as the server's `platformPayoutReferenceKey`.

Re-key missed order: number first, discounts, taxes (30 Dec 2026, admin 806 / SW 811): the Platform Payouts re-key takes the order number and date first and refuses a used number before items are keyed (loaded orders, then `platformRefIndex`; the server check is final). It takes the till's discount rows. `AccazaPlatformChannels.deductions` (`assets/js/shared/platform-channels.js`, byte-identical `functions/lib/platform-channels.js`) works out discounts, commission, withholding tax, VAT and net; `recordPlatformCatchup` recalculates them from `posSettings/channels` and never trusts the browser's net. `tests/platform-rekey-discounts-check.mjs` compares it with the till code, so change both together. Gross is the item total. The page sends the items as `orderLines` so a server released before this one refuses the entry instead of dropping the discounts; `lineItems` is still accepted from older pages. Earlier foodpanda re-keys recorded no withholding tax or VAT. The approval now names the prefixed number (a number typed without GF-/FP- was refused).
Add missed item on platform orders (29 Dec 2026): Platform Payouts can add an item the cashier left off an unsettled GrabFood or foodpanda order (`action: add_items` on `correctPlatformPresettlement`, `src/functions/43ha-platform-items.js`). The order keeps its number, shift and date; the difference posts as a pre-settlement correction, stock and cost post through the linked cost-correction path (`uncostedSales`, `ucs_`/`ucogs_`), and a closed shift's Z report is re-issued (`amendmentKind: item_added`). A retry with the same `requestId` posts nothing twice. Re-key missed order uses the same menu picker (`assets/js/admin/platform-item-picker.mjs`) with sizes, options and platform prices, up to 20 lines. `Financial.netMovementCorrection` no longer nets `orderCostCorrection` movements: their own reversal posts when stock is returned, so a voided sale with a later cost no longer reverses that cost twice. Test: `tests/platform-add-missed-item-check.mjs`. The picker's order number, date and discount part, used only by Re-key, lives in `assets/js/admin/platform-order-entry.mjs` (admin 807, SW 812, 30 Dec 2026).

Admin buttons that did nothing (26 Dec 2026): Orders does not load the Register module, so its Void, Refund and Verify buttons were silent. `runRegisterAction` (`assets/js/admin/admin-orders.mjs`) loads POS and Register on the first tap and `window.__posPrepareAction` waits for live orders, the shift and POS settings; a failure is shown. Manager verify from Orders sends the recorded account snapshot, or opens the account form. POS Add Package / Promo loads its module. `window.accazaToast` is defined in Admin `core.mjs` (it existed only on the customer site). The in-store refund-method window now sits above the refund form (it opened behind it, so no in-store refund could finish), and Refund offers the stock return from the live order. The Packages tab subscribes to packages, categories and menu items. A GrabFood or foodpanda order in a settled payout cannot be voided or refunded (Danilo, 26 Dec 2026) until that payout is reversed. `tests/admin-order-buttons-check.mjs` fails on any always-loaded button that calls an on-demand module without loading it.

Duplicate voided after its shift closed (24 Dec 2026, POS-0699UZ): a void that names its replacement order is allowed on a later day, or after the shift closed, and still posts on the sale date. `closedShiftVoid` (`src/functions/43o-payment-split-correction.js`) replaces the register-cash leg with the shift's pending shortage/overage, updates that shift's cash difference and posted variance in the same commit, and `amendClosedShiftZ` re-issues the Z. Refused when the difference was already reviewed (reopen it first), for booth, refunded or tipped sales, and for approvers below admin. A sale marked recorded twice always returns its stock. An ordinary earlier-day return of money still uses Refund. The original close difference is kept as `shifts/<id>/closeVariance`, which the close trigger and Finance Sync post from (`shiftCloseVariance`), so the voided cash is never posted twice. A late void, a discrepancy review and a journal linked to that difference take the same per-shift lock (`shiftvar_<shiftId>`). A Z report that could not be re-issued stays as a follow-up in Shift handovers; Mark reviewed re-issues it.

Payment correction and replaced-sale void (24 Dec 2026): `correct_sale_payment` (`src/functions/43o-payment-split-correction.js`) lets an owner/superadmin/admin correct cash, electronic amount, receiving account and reference of a live in-store sale whose payment still awaits verification and whose shift is open. It never edits `sale_<id>`: `paysplit_<id>_<revision>` posts only the difference on the sale date, `orders/<id>/paymentCorrection.receipts` becomes the receipt authority read by `directReviewSale` and the financial close, and `paymentCorrectionHistory` keeps the original entry. Correction never verifies. Booth, tipped, refunded and closed-shift sales are refused. A receiving-account sale with an unverified payment can be voided only with `voidCause` and a same-day `replacementOrderId` named in the approved reason; an unpaid sale is still recorded as not received, never voided.

Cashier verification remains in 1060 until manager validation (31 Oct 2026): `pending` and current `cashier_verified` electronic payments post to Payments Awaiting Verification; manager validation alone moves the electronic amount to the confirmed bank/e-wallet. Existing archived cashier-verified sales are owner-accepted as received and remain unchanged. Register Ops can idempotently reclassify only current cashier-manager reviews through `payreview_<orderId>` (Dr 1060 / Cr the originally posted receiving account plus the Cash Flow correction); the original sale is immutable. A shared per-order decision lock makes validation and not-received mutually exclusive, and pre-rule active reviews with an existing refund fail closed for controlled correction rather than double-reversing revenue. Refund/not-received/void controls follow the same open-review state, split-tender approval binds to the electronic portion, and loyalty earning waits for manager validation (archived accepted sales retain historical treatment). Financial Close reconstructs source-linked 1060 balances as of its cutoff while the current operational scan reconciles the complete live queue; the browser reads that queue in bounded 100-row key pages, and System Health warns when its manual control scan is stale. An order's open 1060 amount is always the net of all its movements read through the `sourceId` index (sale, `payreview_`, `payver_`, `payvalid_`, `unpaid_`, void), so orders whose cashier check already banked the money between 29 Oct and this rule are reclassified against that `payver_` bank line and the manager's later deposit posts once as `payvalid_`; the in-validation reclassification runs only after the manager approval is claimed and is attributed to that manager; voids reverse Cash Flow whenever 1060 is already clear; the decision lock goes stale after 300s and a failed release never masks the decision error. Guards: `tests/payment-verification-check.mjs`, `tests/payment-verification-pagination-check.mjs`, `tests/financial-close-check.cjs`, `tests/operational-exceptions-check.mjs`, `tests/production-health-check.mjs`.

Voided sales leave payment review (admin 804, SW 809, 29 Dec 2026): a void reverses the receipt and removes the `/paymentVerificationQueue` row, so `paymentHoldReason` (`order-service.js`) and the `payment_verification_missing` health check both ignore voided orders. The order then archives through the normal void path once its stock return is done; the three-hour sweep clears older ones. Unvoided sales are held and reported exactly as before.

New direct electronic receipts post to the configured bank or wallet when the sale posts. The server stamps new orders with the posting mode. The open review stays visible in Register Ops and blocks accounting period close until resolved. Same-account validation clears the review without another receipt. An approved change of receiving account reclassifies the original amount, and a missing payment reverses the electronic share from its original accounts. Earlier 1060 postings clear through their original verification workflow.

## Authentication and roles

`/admins/{firebaseUid}` defines the real portal role. Supported server roles are owner, superadmin, admin, manager, cashier, kitchen, finance, and staff. The login-page selector is visual only and cannot grant authority.

- Owner/superadmin/admin/manager use the admin UI branch.
- Cashier/kitchen/finance/staff use the staff UI branch and `adminPerms` tab permissions.
- Sensitive Functions independently verify the Firebase identity and required role/approval.
- POS PINs are convenience controls, not trusted financial authorization.
- Customer ownership uses Firebase UID; customers cannot read another customer's owned order/profile.

## Firebase data ownership

Key nodes and authority boundaries:

| Node/group | Purpose | Write authority |
|---|---|---|
| `menuItems`, `categories`, `optionGroups`, `availability` | Public catalog and availability | Authorized portal roles under rules |
| `orders` | Authoritative order records | Status through server commands; other controlled portal updates; customer creation/confirmation through Functions |
| `activeOrders` | Bounded live projection | Status through server projection/commands; other authorized POS updates |
| `customerOrders`, `appCustomers` | UID-keyed customer index/profile | Owner-scoped constrained updates and server logic |
| `orderLocks` | Duplicate-order protection | Server only/private |
| `inventory`, `inventoryBalances`, `inventoryMovements` | Item master, current balance, immutable movement history | Quantity/cost and movements are server-authoritative |
| `recipes`, `optionRecipes` | Base/consumable and optional costing definitions | Validated portal workflow plus server normalization |
| `financialMovements` | Immutable balanced accounting evidence | Server only |
| `cfLedger`, `receivables`, `payables`, `platformPayouts` | Financial projections and settlement | Server-controlled posting/settlement |
| `financialApprovals`, `cashCustody`, `chartOfAccounts` | Manager approvals, register custody, controlled accounts | Sensitive server workflows |
| `shifts`, `posActiveShift` | Register opening, tender, close and reconciliation | Authorized POS/register workflow plus server triggers |
| `offlinePosSync` | Exactly-once offline replay claims/evidence | Server only/private |
| `shiftCrews` | Shift crew membership sessions (who may ring sales into an open shift besides its owner) | Server only/private; `posActiveShift/crew` and `shifts/{id}/crew` are display copies |
| `posSyncAlerts` | Every POS sale the server refused, with the exact command, for alerting and management recovery | Server only/private |
| `uncostedSales` | Sale lines sold without a usable recipe (no stock, no cost at sale), open until a manager applies the recipe cost or confirms no cost; see `docs/UNCOSTED_SALES.md` | Server only/private; read through `manageUncostedSales` |
| `archivedOrders`, `operationalAudit`, `deletionAudit` | Retention and immutable control evidence | Server only |
| `clientTelemetryDaily` | Privacy-safe daily aggregate timing/errors | Function writes; owner/admin/manager read |

Database indexes and exact expressions live only in `database.rules.json`; do not copy rules from this summary. Default root access is denied.

## Critical financial and inventory behavior

- Each inventory movement has a stable idempotency key. Retries must not double-deduct or double-return stock.
- Inventory quantity and weighted-average cost are movement-controlled. Browser editing of protected quantity/cost/unit fields is denied.
- Browser and server costing engines must remain byte-identical; CI checks this.
- Finalized orders receive authoritative usage, `cogsSnapshot`, and detailed cost-source evidence.
- Financial movements are balanced, immutable, source-linked, and retry-safe.
- In-store sales post actual tender assets; split payments preserve each tender.
- GrabFood/FoodPanda revenue is gross, commission is expense, and expected net remains receivable until payout settlement.
- Payout reconciliation settles only matched orders; prefix-tolerant matching does not waive amount/duplicate controls.
- Refunds/voids post linked reversals and inventory returns according to server rules.
- Closed-shift cash moves into custody, then to a later float or bank deposit with traceable movements.

## Offline behavior

Only eligible cash POS sales use the durable offline path. A client transaction ID is assigned before IndexedDB queueing. UI states are Pending, Syncing, Failed, and Synced. A sale is never called synchronized until the callable confirms it. `syncOfflinePosSale` uses server-side idempotency and applies denomination drawer deltas exactly once.

## Performance architecture and targets

- POS-critical listeners start only after successful authorization.
- Heavy analytics, finance, recipes, and history listeners are lazy/bounded.
- Active order cards update incrementally where possible.
- Payment proof images are private and loaded only on request.
- System Health reads exactly 7 or 30 date-keyed aggregate records and is lazy-loaded.

Targets:

- Warm POS launch under 1.5 seconds.
- Cold launch under 6 seconds (page load, includes network speed; the POS own work measures milliseconds).
- Cart response under 100 ms.
- Remote order arrival within 1.5 seconds target.
- Initial active-order payload under 250 KB excluding proofs.
- No lifetime-history read during startup.

System Health currently reports arithmetic average and worst observation, not p95. Never relabel those values as percentiles.

## Cloud Functions

The exact export list is machine-checked from `release-manifest.json`. Major groups are:

- Customer ordering/proofs: `createOnlineOrder`, `confirmOrderReceived`, `getPaymentProof`, `notifyOnComplete`.
- Order operations: `updateOrderStatus` with stale-state, transition, idempotency, projection, and audit controls.
- Active data: `ensureActiveOrders`, `syncActiveOrderProjection`, `onPosActiveShiftWritten` (the one `/posActiveShift` trigger: public order status, register float sync and closed-shift order cleanup, merged 31 Oct 2026 from three triggers).
- Inventory/costing: `validateRecipeDefinition`, `postInventoryMovements`, `ensureInventoryLedger`, `onOrderFinalize`, `onOrderInventoryReversal`.
- Finance: order/shift/petty triggers plus financial command, payout, adjustment, backfill, chart, and audit callables.
- Bank reconciliation (24 Dec 2026): `manageBankReconciliation` (`src/functions/44d-bank-reconciliation.js`, rules in `functions/lib/bank-reconciliation.js`, screen `assets/js/books/bank-reconciliation.mjs`). Matches statement CSV lines to `/financialMovements`, never to the Books journal, which folds order receipts into day totals, and never posts. It warns only: it does not set `bankReconciled` or `reconciledThrough`, which would start blocking edits on some screens. Kill switch: `/config/featureFlags/bankReconciliation` = false.
- Controls/retention: approvals, archive, discrepancy, petty decision, and activity retention callables.
- Reliability/monitoring: `syncOfflinePosSale`, `recordClientTelemetry`.
- Cold-start cost (31 Oct 2026): Cloud Run bills instance start-up, which was ~75% of billed function time. `firebase-admin` Firestore, Messaging and Storage load on first use through `lazyAdminModule` in `src/functions/00-bootstrap-notifications.js`; never `require` them at top level again (`tests/functions-cold-start-check.mjs`). Prefer one trigger per hot path over several triggers on the same path.

## Deployment procedure

1. Run `npm run test:ci` at the project root.
2. Export/verify a current Firebase backup for any rules, Functions, inventory, or finance change.
3. Publish the exact coordinated GitHub file set from the applicable release document.
4. Deploy only changed Firebase targets:

   - Rules: `firebase deploy --only database,storage`
   - One Function: `firebase deploy --only functions:functionName`
   - All Functions: `firebase deploy --only functions`

5. Hard refresh or accept the PWA update, confirm visible build/cache behavior, and run the release smoke test.
6. Record the Git commit, Firebase result, tester, time, and rollback decision in the release evidence.

Do not upload `node_modules`. Functions deployment requires `functions/package.json`, `functions/package-lock.json`, `functions/index.js`, and `functions/lib/` in GitHub/local deployment source.

## Production verification

The release is not fully verified until every pending field in `release-manifest.json` has evidence:

1. v173 production smoke test passes on the cashier device.
2. System Health contains enough live samples to assess launch, cart, Charge, sync, and remote arrival.
3. A Firebase backup is restored into a separate test project and representative financial/inventory records are verified.
4. Role tests cover owner, manager, cashier, kitchen, and finance.
5. Dependencies are reviewed without combining a major upgrade with business behavior changes.

Use `OPERATIONS_RELEASE_RUNBOOK.md`. Change the manifest to `production_verified` only after all verification values are no longer `pending`.

## Known limitations

- JavaScript byte budgets live in one place, `tests/bundle-budgets.mjs`. Tests warn once less than 2.5% of a budget is left and fail above it; guarded source sections (70 KB) and static test modules (50 KB) warn above 95%. Split code rather than raising a ceiling without review.
- Business dates are Manila dates (Asia/Manila, UTC+8, no daylight saving) on every device; the owner often works from Port Moresby (UTC+10). `tests/manila-business-date-check.mjs` blocks new device-local calendar code and checks the date helpers in four time zones across New Year. Display formatting of timestamps (for example `toLocaleString`) still uses the viewing device's time zone, so times read two hours ahead from Port Moresby; reservation calendars pick calendar days in the device's calendar.
- Calendar-year close: Finance Books carries completed years as retained earnings and the balance-sheet year's earlier months as current-year net income (`openingCarry` in `assets/js/books/live-pos.mjs`, browser test `tests/e2e/books-year-end.spec.mjs`). No closing journal is posted; Retained Earnings (3900) is derived.
- Shift cash over/short (Danilo's rule, Sep 2026): the pending variance and every treatment that later resolves it post at the shift's closing date and time (`shiftVarianceTime` in `src/functions/21-review-discrepancy.js`), so a review days later still lands in the day, month and year the drawer was counted; cash physically recovered later posts separately when received (`cash_difference_<id>_<rev>_recovered`). A closed period refuses the review until it is reopened. A shift closing just after midnight belongs to the date it closed. Test: `tests/shift-variance-posting-date-check.mjs`. The Financial Close report assigns a shift's sales to its opening day.
- Two September 2026 optimizations were deliberately held: cache-first service-worker loading (can leave a till on old code; needs the production performance review first) and a Finance Books journal delta cache (every journal writer would need a change stamp; a missed one would show stale amounts).

- Production timing evidence for v173 is pending; local tests cannot prove real cashier-device speed.
- The telemetry schema does not retain individual samples, device segmentation, or percentiles. Client error keys carry the browser error type and source line (for example `js_register_typeerror_l1234`); the message and stack are never stored.
- App Check: staff callables enforce from 28 Oct 2026 (`ENFORCE_APP_CHECK` default `"true"`); the public order path (`ENFORCE_APP_CHECK_ORDERS`) stays in monitor mode and Realtime Database is never enforced. See `APP_CHECK_ENFORCEMENT_RUNBOOK.md` for rollback.
- Some legacy authorized browser writes remain for ordinary operational nodes; protected inventory/financial authority is server-side, but future hardening can move more commands behind Functions.
- The source still contains large native JavaScript modules, especially POS/register/analytics. They are lazy-loaded, but further splitting should be driven by measured regressions, not cosmetic architecture goals.
- The workspace contains sensitive/private backup and business files. `.gitignore` protects them only if Git operations honor it; never use broad manual upload.
- GitHub static hosting and Firebase are separate deployments; a green frontend workflow does not prove Firebase rules/Functions are current.

## Validation and recovery

- Full gate: `npm run test:ci`.
- Release consistency only: `npm run test:release`.
- Firebase rules only: `npm run test:rules`.
- Repository safety only: `npm run test:safety` (fully enforced in an actual Git checkout/CI).
- Rollback must restore coordinated HTML, modules, service worker, Functions, and rules appropriate to the release. Never roll back only one tightly coupled file.

## Continuation rules for Claude

1. Read `CLAUDE.md`, this handoff, `release-manifest.json`, and the latest relevant ADR/release note.
2. Inspect the actual files before editing and preserve user changes.
3. Discuss major features first; implement accepted changes in small coordinated releases.
4. Prefer server authority, bounded reads, idempotency, and traceability over convenience.
5. Every financial number must identify its source document/movement.
6. Give Danilo exact GitHub and Firebase file/command lists after each build.
7. Update this handoff and manifest only when the underlying source or verified deployment truth changes.
