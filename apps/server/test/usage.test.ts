/** Usage billing (docs/USAGE.md): a service's months in, each client invoiced, the supplier's invoice checked. */
import { compareUsage, MAX_SUPPLIER_ROWS, MAX_USAGE_COUNT, monthLastDay, priceOn, readSupplierUsage, usageMonthInput, type UsagePrice } from '@shap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv } from '../src/modules/clients.js';
import { appVersion } from '../src/modules/system.js';
import { expectCleanAudit, login, sessionFor, setup, type TestEnv } from './helpers.js';

const prices: UsagePrice[] = [
  { kind: 'claim', label: 'Claims sent', chargeCents: 500, costCents: 300, supplierName: 'Claim txn', fromDate: '2026-01-01' },
  { kind: 'claim', label: 'Claims sent', chargeCents: 600, costCents: 350, supplierName: 'Claim txn', fromDate: '2026-12-01' },
];

describe('the parts, without a database', () => {
  it('finds the price on a day, and a month’s last day', () => {
    expect(monthLastDay('2027-02')).toBe('2027-02-28');
    expect(monthLastDay('2028-02')).toBe('2028-02-29');
    expect(priceOn(prices, 'claim', '2026-11-30')?.chargeCents).toBe(500);
    expect(priceOn(prices, 'claim', '2026-12-31')?.chargeCents).toBe(600);
    expect(priceOn(prices, 'claim', '2025-12-31')).toBeNull();
    expect(priceOn(prices, 'reversal', '2026-12-31')).toBeNull();
  });

  it('takes a month once per kind, in the shape it asks for', () => {
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [{ kind: 'claim', count: 3 }] }).success).toBe(true);
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [{ kind: 'claim', count: 3 }, { kind: 'claim', count: 1 }] }).success).toBe(false);
    expect(usageMonthInput.safeParse({ month: '2026-13', lines: [{ kind: 'claim', count: 3 }] }).success).toBe(false);
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [{ kind: 'Claims!', count: 3 }] }).success).toBe(false);
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [{ kind: 'claim', count: -1 }] }).success).toBe(false);
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [] }).success).toBe(false);
  });

  it('reads a supplier’s file and lines it up with what came in', () => {
    const read = readSupplierUsage(parseCsv('Account,Transaction type,Quantity,Amount\n0123456,Claim txn,41,"143.50"\n0123456,Mystery,2,\n,Claim txn,3,\nTotal,,x,\n'));
    expect(read).toEqual({ lines: [{ reference: '0123456', name: 'Claim txn', count: 41, amountCents: 14350 }, { reference: '0123456', name: 'Mystery', count: 2, amountCents: null }], skipped: 2 });
    expect(readSupplierUsage(parseCsv('a,b\n1,2\n')).why).toMatch(/header row/);
    const rows = compareUsage([{ reference: '0123456', clientName: 'Made-up Practice', kind: 'claim', count: 40 }], read.lines, prices, '2026-11');
    expect(rows).toEqual([
      { reference: '0123456', clientName: 'Made-up Practice', kind: null, supplierName: 'Mystery', ours: null, theirs: 2, expectedCents: null, billedCents: null, ok: false },
      { reference: '0123456', clientName: 'Made-up Practice', kind: 'claim', supplierName: 'Claim txn', ours: 40, theirs: 41, expectedCents: 41 * 300, billedCents: 14350, ok: false },
    ]);
    const agreed = compareUsage([{ reference: '0123456', clientName: 'Made-up Practice', kind: 'claim', count: 41 }], read.lines.slice(0, 1), prices, '2026-11');
    expect(agreed.map((r) => r.ok)).toEqual([true]);
  });

  // From 1.34's reviews.
  it('reads the count from the count’s column, not from a “Practice number”', () => {
    const read = readSupplierUsage(parseCsv('Practice number,Type,Count\n0123456,Claim txn,7\n'));
    expect(read.lines).toEqual([{ reference: '0123456', name: 'Claim txn', count: 7, amountCents: null }]);
  });

  it('adds up two sources with the same reference and kind', () => {
    const rows = compareUsage(
      [
        { reference: '0123456', clientName: 'Made-up Practice', kind: 'claim', count: 10 },
        { reference: '0123456', clientName: 'Made-up Practice', kind: 'claim', count: 5 },
      ],
      [{ reference: '0123456', name: 'Claim txn', count: 15, amountCents: null }],
      prices,
      '2026-11',
    );
    expect(rows).toEqual([expect.objectContaining({ ours: 15, theirs: 15, ok: true })]);
  });

  it('takes no more of a kind than an invoice line holds, and no more rows than it can check quickly', () => {
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [{ kind: 'claim', count: MAX_USAGE_COUNT }] }).success).toBe(true);
    expect(usageMonthInput.safeParse({ month: '2026-11', lines: [{ kind: 'claim', count: MAX_USAGE_COUNT + 1 }] }).success).toBe(false);
    const big = ['Account,Type,Count', ...Array.from({ length: MAX_SUPPLIER_ROWS + 1 }, (_, i) => `${i},Claim txn,1`)].join('\n');
    expect(readSupplierUsage(parseCsv(big)).why).toMatch(/more than/);
    // The most rows against the most prices: quick, not a held-up server.
    const many: UsagePrice[] = Array.from({ length: 500 }, (_, i) => ({ kind: `k${i}`, label: `Kind ${i}`, chargeCents: 1, costCents: 1, supplierName: `Kind ${i}`, fromDate: '2026-01-01' }));
    const rows = Array.from({ length: MAX_SUPPLIER_ROWS }, (_, i) => ({ reference: `R${i % 2000}`, name: `Kind ${i % 600}`, count: 1, amountCents: null }));
    const ours = Array.from({ length: 2000 }, (_, i) => ({ reference: `R${i}`, clientName: `Client ${i}`, kind: `k${i % 500}`, count: 1 }));
    const started = Date.now();
    compareUsage(ours, rows, many, '2026-11');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('usage billing', () => {
  let env: TestEnv;
  let owner: Awaited<ReturnType<typeof login>>;
  let clientId: string;
  let key = '';
  let sourceId = '';
  // Months that are over, and this one.
  const now = new Date();
  const ym = (back: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return d.toISOString().slice(0, 7);
  };
  const send = (body: unknown, k = key) =>
    env.app.inject({ method: 'POST', url: '/api/usage/month', payload: body as never, headers: k ? { authorization: `Bearer ${k}` } : {} });
  const month = (m: string) => env.sql<{ id: string; documentId: string | null; problem: string | null }[]>`
    select id, document_id, problem from usage_months where source_id = ${sourceId} and month = ${m}`;

  beforeAll(async () => {
    env = await setup({ env: { SMTP_URL: 'smtp://mail.example.invalid:25' } });
    owner = await login(env.app, 'owner@example.co.za');
    clientId = (await owner.post('/api/clients', { name: 'Made-up Practice', email: 'accounts@made-up-practice.example' })).id;
  });
  afterAll(() => env.close());

  it('is switched off until the business switches it on', async () => {
    expect((await owner.call({ method: 'GET', url: '/api/usage' })).statusCode).toBe(400);
    await env.sql`update settings set features = features || ${env.sql.json({ usageBilling: true })}`;
    expect((await owner.call({ method: 'GET', url: '/api/usage' })).statusCode).toBe(200);
  });

  it('gives a source its key once, with the owner’s password, and only the owner', async () => {
    const body = { clientId, name: 'Claims switching', reference: '0123456', fixedDescription: 'Running the claims connection', fixedCents: 25000 };
    const wrong = await owner.call({ method: 'POST', url: '/api/usage/sources', payload: { ...body, password: 'wrong-password-1' } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('Your password is incorrect');
    // Without a password: asked for, and counted as a wrong try (it's checked against the hash like any other).
    const tries = async () => (await env.sql<{ n: number }[]>`select count(*)::int as n from audit_log where action = 'password_failed'`)[0]!.n;
    const before = await tries();
    const none = await owner.call({ method: 'POST', url: '/api/usage/sources', payload: body });
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toBe('Enter your password to confirm');
    expect(await tries()).toBe(before + 1);
    expect((await owner.get('/api/usage')).sources).toEqual([]);
    const accountant = await sessionFor(env, 'accountant@example.co.za');
    expect((await accountant.call({ method: 'POST', url: '/api/usage/sources', payload: { ...body, password: 'test-password-1' } })).statusCode).toBe(403);
    const made = await owner.post<{ id: string; key: string }>('/api/usage/sources', { ...body, password: 'test-password-1' });
    expect(made.key).toMatch(/^usage\.[A-Za-z0-9_-]{40,}$/);
    key = made.key;
    sourceId = made.id;
    const listed = await owner.get('/api/usage');
    expect(listed.sources).toEqual([expect.objectContaining({ id: sourceId, clientName: 'Made-up Practice', hasKey: true, send: false })]);
    expect(JSON.stringify(listed)).not.toContain(made.key.slice(6));
    // The accountant reads it; site staff don't.
    expect((await accountant.call({ method: 'GET', url: '/api/usage' })).statusCode).toBe(200);
    const site = await sessionFor(env, 'site@example.co.za');
    expect((await site.call({ method: 'GET', url: '/api/usage' })).statusCode).toBe(403);
  });

  it('takes a month that’s over, with its source’s key, and nothing else', async () => {
    const good = { month: ym(1), lines: [{ kind: 'claim', count: 40 }, { kind: 'membership_check', count: 12 }, { kind: 'reversal', count: 0 }] };
    expect((await send(good, '')).statusCode).toBe(401);
    expect((await send(good, `usage.${'x'.repeat(43)}`)).statusCode).toBe(401);
    // A session is no key.
    expect((await owner.call({ method: 'POST', url: '/api/usage/month', payload: good })).statusCode).toBe(401);
    expect((await send({ ...good, month: ym(0) })).json()).toMatchObject({ code: 'month_not_over' });
    expect((await send({ ...good, month: ym(30) })).statusCode).toBe(400);
    expect((await send({ month: ym(1), lines: 'lots' })).statusCode).toBe(400);
  });

  it('invoices the month at the prices set, leaving it a draft while something has no price', async () => {
    await owner.post('/api/usage/prices', { kind: 'claim', label: 'Claims sent', chargeCents: 500, costCents: 300, supplierName: 'Claim txn', fromDate: '2020-01-01' });
    // A price from a day after the month doesn't apply to it.
    await owner.post('/api/usage/prices', { kind: 'claim', label: 'Claims sent', chargeCents: 900, costCents: 300, supplierName: 'Claim txn', fromDate: `${ym(0)}-01` });
    const good = { month: ym(1), lines: [{ kind: 'claim', count: 40 }, { kind: 'membership_check', count: 12 }, { kind: 'reversal', count: 0 }] };
    const res = await send(good);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ received: true });
    const [m] = await month(ym(1));
    expect(m!.problem).toMatch(/^No price for membership_check on .*left as a draft without it/);
    const doc = await owner.get(`/api/documents/${m!.documentId}`);
    expect(doc.doc ?? doc).toMatchObject({ status: 'draft', clientId });
    const lines = (doc.lines as { description: string; qty: number; unitPriceCents: number }[]).map((l) => [l.description, Number(l.qty), Number(l.unitPriceCents)]);
    expect(lines).toEqual([
      [expect.stringMatching(/^Running the claims connection, /), 1, 25000],
      [expect.stringMatching(/^Claims sent, /), 40, 500],
    ]);
    // The same month again: already in. Other counts: refused, the month doesn't change.
    expect((await send(good)).json()).toEqual({ received: true, already: true });
    expect((await send({ ...good, lines: [{ kind: 'claim', count: 41 }] })).json()).toMatchObject({ code: 'month_differs' });
    expect((await month(ym(1))).length).toBe(1);
    await expect(env.sql`update usage_months set lines = '[]' where id = ${m!.id}`).rejects.toThrow(/kept as it came/);
    await expect(env.sql`delete from usage_months where id = ${m!.id}`).rejects.toThrow(/kept as it came/);
  });

  it('makes a month’s invoice again once its draft is deleted', async () => {
    const [m] = await month(ym(1));
    await owner.post(`/api/documents/${m!.documentId}`, {}, 'DELETE');
    expect((await month(ym(1)))[0]!.documentId).toBeNull();
    await owner.post('/api/usage/prices', { kind: 'membership_check', label: 'Membership checks', chargeCents: 200, fromDate: '2020-01-01' });
    const again = await owner.post(`/api/usage/months/${m!.id}/invoice`);
    expect(again).toMatchObject({ documentId: expect.any(String), problem: null });
    expect((await owner.call({ method: 'POST', url: `/api/usage/months/${m!.id}/invoice`, payload: {} })).statusCode).toBe(400);
  });

  it('issues and emails it when the source says so', async () => {
    const s = (await owner.get('/api/usage')).sources[0];
    await owner.post(`/api/usage/sources/${sourceId}`, { clientId, name: s.name, reference: s.reference, fixedDescription: s.fixedDescription, fixedCents: Number(s.fixedCents), send: true, active: true }, 'PUT');
    const before = env.mails.length;
    expect((await send({ month: ym(2), lines: [{ kind: 'claim', count: 3 }] })).statusCode).toBe(201);
    const [m] = await month(ym(2));
    expect(m!.problem).toBeNull();
    const doc = await owner.get(`/api/documents/${m!.documentId}`);
    expect((doc.doc ?? doc).status).toBe('issued');
    expect(env.mails.slice(before).map((x) => x.to)).toEqual(['accounts@made-up-practice.example']);
  });

  it('takes a month sent again without a kind it had none of as the same month', async () => {
    expect((await send({ month: ym(7), lines: [{ kind: 'claim', count: 4 }, { kind: 'membership_check', count: 0 }] })).statusCode).toBe(201);
    const again = await send({ month: ym(7), lines: [{ kind: 'claim', count: 4 }] });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ already: true });
  });

  it('stops an old key when a new one is made, and a stopped source’s key', async () => {
    const old = key;
    expect((await owner.call({ method: 'POST', url: `/api/usage/sources/${sourceId}/key`, payload: {} })).statusCode).toBe(400);
    key = (await owner.post<{ key: string }>(`/api/usage/sources/${sourceId}/key`, { password: 'test-password-1' })).key;
    expect((await send({ month: ym(3), lines: [{ kind: 'claim', count: 1 }] }, old)).statusCode).toBe(401);
    expect((await send({ month: ym(3), lines: [{ kind: 'claim', count: 1 }] })).statusCode).toBe(201);
    const s = (await owner.get('/api/usage')).sources[0];
    await owner.post(`/api/usage/sources/${sourceId}`, { clientId, name: s.name, reference: s.reference, fixedDescription: s.fixedDescription, fixedCents: Number(s.fixedCents), send: true, active: false }, 'PUT');
    expect((await send({ month: ym(4), lines: [{ kind: 'claim', count: 1 }] })).statusCode).toBe(401);
    await owner.post(`/api/usage/sources/${sourceId}`, { clientId, name: s.name, reference: s.reference, fixedDescription: s.fixedDescription, fixedCents: Number(s.fixedCents), send: false, active: true }, 'PUT');
  });

  it('checks a supplier’s invoice against what came in, changing nothing', async () => {
    const csv = `Account,Transaction type,Quantity\n0123456,Claim txn,40\n0123456,membership_check,11\n9999999,Claim txn,5\n`;
    const r = await owner.post<{ rows: { reference: string; kind: string | null; ours: number | null; theirs: number | null; ok: boolean }[]; months: number }>('/api/usage/check', { month: ym(1), csv });
    expect(r.months).toBe(1);
    const by = (ref: string, kind: string | null) => r.rows.find((x) => x.reference === ref && x.kind === kind);
    expect(by('0123456', 'claim')).toMatchObject({ ours: 40, theirs: 40, ok: true });
    expect(by('0123456', 'membership_check')).toMatchObject({ ours: 12, theirs: 11, ok: false });
    expect(by('9999999', 'claim')).toMatchObject({ ours: null, theirs: 5, ok: false });
  });

  it('refuses months while it’s switched off, so the service sends them again later', async () => {
    await env.sql`update settings set features = features || ${env.sql.json({ usageBilling: false })}`;
    expect((await send({ month: ym(5), lines: [{ kind: 'claim', count: 1 }] })).json()).toMatchObject({ code: 'usage_off' });
    await env.sql`update settings set features = features || ${env.sql.json({ usageBilling: true })}`;
  });

  it('takes the month with no version header, as a service sends it', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/usage/month', payload: { month: ym(6), lines: [{ kind: 'claim', count: 2 }] }, headers: { authorization: `Bearer ${key}` } });
    expect(res.statusCode, res.body).toBe(201);
    expect(appVersion()).toBeTruthy();
  });

  it('keeps the draft when the client lacks what a tax invoice must show, and says why', async () => {
    await env.sql`update settings set vat_registered = true, vat_number = '4123456784'`;
    const bare = (await owner.post('/api/clients', { name: 'Made-up Clinic Without An Address', email: 'clinic@made-up.example' })).id;
    const made = await owner.post<{ id: string; key: string }>('/api/usage/sources', { clientId: bare, name: 'Claims switching (bare)', reference: '7654321', send: true, password: 'test-password-1' });
    // A tax invoice over R5 000 must show the recipient's address (VAT Act s20(4)).
    await owner.post('/api/usage/prices', { kind: 'big', label: 'Big things', chargeCents: 600_000, fromDate: '2020-01-01' });
    const r = await send({ month: ym(8), lines: [{ kind: 'big', count: 1 }] }, made.key);
    expect(r.statusCode, r.body).toBe(201);
    const [m] = await env.sql<{ documentId: string | null; problem: string | null }[]>`select document_id, problem from usage_months where source_id = ${made.id}`;
    expect(m!.documentId).not.toBeNull();
    expect(m!.problem).toMatch(/left as a draft/);
    const doc = await owner.get(`/api/documents/${m!.documentId}`);
    expect((doc.doc ?? doc).status).toBe('draft');
    await env.sql`update settings set vat_registered = false, vat_number = ''`;
    await owner.post(`/api/documents/${m!.documentId}`, {}, 'DELETE');
  });

  it('keeps no more than its share of prices', async () => {
    await env.sql`insert into usage_prices (kind, label, charge_cents, from_date) select 'p' || g, 'Price ' || g, 1, '2020-01-01' from generate_series(1, 500) g`;
    const r = await owner.call({ method: 'POST', url: '/api/usage/prices', payload: { kind: 'one_more', label: 'One more', chargeCents: 1, fromDate: '2020-01-01' } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/500 prices already/);
    await env.sql`delete from usage_prices where kind like 'p%' and label like 'Price %'`;
  });

  it('leaves the books clean', async () => {
    await expectCleanAudit(env.sql);
  });
});
