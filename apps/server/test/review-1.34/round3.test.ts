/**
 * From the third round of 1.34's reviews: the 28.6 check names only people the year end's figure is
 * short for, and says what to do in a Shap Pocket client's copy; a raise put on file doesn't reach
 * an earlier month's open draft; the income tax statement check takes off only a later year's own
 * charge, dated on its year end. (The re-link checks are in sorted.test.ts, the medical credit on
 * older lines in easyfile.test.ts.) Made-up people and figures.
 */
import { addDays, financialYear } from '@shap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbScope } from '../../src/db/routing.js';
import { today } from '../../src/lib/books.js';
import { leaveOwedAt } from '../../src/lib/leave.js';
import { buildStatements } from '../../src/statements/build.js';
import { expectCleanAudit, login, ref, setup, type TestEnv } from '../helpers.js';

type Me = Awaited<ReturnType<typeof login>>;
const payrollOn = async (me: Me) => {
  const { settings: s } = await me.get('/api/reference');
  await me.post('/api/settings', { ...s, features: { ...s.features, payroll: true } }, 'PUT');
};

describe('the 28.6 check’s openings', () => {
  let env: TestEnv;
  let me: Me;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    await payrollOn(me);
    // As 057 left everyone on payroll when it ran, former employees too: records from 1 December
    // 2025, nothing given for before.
    const gone = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Gone', salaryCents: 1_000_000, startDate: '2020-03-01' })).id;
    await env.sql`update employees set active = false, end_date = '2025-06-30', leave_from = '2025-12-01', leave_opening_given = false where id = ${gone}`;
    const waiting = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Waiting', salaryCents: 1_000_000, startDate: '2023-03-01', leaveFrom: '2025-12-01' })).id;
    await env.sql`update employees set leave_opening_given = false where id = ${waiting}`;
    // Paid in the year, so the year end's leave pay is looked at.
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2026-01', payDate: '2026-01-25', sourceId: await (await ref(env.sql)).src('Business bank') });
    await me.post(`/api/pay-runs/${run.id}/finalise`);
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('leaves out someone who left before their records start, and names someone still employed', async () => {
    expect((await leaveOwedAt(env.sql, '2026-02-28')).openings).toEqual(['Made-up Waiting']);
    const s = await buildStatements(env.sql, '2026-02-28');
    const check = s.checks.find((c) => /Annual leave pay owed/.test(c.label))!;
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/^What Made-up Waiting was owed when Shap’s leave records for them started hasn’t been given, so .* is short: give it under Employees, then book the year end again\./);
    expect(check.detail).not.toMatch(/Gone/);
  });

  it('tells a Shap Pocket client’s copy that the owner gives it on their phone', async () => {
    const pocket = { demo: false, client: { id: 'made-up-client', name: 'Made-up Pocket client', sql: env.sql, kind: 'pocket' } };
    const s = await dbScope.run(pocket, () => buildStatements(env.sql, '2026-02-28'));
    const check = s.checks.find((c) => /Annual leave pay owed/.test(c.label))!;
    expect(check.detail).toMatch(/when Shap Pocket’s leave records for them started .* the owner gives it in Shap Pocket \(Employees\), books the year end again and shares the books again\./);
    expect(check.detail).not.toMatch(/give it under Employees/);
  });
});

describe('a raise put on file while an earlier month’s draft is open', () => {
  let env: TestEnv;
  let me: Me;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    await payrollOn(me);
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('leaves that draft’s full month’s salary as it was when the line was made, unless the line itself is raised', async () => {
    const bank = await (await ref(env.sql)).src('Business bank');
    const base = { name: 'Made-up Raised', salaryCents: 2_000_000, startDate: '2025-03-01' };
    const id = (await me.post<{ id: string }>('/api/employees', base)).id;
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2026-11', payDate: '2026-11-25', sourceId: bank });
    const monthly = async () => Number((await env.sql<{ m: string }[]>`select monthly_salary_cents::text as m from pay_lines where run_id = ${run.id} and employee_id = ${id}`)[0]!.m);
    // November's draft open; a raise for December put on file (saving the employee works the draft out again).
    await me.post(`/api/employees/${id}`, { ...base, salaryCents: 3_000_000 }, 'PUT');
    expect(await monthly()).toBe(2_000_000);
    // Typed on November's line, it counts.
    await me.post(`/api/pay-runs/${run.id}/lines/${id}`, { salaryCents: 2_500_000 }, 'PUT');
    expect(await monthly()).toBe(2_500_000);
    // Put right, it doesn't stay.
    await me.post(`/api/pay-runs/${run.id}/lines/${id}`, { salaryCents: 2_000_000 }, 'PUT');
    expect(await monthly()).toBe(2_000_000);
    await me.post(`/api/pay-runs/${run.id}`, {}, 'DELETE');
  });
});

describe('the income tax statement check, years after its last', () => {
  let env: TestEnv;
  let owner: Me;
  beforeAll(async () => {
    env = await setup();
    owner = await login(env.app, 'owner@example.co.za');
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('takes off a later year’s charge, dated on its year end, and keeps an assessed year’s under-provision booked on another day', async () => {
    const [{ fyEndMonth }] = await env.sql<[{ fyEndMonth: number }]>`select fy_end_month from settings where id`;
    const S = addDays(today(), -10);
    // SARS's statement covers the years to two years back; the year after that is still to be assessed.
    const lastYear = financialYear(addDays(financialYear(S, fyEndMonth).start, -400), fyEndMonth).end;
    const laterYear = financialYear(addDays(lastYear, 1), fyEndMonth).end;
    expect(laterYear < S).toBe(true);
    const r = await ref(env.sql);
    const charge = async (date: string, cents: number, description: string) => {
      const [j] = await env.sql<{ id: string }[]>`insert into journals (date, description, kind) values (${date}, ${description}, 'manual') returning id`;
      await env.sql`insert into journal_lines (journal_id, account_id, debit_cents, credit_cents) values (${j!.id}, ${await r.acc('income_tax')}, ${cents}, 0), (${j!.id}, ${await r.acc('income_tax_payable')}, 0, ${cents})`;
    };
    // The later year's own tax, on its year end: not assessed, not on SARS's statement.
    await charge(laterYear, 900_000, 'Made-up income tax for the later year');
    // The last assessed year's under-provision, booked when the assessment came: on SARS's statement.
    await charge(addDays(laterYear, 40), 200_000, 'Made-up income tax under-provided');
    await owner.post('/api/sars-statements', { kind: 'income_tax', statementDate: S, balanceCents: 200_000, lastPeriod: lastYear });
    const it = (await owner.get('/api/sars-statements')).statements.find((s: { kind: string }) => s.kind === 'income_tax');
    expect(it.check).toMatchObject({ booksCents: 200_000, differenceCents: 0 });
  });
});
