/**
 * A practice's Sorted, linked (docs/SORTED.md, packages/shared sorted.ts): the patients' side of the
 * books comes in from Sorted by itself. Sorted keeps the patients' accounts; the accounting is here.
 *
 * - **The owner's** (Accounts → From Sorted): paste in the link the practice made in its Sorted,
 *   choosing the day the books come in from; see what came in and what's waiting; bring it up to
 *   date now; unlink.
 * - **What it does:** Shap uses the link once for a credential (sealed here), and from then on asks
 *   that Sorted, every SORTED_EVERY_HOURS hours, for each day's invoices, credit notes, payments
 *   and write-offs. Each is kept as it came (sorted_entries) and the ledger reads it (058_sorted):
 *   the patients' accounts against fees by discipline and VAT, the money in accounts of its own
 *   until the bank statement shows it arrive, what was written off, and what was owed when the link
 *   started (to suspense, to sort out). Sorted's own totals for each day are kept beside them, and
 *   what came in must come to them.
 * - **Closed periods:** anything dated on or before the lock date is kept but held out of the
 *   books, and this screen says so, until the month is reopened. What Sorted no longer has (a
 *   write-off undone, say) goes from an open month, and is reported for a closed one.
 *
 * Only this Shap's own books link to a Sorted: never the demo company or a practice's client.
 */
import type { FastifyInstance } from 'fastify';
import {
  addDays,
  plainName,
  readLink,
  SORTED_DAYS_PER_REQUEST,
  SORTED_DEBTORS,
  SORTED_ACCOUNT_KINDS,
  SORTED_DISCIPLINES,
  SORTED_EVERY_HOURS,
  SORTED_LINK_API,
  SORTED_LOOK_BACK_DAYS,
  SORTED_METHODS,
  SORTED_MONEY,
  SORTED_SHORTFALLS,
  SORTED_WHAT_HAPPENS,
  SORTED_WRITE_OFF_KINDS,
  SORTED_WRITTEN_OFF,
  sortedFeesName,
  formatDate,
  formatZar,
  vatRateOn,
  type SortedMethod,
} from '@shap/shared';
import { z } from 'zod';
import { requireRole, userOrThrow } from '../auth.js';
import type { Ctx } from '../context.js';
import type { Db, Sql } from '../db/index.js';
import { dbScope } from '../db/routing.js';
import { audit } from '../lib/audit.js';
import { applyMonthLock, today } from '../lib/books.js';
import { badRequest, forbidden, HttpError } from '../lib/errors.js';
import { linkCall, LinkError, type LinkPeer } from '../lib/link-call.js';
import { parse } from '../lib/validate.js';
import { appVersion } from './system.js';

const NOT_HERE = 'A practice’s Sorted links to this business’s own books, not to the demo company or a client’s books kept in a practice.';

/** Who's asked, in the words of what goes wrong. */
export const SORTED_PEER: LinkPeer = {
  who: 'The practice’s Sorted',
  me: 'Shap',
  tooOld:
    'That address doesn’t answer as Sorted does (0.6 or later). Check the link came from the practice’s Sorted (Books → Books settings → Link to Shap), and that its Sorted is up to date.',
  plainBearer: true,
  limitBytes: 16 * 1024 * 1024,
};
/** A month of a busy practice's books can take a while to put together. */
const BOOKS_MS = 60_000;

/** A day that's on the calendar (2026-11-32 isn't). */
export const realDay = (d: string) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDay, 'Not a day on the calendar');
const cents = z.number().int().min(0).max(100_000_000);
const key = z.string().min(1).max(64).regex(/^[A-Za-z0-9._/-]+$/);
const text = (max: number) => z.string().max(max).transform((s) => plainName(s).slice(0, max));
const ROWS = 100_000;

/** Sorted's health answer (its /api/link/shap/health): where its books stand. */
const healthAnswer = z.object({
  api: z.number().int(),
  version: z.string().max(40),
  practice: z.object({
    name: text(200),
    vatRegistered: z.boolean(),
    vatNumber: z.string().max(20),
    booksLockedTo: day.nullable(),
    fyEndMonth: z.number().int().min(1).max(12),
  }),
  check: z.object({ fails: z.number().int().min(0), warns: z.number().int().min(0) }),
});
type Health = z.infer<typeof healthAnswer>;

/** Sorted's books for a run of days (its booksForShap). */
const booksAnswer = z.object({
  api: z.number().int(),
  from: day,
  to: day,
  owedBeforeCents: z.number().int().min(-10_000_000_000).max(10_000_000_000),
  days: z
    .array(
      // Only these figures are kept: anything else beside them is dropped, not stored.
      z.object({ date: day, invoiced: z.number().int(), invoicedVat: z.number().int(), credited: z.number().int(), creditedVat: z.number().int(), received: z.number().int(), writtenOff: z.number().int() }),
    )
    .max(500),
  invoices: z
    .array(z.object({ number: key, date: day, account: text(30), discipline: text(60), exclVatCents: z.number().int().min(-100_000_000).max(100_000_000), vatCents: z.number().int().min(-100_000_000).max(100_000_000), vatRateBp: z.number().int().min(0).max(10_000), totalCents: cents }))
    .max(ROWS),
  creditNotes: z.array(z.object({ number: key, date: day, invoice: key, discipline: text(60), exclVatCents: z.number().int().min(-100_000_000).max(100_000_000), vatCents: z.number().int().min(-100_000_000).max(100_000_000), totalCents: cents })).max(ROWS),
  payments: z.array(z.object({ id: key, date: day, invoice: key, method: text(30), amountCents: cents })).max(ROWS),
  writeOffs: z.array(z.object({ id: key, date: day, invoice: key, amountCents: cents, kind: z.enum(SORTED_WRITE_OFF_KINDS).optional() })).max(ROWS),
});

