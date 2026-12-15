/**
 * Payroll: employees, monthly pay runs (PAYE, UIF, SDL worked out on SARS's tables), payslips,
 * what SARS is owed and paying it; and, for a company, dividends to its shareholders.
 */
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AGE_BAND_LABELS, formatDate, formatZar, idNumberProblem, latePayNote, taxNumberProblem, todayIso, type AgeBand, entity, paysOutProfit, bceaAnnualDays, formatDays, formatDaysExact } from '@shap/shared';
import { LeaveTab } from './Leave';
import { FileButton } from '../components/Files';
import { PageHead } from '../components/Shell';
import { Drawer, Empty, ErrorBox, Field, Icon, Loading, Money, MoneyInput, Tabs, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useAuthed } from '../lib/session';
import { UNEXPECTED } from '../lib/words';
import { EstimateNote } from '../components/EstimateNote';

type Tab = 'runs' | 'people' | 'leave' | 'sars' | 'dividends';

interface Employee {
  id: string;
  name: string;
  idNumber: string;
  taxNumber: string;
  isDirector: boolean;
  salaryCents: number;
  ageBand: AgeBand;
  medicalMembers: number;
  uif: boolean;
  startDate: string;
  endDate: string | null;
  bankDetails: string;
  active: boolean;
  leaveDaysPerWeek: number | string;
  annualLeaveDays: number | string | null;
  familyLeaveDays: number | string;
  leaveFrom: string | null;
  leaveOpeningAnnual: number | string;
  leaveOpeningSick: number | string;
  leaveOpeningFamily: number | string;
  leaveOpeningGiven?: boolean;
  taxDetails?: Partial<TaxDetails>;
}

interface SarsAddressForm {
  unit: string;
  complex: string;
  streetNo: string;
  street: string;
  suburb: string;
  city: string;
  postalCode: string;
  country: string;
}
const NO_ADDRESS: SarsAddressForm = { unit: '', complex: '', streetNo: '', street: '', suburb: '', city: '', postalCode: '', country: 'ZA' };

/** An employee's details for their tax certificate in the e@syFile file (packages/shared schemas.ts). */
interface TaxDetails {
  surname: string;
  firstNames: string;
  passportCountry: string;
  birthDate: string | null;
  cell: string;
  email: string;
  residential: SarsAddressForm;
  bankType: number | null;
  bankNumber: string;
  bankBranch: string;
  bankName: string;
  bankHolder: string;
  bankRelationship: number | null;
}

/** SARS's account types for the certificate (code 3240). */
const BANK_TYPES: [number, string][] = [
  [1, 'Current or cheque account'],
  [2, 'Savings account'],
  [3, 'Transmission account'],
  [4, 'Bond account'],
  [5, 'Credit card account'],
  [6, 'Subscription share account'],
  [7, 'A foreign bank account'],
  [0, 'Not paid into a bank account (cash or cheque)'],
];

/** A street address in the pieces SARS's file takes. */
function AddressFields({ value: a, onChange, what }: { value: SarsAddressForm; onChange: (a: SarsAddressForm) => void; what: string }) {
  const set = (k: keyof SarsAddressForm, v: string) => onChange({ ...a, [k]: v });
  return (
    <div className="form-grid">
      <Field label="Unit number (if any)">{(p) => <input {...p} className="input" maxLength={8} value={a.unit} onChange={(x) => set('unit', x.target.value)} />}</Field>
      <Field label="Complex (if any)">{(p) => <input {...p} className="input" maxLength={26} value={a.complex} onChange={(x) => set('complex', x.target.value)} />}</Field>
      <Field label="Street number">{(p) => <input {...p} className="input" maxLength={8} value={a.streetNo} onChange={(x) => set('streetNo', x.target.value)} />}</Field>
      <Field label={`${what} street (or farm name)`}>{(p) => <input {...p} className="input" maxLength={26} value={a.street} onChange={(x) => set('street', x.target.value)} />}</Field>
      <Field label="Suburb or district">{(p) => <input {...p} className="input" maxLength={33} value={a.suburb} onChange={(x) => set('suburb', x.target.value)} />}</Field>
      <Field label="City or town">{(p) => <input {...p} className="input" maxLength={21} value={a.city} onChange={(x) => set('city', x.target.value)} />}</Field>
      <Field label="Postal code">{(p) => <input {...p} className="input" inputMode="numeric" maxLength={10} value={a.postalCode} onChange={(x) => set('postalCode', x.target.value)} />}</Field>
    </div>
  );
}

interface RunRow {
  id: string;
  period: string;
  payDate: string;
  status: 'draft' | 'final';
  grossCents: number;
  payeCents: number;
  uifCents: number;
  sdlCents: number;
  netCents: number;
  people: number;
}
interface Line {
  employeeId: string;
  name: string;
  isDirector: boolean;
  salaryCents: number;
  overtimeCents: number;
  commissionCents: number;
  extraCents: number;
  grossCents: number;
  payeCents: number;
  uifEmployeeCents: number;
  uifEmployerCents: number;
  sdlCents: number;
  netCents: number;
  note: string;
  endDate: string | null;
  unpaidLeaveDays: number | string;
  unpaidLeaveCents: number | string;
  leavePaidOutDays: number | string;
  leavePaidOutGiven: number | string | null;
  leavePaidOutCents: number | string;
}

