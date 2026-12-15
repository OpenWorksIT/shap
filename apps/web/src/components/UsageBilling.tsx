/**
 * Invoices → Usage billing (docs/USAGE.md): the services that send each client's month, the price
 * list, the months that came in with their invoices, and the check of the supplier's invoice.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDate, formatZar, UNEXPECTED, type UsageComparison } from '@shap/shared';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useAuthed } from '../lib/session';
import type { ClientRow } from '../lib/types';
import { usePasswordPrompt } from './PasswordPrompt';
import { Drawer, Field, Icon, MoneyInput, useToast } from './ui';

interface Source {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  reference: string;
  fixedDescription: string;
  fixedCents: number;
  send: boolean;
  active: boolean;
  hasKey: boolean;
  lastReceivedAt: string | null;
}
interface Price {
  id: string;
  kind: string;
  label: string;
  chargeCents: number;
  costCents: number;
  supplierName: string;
  fromDate: string;
}
interface Month {
  id: string;
  sourceId: string;
  month: string;
  lines: { kind: string; count: number }[];
  receivedAt: string;
  problem: string | null;
  documentId: string | null;
  documentNumber: string | null;
  documentStatus: string | null;
  documentTotalCents: number | null;
  documentSentAt: string | null;
}
interface Usage {
  sources: Source[];
  prices: Price[];
  months: Month[];
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthWords = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

export function UsageBilling() {
  const { can, isOwner } = useAuthed();
  const { data, error, reload } = useApi<Usage>('/api/usage');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Source | 'new' | null>(null);
  const [key, setKey] = useState<{ name: string; key: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const toast = useToast();
  if (error) return <div className="banner warn small">{error.message}</div>;
  if (!data) return null;
  const waiting = data.months.filter((m) => m.problem || (!m.documentId && m.lines.some((l) => l.count > 0))).length;
  const sourceName = (id: string) => data.sources.find((s) => s.id === id);

  const makeAgain = async (m: Month) => {
    try {
      const r = await api<{ documentId: string | null; problem: string | null }>(`/api/usage/months/${m.id}/invoice`, { body: {} });
      toast(r.problem ? r.problem : r.documentId ? 'Invoice made' : 'Nothing to invoice for that month', r.problem ? 'error' : undefined);
      await reload();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      toast(err instanceof ApiError ? err.message : UNEXPECTED, 'error');
    }
  };

  return (
    <section className="panel">
      <button type="button" className="panel-head spread strong" style={{ width: '100%', background: 'none', border: 0, cursor: 'pointer', textAlign: 'left' }} onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>
          Usage billing{' '}
          <span className="muted small">
            ({data.sources.filter((s) => s.active).length} source{data.sources.filter((s) => s.active).length === 1 ? '' : 's'}
            {waiting ? `, ${waiting} month${waiting === 1 ? '' : 's'} to look at` : ''})
          </span>
        </span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
      </button>
      {open && (
        <div className="panel-pad stack-lg">
          <p className="small muted" style={{ margin: 0 }}>
            A service you run for a client counts what they used, and sends each month here once it’s over. Shap makes the client’s invoice for it at the prices
            below. The counts are what the service sent: check them against your supplier’s invoice with <strong>Check a supplier’s invoice</strong>.
          </p>

          <div className="stack">
            <div className="spread">
              <h3>Sources</h3>
              {isOwner && (
                <button className="btn small" onClick={() => setEditing('new')}>
                  <Icon name="plus" size={16} /> Add a source
                </button>
              )}
            </div>
            {data.sources.length ? (
              <ul className="list">
                {data.sources.map((s) => (
                  <li key={s.id}>
                    <button className="list-row" onClick={() => isOwner && setEditing(s)} disabled={!isOwner}>
                      <span className="grow small">
                        <strong>{s.clientName}</strong> · {s.name}
                        {!s.active && <span className="chip">Stopped</span>}
                        <div className="xs muted">
                          {s.reference ? `Supplier’s reference ${s.reference} · ` : ''}
                          {s.send ? 'Invoices issued and emailed' : 'Invoices left as drafts'}
                          {s.fixedCents > 0 ? ` · ${formatZar(s.fixedCents)} a month` : ''} ·{' '}
                          {s.lastReceivedAt ? `last month in ${formatDate(s.lastReceivedAt.slice(0, 10))}` : 'nothing in yet'}
                        </div>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small muted">No sources yet.</p>
            )}
          </div>

          <Prices prices={data.prices} canEdit={can('documents.edit')} onChanged={reload} />

          <div className="stack">
            <div className="spread">
              <h3>Months in</h3>
              <button className="btn small" onClick={() => setChecking(true)}>
                Check a supplier’s invoice
              </button>
            </div>
            {data.months.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Client</th>
                      <th>Used</th>
                      <th>Invoice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.months.map((m) => {
                      const s = sourceName(m.sourceId);
                      const used = m.lines.filter((l) => l.count > 0);
                      return (
                        <tr key={m.id}>
                          <td className="nowrap">{monthWords(m.month)}</td>
                          <td>
                            {s?.clientName}
                            <div className="xs muted">{s?.name}</div>
                          </td>
                          <td className="small">
                            {used.length ? (
                              used.map((l) => `${l.count.toLocaleString('en-ZA')} ${data.prices.find((p) => p.kind === l.kind)?.label ?? l.kind}`).join(', ')
                            ) : (
                              <span className="muted">Nothing</span>
                            )}
                          </td>
                          <td className="small">
                            {m.documentId ? (
                              <Link to={`/documents/${m.documentId}`}>
                                {m.documentNumber} ({m.documentStatus === 'draft' ? 'draft' : m.documentSentAt ? 'sent' : 'issued'}) {m.documentTotalCents !== null && formatZar(m.documentTotalCents)}
                              </Link>
                            ) : used.length || (s?.fixedCents ?? 0) > 0 ? (
                              can('documents.edit') ? (
                                <button className="btn small" onClick={() => void makeAgain(m)}>
                                  Make the invoice
                                </button>
                              ) : (
                                <span className="muted">Not made yet</span>
                              )
                            ) : (
                              <span className="muted">Nothing to invoice</span>
                            )}
                            {m.problem && <div className="xs" style={{ color: 'var(--warn-ink, inherit)' }}>{m.problem}</div>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="small muted">No months have come in yet.</p>
            )}
          </div>
        </div>
      )}
      {editing && (
        <SourceDrawer
          source={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onKey={(k) => setKey(k)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
      {key && <KeyShown name={key.name} value={key.key} onClose={() => setKey(null)} />}
      {checking && <SupplierCheck onClose={() => setChecking(false)} />}
    </section>
  );
}

function SourceDrawer({ source, onClose, onSaved, onKey }: { source: Source | null; onClose: () => void; onSaved: () => Promise<void>; onKey: (k: { name: string; key: string }) => void }) {
  const clients = useApi<ClientRow[]>('/api/clients');
  const { settings } = useAuthed();
  const [prompt, ask] = usePasswordPrompt();
  const toast = useToast();
  const [v, setV] = useState({
    clientId: source?.clientId ?? '',
    name: source?.name ?? '',
    reference: source?.reference ?? '',
    fixedDescription: source?.fixedDescription ?? '',
    fixedCents: source?.fixedCents ?? 0,
    send: source?.send ?? false,
    active: source?.active ?? true,
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const save = async () => {
    setError('');
    setFields({});
    try {
      if (source) {
        await api(`/api/usage/sources/${source.id}`, { method: 'PUT', body: v });
        toast('Source saved');
      } else {
        const password = await ask('Add a source', 'Its key lets the service send months here and invoice this client. Enter your password to make it.');
        if (password === null) return;
        const r = await api<{ id: string; key: string }>('/api/usage/sources', { body: { ...v, password } });
        onKey({ name: v.name, key: r.key });
      }
      await onSaved();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError(UNEXPECTED);
    }
  };

  const newKey = async () => {
    const password = await ask('A new key', 'The service’s old key stops working at once: give it the new one. Enter your password to make it.');
    if (password === null || !source) return;
    try {
      const r = await api<{ key: string }>(`/api/usage/sources/${source.id}/key`, { body: { password } });
      onKey({ name: source.name, key: r.key });
      await onSaved();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      setError(err instanceof ApiError ? err.message : UNEXPECTED);
    }
  };

  return (
    <Drawer
      title={source ? source.name : 'Add a source'}
      sub="A service that sends a client’s usage each month"
      onClose={onClose}
      footer={
        <>
          <button className="btn primary" onClick={() => void save()}>
            {source ? 'Save' : 'Add and show the key'}
          </button>
          <button className="btn quiet" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      <div className="stack">
        {error && <div className="banner warn small">{error}</div>}
        <Field label="Client" error={fields.clientId}>
          {(p) => (
            <select {...p} className="select" value={v.clientId} onChange={(e) => setV({ ...v, clientId: e.target.value })}>
              <option value="">Choose…</option>
              {(clients.data ?? []).filter((c) => c.active || c.id === v.clientId).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Name" hint="The service, as you'll know it: “Claims switching”, say" error={fields.name}>
          {(p) => <input {...p} className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label="Supplier’s reference for this client" hint="What your supplier’s invoice calls them (an account or practice number), for the check" error={fields.reference}>
          {(p) => <input {...p} className="input" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} />}
        </Field>
        <Field label="A fixed line each month (optional)" hint="Running the service for them, say; leave it empty for none" error={fields.fixedDescription}>
          {(p) => <input {...p} className="input" value={v.fixedDescription} onChange={(e) => setV({ ...v, fixedDescription: e.target.value })} />}
        </Field>
        <Field label="Its amount, before VAT" error={fields.fixedCents}>
          {(p) => <MoneyInput {...p} value={v.fixedCents} onChange={(c) => setV({ ...v, fixedCents: c ?? 0 })} />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={v.send} onChange={(e) => setV({ ...v, send: e.target.checked })} /> Issue each month’s invoice and email it to the client (else it waits as a
          draft)
        </label>
        <p className="xs muted">
          {v.send
            ? `Each month’s invoice goes to the client as soon as the month comes in, on the counts the service sends${settings.vatRegistered ? ' and with VAT at the standard rate' : ''}, without anyone checking it first. What it says is yours to answer for (terms 3.1 and 3.3): leave it as a draft if you want to check it${settings.vatRegistered ? ', or if another VAT treatment applies (a client abroad, say)' : ''}.`
            : `Each month’s invoice waits as a draft${settings.vatRegistered ? ', with VAT at the standard rate,' : ''} for you to check and issue.`}
        </p>
        {source && (
          <>
            <label className="check">
              <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Taking months (stopped: its key is refused)
            </label>
            <div>
              <button className="btn small" onClick={() => void newKey()}>
                Make a new key
              </button>
            </div>
          </>
        )}
      </div>
      {prompt}
    </Drawer>
  );
}

function KeyShown({ name, value, onClose }: { name: string; value: string; onClose: () => void }) {
  return (
    <Drawer title={`The key for ${name}`} sub="Shown this once" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Done</button>}>
      <div className="stack">
        <p className="small">
          Put this in the service’s settings. It sends each month as <code>Authorization: Bearer</code> and the key. Shap keeps only a fingerprint of it, so it can’t show it
          again: if it’s lost, make a new one.
        </p>
        <input className="input" readOnly value={value} onFocus={(e) => e.target.select()} aria-label="The key" style={{ fontFamily: 'monospace' }} />
      </div>
    </Drawer>
  );
}

function Prices({ prices, canEdit, onChanged }: { prices: Price[]; canEdit: boolean; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const today = new Date().toISOString().slice(0, 10);
  const blank = { kind: '', label: '', chargeCents: 0, costCents: 0, supplierName: '', fromDate: today };
  const [v, setV] = useState<typeof blank | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const save = async () => {
    try {
      await api('/api/usage/prices', { body: v });
      toast('Price saved');
      setV(null);
      setFields({});
      await onChanged();
    } catch (err) {
      if (err instanceof ApiError) setFields({ ...err.fields, _: err.message });
    }
  };
  const remove = async (p: Price) => {
    if (!window.confirm(`Take away the price for ${p.label} from ${formatDate(p.fromDate)}? Invoices already made don’t change.`)) return;
    try {
      await api(`/api/usage/prices/${p.id}`, { method: 'DELETE' });
      await onChanged();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      toast(err instanceof ApiError ? err.message : UNEXPECTED, 'error');
    }
  };
  return (
    <div className="stack">
      <div className="spread">
        <h3>Prices</h3>
        {canEdit && !v && (
          <button className="btn small" onClick={() => setV(blank)}>
            <Icon name="plus" size={16} /> Add a price
          </button>
        )}
      </div>
      {prices.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>What the service sends</th>
                <th>On the invoice</th>
                <th>From</th>
                <th className="num">Each, to the client</th>
                <th className="num">Each, from the supplier</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {prices.map((p) => (
                <tr key={p.id}>
                  <td>
                    <code>{p.kind}</code>
                    {p.supplierName && <div className="xs muted">Supplier calls it {p.supplierName}</div>}
                  </td>
                  <td>{p.label}</td>
                  <td className="nowrap">{formatDate(p.fromDate)}</td>
                  <td className="num">{formatZar(p.chargeCents)}</td>
                  <td className="num">{formatZar(p.costCents)}</td>
                  {canEdit && (
                    <td>
                      <button className="link-button xs" onClick={() => setV({ ...p })}>
                        Change
                      </button>{' '}
                      <button className="link-button xs" onClick={() => void remove(p)}>
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small muted">No prices yet: a month comes in as a draft invoice, leaving out any kind of usage that has no price.</p>
      )}
      {v && (
        <div className="stack" style={{ borderTop: '1px solid var(--rule, #ddd)', paddingTop: 10 }}>
          {fields._ && <div className="banner warn small">{fields._}</div>}
          <div className="form-grid">
            <Field label="What the service sends" hint="Its name for it: claim, membership_check…" error={fields.kind}>
              {(p) => <input {...p} className="input" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value.trim().toLowerCase() })} />}
            </Field>
            <Field label="On the invoice" hint="“Claims sent”, say" error={fields.label}>
              {(p) => <input {...p} className="input" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />}
            </Field>
            <Field label="From" hint="It applies to months ending on or after this day" error={fields.fromDate}>
              {(p) => <input {...p} className="input" type="date" value={v.fromDate} onChange={(e) => setV({ ...v, fromDate: e.target.value })} />}
            </Field>
            <Field label="Each, to the client, before VAT" error={fields.chargeCents}>
              {(p) => <MoneyInput {...p} value={v.chargeCents} onChange={(c) => setV({ ...v, chargeCents: c ?? 0 })} />}
            </Field>
            <Field label="Each, from the supplier" hint="What your supplier charges you for one: for checking their invoice, and for the cost of usage to a year end" error={fields.costCents}>
              {(p) => <MoneyInput {...p} value={v.costCents} onChange={(c) => setV({ ...v, costCents: c ?? 0 })} />}
            </Field>
            <Field label="What the supplier calls it" hint="If their invoice uses another name" error={fields.supplierName}>
              {(p) => <input {...p} className="input" value={v.supplierName} onChange={(e) => setV({ ...v, supplierName: e.target.value })} />}
            </Field>
          </div>
          <div className="row">
            <button className="btn small primary" onClick={() => void save()}>
              Save the price
            </button>
            <button className="btn small quiet" onClick={() => (setV(null), setFields({}))}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SupplierCheck({ onClose }: { onClose: () => void }) {
  const lastMonth = (() => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return d.toISOString().slice(0, 7);
  })();
  const [month, setMonth] = useState(lastMonth);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ rows: UsageComparison[]; skipped: number; months: number } | null>(null);
  const run = async () => {
    if (!file) return;
    setError('');
    try {
      setResult(await api('/api/usage/check', { body: { month, csv: await file.text() } }));
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      setError(err instanceof ApiError ? err.message : UNEXPECTED);
    }
  };
  const off = result?.rows.filter((r) => !r.ok).length ?? 0;
  return (
    <Drawer title="Check a supplier’s invoice" sub="Their counts against what came in. Nothing changes" onClose={onClose} wide>
      <div className="stack">
        <p className="small">
          Save the supplier’s breakdown as CSV with a header row: a column for the client (reference or account), one for what was used (type) and one for how many
          (count); an amount column is shown if there is one.
        </p>
        {error && <div className="banner warn small">{error}</div>}
        <div className="form-grid">
          <Field label="Month">{(p) => <input {...p} className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />}</Field>
          <Field label="The supplier’s file (CSV)">{(p) => <input {...p} className="input" type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}</Field>
        </div>
        <div>
          <button className="btn primary" disabled={!file} onClick={() => void run()}>
            Check
          </button>
        </div>
        {result && (
          <>
            <div className={`banner small ${off ? 'warn' : 'ok'}`}>
              {off ? `${off} line${off === 1 ? ' doesn’t' : 's don’t'} agree` : 'Every count agrees'} ({result.months} client{result.months === 1 ? '' : 's'} sent this month
              {result.skipped ? `; ${result.skipped} row${result.skipped === 1 ? '' : 's'} of the file couldn’t be read` : ''}).
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Client</th>
                    <th>What</th>
                    <th className="num">Came in</th>
                    <th className="num">Supplier billed</th>
                    <th className="num">At the supplier’s price, for their count</th>
                    <th className="num">Supplier’s amount</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r, i) => (
                    <tr key={i} style={r.ok ? undefined : { fontWeight: 600 }}>
                      <td>
                        {r.clientName ?? <span className="muted">Not a source here</span>}
                        <div className="xs muted">{r.reference}</div>
                      </td>
                      <td>{r.kind ?? <span className="muted">{r.supplierName} (no price says what it is)</span>}</td>
                      <td className="num">{r.ours ?? '–'}</td>
                      <td className="num">{r.theirs ?? '–'}</td>
                      <td className="num">{r.expectedCents !== null ? formatZar(r.expectedCents) : '–'}</td>
                      <td className="num">{r.billedCents !== null ? formatZar(r.billedCents) : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
