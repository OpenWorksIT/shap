-- From 1.34's reviews (CPDAUDIT.md section 7).

-- Leave pay owed, where 057 couldn't make it: its code 2630 was already the business's own account.
select ensure_account('leave_payable', 'Leave pay owed', 'liability', array['2630', '2631', '2639']);

-- A pay line keeps the month's full salary a day's pay is worked from (BCEA s35: leave paid out,
-- unpaid leave, the year end's leave pay), apart from what the month paid, which is lowered for a
-- part month. Final lines from before this keep what they had (their salary as paid); a draft's
-- takes the salary on file where that's more (a part month's draft open across the update).
alter table pay_lines add column if not exists monthly_salary_cents bigint check (monthly_salary_cents >= 0);
update pay_lines l set monthly_salary_cents = case when r.status = 'draft' then greatest(l.salary_cents, e.salary_cents) else l.salary_cents end
from pay_runs r, employees e
where r.id = l.run_id and e.id = l.employee_id and l.monthly_salary_cents is null;

-- The salary on file when the line was made: a draft's full month's salary is that, or the month's
-- pay where that's more, so a raise put on file later (for a later month) doesn't change an earlier
-- month's draft. Drafts open across the update take the salary on file now; final lines don't need it.
alter table pay_lines add column if not exists file_salary_cents bigint check (file_salary_cents >= 0);
update pay_lines l set file_salary_cents = e.salary_cents
from pay_runs r, employees e
where r.id = l.run_id and e.id = l.employee_id and r.status = 'draft' and l.file_salary_cents is null;

-- Whether the owner has given what someone was owed when Shap's leave records for them started
-- (057 started everyone already on payroll on the day it ran, with nothing owed): until then, Leave
-- asks for it.
alter table employees add column if not exists leave_opening_given boolean not null default false;
update employees set leave_opening_given = true
where leave_from is null or leave_from <= start_date or leave_opening_annual <> 0 or leave_opening_sick <> 0 or leave_opening_family <> 0;

-- The medical scheme fees tax credit PAYE took off on each line (SARS's code 4116): the e@syFile file
-- leaves out a certificate whose period had it, whatever the employee's medical aid is now. Lines
-- from before this have none kept (null): it's worked out again from the line when needed.
alter table pay_lines add column if not exists medical_credit_cents bigint check (medical_credit_cents >= 0);
