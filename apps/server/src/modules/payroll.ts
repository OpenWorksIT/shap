/**
 * Payroll: employees on a monthly salary, pay runs with PAYE, UIF and SDL, payslips, what's owed
 * to SARS each month (EMP201) and paying it. Dividends: paying the company's shareholders, with
 * 20% dividends tax withheld.
 *
 * Everything reaches the books as journals the app makes (journals.kind payroll / dividend /
 * sars, linked by source_id). A finalised pay run posts on its pay date:
 *
 *   Salaries (or Director's remuneration)  Dr gross
 *   UIF and SDL (employer)                 Dr employer UIF + SDL
 *     PAYE owed                            Cr PAYE
 *     UIF owed                             Cr employee + employer UIF
 *     SDL owed                             Cr SDL
 *     the bank (or wherever it's paid from) Cr net pay
 */
import { addDays, addMonths, formatDate, formatZar, SDL_THRESHOLD_CENTS, compact, sarsEmployerInput, employeeTaxDetailsInput, isSaId, birthDateFromId, employerProblems, certificateProblems, certificateNumber, easyfileText, FROM_THE_EMPLOYER, latin1, type EasyfileEmployer, type EasyfileCertificate, keptNumber, uifSarsRefFor, payeRefProblem, taxNumberProblem, idNumberProblem, sdlRefFor, dividendInput, dividendTax, financialYear, microDividendTax, dwtDue, emp201Due, employeeInput, employeeLeaveProblem, payLine, payLineInput, payRunInput, sarsPaymentInput, taxYearEnd, type AgeBand, entity, paysOutProfit, payoutWord, dailyRateCents, daysWithin, monthEnd as endOfMonth, formatDays, formatDaysExact, LEAVE_KIND_INFO } from '@shap/shared';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { can, requireAccess, requireRole, userOrThrow } from '../auth.js';
import type { Ctx } from '../context.js';
import type { Db, Tx } from '../db/index.js';
import type { FastifyInstance } from 'fastify';
import { audit } from '../lib/audit.js';
import { assertOpen, centsToCsv, getSettings, q, today, toCsv, freshTotals } from '../lib/books.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { shapFooter, usePdfFonts } from './pdf.js';
import { balancesOn, loadLeave } from '../lib/leave.js';

const idParam = z.object({ id: z.string().uuid() });

interface JournalLine {
  key: string;
  debit?: number;
  credit?: number;
  memo?: string;
}

/** Posts a journal by system account keys, leaving out zero lines. Returns its id. */
async function postJournal(tx: Tx, j: { date: string; description: string; reference?: string; kind: 'payroll' | 'dividend' | 'sars'; sourceId: string; userId: string; lines: JournalLine[] }) {
  const [row] = await tx<{ id: string }[]>`
    insert into journals (date, description, reference, kind, source_id, created_by)
    values (${j.date}, ${j.description}, ${j.reference ?? ''}, ${j.kind}, ${j.sourceId}, ${j.userId}) returning id`;
  for (const l of j.lines) {
    const d = Math.round(l.debit ?? 0);
    const c = Math.round(l.credit ?? 0);
    if (!d && !c) continue;
    const [acc] = await tx<{ id: string }[]>`select id from accounts where system_key = ${l.key} or id::text = ${l.key} limit 1`;
    if (!acc) throw new Error(`No account ${l.key}`);
    await tx`insert into journal_lines (journal_id, account_id, debit_cents, credit_cents, memo) values (${row!.id}, ${acc.id}, ${d}, ${c}, ${l.memo ?? ''})`;
  }
  return row!.id;
}

const sourceAccount = async (db: Db, sourceId: string) => {
  const [s] = await db<{ accountId: string; name: string }[]>`select account_id, name from payment_sources where id = ${sourceId}`;
  if (!s) throw badRequest('Choose where it’s paid from');
  return s;
};

interface EmployeeRow {
  id: string;
  name: string;
  isDirector: boolean;
  salaryCents: number;
  ageBand: AgeBand;
  medicalMembers: number;
  uif: boolean;
  startDate: string;
  endDate: string | null;
  active: boolean;
}

/** Works out one line from the employee and the month's figures. */
function compute(e: EmployeeRow, pay: { salaryCents: number; overtimeCents: number; commissionCents: number; extraCents: number; extraBeforeCents: number }, payDate: string, sdl: boolean) {
  return payLine({ ...pay, payDate, age: e.ageBand, medicalMembers: e.medicalMembers, uif: e.uif, sdl });
}

/**
 * The month's leave on a pay line (docs/LEAVE.md): unpaid leave in the run's month comes off the
 * salary at a day's pay (BCEA s35, never more than the salary), and someone leaving in the month is
 * paid the annual leave they're owed on their last day (s40), as the leave records have it unless
 * the owner gave the days.
 */
export function leaveOnLine(
  leave: Awaited<ReturnType<typeof loadLeave>>[number],
  line: { salaryCents: number; monthlySalaryCents?: number | null; leavePaidOutGiven: number | null },
  period: string,
  runId: string,
) {
  const start = `${period}-01`;
  const end = endOfMonth(start);
  const dpw = leave.terms.daysPerWeek;
  // A day's pay is from the month's full salary, not the month's pay (lowered for a part month), to
  // the cent: the same figure the year end's leave pay owed is worked from.
  const day = Math.round(dailyRateCents(Math.max(line.monthlySalaryCents ?? 0, line.salaryCents), dpw));
  const unpaidDays = Math.round(leave.entries.filter((x) => !x.paid && !x.adjustment).reduce((t, x) => t + daysWithin(x, start, end, dpw), 0) * 100) / 100;
  const unpaidCents = Math.min(line.salaryCents, Math.round(unpaidDays * day));
  const leaving = Boolean(leave.terms.endDate && leave.terms.endDate >= start && leave.terms.endDate <= end);
  const outDays = !leaving ? 0 : line.leavePaidOutGiven != null ? line.leavePaidOutGiven : Math.max(0, balancesOn(leave, leave.terms.endDate!, runId).annual.owedDays);
  return { unpaidDays, unpaidCents, leaving, outDays, outCents: Math.round(outDays * day) };
}

async function recomputeRun(tx: Tx, runId: string) {
  const [run] = await tx<{ payDate: string; period: string }[]>`select pay_date::text, period from pay_runs where id = ${runId}`;
  const settings = await getSettings(tx);
  const yearStart = `${Number(taxYearEnd(run!.payDate).slice(0, 4)) - 1}-03-01`;
  const lines = await tx<{ id: string; salaryCents: number; fileSalaryCents: string | null; overtimeCents: number; commissionCents: number; extraCents: number; employeeId: string; leavePaidOutGiven: string | null }[]>`
    select id, salary_cents, file_salary_cents, overtime_cents, commission_cents, extra_cents, employee_id, leave_paid_out_given from pay_lines where run_id = ${runId}`;
  for (const l of lines) {
    const [e] = await tx<EmployeeRow[]>`select * from employees where id = ${l.employeeId}`;
    // Once-off pay already paid to this employee earlier in the tax year (other runs, paid before
    // this one): bonuses, and leave paid out (an annual payment too).
    const [b] = await tx<{ t: number }[]>`
      select coalesce(sum(x.extra_cents + x.leave_paid_out_cents), 0)::bigint as t from pay_lines x join pay_runs r on r.id = x.run_id
      where x.employee_id = ${l.employeeId} and r.id <> ${runId} and r.pay_date >= ${yearStart}::date and r.pay_date < ${run!.payDate}::date`;
    const [leave] = await loadLeave(tx, l.employeeId);
    // A draft's full month's salary: the salary on file when the line was made, or the month's pay
    // where that's more (a raise typed on the line), worked out afresh each time, so a figure typed
    // wrongly and put right doesn't stay, and a raise put on file later for a later month doesn't
    // reach this one.
    const monthly = Math.max(Number(l.fileSalaryCents ?? e!.salaryCents), Number(l.salaryCents));
    const lv = leaveOnLine(
      leave!,
      { salaryCents: Number(l.salaryCents), monthlySalaryCents: monthly, leavePaidOutGiven: l.leavePaidOutGiven == null ? null : Number(l.leavePaidOutGiven) },
      run!.period,
      runId,
    );
    // Leave paid out is taxed as an annual payment (SARS: code 3605), like a bonus.
    const r = compute(e!, { salaryCents: Number(l.salaryCents) - lv.unpaidCents, overtimeCents: Number(l.overtimeCents), commissionCents: Number(l.commissionCents), extraCents: Number(l.extraCents) + lv.outCents, extraBeforeCents: Number(b!.t) }, run!.payDate, settings.sdl);
    await tx`update pay_lines set is_director = ${e!.isDirector}, gross_cents = ${r.grossCents}, paye_cents = ${r.payeCents}, uif_employee_cents = ${r.uifEmployeeCents},
      uif_employer_cents = ${r.uifEmployerCents}, sdl_cents = ${r.sdlCents}, net_cents = ${r.netCents}, medical_credit_cents = ${r.medicalCreditCents}, monthly_salary_cents = ${monthly},
      unpaid_leave_days = ${lv.unpaidDays}, unpaid_leave_cents = ${lv.unpaidCents}, leave_paid_out_days = ${lv.outDays}, leave_paid_out_cents = ${lv.outCents} where id = ${l.id}`;
  }
}