/** Everything in an answer is dated within the days asked for. */
const withinDays = (b: Books) =>
  [...b.days, ...b.invoices, ...b.creditNotes, ...b.payments, ...b.writeOffs].every((x) => x.date >= b.from && x.date <= b.to);
type Books = z.infer<typeof booksAnswer>;

interface LinkRow {
  id: string;
  baseUrl: string;
  practiceName: string;
  credential: string | null;
  startsOn: string;
  linkedAt: Date;
  unlinkedAt: Date | null;
  triedAt: Date | null;
  broughtAt: Date | null;
  broughtThrough: string | null;
  problems: Problem[];
  health: Health | null;
}
interface Problem {
  level: 'warn' | 'fail';
  text: string;
}
type Kind = 'opening' | 'invoice' | 'credit_note' | 'payment' | 'write_off';
interface Entry {
  kind: Kind;
  key: string;
  date: string;
  invoice: string;
  accountKind: string;
  discipline: string;
  method: string;
  exclVatCents: number;
  vatCents: number;
  vatRateBp: number;
  totalCents: number;
  accountId: string;
}

const rand = formatZar;
const longDate = (d: string) => formatDate(d);
/** "a payment", "an invoice", "a write-off". */
const named = (k: Kind) => ({ opening: 'the opening balance', invoice: 'an invoice', credit_note: 'a credit note', payment: 'a payment', write_off: 'a write-off' })[k];
const few = (xs: string[], max = 5) => (xs.length > max ? `${xs.slice(0, max).join(', ')} and ${xs.length - max} more` : xs.join(', '));

async function liveLink(db: Db): Promise<LinkRow | null> {
  const [l] = await db<LinkRow[]>`
    select id, base_url, practice_name, credential, starts_on::text, linked_at, unlinked_at, tried_at, brought_at, brought_through::text, problems, health
    from sorted_links where unlinked_at is null`;
  return l ?? null;
}

/** The accounts Sorted's books post to, made the first time they're needed. */
async function ensureAccounts(db: Db): Promise<void> {
  const made = async (k: string, name: string, type: string, codes: string[], line: string) => {
    const [had] = await db`select 1 from accounts where system_key = ${k}`;
    await db`select ensure_account(${k}, ${name}, ${type}, ${codes})`;
    // A new account starts on the line that fits it; one already there keeps the owner's choice.
    if (!had) await db`update accounts set statement_line = ${line} where system_key = ${k} and statement_line_fits(${line}, type)`;
  };
  await made(SORTED_DEBTORS.key, SORTED_DEBTORS.name, 'asset', [SORTED_DEBTORS.code, '1111', '1112', '1119'], 'trade_receivables');
  await made(SORTED_WRITTEN_OFF.key, SORTED_WRITTEN_OFF.name, 'expense', [SORTED_WRITTEN_OFF.code, '6172', '6179'], 'operating_expenses');
  await made(SORTED_SHORTFALLS.key, SORTED_SHORTFALLS.name, 'income', [SORTED_SHORTFALLS.code, '4191', '4199'], 'revenue');
  for (const m of SORTED_METHODS) {
    const a = SORTED_MONEY[m];
    await made(a.key, a.name, 'asset', [a.code, `${a.code}0`], a.line);
    // A source of its own, so a bank statement line can say "from here" (Bank → a line → Transfer).
    await db`
      insert into payment_sources (name, kind, account_id, sort)
      select ${a.name}, ${a.kind}, id, (select coalesce(max(sort), 0) + 1 from payment_sources) from accounts where system_key = ${a.key}
      on conflict (name) do nothing`;
  }
}

/**
 * The fees account for one of Sorted's disciplines: one each, made the first time it appears. A
 * discipline Sorted doesn't have goes to "Fees (Sorted)", so what's sent can't name accounts.
 */
async function feesAccount(db: Db, discipline: string, made: Map<string, string>): Promise<string> {
  const known = (SORTED_DISCIPLINES as readonly string[]).includes(discipline) ? discipline : '';
  const k = known ? `sorted_fees_${known}` : 'sorted_fees';
  const had = made.get(k);
  if (had) return had;
  const [a] = await db<{ id: string }[]>`select ensure_account(${k}, ${sortedFeesName(known)}, 'income', ${['4110', '4111', '4112', '4113', '4114', '4115', '4116', '4117', '4118', '4119']}) as id`;
  made.set(k, a!.id);
  return a!.id;
}

async function accountOf(db: Db, k: string): Promise<string> {
  const [a] = await db<{ id: string }[]>`select id from accounts where system_key = ${k}`;
  if (!a) throw new Error(`no account ${k}`);
  return a.id;
}