const monthName = (period: string) => new Date(`${period}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const thisPeriod = () => todayIso().slice(0, 7);

export default function PayrollPage() {
  const { settings, has, words } = useAuthed();
  const [params, setParams] = useSearchParams();
  const dividends = paysOutProfit(settings.businessType) && has('dividends');
  const payroll = has('payroll');
  const fallback: Tab = payroll ? 'runs' : 'dividends';
  const tab = (params.get('tab') as Tab) || fallback;
  const tabs = [
    ...(payroll
      ? [
          { value: 'runs' as Tab, label: 'Pay runs' },
          { value: 'people' as Tab, label: 'Employees' },
          { value: 'leave' as Tab, label: 'Leave' },
        ]
      : []),
    { value: 'sars' as Tab, label: 'SARS' },
    ...(dividends ? [{ value: 'dividends' as Tab, label: words.Payouts }] : []),
  ];
  return (
    <div className="stack-lg">
      <PageHead title={payroll ? 'Payroll' : words.Payouts} sub={payroll ? 'Salaries with PAYE, UIF and SDL worked out for you, and payslips to send.' : undefined} />
      <Tabs<Tab> value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} tabs={tabs} />
      {tab === 'runs' && payroll && <Runs />}
      {tab === 'people' && payroll && <Employees />}
      {tab === 'leave' && payroll && <LeaveTab />}
      {tab === 'sars' && <Sars />}
      {tab === 'dividends' && dividends && <Dividends />}
    </div>
  );
}

/* ---------------------------------------------------------------- pay runs */
function Runs() {
  const { ref } = useAuthed();
  const toast = useToast();
  const { data, error, reload } = useApi<RunRow[]>('/api/pay-runs');
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bank = ref.sources.find((s) => s.kind === 'bank' && s.active) ?? ref.sources[0];
  const next = (() => {
    const have = new Set((data ?? []).map((r) => r.period));
    let p = thisPeriod();
    while (have.has(p)) {
      const [y, m] = p.split('-').map(Number) as [number, number];
      p = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    return p;
  })();
  const start = async () => {
    setBusy(true);
    try {
      const [y, m] = next.split('-').map(Number) as [number, number];
      const payDate = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const r = await api<{ id: string }>('/api/pay-runs', { body: { period: next, payDate, sourceId: bank?.id } });
      await reload();
      setOpen(r.id);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Couldn’t start the pay run', 'error');
    } finally {
      setBusy(false);
    }
  };
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="stack">
      <div className="row">
        <button className="btn primary" onClick={() => void start()} disabled={busy}>
          <Icon name="plus" size={18} />
          Pay {monthName(next)}
        </button>
      </div>
      {data.length ? (
        <section className="panel">
          <ul className="list">
            {data.map((r) => (
              <li key={r.id}>
                <button className="list-row" onClick={() => setOpen(r.id)}>
                  <span className="grow">
                    <strong>{monthName(r.period)}</strong> {r.status === 'draft' && <span className="chip d-draft">draft</span>}
                    <div className="xs muted">
                      {r.people} paid on {formatDate(r.payDate)} · PAYE {formatZar(r.payeCents)} · UIF {formatZar(r.uifCents)}
                    </div>
                  </span>
                  <Money cents={r.netCents} />
                  <Icon name="chevronRight" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Empty title="No pay runs yet">Add your employees, then pay the month. Shap works out PAYE, UIF and SDL on SARS’s tables and makes the payslips.</Empty>
      )}
      {open && <RunDrawer id={open} onClose={() => (setOpen(null), void reload())} />}
    </div>
  );
}

function RunDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { ref } = useAuthed();
  const toast = useToast();
  const { data, error, reload } = useApi<{ run: { id: string; period: string; payDate: string; status: string; sourceId: string }; lines: Line[] }>(`/api/pay-runs/${id}`);
  const [edit, setEdit] = useState<Line | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      await reload();
      if (done) toast(done);
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      toast(err instanceof ApiError ? err.message : UNEXPECTED, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (error) return <Drawer title="Pay run" onClose={onClose}><ErrorBox error={error} onRetry={reload} /></Drawer>;
  if (!data) return <Drawer title="Pay run" onClose={onClose}><Loading /></Drawer>;
  const { run, lines } = data;
  const draft = run.status === 'draft';
  const total = (k: keyof Line) => lines.reduce((s, l) => s + Number(l[k] ?? 0), 0);
  return (
    <Drawer title={monthName(run.period)} sub={draft ? 'Draft: check it, then finalise' : `Paid ${formatDate(run.payDate)}`} onClose={onClose} wide>
      <div className="stack">
        {draft && (
          <div className="form-grid">
            <Field label="Pay date" hint={latePayNote(run.period, run.payDate) ?? undefined}>
              {(p) => <input {...p} className="input" type="date" value={run.payDate} onChange={(e) => void act(() => api(`/api/pay-runs/${id}`, { method: 'PUT', body: { payDate: e.target.value, sourceId: run.sourceId } }))} />}
            </Field>
            <Field label="Paid from">
              {(p) => (
                <select {...p} className="select" value={run.sourceId} onChange={(e) => void act(() => api(`/api/pay-runs/${id}`, { method: 'PUT', body: { payDate: run.payDate, sourceId: e.target.value } }))}>
                  {ref.sources.filter((s) => s.active && !s.role).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        )}
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Employee</th>
                <th className="num hide-sm">Gross</th>
                <th className="num">PAYE</th>
                <th className="num hide-sm">UIF</th>
                <th className="num">Net</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.employeeId}>
                  <td>
                    {draft ? (
                      <button className="link-btn" onClick={() => setEdit(l)}>
                        {l.name}
                      </button>
                    ) : (
                      l.name
                    )}
                    {l.overtimeCents > 0 && <div className="xs muted">+ {formatZar(l.overtimeCents)} overtime</div>}
                    {l.commissionCents > 0 && <div className="xs muted">+ {formatZar(l.commissionCents)} commission</div>}
                    {l.extraCents > 0 && <div className="xs muted">+ {formatZar(l.extraCents)} {l.note || 'bonus'}</div>}
                    {Number(l.unpaidLeaveCents) > 0 && <div className="xs muted">− {formatZar(Number(l.unpaidLeaveCents))} unpaid leave ({formatDaysExact(Number(l.unpaidLeaveDays))})</div>}
                    {Number(l.leavePaidOutCents) > 0 && <div className="xs muted">+ {formatZar(Number(l.leavePaidOutCents))} annual leave paid out ({formatDaysExact(Number(l.leavePaidOutDays))})</div>}
                  </td>
                  <td className="num hide-sm"><Money cents={l.grossCents} /></td>
                  <td className="num"><Money cents={l.payeCents} /></td>
                  <td className="num hide-sm"><Money cents={l.uifEmployeeCents} /></td>
                  <td className="num strong"><Money cents={l.netCents} /></td>
                  <td>
                    <FileButton className="btn quiet small" path={`/api/pay-runs/${id}/payslip/${l.employeeId}`} title={`Payslip ${l.name}`} aria-label={`Payslip for ${l.name}`}>
                      <Icon name="share" size={14} />
                    </FileButton>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="sub">
                <td>Total</td>
                <td className="num hide-sm"><Money cents={total('grossCents')} /></td>
                <td className="num"><Money cents={total('payeCents')} /></td>
                <td className="num hide-sm"><Money cents={total('uifEmployeeCents')} /></td>
                <td className="num"><Money cents={total('netCents')} /></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="xs muted">
          Also paid by you: UIF {formatZar(total('uifEmployerCents'))}
          {total('sdlCents') ? `, SDL ${formatZar(total('sdlCents'))}` : ''}. By Shap’s figures, {formatZar(total('payeCents') + total('uifEmployeeCents') + total('uifEmployerCents') + total('sdlCents'))} is owed to SARS for this pay run (on the EMP201), by the 7th of next month. Day wages logged under Workers aren’t in it.
        </p>
        {draft ? (
          <div className="row wrap">
            <button className="btn primary" disabled={busy} onClick={() => void act(() => api(`/api/pay-runs/${id}/finalise`, { body: {} }), 'Pay run final: it’s in the books')}>
              <Icon name="check" size={18} />
              Finalise (pays net from {ref.sources.find((s) => s.id === run.sourceId)?.name ?? 'the bank'})
            </button>
            <button className="btn quiet danger" disabled={busy} onClick={() => confirm('Delete this draft pay run?') && void act(() => api(`/api/pay-runs/${id}`, { method: 'DELETE' })).then(onClose)}>
              Delete draft
            </button>
          </div>
        ) : (
          <button className="btn quiet" disabled={busy} onClick={() => confirm('Reopen this pay run? It comes out of the books until you finalise it again.') && void act(() => api(`/api/pay-runs/${id}/reopen`, { body: {} }), 'Reopened')}>
            Reopen to change it
          </button>
        )}
      </div>
      {edit && (
        <LineDrawer
          line={edit}
          period={run.period}
          onClose={() => setEdit(null)}
          onSave={(body) =>
            void act(() => api(`/api/pay-runs/${id}/lines/${edit.employeeId}`, { method: 'PUT', body })).then(() => setEdit(null))
          }
          onRemove={() => void act(() => api(`/api/pay-runs/${id}/lines/${edit.employeeId}`, { method: 'DELETE' })).then(() => setEdit(null))}
        />
      )}
    </Drawer>
  );
}

function LineDrawer({ line, period, onClose, onSave, onRemove }: { line: Line; period: string; onClose: () => void; onSave: (b: { salaryCents: number; overtimeCents: number; commissionCents: number; extraCents: number; note: string; leavePaidOutDays: number | null }) => void; onRemove: () => void }) {
  const [salary, setSalary] = useState<number | null>(line.salaryCents);
  const [overtime, setOvertime] = useState<number | null>(line.overtimeCents || null);
  const [commission, setCommission] = useState<number | null>(line.commissionCents || null);
  const [extra, setExtra] = useState<number | null>(line.extraCents || null);
  const [note, setNote] = useState(line.note);
  // Leaving this month: the annual leave owed on the last day is paid out (BCEA s40), as the leave records have it unless changed here.
  const leaving = Boolean(line.endDate && line.endDate.slice(0, 7) === period);
  const [outDays, setOutDays] = useState<string>(line.leavePaidOutGiven == null ? '' : String(Number(line.leavePaidOutGiven)));
  return (
    <Drawer title={line.name} sub="This month only" onClose={onClose}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), onSave({ salaryCents: salary ?? 0, overtimeCents: overtime ?? 0, commissionCents: commission ?? 0, extraCents: extra ?? 0, note, leavePaidOutDays: leaving && outDays.trim() !== '' ? Number(outDays) : null }))}>
        <Field label="Salary this month" hint="The full month’s salary: less only for a part month. Unpaid leave recorded under Leave comes off by itself">{(p) => <MoneyInput {...p} value={salary} onChange={setSalary} />}</Field>
        {Number(line.unpaidLeaveCents) > 0 && (
          <p className="xs muted">
            Unpaid leave this month: {formatDaysExact(Number(line.unpaidLeaveDays))}, {formatZar(Number(line.unpaidLeaveCents))} off the salary at a day’s pay (BCEA s35: the month’s salary × 3 ÷ 13 ÷ the days they work in a week), from the leave records.
          </p>
        )}
        <Field label="Overtime (optional)" hint="Taxed with the salary, as SARS’s tables do">{(p) => <MoneyInput {...p} value={overtime} onChange={setOvertime} />}</Field>
        <Field label="Commission (optional)" hint="Taxed with the salary; no UIF on commission">{(p) => <MoneyInput {...p} value={commission} onChange={setCommission} />}</Field>
        <Field label="Bonus or other once-off pay (optional)" hint="Taxed as the tax it adds to the year, on top of any earlier bonus">{(p) => <MoneyInput {...p} value={extra} onChange={setExtra} />}</Field>
        {Boolean(extra) && <Field label="What it’s for">{(p) => <input {...p} className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Year-end bonus" />}</Field>}
        {leaving && (
          <Field
            label="Annual leave paid out on leaving (days)"
            hint={`They leave on ${formatDate(line.endDate)}: the leave records have ${formatDaysExact(Number(line.leavePaidOutDays))} owed then (${formatZar(Number(line.leavePaidOutCents))}), taxed as an annual payment. Leave it empty for that; give the days if they differ.`}
          >
            {(p) => <input {...p} className="input" type="number" min={0} step={0.5} value={outDays} onChange={(e) => setOutDays(e.target.value)} placeholder={String(Number(line.leavePaidOutDays))} />}
          </Field>
        )}
        <button className="btn primary big block">Work it out</button>
        <button type="button" className="btn quiet danger" onClick={onRemove}>
          Not paid this month
        </button>
      </form>
    </Drawer>
  );
}

/* ---------------------------------------------------------------- employees */
function Employees() {
  const { data, error, reload } = useApi<Employee[]>('/api/employees');
  const [edit, setEdit] = useState<Employee | 'new' | null>(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="stack">
      <div className="row">
        <button className="btn primary" onClick={() => setEdit('new')}>
          <Icon name="plus" size={18} />
          Add an employee
        </button>
      </div>
      {data.length ? (
        <section className="panel">
          <ul className="list">
            {data.map((e) => (
              <li key={e.id}>
                <button className={`list-row ${e.active ? '' : 'inactive'}`} onClick={() => setEdit(e)}>
                  <span className="grow">
                    <strong>{e.name}</strong> {e.isDirector && <span className="chip">director</span>}
                    <div className="xs muted">
                      Since {formatDate(e.startDate)}
                      {e.endDate ? ` · left ${formatDate(e.endDate)}` : ''}
                      {e.uif ? '' : ' · no UIF'}
                    </div>
                  </span>
                  <Money cents={e.salaryCents} />
                  <Icon name="chevronRight" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Empty title="No employees yet">Add the people on a monthly salary. Day-rate helpers go under Casual workers instead.</Empty>
      )}
      {edit && <EmployeeDrawer employee={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), void reload())} />}
    </div>
  );
}

function EmployeeDrawer({ employee: e, onClose, onSaved }: { employee: Employee | null; onClose: () => void; onSaved: () => void }) {
  const { settings, words } = useAuthed();
  const toast = useToast();
  const [f, setF] = useState({
    name: e?.name ?? '',
    idNumber: e?.idNumber ?? '',
    taxNumber: e?.taxNumber ?? '',
    isDirector: e?.isDirector ?? false,
    salaryCents: e?.salaryCents ?? (null as number | null),
    ageBand: e?.ageBand ?? ('under65' as AgeBand),
    medicalMembers: e?.medicalMembers ?? 0,
    uif: e?.uif ?? true,
    startDate: e?.startDate ?? todayIso(),
    endDate: e?.endDate ?? '',
    bankDetails: e?.bankDetails ?? '',
    active: e?.active ?? true,
    leaveDaysPerWeek: e ? Number(e.leaveDaysPerWeek) : 5,
    annualLeaveDays: e?.annualLeaveDays == null ? '' : String(Number(e.annualLeaveDays)),
    familyLeaveDays: e ? Number(e.familyLeaveDays) : 3,
    leaveFrom: e?.leaveFrom ?? '',
    leaveOpeningAnnual: e ? Number(e.leaveOpeningAnnual) : 0,
    leaveOpeningSick: e ? Number(e.leaveOpeningSick) : 0,
    leaveOpeningFamily: e ? Number(e.leaveOpeningFamily) : 0,
    // A new employee's openings are typed in with them; someone already on file says so.
    leaveOpeningGiven: e ? Boolean(e.leaveOpeningGiven) : true,
  });
  const td = e?.taxDetails ?? {};
  const [t, setT] = useState<TaxDetails>({
    surname: td.surname ?? '',
    firstNames: td.firstNames ?? '',
    passportCountry: td.passportCountry ?? '',
    birthDate: td.birthDate ?? null,
    cell: td.cell ?? '',
    email: td.email ?? '',
    residential: { ...NO_ADDRESS, ...(td.residential ?? {}) },
    bankType: td.bankType ?? null,
    bankNumber: td.bankNumber ?? '',
    bankBranch: td.bankBranch ?? '',
    bankName: td.bankName ?? '',
    bankHolder: td.bankHolder ?? '',
    bankRelationship: td.bankRelationship ?? null,
  });
  const setTax = <K extends keyof TaxDetails>(k: K, v: TaxDetails[K]) => setT((x) => ({ ...x, [k]: v }));
  const saId = /^\d{13}$/.test(f.idNumber.replace(/\s+/g, '')) && !idNumberProblem(f.idNumber);
  const nameParts = f.name.trim().split(/\s+/);
  const [error, setError] = useState('');
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    const taxDetails = { ...t, birthDate: saId ? null : t.birthDate || null, passportCountry: saId ? '' : t.passportCountry, bankNumber: t.bankNumber.replace(/\D/g, ''), bankBranch: t.bankBranch.replace(/\D/g, '') };
    const body = { ...f, salaryCents: f.salaryCents ?? 0, endDate: f.endDate || null, annualLeaveDays: f.annualLeaveDays.trim() === '' ? null : Number(f.annualLeaveDays), leaveFrom: f.leaveFrom || null, taxDetails };
    try {
      if (e) await api(`/api/employees/${e.id}`, { method: 'PUT', body });
      else await api('/api/employees', { body });
      toast('Saved');
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t save');
    }
  };
  return (
    <Drawer title={e ? e.name : 'New employee'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <Field label="Name">{(p) => <input {...p} className="input" value={f.name} onChange={(x) => set('name', x.target.value)} required />}</Field>
        <Field label="Monthly salary (before tax)">{(p) => <MoneyInput {...p} value={f.salaryCents} onChange={(c) => set('salaryCents', c)} />}</Field>
        <div className="form-grid">
          <Field label="Started">{(p) => <input {...p} className="input" type="date" value={f.startDate} onChange={(x) => set('startDate', x.target.value)} required />}</Field>
          <Field label="Left (if they have)">{(p) => <input {...p} className="input" type="date" value={f.endDate} onChange={(x) => set('endDate', x.target.value)} />}</Field>
          <Field label="ID number" hint="13 digits (or a passport number): for their IRP5" error={idNumberProblem(f.idNumber) ?? undefined}>
            {(p) => <input {...p} className="input" inputMode="numeric" value={f.idNumber} onChange={(x) => set('idNumber', x.target.value)} />}
          </Field>
          <Field label="Income tax number" hint="10 digits: SARS rejects an EMP501 without it" error={taxNumberProblem(f.taxNumber) ?? undefined}>
            {(p) => <input {...p} className="input" inputMode="numeric" value={f.taxNumber} onChange={(x) => set('taxNumber', x.target.value)} />}
          </Field>
          <Field label="Age at the end of February" hint="Older employees get bigger rebates">
            {(p) => (
              <select {...p} className="select" value={f.ageBand} onChange={(x) => set('ageBand', x.target.value as AgeBand)}>
                {(Object.keys(AGE_BAND_LABELS) as AgeBand[]).map((a) => (
                  <option key={a} value={a}>
                    {AGE_BAND_LABELS[a]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="People on their medical aid" hint="Only if it’s paid through payroll; 0 if not">
            {(p) => <input {...p} className="input" type="number" min={0} max={20} value={f.medicalMembers} onChange={(x) => set('medicalMembers', Number(x.target.value))} />}
          </Field>
        </div>
        {entity(settings.businessType).payout !== 'drawings' && (
          <label className="check">
            <input type="checkbox" checked={f.isDirector} onChange={(x) => set('isDirector', x.target.checked)} />
            <span>
              {words.director}
              <div className="xs muted">Their pay goes to {words.directorAccount} in the books.</div>
            </span>
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={f.uif} onChange={(x) => set('uif', x.target.checked)} />
          <span>
            UIF applies
            <div className="xs muted">Untick for someone working under 24 hours a month, or a non-executive director. Ask your accountant if unsure.</div>
          </span>
        </label>
        <h3>Leave</h3>
        <div className="form-grid">
          <Field label="Days they work in a usual week" hint="For a day’s pay and the leave a week gives">
            {(p) => <input {...p} className="input" type="number" min={0.5} max={7} step={0.5} value={f.leaveDaysPerWeek} onChange={(x) => set('leaveDaysPerWeek', Number(x.target.value))} />}
          </Field>
          <Field label="Annual leave a year (working days)" hint={`At least the BCEA’s three weeks: ${bceaAnnualDays(f.leaveDaysPerWeek || 5)}. More if their contract gives more`}>
            {(p) => <input {...p} className="input" type="number" min={0} step={0.5} value={f.annualLeaveDays} placeholder={String(bceaAnnualDays(f.leaveDaysPerWeek || 5))} onChange={(x) => set('annualLeaveDays', x.target.value)} />}
          </Field>
          <Field label="Family responsibility leave a year (days)" hint="Three in the BCEA; a sectoral determination or the contract may give more">
            {(p) => <input {...p} className="input" type="number" min={0} max={30} step={0.5} value={f.familyLeaveDays} onChange={(x) => set('familyLeaveDays', Number(x.target.value))} />}
          </Field>
          <Field label="Leave records start (if after they started)" hint="When you start keeping their leave in Shap">
            {(p) => <input {...p} className="input" type="date" value={f.leaveFrom} onChange={(x) => setF((v) => ({ ...v, leaveFrom: x.target.value, leaveOpeningGiven: e ? false : v.leaveOpeningGiven }))} />}
          </Field>
        </div>
        {f.leaveFrom && f.leaveFrom > f.startDate && (
          <div className="form-grid">
            <Field label={`Annual leave owed on ${formatDate(f.leaveFrom)} (days)`}>
              {(p) => <input {...p} className="input" type="number" step={0.5} value={f.leaveOpeningAnnual} onChange={(x) => setF((v) => ({ ...v, leaveOpeningAnnual: Number(x.target.value), leaveOpeningGiven: true }))} />}
            </Field>
            <Field label="Paid sick days already taken in that sick leave cycle" hint="Their 36-month cycle from the day they started">
              {(p) => <input {...p} className="input" type="number" min={0} step={0.5} value={f.leaveOpeningSick} onChange={(x) => setF((v) => ({ ...v, leaveOpeningSick: Number(x.target.value), leaveOpeningGiven: true }))} />}
            </Field>
            <Field label="Family responsibility days already taken that year" hint="Their leave year runs from the day they started">
              {(p) => <input {...p} className="input" type="number" min={0} step={0.5} value={f.leaveOpeningFamily} onChange={(x) => setF((v) => ({ ...v, leaveOpeningFamily: Number(x.target.value), leaveOpeningGiven: true }))} />}
            </Field>
          </div>
        )}
        {f.leaveFrom && f.leaveFrom > f.startDate && (
          <label className="check">
            <input type="checkbox" checked={Boolean(f.leaveOpeningGiven)} onChange={(x) => set('leaveOpeningGiven', x.target.checked)} />
            <span>
              These are what they were owed and had taken on {formatDate(f.leaveFrom, 'long')}
              <div className="xs muted">Tick it, even if it was nothing: until then, Leave keeps asking, and their balances, payslips and leave paid out on leaving may be short.</div>
            </span>
          </label>
        )}
        <Field label="Their bank details (optional)">{(p) => <textarea {...p} className="textarea" rows={2} value={f.bankDetails} onChange={(x) => set('bankDetails', x.target.value)} />}</Field>
        <details className="stack">
          <summary>
            <strong>For their tax certificate</strong>
            <div className="xs muted">What SARS’s e@syFile file needs for their IRP5 or IT3(a) (Payroll → SARS). Optional until you make that file.</div>
          </summary>
          <div className="form-grid">
            <Field label="Surname">{(p) => <input {...p} className="input" maxLength={120} value={t.surname} placeholder={nameParts.length > 1 ? nameParts[nameParts.length - 1] : ''} onChange={(x) => setTax('surname', x.target.value)} />}</Field>
            <Field label="First names (all of them)">{(p) => <input {...p} className="input" maxLength={90} value={t.firstNames} placeholder={nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : ''} onChange={(x) => setTax('firstNames', x.target.value)} />}</Field>
            {!saId && (
              <>
                <Field label="Country that issued their passport" hint="Three letters, like ZWE or MOZ">
                  {(p) => <input {...p} className="input" maxLength={3} value={t.passportCountry} onChange={(x) => setTax('passportCountry', x.target.value.toUpperCase())} />}
                </Field>
                <Field label="Date of birth" hint="A South African ID number has it already">
                  {(p) => <input {...p} className="input" type="date" value={t.birthDate ?? ''} onChange={(x) => setTax('birthDate', x.target.value || null)} />}
                </Field>
              </>
            )}
            <Field label="Their cellphone (optional)">{(p) => <input {...p} className="input" inputMode="tel" maxLength={20} value={t.cell} onChange={(x) => setTax('cell', x.target.value)} />}</Field>
            <Field label="Their email (optional)">{(p) => <input {...p} className="input" type="email" maxLength={70} value={t.email} onChange={(x) => setTax('email', x.target.value)} />}</Field>
          </div>
          <strong className="small">Where they live</strong>
          <AddressFields value={t.residential} onChange={(a) => setTax('residential', a)} what="Their" />
          <strong className="small">How they’re paid</strong>
          <div className="form-grid">
            <Field label="Account type">
              {(p) => (
                <select {...p} className="select" value={t.bankType ?? ''} onChange={(x) => setTax('bankType', x.target.value === '' ? null : Number(x.target.value))}>
                  <option value="">Choose…</option>
                  {BANK_TYPES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {t.bankType != null && t.bankType !== 0 && t.bankType !== 7 && (
              <>
                <Field label="Account number">{(p) => <input {...p} className="input" inputMode="numeric" maxLength={20} value={t.bankNumber} onChange={(x) => setTax('bankNumber', x.target.value)} />}</Field>
                <Field label="Branch code" hint="Six digits">{(p) => <input {...p} className="input" inputMode="numeric" maxLength={7} value={t.bankBranch} onChange={(x) => setTax('bankBranch', x.target.value)} />}</Field>
                <Field label="Bank">{(p) => <input {...p} className="input" maxLength={50} value={t.bankName} onChange={(x) => setTax('bankName', x.target.value)} />}</Field>
                <Field label="Account holder’s name">{(p) => <input {...p} className="input" maxLength={49} value={t.bankHolder} onChange={(x) => setTax('bankHolder', x.target.value)} />}</Field>
                <Field label="Whose account">
                  {(p) => (
                    <select {...p} className="select" value={t.bankRelationship ?? ''} onChange={(x) => setTax('bankRelationship', x.target.value === '' ? null : Number(x.target.value))}>
                      <option value="">Choose…</option>
                      <option value={1}>Their own</option>
                      <option value={2}>Joint</option>
                      <option value={3}>Someone else’s</option>
                    </select>
                  )}
                </Field>
              </>
            )}
          </div>
        </details>
        {e && (
          <label className="check">
            <input type="checkbox" checked={f.active} onChange={(x) => set('active', x.target.checked)} />
            Still employed
          </label>
        )}
        {error && <div className="banner alert small">{error}</div>}
        <button className="btn primary big block">Save</button>
      </form>
    </Drawer>
  );
}

/* ---------------------------------------------------------------- SARS */
interface SarsData {
  emp201: { period: string; payeCents: number; uifCents: number; sdlCents: number; totalCents: number; paidCents: number; dueOn: string; dayWagesCents?: number }[];
  dividendsTax: { period: string; dwtCents: number; paidCents: number; dueOn: string }[];
}
function Sars() {
  const { ref, has } = useAuthed();
  const toast = useToast();
  const { data, error, reload } = useApi<SarsData>('/api/payroll/sars');
  const [pay, setPay] = useState<{ kind: 'emp201' | 'dwt'; period: string; owing: number } | null>(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const today = todayIso();
  const row = (kind: 'emp201' | 'dwt', period: string, label: string, total: number, paid: number, dueOn: string, dayWages = 0) => {
    const owing = total - paid;
    return (
      <li key={`${kind}-${period}`} className="list-row">
        <span className="grow">
          <strong>{label}</strong>
          <div className={`xs ${owing > 0 && dueOn < today ? 'warn-text' : 'muted'}`}>
            {owing > 0 ? `${formatZar(owing)} due by ${formatDate(dueOn)}${dueOn < today ? ' (late)' : ''}` : `Paid ${formatZar(paid)}`}
          </div>
          {dayWages > 0 && <div className="xs muted">Payroll only: day wages logged under Workers this month ({formatZar(dayWages)}) aren’t in it. PAYE and UIF (and SDL, if you pay it) may be due on them too: a reminder, not advice, so check with your accountant.</div>}
        </span>
        {owing > 0 && (
          <button className="btn small" onClick={() => setPay({ kind, period, owing })}>
            Paid SARS
          </button>
        )}
      </li>
    );
  };
  const empty = !data.emp201.length && !data.dividendsTax.length;
  return (
    <div className="stack">
      {empty ? (
        <Empty title="Nothing owed to SARS yet">After a pay run is final, its PAYE, UIF and SDL show here with the EMP201 due date.</Empty>
      ) : (
        <section className="panel">
          <ul className="list">
            {data.emp201.map((r) => row('emp201', r.period, `${monthName(r.period)}: PAYE ${formatZar(r.payeCents)}, UIF ${formatZar(r.uifCents)}${r.sdlCents ? `, SDL ${formatZar(r.sdlCents)}` : ''}`, r.totalCents, r.paidCents, r.dueOn, r.dayWagesCents))}
            {data.dividendsTax.map((r) => row('dwt', r.period, `Dividends tax, ${monthName(r.period)}`, r.dwtCents, r.paidCents, r.dueOn))}
          </ul>
        </section>
      )}
      <p className="xs muted">
        Declare and pay on SARS eFiling: the EMP201 each month (by the 7th), and the dividends tax return (DTR01/02) by the end of the month after a dividend. Then tap Paid SARS so the books match.
      </p>
      <EstimateNote />
      {has('payroll') && <Emp501 />}
      {pay && (
        <SarsPayDrawer
          pay={pay}
          sources={ref.sources.filter((s) => s.active && !s.role)}
          onClose={() => setPay(null)}
          onSaved={() => (setPay(null), void reload(), toast('Recorded'))}
        />
      )}
    </div>
  );
}

/** A payment to SARS: an EMP201, dividends tax, or provisional tax (IRP6, for the year ending in `period`). */
export function SarsPayDrawer({ pay, sources, onClose, onSaved }: { pay: { kind: 'emp201' | 'dwt' | 'irp6'; period: string; owing: number }; sources: { id: string; name: string; kind: string }[]; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState<number | null>(pay.owing);
  const [date, setDate] = useState(todayIso());
  const [sourceId, setSourceId] = useState(sources.find((s) => s.kind === 'bank')?.id ?? sources[0]?.id ?? '');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/sars-payments', { body: { kind: pay.kind, period: pay.period, date, amountCents: amount ?? 0, sourceId, reference } });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t save');
    }
  };
  return (
    <Drawer title={pay.kind === 'emp201' ? `EMP201 ${monthName(pay.period)}` : pay.kind === 'irp6' ? `Provisional tax (IRP6), the year to ${monthName(pay.period)}` : `Dividends tax ${monthName(pay.period)}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <Field label="Amount paid">{(p) => <MoneyInput {...p} value={amount} onChange={setAmount} />}</Field>
        <Field label="Date paid">{(p) => <input {...p} className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Paid from">
          {(p) => (
            <select {...p} className="select" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="SARS payment reference (optional)">{(p) => <input {...p} className="input" value={reference} onChange={(e) => setReference(e.target.value)} />}</Field>
        {error && <div className="banner alert small">{error}</div>}
        <button className="btn primary big block">Save</button>
      </form>
    </Drawer>
  );
}

/* ---------------------------------------------------------------- dividends */
interface Dividend {
  id: string;
  declaredOn: string;
  paidOn: string | null;
  shareholder: string;
  grossCents: number;
  dwtCents: number;
  netCents: number;
  exempt: boolean;
  sourceName: string | null;
}
function Dividends() {
  const { ref, settings, words } = useAuthed();
  const w = words;
  const kind = entity(settings.businessType);
  const toast = useToast();
  const { data, error, reload } = useApi<{ dividends: Dividend[]; availableCents: number }>('/api/dividends');
  const [open, setOpen] = useState(false);
  const [paying, setPaying] = useState<Dividend | null>(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="stack">
      <section className="panel panel-pad stack">
        <p className="small">
          Profits available to pay out: <strong>{formatZar(data.availableCents)}</strong>
          <span className="xs muted"> (all profit in the books, less {w.payout}s already made)</span>
        </p>
        <p className="xs muted">
          {kind.key === 'trust'
            ? 'Distributions follow the trust deed: the trustees decide them in writing. There’s no dividends tax. This year’s income given to a beneficiary living in South Africa is taxed in their hands, and the tax estimate takes it off the trust’s taxable income; given to someone abroad, the trust pays the tax.'
            : kind.key === 'cc'
              ? 'The members must be satisfied the CC stays solvent and can pay its debts after the distribution (Close Corporations Act, section 51). 20% dividends tax is withheld and paid to SARS; the member gets the rest.'
              : 'The directors must be satisfied the company stays solvent and can pay its debts after the dividend (Companies Act, section 46). 20% dividends tax is withheld and paid to SARS; the shareholder gets the rest.'}
        </p>
        <div>
          <button className="btn primary" onClick={() => setOpen(true)}>
            <Icon name="plus" size={18} />
            {kind.key === 'trust' ? 'Make a distribution' : `Declare a ${w.payout}`}
          </button>
        </div>
      </section>
      {data.dividends.length > 0 && (
        <section className="panel">
          <ul className="list">
            {data.dividends.map((d) => (
              <li key={d.id} className="list-row">
                <span className="grow">
                  <strong>{d.shareholder}</strong> · {formatZar(d.grossCents)}
                  <div className="xs muted">
                    Declared {formatDate(d.declaredOn)} ·{' '}
                    {d.paidOn ? `paid ${formatDate(d.paidOn)}${w.dividendsTax ? `: ${formatZar(d.netCents)} after ${d.exempt ? 'no' : formatZar(d.dwtCents)} dividends tax` : ''}` : 'not paid yet'}
                  </div>
                </span>
                {!d.paidOn && (
                  <button className="btn small" onClick={() => setPaying(d)}>
                    Paid
                  </button>
                )}
                <button
                  className="btn quiet small"
                  aria-label={`Delete ${w.payout}`}
                  onClick={() => confirm(`Delete this ${w.payout}? It comes out of the books.`) && void api(`/api/dividends/${d.id}`, { method: 'DELETE' }).then(reload).catch((e: Error) => toast(e.message, 'error'))}
                >
                  <Icon name="trash" size={14} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {open && <DividendDrawer available={data.availableCents} defaultName={settings.companyName ? 'You' : ''} onClose={() => setOpen(false)} onSaved={() => (setOpen(false), void reload(), toast(`${w.Payouts.slice(0, -1)} in the books`))} />}
      {paying && (
        <PayDividendDrawer
          d={paying}
          sources={ref.sources.filter((s) => s.active && !s.role)}
          onClose={() => setPaying(null)}
          onSaved={() => (setPaying(null), void reload())}
        />
      )}
    </div>
  );
}

function DividendDrawer({ available, defaultName, onClose, onSaved }: { available: number; defaultName: string; onClose: () => void; onSaved: () => void }) {
  const { ref, words: w } = useAuthed();
  const sources = ref.sources.filter((s) => s.active && !s.role);
  const [f, setF] = useState({ declaredOn: todayIso(), paidNow: true, shareholder: defaultName, grossCents: null as number | null, exempt: false, conduit: true, sourceId: sources.find((s) => s.kind === 'bank')?.id ?? sources[0]?.id ?? '', note: '' });
  const [error, setError] = useState('');
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const tax = f.exempt || !w.dividendsTax ? 0 : Math.round((f.grossCents ?? 0) * 0.2);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/dividends', {
        body: { declaredOn: f.declaredOn, paidOn: f.paidNow ? f.declaredOn : null, shareholder: f.shareholder, grossCents: f.grossCents ?? 0, exempt: f.exempt, conduit: f.conduit, sourceId: f.paidNow ? f.sourceId : null, note: f.note },
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t save');
    }
  };
  return (
    <Drawer title={w.payout === 'dividend' ? 'Declare a dividend' : 'A distribution'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <Field label={`Paid to (${w.to})`}>{(p) => <input {...p} className="input" value={f.shareholder} onChange={(e) => set('shareholder', e.target.value)} required />}</Field>
        <Field label={w.dividendsTax ? `${w.Payouts.slice(0, -1)} (before tax)` : 'Amount'}>{(p) => <MoneyInput {...p} value={f.grossCents} onChange={(c) => set('grossCents', c)} />}</Field>
        {(f.grossCents ?? 0) > available && <div className="banner alert small">That’s more than the profits available ({formatZar(available)}). Check with your accountant first.</div>}
        <Field label="Declared on">{(p) => <input {...p} className="input" type="date" value={f.declaredOn} onChange={(e) => set('declaredOn', e.target.value)} />}</Field>
        {!w.dividendsTax && (
          <label className="check">
            <input type="checkbox" checked={f.conduit} onChange={(e) => set('conduit', e.target.checked)} />
            <span>
              This year’s income, to a beneficiary who lives in South Africa
              <div className="xs muted">Then it’s taxed in their hands and comes off the trust’s taxable income. Untick it for a beneficiary living abroad, or a distribution out of capital or earlier years’ income: the trust pays the tax on those.</div>
            </span>
          </label>
        )}
        {w.dividendsTax && (
          <label className="check">
            <input type="checkbox" checked={f.exempt} onChange={(e) => set('exempt', e.target.checked)} />
            <span>
              The {w.to} is a South African company
              <div className="xs muted">Then there’s no dividends tax (they must give you the exemption declaration).</div>
            </span>
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={f.paidNow} onChange={(e) => set('paidNow', e.target.checked)} />
          Paid the same day
        </label>
        {f.paidNow && (
          <Field label="Paid from">
            {(p) => (
              <select {...p} className="select" value={f.sourceId} onChange={(e) => set('sourceId', e.target.value)}>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {(f.grossCents ?? 0) > 0 && w.dividendsTax && (
          <p className="small">
            Dividends tax {formatZar(tax)} (to SARS) · the {w.to} gets <strong>{formatZar((f.grossCents ?? 0) - tax)}</strong>
          </p>
        )}
        {error && <div className="banner alert small">{error}</div>}
        <button className="btn primary big block">Declare</button>
      </form>
    </Drawer>
  );
}

function PayDividendDrawer({ d, sources, onClose, onSaved }: { d: Dividend; sources: { id: string; name: string; kind: string }[]; onClose: () => void; onSaved: () => void }) {
  const [paidOn, setPaidOn] = useState(todayIso());
  const [sourceId, setSourceId] = useState(sources.find((s) => s.kind === 'bank')?.id ?? sources[0]?.id ?? '');
  const [error, setError] = useState('');
  return (
    <Drawer title={`Pay ${d.shareholder}`} sub={d.dwtCents ? `${formatZar(d.netCents)} after dividends tax` : formatZar(d.netCents)} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          api(`/api/dividends/${d.id}/pay`, { body: { paidOn, sourceId } })
            .then(onSaved)
            .catch((err) => setError(err instanceof ApiError ? err.message : 'Couldn’t save'));
        }}
      >
        <Field label="Paid on">{(p) => <input {...p} className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />}</Field>
        <Field label="Paid from">
          {(p) => (
            <select {...p} className="select" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {error && <div className="banner alert small">{error}</div>}
        <button className="btn primary big block">Save</button>
      </form>
    </Drawer>
  );
}

interface Emp501Data {
  kind: 'interim' | 'annual';
  taxYear: number;
  from: string;
  to: string;
  window: { opens: string; closes: string; approx?: boolean };
  employer: { name: string; payeRef: string; sdlRef: string; uifRef: string; taxNumber: string; problems: string[] };
  months: { period: string; payeCents: number; uifCents: number; sdlCents: number; paidCents: number; totalCents: number }[];
  declared: { paye: number; uif: number; sdl: number; paid: number; total: number };
  employees: { id: string; name: string; certificate: 'IRP5' | 'IT3(a)'; taxNumber: string; periodFrom: string; periodTo: string; codes: Record<string, number>; problems: string[] }[];
  differences: { unpaidCents: number; payeCents: number; uifCents: number; sdlCents: number };
  /** What the e@syFile file still needs: the employer's details and each employee's. */
  easyfile: { employer: string[]; employees: { id: string; problems: string[]; leftOut?: string | null }[] };
}

const lower = (p: string) => p.charAt(0).toLowerCase() + p.slice(1);

/** The employer's details for the e@syFile file that Settings doesn't hold. */
function SarsEmployerDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { data, error: loadError, reload } = useApi<{ details: { contactFirstName: string; contactSurname: string; contactPosition: string; businessTel: string; cell: string; email: string; sic7: string; address: SarsAddressForm }; fallback: { businessTel: string; email: string; address: string } }>('/api/payroll/sars-employer');
  const [f, setF] = useState<NonNullable<typeof data>['details'] | null>(null);
  const [error, setError] = useState('');
  if (loadError) return <Drawer title="Your details for SARS" onClose={onClose}><ErrorBox error={loadError} onRetry={reload} /></Drawer>;
  if (!data) return <Drawer title="Your details for SARS" onClose={onClose}><Loading /></Drawer>;
  const v = f ?? { ...data.details, address: { ...NO_ADDRESS, ...data.details.address } };
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setF({ ...v, [k]: x });
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    try {
      await api('/api/payroll/sars-employer', { method: 'PUT', body: v });
      toast('Saved');
      onSaved();
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      setError(err instanceof ApiError ? err.message : UNEXPECTED);
    }
  };
  return (
    <Drawer title="Your details for SARS" sub="For the e@syFile file’s employer record" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <p className="xs muted">The business’s name and its PAYE, SDL and UIF references come from Settings → Company.</p>
        <div className="form-grid">
          <Field label="Contact person’s first name">{(p) => <input {...p} className="input" maxLength={50} value={v.contactFirstName} onChange={(x) => set('contactFirstName', x.target.value)} />}</Field>
          <Field label="Contact person’s surname">{(p) => <input {...p} className="input" maxLength={50} value={v.contactSurname} onChange={(x) => set('contactSurname', x.target.value)} />}</Field>
          <Field label="Their position (optional)">{(p) => <input {...p} className="input" maxLength={50} value={v.contactPosition} onChange={(x) => set('contactPosition', x.target.value)} />}</Field>
          <Field label="Business phone" hint={data.fallback.businessTel ? `Blank: ${data.fallback.businessTel}, from Settings` : undefined}>
            {(p) => <input {...p} className="input" inputMode="tel" maxLength={20} value={v.businessTel} onChange={(x) => set('businessTel', x.target.value)} />}
          </Field>
          <Field label="Cellphone (optional)">{(p) => <input {...p} className="input" inputMode="tel" maxLength={20} value={v.cell} onChange={(x) => set('cell', x.target.value)} />}</Field>
          <Field label="E-mail" hint={data.fallback.email ? `Blank: ${data.fallback.email}, from Settings` : undefined}>
            {(p) => <input {...p} className="input" type="email" maxLength={70} value={v.email} onChange={(x) => set('email', x.target.value)} />}
          </Field>
          <Field label="SIC7 code" hint="Five digits: SARS’s code for what the business does (on its list of SIC7 codes, or ask your accountant)">
            {(p) => <input {...p} className="input" inputMode="numeric" maxLength={5} value={v.sic7} onChange={(x) => set('sic7', x.target.value.replace(/\D/g, ''))} />}
          </Field>
        </div>
        <strong className="small">The business’s street address</strong>
        {data.fallback.address && <p className="xs muted">In Settings: {data.fallback.address}</p>}
        <AddressFields value={v.address} onChange={(a) => set('address', a)} what="The" />
        {error && <div className="banner alert small">{error}</div>}
        <button className="btn primary big block">Save</button>
      </form>
    </Drawer>
  );
}

/**
 * The EMP501: the six-monthly reconciliation of the EMP201s against what was paid and the
 * employees' IRP5 / IT3(a) certificates. Shap prepares it; it's submitted on e@syFile or eFiling.
 */
function Emp501() {
  const now = todayIso();
  const thisYear = Number(now.slice(5, 7)) >= 3 ? Number(now.slice(0, 4)) + 1 : Number(now.slice(0, 4));
  // The one coming up: the annual for the year just ended (March to May), the interim (June to
  // October), then this year's annual.
  const m = Number(now.slice(5, 7));
  const [year, setYear] = useState(m >= 3 && m <= 5 ? thisYear - 1 : thisYear);
  const [kind, setKind] = useState<'interim' | 'annual'>(m >= 6 && m <= 10 ? 'interim' : 'annual');
  const { data, error, reload } = useApi<Emp501Data>(`/api/payroll/emp501?year=${year}&kind=${kind}`);
  const years = [thisYear, thisYear - 1, thisYear - 2];
  const off = data ? Object.entries(data.differences).filter(([, v]) => v !== 0) : [];
  const { can } = useAuthed();
  const [details, setDetails] = useState(false);
  const fileProblems = data ? data.easyfile.employer.length + data.easyfile.employees.reduce((t, x) => t + x.problems.length, 0) : 0;
  // Every certificate left out (the medical credit): there is no file to make.
  const allLeftOut = Boolean(data && data.easyfile.employees.length > 0 && data.easyfile.employees.every((x) => x.leftOut));
  return (
    <section className="panel stack">
      <div className="panel-head stack" style={{ gap: 4 }}>
        <strong>EMP501 reconciliation</strong>
        <span className="xs muted">
          Twice a year SARS checks your EMP201s against what you paid and each employee’s IRP5 (or IT3(a) when no tax was taken off): the interim for March to August (21 September to 31 October) and the
          annual for the whole tax year (1 April to 31 May).
        </span>
      </div>
      <div className="panel-pad stack" style={{ paddingTop: 0 }}>
        <div className="row wrap">
          <select className="select" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Tax year">
            {years.map((y) => (
              <option key={y} value={y}>
                Tax year to February {y}
              </option>
            ))}
          </select>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value as 'interim' | 'annual')} aria-label="Which reconciliation">
            <option value="interim">Interim (March to August)</option>
            <option value="annual">Annual (March to February)</option>
          </select>
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {!data && !error && <Loading />}
        {data && (
          <>
            <p className="small">
              {formatDate(data.from)} to {formatDate(data.to)}. File between {formatDate(data.window.opens)} and {formatDate(data.window.closes)}{data.window.approx ? ' (the usual dates: SARS announces each season’s, so check eFiling)' : ''}.
            </p>
            {data.employer.problems.map((p) => (
              <div key={p} className="banner alert small">
                {p}
              </div>
            ))}
            {data.months.length > 0 && <div className="table-wrap">
              <table className="table small">
                <thead>
                  <tr>
                    <th>EMP201 month</th>
                    <th className="num">PAYE</th>
                    <th className="num">UIF</th>
                    <th className="num">SDL</th>
                    <th className="num">Declared</th>
                    <th className="num">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {data.months.map((r) => (
                    <tr key={r.period}>
                      <td>{monthName(r.period)}</td>
                      <td className="num">{formatZar(r.payeCents)}</td>
                      <td className="num">{formatZar(r.uifCents)}</td>
                      <td className="num">{formatZar(r.sdlCents)}</td>
                      <td className="num">{formatZar(r.totalCents)}</td>
                      <td className={`num${r.paidCents !== r.totalCents ? ' warn-text' : ''}`}>{formatZar(r.paidCents)}</td>
                    </tr>
                  ))}
                  <tr>
                    <th>Total</th>
                    <th className="num">{formatZar(data.declared.paye)}</th>
                    <th className="num">{formatZar(data.declared.uif)}</th>
                    <th className="num">{formatZar(data.declared.sdl)}</th>
                    <th className="num">{formatZar(data.declared.total)}</th>
                    <th className="num">{formatZar(data.declared.paid)}</th>
                  </tr>
                </tbody>
              </table>
            </div>}
            {!data.months.length && <p className="small muted">No final pay runs in this period.</p>}
            {off.length > 0 ? (
              <div className="banner alert small">
                Doesn’t reconcile yet:{' '}
                {off
                  .map(([k, v]) => (k === 'unpaidCents' ? `${formatZar(v)} declared but not recorded as paid` : `${k.replace('Cents', '').toUpperCase()} on the certificates differs by ${formatZar(v)}`))
                  .join('; ')}
                . Record SARS payments above, or check the pay runs.
              </div>
            ) : (
              data.months.length > 0 && <div className="banner small">Declared, paid and the certificates agree.</div>
            )}
            <ul className="list">
              {data.employees.map((e) => (
                <li key={e.id} className="list-row">
                  <span className="grow">
                    <strong>{e.name}</strong> <span className="chip">{e.certificate}</span>
                    <div className="xs muted">
                      Gross {formatZar(e.codes['3699'] ?? 0)} · PAYE {formatZar(e.codes['4102'] ?? 0)} · UIF {formatZar(e.codes['4141'] ?? 0)}
                      {(e.codes['4142'] ?? 0) > 0 ? ` · SDL ${formatZar(e.codes['4142'] ?? 0)}` : ''}
                    </div>
                    {e.problems.map((p) => (
                      <div key={p} className="xs warn-text">
                        {p}
                      </div>
                    ))}
                    {(() => {
                      const ef = data.easyfile.employees.find((x) => x.id === e.id);
                      if (ef?.leftOut) return <div className="xs muted">{ef.leftOut}</div>;
                      // The tax and ID number problems are shown above already.
                      const more = (ef?.problems ?? []).filter((p) => !(e.problems.length && /income tax number|ID number|passport number/.test(p)));
                      return more.length > 0 ? <div className="xs muted">For the e@syFile file: {more.map(lower).join('; ')} (on their details in Employees)</div> : null;
                    })()}
                  </span>
                </li>
              ))}
            </ul>
            <div className="stack" style={{ gap: 6 }}>
              <strong className="small">The e@syFile import file</strong>
              <p className="xs muted">
                Instead of typing each certificate into e@syFile Employer, import this file there: it holds the certificates Shap can make whole, with SARS’s codes and the details SARS asks for (any left out are said beside the person: capture those in e@syFile). e@syFile checks its layout as it imports, not whether the figures are right:
                you check the certificates and submit the EMP501 there. Each certificate keeps its number if you make the file again.
              </p>
              {data.easyfile.employer.length > 0 && (
                <div className="banner small">
                  Your details for SARS still need: {data.easyfile.employer.map(lower).join('; ')}.
                </div>
              )}
              <div className="row wrap">
                {can('payroll.run') && (
                  <button type="button" className="btn" onClick={() => setDetails(true)}>
                    Your details for SARS
                  </button>
                )}
                {can('payroll.run') && data.employees.length > 0 && fileProblems === 0 && !allLeftOut && (
                  <FileButton className="btn" path={`/api/payroll/emp501/easyfile?year=${year}&kind=${kind}`} title={`e@syFile ${kind} ${year}`}>
                    <Icon name="share" size={16} />
                    The e@syFile file
                  </FileButton>
                )}
              </div>
              {data.employees.length > 0 && fileProblems > 0 && !allLeftOut && <p className="xs muted">The file can be made once the details above are filled in.</p>}
              {allLeftOut && <p className="xs muted">Every certificate is left out of the file (the medical scheme fees tax credit): capture them in e@syFile.</p>}
            </div>
            <FileButton className="btn" path={`/api/payroll/emp501?year=${year}&kind=${kind}&format=csv`} title={`EMP501 ${kind} ${year}`}>
              <Icon name="share" size={16} />
              Certificates with SARS’s source codes (CSV)
            </FileButton>
            <p className="xs muted">
              Capture these on e@syFile Employer (or eFiling, up to 50 certificates) and submit the EMP501 by the closing date. The figures come from your final pay runs and the payments you recorded:
              check them with your accountant before you submit.
            </p>
            <EstimateNote />
          </>
        )}
      </div>
      {details && <SarsEmployerDrawer onClose={() => setDetails(false)} onSaved={() => (setDetails(false), void reload())} />}
    </section>
  );
}