/** Draft pay runs whose month a leave entry (or a change to someone's leave) touches pick it up. */
export async function recomputeDrafts(tx: Tx, employeeId: string, from?: string, to?: string) {
  const runs = await tx<{ id: string }[]>`
    select distinct r.id from pay_runs r join pay_lines l on l.run_id = r.id
    where r.status = 'draft' and l.employee_id = ${employeeId}
      and (${from ?? null}::date is null or (r.period || '-01')::date <= ${to ?? from ?? null}::date and ((r.period || '-01')::date + interval '1 month' - interval '1 day')::date >= ${from ?? null}::date)`;
  for (const r of runs) await recomputeRun(tx, r.id);
}

const runTotals = `
  coalesce(sum(l.gross_cents), 0)::bigint as gross_cents, coalesce(sum(l.paye_cents), 0)::bigint as paye_cents,
  coalesce(sum(l.uif_employee_cents + l.uif_employer_cents), 0)::bigint as uif_cents, coalesce(sum(l.sdl_cents), 0)::bigint as sdl_cents,
  coalesce(sum(l.net_cents), 0)::bigint as net_cents, count(l.id)::int as people`;

/** What's owed to SARS, month by month: payroll (EMP201) and dividends tax. */
/** What's owed to SARS from payroll; with `dayWages`, each month's day wages too (for someone who sees wages). */
export async function sarsSummary(db: Db, dayWagesToo = false) {
  const emp = await db.unsafe<{ period: string; payeCents: number; uifCents: number; sdlCents: number; paidCents: number }[]>(`
    select m.period, m.paye_cents, m.uif_cents, m.sdl_cents,
      coalesce((select sum(p.amount_cents) from sars_payments p where p.kind = 'emp201' and p.period = m.period), 0)::bigint as paid_cents
    from (
      -- The month the tax was deducted: the pay date's (SARS), whatever the run is called.
      select to_char(r.pay_date, 'YYYY-MM') as period, sum(l.paye_cents)::bigint as paye_cents,
        sum(l.uif_employee_cents + l.uif_employer_cents)::bigint as uif_cents, sum(l.sdl_cents)::bigint as sdl_cents
      from pay_runs r join pay_lines l on l.run_id = r.id where r.status = 'final' group by 1
    ) m order by m.period desc`);
  const dwt = await db.unsafe<{ period: string; dwtCents: number; paidCents: number }[]>(`
    select m.period, m.dwt_cents,
      coalesce((select sum(p.amount_cents) from sars_payments p where p.kind = 'dwt' and p.period = m.period), 0)::bigint as paid_cents
    from (select to_char(d.paid_on, 'YYYY-MM') as period, sum(d.dwt_cents)::bigint as dwt_cents
          from dividends d where d.paid_on is not null and d.dwt_cents > 0 group by 1) m
    order by m.period desc`);
  // Day wages logged under Workers (not subcontractors), by month: not in the EMP201 Payroll works
  // out, though PAYE and UIF may be due on them (docs/CASUAL_LABOUR.md).
  const day = !dayWagesToo ? [] : await db.unsafe<{ period: string; dayWagesCents: number }[]>(`
    select to_char(e.date, 'YYYY-MM') as period, sum(e.wage_cents)::bigint as day_wages_cents
    from labour_entries e join workers w on w.id = e.worker_id where w.kind <> 'subcontractor' group by 1`);
  const dayWages = new Map(day.map((d) => [d.period, Number(d.dayWagesCents)]));
  return {
    emp201: emp.map((r) => ({ ...r, totalCents: r.payeCents + r.uifCents + r.sdlCents, dueOn: emp201Due(r.period), dayWagesCents: dayWages.get(r.period) ?? 0 })),
    dividendsTax: dwt.map((r) => ({ ...r, dueOn: dwtDue(`${r.period}-01`) })),
  };
}

/**
 * SDL is off, but what was paid to employees over the last 12 months, salaries and day wages
 * together (not subcontractors), came to more than R500 000: SDL may be due (Skills Development
 * Levies Act; SARS). Or SDL is on, and there are day wages Payroll's SDL doesn't cover. From
 * what's captured: an estimate.
 */
export async function sdlLine(db: Db, sdlOn: boolean, now: string): Promise<{ payrollCents: number; dayWagesCents: number; sdlOn: boolean } | null> {
  const from = addDays(addMonths(now, -12), 1);
  const [r] = await db<{ payroll: string; day: string }[]>`
    select
      (select coalesce(sum(l.salary_cents - l.unpaid_leave_cents + l.overtime_cents + l.commission_cents + l.extra_cents + l.leave_paid_out_cents), 0) from pay_lines l join pay_runs r on r.id = l.run_id
        where r.status = 'final' and r.pay_date between ${from}::date and ${now}::date)::bigint as payroll,
      (select coalesce(sum(e.wage_cents), 0) from labour_entries e join workers w on w.id = e.worker_id
        where w.kind <> 'subcontractor' and e.date between ${from}::date and ${now}::date)::bigint as day`;
  const payrollCents = Number(r!.payroll);
  const dayWagesCents = Number(r!.day);
  // With SDL on: Payroll works it out on salaries only, so day wages are a reminder of their own.
  if (sdlOn) return dayWagesCents > 0 ? { payrollCents, dayWagesCents, sdlOn } : null;
  return payrollCents + dayWagesCents > SDL_THRESHOLD_CENTS ? { payrollCents, dayWagesCents, sdlOn } : null;
}

/**
 * How a payment to SARS for a month's EMP201 splits between PAYE, UIF and SDL: paid in that
 * order, carrying on from what earlier payments for the month already covered, so paying in
 * parts clears each tax as paying at once would. Anything over the month's total sits against PAYE.
 */
export function emp201Split(owed: { payeCents: number; uifCents: number; sdlCents: number }, paidBefore: number, amount: number) {
  // What a running total of `paid` has covered of each; PAYE takes the rest (and any overpayment).
  const upTo = (paid: number) => {
    const uif = Math.min(Math.max(paid - owed.payeCents, 0), owed.uifCents);
    const sdl = Math.min(Math.max(paid - owed.payeCents - owed.uifCents, 0), owed.sdlCents);
    return { paye: paid - uif - sdl, uif, sdl };
  };
  const before = upTo(paidBefore);
  const after = upTo(paidBefore + amount);
  return { paye: after.paye - before.paye, uif: after.uif - before.uif, sdl: after.sdl - before.sdl };
}

/** Profits the company can still pay out: all profit ever, less dividends already declared. */
export async function distributable(db: Db): Promise<number> {
  await freshTotals(db);
  const [r] = await db<{ t: number }[]>`
    select coalesce(sum(l.amount_cents), 0)::bigint as t from ledger_totals l join accounts a on a.id = l.account_id
    where a.type in ('income', 'cost_of_sales', 'expense') or a.system_key in ('retained_earnings', 'dividends')`;
  return -Number(r!.t);
}

/** Payroll matters for Home: SARS payments coming due or late. */
export async function payrollAttention(db: Db, on = today()) {
  const s = await sarsSummary(db);
  const due = [
    ...s.emp201.filter((r) => r.paidCents < r.totalCents).map((r) => ({ kind: 'emp201' as const, period: r.period, owingCents: r.totalCents - r.paidCents, dueOn: r.dueOn })),
    ...s.dividendsTax.filter((r) => r.paidCents < r.dwtCents).map((r) => ({ kind: 'dwt' as const, period: r.period, owingCents: r.dwtCents - r.paidCents, dueOn: r.dueOn })),
  ];
  return due.map((d) => ({ ...d, late: d.dueOn < on })).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
}

/**
 * The EMP501 reconciliation SARS asks for twice a year: the interim one (March to August, filed
 * 21 September to 31 October) and the annual one (the full tax year, March to February, filed
 * 1 April to 31 May). It checks that the EMP201s (PAYE, UIF and SDL each month) match what was
 * paid to SARS and what each employee's IRP5 or IT3(a) will show. Shap prepares the figures;
 * they're captured and submitted on e@syFile Employer or eFiling.
 * https://www.sars.gov.za/latest-news/employer-interim-declarations-emp501-21-september-to-october-2026/
 */
/**
 * The UIF reference on the EMP501 is the one SARS uses (code 2024: U and the PAYE reference's
 * last nine digits), not the Department of Labour's 1234567/8 number.
 */
export function uifForEmp501(payeRef: string, uifRef: string): string {
  const typed = String(uifRef ?? '').replace(/\s+/g, '').toUpperCase();
  if (/^U\d{9}$/.test(typed)) return typed;
  return uifSarsRefFor(payeRef) || '';
}

/**
 * The medical scheme fees tax credit on final pay lines from before Shap kept it (063), worked out
 * again from the line with the employee's age and medical aid on file now: none where the line's
 * PAYE works out exactly without one, the difference where it works out exactly with today's.
 * Where it works out exactly neither way (their age band or medical aid has changed since), Shap
 * can't tell, and says so (`unsure`): the certificate is left out of the e@syFile file.
 */
