/**
 * SARS forms as Shap can fill them: the VAT201 box by box, and turnover tax for micro businesses.
 * Shap doesn't file: these are the figures to check and type into eFiling (see the SARS guides).
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDate, formatZar, monthLabel } from '@shap/shared';
import { useApi } from '../lib/hooks';
import { useAuthed } from '../lib/session';
import { ErrorBox, Loading, Money } from './ui';
import { EstimateNote } from './EstimateNote';

interface Vat201Data {
  category: 'A' | 'B' | 'C' | 'D' | 'E';
  registered: boolean;
  vatNumber: string;
  period: { start: string; end: string };
  due: string;
  periods: { start: string; end: string }[];
  fields: Record<string, number>;
  /** VAT brought in from another package in the period: not in the boxes, not Shap’s to check. */
  importedVatCents: number;
  /** How many lines on the VAT account came in that way (any at all: the return isn’t Shap’s). */
  importedVatLines?: number;
  /** VAT on journals typed in during the period (not what Shap can tell is a payment): not in the boxes. */
  handVatAddedCents?: number;
  handVatOffCents?: number;
  handVatLines?: number;
  /** A linked practice's Sorted: its documents with VAT in fields 1 and 4, and invoices without VAT in none. */
  sorted?: { withVat: number; noVat: number; noVatCents: number } | null;
}

const periodLabel = (p: { start: string; end: string }) =>
  p.start.slice(0, 7) === p.end.slice(0, 7) ? monthLabel(p.start.slice(0, 7)) : `${monthLabel(p.start.slice(0, 7), false)} to ${monthLabel(p.end.slice(0, 7))}`;

const BOXES: { no: string; label: string; total?: boolean }[] = [
  { no: '1', label: 'Standard-rated supplies (incl. VAT)' },
  { no: '2', label: 'Zero-rated supplies (invoices without VAT)' },
  { no: '3', label: 'Exempt and non-supplies' },
  { no: '4', label: 'Output tax on box 1' },
  { no: '13', label: 'Total output tax', total: true },
  { no: '14', label: 'Input tax: capital goods (assets bought)' },
  { no: '15', label: 'Input tax: other goods and services' },
  { no: '17', label: 'Bad debts written off (the VAT in them)' },
  { no: '19', label: 'Total input tax', total: true },
];

