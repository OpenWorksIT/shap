# People who sign in, and what each may do

**Settings → People who sign in.** Everyone signs in as themselves, and each person is one of these:

- **Owner**: everything, including the settings and the people who sign in.
- **Accountant (read only)**: sees and exports everything, changes nothing but the statements'
  details and the small business corporation answer, and compiles the financial statements
  (docs/STATEMENTS.md).
- **Staff**: does only the jobs ticked for them.

## Profiles

A profile is the jobs one kind of staff does, built once: **Teller**, **Admin** and **Site staff**
come with Shap, and **New profile** adds more (a bookkeeper, a storeman). Each person on staff gets a
profile, and **Adjust for this person** changes it for them alone (a teller who may also refund, an
admin who doesn't see payroll), or **Only what I tick** for someone without a profile.

An accounting practice setting up Shap Accountant (docs/ACCOUNTANT.md, "Setting up a practice") is
offered **Bookkeeper** (opens the clients they're given, to write up their books) and **Practice
manager** (adds clients and chooses who opens each, and how), with **Admin**, and can make its
people's sign-ins there, all at once. Whichever way someone is given a client, they can open it to
compile, and whoever compiles signs the compilation report in their own name (docs/ACCOUNTANT.md, "Who opens
which").

When a profile changes, everyone on it has the change at once (their next tap), except what was
changed for them: Shap keeps a person's changes as what's ticked beyond their profile and what's
taken off it, so those stay as they were. A profile can only be removed once nobody is on it.

## The jobs

The jobs are listed under the headings of the parts of Shap they belong to. A heading (or a job)
that belongs to a part that's switched off isn't shown, and what was ticked there is kept for when
it's back on. Ticking a heading ticks everything under it. Some jobs need another (refunding needs
the sales to be seen): ticking one ticks the other.

| Heading | Job | Needs |
| --- | --- | --- |
| Selling | Sell at the counter (their own sales and their invoices, and adding a walk-in's details to one) | |
| | Refund | See all sales and takings |
| | See all sales and takings | |
| | Change items and prices | |
| Inventory | See stock (quantities and each item's history) | |
| | See what stock cost (cost prices, values, the valuation) | See stock |
| | Supplier invoices, returns and credits | See what stock cost |
| | Count stock | See stock |
| Quotes & invoices | See quotes and invoices | |
| | Make and change them (draft, issue, send, convert, credit notes, monthly invoices, goods back, usage billing's prices and invoices) | See them |
| | Record what's paid on them (payments received, write-offs) | See them |
| | Add and change clients | |
| Jobs | See jobs (and their parts lists, without the money) | |
| | See what jobs make | See jobs |
| | Add and change jobs and their plans (a quote from the plan also needs Make and change quotes) | See what jobs make |
| | Track time on jobs: their own time (the owner's, everyone's), with the billing rate only with See what jobs make or Make and change invoices; time onto an invoice also needs Make and change invoices | See jobs |
| Casual workers | Log days worked (at each worker's rate; their own entries for a day) | |
| | See days worked and wages | |
| | Workers, rates and wages paid | See days worked and wages |
| Costs & bills | Capture slips (no VAT claimed, no bills; their own for a day) | |
| | See all costs (and the slips on them) | |
| | Capture and change any cost (supplier invoices with VAT, bills, splitting, merging, tidying) | See all costs |
| | Pay bills | See all costs |
| | Log trips in the travel logbook | |
| Payroll | See payroll and payslips (not employees' bank details or what SARS's certificates ask of them: their bank account, home address and cellphone, which only whoever runs payroll sees). The business's contact person for SARS goes only to whoever sees payroll, not with the settings everyone else gets | |
| | Run payroll (employees, pay runs, SARS payments) | See payroll |
| Accounts & reports | Reports, VAT201 and the ledger (every report and the books, read only, and the statements; the ledger names each worker's days and wages; the cash-flow forecast and the budgets; without payroll too, the forecast's salaries and EMP201 go on for everyone who hasn't left yet) | See days worked and wages |
| | Bank statements (bring them in, tick off what's captured, and capture what isn't: costs, payments received; so it also lets them delete or merge costs and write off invoices; and the rules that fill in a line) | Reports, Capture and change any cost, Record what's paid |
| | Journals, assets and balance checks | Reports |
| | Close and reopen months and years (month end, the year's lock; reopening takes a reason, kept with the books: docs/LOCKS.md) | Reports |
| Shap Accountant (with the feature on) | Open the clients they're given (each as given: writing up the books, as their owner in Shap, reopening closed periods and recording the client's approval of the statements included; or reading them and compiling the statements, as their accountant: docs/ACCOUNTANT.md) | |
| | Add clients and choose who opens each (every client, themselves included) | Open the clients they're given |

**Always the owner's**: the settings, the people who sign in and their profiles, the year end, tax
estimates, setting the budgets, dividends and profit shares, sending, approving and reopening the financial
statements, moving in from another package, linking a practice's Sorted (Accounts → From Sorted,
docs/SORTED.md), backups and the system. Closing and reopening months
and years is the owner's unless given (above). The audit log is the owner's
and the accountant's.

The profiles Shap starts with:

- **Teller**: sell at the counter, see stock.
- **Admin**: quotes and invoices (make, change, record what's paid), clients, any cost and supplier
  invoices with VAT, pay bills, supplier invoices for stock, the reports, bank statements, all
  sales, days worked and wages.
- **Site staff**: log days worked, capture slips, see jobs (what "site capture" was before 1.23).

## What staff see

The menu shows only the screens someone's jobs open, and the server refuses everything else (each
route says which jobs open it: `requireAccess` in `apps/server/src`). Staff who don't read the
reports see a home of their own (their jobs, one tap away), the company's names and pickers but not
its bank details, numbering or chart of accounts, and only the files they uploaded (or the slips on
the costs, if they see all costs). Someone selling without "See all sales and takings" sees only
their own sales and today's takings from them. Without "See what stock cost", stock is in
quantities only. A job (its client, site address, notes and parts) takes "See jobs"; logging days,
capturing slips or invoicing against one gives the open jobs to pick by name. Time on jobs is
each person's own (whoever makes the invoices sees everyone's unbilled time, to put on them). Without "See payroll", the tax pack and the books audit leave employees'
names and pay out.

## Your accountant

If the business's accountant uses Shap Accountant, the owner links their practice under **Settings
→ People who sign in → Your accountant** (docs/ACCOUNTANT.md, "A client on its own Shap"): they
choose whether the practice reads the books and compiles the statements (as an accountant here,
who also fills in the statements' details and the small business corporation answer) or writes
them up too (as staff with every task but closing and reopening months), and make a link that
works once, for a week. The practice's people open the books from their own Shap, each time with a
sign-in that works once, and are then in for 8 hours at most; they're never in the people list
here, never sign in with a password, and are named in the audit log with their practice. Their
practice asks this Shap to take them out when it takes their access away (and is told if it
couldn't). **Unlink** takes them all out at once; to
change what the practice may do, unlink and make a new link.

## Engagement letters and working papers (Shap Accountant)

In a practice, anyone given a client (Who opens it) sees its engagement letters and working papers,
raises and answers review notes, and ticks accounts and signs the year off as reviewed. Ticking an
account as prepared, and the year's prepared sign-off, are for whoever writes up the client's books.
Letters are made, sent, recorded as accepted and ended by whoever manages the practice's clients
(**Add clients and choose who opens each**). A review note is cleared by whoever raised it, a tick
or a sign-off taken back by whoever gave it; an owner does any of these, and only an owner signs off
as the engagement partner (docs/ACCOUNTANT.md, "Engagement letters and working papers").

## How it's checked

`apps/server/test/access.test.ts` tries every route for every job: each job (with what it needs)
opens exactly the routes that name it and nothing else, and someone with nothing ticked gets
through no door at all. The penetration test (`deploy/test/pentest.mjs`) signs in as site staff and
as a teller from the demo company and tries every route over HTTP.
