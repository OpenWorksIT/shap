/**
 * SARS's statements of account (docs/SARS.md): typed in from eFiling, checked against the books on
 * their day, and what the cash-flow forecast takes what's owed from (instead of working out
 * set-offs). Made-up business, people and figures; dates from today, as the forecast's are.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, addMonths, emp201Due, financialYear, monthEnd, vat201Due, vatPeriod } from '@shap/shared';
import { today } from '../src/lib/books.js';
import { cashForecast } from '../src/modules/forecast.js';
import { expectCleanAudit, login, ref, setup, type TestEnv } from './helpers.js';

const now = today();
/** A kind's lines in the forecast, by day and then amount (the forecast's own order within a day isn't what's tested). */
const of = (f: Awaited<ReturnType<typeof cashForecast>>, kind: string) =>
  f.items
    .filter((x) => x.kind === kind)
    .map((x) => ({ date: x.date, cents: x.cents }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.cents - b.cents);

describe('a VAT statement', () => {
  let env: TestEnv;
  let owner: Awaited<ReturnType<typeof login>>;
  let r: Awaited<ReturnType<typeof ref>>;
  let current: { start: string; end: string };
  let last: { start: string; end: string };
  let before: { start: string; end: string };
  beforeAll(async () => {
    env = await setup();
    owner = await login(env.app, 'owner@example.co.za');
    r = await ref(env.sql);
    const { settings } = await owner.get('/api/reference');
    await owner.post('/api/settings', { ...settings, vatRegistered: true, vatNumber: '4000000002', vatCategory: 'C' }, 'PUT');
    current = vatPeriod(now, 'C', settings.fyEndMonth);
    last = vatPeriod(addMonths(current.start, -1), 'C', settings.fyEndMonth);
    before = vatPeriod(addMonths(last.start, -1), 'C', settings.fyEndMonth);
    const client = await owner.post('/api/clients', { name: 'Made-up Client', address: '1 Made-up Street, Fictional Town' });
    for (const [date, cents] of [[before.start, 1_000_000], [last.start, 1_500_000]] as const) {
      const inv = await owner.post('/api/documents', { kind: 'invoice', clientId: client.id, issueDate: date, dueDate: addDays(now, 200), lines: [{ category: 'labour', description: 'Made-up work', qty: 1, unitPriceCents: cents }] });
      await owner.post(`/api/documents/${inv.id}/issue`);
    }
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });
  const pay = async (date: string, cents: number) =>
    owner.post('/api/journals', { date, description: 'Made-up VAT paid to SARS', lines: [{ accountId: await r.acc('vat'), debitCents: cents }, { accountId: await r.acc('bank'), creditCents: cents }] });

  it('is checked: the date, the last period (a VAT period’s last day), by someone who may adjust the books', async () => {
    const bad = (body: object) => owner.call({ method: 'POST', url: '/api/sars-statements', payload: { kind: 'vat', statementDate: last.start, balanceCents: 180_000, lastPeriod: before.end, ...body } });
    expect((await bad({ statementDate: addDays(now, 1) })).json().error).toMatch(/after today/);
    expect((await bad({ lastPeriod: last.end, statementDate: last.start })).json().error).toMatch(/by the statement’s date/);
    expect((await bad({ lastPeriod: addDays(before.end, -1) })).json().error).toMatch(/last day of a VAT period/);
    const site = await login(env.app, 'site@example.co.za');
    expect((await site.call({ method: 'POST', url: '/api/sars-statements', payload: { kind: 'vat', statementDate: last.start, balanceCents: 1, lastPeriod: before.end } })).statusCode).toBe(403);
    expect((await site.call({ method: 'GET', url: '/api/sars-statements' })).statusCode).toBe(403);
  });

  it('is checked against the books: what they show owed on its day for the periods on it', async () => {
    // Without one, the forecast works it out from the books: R1 500 overdue, R2 250 on its VAT201.
    expect(of(await cashForecast(env.sql, now), 'vat')).toEqual([
      { date: now, cents: -150_000 },
      { date: vat201Due(last.end) < now ? now : vat201Due(last.end), cents: -225_000 },
    ]);
    // SARS's statement on the last period's first day: the period before's R1 500 and R300 interest.
    await owner.post('/api/sars-statements', { kind: 'vat', statementDate: last.start, balanceCents: 180_000, lastPeriod: before.end, note: 'Made-up' });
    const { statements } = await owner.get('/api/sars-statements');
    expect(statements).toHaveLength(1);
    // The books on that day: R3 750 on the VAT account, less the R2 250 invoiced after its last period.
    expect(statements[0]).toMatchObject({ kind: 'vat', balanceCents: 180_000, forecast: true, check: { booksCents: 150_000, differenceCents: 30_000 } });
  });

  it('is what the forecast takes as owed, less what’s paid since; the periods after it on their own VAT201s', async () => {
    const lastDue = vat201Due(last.end) < now ? now : vat201Due(last.end);
    let f = await cashForecast(env.sql, now);
    expect(of(f, 'vat')).toEqual([
      { date: now, cents: -180_000 },
      { date: lastDue, cents: -225_000 },
    ]);
    expect(f.items.filter((x) => x.kind === 'vat' && /^VAT owing on SARS’s statement/.test(x.label)).map((x) => x.label)).toEqual([expect.stringMatching(/^VAT owing on SARS’s statement of .+, for the returns to the period ending .+ \(VAT201, as if paid now\)$/)]);
    // R1 000 paid after it: R800 left on it.
    await pay(addDays(last.start, 1), 100_000);
    f = await cashForecast(env.sql, now);
    expect(of(f, 'vat')).toEqual([
      { date: now, cents: -80_000 },
      { date: lastDue, cents: -225_000 },
    ]);
    expect(f.items.find((x) => x.kind === 'vat' && /^VAT owing on SARS’s statement/.test(x.label))!.label).toMatch(/less what’s been paid to SARS since/);
    // R2 000 more: the statement's paid, and R1 200 off the last period's.
    await pay(addDays(last.start, 2), 200_000);
    expect(of(await cashForecast(env.sql, now), 'vat')).toEqual([{ date: lastDue, cents: -105_000 }]);
  });

  it('typed again for the same day replaces it; a credit SARS owes isn’t counted as coming in', async () => {
    await owner.post('/api/sars-statements', { kind: 'vat', statementDate: last.start, balanceCents: -50_000, lastPeriod: before.end });
    const { statements } = await owner.get('/api/sars-statements');
    expect(statements).toHaveLength(1);
    expect(statements[0].balanceCents).toBe(-50_000);
    // Nothing on it to pay; the R3 000 paid since comes off the last period's R2 250 (and R750 off this one's).
    expect(of(await cashForecast(env.sql, now), 'vat')).toEqual([]);
  });

  it('isn’t used by the forecast once it’s more than six months old, and goes when deleted', async () => {
    const old = addMonths(now, -7);
    const p = vatPeriod(addMonths(old, -1), 'C', 2);
    await owner.post('/api/sars-statements', { kind: 'vat', statementDate: old, balanceCents: 999_900, lastPeriod: p.end });
    const { statements } = await owner.get('/api/sars-statements');
    expect(statements.map((s: { statementDate: string; forecast: boolean }) => [s.statementDate, s.forecast])).toEqual([
      [last.start, true],
      [old, false],
    ]);
    for (const s of statements) await owner.post(`/api/sars-statements/${s.id}`, {}, 'DELETE');
    expect((await owner.get('/api/sars-statements')).statements).toEqual([]);
    // Back to the books' own: R1 500 and R2 250 owed, R3 000 paid since the last period began.
    expect(of(await cashForecast(env.sql, now), 'vat')).toEqual([{ date: vat201Due(last.end) < now ? now : vat201Due(last.end), cents: -75_000 }]);
    const log = await env.sql<{ action: string }[]>`select action from audit_log where entity = 'sars_statement' order by id`;
    expect(log.map((l) => l.action)).toEqual(['create', 'create', 'create', 'delete', 'delete']);
  });

  it('shows the newest 60, each checked against the books, and counts the older ones kept', async () => {
    // From 1.34's security review: years of statements were each checked on every look.
    const days = Array.from({ length: 64 }, (_, k) => addMonths(now, -(k + 1)));
    for (const d of days) await env.sql`insert into sars_statements (kind, statement_date, balance_cents, last_period, note) values ('paye', ${d}, 1000, ${monthEnd(addMonths(d, -1))}, '')`;
    const r = await owner.get('/api/sars-statements');
    expect(r.statements).toHaveLength(60);
    expect(r.statements[0].statementDate).toBe(days[0]);
    expect(r.older).toBe(4);
    await env.sql`delete from sars_statements`;
  });
});

describe('a PAYE statement (EMPSA) and an income tax one', () => {
  let env: TestEnv;
  let owner: Awaited<ReturnType<typeof login>>;
  let bank: string;
  const m1 = addMonths(`${now.slice(0, 8)}01`, -2).slice(0, 7);
  const m2 = addMonths(`${now.slice(0, 8)}01`, -1).slice(0, 7);
  let m1Total = 0;
  let fyEndMonth = 2;
  beforeAll(async () => {
    env = await setup();
    owner = await login(env.app, 'owner@example.co.za');
    bank = await (await ref(env.sql)).src('Business bank');
    const { settings } = await owner.get('/api/reference');
    fyEndMonth = settings.fyEndMonth;
    await owner.post('/api/settings', { ...settings, payeRegistered: true, payeRef: '7230767891', features: { ...settings.features, payroll: true } }, 'PUT');
    await owner.post('/api/employees', { name: 'Made-up Employee', salaryCents: 3_000_000, startDate: `${m1}-01`, idNumber: '8001015009087', taxNumber: '0001339050' });
    for (const m of [m1, m2]) {
      const run = await owner.post('/api/pay-runs', { period: m, payDate: `${m}-25`, sourceId: bank });
      await owner.post(`/api/pay-runs/${run.id}/finalise`);
    }
    m1Total = (await owner.get('/api/payroll/sars')).emp201.find((x: { period: string }) => x.period === m1).totalCents;
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('takes the months on SARS’s statement from it, and the months after from the pay runs', async () => {
    // Without it: the first month's EMP201 overdue, then the second's and the months to come.
    const before = of(await cashForecast(env.sql, now), 'emp201');
    expect(before).toContainEqual({ date: now, cents: -m1Total });
    const rest = (xs: { date: string; cents: number }[], drop: { date: string; cents: number }) => {
      const i = xs.findIndex((x) => x.date === drop.date && x.cents === drop.cents);
      return [...xs.slice(0, i), ...xs.slice(i + 1)];
    };
    const after = rest(before, { date: now, cents: -m1Total });
    const S = `${m2}-10`;
    expect((await owner.call({ method: 'POST', url: '/api/sars-statements', payload: { kind: 'paye', statementDate: S, balanceCents: m1Total + 10_000, lastPeriod: `${m2}-01` } })).json().error).toMatch(/last month/);
    await owner.post('/api/sars-statements', { kind: 'paye', statementDate: S, balanceCents: m1Total + 10_000, lastPeriod: monthEnd(`${m1}-01`) });
    const { statements } = await owner.get('/api/sars-statements');
    // The books on that day: the first month's, owed (the second's pay run is later).
    expect(statements[0]).toMatchObject({ kind: 'paye', check: { booksCents: m1Total, differenceCents: 10_000 } });
    let f = await cashForecast(env.sql, now);
    expect(rest(of(f, 'emp201'), { date: now, cents: -(m1Total + 10_000) })).toEqual(after);
    expect(of(f, 'emp201')).toHaveLength(before.length);
    expect(f.items.filter((x) => x.kind === 'emp201' && /owing on SARS’s statement/.test(x.label)).map((x) => x.label)).toEqual([expect.stringMatching(/^PAYE, UIF and SDL owing on SARS’s statement of .+, for the months to .+ \(EMP201, as if paid now\)$/)]);
    // The first month's EMP201 paid after it: SARS's R100 is what's left.
    await owner.post('/api/sars-payments', { kind: 'emp201', period: m1, date: addDays(S, 1), amountCents: m1Total, sourceId: bank });
    f = await cashForecast(env.sql, now);
    expect(rest(of(f, 'emp201'), { date: now, cents: -10_000 })).toEqual(after);
    expect(of(f, 'emp201')).toHaveLength(before.length);
    expect(emp201Due(m1) < now).toBe(true);
  });

  it('puts what SARS’s income tax statement shows owing in the forecast, less provisional tax paid since', async () => {
    const S = addDays(now, -10);
    const year = financialYear(addMonths(S, -12), fyEndMonth).end;
    expect(of(await cashForecast(env.sql, now), 'income_tax')).toEqual([]);
    await owner.post('/api/sars-statements', { kind: 'income_tax', statementDate: S, balanceCents: 500_000, lastPeriod: year });
    expect(of(await cashForecast(env.sql, now), 'income_tax')).toEqual([{ date: now, cents: -500_000 }]);
    await owner.post('/api/sars-payments', { kind: 'irp6', period: year.slice(0, 7), date: addDays(S, 1), amountCents: 200_000, sourceId: bank });
    expect(of(await cashForecast(env.sql, now), 'income_tax')).toEqual([{ date: now, cents: -300_000 }]);
    const it = (await owner.get('/api/sars-statements')).statements.find((s: { kind: string }) => s.kind === 'income_tax');
    // Nothing in the books' income tax account on its day: all of SARS's is the difference.
    expect(it.check).toMatchObject({ booksCents: 0, differenceCents: 500_000 });
    // Provisional tax for a later year (1.34's SARS review): on SARS's provisional tax statement
    // until that year is assessed, so it doesn't pay what this statement shows owing.
    const later = addMonths(`${year.slice(0, 7)}-01`, 12).slice(0, 7);
    await owner.post('/api/sars-payments', { kind: 'irp6', period: later, date: addDays(S, 2), amountCents: 150_000, sourceId: bank });
    expect(of(await cashForecast(env.sql, now), 'income_tax')).toEqual([{ date: now, cents: -300_000 }]);
    // Paid before the statement for a later year: not in the books' figure for it either.
    await owner.post('/api/sars-payments', { kind: 'irp6', period: later, date: addDays(S, -3), amountCents: 70_000, sourceId: bank });
    const again = (await owner.get('/api/sars-statements')).statements.find((s: { kind: string }) => s.kind === 'income_tax');
    expect(again.check).toMatchObject({ booksCents: 0, differenceCents: 500_000 });
    // Tax journalled after the last year, on a day that isn't a year end: an assessed year's
    // under-provision, booked when it's known (1.34's third review). It's on SARS's statement, so it
    // stays in the books' figure. (A later year's own charge, dated on its year end, is taken off:
    // review-1.34/round3.test.ts.)
    const r = await ref(env.sql);
    const [j] = await env.sql<{ id: string }[]>`insert into journals (date, description, kind) values (${addDays(S, -1)}, 'Made-up income tax under-provided', 'manual') returning id`;
    await env.sql`insert into journal_lines (journal_id, account_id, debit_cents, credit_cents) values (${j!.id}, ${await r.acc('income_tax')}, 200_000, 0), (${j!.id}, ${await r.acc('income_tax_payable')}, 0, 200_000)`;
    const third = (await owner.get('/api/sars-statements')).statements.find((s: { kind: string }) => s.kind === 'income_tax');
    expect(third.check).toMatchObject({ booksCents: 200_000, differenceCents: 300_000 });
  });
});