/** What one answer from Sorted becomes here. */
async function entriesOf(db: Db, b: Books, problems: Problem[]): Promise<Entry[]> {
  const out: Entry[] = [];
  const base = { invoice: '', accountKind: '', discipline: '', method: '', exclVatCents: 0, vatCents: 0, vatRateBp: 0 };
  const rateOf = new Map<string, number>();
  const accounts = new Map<string, string>();
  const unknown = new Set<string>();
  const offRate: string[] = [];
  const offAmount: string[] = [];
  // Only Sorted's own words for these are kept: anything else it sends is free text, not stored.
  const knownDiscipline = (d: string) => ((SORTED_DISCIPLINES as readonly string[]).includes(d) ? d : '');
  const knownAccount = (a: string) => ((SORTED_ACCOUNT_KINDS as readonly string[]).includes(a) ? a : '');
  for (const i of b.invoices) {
    if (i.exclVatCents + i.vatCents !== i.totalCents) {
      problems.push({ level: 'fail', text: `Sorted sent invoice ${i.number} with amounts that don’t add up (${rand(i.exclVatCents)} and VAT ${rand(i.vatCents)} for ${rand(i.totalCents)}): it’s left out until Sorted sends it right.` });
      continue;
    }
    if (i.discipline && !knownDiscipline(i.discipline)) unknown.add(i.number);
    // VAT at a rate other than the one for the invoice's day (15% from 1 May 2025, say), or VAT
    // that doesn't come to the rate it states (a cent or so of rounding a line allowed).
    if (i.vatRateBp > 0 && i.vatRateBp !== vatRateOn(i.date)) offRate.push(i.number);
    else if (Math.abs(i.vatCents - Math.round((i.exclVatCents * i.vatRateBp) / 10_000)) > 10) offAmount.push(i.number);
    rateOf.set(i.number, i.vatRateBp);
    out.push({ ...base, kind: 'invoice', key: i.number, date: i.date, accountKind: knownAccount(i.account), discipline: knownDiscipline(i.discipline), exclVatCents: i.exclVatCents, vatCents: i.vatCents, vatRateBp: i.vatRateBp, totalCents: i.totalCents, accountId: await feesAccount(db, i.discipline, accounts) });
  }
  if (unknown.size)
    problems.push({ level: 'warn', text: `Sorted sent fees for a discipline this Shap doesn’t know (on invoice${unknown.size === 1 ? '' : 's'} ${few([...unknown])}): they’re in “Fees (Sorted)”. If Sorted has a new discipline, Shap may need updating.` });
  if (offAmount.length)
    problems.push({ level: 'warn', text: `The VAT on ${offAmount.length === 1 ? 'invoice' : 'invoices'} ${few(offAmount)} from Sorted doesn’t come to the rate ${offAmount.length === 1 ? 'it states' : 'they state'}: ${offAmount.length === 1 ? 'it’s' : 'they’re'} on the VAT201 as Sorted sent ${offAmount.length === 1 ? 'it' : 'them'}. Check ${offAmount.length === 1 ? 'it' : 'them'} in Sorted, with your accountant.` });
  if (offRate.length)
    problems.push({ level: 'warn', text: `${offRate.length === 1 ? 'Invoice' : 'Invoices'} ${few(offRate)} from Sorted ${offRate.length === 1 ? 'charges' : 'charge'} VAT at a rate other than the one for ${offRate.length === 1 ? 'its' : 'their'} day: ${offRate.length === 1 ? 'it’s' : 'they’re'} on the VAT201 as Sorted sent ${offRate.length === 1 ? 'it' : 'them'}. Check ${offRate.length === 1 ? 'it' : 'them'} in Sorted, with your accountant.` });
  for (const c of b.creditNotes) {
    if (c.exclVatCents + c.vatCents !== c.totalCents) {
      problems.push({ level: 'fail', text: `Sorted sent credit note ${c.number} with amounts that don’t add up: it’s left out until Sorted sends it right.` });
      continue;
    }
    // A credit note's rate is its invoice's (as brought in, or as sent now).
    const [inv] = await db<{ rate: number }[]>`select vat_rate_bp as rate from sorted_entries where kind = 'invoice' and key = ${c.invoice} order by came_at desc limit 1`;
    const rate = rateOf.get(c.invoice) ?? inv?.rate ?? (c.vatCents > 0 && c.exclVatCents > 0 ? Math.round((c.vatCents * 10_000) / c.exclVatCents) : 0);
    out.push({ ...base, kind: 'credit_note', key: c.number, date: c.date, invoice: c.invoice, discipline: knownDiscipline(c.discipline), exclVatCents: c.exclVatCents, vatCents: c.vatCents, vatRateBp: rate, totalCents: c.totalCents, accountId: await feesAccount(db, c.discipline, accounts) });
  }
  for (const p of b.payments) {
    const m = (SORTED_METHODS as readonly string[]).includes(p.method) ? (p.method as SortedMethod) : null;
    if (!m) problems.push({ level: 'warn', text: `A payment on invoice ${p.invoice} came in a way this Shap doesn’t know: it’s in suspense, to sort out. If Sorted has a new way to pay, Shap may need updating.` });
    out.push({ ...base, kind: 'payment', key: p.id, date: p.date, invoice: p.invoice, method: m ?? 'other', totalCents: p.amountCents, accountId: await accountOf(db, m ? SORTED_MONEY[m].key : 'suspense') });
  }
  // A scheme's shortfall the practice accepted comes off the fees; anything else written off is a bad debt.
  const writtenOff = await accountOf(db, SORTED_WRITTEN_OFF.key);
  const shortfalls = await accountOf(db, SORTED_SHORTFALLS.key);
  for (const w of b.writeOffs)
    out.push({ ...base, kind: 'write_off', key: w.id, date: w.date, invoice: w.invoice, method: w.kind ?? 'bad_debt', totalCents: w.amountCents, accountId: w.kind === 'shortfall' ? shortfalls : writtenOff });
  return out;
}

