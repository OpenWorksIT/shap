/**
 * Usage billing (docs/USAGE.md): a service the business runs for its clients counts what each
 * client used in a month and, once the month is over, sends the month here with that client's
 * key. Shap keeps it, invoices the client at the prices set here, and checks the supplier's own
 * invoice for the service against what came in.
 *
 * Nothing here is any one service's: a kind of usage is a short key the service sends ("claim",
 * "membership_check"), and the price list says what each is called on the invoice and costs.
 */
import { z } from 'zod';
import { isoDate, uuid } from './schemas.js';

/** The route a service sends its month to: answered only with a source's key, never a session. */
export const USAGE_PATHS: readonly string[] = ['/api/usage/month'];
/** What a service puts before its key, so it's never taken for a session. */
export const USAGE_BEARER = 'usage.';

/** A month, "2027-03". */
export const usageMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month like 2027-03');
/** A kind of usage, as the service names it: lower case letters, digits, _ . and -. */
export const usageKind = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/, 'A short name in lower case, like claim or membership_check');
const amount = z.number().int().min(0).max(100_000_000);

/** What a service sends for a month that's over: how many of each kind. */
export const usageMonthInput = z
  .object({
    month: usageMonth,
    lines: z
      .array(z.object({ kind: usageKind, count: z.number().int().min(0).max(10_000_000) }))
      .min(1, 'Send at least one line')
      .max(50),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    for (const [i, l] of v.lines.entries()) {
      if (seen.has(l.kind)) ctx.addIssue({ code: 'custom', path: ['lines', i, 'kind'], message: `${l.kind} is in the month twice` });
      seen.add(l.kind);
    }
  });
export type UsageMonthInput = z.infer<typeof usageMonthInput>;

/** A client's usage source: the service that counts for them, and how its months are invoiced. */
export const usageSourceInput = z.object({
  clientId: uuid,
  name: z.string().trim().min(1, 'Name it (the service and the client, say)').max(120),
  /** What the supplier calls this client on its invoice (an account or practice number): for the check. */
  reference: z.string().trim().max(60).default(''),
  /** A fixed line each month (running the service for them), before VAT; empty and 0: none. */
  fixedDescription: z.string().trim().max(200).default(''),
  fixedCents: amount.default(0),
  /** Issue and email each month's invoice, or leave it as a draft to look at first. */
  send: z.boolean().default(false),
  active: z.boolean().default(true),
});
export type UsageSourceInput = z.infer<typeof usageSourceInput>;

/** A price for a kind of usage, from a day on (an earlier one applies before it). */
export const usagePriceInput = z.object({
  kind: usageKind,
  /** What the invoice calls it: "Claims sent". */
  label: z.string().trim().min(1, 'What the invoice calls it').max(120),
  /** Each, to the client, before VAT. */
  chargeCents: amount,
  /** Each, what the supplier charges the business: only for checking its invoice. */
  costCents: amount.default(0),
  /** What the supplier's invoice calls it, if not the same as the kind. */
  supplierName: z.string().trim().max(120).default(''),
  fromDate: isoDate,
});
export type UsagePriceInput = z.infer<typeof usagePriceInput>;

export const usageCheckInput = z.object({ month: usageMonth, csv: z.string().min(1, 'Choose the supplier’s file').max(2_000_000) });

export interface UsagePrice {
  kind: string;
  label: string;
  chargeCents: number;
  costCents: number;
  supplierName: string;
  fromDate: string;
}

