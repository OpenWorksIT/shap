# Goalposts: what's being worked on

The development list behind the website's goalposts page
([openworks.co.za/shap/goalposts](https://openworks.co.za/shap/goalposts/)): what's being built,
what's next, what's further off, and what isn't planned, each with how hard it looks and why. Keep the two in step:
when something here ships or moves, the page moves with it (and the site's FAQ, "What are you
working on next?"). These are intentions, not promises, and there are no dates.

How hard, roughly:

- **Low**: fits what Shap already has (its tables, screens and checks), a few days.
- **Medium**: something new in the books or a new rule to get right, with its own reviews; a week or
  two.
- **High**: changes how the books, stock or the apps are built underneath; weeks, and it touches
  most of the CPD reviews.

Started in November 2026 from the gaps people named, less what Shap already does.

## Done

| What | Version | How hard it was |
| --- | --- | --- |
| Bank statements as OFX (and QFX) and QIF as well as CSV; rules that fill in a line ("lines that say ENGEN are Petrol") | 1.33 | Low: the reconciliation was there; two parsers and a table of rules |
| Scanning barcodes with the phone's camera (Chrome for Android; a scanner or typing works everywhere) | 1.33 | Low: the browser's own BarcodeDetector reads it on the phone; Shap sends the picture nowhere |
| Home: money in the bank and till, what the cards owe, debtor and creditor days, the gross margin month by month | 1.33 | Low: figures the books already had |
| CIPC annual return and the Compensation Fund's return of earnings on Home and the practice's list | 1.33 | Low: a date and a yes/no in setup and Settings; the Fund's season is in a table the standard update keeps (CPDAUDIT.md section 2), with no date promised |
| A 13-week cash-flow forecast | 1.33 | Medium: from invoices, bills, payroll, day wages, VAT and the monthly costs already found |
| Budgets, month by month, against actual | 1.33 | Medium: a new table and screen; the actuals are the income statement's |

## Being built now

| What | How hard | Why |
| --- | --- | --- |
| Leave balances in payroll, for every kind of leave | Medium | The BCEA's annual, sick and family responsibility leave in their own cycles, maternity, parental, adoption and commissioning parental leave, and unpaid or other leave the business gives: taken and owed, shown on the payslip, and the annual leave pay owed at the year end as a liability in the books (a short-term compensated absence under the IFRS for SMEs) |
| The iPhone app for Shap Pocket | Medium | Built and with Apple for review: the iOS build runs in CI and goes to TestFlight |
| The EMP501's certificates as e@syFile Employer's import file (Shap and Pocket) | Medium | The EMP501's figures are there; SARS's BRS sets the layout and codes, and the employer's and each employee's details SARS asks for are new. Built on develop (docs/SARS.md) |
| SARS's statements of account beside the books (Shap and Pocket), and the forecast taking what's owed from them (Shap) | Medium | Typed in for now: SARS doesn't publish the statement's layout, so reading eFiling's file waits for samples. Built on develop |
| Returns marked as filed on Shap Accountant's client list | Low | The returns are there; the day, the reference and who filed it are the practice's own record. Built on develop (docs/ACCOUNTANT.md) |

## Next

| What | How hard | Why |
| --- | --- | --- |
| Progress claims and retention, for contractors | Medium | Jobs and quotes are there. A claim in stages against the quote, and the retention a client holds back as a debtor of its own until it's released, need a new kind of invoice, an account, and the VAT timing for retention checked with the SARS review |
| Approvals: supplier bills over an amount the owner sets wait for the owner | Low to medium | Bills, roles and access tasks are there; an approval state, a threshold in Settings, and who may approve |
| Purchase orders, turned into supplier invoices when the stock arrives | Medium | Supplier invoices with short supplied are there; an order of its own, in its own numbers, received in part or in full |
| Stock records in Shap Pocket | Medium | The accounting code is shared; the screens and the weighted average cost on the phone, with the same audit |
| A wear-and-tear schedule beside the books' depreciation, as an estimate | Medium | SARS's allowances (s11(e) at Interpretation Note 47's rates, s12C, a small business corporation's s12E) are a table to keep current each year, and each asset's tax value; an estimate for the tax practitioner, like the other tax figures |

## Further off

| What | How hard | Why |
| --- | --- | --- |
| Several stock locations, and serial and lot numbers | High | Changes the stock model everywhere: cost, transfers and stock takes by location, and each unit's history |
| Foreign currency | High | Each invoice and bill in its own currency, the rand amount at the rate of the day for the books and VAT, and exchange differences when it's paid and at the year end |
| A report builder | High | A general way to ask the books anything, safely, for every role. Until then, the CSV exports open in a spreadsheet |
| Manufacturing: bills of materials and production runs | High | Work in progress and the cost of what's made, on top of the stock model |
| Syncing Shap Pocket between devices | High | Pocket has no server, and nothing personal leaves the phone without the owner's yes: syncing needs a way that keeps that (the owner's own Shap, or encrypted end to end) and merges two phones' books |
| Group reporting for related companies | High | Consolidating companies that each have their own database, and taking out what they sell each other |
| Filing returns straight to SARS from Shap Accountant, for a practice's clients | High | Being considered, on hold until OpenWorks IT has a non-profit company (NPC) to run it. No promise, and no date. Until then Shap prepares the figures and the files (the EMP501 file for e@syFile), and the practice files them itself |

## Not planned, and why

| What | Why |
| --- | --- |
| Live bank feeds | They usually go through paid third parties or an agreement with each bank, and the bank data would pass through someone else. That goes against Shap being free and the books being in the owner's hands. Importing the statement file does the same job |
