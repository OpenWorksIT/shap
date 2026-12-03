-- A practice's Sorted, linked (docs/SORTED.md, modules/sorted.ts): Sorted keeps the patients'
-- accounts; what it sends for each day (invoices, credit notes, payments, write-offs) is kept here
-- as it was sent, and the ledger reads it, as it reads the documents captured here.

create table sorted_links (
  id uuid primary key default gen_random_uuid(),
  -- The practice's Sorted (an origin) and its name, as Sorted gave it.
  base_url text not null,
  practice_name text not null,
  -- The credential Sorted gave for the link, sealed (lib/crypto.ts); gone once unlinked.
  credential text,
  -- The first day its books come in from.
  starts_on date not null,
  -- The patients' accounts in these books (sorted_debtors, made when the link is): the ledger
  -- reads it from here, not through sys_account, which the planner folds to a constant (019) and
  -- a session that planned before the account existed would keep as nothing.
  debtors_account_id uuid not null references accounts(id),
  linked_by uuid references users(id),
  linked_at timestamptz not null default now(),
  unlinked_at timestamptz,
  unlinked_by uuid references users(id),
  -- The last time Shap asked, the last time it brought the books in, and how far.
  tried_at timestamptz,
  brought_at timestamptz,
  brought_through date,
  -- What the last time found that needs a person, in words (each { level, text }).
  problems jsonb not null default '[]',
  -- Sorted's own health answer: its version, VAT registration, lock date, what its check finds.
  health jsonb
);
-- One Sorted at a time.
create unique index sorted_links_live on sorted_links ((true)) where unlinked_at is null;

create table sorted_entries (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references sorted_links(id),
  kind text not null check (kind in ('opening', 'invoice', 'credit_note', 'payment', 'write_off')),
  -- Sorted's own key: an invoice's or credit note's number, a payment's or write-off's id.
  key text not null,
  date date not null,
  -- The invoice a credit note, payment or write-off is against.
  invoice text not null default '',
  -- private, medical_aid or company (an invoice); the discipline (an invoice or credit note).
  account_kind text not null default '',
  discipline text not null default '',
  -- How a payment came in (SORTED_METHODS).
  method text not null default '',
  excl_vat_cents bigint not null default 0,
  vat_cents bigint not null default 0,
  vat_rate_bp int not null default 0,
  -- Never below nothing, but for the opening balance (patients in credit).
  total_cents bigint not null,
  -- The other side in these books: the fees account, the money account, written off, suspense.
  account_id uuid not null references accounts(id),
  -- Dated in a closed month or VAT period when it came: kept, but not in the books until reopened.
  held boolean not null default false,
  came_at timestamptz not null default now(),
  unique (link_id, kind, key),
  check (total_cents >= 0 or kind = 'opening'),
  check (kind not in ('invoice', 'credit_note') or total_cents = excl_vat_cents + vat_cents)
);
create index sorted_entries_date on sorted_entries (link_id, date);

-- Sorted's own totals for each day it sent: what the entries for that day come to (the audit).
create table sorted_days (
  link_id uuid not null references sorted_links(id),
  date date not null,
  totals jsonb not null,
  came_at timestamptz not null default now(),
  primary key (link_id, date)
);

-- The ledger as 040 left it, and Sorted's entries (not held): the patients' accounts against the
-- fees and VAT, the money accounts, what was written off, and the opening balance in suspense.
create or replace view ledger_detail as
select * from ledger_core
union all
select d.written_off_on, sys_account('bad_debts'), d.written_off_cents - w.vat, 'write_off'::text, d.id,
       'Written off: invoice ' || d.number, d.project_id, d.client_id, null::uuid
from documents d
cross join lateral (select case when d.written_off_vat_relief then bad_debt_vat(d.id, d.written_off_cents, d.vat_rate_bp, d.vat_cents, d.total_cents) else 0::bigint end as vat) w
where d.kind = 'invoice' and d.status = 'issued' and d.written_off_on is not null and d.written_off_cents - w.vat <> 0
union all
select d.written_off_on, sys_account('vat'), w.vat, 'write_off'::text, d.id,
       'VAT claimed back on bad debt: invoice ' || d.number, d.project_id, d.client_id, null::uuid
