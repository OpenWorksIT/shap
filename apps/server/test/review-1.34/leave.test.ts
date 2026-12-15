/**
 * From 1.34's reviews of Leave: a day's pay from the month's full salary on a part month, leave
 * that stops when someone's no longer employed, the opening balances asked for, the year end's
 * check against Leave pay owed itself, and the directors' share of what an accountant's journal put
 * there. Made-up people and figures.
 */
import { dailyRateCents } from '@shap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditBooks } from '../../src/audit/books.js';
import { buildStatements } from '../../src/statements/build.js';
import { balance, expectCleanAudit, login, ref, setup, type TestEnv } from '../helpers.js';

describe('leave, after 1.34’s reviews', () => {
  let env: TestEnv;
  let me: Awaited<ReturnType<typeof login>>;
  let bank: string;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    bank = await (await ref(env.sql)).src('Business bank');
    const { settings: s } = await me.get('/api/reference');
    await me.post('/api/settings', { ...s, features: { ...s.features, payroll: true } }, 'PUT');
  });
  afterAll(async () => {
    await env.close();
  });

  it('pays out leave on leaving at a day’s pay of the month’s full salary, though the month paid less', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Leaver', salaryCents: 2_000_000, startDate: '2025-03-01', endDate: '2026-10-09' })).id;
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2026-10', payDate: '2026-10-25', sourceId: bank });
    // A part month: nine days of October's pay.
    await me.post(`/api/pay-runs/${run.id}/lines/${id}`, { salaryCents: 580_645 }, 'PUT');
    const line = (await me.get<{ lines: { employeeId: string; leavePaidOutDays: string; leavePaidOutCents: string }[] }>(`/api/pay-runs/${run.id}`)).lines.find((x) => x.employeeId === id)!;
    expect(Number(line.leavePaidOutCents)).toBe(Math.round(Number(line.leavePaidOutDays) * Math.round(dailyRateCents(2_000_000, 5))));
    expect(Number(line.leavePaidOutCents)).toBeGreaterThan(2_000_000);
    await me.post(`/api/pay-runs/${run.id}`, {}, 'DELETE');
  });

  it('stops someone’s leave where their pay did when they’re no longer employed, with no leaving day', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Gone', salaryCents: 1_000_000, startDate: '2025-03-01' })).id;
    const run = await me.post<{ id: string }>('/api/pay-runs', { period: '2025-08', payDate: '2025-08-25', sourceId: bank });
    await me.post(`/api/pay-runs/${run.id}/finalise`, {});
    await env.sql`update employees set active = false where id = ${id}`;
    const l = await me.get<{ people: { id: string; endDate: string | null; terms: { endDate: string | null }; balances: { annual: { earnedDays: number } } }[] }>('/api/leave?on=2026-02-28');
    const p = l.people.find((x) => x.id === id)!;
    expect(p.terms.endDate).toBe('2025-08-31');
    // Six months of the year's 15 days, not the whole year's.
    expect(p.balances.annual.earnedDays).toBeLessThan(8);
    await env.sql`update employees set active = true, end_date = '2025-08-31' where id = ${id}`;
  });

  it('asks what someone already employed was owed when Shap’s leave records for them started, until it’s given', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Longtimer', salaryCents: 1_500_000, startDate: '2022-01-01' })).id;
    // As 057 left everyone already on payroll: records from the update's day, nothing given.
    await env.sql`update employees set leave_from = '2026-11-01', leave_opening_given = false where id = ${id}`;
    const l = await me.get<{ people: { id: string; openingNeeded: boolean; warnings: string[] }[] }>('/api/leave');
    const p = l.people.find((x) => x.id === id)!;
    expect(p.openingNeeded).toBe(true);
    expect(p.warnings.join(' ')).toMatch(/start on 1 November 2026 with nothing owed then. Under Employees, give what they were owed that day/);
    // Saved from Employees (which shows the opening balances): given.
    const e = (await me.get<Record<string, unknown>[]>('/api/employees')).find((x) => x.id === id)!;
    await me.post(`/api/employees/${id}`, { name: e.name, salaryCents: Number(e.salaryCents), startDate: '2022-01-01', leaveFrom: '2026-11-01', leaveOpeningAnnual: 7 }, 'PUT');
    expect((await me.get<{ people: { id: string; openingNeeded: boolean }[] }>('/api/leave')).people.find((x) => x.id === id)!.openingNeeded).toBe(false);
    // (Gone, with records from the day they started, so the year ends the tests below book reach them.)
    await env.sql`update employees set active = false, end_date = '2026-01-31', leave_from = null where id = ${id}`;
  });

  it('checks Leave pay owed itself at the year end: last year’s figure left there after the leave was paid out shows', async () => {
    const acc = await (await ref(env.sql)).acc('leave_payable');
    const sal = await (await ref(env.sql)).acc('salaries');
    // An accountant's journal left R9 000 in Leave pay owed at 28 February 2026; nothing's owed now by the records.
    const [j] = await env.sql<{ id: string }[]>`insert into journals (date, description, kind) values ('2026-02-28', 'Made-up leave provision', 'manual') returning id`;
    await env.sql`insert into journal_lines (journal_id, account_id, debit_cents, credit_cents) values (${j!.id}, ${sal}, 900_000, 0), (${j!.id}, ${acc}, 0, 900_000)`;
    const s = await buildStatements(env.sql, '2026-02-28');
    const check = s.checks.find((c) => /Annual leave pay owed/.test(c.label))!;
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/Leave pay owed holds R\s?9 000\.00/);
    expect((await auditBooks(env.sql)).some((i) => i.level === 'warn' && /Leave pay owed in the books holds/.test(i.text))).toBe(true);
    await env.sql`delete from journals where id = ${j!.id}`;
  });

  it('takes the directors’ share of what an accountant’s journal left in Leave pay owed from the records then', async () => {
    const dir = (await me.post<{ id: string }>('/api/employees', { name: 'Made-up Director', salaryCents: 3_000_000, startDate: '2024-03-01', isDirector: true })).id;
    const acc = await (await ref(env.sql)).acc('leave_payable');
    const sal = await (await ref(env.sql)).acc('director_salary');
    // The accountant's own journal at 28 February 2025: the director's leave owed then, to the cent.
    const owedThen = (await me.get<{ owed: { cents: number; people: { employeeId: string; cents: number }[] } }>('/api/leave/pay-owed?fyEnd=2025-02-28')).owed;
    const theirs = owedThen.people.find((p) => p.employeeId === dir)?.cents ?? 0;
    expect(theirs).toBeGreaterThan(0);
    const [j] = await env.sql<{ id: string }[]>`insert into journals (date, description, kind) values ('2025-02-28', 'Made-up leave provision', 'manual') returning id`;
    await env.sql`insert into journal_lines (journal_id, account_id, debit_cents, credit_cents) values (${j!.id}, ${sal}, ${owedThen.cents}, 0), (${j!.id}, ${acc}, 0, ${owedThen.cents})`;
    const before = await balance(env.sql, 'director_salary', '2026-02-28');
    await me.post('/api/leave/pay-owed', { fyEnd: '2026-02-28' });
    const owedNow = (await me.get<{ owed: { people: { employeeId: string; cents: number }[] } }>('/api/leave/pay-owed?fyEnd=2026-02-28')).owed.people.find((p) => p.employeeId === dir)!.cents;
    // Only the director's year's change goes to directors' remuneration.
    expect((await balance(env.sql, 'director_salary', '2026-02-28')) - before).toBe(owedNow - theirs);
    await env.sql`update employees set active = false, end_date = '2026-03-31' where id = ${dir}`;
  });

  it('keeps employees’ bank and SARS details from someone who only reads the payroll', async () => {
    const id = (await me.post<{ id: string }>('/api/employees', {
      name: 'Made-up Private',
      salaryCents: 1_000_000,
      startDate: '2026-03-01',
      bankDetails: 'Made-up Bank 123456789',
      taxDetails: { surname: 'Private', firstNames: 'Made-up', cell: '082 555 0123', bankType: 1, bankNumber: '9876543210', bankBranch: '250655', bankHolder: 'M Private', bankRelationship: 1 },
    })).id;
    const accountant = await login(env.app, 'accountant@example.co.za');
    const theirs = await accountant.call({ method: 'GET', url: '/api/employees' });
    expect(theirs.statusCode).toBe(200);
    expect(theirs.body).not.toContain('9876543210');
    expect(theirs.body).not.toContain('Made-up Bank 123456789');
    expect(theirs.body).toContain('Made-up Private');
    expect(JSON.stringify(await me.get('/api/employees'))).toContain('9876543210');
    await env.sql`update employees set active = false, end_date = '2026-03-31' where id = ${id}`;
  });

  it('leaves the books clean', async () => {
    await expectCleanAudit(env.sql);
  });
});