export function Vat201() {
  const [on, setOn] = useState('');
  const { has } = useAuthed();
  const { data, error, reload } = useApi<Vat201Data>(`/api/vat/return${on ? `?on=${on}` : ''}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const f = data.fields;
  const payable = f.field20 ?? 0;
  const pending = new Date().toISOString().slice(0, 10) <= data.period.end;
  return (
    <div className="stack narrow-wide">
      <div className="toolbar">
        <select className="select auto" value={data.period.end} onChange={(e) => setOn(e.target.value)} aria-label="VAT period">
          {data.periods.map((p) => (
            <option key={p.end} value={p.end}>
              {periodLabel(p)}
              {new Date().toISOString().slice(0, 10) <= p.end ? ' (still running)' : ''}
            </option>
          ))}
        </select>
        <span className="small muted">
          Category {data.category} · due {formatDate(data.due)} on eFiling
        </span>
      </div>
      <EstimateNote />
      {pending && <div className="banner signal small">This period hasn’t ended yet: the figures will still change.</div>}
      {data.importedVatLines || data.importedVatCents ? (
        <div className="banner alert small">
          {data.importedVatCents ? (
            <>
              The VAT account moved by <Money cents={data.importedVatCents} /> in this period through books brought in from another package (Accounts → From another package).
            </>
          ) : (
            'VAT came in on the VAT account in this period (netting to nil) through books brought in from another package (Accounts → From another package).'
          )} Shap can’t split that into the VAT201’s boxes, so the boxes below leave it out and aren’t this period’s return. The return is the business’s, from their own records (or as their package worked it out): Shap doesn’t work it out or check it.
        </div>
      ) : null}
      {data.handVatLines ? (
        <div className="banner alert small">
          Journals typed in{' '}
          {(data.handVatAddedCents ?? 0) > 0 ? (
            <>
              added <Money cents={data.handVatAddedCents!} /> to the VAT owed
              {(data.handVatOffCents ?? 0) > 0 ? (
                <>
                  {' '}
                  and took <Money cents={data.handVatOffCents!} /> off it
                </>
              ) : null}
            </>
          ) : (data.handVatOffCents ?? 0) > 0 ? (
            <>
              took <Money cents={data.handVatOffCents!} /> off the VAT owed
            </>
          ) : (
            'moved the VAT account'
          )}{' '}
          in this period ({data.handVatLines} line{data.handVatLines === 1 ? '' : 's'}). Shap leaves out what it can tell is a payment to or refund from SARS (VAT against the bank, cash, a card, your own money or SARS’s other taxes, such as PAYE), and import VAT journalled against the bank looks the same, so it isn’t counted here either. The boxes below are worked out from invoices, costs and assets, so they leave these out: whether and where they go on the return (a cash sale, a correction) is yours or your accountant’s to decide before you file.
        </div>
      ) : null}
      {data.sorted && (
        <div className="banner signal small">
          Fields 1 and 4 hold the practice’s tax invoices and credit notes from Sorted (Accounts → From Sorted), as Sorted sent them.
          {data.sorted.noVat > 0 && (
            <>
              {' '}
              {data.sorted.noVat === 1 ? 'One of Sorted’s invoices' : `${data.sorted.noVat} of Sorted’s invoices`} (<Money cents={data.sorted.noVatCents} />){' '}
              {data.sorted.noVat === 1 ? 'carries no VAT, so it’s in no field: whether it should' : 'carry no VAT, so they’re in no field: whether they should'}, and how to put it right, is for you and your accountant before you file.
            </>
          )}
        </div>
      )}
      <section className="panel">
        <div className="panel-head spread">
          <strong>VAT201 for {periodLabel(data.period)}</strong>
          {data.vatNumber && <span className="xs muted">VAT {data.vatNumber}</span>}
        </div>
        <div className="sars-boxes">
          {BOXES.map((b) => (
            <div key={b.no} className={`sars-box ${b.total ? 'total' : ''}`}>
              <span className="no">{b.no}</span>
              <span className="small">{b.label}</span>
              <Money cents={f[`field${b.no}`] ?? 0} />
            </div>
          ))}
          <div className="sars-box total">
            <span className="no">20</span>
            <span>{payable >= 0 ? 'VAT payable to SARS' : 'VAT refund from SARS'}</span>
            <strong>
              <Money cents={Math.abs(payable)} />
            </strong>
          </div>
        </div>
      </section>
      <p className="xs muted">
        Invoice basis: issued invoices and credit notes by their dates, and the VAT on costs by the slip’s date. Exports and exempt supplies aren’t split out:
        add those yourself. Import VAT captured as a cost is in box 14 or 15 here; on eFiling it goes in 14A or 15A instead (move it, don’t add it again). Import VAT journalled against the bank, cash, a card or your own money looks like a payment to SARS, so it isn’t in the boxes or in the note on journals typed in: it goes in 14A or 15A too, which Shap doesn’t fill, for you or your accountant to add. Box 4 is worked out from box 1 on eFiling; check it matches.{' '}
        {has('guides') && <Link to="/guides/vat201">How to file it, step by step →</Link>}
      </p>
    </div>
  );
}

interface TurnoverData {
  on: boolean;
  fy: { start: string; end: string; label: string };
  asAt: string;
  /** How far books brought in from another package reach: projected from there. */
  broughtInThrough: string | null;
  months: number;
  turnoverCents: number;
  projectedCents: number;
  taxCents: number;
  overLimit: boolean;
  limitCents: number;
  /** A partnership: each partner pays on their own share of the turnover. */
  partners?: { name: string; shareBp: number; turnoverCents: number; taxCents: number }[];
  bands: [number, number, number][];
  interim: { label: string; due: string; cents: number }[];
}

export function TurnoverTax() {
  const { has } = useAuthed();
  const { data, error, reload } = useApi<TurnoverData>('/api/reports/turnover-tax');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rand = (r: number) => formatZar(r * 100, { cents: false });
  return (
    <div className="stack narrow-wide">
      {data.overLimit && (
        <div className="banner alert small">
          At this pace the year’s turnover is over {formatZar(data.limitCents, { cents: false })}: turnover tax stops applying. Talk to your accountant about moving back to
          income tax (SARS must be told within 21 days of exceeding the limit).
        </div>
      )}
      <EstimateNote />
      <section className="panel panel-pad stack">
        <h3>Turnover tax, {data.fy.label}</h3>
        <div className="kpis compact">
          <div className="kpi">
            <div className="xs muted">
              Turnover so far ({data.months} month{data.months === 1 ? '' : 's'}
              {data.broughtInThrough && data.broughtInThrough === data.asAt ? `: the books brought in from another package reach ${formatDate(data.broughtInThrough)}` : ''})
            </div>
            <strong>
              <Money cents={data.turnoverCents} whole />
            </strong>
          </div>
          <div className="kpi">
            <div className="xs muted">The year at this pace</div>
            <strong>
              <Money cents={data.projectedCents} whole />
            </strong>
          </div>
          <div className="kpi">
            <div className="xs muted">Turnover tax on that</div>
            <strong>
              <Money cents={data.taxCents} whole />
            </strong>
          </div>
        </div>
        {data.partners && data.partners.length > 0 && (
          <ul className="list">
            {data.partners.map((p) => (
              <li key={p.name} className="list-row">
                <span className="grow small">
                  {p.name} ({(p.shareBp / 100).toLocaleString('en-ZA')}%)
                  <div className="xs muted">Turnover share <Money cents={p.turnoverCents} whole />: each partner registers and pays on their own share</div>
                </span>
                <Money cents={p.taxCents} whole />
              </li>
            ))}
          </ul>
        )}
        <ul className="list">
          {data.interim.map((i) => (
            <li key={i.label} className="list-row">
              <span className="grow small">
                {i.label}
                <div className="xs muted">Due {formatDate(i.due)} (TT02, paid on eFiling)</div>
              </span>
              <Money cents={i.cents} whole />
            </li>
          ))}
        </ul>
        <p className="xs muted">
          Turnover is all business income, not profit: costs don’t reduce it. The projection takes the months so far and stretches them to a year; change what you pay
          if you know the rest of the year will be different. The annual return (TT03) settles the actual figure.
        </p>
      </section>
      <section className="panel">
        <div className="panel-head strong">SARS’s table for this year</div>
        <table className="table compact">
          <tbody>
            {data.bands.map(([from, base, rate], i) => {
              const next = data.bands[i + 1];
              return (
                <tr key={from}>
                  <td>
                    {rand(from)}
                    {next ? ` to ${rand(next[0])}` : ' and over'}
                  </td>
                  <td>{rate === 0 ? 'Nothing' : `${base ? `${rand(base)} + ` : ''}${Math.round(rate * 1000) / 10}% of the amount over ${rand(from)}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {has('guides') && (
        <p className="small">
          <Link to="/guides/turnover">How turnover tax works and how to pay it, step by step →</Link>
        </p>
      )}
    </div>
  );
}
