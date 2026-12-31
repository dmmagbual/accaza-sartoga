/* AP 0.9 and AP 1.5 — a purchase record is written by the server only.

   Until 31 Dec 2026 the Purchases screen wrote the record itself, so the rule had to allow a create and
   the screen's own retry. savePurchase now saves the whole purchase (functions bypass database rules), so
   no login, however senior, may create, change or delete a purchase, a stock receipt or a usage record
   directly. tests/rules-ownership-check.mjs proves this against the emulator.
*/
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.join(import.meta.dirname, '..', 'database.rules.json');
const raw = fs.readFileSync(rulesPath, 'utf8');
// The file is JSON with // comments, so strip whole-line comments before parsing.
const parsed = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
const node = (parsed.rules || {}).purchaseInvoices;
const failures = [];

for (const list of ['purchaseInvoices', 'stockReceipts', 'internalUsage']) {
  const rule = (parsed.rules || {})[list];
  if (!rule) { failures.push(`${list} rules are missing.`); continue; }
  if (rule['.write'] !== false || rule.$id) failures.push(`${list} must be closed to every client write.`);
}
if (!node || !Array.isArray(node['.indexOn']) || !node['.indexOn'].includes('supplierId')) failures.push('the purchaseInvoices indexes must be preserved.');
if (!String(node && node['.read']).includes("child('purchases').val() === true")) failures.push('the Purchases permission must still read the list.');
if (!String((parsed.rules.inventoryBatch || {}).$id['.write']).includes("!data.exists() && !newData.child('invoiceId').exists()")) failures.push('a client may add an opening lot, never one that claims to come from a purchase.');

if (failures.length) {
  console.error('Purchase record rules check failed:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('PASS: purchases, stock receipts and internal usage are written by the server only.');
