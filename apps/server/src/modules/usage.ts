/**
 * Usage billing (docs/USAGE.md, packages/shared usage.ts). Two halves:
 *
 * - **The service's** (POST /api/usage/month): a service the business runs for a client sends a
 *   month that's over, with that client's key (`Authorization: Bearer usage.<key>`). The month is
 *   kept as it came (once: the same month again is answered as already in; different counts are
 *   refused), and the client's invoice for it is made at once at the prices set here: a draft to
 *   look at, or issued and emailed. In USAGE_PATHS (the guards let only it by without a session).
 * - **The business's** (Invoices → Usage billing): the sources and their keys (the owner's), the
 *   price list, the months that came in with their invoices, and the check of the supplier's own
 *   invoice against them, which changes nothing.
 *
 * Always this Shap's own books: never the demo company's or a practice's client's.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  compareUsage,
  featureOn,
  formatDate,
  MAX_USAGE_PRICES,
  monthLastDay,
  priceOn,
  readSupplierUsage,
  UNEXPECTED,
  USAGE_BEARER,
  usageCheckInput,
  usageMonthInput,
  usagePriceInput,
  usageSourceInput,
  type UsagePrice,
} from '@shap/shared';
import { z } from 'zod';
import { confirmPassword, requireAccess, requireRole, userOrThrow, type AuthUser } from '../auth.js';
import type { Ctx } from '../context.js';
import type { Sql } from '../db/index.js';
import { dbScope } from '../db/routing.js';
import { audit } from '../lib/audit.js';
import { assertOpen, getSettings, today } from '../lib/books.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import type { Mailer } from '../lib/mailer.js';
import { newToken, sha256 } from '../lib/tokens.js';
import { parse } from '../lib/validate.js';
import { parseCsv } from './clients.js';
import { assertTaxDocument, createDocument, emailDocument } from './documents.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2027-03" → "March 2027". */
export const monthWords = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const NOT_HERE = 'Usage billing is in your own Shap, not in the demo company or a client’s books kept here.';
const NO_KEY = 'This key doesn’t work: it was replaced, or its source was taken away. Ask the business for a new one.';

type Line = { kind: string; count: number };
/** A month's counts, for knowing it again: a kind with none is the same as a kind not sent. */
const linesKey = (lines: Line[]) => lines.filter((l) => l.count > 0).map((l) => `${l.kind}:${l.count}`).sort().join('|');

/**
 * Makes a month's invoice, if it hasn't one: the fixed line and each kind used, at the price on the
 * month's last day. Issued and emailed when the source says so and every kind has a price; else a
 * draft. What stops it (a closed period, a client without what a tax invoice needs) is kept on the
 * month, for someone to put right and make it again.
 */
