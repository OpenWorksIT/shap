/**
 * SARS's statements of account (docs/SARS.md): the balance SARS showed on a day for VAT, PAYE (the
 * employer's statement, EMPSA) or income tax, and the last period on it, typed in from eFiling, and
 * the books' figure for the same day and periods beside it (lib/sars-statements.ts). The cash-flow
 * forecast takes what's owed from the latest recent one (forecast.ts). SARS doesn't publish its
 * statements' layout, so they're typed in for now; Shap reads nothing from SARS.
 */
import type { FastifyInstance } from 'fastify';
import { financialYear, monthEnd, sarsStatementInput, SARS_STATEMENT_WORDS, vatPeriod, uuid } from '@shap/shared';
import { z } from 'zod';
import { requireAccess, userOrThrow } from '../auth.js';
import type { Ctx } from '../context.js';
import { audit } from '../lib/audit.js';
import { getSettings, today } from '../lib/books.js';
import { badRequest, notFound } from '../lib/errors.js';
import { latestStatement, statementCheck, statements, STATEMENT_MONTHS, STATEMENTS_SHOWN } from '../lib/sars-statements.js';
import { parse } from '../lib/validate.js';

export function registerSarsStatementRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { sql } = ctx;

  /** The newest statements (STATEMENTS_SHOWN), with the books' figure beside each; which ones the forecast uses. */
  app.get('/api/sars-statements', { preHandler: requireAccess('reports.view') }, async () => {
    const now = today();
    const list = await statements(sql);
    const [{ kept }] = await sql<[{ kept: number }]>`select count(*)::int as kept from sars_statements`;
    const used = new Set<string>();
    for (const k of ['vat', 'paye', 'income_tax'] as const) {
      const s = await latestStatement(sql, k, now);
      if (s) used.add(s.id);
    }
    const out = [];
    for (const s of list) out.push({ ...s, check: await statementCheck(sql, s), forecast: used.has(s.id) });
    return { statements: out, forecastMonths: STATEMENT_MONTHS, older: Math.max(0, kept - STATEMENTS_SHOWN) };
  });

  /** A statement typed in (or typed again for the same kind and day: it replaces that one). */
  app.post('/api/sars-statements', { preHandler: requireAccess('books.adjust') }, async (req) => {
    const user = userOrThrow(req);
    const input = parse(sarsStatementInput, req.body);
    const now = today();
    if (input.statementDate > now) throw badRequest('The statement’s date can’t be after today.');
    if (input.lastPeriod > input.statementDate) throw badRequest('The last period on it has to end by the statement’s date.');
    const s = await getSettings(sql);
    if (input.kind === 'vat' && vatPeriod(input.lastPeriod, s.vatCategory, s.fyEndMonth).end !== input.lastPeriod)
      throw badRequest('Choose the last day of a VAT period (the last return on the statement).');
    if (input.kind === 'paye' && monthEnd(input.lastPeriod) !== input.lastPeriod) throw badRequest('Choose the last month on the statement.');
    if (input.kind === 'income_tax' && financialYear(input.lastPeriod, s.fyEndMonth).end !== input.lastPeriod && financialYear(input.lastPeriod, 2).end !== input.lastPeriod)
      throw badRequest('Choose the last day of a year of assessment (the last year on the statement).');
    const [row] = await sql<{ id: string }[]>`
      insert into sars_statements (kind, statement_date, balance_cents, last_period, note, created_by)
      values (${input.kind}, ${input.statementDate}, ${input.balanceCents}, ${input.lastPeriod}, ${input.note}, ${user.id})
      on conflict (kind, statement_date) do update set balance_cents = excluded.balance_cents, last_period = excluded.last_period, note = excluded.note, created_by = excluded.created_by, created_at = now()
      returning id`;
    await audit(sql, { userId: user.id, action: 'create', entity: 'sars_statement', entityId: row!.id, ip: req.ip, details: { kind: SARS_STATEMENT_WORDS[input.kind], statementDate: input.statementDate, balanceCents: input.balanceCents, lastPeriod: input.lastPeriod } });
    return { id: row!.id };
  });

  app.delete('/api/sars-statements/:id', { preHandler: requireAccess('books.adjust') }, async (req) => {
    const user = userOrThrow(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const [was] = await sql<{ kind: string; statementDate: string; balanceCents: string }[]>`delete from sars_statements where id = ${id} returning kind, statement_date::text, balance_cents::text`;
    if (!was) throw notFound('Statement');
    await audit(sql, { userId: user.id, action: 'delete', entity: 'sars_statement', entityId: id, ip: req.ip, details: { kind: was.kind, statementDate: was.statementDate, balanceCents: Number(was.balanceCents) } });
    return { ok: true };
  });
}