const same = (a: Entry, b: { date: string; totalCents: number; exclVatCents: number; vatCents: number; accountId: string }) =>
  a.date === b.date && a.totalCents === Number(b.totalCents) && a.exclVatCents === Number(b.exclVatCents) && a.vatCents === Number(b.vatCents) && a.accountId === b.accountId;

/**
 * Brings the books in from the practice's Sorted, up to today: its health, what was owed when the
 * link started (the first time), and each day since it was last asked (and SORTED_LOOK_BACK_DAYS
 * before that, for what Sorted adds or takes away late), SORTED_DAYS_PER_REQUEST at a time.
 * Exported for the timer and the tests. Throws a LinkError when Sorted can't be reached or refuses.
 */
export async function bringSorted(ctx: Pick<Ctx, 'secrets' | 'config'>, db: Sql, opts: { on?: string; userId?: string | null } = {}): Promise<{ brought: number; held: number; problems: Problem[] } | null> {
  const link = await liveLink(db);
  if (!link?.credential) return null;
  const credential = ctx.secrets.open(link.credential);
  const call = <T>(path: string, timeMs?: number) => linkCall<T>({ base: link.baseUrl, method: 'GET', path, credential, allowPrivate: ctx.config.LINK_PRIVATE, version: appVersion(), peer: SORTED_PEER, timeMs });
  const problems: Problem[] = [];
  await db`update sorted_links set tried_at = now() where id = ${link.id}`;

  let health: Health;
  try {
    const h = healthAnswer.safeParse(await call('/api/link/shap/health'));
    if (!h.success) throw new LinkError('The practice’s Sorted answered in a way this Shap doesn’t read: one of the two may need updating.', 502, 'link_answer');
    health = h.data;
  } catch (err) {
    await saveProblems(db, link.id, [{ level: 'fail', text: wordsFor(err) }]);
    throw err;
  }
  if (health.api !== SORTED_LINK_API) {
    const p: Problem = { level: 'fail', text: `The practice’s Sorted speaks a newer link (${health.api}) than this Shap (${SORTED_LINK_API}): update Shap to bring its books in.` };
    await saveProblems(db, link.id, [p], health);
    return { brought: 0, held: 0, problems: [p] };
  }
  const [s] = await db<{ vatRegistered: boolean; vatNumber: string }[]>`select vat_registered, vat_number from settings where id`;
  if (health.practice.vatRegistered && !s!.vatRegistered)
    problems.push({ level: 'fail', text: `The practice’s Sorted charges VAT (VAT number ${health.practice.vatNumber || 'not given'}), but this business isn’t registered for VAT in Settings: the VAT it charges comes in to the VAT account all the same. One of the two needs changing.` });
  else if (health.practice.vatRegistered && s!.vatNumber && health.practice.vatNumber && health.practice.vatNumber !== s!.vatNumber)
    problems.push({ level: 'fail', text: `The practice’s Sorted has VAT number ${health.practice.vatNumber}, and this business has ${s!.vatNumber}. Sorted’s books belong in these books only if they’re the same business, and they’ve come in all the same: check which number is right.` });
  else if (!health.practice.vatRegistered && s!.vatRegistered)
    problems.push({ level: 'warn', text: 'This business is registered for VAT, but the practice’s Sorted charges none: its invoices come in without VAT, and so they’re in no field of the VAT201. Whether they should carry VAT is for you and your accountant.' });
  if (health.check.fails > 0) problems.push({ level: 'warn', text: `Sorted’s own accounts check finds ${health.check.fails} thing${health.check.fails === 1 ? '' : 's'} to fix (Sorted: Books → Check). What it sends may change once they’re fixed.` });

  const on = opts.on ?? today();
  await ensureAccounts(db);
  const lock = await applyMonthLock(db);
  const closed = (d: string) => Boolean(lock && d <= lock);
  let brought = 0;
  // An earlier link brought these patients' accounts in up to the day before this one's first day.
  const [before] = await db<{ n: number }[]>`select count(*)::int as n from sorted_entries where link_id <> ${link.id}`;
  const continues = before!.n > 0;
  let owedOff = false;
  // Records Sorted sent anywhere in this run, and whether one was kept as it came in a closed
  // period: a record moved between the runs of days isn't taken out by the next one, and what was
  // kept isn't reported again as a change further back.
  const seen = new Set<string>();
  let keptClosed = false;
  const from = link.broughtThrough ? [addDays(link.broughtThrough, 1 - SORTED_LOOK_BACK_DAYS), link.startsOn].sort().at(-1)! : link.startsOn;
  for (let a = from; a <= on; a = addDays(a, SORTED_DAYS_PER_REQUEST)) {
    const b = [addDays(a, SORTED_DAYS_PER_REQUEST - 1), on].sort()[0]!;
    let books: Books;
    try {
      const r = booksAnswer.safeParse(await call(`/api/link/shap/books?from=${a}&to=${b}`, BOOKS_MS));
      if (!r.success || r.data.from !== a || r.data.to !== b || !withinDays(r.data))
        throw new LinkError('The practice’s Sorted answered in a way this Shap doesn’t read: one of the two may need updating.', 502, 'link_answer');
      books = r.data;
    } catch (err) {
      // What came in before this run of days stays; the next try starts again from here.
      await saveProblems(db, link.id, [...problems, { level: 'fail', text: wordsFor(err) }], health);
      throw err;
    }
    const entries = await entriesOf(db, books, problems);
    await db.begin(async (tx) => {
      // What was owed at the start of the link's first day: once, against suspense, dated that day
      // (so a first day just after a closed month still comes in). Not when an earlier link already
      // brought these patients' accounts up to the day before: they're in the books already.
      // Worked out once, on the link's first run; after that, what Sorted says was owed before the
      // first day is checked against what's here, the opening included, like any earlier day.
      let check = a !== link.startsOn;
      if (a === link.startsOn) {
        // Carrying on from an earlier link: only what Sorted says was owed beyond what that link
        // brought in (something added or changed in Sorted after it last asked, on its last day
        // say) comes in as this link's opening, and it's said.
        const [had] = await tx`select 1 from sorted_entries where link_id = ${link.id} and kind = 'opening'`;
        check = Boolean(had) || Boolean(link.broughtThrough);
        const [prior] = continues
          ? await tx<{ t: string }[]>`
              select coalesce(sum(case when kind in ('invoice', 'opening') then total_cents else -total_cents end), 0)::bigint::text as t
              from sorted_entries where link_id <> ${link.id} and date < ${a}::date`
          : [{ t: '0' }];
        const opening = books.owedBeforeCents - Number(prior!.t);
        if (!check && opening !== 0) {
          await tx`
            insert into sorted_entries (link_id, kind, key, date, total_cents, account_id, held)
            values (${link.id}, 'opening', 'opening', ${link.startsOn}, ${opening}, ${await accountOf(tx, 'suspense')}, ${closed(link.startsOn)})`;
          if (continues)
            problems.push({
              level: 'warn',
              text: `Sorted says the patients owed ${rand(books.owedBeforeCents)} at the start of ${longDate(a)}, and the records the last link brought in come to ${rand(Number(prior!.t))} owed then: the ${rand(Math.abs(opening))} ${opening > 0 ? 'more' : 'less'} (something Sorted added or changed on the last link’s days after it last asked) came in against suspense as this link’s opening, to find in Sorted and journal to what it was.`,
            });
        }
      }
      if (check && !owedOff && !keptClosed) {
        // What Sorted says was owed before these days against what came in before them (this link's
        // opening included): a change in Sorted further back than the days asked for again (a
        // write-off undone months later, or on an earlier link's days, say).
        const [had] = await tx<{ t: string }[]>`
          select coalesce(sum(case when kind in ('invoice', 'opening') then total_cents else -total_cents end), 0)::bigint::text as t
          from sorted_entries where date < ${a}::date or (kind = 'opening' and link_id = ${link.id} and date = ${a}::date)`;
        if (Number(had!.t) !== books.owedBeforeCents) {
          owedOff = true;
          const where =
            a === link.startsOn
              ? continues
                ? 'on the last link’s days, before this link’s first day, which Shap doesn’t ask about again'
                : 'before the link’s first day, after its opening came in'
              : `more than ${SORTED_LOOK_BACK_DAYS} days back, where Shap doesn’t ask again`;
          problems.push({
            level: 'fail',
            text: `Sorted says the patients owed ${rand(books.owedBeforeCents)} at the start of ${longDate(a)}, and what came in from it says ${rand(Number(had!.t))}: something changed in Sorted ${where}, and these books don’t have it. Find the change in Sorted (a payment or write-off changed or undone, say) and tell OpenWorks through Feedback; Shap says so each time it brings the books in until the two agree.`,
          });
        }
      }
      // These days' entries as they are here, and any entry Sorted now dates in these days that was
      // dated elsewhere before (a payment moved out of a closed month stays where it was).
      const were = await tx<{ id: string; kind: Kind; key: string; date: string; totalCents: number; exclVatCents: number; vatCents: number; accountId: string; held: boolean }[]>`
        select id, kind, key, date::text, total_cents, excl_vat_cents, vat_cents, account_id, held from sorted_entries
        where link_id = ${link.id} and kind <> 'opening' and (date between ${a}::date and ${b}::date or key = any(${entries.map((e) => e.key)}::text[]))`;
      const byKey = new Map(were.map((w) => [`${w.kind}|${w.key}`, w]));
      const sent = new Set<string>();
      for (const e of entries) {
        const k = `${e.kind}|${e.key}`;
        sent.add(k);
        seen.add(k);
        const w = byKey.get(k);
        if (w && same(e, w)) continue;
        if (w && (closed(w.date) || closed(e.date)) && !w.held) {
          problems.push({
            level: 'fail',
            text: `Sorted changed ${e.kind === 'payment' || e.kind === 'write_off' ? `${named(e.kind)} on invoice ${e.invoice}` : `${e.kind === 'invoice' ? 'invoice' : 'credit note'} ${e.key}`} in a closed period (${longDate(w.date < e.date ? w.date : e.date)}): these books keep it as it came. Reopen the month to bring the change in.`,
          });
          keptClosed = true;
          continue;
        }
        const hold = closed(e.date);
        await tx`
          insert into sorted_entries (link_id, kind, key, date, invoice, account_kind, discipline, method, excl_vat_cents, vat_cents, vat_rate_bp, total_cents, account_id, held)
          values (${link.id}, ${e.kind}, ${e.key}, ${e.date}, ${e.invoice}, ${e.accountKind}, ${e.discipline}, ${e.method}, ${e.exclVatCents}, ${e.vatCents}, ${e.vatRateBp}, ${e.totalCents}, ${e.accountId}, ${hold})
          on conflict (link_id, kind, key) do update set date = excluded.date, invoice = excluded.invoice, account_kind = excluded.account_kind, discipline = excluded.discipline,
            method = excluded.method, excl_vat_cents = excluded.excl_vat_cents, vat_cents = excluded.vat_cents, vat_rate_bp = excluded.vat_rate_bp,
            total_cents = excluded.total_cents, account_id = excluded.account_id, held = excluded.held, came_at = now()`;
        if (!hold) brought++;
      }
      // What Sorted no longer has for these days (a write-off undone): gone from an open period.
      for (const w of were) {
        // (Sent in an earlier run of days, dated there now: dealt with there, not gone.)
        if (sent.has(`${w.kind}|${w.key}`) || seen.has(`${w.kind}|${w.key}`) || w.date < a || w.date > b) continue;
        if (closed(w.date) && !w.held) {
          problems.push({ level: 'fail', text: `Sorted no longer has ${named(w.kind)} of ${rand(Number(w.totalCents))} dated ${longDate(w.date)}, in a closed period: these books keep it. Reopen the month to take it out.` });
          keptClosed = true;
          continue;
        }
        await tx`delete from sorted_entries where id = ${w.id}`;
      }
      for (const d of books.days) {
        await tx`
          insert into sorted_days (link_id, date, totals) values (${link.id}, ${d.date}, ${tx.json(d as never)})
          on conflict (link_id, date) do update set totals = excluded.totals, came_at = now()`;
      }
    });
  }
  // Held entries whose month has since been reopened come into the books.
  const released = lock
    ? await db`update sorted_entries set held = false where link_id = ${link.id} and held and date > ${lock}::date returning id`
    : await db`update sorted_entries set held = false where link_id = ${link.id} and held returning id`;
  brought += released.count;
  const [{ waiting }] = await db<[{ waiting: number }]>`select count(*)::int as waiting from sorted_entries where link_id = ${link.id} and held`;
  if (waiting > 0) problems.push({ level: 'warn', text: `${waiting} of Sorted’s records ${waiting === 1 ? 'is' : 'are'} dated in a closed period (up to ${longDate(lock!)}): kept, but not in the books until that month is reopened.` });
  problems.push(...(await checkDays(db, link.id)));
  const [opening] = await db<{ cents: string; date: string }[]>`select total_cents::text as cents, date::text from sorted_entries where link_id = ${link.id} and kind = 'opening' and key = 'opening' and not held`;
  await db`select fresh_ledger_totals()`;
  const [sus] = await db<{ t: string }[]>`select coalesce(sum(t.amount_cents), 0)::bigint::text as t from ledger_totals t join accounts a on a.id = t.account_id where a.system_key = 'suspense'`;
  if (opening && Number(sus!.t) !== 0)
    problems.push({
      level: 'warn',
      text: continues
        ? // Carrying on from an earlier link: the opening is only what Sorted changed late on that link's days.
          `${rand(Math.abs(Number(opening.cents)))} ${Number(opening.cents) > 0 ? 'more' : 'less'} owed at the start of ${longDate(opening.date)} than the last link brought in (something Sorted added or changed on its days after it last asked) came in against suspense as this link’s opening: find it in Sorted and journal it to what it was (fees, a payment or a write-off), and this note goes once suspense is clear.`
        : `What the patients owed at the start of ${longDate(opening.date)} (${rand(Number(opening.cents))}) came in against suspense, as the link’s opening balance: once it’s matched to where these books kept those debts until now, a journal moves it there (or to opening balances), and this note goes once suspense is clear.`,
    });
  await saveProblems(db, link.id, problems, health, on);
  await audit(db, { userId: opts.userId ?? null, actor: opts.userId ? 'user' : 'system', action: 'sorted_brought', entity: 'sorted_link', entityId: link.id, details: { through: on, brought, held: waiting } });
  return { brought, held: waiting, problems };
}