export async function invoiceUsageMonth(db: Sql, mailer: Mailer, emailOn: boolean, monthId: string, user: AuthUser | null): Promise<{ documentId: string | null; problem: string | null }> {
  let made: { id: string; send: boolean; emailTo: string; problem: string | null } | null = null;
  try {
    made = await db.begin(async (tx) => {
      const [m] = await tx<
        { month: string; lines: string; documentId: string | null; sourceId: string; clientId: string; name: string; fixedDescription: string; fixedCents: number; send: boolean; clientEmail: string }[]
      >`
        select m.month, m.lines::text as lines, m.document_id, s.id as source_id, s.client_id, s.name, s.fixed_description, s.fixed_cents, s.send, c.email as client_email
        from usage_months m join usage_sources s on s.id = m.source_id join clients c on c.id = s.client_id
        where m.id = ${monthId} for update of m`;
      if (!m) throw notFound('Month');
      if (m.documentId) return null;
      const counts = JSON.parse(m.lines) as Line[];
      const prices = await tx<UsagePrice[]>`select kind, label, charge_cents, cost_cents, supplier_name, from_date::text from usage_prices`;
      const day = monthLastDay(m.month);
      const words = monthWords(m.month);
      const lines: { category: 'other'; description: string; qty: number; unit: string; unitPriceCents: number; vatCode: 'standard' }[] = [];
      if (Number(m.fixedCents) > 0 || m.fixedDescription)
        lines.push({ category: 'other', description: `${m.fixedDescription || m.name}, ${words}`, qty: 1, unit: '', unitPriceCents: Number(m.fixedCents), vatCode: 'standard' });
      const unpriced: string[] = [];
      for (const c of counts) {
        if (!c.count) continue;
        const p = priceOn(prices, c.kind, day);
        if (!p) {
          unpriced.push(c.kind);
          continue;
        }
        lines.push({ category: 'other', description: `${p.label}, ${words}`, qty: c.count, unit: 'each', unitPriceCents: Number(p.chargeCents), vatCode: 'standard' });
      }
      // Nothing used and nothing fixed: no invoice, and nothing wrong.
      if (!lines.length && !unpriced.length) return null;
      const issueDate = today();
      await assertOpen(tx, issueDate);
      const created = await createDocument(tx, user, 'invoice', { clientId: m.clientId, issueDate, title: `${m.name}: ${words}`, pricesIncludeVat: false, lines }, { status: 'draft' });
      let problem = unpriced.length ? `No price for ${unpriced.join(', ')} on ${formatDate(day)}: the invoice was left as a draft without ${unpriced.length === 1 ? 'it' : 'them'}.` : null;
      let send = m.send && !unpriced.length;
      // Sent straight out only once it carries what a tax invoice must: else it stays a draft, and
      // the month says why (the draft is kept, so putting it right is finishing the draft).
      if (send) {
        try {
          await assertTaxDocument(tx, created.id);
          await tx`update documents set status = 'issued', updated_at = now() where id = ${created.id}`;
        } catch (err) {
          if (!(err instanceof HttpError)) throw err;
          send = false;
          problem = `${err.message} The invoice was left as a draft.`;
        }
      }
      await tx`update usage_months set document_id = ${created.id}, problem = ${problem} where id = ${monthId}`;
      await audit(tx, {
        ...(user ? { userId: user.id } : { actor: 'system' }),
        action: 'usage_invoice',
        entity: 'invoice',
        entityId: created.id,
        details: { number: created.number, month: m.month, source: m.sourceId, issued: send },
      });
      return { id: created.id, send, emailTo: m.clientEmail, problem };
    });
  } catch (err) {
    const why = (err as Error).message || UNEXPECTED;
    await db`update usage_months set problem = ${why} where id = ${monthId} and document_id is null`;
    return { documentId: null, problem: why };
  }
  if (!made) return { documentId: null, problem: null };
  if (made.send) {
    try {
      if (!made.emailTo) throw new Error('The client has no email address, so the invoice was issued but not sent');
      if (!emailOn) throw new Error('Email isn’t set up on this Shap (whoever runs the server sets it up), so the invoice was issued but not sent');
      await emailDocument(db, mailer, made.id, made.emailTo, '');
    } catch (err) {
      const why = (err as Error).message || UNEXPECTED;
      await db`update usage_months set problem = ${why} where id = ${monthId}`;
      return { documentId: made.id, problem: why };
    }
  }
  return { documentId: made.id, problem: made.problem };
}

