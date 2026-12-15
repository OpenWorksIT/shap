/**
 * From 1.34's IFRS review: usage to a year end invoiced after it is listed to accrue (23.14) and
 * the revenue policy says so; a linked Sorted's patients' accounts long overdue are in the 11.21
 * check, and its bad debts in the operating profit note (11.48(c)), its shortfalls off revenue.
 * Made-up books.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildStatements } from '../../src/statements/build.js';
import { expectCleanAudit, login, setup, type TestEnv } from '../helpers.js';

describe('the statements, after 1.34’s IFRS review', () => {
  let env: TestEnv;
  let owner: Awaited<ReturnType<typeof login>>;
  const fyEnd = '2026-02-28';
  beforeAll(async () => {
    env = await setup();
    owner = await login(env.app, 'owner@example.co.za');
  });
  afterAll(() => env.close());

  it('lists usage up to the year end invoiced after it, with its cost, for the accountant to accrue', async () => {
    await env.sql`update settings set features = features || ${env.sql.json({ usageBilling: true })}, fy_end_month = 2`;
    const clientId = (await owner.post('/api/clients', { name: 'Made-up Practice', email: 'accounts@made-up-practice.example', address: '1 Made-up Road' })).id;
    const made = await owner.post<{ id: string; key: string }>('/api/usage/sources', { clientId, name: 'Claims switching', reference: '0123456', password: 'test-password-1' });
    await owner.post('/api/usage/prices', { kind: 'claim', label: 'Claims sent', chargeCents: 500, costCents: 300, fromDate: '2020-01-01' });
    const r = await env.app.inject({ method: 'POST', url: '/api/usage/month', payload: { month: '2026-02', lines: [{ kind: 'claim', count: 40 }] }, headers: { authorization: `Bearer ${made.key}` } });
    expect(r.statusCode, r.body).toBe(201);
    // Issue it (it's a draft): dated today, after the year end.
    const [m] = await env.sql<{ documentId: string }[]>`select document_id from usage_months where source_id = ${made.id}`;
    await owner.post(`/api/documents/${m!.documentId}/issue`, {});
    const s = await buildStatements(env.sql, fyEnd);
    const check = s.checks.find((c) => /Usage to the year end/.test(c.label))!;
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/1 month of usage up to the year end was invoiced after it or is still drafts \(R\s?200\.00 invoiced, before VAT\)/);
    expect(check.detail).toMatch(/R\s?120\.00 of the supplier’s cost/);
    expect(s.notes.find((n) => n.key === 'policies')!.paragraphs!.join(' ')).toMatch(/recognised in the month they were used, though invoiced once the month is over/);
    // Voided after the year end: not invoiced at all (1.34's second IFRS review).
    await env.sql`update documents set status = 'void' where id = ${m!.documentId}`;
    const v = (await buildStatements(env.sql, fyEnd)).checks.find((c) => /Usage to the year end/.test(c.label))!;
    expect(v.detail).toMatch(/1 month of usage up to the year end was invoiced after it or is still drafts, with R\s?120\.00 of the supplier’s cost/);
    expect(v.detail).not.toMatch(/invoiced, before VAT/);
    await env.sql`update documents set status = 'issued' where id = ${m!.documentId}`;
  });

  it('counts a linked Sorted’s long-overdue patients’ accounts and its bad debts, and takes its shortfalls off revenue', async () => {
    const [debtors] = await env.sql<{ id: string }[]>`select ensure_account('sorted_debtors', 'Patients’ accounts (Sorted)', 'asset', ${['1110']}) as id`;
    const [bad] = await env.sql<{ id: string }[]>`select ensure_account('sorted_written_off', 'Patients’ accounts written off (Sorted)', 'expense', ${['6171']}) as id`;
    const [short] = await env.sql<{ id: string }[]>`select ensure_account('sorted_shortfalls', 'Medical aid shortfalls accepted (Sorted)', 'income', ${['4190']}) as id`;
    const [fees] = await env.sql<{ id: string }[]>`select ensure_account('sorted_fees_psychology', 'Psychology fees (Sorted)', 'income', ${['4110']}) as id`;
    const [link] = await env.sql<{ id: string }[]>`
      insert into sorted_links (base_url, practice_name, starts_on, debtors_account_id, unlinked_at) values ('https://sorted.made-up.example', 'Made-up Practice', '2024-01-01', ${debtors!.id}, now()) returning id`;
    const entry = (kind: string, key: string, date: string, cents: number, account: string, invoice = '') =>
      env.sql`insert into sorted_entries (link_id, kind, key, date, invoice, excl_vat_cents, total_cents, account_id) values (${link!.id}, ${kind}, ${key}, ${date}, ${invoice}, ${kind === 'invoice' ? cents : 0}, ${cents}, ${account})`;
    await entry('invoice', 'INV-000001', '2024-11-15', 90_000, fees!.id);
    await entry('invoice', 'INV-000002', '2025-11-15', 150_000, fees!.id);
    await entry('write_off', 'w1', '2025-12-01', 20_000, bad!.id, 'INV-000002');
    await entry('write_off', 'w2', '2025-12-01', 30_000, short!.id, 'INV-000002');
    const s = await buildStatements(env.sql, fyEnd);
    const overdue = s.checks.find((c) => /Receivables will be recovered/.test(c.label))!;
    expect(overdue.ok).toBe(false);
    expect(overdue.detail).toMatch(/1 invoice more than a year overdue at the year end \(R\s?900\.00\), 1 of them patients’ accounts from Sorted/);
    const note = s.notes.find((n) => n.key === 'operating_profit')!;
    expect(JSON.stringify(note)).toMatch(/Bad debts written off/);
    const rows = note.tables[0]!.rows as { label: string; current: number }[];
    expect(rows.find((r) => r.label === 'Bad debts written off')!.current).toBe(20_000);
    // The revenue note: the shortfall as less beside the fees, and the rows add up (1.34's second
    // IFRS review: each row was shown as a positive amount).
    const revenue = s.notes.find((n) => n.key === 'revenue')!.tables[0]!.rows as { label: string; current: number }[];
    const shortfall = revenue.find((r) => r.label === 'Medical aid shortfalls accepted (Sorted)')!.current;
    expect(shortfall).toBe(-30_000);
    const total = revenue.find((r) => r.label === 'Total')!.current;
    expect(revenue.filter((r) => r.label !== 'Total').reduce((t, r) => t + r.current, 0)).toBe(total);
    expect(s.checks.find((c) => /Receivables will be recovered/.test(c.label))!.detail).toMatch(/\(to write off in Sorted\)/);
    await env.sql`delete from sorted_entries where link_id = ${link!.id}`;
    await env.sql`delete from sorted_links where id = ${link!.id}`;
  });

  it('leaves the books clean', async () => {
    await expectCleanAudit(env.sql);
  });
});