/** The last day of a month ("2027-02" → "2027-02-28"). */
export function monthLastDay(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** The price for a kind on a day: the latest that started on or before it. */
export function priceOn(prices: readonly UsagePrice[], kind: string, day: string): UsagePrice | null {
  let best: UsagePrice | null = null;
  for (const p of prices) if (p.kind === kind && p.fromDate <= day && (!best || p.fromDate > best.fromDate)) best = p;
  return best;
}

/** One row of the supplier's file, as read. */
export interface SupplierUsageRow {
  reference: string;
  /** What the supplier calls the kind of usage. */
  name: string;
  count: number;
  amountCents: number | null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const findCol = (header: string[], words: string[]) => header.findIndex((h) => words.some((w) => norm(h).split(' ').includes(w)));

/**
 * The supplier's breakdown of its invoice, as a CSV with a header row: a column for the client
 * (reference, account, practice, user or client), one for what was used (type, kind, description,
 * transaction or item), one for how many (count, quantity, qty, number or transactions), and
 * optionally the amount (amount, value, total or cost), in rand.
 */
export function readSupplierUsage(rows: string[][]): { lines: SupplierUsageRow[]; skipped: number; why?: string } {
  if (rows.length < 2) return { lines: [], skipped: 0, why: 'The file has no rows under its header.' };
  const header = rows[0]!;
  const ref = findCol(header, ['reference', 'ref', 'account', 'practice', 'user', 'client']);
  const name = findCol(header, ['type', 'kind', 'description', 'transaction', 'item']);
  const count = findCol(header, ['count', 'quantity', 'qty', 'number', 'transactions', 'volume']);
  const amt = findCol(header, ['amount', 'value', 'total', 'cost']);
  if (ref < 0 || name < 0 || count < 0)
    return { lines: [], skipped: 0, why: 'The file needs a header row with a column for the client (reference or account), one for what was used (type) and one for how many (count).' };
  const lines: SupplierUsageRow[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const n = Number((r[count] ?? '').replace(/[\s,]/g, ''));
    const reference = (r[ref] ?? '').trim();
    if (!reference || !Number.isInteger(n) || n < 0) {
      skipped++;
      continue;
    }
    let amountCents: number | null = null;
    if (amt >= 0 && (r[amt] ?? '').trim()) {
      const a = Number((r[amt] ?? '').replace(/^R/i, '').replace(/[\s,]/g, ''));
      amountCents = Number.isFinite(a) ? Math.round(a * 100) : null;
    }
    lines.push({ reference: reference.slice(0, 60), name: (r[name] ?? '').trim().slice(0, 120), count: n, amountCents });
  }
  return { lines, skipped };
}

/** One client's one kind of usage: what came in from the service, against what the supplier billed. */
export interface UsageComparison {
  reference: string;
  clientName: string | null;
  kind: string | null;
  supplierName: string;
  ours: number | null;
  theirs: number | null;
  /** At the cost in the price list here, for the count the supplier billed (before VAT). */
  expectedCents: number | null;
  /** What the supplier's file says it charged, if it has an amount column. */
  billedCents: number | null;
  /** The counts agree. */
  ok: boolean;
}

/**
 * Lines up the supplier's rows with the months that came in: by the client's reference, and by
 * kind (the supplier's name for it is the price list's supplier name, or the kind itself).
 */
export function compareUsage(
  ours: readonly { reference: string; clientName: string; kind: string; count: number }[],
  theirs: readonly SupplierUsageRow[],
  prices: readonly UsagePrice[],
  month: string,
): UsageComparison[] {
  const day = monthLastDay(month);
  const kindOf = (supplierName: string): string | null => {
    const n = norm(supplierName);
    const p = prices.find((x) => norm(x.supplierName || x.kind) === n) ?? prices.find((x) => norm(x.kind) === n);
    return p?.kind ?? null;
  };
  const key = (ref: string, kind: string) => `${norm(ref)}|${kind}`;
  const out = new Map<string, UsageComparison>();
  for (const o of ours) {
    out.set(key(o.reference, o.kind), {
      reference: o.reference,
      clientName: o.clientName,
      kind: o.kind,
      supplierName: '',
      ours: o.count,
      theirs: null,
      expectedCents: null,
      billedCents: null,
      ok: o.count === 0,
    });
  }
  for (const t of theirs) {
    const kind = kindOf(t.name);
    const k = key(t.reference, kind ?? `?${norm(t.name)}`);
    const row = out.get(k) ?? {
      reference: t.reference,
      clientName: ours.find((o) => norm(o.reference) === norm(t.reference))?.clientName ?? null,
      kind,
      supplierName: t.name,
      ours: null,
      theirs: null,
      expectedCents: null,
      billedCents: null,
      ok: false,
    };
    row.supplierName = t.name;
    row.theirs = (row.theirs ?? 0) + t.count;
    if (t.amountCents !== null) row.billedCents = (row.billedCents ?? 0) + t.amountCents;
    const price = kind ? priceOn(prices, kind, day) : null;
    row.expectedCents = price ? price.costCents * row.theirs : null;
    out.set(k, row);
  }
  // The counts decide: amounts are shown beside them (the supplier's may include VAT, or a
  // discount the price list doesn't know).
  for (const r of out.values()) r.ok = (r.ours ?? 0) === (r.theirs ?? 0);
  return [...out.values()].sort((a, b) => Number(a.ok) - Number(b.ok) || a.reference.localeCompare(b.reference) || (a.kind ?? '').localeCompare(b.kind ?? ''));
}
