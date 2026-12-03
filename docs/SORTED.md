# From Sorted: a practice's patients' accounts, in its books

[Sorted](https://openworks.co.za/sorted/) is OpenWorks' practice software for South African clinical
practices. It keeps the patients' accounts: invoices, credit notes, payments, medical aid
remittances and write-offs. The accounting is Shap's. Linked, the patients' side of the practice's
books comes into Shap by itself, day by day, and never anything about a patient.

## Linking

1. In Sorted, the practice manager makes a link (Books → Books settings → Link to Shap). It works
   once, for a few days, and looks like Shap's own: the practice's Sorted address, then `/link#`
   and a code.
2. In Shap, the owner opens **Accounts → From Sorted**, reads what happens (`SORTED_WHAT_HAPPENS`,
   `packages/shared/src/sorted.ts`), pastes the link in and chooses the day the books come in from
   (not in a closed month: usually the first day of a month).
3. Shap uses the link once (`POST /api/link/shap/redeem` on Sorted), sending this business's name
   and this Shap's address, and gets a credential, kept sealed (`lib/crypto.ts`). The books come in
   at once, and from then on every `SORTED_EVERY_HOURS` hours by themselves (the half-hourly timer,
   `modules/monthly.ts`), or on **Bring it in now**.

Only the owner links, brings in and unlinks, and only in this business's own books (never the demo
company or a client's books kept in a practice). One Sorted at a time.

## What comes in, and where it goes

Shap asks Sorted for its health (its version, whether it charges VAT and its VAT number, how far its
books are locked, and how many things its own accounts check finds), then for the days since it
last asked, `SORTED_DAYS_PER_REQUEST` at a time. It asks again for the last `SORTED_LOOK_BACK_DAYS`
too, for what Sorted adds or takes away late (a remittance posted for an earlier day, a write-off
undone). Each record is kept as it came (`sorted_entries`, migration 058), and the ledger reads it
(`ledger_detail`, source `sorted`):

| Sorted's record | Debit | Credit |
| --- | --- | --- |
| What all the accounts owed the day before the first day (once) | Patients' accounts (Sorted), 1110 | Suspense |
| An invoice | Patients' accounts | Fees by discipline (Sorted), 4110 on (before VAT); VAT |
| A credit note | Fees by discipline; VAT | Patients' accounts |
| A payment | The money account for how it came in (below) | Patients' accounts |
| A write-off | Patients' accounts written off (Sorted), 6171 | Patients' accounts |

The money accounts, one for each way Sorted records money coming in, each with a source of its
own so a bank statement line can come from it: cash taken (1061, to bank), card machine takings
(1062), online card payments (1063), EFTs (1064) and medical aid payments (1065). Money waits there
until the bank statement shows it arrive: on that line, **Transfer**, from that account. What's left
in one is money Sorted recorded that hasn't reached the bank.

**The opening balance** goes to suspense: these books already hold those debts somewhere (a
debtors account from before, or opening balances), so once it's matched, a journal moves it there,
and the note on From Sorted goes once suspense is clear.

**VAT.** Sorted's tax invoices and credit notes are standard-rated supplies: their VAT is in the
VAT account and on Shap's VAT201 (fields 1 and 4, `vat201`, `modules/taxforms.ts`). A write-off
keeps its VAT: Shap doesn't claim the bad-debt relief (VAT Act s22) on Sorted's write-offs, as it
can't tell what part was VAT that was paid over; whether to claim it, and how, is the business's and
its accountant's (a journal). If Sorted charges VAT and this business isn't registered in Settings,
or their VAT numbers differ, From Sorted says so.

## Closed months

A record dated on or before the lock date is kept but held out of the books, and From Sorted says
how many are waiting, until the month is reopened (then the next time the books come in, it goes
in). A record Sorted changes or no longer has, dated in a closed month, isn't changed here: From
Sorted says so, and reopening the month lets it through.

## Checks

- Each day's records come to Sorted's own totals for the day (invoiced, credited, received,
  written off: `checkDays`), on From Sorted and in the books audit (**From Sorted**).
- The patients' accounts in the books agree with what came in (the books audit).
- The VAT account's movement from Sorted is on the VAT201, so the audit's VAT check covers it.
- An answer Sorted sends that doesn't read (its amounts, its dates, its size) is refused whole,
  and the next try starts again from the same day.

## Unlinking

The owner unlinks on From Sorted (Sorted is told) or the practice manager in Sorted. What came in
stays in the books.

## Privacy

What Shap sends Sorted: the link's code, this business's name and this Shap's address, once; then
its credential, asking. What Sorted sends Shap: documents and money (numbers, dates, amounts, VAT,
the kind of account, the discipline, the invoice each payment, credit note and write-off is on, and
a reference for each payment and write-off made for this link alone), never a patient's name, ID
number, membership number, contact details or diagnosis. `.github/hosts.json` lists it.

## Not yet

- Shap Pocket doesn't link to Sorted.
- A Sorted practice's remittance, matched to the bank line by itself (now: Transfer, by hand).
- Sorted's write-offs with their VAT relief.

Tests: `apps/server/test/sorted.test.ts` (a made-up Sorted on a port).