from documents d
cross join lateral (select case when d.written_off_vat_relief then bad_debt_vat(d.id, d.written_off_cents, d.vat_rate_bp, d.vat_cents, d.total_cents) else 0::bigint end as vat) w
where d.kind = 'invoice' and d.status = 'issued' and d.written_off_on is not null and w.vat <> 0
union all
select d.written_off_on, sys_account('receivables'), -d.written_off_cents, 'write_off'::text, d.id,
       'Written off: invoice ' || d.number, d.project_id, d.client_id, null::uuid
from documents d
where d.kind = 'invoice' and d.status = 'issued' and d.written_off_on is not null and d.written_off_cents <> 0
union all
select d.issue_date, sys_account('revenue_' || l.category), sum(l.line_total_cents)::bigint, 'credit_note'::text, d.id,
       'Credit note ' || d.number, d.project_id, d.client_id, null::uuid
from documents d join document_lines l on l.document_id = d.id
where d.kind = 'credit_note' and d.status = 'issued'
group by d.id, d.issue_date, d.number, d.project_id, d.client_id, l.category
having sum(l.line_total_cents) <> 0
union all
select d.issue_date, sys_account('vat'), d.vat_cents, 'credit_note'::text, d.id, 'VAT on credit note ' || d.number, d.project_id, d.client_id, null::uuid
from documents d where d.kind = 'credit_note' and d.status = 'issued' and d.vat_cents <> 0
union all
select d.issue_date, sys_account('credit_clearing'), -d.total_cents, 'credit_note'::text, d.id, 'Credit note ' || d.number, d.project_id, d.client_id, null::uuid
from documents d where d.kind = 'credit_note' and d.status = 'issued' and d.total_cents <> 0
union all
select bp.date, sys_account('payables'), bp.amount_cents, 'bill_payment'::text, bp.id,
       'Paid bill: ' || c.description || case when c.supplier <> '' then ' – ' || c.supplier else '' end, c.project_id, null::uuid, null::uuid
from bill_payments bp join costs c on c.id = bp.cost_id
union all
select bp.date, s.account_id, -bp.amount_cents, 'bill_payment'::text, bp.id,
       'Paid bill: ' || c.description || case when c.supplier <> '' then ' – ' || c.supplier else '' end, c.project_id, null::uuid, null::uuid
from bill_payments bp join costs c on c.id = bp.cost_id join payment_sources s on s.id = bp.source_id

-- Refunds: a credit note paid back in money, out of the till or the bank
union all
select rf.date, sys_account('credit_clearing'), rf.amount_cents, 'refund'::text, rf.id, 'Refund: credit note ' || d.number, d.project_id, d.client_id, null::uuid
from refunds rf join documents d on d.id = rf.credit_note_id
union all
select rf.date, s.account_id, -rf.amount_cents, 'refund'::text, rf.id, 'Refund: credit note ' || d.number, d.project_id, d.client_id, null::uuid
from refunds rf join documents d on d.id = rf.credit_note_id join payment_sources s on s.id = rf.source_id

-- Stock: each movement at cost, the inventory against the other side (stock purchases clearing,
-- a claim against the supplier, cost of sales, stock losses, or the opening balances)
union all
select m.date, sys_account('inventory'), m.value_cents, 'stock'::text, m.id, 'Stock: ' || i.description || ' (' || m.kind || ')', d.project_id, d.client_id, null::uuid
from stock_moves m join items i on i.id = m.item_id left join documents d on d.id = m.document_id
where m.value_cents <> 0
union all
select m.date, sys_account(m.contra), -m.value_cents, 'stock'::text, m.id, 'Stock: ' || i.description || ' (' || m.kind || ')', d.project_id, d.client_id, null::uuid
from stock_moves m join items i on i.id = m.item_id left join documents d on d.id = m.document_id
where m.value_cents <> 0

