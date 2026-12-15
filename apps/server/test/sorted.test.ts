/**
 * A practice's Sorted, linked (docs/SORTED.md, modules/sorted.ts): the owner pastes in the link the
 * practice made in its Sorted, and the patients' side of the books comes in by itself, day by day.
 * A made-up Sorted listens on a port and answers as Sorted 0.6 does (its modules/books/shap-link.ts),
 * from made-up invoices, credit notes, payments and write-offs. All data made up.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, formatDate, SORTED_EVERY_HOURS, SORTED_WHAT_HAPPENS, sortedFeesName } from '@shap/shared';
import { today } from '../src/lib/books.js';
import { bringSorted, realDay, sortedTick } from '../src/modules/sorted.js';
import { auditBooks } from '../src/audit/books.js';
import { vat201 } from '../src/modules/taxforms.js';
import { cashForecast } from '../src/modules/forecast.js';
import { expectCleanAudit, login, setup, type TestEnv } from './helpers.js';

type Session = Awaited<ReturnType<typeof login>>;
const CODE = 'MadeUpSortedLinkCode0123456789abcd';
const TOKEN = 'MadeUpSortedCredential_0123456789abcdefghijk';

// The made-up practice's books, from a day forty days ago.
const start = addDays(today(), -40);
const d = (n: number) => addDays(start, n);
const OPENING = 250_000;
interface Inv { number: string; date: string; account: string; discipline: string; exclVatCents: number; vatCents: number; vatRateBp: number; totalCents: number }
interface Cn { number: string; date: string; invoice: string; discipline: string; exclVatCents: number; vatCents: number; totalCents: number }
interface Pay { id: string; date: string; invoice: string; method: string; amountCents: number }
interface Off { id: string; date: string; invoice: string; amountCents: number; kind?: 'shortfall' | 'bad_debt' }
const books = {
  invoices: [
    { number: 'INV-000101', date: d(1), account: 'private', discipline: 'psychology', exclVatCents: 78_261, vatCents: 11_739, vatRateBp: 1500, totalCents: 90_000 },
    { number: 'INV-000102', date: d(2), account: 'medical_aid', discipline: 'psychiatry', exclVatCents: 130_435, vatCents: 19_565, vatRateBp: 1500, totalCents: 150_000 },
    { number: 'INV-000103', date: d(35), account: 'private', discipline: 'psychology', exclVatCents: 78_261, vatCents: 11_739, vatRateBp: 1500, totalCents: 90_000 },
  ] as Inv[],
  creditNotes: [{ number: 'CN-000001', date: d(3), invoice: 'INV-000102', discipline: 'psychiatry', exclVatCents: 43_478, vatCents: 6_522, totalCents: 50_000 }] as Cn[],
  payments: [
    { id: 'a'.repeat(32), date: d(1), invoice: 'INV-000101', method: 'card_terminal', amountCents: 90_000 },
    { id: 'b'.repeat(32), date: d(10), invoice: 'INV-000102', method: 'scheme_eft', amountCents: 80_000 },
    { id: 'c'.repeat(32), date: d(36), invoice: 'INV-000103', method: 'eft', amountCents: 40_000 },
  ] as Pay[],
  writeOffs: [{ id: 'd'.repeat(32), date: d(12), invoice: 'INV-000102', amountCents: 20_000 }] as Off[],
};

/** The made-up Sorted: what it was asked, and what it answers. */
const sorted = {
  calls: [] as { method: string; path: string; auth: string; body: unknown }[],
  /** One day's totals off by this much (Sorted's own figures disagreeing with its documents). */
  skew: 0,
  vatRegistered: true,
  unlinked: false,
  /** Something beside a day's totals that Shap mustn't keep (from 1.34's security review). */
  extra: null as Record<string, unknown> | null,
  /** A record dated outside the days asked for. */
  stray: false,
  /** What Sorted says was owed before the days asked for, off by this much (a change further back). */
  owedSkew: 0,
};
const inRange = <T extends { date: string }>(xs: T[], from: string, to: string) => xs.filter((x) => x.date >= from && x.date <= to);
const sum = (xs: { totalCents?: number; amountCents?: number }[]) => xs.reduce((t, x) => t + (x.totalCents ?? x.amountCents ?? 0), 0);
function answer(path: string): unknown {
  const u = new URL(path, 'http://x');
  if (u.pathname === '/api/link/shap/health')
    return { api: 1, version: '0.6.0', practice: { name: 'Greenacres Health (made up)', vatRegistered: sorted.vatRegistered, vatNumber: '4123456784', booksLockedTo: null, fyEndMonth: 2 }, check: { fails: 0, warns: 0 } };
  const from = u.searchParams.get('from')!;
  const to = u.searchParams.get('to')!;
  const before = (xs: { date: string }[]) => xs.filter((x) => x.date < from) as never[];
  const owedBefore = OPENING + sum(before(books.invoices)) - sum(before(books.creditNotes)) - sum(before(books.payments)) - sum(before(books.writeOffs));
  const days = [];
  for (let x = from; x <= to; x = addDays(x, 1)) {
    const on = <T extends { date: string }>(xs: T[]) => xs.filter((y) => y.date === x);
    const inv = on(books.invoices);
    const cn = on(books.creditNotes);
    days.push({
      ...(sorted.extra ?? {}),
      date: x,
      invoiced: sum(inv) + (x === d(1) ? sorted.skew : 0),
      invoicedVat: inv.reduce((t, i) => t + i.vatCents, 0),
      credited: sum(cn),
      creditedVat: cn.reduce((t, c) => t + c.vatCents, 0),
      received: sum(on(books.payments)),
      writtenOff: sum(on(books.writeOffs)),
    });
  }
  return {
    api: 1,
    from,
    to,
    owedBeforeCents: owedBefore + sorted.owedSkew,
    days,
    invoices: inRange(books.invoices, from, to),
    creditNotes: inRange(books.creditNotes, from, to),
    payments: [...inRange(books.payments, from, to), ...(sorted.stray ? [{ id: 'f'.repeat(32), date: addDays(to, 1), invoice: 'INV-000101', method: 'cash', amountCents: 1_000 }] : [])],
    writeOffs: inRange(books.writeOffs, from, to),
  };
}
function serve(req: IncomingMessage, body: string): { status: number; json: unknown } {
  const auth = String(req.headers.authorization ?? '');
  sorted.calls.push({ method: req.method!, path: req.url!, auth, body: body ? JSON.parse(body) : null });
  if (req.method === 'POST' && req.url === '/api/link/shap/redeem') {
    const b = JSON.parse(body) as { code: string };
    if (b.code !== CODE) return { status: 410, json: { error: 'This link has been used', code: 'link_used' } };
    return { status: 200, json: { api: 1, token: TOKEN, practice: { name: 'Greenacres Health (made up)' } } };
  }
  if (auth !== `Bearer ${TOKEN}` || sorted.unlinked) return { status: 401, json: { error: 'This link isn’t valid', code: 'link_unknown' } };
  if (req.method === 'POST' && req.url === '/api/link/shap/unlink') {
    sorted.unlinked = true;
    return { status: 200, json: { ok: true } };
  }
  return { status: 200, json: answer(req.url!) };
}

