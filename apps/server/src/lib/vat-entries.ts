/** The VAT account's entries, each marked as a payment (or refund) or not: for the forecast and SARS's statements. */
import type { Ctx } from '../context.js';

type Db = Ctx['sql'];

/**
 * Each entry's VAT from `from` to `to`, and whether it's a payment or refund (VAT against money: the
 * bank, cash, a card or any account paid from, or the owner's; with nothing else in it but expense
 * or income smaller than the VAT: SARS's interest or a penalty paid with it, or interest on a
 * refund). Balances brought in (opening balances, a trial balance) and the year end's own entries
 * aren't in it. One scan of the ledger, however many lines: no look-up per line, nothing the planner
 * can turn into one. `t` is the VAT account's amount: a payment to SARS positive, VAT owed negative.
 */
export async function vatEntries(db: Db, from: string, to: string) {
  return db<{ t: number; date: string; payment: boolean }[]>`
    select x.t, x.date::text, (x.money and not x.other and x.expense < abs(x.t)) as payment
    from (
      select l.source, l.source_id, l.date, l.amount_cents::bigint as t, a.system_key,
        bool_or(m.is_money) over w as money,
        bool_or(a.type not in ('expense', 'income') and coalesce(a.system_key, '') <> 'vat' and not m.is_money) over w as other,
        coalesce(sum(abs(l.amount_cents)) filter (where a.type in ('expense', 'income') and not m.is_money) over w, 0) as expense
      from ledger l join accounts a on a.id = l.account_id
      cross join lateral (select coalesce(a.statement_line, '') in ('cash', 'bank_overdraft') or coalesce(a.system_key, '') in ('owner_loan', 'paye_payable', 'uif_payable', 'sdl_payable', 'income_tax_payable', 'dwt_payable')
        or exists (select 1 from payment_sources ps where ps.account_id = a.id and ps.kind in ('bank', 'cash', 'card', 'owner')) as is_money) m
      where l.date between ${from}::date and ${to}::date and l.source_id is not null and l.source <> 'year_end'
      window w as (partition by l.source, l.source_id, l.date)
    ) x
    left join journals j on x.source = 'journal' and j.id = x.source_id
    where x.system_key = 'vat'
      and (j.id is null or (j.kind <> 'opening'
        and not (j.kind = 'import' and (j.ledger_import_id is null or exists (select 1 from ledger_imports li where li.id = j.ledger_import_id and li.kind = 'trialBalance')))))`;
}
