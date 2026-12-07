-- Shap Accountant (docs/ACCOUNTANT.md): a return on the client list marked as filed. The practice's
-- own record of what it filed (on eFiling, at CIPC or with the Compensation Fund): Shap files
-- nothing and can't see what was. One per client and return (the return's key, as
-- packages/shared practice.ts deadlinesFor names it); undone by deleting it.
create table if not exists practice_filings (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references practice_clients(id) on delete cascade,
  deadline_key text not null check (deadline_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  -- The return as the list named it, and its due date, when it was marked.
  label text not null default '',
  due date not null,
  filed_on date not null,
  reference text not null default '',
  -- Who filed it (a name, as typed: it may be someone outside Shap), and who marked it here.
  filed_by text not null default '',
  note text not null default '',
  recorded_by uuid references users(id) on delete set null,
  recorded_at timestamptz not null default now(),
  unique (client_id, deadline_key)
);
