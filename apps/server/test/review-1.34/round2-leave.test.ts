/**
 * From the second round of 1.34's reviews of Leave and pay lines: a year end Shap's leave records
 * don't reach is the accountant's (not compared, not booked); the directors' share when the
 * records don't reach the year before; the 28.6 check naming whose opening is missing; the opening
 * answered only when it's given; the month's full salary worked out afresh; drafts across 063.
 * Made-up people and figures.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditBooks } from '../../src/audit/books.js';
import { buildStatements } from '../../src/statements/build.js';
import { balance, expectCleanAudit, login, ref, setup, type TestEnv } from '../helpers.js';

type Me = Awaited<ReturnType<typeof login>>;
const payrollOn = async (me: Me) => {
  const { settings: s } = await me.get('/api/reference');
  await me.post('/api/settings', { ...s, features: { ...s.features, payroll: true } }, 'PUT');
};
const journal = async (env: TestEnv, date: string, debitKey: string, cents: number) => {
  const r = await ref(env.sql);
  const [j] = await env.sql<{ id: string }[]>`insert into journals (date, description, kind) values (${date}, 'Made-up leave provision', 'manual') returning id`;
  await env.sql`insert into journal_lines (journal_id, account_id, debit_cents, credit_cents) values (${j!.id}, ${await r.acc(debitKey)}, ${cents}, 0), (${j!.id}, ${await r.acc('leave_payable')}, 0, ${cents})`;
};

describe('a year end Shap’s leave records don’t reach', () => {
  let env: TestEnv;
  let me: Me;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    await payrollOn(me);
    // On payroll before leave came in: records from 1 December 2026, the opening given.
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Before', salaryCents: 2_000_000, startDate: '2024-03-01', leaveFrom: '2026-12-01', leaveOpeningAnnual: 12 })).id;
    expect(id).toBeTruthy();
    // The accountant's provision at the last year end.
    await journal(env, '2026-02-28', 'salaries', 800_000);
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('is the accountant’s figure: the check says so instead of comparing, the audit leaves it, and it isn’t booked', async () => {
    const s = await buildStatements(env.sql, '2026-02-28');
    const check = s.checks.find((c) => /Annual leave pay owed/.test(c.label))!;
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/Made-up Before start after the year end, so they can’t say what was owed then: the annual leave pay owed at this year end is your accountant’s figure \(Leave pay owed holds R\s?8 000\.00\)/);
    const audit = await auditBooks(env.sql);
    expect(audit.some((i) => /the owner books that year end/.test(i.text))).toBe(false);
    expect(audit.some((i) => i.level === 'ok' && /Leave pay owed at 28 Feb 2026 is the accountant’s figure/.test(i.text))).toBe(true);
    expect((await me.get<{ owed: { uncovered: string[] } }>('/api/leave/pay-owed?fyEnd=2026-02-28')).owed.uncovered).toEqual(['Made-up Before']);
    const r = await me.call({ method: 'POST', url: '/api/leave/pay-owed', payload: { fyEnd: '2026-02-28' } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/can’t say what was owed then: the leave pay owed at that year end is your accountant’s figure/);
    // The provision is still there.
    expect(await balance(env.sql, 'leave_payable', '2026-02-28')).toBe(-800_000);
  });
});

describe('the first booking, when the records don’t reach the year before', () => {
  let env: TestEnv;
  let me: Me;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    await payrollOn(me);
    for (const [name, isDirector, salaryCents] of [['Made-up Director', true, 3_000_000], ['Made-up Clerk', false, 1_200_000]] as const)
      await me.post('/api/employees', { name, isDirector, salaryCents, startDate: '2023-03-01', leaveFrom: '2025-12-01', leaveOpeningAnnual: 10 });
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('takes the directors’ share of what Leave pay owed held as their share now, says so, and moves nothing when nothing changed', async () => {
    const now = (await me.get<{ owed: { cents: number } }>('/api/leave/pay-owed?fyEnd=2026-02-28')).owed;
    expect(now.cents).toBeGreaterThan(0);
    // The accountant's provision a year earlier came to what's owed now, all on salaries.
    await journal(env, '2025-02-28', 'salaries', now.cents);
    const salBefore = await balance(env.sql, 'salaries', '2026-02-28');
    const dirBefore = await balance(env.sql, 'director_salary', '2026-02-28');
    const r = await me.post<{ movedCents: number; directorsAssumed: boolean }>('/api/leave/pay-owed', { fyEnd: '2026-02-28' });
    expect(r.movedCents).toBe(0);
    expect(r.directorsAssumed).toBe(true);
    // Nothing changed in the year: nothing moves between salaries and directors' remuneration.
    expect(await balance(env.sql, 'director_salary', '2026-02-28')).toBe(dirBefore);
    expect(await balance(env.sql, 'salaries', '2026-02-28')).toBe(salBefore);
  });
});

describe('the 28.6 check, with someone’s opening not given', () => {
  let env: TestEnv;
  let me: Me;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    await payrollOn(me);
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Waiting', salaryCents: 1_000_000, startDate: '2023-03-01', leaveFrom: '2025-12-01' })).id;
    // As 057 left them: nothing given. Paid in the year, so the year end's leave pay is looked at.
    await env.sql`update employees set leave_opening_given = false where id = ${id}`;
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2026-01', payDate: '2026-01-25', sourceId: await (await ref(env.sql)).src('Business bank') });
    await me.post(`/api/pay-runs/${run.id}/finalise`);
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('fails, naming them, instead of passing a short figure', async () => {
    const s = await buildStatements(env.sql, '2026-02-28');
    const check = s.checks.find((c) => /Annual leave pay owed/.test(c.label))!;
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/What Made-up Waiting was owed when Shap’s leave records for them started hasn’t been given/);
  });
});

describe('the opening, and the month’s full salary', () => {
  let env: TestEnv;
  let me: Me;
  let bank: string;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    await payrollOn(me);
    bank = await (await ref(env.sql)).src('Business bank');
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('is answered only when it’s given: saving for anything else keeps Leave asking, and a new start day asks again', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Asked', salaryCents: 1_000_000, startDate: '2022-01-01' })).id;
    await env.sql`update employees set leave_from = '2026-11-01', leave_opening_given = false where id = ${id}`;
    const needed = async () => (await me.get<{ people: { id: string; openingNeeded: boolean }[] }>('/api/leave')).people.find((x) => x.id === id)!.openingNeeded;
    const base = { name: 'Made-up Asked', salaryCents: 1_000_000, startDate: '2022-01-01', leaveFrom: '2026-11-01' };
    // The e@syFile details saved, nothing about the opening: still asked.
    await me.post(`/api/employees/${id}`, { ...base, taxDetails: { surname: 'Asked', firstNames: 'Made-up' } }, 'PUT');
    expect(await needed()).toBe(true);
    // Ticked, with nothing owed then: answered.
    await me.post(`/api/employees/${id}`, { ...base, leaveOpeningGiven: true }, 'PUT');
    expect(await needed()).toBe(false);
    // Saved again without the tick: stays answered.
    await me.post(`/api/employees/${id}`, base, 'PUT');
    expect(await needed()).toBe(false);
    // A new day for the records to start: asked again.
    await me.post(`/api/employees/${id}`, { ...base, leaveFrom: '2026-12-01' }, 'PUT');
    expect(await needed()).toBe(true);
    await env.sql`update employees set active = false, end_date = '2026-01-31', leave_from = null where id = ${id}`;
  });

  it('works the month’s full salary out afresh, so a figure typed wrongly and put right doesn’t stay', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Typo', salaryCents: 2_000_000, startDate: '2025-03-01' })).id;
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2026-11', payDate: '2026-11-25', sourceId: bank });
    await me.post(`/api/pay-runs/${run.id}/lines/${id}`, { salaryCents: 20_000_000 }, 'PUT');
    await me.post(`/api/pay-runs/${run.id}/lines/${id}`, { salaryCents: 2_000_000 }, 'PUT');
    const [l] = await env.sql<{ m: string }[]>`select monthly_salary_cents::text as m from pay_lines where run_id = ${run.id} and employee_id = ${id}`;
    expect(Number(l!.m)).toBe(2_000_000);
    // A part month typed lower keeps the salary on file as the full month's.
    await me.post(`/api/pay-runs/${run.id}/lines/${id}`, { salaryCents: 600_000 }, 'PUT');
    const [p] = await env.sql<{ m: string }[]>`select monthly_salary_cents::text as m from pay_lines where run_id = ${run.id} and employee_id = ${id}`;
    expect(Number(p!.m)).toBe(2_000_000);
    await me.post(`/api/pay-runs/${run.id}`, {}, 'DELETE');
  });

  it('gives a draft open across 063 the salary on file, not a part month’s pay', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Draft', salaryCents: 2_000_000, startDate: '2025-03-01' })).id;
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2026-10', payDate: '2026-10-25', sourceId: bank });
    // As a draft was before 063: lowered for a part month, no full salary kept.
    await env.sql`update pay_lines set salary_cents = 580_645, monthly_salary_cents = null where run_id = ${run.id} and employee_id = ${id}`;
    const sql = readFileSync(new URL('../../migrations/063_review_1_34.sql', import.meta.url), 'utf8');
    const update = sql.match(/update pay_lines l set monthly_salary_cents[\s\S]*?;/)![0];
    await env.sql.unsafe(update);
    const [l] = await env.sql<{ m: string }[]>`select monthly_salary_cents::text as m from pay_lines where run_id = ${run.id} and employee_id = ${id}`;
    expect(Number(l!.m)).toBe(2_000_000);
    // And however a draft's line came to hold a part month's pay as its full salary, the next time the
    // run is worked out (the employee saved, say) it's the salary on file again.
    await env.sql`update pay_lines set monthly_salary_cents = salary_cents where run_id = ${run.id} and employee_id = ${id}`;
    await me.post(`/api/employees/${id}`, { name: 'Made-up Draft', salaryCents: 2_000_000, startDate: '2025-03-01' }, 'PUT');
    const [again] = await env.sql<{ m: string }[]>`select monthly_salary_cents::text as m from pay_lines where run_id = ${run.id} and employee_id = ${id}`;
    expect(Number(again!.m)).toBe(2_000_000);
    await me.post(`/api/pay-runs/${run.id}`, {}, 'DELETE');
  });
});
