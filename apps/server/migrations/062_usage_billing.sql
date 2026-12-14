-- Usage billing (docs/USAGE.md, modules/usage.ts): a service the business runs for its clients
-- counts what each client used in a month and, once the month is over, sends it here with that
-- client's key. Shap keeps the month as it came, invoices the client at the prices set here, and
-- checks the supplier's invoice for the service against what came in.

-- One per client per service: the key the service sends (kept only as its hash; gone once
-- replaced), and how its months are invoiced.
create table usage_sources (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id),
  name text not null,
  -- What the supplier calls this client on its invoice (an account or practice number): the check.
  reference text not null default '',
  key_hash text unique,
  -- A fixed line each month (running the service for the client), before VAT.
  fixed_description text not null default '',
  fixed_cents bigint not null default 0 check (fixed_cents >= 0),
  -- Issue and email each month's invoice, or leave it as a draft.
  send boolean not null default false,
  active boolean not null default true,
  last_received_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

-- What each kind of usage is called on the invoice and costs, from a day on (an earlier price
-- applies before it). The cost is what the supplier charges, for the check only.
create table usage_prices (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind ~ '^[a-z0-9][a-z0-9_.-]{0,39}$'),
  label text not null,
  charge_cents bigint not null check (charge_cents >= 0),
  cost_cents bigint not null default 0 check (cost_cents >= 0),
  supplier_name text not null default '',
  from_date date not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (kind, from_date)
);

-- A month as the service sent it, once: a month that's over doesn't change. Its invoice, once
-- made (a draft deleted leaves the month without one, to make again); or why it couldn't be made
-- (a closed period, say), until someone makes it.
create table usage_months (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references usage_sources(id),
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  lines jsonb not null,
  received_at timestamptz not null default now(),
  document_id uuid references documents(id) on delete set null,
  problem text,
  unique (source_id, month)
);

create or replace function usage_month_fixed() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'a month of usage is kept as it came';
  end if;
  if new.source_id <> old.source_id or new.month <> old.month or new.lines <> old.lines or new.received_at <> old.received_at
     or (old.document_id is not null and new.document_id is not null and new.document_id <> old.document_id) then
    raise exception 'a month of usage is kept as it came';
  end if;
  return new;
end $$;
create trigger usage_months_fixed before update or delete on usage_months
  for each row execute function usage_month_fixed();
