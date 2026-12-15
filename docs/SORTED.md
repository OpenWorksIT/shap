# From Sorted: a practice's patients' accounts, in its books

[Sorted](https://openworks.co.za/sorted/) is OpenWorks' practice software for South African clinical
practices. It keeps the patients' accounts: invoices, credit notes, payments, medical aid
remittances and write-offs. The accounting is Shap's. Linked, the patients' side of the practice's
books comes into Shap by itself, day by day: documents and money, never a patient's name, ID or
membership number, contact details or diagnosis.

## Linking

1. In Sorted, the practice manager makes a link (Books → Books settings → Link to Shap). It works
   once, for a few days, and looks like Shap's own: the practice's Sorted address, then `/link#`
   and a code.
2. In Shap, the owner opens **Accounts → From Sorted**, reads what happens (`SORTED_WHAT_HAPPENS`,
   `packages/shared/src/sorted.ts`), pastes the link in and chooses the day the books come in from
   (not in a closed month: usually the first day of a month; no more than two years back, as each
   month is a request to Sorted while the owner waits). Linking again after an unlink carries on from
   the day after the last record that came in, exactly: never over it (Sorted names its records
   afresh for each link, so they'd come in twice), and never later (days would be left out). What
   Sorted says was owed at the start of that day, beyond what the last link brought in (something
   Sorted added on the last day after the last link last asked, say), comes in as the new link's
   opening, against suspense, on its first run only, and From Sorted says so, as the difference to
   find in Sorted and journal to what it was. Every run after compares what Sorted says was owed
   before the first day with what's here, that opening included, so a later change on the last
   link's days is reported, not taken in. When that day hasn't come yet (linking again the day the
   last link stopped), Shap says to link again tomorrow; when it's in a closed month, to reopen it
   first; when it's more than two years back, to tell OpenWorks.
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
| What all the accounts owed at the start of the first day (once, dated that day; not for a link carrying on from an earlier one) | Patients' accounts (Sorted), 1110 | Suspense |
| An invoice | Patients' accounts | Fees by discipline (Sorted), 4110 on (before VAT); VAT |
| A credit note | Fees by discipline; VAT | Patients' accounts |
| A payment | The money account for how it came in (below) | Patients' accounts |
| A medical aid's shortfall the practice accepted (Sorted writes it off as it posts a remittance) | Medical aid shortfalls accepted (Sorted), 4190: it comes off revenue (a lower fee) | Patients' accounts |
| Anything else written off (a bad debt) | Patients' accounts written off (Sorted), 6171 | Patients' accounts |

Fees accounts are made only for Sorted's own disciplines (`SORTED_DISCIPLINES`), named as a person
would write them ("Psychology fees (Sorted)"); anything else goes to "Fees (Sorted)", and From
Sorted says so. An older Sorted that doesn't say why something was written off: a bad debt. Only
Sorted's own words for a discipline, the kind of account (private, medical aid, company) and a way of
paying are kept with a record: anything else Sorted sends there is free text, kept as nothing (a
payment's way as "other", in suspense), and the problem it raises doesn't repeat it.

The money accounts, one for each way Sorted records money coming in, each with a source of its
own so a bank statement line can come from it: cash taken (1061, to bank), card machine takings
(1062), online card payments (1063), EFTs (1064) and medical aid payments (1065). Money waits there
until the bank statement shows it arrive: on that line, **Transfer**, from that account. What's left
in one is money Sorted recorded that hasn't reached the bank.

**The opening balance** goes to suspense: these books already hold those debts somewhere (a
debtors account from before, or opening balances), so once it's matched, a journal moves it there,
and the note on From Sorted goes once suspense is clear. It's dated the first day, so a first day
just after a closed month still brings it in.

**VAT.** Sorted's tax invoices and credit notes are standard-rated supplies: their VAT is in the
VAT account and on Shap's VAT201 (fields 1 and 4, `vat201`, `modules/taxforms.ts`). A write-off
keeps its VAT: Shap doesn't claim the bad-debt relief (VAT Act s22) on Sorted's write-offs, as it
can't tell what part was VAT that was paid over; whether to claim it, and how, is the business's and
its accountant's (a journal). If Sorted charges VAT and this business isn't registered in Settings,
or their VAT numbers differ, From Sorted says so. An invoice at a rate other than the one for its day
(`vatRateOn`) is pointed out, and so is one whose VAT doesn't come to the rate it states (ten cents of
rounding allowed); one without VAT, for a business registered for it, is in no field of the VAT201,
and From Sorted, the VAT201 screen and the books audit (naming the first few, for the year to the
audit's day) say so, for the accountant.

## Closed months

A record dated on or before the lock date is kept but held out of the books, and From Sorted says
how many are waiting, until the month is reopened (then the next time the books come in, it goes
in). A record Sorted changes, moves to another day or no longer has, dated in a closed month, isn't
changed here: From Sorted says so, and reopening the month lets it through.

## Checks

- Each day's records come to Sorted's own totals for the day (invoiced, credited, received,
  written off: `checkDays`), on From Sorted and in the books audit (**From Sorted**).
- The patients' accounts in the books agree with what came in (the books audit).
- What Sorted says was owed before the days it's asked for agrees with what came in before them:
  a change in Sorted further back than `SORTED_LOOK_BACK_DAYS` (a write-off undone months later) is
  a problem on From Sorted each time the books come in, until the two agree (not when a change was
  kept as it came in a closed period that run: that's said already).
- A record Sorted moves into a closed month from a day asked for in another run of days stays where
  it was (said), and isn't taken out by the later run.
- Only Sorted's figures beside a day are kept, and an answer with anything dated outside the days
  asked for, or on a day not on the calendar, is refused.
- The patients' accounts count in Home's debtor days, the cash forecast's money in (30 days after
  each invoice; what's left of the link's opening balance now), and the statements' check of
  invoices more than a year overdue (not the opening balance's, which comes in as one sum).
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