/** Each day's entries against Sorted's own totals for the day. */
export async function checkDays(db: Db, linkId: string): Promise<Problem[]> {
  const off = await db<{ date: string; what: string; sorted: number; here: number }[]>`
    with mine as (
      select date,
        coalesce(sum(total_cents) filter (where kind = 'invoice'), 0)::bigint as invoiced,
        coalesce(sum(total_cents) filter (where kind = 'credit_note'), 0)::bigint as credited,
        coalesce(sum(total_cents) filter (where kind = 'payment'), 0)::bigint as received,
        coalesce(sum(total_cents) filter (where kind = 'write_off'), 0)::bigint as written_off
      from sorted_entries where link_id = ${linkId} and kind <> 'opening' group by date
    ), both_ as (
      select coalesce(d.date, m.date)::text as date, d.totals, m.invoiced, m.credited, m.received, m.written_off
      from (select * from sorted_days where link_id = ${linkId}) d full join mine m on m.date = d.date
    )
    select date, x.what, x.sorted, x.here from both_
    cross join lateral (values
      ('invoiced', coalesce((totals ->> 'invoiced')::bigint, 0), coalesce(invoiced, 0)),
      ('credited', coalesce((totals ->> 'credited')::bigint, 0), coalesce(credited, 0)),
      ('received', coalesce((totals ->> 'received')::bigint, 0), coalesce(received, 0)),
      ('written off', coalesce((totals ->> 'writtenOff')::bigint, 0), coalesce(written_off, 0))
    ) as x(what, sorted, here)
    where x.sorted <> x.here order by date`;
  if (!off.length) return [];
  return [
    {
      level: 'fail',
      text: `What came in from Sorted doesn’t come to Sorted’s own totals for ${few(off.map((o) => `${longDate(o.date)} (${o.what}: Sorted ${rand(Number(o.sorted))}, here ${rand(Number(o.here))})`), 3)}. Bring the books in again; if it stays, tell OpenWorks through Feedback.`,
    },
  ];
}

