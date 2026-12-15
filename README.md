<img src="docs/brand/shap-icon.svg" alt="" width="72" align="left">

# Shap

**Jobs, labour, quotes, invoices and the books for a small South African contractor.**
Free and open source. It runs on your own VPS, and you open it on your PC or phone.

<br clear="left">

Shap is a free service from OpenWorks IT, who are not accountants, auditors or tax practitioners.
Its tax figures, scores and forecasts are estimates worked out from what's captured, not advice:
check them with your accountant or SARS. For a one-person business on a phone, there's
[Shap Pocket](https://github.com/OpenWorksIT/shap-pocket).

Shap replaces the job spreadsheet + invoicing package combination with one place that knows how
they fit together. When you log a day's work against a job, the job's profit, the worker's pay
and the books all update. Invoice the job, and its costs move into cost of sales in the same month.
The name is the shaka: thumb and pinky out, *shap, all good*.

| Home | A job: quoted, spent, invoiced | Log a crew day on a phone |
|---|---|---|
| ![Home](docs/screenshots/home.png) | ![Job](docs/screenshots/job.png) | ![Log](docs/screenshots/phone-log.png) |
| **Income statement by month** | **A worker's month-by-month** | **Quote from a parts plan** |
| ![Trade statement](docs/screenshots/trade-statement.png) | ![Worker](docs/screenshots/worker.png) | ![Quote](docs/screenshots/quote.png) |
| **Trading names** | **Agreeing a year to the accountant** | **Provisional tax estimate** |
| ![Trading names](docs/screenshots/trading-names.png) | ![Year end](docs/screenshots/year-end.png) | ![Provisional tax](docs/screenshots/provisional-tax.png) |

*(Screenshots show the fictional demo company.)*

## What it does

- **Log screen for site.** Log the crew's day in one go: tap the workers, pick the job, or pick a
  type of general work (yard, quoting, fetching stock). If you're not sure, choose *Sort later*.
  Days without a job wait in an **Allocate** list, so labour doesn't fall through the cracks, and
  until they're allocated they count as a running cost. Add a cost with a photo of the slip, or pay
  a worker. It installs to the phone's home screen.
- **Jobs.** Each job shows quoted, spent and invoiced side by side, split into labour, materials
  and demo, with gross profit, margin, what's been received and days worked. Plan the parts a job
  needs, tick them off as you buy them, and turn the plan into a quote with your mark-up.
- **Workers.** Day rate and allowance per worker. Days, wages, allowances, earned, paid and
  saved/(advance) by month and year, plus a per-job breakdown. **Savings** you hold for a worker
  are kept as a memo, separate from the company's money. Staff on the *Site staff* profile log
  days at the worker's rate without seeing any money. Workers reminds you, from the days logged,
  where labour law comes in (the national minimum wage for every worker; PAYE and the
  Compensation Fund on employees' pay; UIF and the BCEA's working-hours and leave rules from 24
  hours a month), but doesn't work out PAYE, UIF or the Compensation Fund on day wages and isn't
  advice: see [docs/CASUAL_LABOUR.md](docs/CASUAL_LABOUR.md).
- **Payroll** (optional). Employees on a monthly salary: pay runs with PAYE, UIF and SDL on SARS's
  tables, payslips, the EMP201 each month and paying it, and dividends with dividends tax withheld.
- **People who sign in.** Everyone signs in as themselves: the owner, the accountant (read only),
  or staff who do only the jobs ticked for them, from a profile (Teller, Admin, Site staff, or one
  you make) changed for them if need be. Change a profile and everyone on it has the change at
  once. See docs/PEOPLE.md.
- **Quotes and invoices.** You can change them at any time, even after sending. Lines are
  labour, materials, demo or other. *Charge job costs* adds what a job has cost and not yet been
  invoiced, plus your mark-up. A quote becomes an invoice in one tap. PDFs can be shared to
  WhatsApp from the phone or emailed. Payments are recorded against invoices, so you see paid,
  part paid and overdue at a glance. A deposit (a percentage or an amount) shows on the quote and
  the invoice asks for it first. An invoice the client won't finish paying can be marked
  delinquent: the rest is written off as a bad debt. VAT can be switched on if you register.
- **Trading names.** One company, several names on the door: each has its own logo, colour,
  contacts and bank details on the PDF. A job, client, quote or invoice goes out under any of
  them; numbering, workflows and the books are shared.
- **Accounts.** Income statement (totals or **by month**, like a Trade Statement), balance sheet,
  trial balance, general ledger per account, journals, an **asset register** with monthly
  depreciation and disposal, **balance checks** against bank, card and loan statements with
  one-tap adjustments, **locks** (month end for a business that sells, by hand or by itself; closed
  years; reopening with a reason, by whoever is allowed: see [docs/LOCKS.md](docs/LOCKS.md)), and
  CSV exports for your accountant. An
  *accountant* login can read and export everything but change nothing.
- **Cash-flow forecast and budgets.** The next 13 weeks of money in and out, week by week, from
  what's in the books: invoices and supplier bills on their due dates, salaries and the EMP201 as
  last month, day wages at their recent average, the VAT owing on the next VAT201, and the costs
  that come every month. An estimate to plan with, not advice. Budgets: each income and cost
  account's twelve months for a financial year (typed in, spread from a year's total, or started
  from last year's figures up or down by a percentage) against what the books show to date. The
  owner sets the budget; anyone who reads the books sees it.
- **Home.** What's owed and owing, the money in the bank and till (as the statements count cash)
  and what the cards owe, how many days clients take to pay and you take to pay supplier bills,
  the gross margin month by month, and some of the returns coming up: the VAT201, the EMP201,
  turnover tax and dividends tax payments, CIPC's annual return (from the date of incorporation)
  and the Compensation Fund's return of earnings when the Fund's dates are in Shap's tables. Rough
  guides and reminders from what's captured, not advice: Shap files nothing.
- **Bank statements.** Import a bank or card statement as CSV, OFX (OFX or QFX, as most South
  African banks' internet banking exports) or QIF, and Shap reconciles it: each line
  is matched to what you captured, including a slip captured item by item against the one total
  on the statement, and costs not yet matched to a payment take the statement's account. Bank
  fees and debit orders you never captured become costs in one click (the cost type guessed from
  how you captured that supplier before); client payments are recorded against their invoice;
  transfers between your own accounts are booked; and anything unticked is left off. **Rules**
  remember what you do with a line ("lines that say ENGEN are Petrol"), so next time it comes
  ready; nothing posts until you tick it.
- **Sales and inventory** (optional). A Sales tab for selling over the counter: a quick item
  list (a barcode scanner, or the phone's camera on Chrome for Android, finds an item by its
  code; the browser reads it on the phone), the money into the till or bank, every sale a tax invoice in the same numbers as the
  rest (a walk-in's the abridged one), VAT by line, refunds, and a business customer's details
  added afterwards. With inventory: stock at weighted average cost, supplier
  invoices (short supplied claimed back), returns and credit notes, stock takes with reasons, and
  each item's whole history. See [docs/SALES_AND_STOCK.md](docs/SALES_AND_STOCK.md).
- **From Sorted** (for a practice that runs Sorted, OpenWorks' practice software). Paste in the link
  the practice makes in its Sorted, and the patients' side of its books comes in by itself every
  few hours: invoices and credit notes (fees by discipline, and their VAT, on the VAT201),
  payments (in accounts of their own until the bank statement shows them arrive) and write-offs,
  each day checked against Sorted's own totals. Never a patient's name, ID or membership number, contact details or diagnosis. See
  [docs/SORTED.md](docs/SORTED.md).
- **Usage billing** (optional). For a service the business runs for its clients: the service sends
  each client's month once it's over, with that client's key, and Shap invoices the client at the
  prices set here (issued and emailed, or a draft to look at first), and checks the supplier's own
  invoice against what came in. See [docs/USAGE.md](docs/USAGE.md).
- **Annual financial statements** (optional). Drawn up from the books under the IFRS for SMEs
  Accounting Standard, compiled and signed by the accountant (in Shap or on paper), approved by
  the directors, and the year is closed: a close corporation's with its accounting officer's
  report, and the public interest score worked out. Every decision is checked against the standard
  in [docs/IFRS.md](docs/IFRS.md). See [docs/STATEMENTS.md](docs/STATEMENTS.md).
- **Year end and tax.** Type in the accountant's figures from the annual financial statements and
  Shap posts one adjustment per account, so that year's statements match and the next year opens
  from the agreed balances; whatever doesn't tie up shows in Suspense. A **provisional tax**
  estimate projects this year to twelve months next to last year, with the SARS small business
  corporation table. The **tax pack** puts a year's tax figures (income tax, VAT201s, payroll,
  dividends, assets) in one PDF for your accountant. Every tax figure is an estimate to check.
- **Import your tracker.** Upload the Excel project tracker (Per Project, Costs, Wages List…) and
  Shap brings across clients, jobs, invoices and payments, costs, workers, days, wage payments and
  savings. It checks every job against *Per Project* and every month against the *Trade Statement*,
  and can agree a closed year to its trial balance. See [docs/importing.md](docs/importing.md).
  Costs with a blank account come in as *not captured yet* rather than guessed, and are ticked
  off in batches later. Client details come across from an Invoice Ninja client export, matched
  to the tracker's client codes with a list you check first.
- **More than one company.** A friend's business can run on the same server with its own
  database, login and address ([deployment](docs/deployment.md#another-company-on-the-same-server)).
  A **test server** fills its books with a year and more of made-up data for any setup, for trying
  Shap out or checking its figures, and wipes them again ([docs/TEST_SERVER.md](docs/TEST_SERVER.md)).
  A **company file** carries a whole setup (trading names, logos, clients, agreed year ends)
  from one server to another.
- **Shap Accountant** (optional). For an accounting, bookkeeping or tax practice: the practice's
  own Shap keeps its clients' books too, each in a database of its own, with one list of the
  clients, what Shap's checks found in each and some of the returns coming up. It needs a server of
  its own. See [docs/ACCOUNTANT.md](docs/ACCOUNTANT.md).

### How the books work

Nothing is double-entered. The general ledger is a **live view** over what you capture:

| You record | The books |
|---|---|
| Invoice issued | Debtors up; revenue by labour / materials / demo; VAT if registered |
| Payment received | Bank (or wherever it went) up; debtors down |
| Cost | Its type's account (fuel, insurance, small tools…), paid from a bank, card, cash or *paid personally* |
| Labour day | Wages owed to the worker; a job cost, or general labour if not on a job |
| Wage payment | Wages owed down; paid from cash, bank or your pocket |
| Asset | On the balance sheet; depreciated monthly; sold or scrapped with profit or loss |
| Journal | Anything else: loan repayments, money you put in, tax |

Job costs (labour, materials, demo) sit in **Work in progress** until the job is invoiced, then
move to cost of sales on the invoice date. Each month then shows a job's income and its costs
together. Cards and accounts in your own name post to your **owner's loan account**, the same
way a director's loan schedule works. Change where a cost type or payment source posts, and every
past entry moves with it.

## Try it on your PC and phone

Run the test stack on any Linux PC with Docker. A Cloudflare tunnel makes it reachable from your
phone, and it runs next to Steady's and Sorted's test stacks:

```bash
git clone https://github.com/OpenWorksIT/shap && cd shap/deploy/test
./start.sh                                  # fictional demo company
./start.sh --import ~/Documents/tracker.xlsx   # or start fresh with your own tracker
./start.sh --import ~/Documents/tracker.xlsx --company ~/Documents/mine.company.json
```

See [deploy/test/README.md](deploy/test/README.md) for a fixed address and the phone home screen.

## Put it on a VPS

[docs/deployment.md](docs/deployment.md): Docker Compose with Postgres, Shap and Caddy (automatic
HTTPS), two-factor sign-in, and nightly encrypted backups.

## Rather not run it yourself?

[OpenWorks IT](https://openworks.co.za) can host Shap for you on a South African server, bring
your tracker across, keep it updated and backed up, and add what your business needs as it grows.
You pay for the hosting and the looking after, never for a licence, and the code stays open: you
can take your data and run it yourself whenever you like. Ask on
[WhatsApp](https://wa.me/27767689155) or at [info@openworks.co.za](mailto:info@openworks.co.za).

## Develop

You need Node 22+ and PostgreSQL 15+.

```bash
npm install
createdb shap
npm run db:seed -- --i-know-this-is-demo-data   # or: npm run create-owner -- --email you@x.co.za
npm run dev                                     # API on :8080, web app on :5173
```

Demo logins use the password `demo-shap-1`: `owner@example.co.za`, `site@example.co.za`
(staff on the Site staff profile), `teller@example.co.za` (staff on the Teller profile) and
`accountant@example.co.za` (read only).

```bash
createdb shap_test
npm test             # API and import tests against Postgres
npm run typecheck
npm run import -- path/to/tracker.xlsx --dry-run   # read a tracker and list what it found
```

### Code layout

```
apps/server     Fastify API (TypeScript), Postgres via postgres.js, SQL migrations
  migrations/002_ledger.sql   the general ledger as a view over the source records
  src/modules/import          tracker reader and importer (exceljs)
  src/modules/pdf.ts          quote and invoice PDFs (pdfkit, Atkinson Hyperlegible)
  src/modules/reports.ts      trial balance, income statement, balance sheet, ledger, journals, assets
apps/web        React + Vite PWA
packages/shared zod schemas, enums, money and date helpers
deploy/vps      main server: Postgres + app + Caddy
deploy/test     PC test stack with a Cloudflare tunnel (like Steady's and Sorted's)
deploy/backup   pg_dump + restic backups (systemd timer)
```

Built on Fastify, Postgres and a React PWA, with sessions and two-factor sign-in (TOTP with
recovery codes, secrets encrypted at rest, Argon2id passwords), and an append-only audit log.

## How every update is checked

Like an accountant's continuing professional development, every update goes through the CPD
audit before any server or phone takes it ([CPDAUDIT.md](CPDAUDIT.md)): five reviews (security and
privacy with a penetration test, IFRS for SMEs and company law, SARS and tax, accounting and
arithmetic, and the words on screen and what they promise), each by a reviewer that didn't write the
change, the tests and CI, each server checking itself, and the books checking themselves.
Every SARS figure is listed with its source in [docs/SARS.md](docs/SARS.md).

## Security

Found a security problem? Please report it privately rather than in a public issue; see
[SECURITY.md](SECURITY.md).

## If support ends

Shap keeps working on your own server whatever happens to OpenWorks. How every copy would be told,
and what to do, is in [SUNSET.md](SUNSET.md).

## Licence

[GNU AGPL-3.0-or-later](LICENSE). If you run a modified version as a service, you share the
changes.

Built by [OpenWorks IT](https://openworks.co.za).