async function olderLinesCredit(db: Db, from: string, to: string): Promise<{ credit: Map<string, number>; unsure: Set<string> }> {
  const lines = await db<{ runId: string; employeeId: string; payDate: string; salary: string; overtime: string; commission: string; extra: string; paye: string; ageBand: AgeBand; medicalMembers: number }[]>`
    select r.id as run_id, l.employee_id, r.pay_date::text as pay_date, (l.salary_cents - l.unpaid_leave_cents)::text as salary, l.overtime_cents::text as overtime, l.commission_cents::text as commission,
      (l.extra_cents + l.leave_paid_out_cents)::text as extra, l.paye_cents::text as paye, e.age_band, e.medical_members
    from pay_lines l join pay_runs r on r.id = l.run_id join employees e on e.id = l.employee_id
    where r.status = 'final' and r.pay_date between ${from}::date and ${to}::date and l.medical_credit_cents is null`;
  const out = new Map<string, number>();
  const unsure = new Set<string>();
  for (const l of lines) {
    const yearStart = `${Number(taxYearEnd(l.payDate).slice(0, 4)) - 1}-03-01`;
    const [b] = await db<{ t: string }[]>`
      select coalesce(sum(x.extra_cents + x.leave_paid_out_cents), 0)::bigint as t from pay_lines x join pay_runs r on r.id = x.run_id
      where x.employee_id = ${l.employeeId} and r.status = 'final' and r.id <> ${l.runId} and r.pay_date >= ${yearStart}::date and r.pay_date < ${l.payDate}::date`;
    const pay = { salaryCents: Number(l.salary), overtimeCents: Number(l.overtime), commissionCents: Number(l.commission), extraCents: Number(l.extra), extraBeforeCents: Number(b!.t), payDate: l.payDate, age: l.ageBand };
    const without = payLine({ ...pay, medicalMembers: 0 });
    const paye = Number(l.paye);
    if (without.payeCents === paye) continue;
    const withNow = payLine({ ...pay, medicalMembers: Number(l.medicalMembers) });
    if (Number(l.medicalMembers) > 0 && withNow.payeCents === paye) out.set(l.employeeId, (out.get(l.employeeId) ?? 0) + (without.payeCents - paye));
    else unsure.add(l.employeeId);
  }
  return { credit: out, unsure };
}

/** Why a certificate isn't in the e@syFile file, where the credit on older lines can't be worked out again. */
export const MEDICAL_UNSURE =
  'Left out of the file: some of their pay lines are from before Shap kept the medical scheme fees tax credit, and their PAYE then doesn’t work out again exactly from what’s on file now (their age or medical aid has changed since, say), so Shap can’t tell what credit it took off. Check it from their payslips, and capture their certificate in e@syFile (with the credit and their medical scheme contributions, codes 4005, 4116 and 4497, if there was one) after importing the rest.';

export async function emp501(db: Db, taxYear: number, kind: 'interim' | 'annual') {
  const from = `${taxYear - 1}-03-01`;
  const to = kind === 'interim' ? `${taxYear - 1}-08-31` : `${taxYear}-02-${new Date(Date.UTC(taxYear, 2, 0)).getUTCDate()}`;
  const s = await getSettings(db);
  const months = await db<{ period: string; payeCents: number; uifCents: number; sdlCents: number; paidCents: number }[]>`
    with m as (
      select to_char(r.pay_date, 'YYYY-MM') as period, sum(l.paye_cents)::bigint as paye_cents,
        sum(l.uif_employee_cents + l.uif_employer_cents)::bigint as uif_cents, sum(l.sdl_cents)::bigint as sdl_cents
      from pay_runs r join pay_lines l on l.run_id = r.id
      where r.status = 'final' and r.pay_date between ${from}::date and ${to}::date group by 1
    )
    select m.*, coalesce((select sum(p.amount_cents) from sars_payments p where p.kind = 'emp201' and p.period = m.period), 0)::bigint as paid_cents
    from m order by m.period`;
  const people = await db<{ id: string; name: string; idNumber: string; taxNumber: string; startDate: string; endDate: string | null; salary: number; overtime: number; commission: number; bonus: number; gross: number; paye: number; uif: number; sdl: number; first: string; last: string; runs: number; credit: string }[]>`
    select e.id, e.name, e.id_number, e.tax_number, e.start_date, e.end_date,
      sum(l.salary_cents - l.unpaid_leave_cents)::bigint as salary, sum(l.overtime_cents)::bigint as overtime, sum(l.commission_cents)::bigint as commission, sum(l.extra_cents + l.leave_paid_out_cents)::bigint as bonus,
      sum(l.gross_cents)::bigint as gross, sum(l.paye_cents)::bigint as paye, sum(l.uif_employee_cents + l.uif_employer_cents)::bigint as uif, sum(l.sdl_cents)::bigint as sdl,
      min(r.pay_date)::text as first, max(r.pay_date)::text as last, count(distinct r.period)::int as runs,
      coalesce(sum(l.medical_credit_cents), 0)::bigint as credit
    from pay_lines l join pay_runs r on r.id = l.run_id join employees e on e.id = l.employee_id
    where r.status = 'final' and r.pay_date between ${from}::date and ${to}::date
    group by e.id order by e.name`;
  const n = (v: number) => Number(v);
  const older = await olderLinesCredit(db, from, to);
  const employees = people.map((p) => {
    const codes = {
      3601: n(p.salary),
      // Annual payments: bonuses, and leave paid out on leaving (SARS).
      3605: n(p.bonus),
      3606: n(p.commission),
      3607: n(p.overtime),
      3699: n(p.gross),
      4102: n(p.paye),
      4141: n(p.uif),
      4142: n(p.sdl),
      4149: n(p.paye) + n(p.uif) + n(p.sdl),
    };
    const problems = [
      !p.taxNumber ? 'No income tax number (SARS rejects certificates without one)' : taxNumberProblem(p.taxNumber),
      !p.idNumber ? 'No ID or passport number' : idNumberProblem(p.idNumber),
    ].filter(Boolean) as string[];
    // An IRP5 when tax was taken off; an IT3(a) when none was.
    // The medical scheme fees tax credit PAYE took off in the period (SARS's 4116).
    const medicalCreditCents = n(Number(p.credit)) + (older.credit.get(p.id) ?? 0);
    // Lines from before Shap kept the credit whose PAYE doesn't work out again exactly: what's above is only part of it.
    const medicalUnsure = older.unsure.has(p.id);
    return { id: p.id, name: p.name, idNumber: p.idNumber, taxNumber: p.taxNumber, certificate: n(p.paye) > 0 ? ('IRP5' as const) : ('IT3(a)' as const), periodFrom: p.startDate > from ? p.startDate : from, periodTo: p.endDate && p.endDate < to ? p.endDate : to, endDate: p.endDate, runs: n(p.runs), codes, problems, medicalCreditCents, medicalUnsure };
  });
  const declared = months.reduce((t, m) => ({ paye: t.paye + n(m.payeCents), uif: t.uif + n(m.uifCents), sdl: t.sdl + n(m.sdlCents), paid: t.paid + n(m.paidCents) }), { paye: 0, uif: 0, sdl: 0, paid: 0 });
  const certified = employees.reduce((t, e) => ({ paye: t.paye + e.codes[4102], uif: t.uif + e.codes[4141], sdl: t.sdl + e.codes[4142] }), { paye: 0, uif: 0, sdl: 0 });
  const employer = [
    !s.payeRef ? 'No PAYE reference in Settings → Company' : payeRefProblem(s.payeRef),
    !s.taxNumber ? 'No income tax number for the business in Settings → Company' : taxNumberProblem(s.taxNumber),
  ].filter(Boolean) as string[];
  // SARS announces each filing season's dates (the interim one has opened on 21 or 22 September):
  // these are the usual ones, and the screen says to check.
  const window = kind === 'interim' ? { opens: `${taxYear - 1}-09-21`, closes: `${taxYear - 1}-10-31`, approx: true } : { opens: `${taxYear}-04-01`, closes: `${taxYear}-05-31`, approx: true };
  return {
    kind,
    taxYear,
    from,
    to,
    window,
    employer: { name: s.companyName, payeRef: compact(s.payeRef), sdlRef: s.sdl ? sdlRefFor(s.payeRef) : '', uifRef: uifForEmp501(s.payeRef, s.uifRef), taxNumber: s.taxNumber, problems: employer },
    months: months.map((m) => ({ ...m, totalCents: n(m.payeCents) + n(m.uifCents) + n(m.sdlCents), dueOn: emp201Due(m.period) })),
    declared: { ...declared, total: declared.paye + declared.uif + declared.sdl },
    certified,
    employees,
    // What doesn't reconcile: declared against paid, and declared against the certificates.
    differences: { unpaidCents: declared.paye + declared.uif + declared.sdl - declared.paid, payeCents: declared.paye - certified.paye, uifCents: declared.uif - certified.uif, sdlCents: declared.sdl - certified.sdl },
  };
}

/**
 * The EMP501's certificates as e@syFile's import file takes them (packages/shared easyfile.ts):
 * the employer's header from Settings and the details for SARS (Payroll → SARS), each employee's
 * certificate from the reconciliation and their details for it, and what's missing for each.
 * Nothing is numbered here: numbers are given when the file is made.
 */