async function saveProblems(db: Db, linkId: string, problems: Problem[], health?: Health, through?: string) {
  await db`
    update sorted_links set problems = ${db.json(problems as never)},
      health = coalesce(${health ? db.json(health as never) : null}::jsonb, health),
      brought_at = case when ${through ?? null}::date is null then brought_at else now() end,
      brought_through = coalesce(${through ?? null}::date, brought_through)
    where id = ${linkId}`;
}

/** What went wrong reaching Sorted, in words for the owner (what Sorted says in words isn't passed on). */
function wordsFor(err: unknown): string {
  if (!(err instanceof LinkError))
    return 'The books didn’t come in from Sorted, for a reason Shap didn’t expect (it’s in the server’s log). Shap tries again by itself; if it keeps happening, tell OpenWorks through Feedback.';
  if (err.code === 'link_unknown' || err.status === 401) return 'The practice’s Sorted no longer knows this link: it was unlinked there. Ask the practice for a new link, then unlink here and paste it in.';
  if (err.code === 'link_used' || err.status === 410) return 'That link has been used, has expired or was unlinked: ask the practice for a new one (in Sorted: Books → Books settings → Link to Shap).';
  return err.message;
}

/** The timer: every SORTED_EVERY_HOURS hours, the linked Sorted's books brought in. */
export async function sortedTick(ctx: Pick<Ctx, 'secrets' | 'config' | 'dbs'>, log: { warn: (o: object, m: string) => void }): Promise<void> {
  const db = ctx.dbs.real;
  const [due] = await db`select 1 from sorted_links where unlinked_at is null and credential is not null and (tried_at is null or tried_at < now() - make_interval(hours => ${SORTED_EVERY_HOURS}))`;
  if (!due) return;
  await bringSorted(ctx, db).catch((err) => log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Sorted: the books didn’t come in'));
}

export function registerSortedRoutes(app: FastifyInstance, ctx: Ctx): void {
  const real: Sql = ctx.dbs.real;
  const owner = { preHandler: requireRole('owner') };
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });
  const notHere = () => {
    const s = dbScope.getStore();
    if (s?.demo || s?.client) throw forbidden(NOT_HERE);
  };

  /** The link, what came in and what's waiting. */
  app.get('/api/sorted', owner, async () => {
    notHere();
    const link = await liveLink(real);
    await real`select fresh_ledger_totals()`;
    const counts = link
      ? await real<{ kind: Kind; n: number; cents: string; held: number }[]>`
          select kind, count(*)::int as n, sum(total_cents)::bigint::text as cents, count(*) filter (where held)::int as held
          from sorted_entries where link_id = ${link.id} group by kind`
      : [];
    const accounts = link
      ? await real<{ code: string; name: string; balanceCents: string }[]>`
          select a.code, a.name, coalesce((select sum(t.amount_cents) from ledger_totals t where t.account_id = a.id), 0)::bigint::text as balance_cents
          from accounts a where a.system_key like 'sorted\\_%' order by a.code`
      : [];
    const { credential: _c, ...shown } = link ?? ({} as LinkRow);
    return {
      link: link ? { ...shown, host: new URL(link.baseUrl).host, credential: Boolean(link.credential) } : null,
      counts: counts.map((c) => ({ ...c, cents: Number(c.cents) })),
      accounts: accounts.map((a) => ({ ...a, balanceCents: Number(a.balanceCents) })),
      whatHappens: SORTED_WHAT_HAPPENS,
      everyHours: SORTED_EVERY_HOURS,
    };
  });

  /** The link the practice made in its Sorted, pasted in, and the day the books come in from. */
  app.post('/api/sorted/link', { ...owner, config: limit(10) }, async (req) => {
    notHere();
    const user = userOrThrow(req);
    const { link, startsOn } = parse(z.object({ link: z.string().trim().min(10).max(400), startsOn: day }), req.body);
    if (await liveLink(real)) throw badRequest('A Sorted is already linked: unlink it first.');
    const lock = await applyMonthLock(real);
    const earliest = addDays(today(), -731);
    // An earlier link's records stay in the books: this one carries on from the day after them,
    // never over them (Sorted names its records afresh for each link, so they'd come in twice). On
    // the day after them exactly: earlier would bring days in twice, later would leave days out.
    const [last] = await real<{ through: string | null }[]>`select max(e.date)::text as through from sorted_entries e`;
    const [prev] = await real<{ through: string | null }[]>`select max(brought_through)::text as through from sorted_links where unlinked_at is not null`;
    const upTo = [last?.through, prev?.through].filter(Boolean).sort().at(-1);
    if (upTo) {
      const next = addDays(upTo, 1);
      const had = `These books already have Sorted’s records up to ${formatDate(upTo)}, from the last link, so this one starts on ${formatDate(next)}, the day after: nothing comes in twice and no day is left out`;
      if (next > today())
        throw badRequest(`${had}. That day hasn’t come yet: link again on ${formatDate(next)}. Nothing is lost: what Sorted adds today after the last link last asked comes in then, as the new link’s opening.`, { fields: { startsOn: `Link again on ${formatDate(next)}` } });
      if (lock && next <= lock)
        throw badRequest(`${had}. The books are closed up to ${formatDate(lock)}: reopen the months from ${formatDate(next)} first (Accounts → Locks), then link.`, { fields: { startsOn: `${formatDate(next)} is in a closed month` } });
      if (next < earliest)
        throw badRequest(`${had}. That’s more than two years back, further than Shap brings Sorted’s books in at once (a month at a time, while you wait): tell OpenWorks through Feedback.`, { fields: { startsOn: `${formatDate(next)} is more than two years back` } });
      if (startsOn !== next) throw badRequest(`${had}: choose ${formatDate(next)}.`, { fields: { startsOn: `Choose ${formatDate(next)}` } });
    }
    if (startsOn > today()) throw badRequest('Choose a day that’s come already: the books come in from it.', { fields: { startsOn: 'Not in the future' } });
    // No further back than two years: each month is a request to Sorted, made while the owner waits.
    if (startsOn < earliest) throw badRequest(`Choose a day from ${formatDate(earliest)} on: the books come in from Sorted a month at a time, and further back takes too long.`, { fields: { startsOn: `From ${formatDate(earliest)}` } });
    if (lock && startsOn <= lock) throw badRequest(`The books are closed up to ${formatDate(lock)}: choose a day after that, or reopen the months first (Accounts → Locks).`, { fields: { startsOn: `After ${formatDate(lock)}` } });
    const read = readLink(link);
    if (!read) throw badRequest('That isn’t a link from Sorted. In Sorted, the practice manager makes one under Books → Books settings → Link to Shap: it starts with the practice’s Sorted address and ends with /link# and a code.');
    const [s] = await real<{ companyName: string; tradingName: string }[]>`select company_name, trading_name from settings where id`;
    const name = (s?.tradingName || s?.companyName || 'A business').slice(0, 200);
    let answer: { api?: number; token?: unknown; practice?: { name?: unknown } };
    try {
      answer = await linkCall({
        base: read.base,
        method: 'POST',
        path: '/api/link/shap/redeem',
        body: { code: read.code, name, url: ctx.config.PUBLIC_URL, api: SORTED_LINK_API },
        allowPrivate: ctx.config.LINK_PRIVATE,
        version: appVersion(),
        peer: SORTED_PEER,
      });
    } catch (err) {
      if (err instanceof LinkError) throw new HttpError(err.status >= 500 ? 502 : 400, wordsFor(err), err.code);
      throw err;
    }
    if (typeof answer.token !== 'string' || !/^[A-Za-z0-9_-]{30,100}$/.test(answer.token))
      throw new HttpError(502, 'The practice’s Sorted answered in a way this Shap doesn’t read: one of the two may need updating.', 'link_answer');
    const practiceName = (typeof answer.practice?.name === 'string' ? plainName(answer.practice.name.slice(0, 2000)).slice(0, 200) : '') || new URL(read.base).host;
    const id = await real.begin(async (tx) => {
      await ensureAccounts(tx);
      const [row] = await tx<{ id: string }[]>`
        insert into sorted_links (base_url, practice_name, credential, starts_on, linked_by, debtors_account_id)
        values (${read.base}, ${practiceName}, ${ctx.secrets.seal(answer.token as string)}, ${startsOn}, ${user.id}, ${await accountOf(tx, SORTED_DEBTORS.key)}) returning id`;
      await audit(tx, { userId: user.id, action: 'sorted_link', entity: 'sorted_link', entityId: row!.id, ip: req.ip, details: { host: new URL(read.base).host, startsOn } });
      return row!.id;
    });
    // The books, now (they come in by themselves anyway).
    const first = await bringSorted(ctx, real, { userId: user.id }).catch((err) => {
      req.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Sorted: the first books didn’t come in');
      return null;
    });
    return { id, practiceName, brought: first?.brought ?? 0, held: first?.held ?? 0 };
  });

  /** Bring the books up to date now. */
  app.post('/api/sorted/bring', { ...owner, config: limit(6) }, async (req) => {
    notHere();
    const user = userOrThrow(req);
    try {
      const r = await bringSorted(ctx, real, { userId: user.id });
      if (!r) throw badRequest('No Sorted is linked.');
      return r;
    } catch (err) {
      if (err instanceof LinkError) throw new HttpError(err.status >= 500 ? 502 : 400, wordsFor(err), err.code);
      throw err;
    }
  });

  /** Unlink: Sorted is told; what came in stays in the books. */
  app.post('/api/sorted/unlink', { ...owner, config: limit(10) }, async (req) => {
    notHere();
    const user = userOrThrow(req);
    const link = await liveLink(real);
    if (!link) throw badRequest('No Sorted is linked.');
    let told = false;
    if (link.credential) {
      told = await linkCall({ base: link.baseUrl, method: 'POST', path: '/api/link/shap/unlink', credential: ctx.secrets.open(link.credential), allowPrivate: ctx.config.LINK_PRIVATE, version: appVersion(), peer: SORTED_PEER })
        .then(() => true)
        .catch((err) => {
          req.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Sorted: the unlink wasn’t taken there');
          return err instanceof LinkError && (err.status === 401 || err.code === 'link_unknown');
        });
    }
    await real.begin(async (tx) => {
      await tx`update sorted_links set unlinked_at = now(), unlinked_by = ${user.id}, credential = null where id = ${link.id}`;
      await audit(tx, { userId: user.id, action: 'sorted_unlink', entity: 'sorted_link', entityId: link.id, ip: req.ip, details: { told } });
    });
    return { ok: true, told };
  });
}
