/**
 * SARS's statements of account: typed in from eFiling (VAT, PAYE's EMPSA, income tax), each beside
 * what the books show for the same day and periods, and the difference to look into. The cash-flow
 * forecast takes what's owed from the latest one of each from the last six months.
 */
import { useState, type FormEvent } from 'react';
import { addDays, addMonths, entity, financialYear, formatDate, formatZar, monthEnd, SARS_STATEMENT_WORDS, todayIso, vatPeriod, type SarsStatementKind } from '@shap/shared';
import { Empty, ErrorBox, Field, Loading, Money, MoneyInput, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useAuthed } from '../lib/session';
import { UNEXPECTED } from '../lib/words';

interface Statement {
  id: string;
  kind: SarsStatementKind;
  statementDate: string;
  balanceCents: number;
  lastPeriod: string;
  note: string;
  forecast: boolean;
  check: { booksCents: number; differenceCents: number; how: string };
}

/** Where to look when SARS's figure and the books' differ, for each kind. */
const LOOK_FOR: Record<SarsStatementKind, string> = {
  vat: 'Look for a VAT201 filed with figures other than the books’ (or one not filed yet), interest or a penalty SARS charged, a payment SARS hasn’t put against VAT (or put against another period) or one the books don’t have, and a refund paid or set off.',
  paye: 'Look for an EMP201 filed with figures other than the pay runs’ (or one not filed yet), interest or a penalty SARS charged, a payment SARS hasn’t put against PAYE (or put against another month) or one the books don’t have, and corrections made on the EMP501.',
  income_tax: 'SARS’s figure comes from its assessments and the provisional tax it has; the books’ from Shap’s year-end tax journals and the provisional tax recorded. They differ until a year is assessed and both have it, and when SARS charged interest or a penalty.',
};

const lastWords = (s: Pick<Statement, 'kind' | 'lastPeriod'>) =>
  s.kind === 'vat' ? `returns to the period ending ${formatDate(s.lastPeriod)}` : s.kind === 'paye' ? `months to ${formatDate(s.lastPeriod, 'long').replace(/^\d+ /, '')}` : `years to ${formatDate(s.lastPeriod)}`;