/** Why a certificate isn't in the e@syFile file. */
export const MEDICAL_LEFT_OUT =
  'Left out of the file: Shap took the medical scheme fees tax credit off their PAYE, but doesn’t keep their medical scheme contributions, which SARS’s certificate needs with the credit (codes 4005, 4116 and 4497). Capture their certificate in e@syFile, with the contributions, after importing the rest.';

export async function easyfileFor(db: Db, taxYear: number, kind: 'interim' | 'annual') {
  const r = await emp501(db, taxYear, kind);
  const s = await getSettings(db);
  const [row] = await db<{ sarsEmployer: unknown }[]>`select sars_employer from settings where id`;
  const se = sarsEmployerInput.parse(row?.sarsEmployer ?? {});
  const uifOn = Boolean(String(s.uifRef ?? '').trim()) || r.employees.some((e) => e.codes[4141] > 0);
  const employer: EasyfileEmployer = {
    name: s.tradingName || s.companyName,
    live: true,
    payeRef: compact(s.payeRef),
    sdlRef: s.sdl ? sdlRefFor(s.payeRef) : null,
    uifRef: uifOn ? uifForEmp501(s.payeRef, s.uifRef) || null : null,
    contactFirstName: se.contactFirstName,
    contactSurname: se.contactSurname,
    contactPosition: se.contactPosition,
    businessTel: se.businessTel || s.phone,
    cell: se.cell,
    email: se.email || s.email,
    transactionYear: taxYear,
    period: kind === 'interim' ? `${taxYear - 1}08` : `${taxYear}02`,
    sic7: se.sic7,
    address: se.address,
  };
  const ids = r.employees.map((e) => e.id);
  const rows = ids.length ? await db<{ id: string; taxDetails: unknown }[]>`select id, tax_details from employees where id = any(${ids}::uuid[])` : [];
  const certificates = r.employees.map((e) => {
    const d = employeeTaxDetailsInput.parse(rows.find((x) => x.id === e.id)?.taxDetails ?? {});
    // PAYE in the period had the medical scheme fees tax credit taken off (on any of its pay lines,
    // whatever their medical aid is now): the certificate carries the credit with the contributions
    // (4005, 4116, 4497), and Shap doesn't keep the contributions.
    const medical = e.medicalCreditCents > 0 || e.medicalUnsure;
    const sa = isSaId(e.idNumber);
    const cert: Omit<EasyfileCertificate, 'number'> = {
      type: e.certificate,
      yearOfAssessment: taxYear,
      surname: d.surname,
      firstNames: d.firstNames,
      idNumber: sa ? compact(e.idNumber) : undefined,
      passportNumber: sa ? undefined : compact(e.idNumber),
      passportCountry: sa ? undefined : d.passportCountry,
      birthDate: (sa ? birthDateFromId(e.idNumber) : d.birthDate) ?? '',
      taxNumber: compact(e.taxNumber) || undefined,
      sic7: se.sic7,
      email: d.email,
      cell: d.cell,
      businessTel: employer.businessTel || employer.cell || '',
      workAddress: se.address,
      periodFrom: e.periodFrom,
      periodTo: e.periodTo,
      payPeriodsInYear: 12,
      payPeriodsWorked: e.runs,
      residential: d.residential,
      bank: { type: d.bankType ?? -1, number: d.bankNumber, branch: d.bankBranch, bankName: d.bankName, holder: d.bankHolder, relationship: (d.bankRelationship ?? undefined) as 1 | 2 | 3 | undefined },
      income: { 3601: e.codes[3601], 3605: e.codes[3605], 3606: e.codes[3606], 3607: e.codes[3607] },
      payeCents: e.codes[4102],
      uifCents: e.codes[4141],
      sdlCents: e.codes[4142],
      noTaxReason: medical ? '08' : '02',
    };
    // An interim certificate (08) for someone still employed at the end of August; a final one (02)
    // for the year, or for someone who left by then.
    const month: '08' | '02' = kind === 'annual' || (e.endDate && e.endDate <= r.to) ? '02' : '08';
    // (What's the employer's to give is said once, with the employer's details: it's missing for
    // every certificate only while it's missing there.)
    return {
      employeeId: e.id,
      name: e.name,
      month,
      cert,
      problems: certificateProblems({ ...cert, number: '' }).filter((p) => !FROM_THE_EMPLOYER.test(p)),
      leftOut: e.medicalUnsure
        ? `${MEDICAL_UNSURE}${e.medicalCreditCents > 0 ? ` What Shap can tell it took off (4116): ${formatZar(e.medicalCreditCents)}, and more it can’t.` : ''}`
        : medical
          ? `${MEDICAL_LEFT_OUT} The credit Shap took off their PAYE in the period (4116): ${formatZar(e.medicalCreditCents)}.`
          : null,
    };
  });
  return { r, employer, employerProblems: employerProblems(employer), certificates };
}

/**
 * A pay date from the month before the run's month to six months after it: one further off is
 * likely a slip of the year (it could be taxed on the wrong year's tables or go on the wrong
 * EMP201), so it's refused. Pay that really was that late is the accountant's to record.
 */
export function payDateFits(period: string, payDate: string): void {
  const from = addMonths(`${period}-01`, -1);
  const to = addDays(addMonths(`${period}-01`, 7), -1);
  if (payDate >= from && payDate <= to) return;
  const words = (iso: string) => formatDate(iso, 'long').replace(/^1 /, '');
  throw badRequest(`Shap takes a pay date for ${words(`${period}-01`)} from ${words(from)} to ${words(`${to.slice(0, 8)}01`)}: ${formatDate(payDate, 'long')} isn’t, so it may be a slip of the year or month. For pay that really was that early or late, ask your accountant how to record it.`);
}

