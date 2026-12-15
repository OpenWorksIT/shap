# Usage billing

For a business that runs a service for its clients and bills them for what they use each month,
and pays its own supplier for the same: a claims connection, a messaging gateway, an API. The
service counts what each client used and, once a month is over, sends the month to Shap. Shap
invoices the client for it, and lines the supplier's invoice up with what came in.

Switched off until it's wanted: **Settings → What you use → Usage billing**. It lives in the
business's own Shap (not the demo company, and not a client's books kept in Shap Accountant), and
shows under **Quotes & invoices → Invoices**.

## Sources and their keys

A **source** is one service for one client. The owner adds it (with their password): the client,
a name for it, and

- **the supplier's reference for this client**, what the supplier's invoice calls them (an account
  or practice number), for the check below;
- **a fixed line each month**, if the business charges one for running the service (before VAT);
- whether each month's invoice is **issued and emailed** to the client, or **left as a draft** to
  look at first. Issued and emailed, it goes out as soon as the month comes in, on the service's
  counts (with VAT at the standard rate, for a business registered for it), without anyone checking it first: the screen says so,
  and that what it says is the owner's to answer for (terms 3.1 and 3.3). A client abroad, or any
  other VAT treatment, is for leaving the invoices as drafts.

Shap shows the source's **key** once. It goes in the service's settings; Shap keeps only a
fingerprint of it, so a lost key is replaced (**Make a new key**: the old one stops at once). A
source that's stopped refuses its key.

## What a service sends

Once a month is over, the service sends it, with its key:

```
POST /api/usage/month
Authorization: Bearer usage.<key>
Content-Type: application/json

{ "month": "2027-03", "lines": [ { "kind": "claim", "count": 412 }, { "kind": "reversal", "count": 3 } ] }
```

- `kind` is the service's own short name for a kind of usage (lower case letters, digits, `_`, `.`
  and `-`); each kind once in a month; counts are whole numbers, at most 1 000 000 (what an invoice
  line holds). A kind with a count of 0 is the same as a kind not sent.
- **201** `{ "received": true }`: kept, and the invoice made (below).
- **200** `{ "received": true, "already": true }`: the same month with the same counts came in
  already. Sending a month until Shap confirms it is safe.
- **409** `month_differs`: that month came in already with other counts. A month that's over
  doesn't change: put it right with the client by a credit note or another invoice.
- **409** `month_not_over`: send a month once it's over (a month of the business's calendar, South
  African time). Months more than two years back are refused.
- **401** `usage_key`: the key is wrong, was replaced, or its source is stopped. **403**
  `usage_off`: usage billing is switched off; send the month again later.

The route reads at most 16 KB, and is rate limited. It's the only route that takes a key instead of
a session (`USAGE_PATHS`, `packages/shared/src/usage.ts`); the security tests and the penetration
test check that a session gets nothing there.

## The invoice

Made as soon as the month comes in, dated that day, for the source's client:

- the fixed line, if there is one, named for the month;
- each kind used, as a line of its count at its price: the price for that kind from the price
  list on the month's last day (an earlier price applies until a later one starts);
- VAT as on any invoice (`vat.ts`), prices before VAT.

Issued and emailed when the source says so; else a draft. It stays a draft, and the month says
why, when a kind has no price (the line is left out) or when the client lacks what a tax invoice
needs (the draft is kept: put it right and issue it). When the day it's dated is in a closed
period, no invoice is made, and the month says so: reopen it and press **Make the invoice**. A month with nothing used and no fixed line has no invoice. Deleting a month's draft
leaves the month free to invoice again. The months, as they came in, aren't changed or deleted
(the database holds them to it).

Each month's invoice is an ordinary invoice: payments, statements, reminders and the books treat it
the same.

**At a year end** the last month (or more) of usage is invoiced after it, dated the day it came in
(VAT's time of supply). The revenue and the supplier's cost belong to the year the service was used
(IFRS for SMEs 23.14): the statements' checks list the months up to the year end invoiced after it,
or still drafts, and any active source that hasn't sent the year end's month, with the supplier's
cost for them at the price list's cost, for the accountant to accrue. The revenue policy says usage
is recognised in the month it was used. Shap shows the revenue gross: whether reselling a
supplier's service makes the business its principal or its agent is the accountant's judgement
(docs/IFRS.md).

## Prices

**Add a price**: the kind (as the service sends it), what the invoice calls it, the day it starts,
the price to the client before VAT, and, for the check and for the supplier's cost of usage up to a
year end (the statements' accrual item), what the supplier charges for each and what the supplier's
invoice calls it. The same kind and day again changes that price. Invoices
already made don't change. At most 500 prices are kept (take away old ones first).

## Checking the supplier's invoice

**Check a supplier's invoice**: choose the month and the supplier's breakdown as a CSV with a header
row, with a column for the client (reference or account), one for what was used (type), one for how
many (count) and, if it has one, the amount. Shap lines each row up with what came in, by the
source's supplier reference and by kind (the price list's name for it at the supplier, or the kind
itself), and shows each client and kind: what came in, what the supplier billed, what that comes to
at the supplier's price in the price list, and the supplier's own amount. The counts decide whether a
line agrees; the amounts are beside them (the supplier's may include VAT or a discount). It changes
nothing: capture the supplier's invoice as any cost. A heading that is exactly a column's word is
taken first (so "Practice number" is the client's, not the count), no column is read twice, two
sources with the same reference and kind are added together, and a file holds at most 20 000 rows.

## Who may

| | |
|---|---|
| Add a source, change it, make a new key | The owner |
| Prices, make a month's invoice | Make and change quotes and invoices (`documents.edit`) |
| See it all, check a supplier's invoice | See quotes and invoices (`documents.view`), and the accountant |

Everything is in the audit log: each month that came in, each invoice made, each price, each key.

## What comes in

The month's counts per kind, from the service, for a client the business already invoices. Nothing
about the client's own customers.
