/**
 * SARS's statements of account (docs/SARS.md): the balance SARS showed on a day for VAT, PAYE (the
 * employer's statement, EMPSA) or income tax, and the last period on it, as the owner typed them in
 * from eFiling. The books' figure for the same day and periods, to check them against; and the
 * latest recent one of each kind, which the cash-flow forecast takes what's owed from (forecast.ts).
 */
import { addDays, addMonths, type SarsStatementKind } from '@shap/shared';
import type { Ctx } from '../context.js';
import { vatEntries } from './vat-entries.js';

type Db = Ctx['sql'];

export interface SarsStatement {
  id: string;
  kind: SarsStatementKind;
  statementDate: string;
  balanceCents: number;
  lastPeriod: string;
  note: string;
  createdAt: string;
}

/** The forecast uses a statement from the last six months: an older one says too little about now. */
export const STATEMENT_MONTHS = 6;

const columns = 'id, kind, statement_date::text, balance_cents::bigint as balance_cents, last_period::text, note, created_at';
const read = (r: SarsStatement): SarsStatement => ({ ...r, balanceCents: Number(r.balanceCents) });

/** The newest statements shown (each is checked against the books, a few queries apiece). */
export const STATEMENTS_SHOWN = 60;

export async function statements(db: Db, limit = STATEMENTS_SHOWN): Promise<SarsStatement[]> {
  return (await db.unsafe<SarsStatement[]>(`select ${columns} from sars_statements order by statement_date desc, kind limit $1`, [limit])).map(read);
}

/** The latest statement of a kind dated by `now` and within the last six months, if there is one. */
export async function latestStatement(db: Db, kind: SarsStatementKind, now: string): Promise<SarsStatement | null> {
  const [r] = await db.unsafe<SarsStatement[]>(`select ${columns} from sars_statements where kind = $1 and statement_date <= $2::date and statement_date >= $3::date order by statement_date desc limit 1`, [kind, now, addMonths(now, -STATEMENT_MONTHS)]);
  return r ? read(r) : null;
}

/** What the books owe SARS on a day, on the accounts given (a credit: negative). */
async function owedOn(db: Db, keys: string[], on: string): Promise<number> {
  const [b] = await db<{ b: string }[]>`
    select coalesce(-sum(l.amount_cents), 0)::bigint as b from ledger l join accounts a on a.id = l.account_id where a.system_key = any(${keys}::text[]) and l.date <= ${on}::date`;
  return Number(b!.b);
}

export interface StatementCheck {
  /** What the books show owed for the same periods on the statement's day. */
  booksCents: number;
  /** SARS's less the books': positive, SARS shows more owed. */
  differenceCents: number;
  /** What the books' figure is, in words. */
  how: string;
}

/**
 * The books' figure for a statement: what they show owed to SARS on its day, less what's in them for
 * periods after its last one (not on SARS's statement yet: their returns aren't filed or due).
 * VAT: the VAT account, less the VAT on entries after the last period that aren't payments or
 * refunds (forecast.ts vatEntries). PAYE: the PAYE, UIF and SDL accounts, less what final pay runs
 * paid after the last month put on them. Income tax: the income tax account (Shap's year-end tax
 * journals and the provisional tax paid).
 */
export async function statementCheck(db: Db, s: SarsStatement): Promise<StatementCheck> {
  let books: number;
  let how: string;
  if (s.kind === 'vat') {
    const after = s.lastPeriod < s.statementDate ? await vatEntries(db, addDays(s.lastPeriod, 1), s.statementDate) : [];
    const later = -after.filter((e) => !e.payment).reduce((t, e) => t + Number(e.t), 0);
    books = (await owedOn(db, ['vat'], s.statementDate)) - later;
    how = 'The VAT account on that day, less the VAT on what’s in the books after the statement’s last period';
  } else if (s.kind === 'paye') {
    const [r] = await db<{ c: string }[]>`
      select coalesce(sum(l.paye_cents + l.uif_employee_cents + l.uif_employer_cents + l.sdl_cents), 0)::bigint as c
      from pay_lines l join pay_runs r on r.id = l.run_id where r.status = 'final' and r.pay_date > ${s.lastPeriod}::date and r.pay_date <= ${s.statementDate}::date`;
    books = (await owedOn(db, ['paye_payable', 'uif_payable', 'sdl_payable'], s.statementDate)) - Number(r!.c);
    how = 'The PAYE, UIF and SDL accounts on that day, less what pay runs paid after the statement’s last month';
  } else {
    // A year after the statement's last one isn't on it: SARS keeps its provisional tax on the
    // provisional tax statement until that year is assessed, and hasn't assessed its tax. So the
    // provisional tax paid for it is added back, and its tax charge taken off: a journal crediting
    // the income tax account against the income tax expense, dated on a later year end. One dated
    // on another day (an assessed year's under-provision, booked when it's known: a change in
    // estimate, IFRS for SMEs 29.4) is on SARS's statement, so it stays. Read from the journals
    // themselves: the ledger view is slow to plan for each statement listed.
    const [r] = await db<{ c: string }[]>`
      select coalesce(sum(amount_cents), 0)::bigint as c from sars_payments
      where kind = 'irp6' and date <= ${s.statementDate}::date and period > ${s.lastPeriod.slice(0, 7)}`;
    const [later] = await db<{ c: string }[]>`
      select coalesce(sum(jl.credit_cents), 0)::bigint as c
      from journal_lines jl join journals j on j.id = jl.journal_id join accounts a on a.id = jl.account_id
      cross join (select fy_end_month from settings where id) st
      where a.system_key = 'income_tax_payable' and jl.credit_cents > 0 and j.date > ${s.lastPeriod}::date and j.date <= ${s.statementDate}::date
        and extract(month from j.date) = st.fy_end_month and j.date = (date_trunc('month', j.date) + interval '1 month' - interval '1 day')::date
        and exists (select 1 from journal_lines x join accounts b on b.id = x.account_id where x.journal_id = j.id and b.system_key = 'income_tax')`;
    books = (await owedOn(db, ['income_tax_payable'], s.statementDate)) + Number(r!.c) - Number(later!.c);
    how = 'The income tax account on that day (Shap’s year-end tax journals, less the provisional tax paid), without the years after the statement’s last one (their tax charge and provisional tax)';
  }
  return { booksCents: books, differenceCents: s.balanceCents - books, how };
}