export function registerPayrollRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { sql } = ctx;
  const owner = { preHandler: requireRole('owner') };

  // ---------------------------------------------------------------- employees
  // Their bank account, home address and cellphone (for SARS's certificates) and bank details are for
  // whoever runs the payroll: someone who only reads it sees the rest.
  app.get('/api/employees', { preHandler: requireAccess('payroll.view') }, async (req) => {
    const rows = await sql<Record<string, unknown>[]>`select * from employees order by active desc, name`;
    if (can(userOrThrow(req), 'payroll.run')) return rows;
    return rows.map(({ taxDetails: _t, bankDetails: _b, ...rest }) => ({ ...rest, taxDetails: {}, bankDetails: '' }));
  });

  app.post('/api/employees', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const input = parse(employeeInput, req.body);
    const leaveProblem = employeeLeaveProblem(input);
    if (leaveProblem) throw badRequest(leaveProblem);
    const { taxDetails, leaveOpeningGiven: ticked, ...rest } = input;
    // Saved from the form, which asks what was owed when the leave records start: it's been given.
    const [row] = await sql<{ id: string }[]>`insert into employees ${sql({ ...rest, leaveOpeningGiven: ticked ?? true, taxDetails: sql.json((taxDetails ?? {}) as never) } as never)} returning id`;
    await audit(sql, { userId: user.id, action: 'create', entity: 'employee', entityId: row!.id, ip: req.ip });
    return row;
  });

  app.put('/api/employees/:id', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    // ID and tax numbers already on file that aren't being changed are kept as they are (the
    // EMP501 lists what's wrong with them).
    const [was] = await sql<{ idNumber: string; taxNumber: string }[]>`select id_number, tax_number from employees where id = ${id}`;
    const body = (req.body ?? {}) as { idNumber?: unknown; taxNumber?: unknown };
    const kept = (k: 'idNumber' | 'taxNumber') => Boolean(was) && compact(String(body[k] ?? '')) === compact(was![k] ?? '');
    const input = parse(employeeInput.extend({ ...(kept('idNumber') ? { idNumber: keptNumber(20) } : {}), ...(kept('taxNumber') ? { taxNumber: keptNumber(20) } : {}) }), req.body);
    const leaveProblem = employeeLeaveProblem(input);
    if (leaveProblem) throw badRequest(leaveProblem);
    // Leave dated before a leave record is refused: the records start on or after the day they did.
    const [early] = await sql<{ d: string }[]>`select min(from_date)::text as d from leave_entries where employee_id = ${id} and not adjustment`;
    if (early?.d && early.d < input.startDate) throw badRequest(`Leave is recorded from ${formatDate(early.d, 'long')}, before that start date: change or remove that leave first`);
    // Their details for the tax certificate are changed only when they're sent.
    const { taxDetails, leaveOpeningGiven: ticked, ...rest } = input;
    // What they were owed when their leave records started counts as given when the owner ticks it,
    // or changes those figures; saving the employee for anything else doesn't answer it (Leave keeps
    // asking). A new start day for the records asks again.
    const [held] = await sql<{ leaveFrom: string | null; a: string; s: string; f: string; given: boolean }[]>`
      select leave_from::text, leave_opening_annual as a, leave_opening_sick as s, leave_opening_family as f, leave_opening_given as given from employees where id = ${id}`;
    if (!held) throw notFound('Employee');
    const figures = Number(held.a) !== input.leaveOpeningAnnual || Number(held.s) !== input.leaveOpeningSick || Number(held.f) !== input.leaveOpeningFamily;
    const given = ticked ?? ((held.leaveFrom === input.leaveFrom && held.given) || figures);
    const r = await sql`update employees set ${sql({ ...rest, leaveOpeningGiven: given, ...(taxDetails ? { taxDetails: sql.json(taxDetails as never) } : {}) } as never)} where id = ${id}`;
    if (!r.count) throw notFound('Employee');
    // Draft pay runs pick up the change.
    await sql.begin(async (tx) => recomputeDrafts(tx, id));
    await audit(sql, { userId: user.id, action: 'update', entity: 'employee', entityId: id, ip: req.ip });
    return { ok: true };
  });

  // ---------------------------------------------------------------- pay runs
  app.get('/api/pay-runs', { preHandler: requireAccess('payroll.view') }, async () =>
    sql.unsafe(`select r.id, r.period, r.pay_date, r.status, r.source_id, ${runTotals} from pay_runs r left join pay_lines l on l.run_id = r.id group by r.id order by r.period desc`),
  );

  app.post('/api/pay-runs', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const input = parse(payRunInput, req.body);
    payDateFits(input.period, input.payDate);
    await sourceAccount(sql, input.sourceId);
    const monthEnd = new Date(Date.UTC(Number(input.period.slice(0, 4)), Number(input.period.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const monthStart = `${input.period}-01`;
    const id = await sql.begin(async (tx) => {
      const [exists] = await tx`select 1 from pay_runs where period = ${input.period}`;
      if (exists) throw conflict(`There’s already a pay run for ${input.period}`);
      const [run] = await tx<{ id: string }[]>`insert into pay_runs (period, pay_date, source_id, created_by) values (${input.period}, ${input.payDate}, ${input.sourceId}, ${user.id}) returning id`;
      const people = await tx<EmployeeRow[]>`
        select * from employees where active and start_date <= ${monthEnd}::date and (end_date is null or end_date >= ${monthStart}::date) order by name`;
      if (!people.length) throw badRequest('Add an employee first (and check their start date)');
      for (const e of people)
        await tx`insert into pay_lines (run_id, employee_id, salary_cents, monthly_salary_cents, file_salary_cents) values (${run!.id}, ${e.id}, ${e.salaryCents}, ${e.salaryCents}, ${e.salaryCents})`;
      await recomputeRun(tx, run!.id);
      return run!.id;
    });
    await audit(sql, { userId: user.id, action: 'create', entity: 'pay_run', entityId: id, ip: req.ip, details: { period: input.period } });
    return { id };
  });

  const loadRun = async (db: Db, id: string) => {
    const [run] = await db.unsafe<{ id: string; period: string; payDate: string; status: string; sourceId: string; journalId: string | null }[]>(
      `select id, period, pay_date::text, status, source_id, journal_id from pay_runs where id = $1`,
      [id],
    );
    if (!run) throw notFound('Pay run');
    const lines = await db<{ employeeId: string; name: string; [k: string]: unknown }[]>`
      select l.*, e.name, e.id_number, e.tax_number, e.end_date::text as end_date from pay_lines l join employees e on e.id = l.employee_id where l.run_id = ${id} order by e.name`;
    return { run, lines };
  };

  app.get('/api/pay-runs/:id', { preHandler: requireAccess('payroll.view') }, async (req) => loadRun(sql, parse(idParam, req.params).id));

  const draft = async (db: Db, id: string) => {
    const [r] = await db<{ status: string }[]>`select status from pay_runs where id = ${id}`;
    if (!r) throw notFound('Pay run');
    if (r.status !== 'draft') throw badRequest('This pay run is final. Reopen it to change it.');
  };

  app.put('/api/pay-runs/:id', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(payRunInput.omit({ period: true }), req.body);
    await draft(sql, id);
    const [run] = await sql<{ period: string }[]>`select period from pay_runs where id = ${id}`;
    if (run) payDateFits(run.period, input.payDate);
    await sourceAccount(sql, input.sourceId);
    await sql.begin(async (tx) => {
      await tx`update pay_runs set pay_date = ${input.payDate}, source_id = ${input.sourceId} where id = ${id}`;
      await recomputeRun(tx, id);
    });
    return loadRun(sql, id);
  });

  app.put('/api/pay-runs/:id/lines/:employeeId', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const { id, employeeId } = parse(z.object({ id: z.string().uuid(), employeeId: z.string().uuid() }), req.params);
    const input = parse(payLineInput, req.body);
    await draft(sql, id);
    await sql.begin(async (tx) => {
      // The month's full salary is the salary on file when the line was made, or the month's pay
      // where that's more (a raise typed on the line): lowered for a part month, it's still the full
      // salary a day's pay is worked from (recomputeRun works it out).
      const r = await tx`update pay_lines set salary_cents = ${input.salaryCents}, overtime_cents = ${input.overtimeCents}, commission_cents = ${input.commissionCents}, extra_cents = ${input.extraCents}, note = ${input.note},
        leave_paid_out_given = ${input.leavePaidOutDays} where run_id = ${id} and employee_id = ${employeeId}`;
      if (!r.count) throw notFound('Employee in this pay run');
      await recomputeRun(tx, id);
    });
    return loadRun(sql, id);
  });

  app.delete('/api/pay-runs/:id/lines/:employeeId', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const { id, employeeId } = parse(z.object({ id: z.string().uuid(), employeeId: z.string().uuid() }), req.params);
    await draft(sql, id);
    await sql`delete from pay_lines where run_id = ${id} and employee_id = ${employeeId}`;
    return loadRun(sql, id);
  });

  app.post('/api/pay-runs/:id/finalise', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    await draft(sql, id);
    const { run, lines } = await loadRun(sql, id);
    if (!lines.length) throw badRequest('Nobody is being paid in this run');
    await assertOpen(sql, run.payDate);
    const src = await sourceAccount(sql, run.sourceId);
    const sum = (k: string, director?: boolean) => lines.filter((l) => director === undefined || Boolean(l.isDirector) === director).reduce((s, l) => s + Number(l[k] ?? 0), 0);
    await sql.begin(async (tx) => {
      const journalId = await postJournal(tx, {
        date: run.payDate,
        description: `Payroll ${run.period}`,
        kind: 'payroll',
        sourceId: id,
        userId: user.id,
        lines: [
          { key: 'salaries', debit: sum('grossCents', false), memo: 'Salaries' },
          { key: 'director_salary', debit: sum('grossCents', true), memo: 'Director’s remuneration' },
          { key: 'payroll_levies', debit: sum('uifEmployerCents') + sum('sdlCents'), memo: 'Employer UIF and SDL' },
          { key: 'paye_payable', credit: sum('payeCents'), memo: 'PAYE' },
          { key: 'uif_payable', credit: sum('uifEmployeeCents') + sum('uifEmployerCents'), memo: 'UIF' },
          { key: 'sdl_payable', credit: sum('sdlCents'), memo: 'SDL' },
          { key: src.accountId, credit: sum('netCents'), memo: `Net pay from ${src.name}` },
        ],
      });
      await tx`update pay_runs set status = 'final', journal_id = ${journalId} where id = ${id}`;
    });
    await audit(sql, { userId: user.id, action: 'finalise', entity: 'pay_run', entityId: id, ip: req.ip, details: { period: run.period } });
    return loadRun(sql, id);
  });

  app.post('/api/pay-runs/:id/reopen', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const { run } = await loadRun(sql, id);
    if (run.status !== 'final') return loadRun(sql, id);
    await assertOpen(sql, run.payDate);
    await sql.begin(async (tx) => {
      await tx`delete from journals where kind = 'payroll' and source_id = ${id}`;
      await tx`update pay_runs set status = 'draft', journal_id = null where id = ${id}`;
    });
    await audit(sql, { userId: user.id, action: 'reopen', entity: 'pay_run', entityId: id, ip: req.ip });
    return loadRun(sql, id);
  });

  app.delete('/api/pay-runs/:id', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await draft(sql, id);
    await sql`delete from pay_runs where id = ${id}`;
    return { ok: true };
  });

  app.get('/api/pay-runs/:id/payslip/:employeeId', { preHandler: requireAccess('payroll.view') }, async (req, reply) => {
    const { id, employeeId } = parse(z.object({ id: z.string().uuid(), employeeId: z.string().uuid() }), req.params);
    const { run, lines } = await loadRun(sql, id);
    const line = lines.find((l) => l.employeeId === employeeId);
    if (!line) throw notFound('Payslip');
    const yearEnd = taxYearEnd(run.payDate);
    const yearStart = `${Number(yearEnd.slice(0, 4)) - 1}-03-01`;
    const [ytd] = await sql<{ gross: number; paye: number; uif: number }[]>`
      select coalesce(sum(l.gross_cents), 0)::bigint as gross, coalesce(sum(l.paye_cents), 0)::bigint as paye, coalesce(sum(l.uif_employee_cents), 0)::bigint as uif
      from pay_lines l join pay_runs r on r.id = l.run_id
      where l.employee_id = ${employeeId} and r.pay_date between ${yearStart}::date and ${run.payDate}::date and (r.status = 'final' or r.id = ${id})`;
    const settings = await getSettings(sql);
    // Leave: what was taken in the month, and the balances at its end (or on the last day worked).
    const [leave] = await loadLeave(sql, employeeId);
    const monthStart = `${run.period}-01`;
    const monthLast = endOfMonth(monthStart);
    const on = leave!.terms.endDate && leave!.terms.endDate < monthLast ? leave!.terms.endDate : monthLast;
    const b = balancesOn(leave!, on);
    const dpw = leave!.terms.daysPerWeek;
    const taken = Object.entries(
      leave!.entries.filter((x) => !x.adjustment).reduce<Record<string, number>>((t, x) => {
        const d = daysWithin(x, monthStart, monthLast, dpw);
        if (d > 0) t[x.kind] = (t[x.kind] ?? 0) + d;
        return t;
      }, {}),
    ).map(([k, d]) => `${LEAVE_KIND_INFO[k as keyof typeof LEAVE_KIND_INFO].label}: ${formatDays(d)}`);
    const leaveRows: [string, string][] = [
      ['Annual leave owed', formatDays(b.annual.owedDays)],
      [`Sick leave left (cycle to ${formatDate(b.sick.cycle.end)})`, formatDays(b.sick.leftDays)],
      ...(b.family.eligible ? ([[`Family responsibility leave left (to ${formatDate(b.family.cycle.end)})`, formatDays(b.family.leftDays)]] as [string, string][]) : []),
      ...(taken.length ? ([['Taken this month', taken.join('; ')]] as [string, string][]) : []),
    ];
    const pdf = await renderPayslip({ settings, run, line: line as never, ytd: ytd!, leave: leaveRows, leaveOn: on });
    const name = `Payslip ${run.period} - ${line.name}.pdf`.replace(/[^\w.\- ]/g, '');
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `inline; filename="${name}"`);
    return reply.send(pdf);
  });

  // ---------------------------------------------------------------- SARS
  // Day wages are Workers': only for someone who may see them (labour.view).
  app.get('/api/payroll/sars', { preHandler: requireAccess('payroll.view') }, async (req) => sarsSummary(sql, can(userOrThrow(req), 'labour.view')));

  app.post('/api/sars-payments', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const input = parse(sarsPaymentInput, req.body);
    if (input.kind === 'irp6') {
      // Provisional tax is the company's income tax: the owner's (as the tax estimates are), and
      // only for a business taxed on its own profit (a sole proprietor's is the owner's own: drawings).
      if (user.role !== 'owner') throw forbidden('Provisional tax paid is the owner’s to record, as the tax estimates are: ask them to record it. (A journal for it isn’t counted as provisional tax paid.)');
      const settings = await getSettings(sql);
      const taxedAs = entity(settings.businessType).taxedAs;
      if (!(taxedAs === 'company' || taxedAs === 'trust' || (taxedAs === 'npc' && !settings.approvedPbo)) || settings.turnoverTax)
        throw badRequest(`${entity(settings.businessType).label}${settings.turnoverTax ? ' on turnover tax' : ''} pays no income tax of its own: provisional tax paid is the owner’s (drawings)`);
      if (Number(input.period.slice(5, 7)) !== settings.fyEndMonth) throw badRequest('Provisional tax is for a year: give the month the year ends in');
    }
    await assertOpen(sql, input.date);
    const src = await sourceAccount(sql, input.sourceId);
    const s = await sarsSummary(sql);
    const id = await sql.begin(async (tx) => {
      const [p] = await tx<{ id: string }[]>`insert into sars_payments ${tx({ ...input, createdBy: user.id } as never)} returning id`;
      let lines: JournalLine[];
      if (input.kind === 'emp201') {
        const m = s.emp201.find((r) => r.period === input.period);
        if (!m) throw badRequest(`No final pay run for ${input.period}`);
        const split = emp201Split({ payeCents: Number(m.payeCents), uifCents: Number(m.uifCents), sdlCents: Number(m.sdlCents) }, Number(m.paidCents), input.amountCents);
        lines = [
          { key: 'paye_payable', debit: split.paye, memo: 'PAYE' },
          { key: 'uif_payable', debit: split.uif, memo: 'UIF' },
          { key: 'sdl_payable', debit: split.sdl, memo: 'SDL' },
          { key: src.accountId, credit: input.amountCents, memo: `Paid from ${src.name}` },
        ];
      } else if (input.kind === 'irp6') {
        // Provisional tax: paid towards the year's income tax, so it comes off what's owed to SARS
        // (the year's tax is booked against the same account), not an expense.
        lines = [
          { key: 'income_tax_payable', debit: input.amountCents, memo: 'Provisional tax (IRP6)' },
          { key: src.accountId, credit: input.amountCents, memo: `Paid from ${src.name}` },
        ];
      } else {
        lines = [
          { key: 'dwt_payable', debit: input.amountCents, memo: 'Dividends tax' },
          { key: src.accountId, credit: input.amountCents, memo: `Paid from ${src.name}` },
        ];
      }
      const journalId = await postJournal(tx, {
        date: input.date,
        description: input.kind === 'emp201' ? `SARS: PAYE, UIF and SDL for ${input.period}` : input.kind === 'irp6' ? `SARS: provisional tax (IRP6), the year ending ${input.period}` : `SARS: dividends tax for ${input.period}`,
        reference: input.reference,
        kind: 'sars',
        sourceId: p!.id,
        userId: user.id,
        lines,
      });
      await tx`update sars_payments set journal_id = ${journalId} where id = ${p!.id}`;
      return p!.id;
    });
    await audit(sql, { userId: user.id, action: 'create', entity: 'sars_payment', entityId: id, ip: req.ip, details: { kind: input.kind, period: input.period } });
    return { id };
  });

  app.get('/api/sars-payments', { preHandler: requireAccess('payroll.view') }, async (req) => {
    // Provisional tax tells the year's income tax (and so the profit): for those who see the books.
    const books = can(userOrThrow(req), 'reports.view');
    return sql`select p.*, s.name as source_name from sars_payments p join payment_sources s on s.id = p.source_id where ${books} or p.kind <> 'irp6' order by p.date desc`;
  });

  app.delete('/api/sars-payments/:id', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const [p] = await sql<{ date: string; kind: string; period: string; amountCents: string }[]>`select date::text, kind, period, amount_cents from sars_payments where id = ${id}`;
    if (!p) throw notFound('Payment');
    if (p.kind === 'irp6' && user.role !== 'owner') throw forbidden('Provisional tax is the owner’s to change');
    await assertOpen(sql, p.date);
    await sql.begin(async (tx) => {
      await tx`delete from journals where kind = 'sars' and source_id = ${id}`;
      await tx`delete from sars_payments where id = ${id}`;
    });
    await audit(sql, { userId: user.id, action: 'delete', entity: 'sars_payment', entityId: id, ip: req.ip, details: { kind: p.kind, period: p.period, amountCents: Number(p.amountCents) } });
    return { ok: true };
  });

  /** A tax year's totals per employee: what goes on their IRP5 and the EMP501 reconciliation. */
  app.get('/api/payroll/year', { preHandler: requireAccess('payroll.view') }, async (req, reply) => {
    const yearEnd = taxYearEnd(q(req).date ?? today());
    const yearStart = `${Number(yearEnd.slice(0, 4)) - 1}-03-01`;
    const rows = await sql<{ name: string; idNumber: string; taxNumber: string; salary: number; overtime: number; commission: number; bonus: number; gross: number; paye: number; uifEmployee: number; uifEmployer: number; sdl: number; net: number; months: number }[]>`
      select e.name, e.id_number, e.tax_number, sum(l.salary_cents - l.unpaid_leave_cents)::bigint as salary, sum(l.overtime_cents)::bigint as overtime, sum(l.commission_cents)::bigint as commission, sum(l.extra_cents + l.leave_paid_out_cents)::bigint as bonus,
        sum(l.gross_cents)::bigint as gross, sum(l.paye_cents)::bigint as paye, sum(l.uif_employee_cents)::bigint as uif_employee,
        sum(l.uif_employer_cents)::bigint as uif_employer, sum(l.sdl_cents)::bigint as sdl, sum(l.net_cents)::bigint as net, count(*)::int as months
      from pay_lines l join pay_runs r on r.id = l.run_id join employees e on e.id = l.employee_id
      where r.status = 'final' and r.pay_date between ${yearStart}::date and ${yearEnd}::date
      group by e.id order by e.name`;
    if (q(req).format === 'csv') {
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="payroll-tax-year-${yearEnd.slice(0, 4)}.csv"`);
      return reply.send(
        toCsv(
          // IRP5 codes: 3601 salary (less unpaid leave), 3607 overtime, 3606 commission, 3605 annual payments (bonuses, leave paid out).
          ['Employee', 'ID number', 'Tax number', 'Months', 'Salary (3601)', 'Overtime (3607)', 'Commission (3606)', 'Bonus and leave paid out (3605)', 'Gross pay', 'PAYE', 'UIF (employee)', 'UIF (employer)', 'SDL', 'Net pay'],
          rows.map((r) => [r.name, r.idNumber, r.taxNumber, r.months, centsToCsv(r.salary), centsToCsv(r.overtime), centsToCsv(r.commission), centsToCsv(r.bonus), centsToCsv(r.gross), centsToCsv(r.paye), centsToCsv(r.uifEmployee), centsToCsv(r.uifEmployer), centsToCsv(r.sdl), centsToCsv(r.net)]),
        ),
      );
    }
    return { yearStart, yearEnd, rows };
  });

  /** The EMP501 reconciliation for a tax year (the year ending in February of `year`), interim or annual. */
  app.get('/api/payroll/emp501', { preHandler: requireAccess('payroll.view') }, async (req, reply) => {
    const qy = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional(), kind: z.enum(['interim', 'annual']).default('annual'), format: z.enum(['json', 'csv']).default('json') }), req.query);
    const year = qy.year ?? Number(taxYearEnd(today()).slice(0, 4));
    const r = await emp501(sql, year, qy.kind);
    if (qy.format === 'csv') {
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="emp501-${qy.kind}-${year}.csv"`);
      return reply.send(
        toCsv(
          ['Certificate', 'Employee', 'ID or passport', 'Income tax number', 'Period from', 'Period to', '3601 Income', '3605 Annual payment (bonus)', '3606 Commission', '3607 Overtime', '3699 Gross employment income', '4102 PAYE', '4116 Medical scheme fees tax credit taken off PAYE', '4141 UIF (employee and employer)', '4142 SDL', '4149 Total', 'Problems'],
          r.employees.map((e) => [e.certificate, e.name, e.idNumber, e.taxNumber, e.periodFrom, e.periodTo, centsToCsv(e.codes[3601]), centsToCsv(e.codes[3605]), centsToCsv(e.codes[3606]), centsToCsv(e.codes[3607]), centsToCsv(e.codes[3699]), centsToCsv(e.codes[4102]), centsToCsv(e.medicalCreditCents), centsToCsv(e.codes[4141]), centsToCsv(e.codes[4142]), centsToCsv(e.codes[4149]), e.problems.join('; ')]),
        ),
      );
    }
    const ef = await easyfileFor(sql, year, qy.kind);
    return { ...r, easyfile: { employer: ef.employerProblems, employees: ef.certificates.map((c) => ({ id: c.employeeId, problems: c.leftOut ? [] : c.problems, leftOut: c.leftOut })) } };
  });

  /**
   * The e@syFile import file: refused, saying what's missing, until every certificate can be made.
   * Each certificate's number is given once (kept for the same employee and reconciliation) and the
   * download is in the audit log: the file carries ID, tax and bank account numbers.
   */
  app.get('/api/payroll/emp501/easyfile', { preHandler: requireAccess('payroll.run'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = userOrThrow(req);
    const qy = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100), kind: z.enum(['interim', 'annual']), test: z.enum(['0', '1']).default('0') }), req.query);
    const ef = await easyfileFor(sql, qy.year, qy.kind);
    // Those whose certificates Shap can't make whole are left out, and the screen says so.
    const inFile = ef.certificates.filter((c) => !c.leftOut);
    const missing = [...ef.employerProblems, ...inFile.flatMap((c) => c.problems.map((p) => `${c.name}: ${p}`))];
    if (missing.length) throw badRequest(`The e@syFile file needs: ${missing.slice(0, 6).join('; ')}${missing.length > 6 ? `; and ${missing.length - 6} more` : ''}.`);
    if (!ef.certificates.length) throw badRequest('No final pay runs in this period: there are no certificates to put in a file.');
    if (!inFile.length) throw badRequest('Every certificate is left out of the file (the medical scheme fees tax credit): capture them in e@syFile.');
    const numbered = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('shap:tax_certificates'))`;
      const out: EasyfileCertificate[] = [];
      for (const c of inFile) {
        const [had] = await tx<{ number: string }[]>`select number from tax_certificates where employee_id = ${c.employeeId} and transaction_year = ${qy.year} and month = ${c.month}`;
        let number = had?.number;
        if (!number) {
          const [n] = await tx<{ n: string }[]>`select coalesce(max(substr(number, 17)::bigint), 0) + 1 as n from tax_certificates`;
          number = certificateNumber(ef.employer.payeRef, qy.year, c.month, Number(n!.n));
          await tx`insert into tax_certificates (employee_id, transaction_year, month, number) values (${c.employeeId}, ${qy.year}, ${c.month}, ${number})`;
        }
        out.push({ ...c.cert, number });
      }
      return out;
    });
    const text = easyfileText({ ...ef.employer, live: qy.test !== '1' }, numbered);
    await audit(sql, { userId: user.id, action: 'export', entity: 'easyfile', entityId: null, ip: req.ip, details: { taxYear: qy.year, kind: qy.kind, certificates: numbered.length, leftOut: ef.certificates.length - inFile.length, test: qy.test === '1' } });
    reply.header('content-type', 'text/csv; charset=iso-8859-1');
    reply.header('content-disposition', `attachment; filename="PAYE-${ef.employer.payeRef}-${ef.employer.period}${qy.test === '1' ? '-TEST' : ''}.csv"`);
    return reply.send(Buffer.from(latin1(text)));
  });

  /** The employer's details for the e@syFile file (the rest comes from Settings → Company). */
  app.get('/api/payroll/sars-employer', { preHandler: requireAccess('payroll.view') }, async () => {
    const s = await getSettings(sql);
    const [row] = await sql<{ sarsEmployer: unknown }[]>`select sars_employer from settings where id`;
    return { details: sarsEmployerInput.parse(row?.sarsEmployer ?? {}), fallback: { businessTel: s.phone, email: s.email, address: s.address } };
  });

  app.put('/api/payroll/sars-employer', { preHandler: requireAccess('payroll.run') }, async (req) => {
    const user = userOrThrow(req);
    const input = parse(sarsEmployerInput, req.body);
    await sql`update settings set sars_employer = ${sql.json(input as never)} where id`;
    await audit(sql, { userId: user.id, action: 'update', entity: 'sars_employer', entityId: null, ip: req.ip });
    return { ok: true };
  });

  // ---------------------------------------------------------------- dividends
  app.get('/api/dividends', { preHandler: requireAccess('reports.view') }, async () => ({
    dividends: await sql`select d.*, s.name as source_name from dividends d left join payment_sources s on s.id = d.source_id order by d.declared_on desc, d.created_at desc`,
    availableCents: await distributable(sql),
  }));

  // What the books call a payout and the person it goes to: a dividend to a shareholder, a
  // distribution to a CC's member or a trust's beneficiary (entities.ts).
  const words = (type: string) => {
    const word = payoutWord(type);
    return { Word: word[0]!.toUpperCase() + word.slice(1), to: entity(type).owner.one };
  };
  const payDividend = async (tx: Tx, d: { id: string; grossCents: number; dwtCents: number; netCents: number; shareholder: string }, paidOn: string, sourceId: string, userId: string) => {
    const src = await sourceAccount(tx, sourceId);
    const w = words((await getSettings(tx)).businessType);
    return postJournal(tx, {
      date: paidOn,
      description: `${w.Word} paid to ${d.shareholder}`,
      kind: 'dividend',
      sourceId: d.id,
      userId,
      lines: [
        { key: 'dividends_payable', debit: d.grossCents, memo: w.Word },
        { key: 'dwt_payable', credit: d.dwtCents, memo: 'Dividends tax withheld (20%)' },
        { key: src.accountId, credit: d.netCents, memo: `Paid from ${src.name}` },
      ],
    });
  };

  app.post('/api/dividends', owner, async (req) => {
    const user = userOrThrow(req);
    const input = parse(dividendInput, req.body);
    const settings = await getSettings(sql);
    const kind = entity(settings.businessType);
    if (kind.payout === 'none') throw badRequest('A non-profit company can’t pay out its profits to anyone.');
    if (!paysOutProfit(settings.businessType)) throw badRequest(`A ${kind.label.toLowerCase()} doesn’t pay dividends: money the ${kind.owner.many} take out is drawings, recorded against their accounts.`);
    if (input.paidOn && !input.sourceId) throw badRequest('Choose where it’s paid from');
    if (input.paidOn && input.paidOn < input.declaredOn) throw badRequest('It can’t be paid before it’s declared');
    await assertOpen(sql, input.declaredOn, input.paidOn);
    // A trust's distributions carry no dividends tax (the beneficiary is taxed on the income).
    let dwt = kind.dividendsTax ? dividendTax(input.grossCents, input.exempt) : 0;
    // A micro business on turnover tax: the year's first R200 000 of dividends carry none (s64F(1)(h)).
    if (dwt && settings.turnoverTax) {
      const fy = financialYear(input.declaredOn, settings.fyEndMonth);
      const [earlier] = await sql<{ t: number }[]>`select coalesce(sum(gross_cents), 0)::bigint as t from dividends where declared_on between ${fy.start}::date and ${fy.end}::date`;
      dwt = microDividendTax(input.grossCents, Number(earlier!.t), input.exempt);
    }
    const w = words(settings.businessType);
    const id = await sql.begin(async (tx) => {
      const [d] = await tx<{ id: string }[]>`
        insert into dividends (declared_on, paid_on, shareholder, gross_cents, exempt, conduit, dwt_cents, net_cents, source_id, note, created_by)
        values (${input.declaredOn}, ${input.paidOn}, ${input.shareholder}, ${input.grossCents}, ${input.exempt || !kind.dividendsTax}, ${kind.key === 'trust' ? input.conduit : true}, ${dwt}, ${input.grossCents - dwt}, ${input.sourceId}, ${input.note}, ${user.id}) returning id`;
      const declared = await postJournal(tx, {
        date: input.declaredOn,
        description: `${w.Word} declared to ${input.shareholder}`,
        kind: 'dividend',
        sourceId: d!.id,
        userId: user.id,
        lines: [
          { key: 'dividends', debit: input.grossCents, memo: `${w.Word} declared` },
          { key: 'dividends_payable', credit: input.grossCents, memo: `Owed to the ${w.to}` },
        ],
      });
      const paid = input.paidOn ? await payDividend(tx, { id: d!.id, grossCents: input.grossCents, dwtCents: dwt, netCents: input.grossCents - dwt, shareholder: input.shareholder }, input.paidOn, input.sourceId!, user.id) : null;
      await tx`update dividends set journal_id = ${declared}, paid_journal_id = ${paid} where id = ${d!.id}`;
      return d!.id;
    });
    await audit(sql, { userId: user.id, action: 'create', entity: 'dividend', entityId: id, ip: req.ip, details: { grossCents: input.grossCents } });
    return { id };
  });

  app.post('/api/dividends/:id/pay', owner, async (req) => {
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), sourceId: z.string().uuid() }), req.body);
    const [d] = await sql<{ id: string; declaredOn: string; paidOn: string | null; grossCents: number; dwtCents: number; netCents: number; shareholder: string }[]>`
      select id, declared_on::text, paid_on::text, gross_cents, dwt_cents, net_cents, shareholder from dividends where id = ${id}`;
    if (!d) throw notFound('Dividend');
    if (d.paidOn) throw badRequest('This dividend has been paid');
    if (input.paidOn < d.declaredOn) throw badRequest('It can’t be paid before it’s declared');
    await assertOpen(sql, input.paidOn);
    await sql.begin(async (tx) => {
      const paid = await payDividend(tx, d, input.paidOn, input.sourceId, user.id);
      await tx`update dividends set paid_on = ${input.paidOn}, source_id = ${input.sourceId}, paid_journal_id = ${paid} where id = ${id}`;
    });
    return { ok: true };
  });

  app.delete('/api/dividends/:id', owner, async (req) => {
    const { id } = parse(idParam, req.params);
    const [d] = await sql<{ declaredOn: string; paidOn: string | null }[]>`select declared_on::text, paid_on::text from dividends where id = ${id}`;
    if (!d) throw notFound('Dividend');
    await assertOpen(sql, d.declaredOn, d.paidOn);
    await sql.begin(async (tx) => {
      await tx`delete from journals where kind = 'dividend' and source_id = ${id}`;
      await tx`delete from dividends where id = ${id}`;
    });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- payslip
const money = (c: number) => `R ${(c / 100).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/,/g, ' ')}`;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function renderPayslip(d: {
  settings: Awaited<ReturnType<typeof getSettings>>;
  run: { period: string; payDate: string };
  line: { name: string; idNumber: string; taxNumber: string; isDirector: boolean; salaryCents: number; overtimeCents: number; commissionCents: number; extraCents: number; grossCents: number; payeCents: number; uifEmployeeCents: number; uifEmployerCents: number; sdlCents: number; netCents: number; note: string; unpaidLeaveDays: string | number; unpaidLeaveCents: string | number; leavePaidOutDays: string | number; leavePaidOutCents: string | number };
  ytd: { gross: number; paye: number; uif: number };
  leave: [string, string][];
  leaveOn: string;
}): Promise<Buffer> {
  const { settings, run, line, ytd } = d;
  const pdf = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 48, left: 48, right: 48 }, info: { Title: `Payslip ${run.period} ${line.name}` } });
  const chunks: Buffer[] = [];
  pdf.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => pdf.on('end', () => resolve(Buffer.concat(chunks))));
  const f = usePdfFonts(pdf);
  const accent = /^#[0-9a-f]{6}$/i.test(settings.accent ?? '') ? settings.accent : '#e8731c';
  const L = 48;
  const W = pdf.page.width - 96;
  const name = settings.tradingName || settings.companyName;
  const [y, m] = run.period.split('-').map(Number) as [number, number];

  pdf.font(f.bold).fontSize(20).fillColor(accent).text('Payslip', L, 48, { width: W, align: 'right' });
  pdf.font(f.bold).fontSize(14).fillColor('#1d262c').text(name, L, 50, { width: W / 2 });
  pdf.font(f.regular).fontSize(9).fillColor('#66737b').text([settings.address, settings.regNumber ? `Reg. ${settings.regNumber}` : ''].filter(Boolean).join('\n'), L, pdf.y + 2, { width: W / 2 });
  pdf.font(f.regular).fontSize(10).fillColor('#1d262c').text(`${MONTH_NAMES[m - 1]} ${y}\nPaid ${run.payDate}`, L, 76, { width: W, align: 'right' });

  let top = Math.max(pdf.y, 120) + 16;
  pdf.moveTo(L, top).lineTo(L + W, top).strokeColor(accent).lineWidth(1.5).stroke();
  top += 12;
  pdf.font(f.bold).fontSize(12).fillColor('#1d262c').text(line.name, L, top);
  pdf.font(f.regular).fontSize(9).fillColor('#66737b').text([line.isDirector ? 'Director' : 'Employee', line.idNumber ? `ID ${line.idNumber}` : '', line.taxNumber ? `Tax no. ${line.taxNumber}` : ''].filter(Boolean).join(' · '), L, pdf.y + 2);
  top = pdf.y + 18;

  const table = (title: string, rows: [string, number][], at: number) => {
    pdf.font(f.bold).fontSize(8).fillColor('#66737b').text(title.toUpperCase(), L, at, { characterSpacing: 0.8 });
    let yy = pdf.y + 6;
    for (const [label, cents] of rows) {
      pdf.font(f.regular).fontSize(10).fillColor('#1d262c').text(label, L, yy, { width: W - 140 });
      pdf.text(cents < 0 ? `−${money(-cents)}` : money(cents), L + W - 140, yy, { width: 140, align: 'right' });
      yy += 18;
    }
    return yy + 8;
  };
  const unpaid = Number(line.unpaidLeaveCents);
  const out = Number(line.leavePaidOutCents);
  top = table(
    'Earnings',
    [
      ['Salary', line.salaryCents],
      ...(unpaid ? ([[`Unpaid leave (${formatDaysExact(Number(line.unpaidLeaveDays))})`, -unpaid]] as [string, number][]) : []),
      ...(line.overtimeCents ? ([['Overtime', line.overtimeCents]] as [string, number][]) : []),
      ...(line.commissionCents ? ([['Commission', line.commissionCents]] as [string, number][]) : []),
      ...(line.extraCents ? ([[line.note || 'Bonus', line.extraCents]] as [string, number][]) : []),
      ...(out ? ([[`Annual leave paid out (${formatDaysExact(Number(line.leavePaidOutDays))})`, out]] as [string, number][]) : []),
    ],
    top,
  );
  top = table('Deductions', [['PAYE (income tax)', line.payeCents], ['UIF (1%)', line.uifEmployeeCents]], top);

  pdf.rect(L, top, W, 34).fill(accent);
  pdf.font(f.bold).fontSize(12).fillColor('#ffffff').text('Net pay', L + 12, top + 11);
  pdf.text(money(line.netCents), L + W - 212, top + 11, { width: 200, align: 'right' });
  top += 52;

  top = table('Paid by the employer (not deducted)', [['UIF (employer, 1%)', line.uifEmployerCents], ...(line.sdlCents ? ([['Skills Development Levy (1%)', line.sdlCents]] as [string, number][]) : [])], top);
  top = table('This tax year so far', [['Gross pay', ytd.gross], ['PAYE', ytd.paye], ['UIF', ytd.uif]], top);
  // Leave, as Shap's leave records have it on the month's last day (or the last day worked).
  pdf.font(f.bold).fontSize(8).fillColor('#66737b').text(`LEAVE ON ${formatDate(d.leaveOn, 'long').toUpperCase()}`, L, top, { characterSpacing: 0.8 });
  let ly = pdf.y + 6;
  for (const [label, value] of d.leave) {
    pdf.font(f.regular).fontSize(10).fillColor('#1d262c').text(label, L, ly, { width: W - 200 });
    const h = pdf.heightOfString(value, { width: 200 });
    pdf.text(value, L + W - 200, ly, { width: 200, align: 'right' });
    ly += Math.max(18, h + 4);
  }

  pdf.page.margins.bottom = 0;
  pdf.font(f.regular).fontSize(8).fillColor('#66737b').text(`PAYE on SARS’s tables for the year ending ${taxYearEnd(run.payDate)}.`, L, pdf.page.height - 70, { width: W, align: 'center' });
  if (settings.watermark) shapFooter(pdf, L, pdf.page.height - 40, W, f.regular);
  pdf.end();
  return done;
}