-- Stock invoiced but not delivered: owed back by the supplier, out of stock purchases clearing
union all
select c.date, sys_account('supplier_claims'), c.value_cents, 'stock_claim'::text, c.id, 'Short supplied: ' || i.description || case when c.supplier <> '' then ' – ' || c.supplier else '' end, null::uuid, null::uuid, null::uuid
from stock_claims c join items i on i.id = c.item_id where c.kind = 'short'
union all
select c.date, sys_account('stock_clearing'), -c.value_cents, 'stock_claim'::text, c.id, 'Short supplied: ' || i.description || case when c.supplier <> '' then ' – ' || c.supplier else '' end, null::uuid, null::uuid, null::uuid
from stock_claims c join items i on i.id = c.item_id where c.kind = 'short'

-- A claim settled: by the supplier's credit (out of stock purchases clearing, where the credit
-- landed) or written off; the part of a credit beyond any claim lowers the cost of sales.
union all
select x.date, case when x.kind = 'write_off' then sys_account('stock_losses') else sys_account('stock_clearing') end, x.amount_cents,
       'stock_claim'::text, x.id, case x.kind when 'credit' then 'Supplier credit on a claim' when 'write_off' then 'Claim written off' else 'Supplier discount on stock' end, null::uuid, null::uuid, null::uuid
from stock_claim_settlements x
union all
select x.date, case when x.kind = 'discount' then sys_account('cos_goods') else sys_account('supplier_claims') end, -x.amount_cents,
       'stock_claim'::text, x.id, case x.kind when 'credit' then 'Supplier credit on a claim' when 'write_off' then 'Claim written off' else 'Supplier discount on stock' end, null::uuid, null::uuid, null::uuid
from stock_claim_settlements x

-- Sorted (docs/SORTED.md): an invoice puts what the patient owes on the patients' accounts, the
-- fees (before VAT) on its discipline's account and its VAT on the VAT account; a credit note the
-- other way; a payment moves it from the patients' accounts to the money account for how it came
-- in; a write-off to what was written off; the opening balance against suspense, to sort out.
union all
select e.date, l.debtors_account_id,
       case when e.kind in ('invoice', 'opening') then e.total_cents else -e.total_cents end,
       'sorted'::text, e.id,
       'Sorted: ' || case e.kind when 'invoice' then 'invoice ' || e.key when 'credit_note' then 'credit note ' || e.key || ' on ' || e.invoice
         when 'payment' then 'payment on ' || e.invoice when 'write_off' then 'written off on ' || e.invoice else 'owed when the link started' end,
       null::uuid, null::uuid, null::uuid
from sorted_entries e join sorted_links l on l.id = e.link_id where not e.held and e.total_cents <> 0
union all
select e.date, e.account_id,
       case e.kind when 'invoice' then -e.excl_vat_cents when 'credit_note' then e.excl_vat_cents when 'opening' then -e.total_cents else e.total_cents end,
       'sorted'::text, e.id,
       'Sorted: ' || case e.kind when 'invoice' then 'invoice ' || e.key when 'credit_note' then 'credit note ' || e.key || ' on ' || e.invoice
         when 'payment' then 'payment on ' || e.invoice when 'write_off' then 'written off on ' || e.invoice else 'owed when the link started (to sort out)' end,
       null::uuid, null::uuid, null::uuid
from sorted_entries e where not e.held and (case when e.kind in ('invoice', 'credit_note') then e.excl_vat_cents else e.total_cents end) <> 0
union all
select e.date, sys_account('vat'), case e.kind when 'invoice' then -e.vat_cents else e.vat_cents end,
       'sorted'::text, e.id, 'Sorted: VAT on ' || case e.kind when 'invoice' then 'invoice ' else 'credit note ' end || e.key,
       null::uuid, null::uuid, null::uuid
from sorted_entries e where not e.held and e.kind in ('invoice', 'credit_note') and e.vat_cents <> 0;

-- What these tables post changes the books: the report totals are worked out again (019_ledger_totals).
do $$
declare t text;
begin
  foreach t in array array['sorted_entries', 'sorted_links']
  loop
    execute format('create trigger %I after insert or update or delete or truncate on %I for each statement execute function books_changed()',
                   t || '_books_changed', t);
  end loop;
end
$$;
