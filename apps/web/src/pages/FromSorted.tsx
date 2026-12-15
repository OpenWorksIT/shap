/**
 * Accounts → From Sorted (docs/SORTED.md): the patients' side of a practice's books, coming in from
 * its Sorted by itself. The owner pastes in the link the practice made in Sorted and chooses the
 * day the books come in from; this shows what came in, where it went, what's waiting and anything
 * to look at, with a button to bring it up to date now and one to unlink.
 */
import { useState, type FormEvent } from 'react';
import { formatDate, formatZar, SORTED_CHECK_NOTE, todayIso, UNEXPECTED } from '@shap/shared';
import { ErrorBox, Field, Loading, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/hooks';

interface Problem {
  level: 'warn' | 'fail';
  text: string;
}
interface View {
  link: {
    id: string;
    baseUrl: string;
    host: string;
    practiceName: string;
    startsOn: string;
    linkedAt: string;
    triedAt: string | null;
    broughtAt: string | null;
    broughtThrough: string | null;
    problems: Problem[];
    health: { version: string; practice: { vatRegistered: boolean; vatNumber: string; booksLockedTo: string | null }; check: { fails: number; warns: number } } | null;
    credential: boolean;
  } | null;
  counts: { kind: 'opening' | 'invoice' | 'credit_note' | 'payment' | 'write_off'; n: number; cents: number; held: number }[];
  accounts: { code: string; name: string; balanceCents: number }[];
  whatHappens: string[];
  everyHours: number;
}

const KINDS: Record<View['counts'][number]['kind'], string> = {
  opening: 'Owed when the link started',
  invoice: 'Invoices',
  credit_note: 'Credit notes',
  payment: 'Payments',
  write_off: 'Written off',
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' }) : 'not yet');

export function FromSorted() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<View>('/api/sorted');
  const [link, setLink] = useState('');
  const [startsOn, setStartsOn] = useState(todayIso('Africa/Johannesburg').slice(0, 8) + '01');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox error={error ?? { message: 'Not found' }} onRetry={reload} />;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setProblem('');
    setFields({});
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      if (err instanceof ApiError) {
        setFields(err.fields ?? {});
        setProblem(err.message);
      } else setProblem(UNEXPECTED);
    } finally {
      setBusy(false);
      void reload();
    }
  };

  const linkUp = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ practiceName: string; brought: number; held: number }>('/api/sorted/link', { body: { link, startsOn } });
      setLink('');
      toast(`Linked to ${r.practiceName}: ${r.brought} record${r.brought === 1 ? '' : 's'} came in${r.held ? `, ${r.held} waiting` : ''}.`);
    });
  };

  if (!data.link) {
    return (
      <section className="panel panel-pad stack" style={{ maxWidth: 760 }}>
        <div>
          <h2>From Sorted</h2>
          <p className="small muted" style={{ margin: 0 }}>
            For a practice that runs Sorted: its invoices, credit notes, payments and write-offs come into these books by themselves. In Sorted, the
            practice manager makes a link (Books → Books settings → Link to Shap) and gives it to you.
          </p>
        </div>
        <ul className="small stack" style={{ gap: 6, margin: 0, paddingLeft: 18 }}>
          {data.whatHappens.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
        {problem && <div className="banner alert small">{problem}</div>}
        <form className="stack" onSubmit={linkUp}>
          <Field label="The link from Sorted" error={fields.link}>
            {(p) => <input {...p} className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/link#…" autoComplete="off" />}
          </Field>
          <Field label="The books come in from" hint="The first day of the month you start from, usually. Not in a closed month." error={fields.startsOn}>
            {(p) => <input {...p} className="input" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} style={{ maxWidth: 220 }} />}
          </Field>
          <div>
            <button className="btn primary" disabled={busy || link.trim().length < 10}>
              {busy ? 'Linking…' : 'Link and bring the books in'}
            </button>
          </div>
        </form>
      </section>
    );
  }

  const l = data.link;
  return (
    <div className="stack-lg" style={{ maxWidth: 900 }}>
      <section className="panel panel-pad stack">
        <div className="spread" style={{ alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>From {l.practiceName}’s Sorted</h2>
            <div className="small muted">
              {l.host}
              {l.health && ` · Sorted ${l.health.version}`} · from {formatDate(l.startsOn)}
            </div>
            <div className="small muted">
              Brought in {when(l.broughtAt)}
              {l.broughtThrough && `, up to ${formatDate(l.broughtThrough)}`}. It comes in by itself every {data.everyHours} hours.
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await api<{ brought: number; held: number }>('/api/sorted/bring', { body: {} });
                  toast(r.brought ? `${r.brought} record${r.brought === 1 ? '' : 's'} came in.` : 'Up to date: nothing new.');
                })
              }
            >
              {busy ? 'Bringing it in…' : 'Bring it in now'}
            </button>
            <button
              className="btn danger"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Unlink ${l.practiceName}’s Sorted? What came in stays in these books; nothing more comes in.`)) return;
                void run(async () => {
                  const r = await api<{ told: boolean }>('/api/sorted/unlink', { body: {} });
                  toast(r.told ? 'Unlinked.' : 'Unlinked here. Sorted couldn’t be told: the practice manager can unlink it there too.');
                });
              }}
            >
              Unlink
            </button>
          </div>
        </div>
        {problem && <div className="banner alert small">{problem}</div>}
        {l.problems.length > 0 ? (
          <div className="stack" style={{ gap: 6 }}>
            {l.problems.map((p, i) => (
              <div key={i} className={`banner small ${p.level === 'fail' ? 'alert' : 'signal'}`}>
                {p.text}
              </div>
            ))}
          </div>
        ) : (
          <div className="banner ok small">Everything that came in comes to Sorted’s own totals for each day.</div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>What came in</h2>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>What</th>
                <th className="num">How many</th>
                <th className="num">Amount</th>
                <th className="num">Waiting (closed period)</th>
              </tr>
            </thead>
            <tbody>
              {data.counts.map((c) => (
                <tr key={c.kind}>
                  <td>{KINDS[c.kind]}</td>
                  <td className="num">{c.n}</td>
                  <td className="num">{formatZar(c.cents)}</td>
                  <td className="num">{c.held || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Where it went</h2>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.code}>
                  <td>
                    <span className="faint">{a.code}</span> {a.name}
                  </td>
                  <td className="num">{formatZar(a.balanceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="xs muted" style={{ margin: '8px 16px 16px' }}>
          Money Sorted recorded waits in an account of its own for each way it came in, until the bank statement shows it arrive: on that line in Bank
          statements, choose Transfer, from that account. A medical aid’s shortfall the practice accepted comes off the fees; anything else written off is a bad debt. Shap doesn’t claim back the VAT on what’s written off (VAT Act s22): whether to, and how, is yours and your accountant’s. Balances are as the books see them (a debit as positive).
        </p>
        <p className="xs muted" style={{ margin: '0 16px 16px' }}>
          {SORTED_CHECK_NOTE}
        </p>
      </section>
    </div>
  );
}