export function SarsStatements() {
  const { can, settings, has } = useAuthed();
  const toast = useToast();
  const { data, error, reload } = useApi<{ statements: Statement[]; forecastMonths: number; older: number }>('/api/sars-statements');
  const may = can('books.adjust');
  const kinds: SarsStatementKind[] = [...(settings.vatRegistered ? (['vat'] as const) : []), ...(has('payroll') || settings.payeRegistered ? (['paye'] as const) : []), 'income_tax'];
  const today = todayIso();
  const [f, setF] = useState({ kind: kinds[0]!, statementDate: today, balanceCents: null as number | null, credit: false, lastPeriod: '', paye: addMonths(today, -1).slice(0, 7), note: '' });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  // The last periods a statement of that day can end with: VAT periods ended by then, years of assessment.
  const vatEnds: string[] = [];
  for (let p = vatPeriod(addDays(vatPeriod(f.statementDate, settings.vatCategory, settings.fyEndMonth).start, -1), settings.vatCategory, settings.fyEndMonth); vatEnds.length < 12; p = vatPeriod(addDays(p.start, -1), settings.vatCategory, settings.fyEndMonth)) vatEnds.push(p.end);
  const yearEnd = entity(settings.businessType).febYearEnd ? 2 : settings.fyEndMonth;
  const yearEnds = [0, 1, 2, 3].map((k) => financialYear(addMonths(f.statementDate, -12 * (k + 1)), yearEnd).end).filter((d) => d <= f.statementDate);
  const lastPeriod = f.kind === 'paye' ? monthEnd(`${f.paye}-01`) : f.lastPeriod || (f.kind === 'vat' ? vatEnds[0]! : yearEnds[0]!);

  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      await api('/api/sars-statements', { body: { kind: f.kind, statementDate: f.statementDate, balanceCents: (f.credit ? -1 : 1) * (f.balanceCents ?? 0), lastPeriod, note: f.note } });
      toast('Statement kept');
      setF({ ...f, balanceCents: null, note: '' });
      await reload();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      setFormError(err instanceof ApiError ? err.message : UNEXPECTED);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (s: Statement) => {
    try {
      await api(`/api/sars-statements/${s.id}`, { method: 'DELETE' });
      toast('Statement taken off');
      await reload();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      toast(err instanceof ApiError ? err.message : UNEXPECTED, 'error');
    }
  };

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="stack-lg">
      <section className="panel panel-pad stack">
        <h3>SARS statements of account</h3>
        <p className="small">
          Type in the balance on your statement of account from eFiling (VAT, PAYE’s employer statement or income tax) and the last period on it. Shap shows what the books have for the same day beside it, and the
          cash-flow forecast takes what’s owed from SARS’s figure, less what you’ve paid since, for {data.forecastMonths === 6 ? 'six' : data.forecastMonths} months after the statement’s date.
        </p>
        <p className="xs muted">Shap reads nothing from SARS: check the figures against the statement itself. A difference is for you, or your accountant, to look into: Shap can’t tell which figure is right.</p>
        {may && (
          <form className="stack" onSubmit={save}>
            <div className="form-grid">
              <Field label="Statement for">
                {(p) => (
                  <select {...p} className="select" value={f.kind} onChange={(x) => setF({ ...f, kind: x.target.value as SarsStatementKind, lastPeriod: '' })}>
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {SARS_STATEMENT_WORDS[k]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="The statement’s date">{(p) => <input {...p} className="input" type="date" max={today} value={f.statementDate} onChange={(x) => setF({ ...f, statementDate: x.target.value, lastPeriod: '' })} required />}</Field>
              <Field label="The balance on it">{(p) => <MoneyInput {...p} value={f.balanceCents} onChange={(c) => setF({ ...f, balanceCents: c })} />}</Field>
              <Field label="Which way">
                {(p) => (
                  <select {...p} className="select" value={f.credit ? 'credit' : 'owed'} onChange={(x) => setF({ ...f, credit: x.target.value === 'credit' })}>
                    <option value="owed">Owed to SARS</option>
                    <option value="credit">A credit: SARS owes you</option>
                  </select>
                )}
              </Field>
              {f.kind === 'paye' ? (
                <Field label="The last month on it">{(p) => <input {...p} className="input" type="month" max={f.statementDate.slice(0, 7)} value={f.paye} onChange={(x) => setF({ ...f, paye: x.target.value })} required />}</Field>
              ) : (
                <Field label={f.kind === 'vat' ? 'The last VAT period on it' : 'The last year of assessment on it'}>
                  {(p) => (
                    <select {...p} className="select" value={lastPeriod} onChange={(x) => setF({ ...f, lastPeriod: x.target.value })}>
                      {(f.kind === 'vat' ? vatEnds : yearEnds).map((d) => (
                        <option key={d} value={d}>
                          {f.kind === 'vat' ? `The period ending ${formatDate(d)}` : `The year ending ${formatDate(d)}`}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              )}
              <Field label="Note (optional)">{(p) => <input {...p} className="input" maxLength={300} value={f.note} onChange={(x) => setF({ ...f, note: x.target.value })} />}</Field>
            </div>
            {formError && <div className="banner alert small">{formError}</div>}
            <div className="row">
              <button className="btn primary" disabled={busy || f.balanceCents == null}>
                {busy ? 'Keeping it…' : 'Keep the statement'}
              </button>
            </div>
          </form>
        )}
      </section>
      {data.statements.length === 0 ? (
        <Empty title="No statements yet">{may ? 'Type in the balance from your latest statement of account above.' : 'Someone who adjusts the books types them in.'}</Empty>
      ) : (
        <section className="panel">
          <ul className="list">
            {data.statements.map((s) => (
              <li key={s.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                <span className="grow stack" style={{ gap: 2 }}>
                  <span>
                    <strong>{SARS_STATEMENT_WORDS[s.kind]}</strong>, {formatDate(s.statementDate)} {s.forecast && <span className="chip">The forecast uses it</span>}
                  </span>
                  <span className="xs muted">
                    For the {lastWords(s)}
                    {s.note ? ` · ${s.note}` : ''}
                  </span>
                  <span className="small">
                    SARS shows {formatZar(Math.abs(s.balanceCents))} {s.balanceCents < 0 ? 'owed to you (a credit)' : 'owed'}; the books, {formatZar(Math.abs(s.check.booksCents))} {s.check.booksCents < 0 ? 'owed to you' : 'owed'}.
                  </span>
                  {s.check.differenceCents === 0 ? (
                    <span className="xs muted">They agree. ({s.check.how}.)</span>
                  ) : (
                    <span className="xs">
                      <span className="warn-text">
                        SARS shows {formatZar(Math.abs(s.check.differenceCents))} {s.check.differenceCents > 0 ? 'more owed' : 'less owed'} than the books.
                      </span>{' '}
                      <span className="muted">
                        {LOOK_FOR[s.kind]} ({s.check.how}.)
                      </span>
                    </span>
                  )}
                </span>
                <Money cents={s.balanceCents} />
                {may && (
                  <button type="button" className="btn small quiet" onClick={() => void remove(s)}>
                    Take off
                  </button>
                )}
              </li>
            ))}
          </ul>
          {data.older > 0 && (
            <p className="xs muted panel-pad">
              {data.older} older statement{data.older === 1 ? ' is' : 's are'} kept but not shown here: only the newest {data.statements.length} are checked against the books.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