describe('a practice’s Sorted, linked', () => {
  let env: TestEnv;
  let owner: Session;
  let server: Server;
  let base: string;
  const balance = async (key: string) =>
    Number((await env.sql<{ t: string }[]>`select coalesce(sum(l.amount_cents), 0)::bigint::text as t from ledger l join accounts a on a.id = l.account_id where a.system_key = ${key}`)[0]!.t);

  beforeAll(async () => {
    env = await setup({ env: { LINK_PRIVATE: 'true', PUBLIC_URL: 'https://books.made-up-practice.example' } });
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const r = serve(req, body);
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(r.json));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    owner = await login(env.app, 'owner@example.co.za');
    const { settings } = await owner.get('/api/reference');
    await owner.post('/api/settings', { ...settings, companyName: 'Made-up Practice Books (Pty) Ltd', tradingName: '', vatRegistered: true, vatNumber: '4123456784' }, 'PUT');
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await env.close();
  });

  it('is the owner’s to link, after reading what happens', async () => {
    for (const email of ['accountant@example.co.za', 'site@example.co.za']) {
      const them = await login(env.app, email);
      expect((await them.call({ method: 'GET', url: '/api/sorted' })).statusCode).toBe(403);
      expect((await them.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: start } })).statusCode).toBe(403);
    }
    const r = await owner.get('/api/sorted');
    expect(r.link).toBeNull();
    expect(r.whatHappens).toEqual(SORTED_WHAT_HAPPENS);
    // Not a link, a day still to come: refused before anything goes anywhere.
    expect((await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: 'https://example.com/nothing', startsOn: start } })).statusCode).toBe(400);
    expect((await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: addDays(today(), 2) } })).statusCode).toBe(400);
    expect(sorted.calls).toEqual([]);
  });

  it('uses the link once, sending only this business’s name and address, and brings the books in', async () => {
    // The day before the first day is closed (a month-end lock, say): the opening balance still comes in, dated the first day.
    await env.sql`update settings set lock_date = ${addDays(start, -1)}`;
    const r = await owner.post('/api/sorted/link', { link: `${base}/link#${CODE}`, startsOn: start });
    await env.sql`update settings set lock_date = null`;
    const [opening] = await env.sql<{ date: string; held: boolean }[]>`select date::text, held from sorted_entries where kind = 'opening'`;
    expect(opening).toEqual({ date: start, held: false });
    expect(r).toMatchObject({ practiceName: 'Greenacres Health (made up)', brought: 8 });
    expect(sorted.calls[0]).toEqual({ method: 'POST', path: '/api/link/shap/redeem', auth: '', body: { code: CODE, name: 'Made-up Practice Books (Pty) Ltd', url: 'https://books.made-up-practice.example', api: 1 } });
    // From then on, with the credential, and only asking.
    expect(sorted.calls.slice(1).every((c) => c.method === 'GET' && c.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(sorted.calls.slice(1).map((c) => c.path.split('?')[0])).toEqual(['/api/link/shap/health', '/api/link/shap/books', '/api/link/shap/books']);
    // The credential is sealed, not kept as it came.
    const [l] = await env.sql<{ credential: string }[]>`select credential from sorted_links`;
    expect(l!.credential).not.toContain(TOKEN);
    // A second use of the link is refused by Sorted, and said in words.
    const again = await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: start } });
    expect(again.statusCode).toBe(400);
  });

  it('posts the patients’ accounts, fees by discipline, VAT, the money in its own accounts, write-offs and the opening balance', async () => {
    // What was owed when the link started, then the documents and money since.
    expect(await balance('sorted_debtors')).toBe(OPENING + 330_000 - 50_000 - 210_000 - 20_000);
    expect(await balance('suspense')).toBe(-OPENING);
    expect(await balance('sorted_fees_psychology')).toBe(-(78_261 * 2));
    expect(await balance('sorted_fees_psychiatry')).toBe(-(130_435 - 43_478));
    expect(await balance('sorted_card_terminal')).toBe(90_000);
    expect(await balance('sorted_scheme_eft')).toBe(80_000);
    expect(await balance('sorted_eft')).toBe(40_000);
    expect(await balance('sorted_written_off')).toBe(20_000);
    expect(await balance('vat')).toBe(-(11_739 * 2 + 19_565 - 6_522));
    const [fees] = await env.sql<{ name: string; type: string; line: string }[]>`select name, type, statement_line as line from accounts where system_key = 'sorted_fees_psychology'`;
    expect(fees).toEqual({ name: 'Psychology fees (Sorted)', type: 'income', line: 'revenue' });
    // As a person would write the discipline, not as Sorted keys it.
    expect([sortedFeesName('gp'), sortedFeesName('psychiatric_nursing'), sortedFeesName('')]).toEqual(['GP fees (Sorted)', 'Psychiatric nursing fees (Sorted)', 'Fees (Sorted)']);
    expect((await env.sql`select statement_line from accounts where system_key = 'sorted_debtors'`)[0]!.statementLine).toBe('trade_receivables');
    // Each kind of money has a source of its own, for the bank statement's lines to come from.
    const sources = await env.sql<{ name: string }[]>`select name from payment_sources where name like '%in Sorted%' order by name`;
    expect(sources).toHaveLength(5);
    // The VAT201 has Sorted's tax invoices and credit notes as standard-rated supplies.
    const f = await vat201(env.sql, start, today());
    expect(f.field1).toBe(330_000 - 50_000);
    expect(f.field4).toBe(11_739 * 2 + 19_565 - 6_522);
    const shown = await owner.get('/api/sorted');
    expect(shown.link).toMatchObject({ practiceName: 'Greenacres Health (made up)', startsOn: start, credential: true, broughtThrough: today() });
    expect(shown.link.baseUrl).toBe(base);
    expect(JSON.stringify(shown)).not.toContain(TOKEN);
    expect(shown.link.problems).toEqual([expect.objectContaining({ level: 'warn', text: expect.stringMatching(/against suspense/) })]);
    await expectCleanAudit(env.sql);
  });

  it('brings in again without counting anything twice, and what Sorted takes away goes', async () => {
    const before = await balance('sorted_debtors');
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_debtors')).toBe(before);
    // The write-off undone in Sorted: it's gone here too.
    const off = books.writeOffs.pop()!;
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_written_off')).toBe(0);
    expect(await balance('sorted_debtors')).toBe(before + 20_000);
    books.writeOffs.push(off);
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_debtors')).toBe(before);
    await expectCleanAudit(env.sql);
  });

  it('holds what’s dated in a closed period out of the books until it’s reopened', async () => {
    await env.sql`update settings set lock_date = ${d(20)}`;
    const late = { id: 'e'.repeat(32), date: d(15), invoice: 'INV-000101', method: 'cash', amountCents: 5_000 };
    books.payments.push(late);
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.held).toBe(1);
    expect(await balance('sorted_cash')).toBe(0);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/dated in a closed period/) }));
    const items = await expectCleanAudit(env.sql);
    expect(items.some((i) => i.section === 'From Sorted' && i.level === 'warn' && /wait out of the books/.test(i.text))).toBe(true);
    // A change Sorted makes to something already in a closed month isn't taken in.
    books.payments[0]!.amountCents = 85_000;
    const changed = await bringSorted(env.ctx, env.sql);
    expect(changed!.problems).toContainEqual(expect.objectContaining({ level: 'fail', text: expect.stringMatching(/changed a payment on invoice INV-000101 in a closed period/) }));
    expect(await balance('sorted_card_terminal')).toBe(90_000);
    books.payments[0]!.amountCents = 90_000;
    // Reopened: it comes in.
    await env.sql`update settings set lock_date = null`;
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_cash')).toBe(5_000);
    books.payments.pop();
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_cash')).toBe(0);
  });

  it('keeps a payment in a closed month where it was when Sorted moves it to a later day', async () => {
    await env.sql`update settings set lock_date = ${d(20)}`;
    const p = books.payments.find((x) => x.invoice === 'INV-000102')!;
    p.date = d(36);
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'fail', text: expect.stringMatching(/changed a payment on invoice INV-000102 in a closed period/) }));
    expect((await env.sql<{ date: string }[]>`select date::text from sorted_entries where kind = 'payment' and invoice = 'INV-000102'`)[0]!.date).toBe(d(10));
    p.date = d(10);
    await env.sql`update settings set lock_date = null`;
    await bringSorted(env.ctx, env.sql);
  });

  it('checks each day against Sorted’s own totals', async () => {
    sorted.skew = 1_000;
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'fail', text: expect.stringMatching(new RegExp(`doesn’t come to Sorted’s own totals for ${formatDate(d(1))} \\(invoiced`)) }));
    await expect(expectCleanAudit(env.sql)).rejects.toThrow(/From Sorted: what came in from Sorted doesn’t come to/);
    sorted.skew = 0;
    await bringSorted(env.ctx, env.sql);
    await expectCleanAudit(env.sql);
  });

  it('says when Sorted charges VAT and this business doesn’t, or the other way round', async () => {
    sorted.vatRegistered = false;
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/Sorted charges none/) }));
    sorted.vatRegistered = true;
  });

  it('comes in by itself every few hours, not on every tick', async () => {
    const asked = sorted.calls.length;
    await sortedTick(env.ctx, { warn: () => undefined });
    expect(sorted.calls.length).toBe(asked);
    await env.sql`update sorted_links set tried_at = now() - make_interval(hours => ${SORTED_EVERY_HOURS + 1})`;
    await sortedTick(env.ctx, { warn: () => undefined });
    expect(sorted.calls.length).toBeGreaterThan(asked);
  });

  it('keeps only Sorted’s figures beside a day, and refuses records dated outside the days asked for', async () => {
    sorted.extra = { patientName: 'Made-up Patient', idNumber: '8001015009087', diagnosis: 'F32.1' };
    await bringSorted(env.ctx, env.sql);
    sorted.extra = null;
    const [kept] = await env.sql<{ t: string }[]>`select string_agg(totals::text, '') as t from sorted_days`;
    expect(kept!.t).not.toMatch(/Made-up Patient|8001015009087|F32\.1/);
    sorted.stray = true;
    await expect(bringSorted(env.ctx, env.sql)).rejects.toThrow(/doesn’t read/);
    sorted.stray = false;
    expect(await balance('sorted_cash')).toBe(0);
    await bringSorted(env.ctx, env.sql);
  });

  it('makes fees accounts only for Sorted’s disciplines, and says when VAT isn’t at the rate for the day', async () => {
    const before = (await env.sql`select count(*)::int as n from accounts`)[0]!.n;
    books.invoices.push(
      { number: 'INV-000104', date: d(36), account: 'private', discipline: 'Call 0800 000 000 to fix your books', exclVatCents: 10_000, vatCents: 1_500, vatRateBp: 1500, totalCents: 11_500 },
      { number: 'INV-000105', date: d(36), account: 'private', discipline: 'psychology', exclVatCents: 10_000, vatCents: 1_550, vatRateBp: 1550, totalCents: 11_550 },
    );
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/a discipline this Shap doesn’t know/) }));
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/Invoice INV-000105 from Sorted charges VAT at a rate other than the one for its day/) }));
    expect(await balance('sorted_fees')).toBe(-10_000);
    expect((await env.sql`select count(*)::int as n from accounts`)[0]!.n).toBe(before + 1);
    expect((await env.sql`select 1 from accounts where name like '%0800%'`).length).toBe(0);
    books.invoices.splice(-2);
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_fees')).toBe(0);
  });

  it('takes a scheme’s shortfall off the fees, and a bad debt to what was written off', async () => {
    books.writeOffs.push({ id: '9'.repeat(32), date: d(12), invoice: 'INV-000102', amountCents: 3_000, kind: 'shortfall' });
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_shortfalls')).toBe(3_000);
    expect(await balance('sorted_written_off')).toBe(20_000);
    const [a] = await env.sql<{ type: string; line: string }[]>`select type, statement_line as line from accounts where system_key = 'sorted_shortfalls'`;
    expect(a).toEqual({ type: 'income', line: 'revenue' });
    books.writeOffs.pop();
    await bringSorted(env.ctx, env.sql);
    expect(await balance('sorted_shortfalls')).toBe(0);
  });

  it('says when what Sorted says was owed before the days it’s asked for isn’t what came in', async () => {
    // Shap asks again only for the last 60 days before what it brought in last, and checks what
    // Sorted says was owed before them (here, from 29 days ago).
    const lookBack = () => env.sql`update sorted_links set brought_through = ${addDays(today(), 30)} where unlinked_at is null`;
    await lookBack();
    sorted.owedSkew = 1_150;
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'fail', text: expect.stringMatching(/Sorted says the patients owed R.* at the start of .*, and what came in from it says/) }));
    sorted.owedSkew = 0;
    await lookBack();
    expect((await bringSorted(env.ctx, env.sql))!.problems.filter((x) => /owed .* at the start of/.test(x.text))).toEqual([]);
  });

  it('counts the patients’ accounts in Home’s debtor days and the cash forecast’s money in', async () => {
    const home = await owner.get('/api/dashboard');
    expect(home.debtorDays).toBeGreaterThan(0);
    const f = await cashForecast(env.sql, today());
    expect(f.items.some((x: { label: string }) => /Patients’ accounts from Sorted/.test(x.label))).toBe(true);
  });

  it('keeps a payment Sorted moves from an open day into a closed month, though the two are asked for apart, and says it once', async () => {
    // (1.34's second accounting review: the next run of days took it out, and the change was
    // reported again as one further back.)
    await env.sql`update sorted_links set brought_through = ${today()} where unlinked_at is null`;
    await env.sql`update settings set lock_date = ${d(20)}`;
    const p = books.payments.find((x) => x.invoice === 'INV-000103')!;
    p.date = d(15);
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems.filter((x) => /changed a payment on invoice INV-000103 in a closed period/.test(x.text))).toHaveLength(1);
    expect(r!.problems.filter((x) => /owed .* at the start of/.test(x.text))).toEqual([]);
    expect((await env.sql<{ date: string }[]>`select date::text from sorted_entries where kind = 'payment' and invoice = 'INV-000103'`).map((x) => x.date)).toEqual([d(36)]);
    p.date = d(36);
    await env.sql`update settings set lock_date = null`;
    await bringSorted(env.ctx, env.sql);
  });

  it('keeps only Sorted’s own words for a discipline, an account and a way of paying, and takes only days on the calendar', async () => {
    // (1.34's second security review: free text Sorted sent beside them was stored.)
    books.invoices.push({ number: 'INV-000106', date: d(36), account: 'Made-up Patient 8001015009087', discipline: 'F32.1 Made-up Patient', exclVatCents: 10_000, vatCents: 1_500, vatRateBp: 1500, totalCents: 11_500 });
    books.payments.push({ id: 'e'.repeat(32), date: d(36), invoice: 'INV-000106', method: 'Made-up Patient pays', amountCents: 11_500 });
    const r = await bringSorted(env.ctx, env.sql);
    const [kept] = await env.sql<{ t: string }[]>`select string_agg(concat_ws('|', account_kind, discipline, method), ' ') as t from sorted_entries`;
    expect(kept!.t).not.toMatch(/Made-up Patient|8001015009087|F32\.1/);
    expect(JSON.stringify(r!.problems)).not.toMatch(/Made-up Patient|8001015009087|F32\.1/);
    expect((await env.sql<{ method: string }[]>`select method from sorted_entries where key = ${'e'.repeat(32)}`)[0]!.method).toBe('other');
    books.invoices.pop();
    books.payments.pop();
    await bringSorted(env.ctx, env.sql);
    expect(realDay('2026-11-30')).toBe(true);
    expect(realDay('2026-11-31')).toBe(false);
    expect(realDay('2027-02-29')).toBe(false);
  });

  it('says when an invoice’s VAT doesn’t come to the rate it states, and the audit names invoices without VAT', async () => {
    books.invoices.push(
      { number: 'INV-000107', date: d(36), account: 'private', discipline: 'psychology', exclVatCents: 10_000, vatCents: 1_550, vatRateBp: 1500, totalCents: 11_550 },
      { number: 'INV-000108', date: d(36), account: 'private', discipline: 'psychology', exclVatCents: 10_000, vatCents: 0, vatRateBp: 0, totalCents: 10_000 },
    );
    const r = await bringSorted(env.ctx, env.sql);
    expect(r!.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/The VAT on invoice INV-000107 from Sorted doesn’t come to the rate it states/) }));
    expect((await auditBooks(env.sql)).some((i) => i.level === 'warn' && /1 of Sorted’s invoices in the year to .* \(R\s?100\.00: INV-000108\) carry no VAT/.test(i.text))).toBe(true);
    books.invoices.splice(-2);
    await bringSorted(env.ctx, env.sql);
    // VAT at a stated rate of nothing: warned, and on the VAT201 as the books have it, so field 4 is
    // what the VAT account holds (1.34's third accounting review).
    const before = await vat201(env.sql, start, today());
    books.invoices.push({ number: 'INV-000109', date: d(36), account: 'private', discipline: 'psychology', exclVatCents: 10_000, vatCents: 1_500, vatRateBp: 0, totalCents: 11_500 });
    const zero = await bringSorted(env.ctx, env.sql);
    expect(zero!.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/The VAT on invoice INV-000109 from Sorted doesn’t come to the rate it states/) }));
    const after = await vat201(env.sql, start, today());
    expect(after.field4 - before.field4).toBe(1_500);
    expect(after.field1 - before.field1).toBe(11_500);
    books.invoices.pop();
    await bringSorted(env.ctx, env.sql);
  });

  it('counts what’s left of the link’s opening balance in the forecast’s money in', async () => {
    const f = await cashForecast(env.sql, today());
    const rest = f.items.filter((x: { label: string }) => /from before the link/.test(x.label));
    expect(rest).toHaveLength(1);
    expect(rest[0]!.cents).toBe(OPENING);
  });

  it('unlinks: Sorted is told, and what came in stays', async () => {
    const before = await balance('sorted_debtors');
    const r = await owner.post('/api/sorted/unlink');
    expect(r).toEqual({ ok: true, told: true });
    expect(sorted.calls.at(-1)).toMatchObject({ method: 'POST', path: '/api/link/shap/unlink', auth: `Bearer ${TOKEN}` });
    expect((await owner.get('/api/sorted')).link).toBeNull();
    expect((await env.sql`select credential from sorted_links`)[0]!.credential).toBeNull();
    expect(await balance('sorted_debtors')).toBe(before);
    expect(await bringSorted(env.ctx, env.sql)).toBeNull();
    // Suspense sorted out by a journal, as the owner would: the audit has nothing to fix.
    await expectCleanAudit(env.sql);
  });

  it('links again only from the day after what came in, so nothing comes in twice', async () => {
    sorted.unlinked = false;
    const before = await balance('sorted_debtors');
    const over = await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: start } });
    expect(over.statusCode).toBe(400);
    // The last link brought the books in to today: the next one starts tomorrow, so it's said to wait.
    expect(over.json().error).toMatch(/already have Sorted’s records up to .*, from the last link, so this one starts on .*, the day after: nothing comes in twice and no day is left out\. That day hasn’t come yet/);
    // Too far back to bring in while the owner waits.
    expect((await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: '1990-01-01' } })).statusCode).toBe(400);
    // A later day would leave days out (1.34's second accounting review), and an earlier one bring days in twice.
    await env.sql`update sorted_links set brought_through = ${d(36)}`;
    for (const wrong of [d(38)]) {
      const r = await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: wrong } });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(new RegExp(`so this one starts on ${formatDate(d(37))}, the day after: nothing comes in twice and no day is left out: choose ${formatDate(d(37))}\\.$`));
      expect(r.json().details.fields.startsOn).toBe(`Choose ${formatDate(d(37))}`);
    }
    // A payment Sorted took on the last day brought in, after the last link last asked: carrying on
    // from the day after, only that difference comes in as this link's opening, and it's said.
    books.payments.push({ id: '7'.repeat(32), date: d(36), invoice: 'INV-000103', method: 'eft', amountCents: 10_000 });
    const r = await owner.post('/api/sorted/link', { link: `${base}/link#${CODE}`, startsOn: d(37) });
    expect(r.practiceName).toBe('Greenacres Health (made up)');
    expect(await balance('sorted_debtors')).toBe(before - 10_000);
    const openings = await env.sql<{ t: string }[]>`select total_cents::text as t from sorted_entries where kind = 'opening' order by came_at`;
    expect(openings.map((x) => Number(x.t))).toEqual([OPENING, -10_000]);
    const shown = await owner.get('/api/sorted');
    expect(shown.link.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/the records the last link brought in come to .* owed then: the R\s?100\.00 less .* came in against suspense as this link’s opening, to find in Sorted and journal to what it was/) }));
    // The note on suspense says what this opening is: the difference, to journal to what it was (1.34's third words review).
    expect(shown.link.problems).toContainEqual(expect.objectContaining({ level: 'warn', text: expect.stringMatching(/^R\s?100\.00 less owed at the start of .* than the last link brought in .* find it in Sorted and journal it to what it was \(fees, a payment or a write-off\)/) }));
    expect(shown.link.problems.filter((x: { text: string }) => /something changed in Sorted/.test(x.text))).toEqual([]);
    books.payments.pop();
    await owner.post('/api/sorted/unlink');
    await expectCleanAudit(env.sql);
  });

  it('says when linking again must wait for tomorrow, or a closed month to be reopened, rather than naming a day it then refuses', async () => {
    // The last link brought the books in to today: the next starts tomorrow (1.34's third words review).
    const link = { link: `${base}/link#${CODE}`, startsOn: addDays(today(), 1) };
    // (From another address: the link is limited to ten tries a minute, and the tests above used them.)
    const remoteAddress = '127.0.0.9';
    const wait = await owner.call({ method: 'POST', url: '/api/sorted/link', payload: link, remoteAddress });
    expect(wait.statusCode).toBe(400);
    expect(wait.json().error).toMatch(new RegExp(`That day hasn’t come yet: link again on ${formatDate(addDays(today(), 1))}\\. Nothing is lost`));
    expect(wait.json().details.fields.startsOn).toBe(`Link again on ${formatDate(addDays(today(), 1))}`);
    // The day after the last link's records, in a closed month: reopen it first.
    const [{ was }] = await env.sql<[{ was: string }]>`select max(brought_through)::text as was from sorted_links`;
    await env.sql`update sorted_links set brought_through = ${d(38)} where unlinked_at is not null`;
    const [s] = await env.sql<{ lockDate: string | null }[]>`select lock_date::text from settings where id`;
    await env.sql`update settings set lock_date = ${d(39)} where id`;
    try {
      const closed = await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { ...link, startsOn: d(39) }, remoteAddress });
      expect(closed.statusCode).toBe(400);
      expect(closed.json().error).toMatch(/The books are closed up to .*: reopen the months from .* first \(Accounts → Locks\), then link\./);
    } finally {
      await env.sql`update settings set lock_date = ${s!.lockDate} where id`;
      await env.sql`update sorted_links set brought_through = ${was} where unlinked_at is not null`;
    }
  });

  it('checks what was owed before a re-link’s first day on every run after its first, and says when Sorted changed one of the last link’s days', async () => {
    // Carrying on from the day after the last link's records, with Sorted as it was then.
    await env.sql`update sorted_links set brought_through = ${d(38)} where unlinked_at is not null`;
    books.payments.push({ id: '7'.repeat(32), date: d(36), invoice: 'INV-000103', method: 'eft', amountCents: 10_000 });
    sorted.unlinked = false;
    const r = await owner.call({ method: 'POST', url: '/api/sorted/link', payload: { link: `${base}/link#${CODE}`, startsOn: d(39) }, remoteAddress: '127.0.0.10' });
    expect(r.json().practiceName).toBe('Greenacres Health (made up)');
    const [live] = await env.sql<{ id: string }[]>`select id from sorted_links where unlinked_at is null`;
    // Nothing late: no opening for this link.
    expect(await env.sql`select 1 from sorted_entries where link_id = ${live!.id} and kind = 'opening'`).toHaveLength(0);
    // Sorted undoes a write-off on one of the last link's days. The next run doesn't take it in as an
    // opening: it says the two disagree (1.34's third accounting review).
    const off = books.writeOffs.splice(0, 1);
    try {
      const again = await bringSorted(env.ctx, env.sql);
      expect(again!.problems).toContainEqual(expect.objectContaining({ level: 'fail', text: expect.stringMatching(/something changed in Sorted on the last link’s days, before this link’s first day, which Shap doesn’t ask about again/) }));
      expect(await env.sql`select 1 from sorted_entries where link_id = ${live!.id} and kind = 'opening'`).toHaveLength(0);
    } finally {
      books.writeOffs.unshift(...off);
    }
    const fine = await bringSorted(env.ctx, env.sql);
    expect(fine!.problems.filter((p) => /something changed in Sorted/.test(p.text))).toEqual([]);
    // With nothing else owed from before the links, the payment taken late (the last re-link's
    // opening, less owed) comes off the forecast's money in rather than being dropped (1.34's third
    // accounting review).
    await env.sql`update sorted_entries set total_cents = 0 where kind = 'opening' and total_cents = ${OPENING}`;
    try {
      const f = await cashForecast(env.sql, today());
      expect(f.items.filter((x: { label: string }) => /from Sorted/.test(x.label) && /before the link/.test(x.label)).map((x: { cents: number }) => x.cents)).toEqual([-10_000]);
    } finally {
      await env.sql`update sorted_entries set total_cents = ${OPENING} where kind = 'opening' and total_cents = 0`;
    }
    books.payments.pop();
    await owner.post('/api/sorted/unlink');
    await expectCleanAudit(env.sql);
  });
});
