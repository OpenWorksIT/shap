-- The e@syFile import file (packages/shared/src/easyfile.ts, docs/SARS.md): what SARS's employer
-- reconciliation asks for beyond what payroll already keeps.

-- The employer's contact person, SIC7 code and street address, as SARS's file takes them.
alter table settings add column if not exists sars_employer jsonb not null default '{}';

-- Each employee's: surname and first names, a passport's country and the date of birth (an ID
-- number has it), home address, contact details, and the bank account they're paid into.
alter table employees add column if not exists tax_details jsonb not null default '{}';

-- Certificate numbers, once given, are kept: the same one for the same employee and
-- reconciliation, never another's (SARS: unique, never reused).
create table if not exists tax_certificates (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete restrict,
  transaction_year int not null,
  month text not null check (month in ('08', '02')),
  number text not null unique check (length(number) = 30),
  created_at timestamptz not null default now(),
  unique (employee_id, transaction_year, month)
);