export function registerUsageRoutes(app: FastifyInstance, ctx: Ctx): void {
  // This Shap's own books, always.
  const real: Sql = ctx.dbs.real;
  const emailOn = () => Boolean(ctx.config.SMTP_URL);
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });
  const notHere = () => {
    const s = dbScope.getStore();
    if (s?.demo || s?.client) throw forbidden(NOT_HERE);
  };
  const on = async () => {
    notHere();
    if (!featureOn((await getSettings(real)).features, 'usageBilling')) throw badRequest('Usage billing is switched off. Switch it on in Settings → What you use.');
  };
  const idParam = z.object({ id: z.string().uuid() });
  const viewers = { preHandler: requireAccess('documents.view') };
  const editors = { preHandler: requireAccess('documents.edit') };
  const owner = { preHandler: requireRole('owner') };

  /* ------------------------------------------------------------ the service's */

  /** The source this request's key is for, still active; or refused, saying nothing more. */
  const sourceOf = async (req: FastifyRequest) => {
    const header = req.headers.authorization ?? '';
    const key = header.startsWith(`Bearer ${USAGE_BEARER}`) ? header.slice(7 + USAGE_BEARER.length) : '';
    if (key.length < 20 || key.length > 200) throw new HttpError(401, NO_KEY, 'usage_key');
    const [s] = await real<{ id: string; name: string }[]>`select id, name from usage_sources where key_hash = ${sha256(key)} and active`;
    if (!s) throw new HttpError(401, NO_KEY, 'usage_key');
    return s;
  };

  app.post('/api/usage/month', { bodyLimit: 16 * 1024, config: limit(30) }, async (req, reply) => {
    const source = await sourceOf(req);
    if (!featureOn((await getSettings(real)).features, 'usageBilling')) throw new HttpError(403, 'Usage billing is switched off in this Shap: send the month again later.', 'usage_off');
    const input = parse(usageMonthInput, req.body);
    const now = today().slice(0, 7);
    if (input.month >= now) throw new HttpError(409, 'That month isn’t over yet: send it once it is.', 'month_not_over');
    const [y, m] = now.split('-').map(Number) as [number, number];
    const oldest = `${y - 2}-${String(m).padStart(2, '0')}`;
    if (input.month < oldest) throw badRequest('That month is more than two years ago.');
    const lines = [...input.lines].sort((a, b) => a.kind.localeCompare(b.kind));
    const [row] = await real<{ id: string }[]>`
      insert into usage_months (source_id, month, lines) values (${source.id}, ${input.month}, ${real.json(lines as never)})
      on conflict (source_id, month) do nothing returning id`;
    if (!row) {
      const [had] = await real<{ lines: string }[]>`select lines::text as lines from usage_months where source_id = ${source.id} and month = ${input.month}`;
      if (linesKey(JSON.parse(had!.lines) as Line[]) === linesKey(lines)) return { received: true, already: true };
      throw new HttpError(409, 'This month came in already, with other counts: a month that’s over doesn’t change.', 'month_differs');
    }
    await real`update usage_sources set last_received_at = now() where id = ${source.id}`;
    await audit(real, { actor: 'system', action: 'usage_month', entity: 'usage_source', entityId: source.id, ip: req.ip, details: { month: input.month, lines } });
    await invoiceUsageMonth(real, ctx.mailer, emailOn(), row.id, null);
    reply.code(201);
    return { received: true };
  });

  /* ------------------------------------------------------------ the business's */

  app.get('/api/usage', viewers, async () => {
    await on();
    const sources = await real`
      select s.id, s.client_id, c.name as client_name, s.name, s.reference, s.fixed_description, s.fixed_cents, s.send, s.active,
        s.key_hash is not null as has_key, s.last_received_at, s.created_at
      from usage_sources s join clients c on c.id = s.client_id order by s.active desc, c.name, s.name`;
    const prices = await real`select id, kind, label, charge_cents, cost_cents, supplier_name, from_date::text from usage_prices order by kind, from_date desc`;
    const months = await real`
      select m.id, m.source_id, m.month, m.lines::text as lines, m.received_at, m.problem, m.document_id,
        d.number as document_number, d.status as document_status, d.total_cents as document_total_cents, d.sent_at as document_sent_at
      from usage_months m left join documents d on d.id = m.document_id
      where m.month >= to_char(current_date - interval '25 months', 'YYYY-MM')
      order by m.month desc, m.received_at desc`;
    return { sources, prices, months: months.map((x) => ({ ...x, lines: JSON.parse(x.lines as string) as Line[] })) };
  });

  const keyBody = z.object({ password: z.string().max(200).optional() });

  /** A source for a client, with its key: shown once, and only with the owner's password. */
  app.post('/api/usage/sources', { ...owner, config: limit(10) }, async (req, reply) => {
    await on();
    const user = userOrThrow(req);
    const input = parse(usageSourceInput.extend(keyBody.shape), req.body);
    await confirmPassword(real, user.id, input.password, req.ip);
    const [client] = await real`select id from clients where id = ${input.clientId}`;
    if (!client) throw badRequest('Choose the client');
    const key = newToken();
    const [row] = await real<{ id: string }[]>`
      insert into usage_sources (client_id, name, reference, key_hash, fixed_description, fixed_cents, send, active, created_by)
      values (${input.clientId}, ${input.name}, ${input.reference}, ${sha256(key)}, ${input.fixedDescription}, ${input.fixedCents}, ${input.send}, ${input.active}, ${user.id})
      returning id`;
    await audit(real, { userId: user.id, action: 'usage_source_made', entity: 'usage_source', entityId: row!.id, ip: req.ip, details: { name: input.name, client: input.clientId } });
    reply.code(201);
    return { id: row!.id, key: `${USAGE_BEARER}${key}` };
  });

  app.put('/api/usage/sources/:id', owner, async (req) => {
    await on();
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const input = parse(usageSourceInput, req.body);
    const [client] = await real`select id from clients where id = ${input.clientId}`;
    if (!client) throw badRequest('Choose the client');
    const [row] = await real<{ id: string }[]>`
      update usage_sources set client_id = ${input.clientId}, name = ${input.name}, reference = ${input.reference}, fixed_description = ${input.fixedDescription},
        fixed_cents = ${input.fixedCents}, send = ${input.send}, active = ${input.active}
      where id = ${id} returning id`;
    if (!row) throw notFound('Usage source');
    await audit(real, { userId: user.id, action: 'usage_source_changed', entity: 'usage_source', entityId: id, ip: req.ip, details: { ...input } });
    return { ok: true };
  });

  /** A new key for a source: the old one stops at once. */
  app.post('/api/usage/sources/:id/key', { ...owner, config: limit(10) }, async (req) => {
    await on();
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const { password } = parse(keyBody, req.body);
    await confirmPassword(real, user.id, password, req.ip);
    const key = newToken();
    const [row] = await real<{ id: string }[]>`update usage_sources set key_hash = ${sha256(key)} where id = ${id} returning id`;
    if (!row) throw notFound('Usage source');
    await audit(real, { userId: user.id, action: 'usage_key_replaced', entity: 'usage_source', entityId: id, ip: req.ip });
    return { key: `${USAGE_BEARER}${key}` };
  });

  /** A price from a day on; the same kind and day again changes it. */
  app.post('/api/usage/prices', { ...editors, config: limit(60) }, async (req) => {
    await on();
    const user = userOrThrow(req);
    const p = parse(usagePriceInput, req.body);
    const [{ n }] = await real<[{ n: number }]>`select count(*)::int as n from usage_prices where not (kind = ${p.kind} and from_date = ${p.fromDate})`;
    if (n >= MAX_USAGE_PRICES) throw badRequest(`There are ${MAX_USAGE_PRICES} prices already: take away old ones you no longer need first.`);
    const [row] = await real<{ id: string }[]>`
      insert into usage_prices (kind, label, charge_cents, cost_cents, supplier_name, from_date, created_by)
      values (${p.kind}, ${p.label}, ${p.chargeCents}, ${p.costCents}, ${p.supplierName}, ${p.fromDate}, ${user.id})
      on conflict (kind, from_date) do update set label = excluded.label, charge_cents = excluded.charge_cents, cost_cents = excluded.cost_cents,
        supplier_name = excluded.supplier_name
      returning id`;
    await audit(real, { userId: user.id, action: 'usage_price', entity: 'usage_price', entityId: row!.id, ip: req.ip, details: { ...p } });
    return { id: row!.id };
  });

  app.delete('/api/usage/prices/:id', editors, async (req) => {
    await on();
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const [row] = await real<{ kind: string; fromDate: string }[]>`delete from usage_prices where id = ${id} returning kind, from_date::text`;
    if (!row) throw notFound('Price');
    await audit(real, { userId: user.id, action: 'usage_price_removed', entity: 'usage_price', entityId: id, ip: req.ip, details: row });
    return { ok: true };
  });

  /** Make a month's invoice again, once what stopped it is put right (or its draft was deleted). */
  app.post('/api/usage/months/:id/invoice', editors, async (req) => {
    await on();
    const user = userOrThrow(req);
    const { id } = parse(idParam, req.params);
    const [m] = await real<{ documentId: string | null }[]>`select document_id from usage_months where id = ${id}`;
    if (!m) throw notFound('Month');
    if (m.documentId) throw badRequest('This month has its invoice already.');
    return invoiceUsageMonth(real, ctx.mailer, emailOn(), id, user);
  });

  /** The supplier's breakdown of its invoice, against the months that came in. Changes nothing. */
  app.post('/api/usage/check', { ...viewers, bodyLimit: 3 * 1024 * 1024 }, async (req) => {
    await on();
    const { month, csv } = parse(usageCheckInput, req.body);
    const read = readSupplierUsage(parseCsv(csv));
    if (read.why) throw badRequest(read.why);
    const months = await real<{ reference: string; clientName: string; lines: string }[]>`
      select s.reference, c.name as client_name, m.lines::text as lines
      from usage_months m join usage_sources s on s.id = m.source_id join clients c on c.id = s.client_id where m.month = ${month}`;
    const ours = months.flatMap((m) => (JSON.parse(m.lines) as Line[]).map((l) => ({ reference: m.reference || m.clientName, clientName: m.clientName, kind: l.kind, count: l.count })));
    const prices = await real<UsagePrice[]>`select kind, label, charge_cents, cost_cents, supplier_name, from_date::text from usage_prices`;
    return { rows: compareUsage(ours, read.lines, prices, month), skipped: read.skipped, months: months.length };
  });
}
