# Event shifts (booth registers)

A booth register trades beside the café with its own drawer, shift and Z report. Code: `src/functions/20aa-event-registers.js`, `functions/lib/event-register.js`, `src/admin/register/01-events.js` (till), `src/admin/register/02-event-manager.js` (event screens, loaded on demand as `register-events.js`).

## Rules

- **Opening needs no manager** (owner decision, 16 Dec 2026). The server still checks the cashier's login and PIN, staff assignment, event dates, that the notes add up, and that the cash source holds the money. The opening is written to `operationalAudit` with the cashier, amount and source, and shows in Event results.
- **Cash source.** Undeposited Collection posts Dr 1000 / Cr 1001. Café Cash on Hand is a pay-out on the café shift; both drawers are account 1000, so there is no journal. Café note counts may go below zero and then ask for a recount; the amount above the café float is still enforced.
- **Close.** No float stays at the booth. The full count goes to Undeposited Collection.
- **Frozen menu.** Prices and add-ons are fixed for a shift when it opens. The till offers only those add-ons. A sale that still differs is saved at the charged total and listed under POS total checks; it is never refused.
- **Pricing.** Custom prices are per size (a single number on older events covers every size). Percentages round to whole pesos.
- **No signal.** The booth keeps taking cash, GCash, Maya and bank payments. An electronic payment not checked before the signal dropped needs a reference and is saved as `pending` / `manager_only` for the manager's verification queue. The café till stays cash only when offline. Reloading the page without signal is not supported; the browser warns first.
- **Sold out list.** The booth keeps its own list, started from the café's at creation. Assigned cashiers may change it.
- **Editing.** Dates and venue apply to every register of the event. Names are fixed after the first shift. New prices start from the next shift. End selling can be reopened until the register is completed.

## Controls

- The control audit counts every open shift, café and booths, and nets café floats released to booths (`cashTransferCents`), so a booth does not raise a false Cash in Register difference.
- Event results read posted movements: net sales, cost of items sold, expenses, cash over / short. Expenses are picked by date and reference, can be shared, and drop out when their voucher is voided. Tags never post anything.
- One café stock: booth sales deduct from the same stock items.
