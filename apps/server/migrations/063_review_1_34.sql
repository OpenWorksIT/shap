-- From 1.34's reviews (CPDAUDIT.md section 7).

-- Leave pay owed, where 057 couldn't make it: its code 2630 was already the business's own account.
select ensure_account('leave_payable', 'Leave pay owed', 'liability', array['2630', '2631', '2639']);

-- A pay line keeps the month's full salary a day's pay is worked from (BCEA s35: leave paid out,
-- unpaid leave, the year end's leave pay), apart from what the month paid, which is lowered for a
-- part month. Lines from before this keep what they had (their salary as paid).
alter table pay_lines add column if not exists monthly_salary_cents bigint check (monthly_salary_cents >= 0);
update pay_lines set monthly_salary_cents = salary_cents where monthly_salary_cents is null;

-- Whether the owner has given what someone was owed when Shap's leave records for them started
-- (057 started everyone already on payroll on the day it ran, with nothing owed): until then, Leave
-- asks for it.
alter table employees add column if not exists leave_opening_given boolean not null default false;
update employees set leave_opening_given = true
where leave_from is null or leave_from <= start_date or leave_opening_annual <> 0 or leave_opening_sick <> 0 or leave_opening_family <> 0;
