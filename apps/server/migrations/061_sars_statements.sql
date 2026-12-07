-- SARS's statements of account (modules/sars-statements.ts, docs/SARS.md): the balance SARS shows on
-- a day for VAT, PAYE (the employer's statement, EMPSA) or income tax, and the last period on it, as
-- the owner reads them off eFiling. Checked against the books on that day; the cash-flow forecast
-- takes what's owed from SARS's own figure (forecast.ts). One per kind and day.
create table if not exists sars_statements (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('vat', 'paye', 'income_tax')),
  statement_date date not null,
  -- What SARS shows owed to it (a credit SARS owes: negative).
  balance_cents bigint not null,
  -- The last period on it: a VAT period's last day, a PAYE month's last day, a year of assessment's.
  last_period date not null check (last_period <= statement_date),
  note text not null default '',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (kind, statement_date)
);
