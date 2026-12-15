/**
 * The EMP501's certificates as e@syFile's import file (SARS's PAYE Employer Reconciliation BRS,
 * packages/shared easyfile.ts, docs/SARS.md): the records and their codes, what's missing in words,
 * certificate numbers given once, and who may make it. Made-up people, numbers and addresses.
 */
import { birthDateFromId, certificateNumber, certificateProblems, easyEmailProblem, easyfileText, easyPhone, easyText, employerProblems, initialsOf, latin1, type EasyfileCertificate, type EasyfileEmployer } from '@shap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectCleanAudit, login, ref, setup, type TestEnv } from './helpers.js';

const employer = (over: Partial<EasyfileEmployer> = {}): EasyfileEmployer => ({
  name: 'Voorbeeld Bouers (Pty) Ltd',
  live: true,
  payeRef: '7230767891',
  sdlRef: null,
  uifRef: 'U230767891',
  contactFirstName: 'Lerato',
  contactSurname: 'Nkosi',
  businessTel: '021 555 0100',
  email: 'books@example.co.za',
  transactionYear: 2027,
  period: '202608',
  sic7: '45201',
  address: { streetNo: '12', street: 'Voorbeeld Street', suburb: 'Gardens', city: 'Cape Town', postalCode: '8001' },
  ...over,
});

const certificate = (over: Partial<EasyfileCertificate> = {}): EasyfileCertificate => ({
  number: certificateNumber('7230767891', 2027, '08', 1),
  type: 'IRP5',
  yearOfAssessment: 2027,
  surname: 'Mokoena',
  firstNames: 'Thandi Grace Naledi',
  idNumber: '8001015009087',
  birthDate: '1980-01-01',
  taxNumber: '0001339050',
  sic7: '45201',
  businessTel: '0215550100',
  workAddress: { street: 'Voorbeeld Street', city: 'Cape Town', postalCode: '8001' },
  periodFrom: '2026-03-01',
  periodTo: '2026-08-31',
  payPeriodsInYear: 12,
  payPeriodsWorked: 6,
  residential: { street: 'Example Road', suburb: 'Observatory', postalCode: '7925' },
  bank: { type: 1, number: '1234567890', branch: '250655', holder: 'T G N Mokoena', relationship: 1 },
  income: { 3601: 15_000_050, 3605: 1_000_099 },
  payeCents: 2_345_678,
  uifCents: 106_248,
  sdlCents: 0,
  ...over,
});

/** A record's fields as [code, value] (quotes kept), checking each is code,value and it ends 9999. */
const fields = (row: string) => {
  expect(row).toMatch(/^(\d{4},("[^",|]*"|[^",|"]+),)*9999$/);
  const parts = row.split(',');
  const out: [number, string][] = [];
  for (let i = 0; i < parts.length - 1; i += 2) out.push([Number(parts[i]), parts[i + 1]!]);
  return out;
};
const value = (row: string, code: number) => fields(row).find(([c]) => c === code)?.[1];

describe('the e@syFile file, made', () => {
  it('cleans text and numbers as SARS takes them', () => {
    expect(easyText('  Smith, “Jnr” | Ltd  ', 50)).toBe("Smith 'Jnr' Ltd");
    expect(easyText('Église', 10)).toBe('Église'); // Latin-1 is kept
    expect(easyText('Ŵ Street', 10)).toBe('? Street'); // beyond it isn't
    expect(easyPhone('+27 82 555 0101')).toBe('0825550101');
    expect(easyPhone('(021) 555-0100')).toBe('0215550100');
    expect(easyEmailProblem('a@b')).toMatch(/isn’t an address/);
    expect(easyEmailProblem('thandi@example.co.za')).toBeNull();
    expect(birthDateFromId('8001015009087', 2026)).toBe('1980-01-01');
    expect(birthDateFromId('8001015009088', 2026)).toBeNull(); // doesn't add up
    expect(initialsOf('Thandi Grace-Naledi')).toBe('TGN');
    // A to Z only (SARS refuses accented letters in 3050): 1.34's SARS review.
    expect(initialsOf('Élise Anné')).toBe('EA');
    // Letters that don't come apart into a letter and a mark, written plainly (not the next letter).
    expect(initialsOf('Øystein Ærin Ðorđe Þóra')).toBe('OADT');
    expect(certificateNumber('7230767891', 2027, '08', 42)).toBe('723076789120270800000000000042');
    expect(certificateNumber('7230767891', 2027, '08', 42)).toHaveLength(30);
  });

  it('writes the employer, a record per certificate and the trailer, every record ending 9999', () => {
    const it3a = certificate({ number: certificateNumber('7230767891', 2027, '02', 2), type: 'IT3(a)', surname: 'Dlamini', firstNames: 'Sipho', idNumber: undefined, passportNumber: 'A1234567', passportCountry: 'zwe', birthDate: '1990-06-15', taxNumber: undefined, bank: { type: 0 }, income: { 3601: 600_000 }, payeCents: 0, uifCents: 12_000 });
    const text = easyfileText(employer({ sdlRef: 'L230767891' }), [certificate(), it3a]);
    expect(text.endsWith('\r\n')).toBe(true);
    const rows = text.trimEnd().split('\r\n');
    expect(rows).toHaveLength(4);
    const [head, irp5, it3, trailer] = rows as [string, string, string, string];
    expect(fields(head)[0]).toEqual([2010, '"Voorbeeld Bouers (Pty) Ltd"']);
    expect(value(head, 2015)).toBe('"LIVE"');
    expect(value(head, 2020)).toBe('7230767891'); // a number: not quoted
    expect(value(head, 2022)).toBe('"L230767891"');
    expect(value(head, 2024)).toBe('"U230767891"');
    expect(value(head, 2026)).toBe('"0215550100"');
    expect(value(head, 2028)).toBe('"OpenWorks IT"');
    expect(value(head, 2031)).toBe('202608');
    expect(value(head, 2082)).toBe('"45201"');
    // The certificate: names, ID, dates, the pay periods, whole rands for income, cents for tax.
    expect(fields(irp5)[0]).toEqual([3010, '"723076789120270800000000000001"']);
    expect(value(irp5, 3015)).toBe('"IRP5"');
    expect(value(irp5, 3040)).toBe('"Thandi Grace"');
    expect(value(irp5, 3050)).toBe('"TGN"');
    expect(value(irp5, 3060)).toBe('8001015009087');
    expect(value(irp5, 3080)).toBe('19800101');
    expect(value(irp5, 3200)).toBe('12.0000');
    expect(value(irp5, 3210)).toBe('6.0000');
    expect(value(irp5, 3601)).toBe('150000'); // R150 000.50: rands, rounded down
    expect(value(irp5, 3605)).toBe('10000');
    expect(value(irp5, 3699)).toBe('160000');
    expect(value(irp5, 4102)).toBe('23456.78');
    expect(value(irp5, 4141)).toBe('1062.48');
    expect(value(irp5, 4142)).toBe('0.00'); // registered for SDL: shown even when none
    expect(value(irp5, 4149)).toBe('24519.26');
    expect(value(irp5, 4150)).toBeUndefined();
    expect(value(irp5, 3241)).toBe('"1234567890"');
    // The IT3(a): a passport, no tax taken off and why (02: under the threshold), no bank account.
    expect(value(it3, 3015)).toBe('"IT3(a)"');
    expect(value(it3, 3060)).toBeUndefined();
    expect(value(it3, 3070)).toBe('"A1234567"');
    expect(value(it3, 3075)).toBe('"ZWE"');
    expect(value(it3, 4102)).toBeUndefined();
    expect(value(it3, 4150)).toBe('02');
    expect(value(it3, 3240)).toBe('0');
    expect(value(it3, 3241)).toBeUndefined();
    expect(value(it3, 3195)).toBeUndefined();
    // The trailer: the records before it.
    expect(trailer.startsWith('6010,3,6020,')).toBe(true);
    expect(trailer.endsWith(',9999')).toBe(true);
    // No zero amounts but UIF and SDL; no negatives.
    for (const row of rows) for (const [, v] of fields(row)) expect(v).not.toMatch(/^-/);
    expect(value(it3, 3605)).toBeUndefined();
  });

  it('refuses reason 08 (no tax because of the medical credit) without the credit SARS needs beside it, and the tax number', () => {
    const it3a = certificate({ type: 'IT3(a)', payeCents: 0, noTaxReason: '08', taxNumber: undefined });
    expect(certificateProblems(it3a)).toContain('Their income tax number (no tax because of the medical scheme fees tax credit: SARS needs it then)');
    // (1.34's second SARS review: SARS takes 08 only with 4116, which the file doesn't carry.)
    expect(certificateProblems({ ...it3a, taxNumber: '0001339050' })).toContain('The medical scheme fees tax credit (4116) that made their tax nothing: capture their certificate in e@syFile');
    const rows = easyfileText(employer(), [{ ...it3a, taxNumber: '0001339050' }]).trimEnd().split('\r\n');
    expect(value(rows[1]!, 4150)).toBe('08');
    expect(value(easyfileText(employer(), [certificate({ type: 'IT3(a)', payeCents: 0 })]).split('\r\n')[1]!, 4150)).toBe('02');
  });

  it('keeps a postal code abroad to letters and digits, so it can’t break out of its quotes', () => {
    const abroad = certificate({ residential: { street: 'Made-up Road', city: 'Harare', postalCode: '1",4102,"', country: 'ZW' } });
    const row = easyfileText(employer(), [abroad]).split('\r\n')[1]!;
    expect(value(row, 3217)).toBe('"14102"');
    expect(value(row, 3285)).toBe('"ZW"');
  });

  it('says what stops the file, in words', () => {
    expect(employerProblems(employer())).toEqual([]);
    expect(employerProblems(employer({ contactSurname: '', sic7: '4520', businessTel: '', cell: '', address: { street: '', postalCode: '80' } }))).toEqual([
      'The contact person’s first name and surname',
      'A business or cellphone number for the contact person (digits, starting with 0, at least 10)',
      'The business’s SIC7 code (five digits, from SARS’s list)',
      'The business’s street (or farm name)',
      'The business’s suburb or town',
      'The business’s postal code (four digits)',
    ]);
    expect(certificateProblems(certificate())).toEqual([]);
    const p = certificateProblems(certificate({ surname: '', taxNumber: undefined, bank: { type: 2, number: '12 34' } }));
    expect(p).toContain('Their surname');
    expect(certificateProblems(certificate({ surname: 'Mokoena 2' }))).toEqual(['Their surname (letters only)']);
    // No account type yet: only that's asked, not the account's details.
    expect(certificateProblems(certificate({ bank: { type: -1 } }))).toEqual(['How they’re paid (the account type, or not into a bank account)']);
    expect(p).toContain('Their income tax number (an IRP5 with PAYE needs one)');
    expect(p).toContain('Their bank account number (digits)');
    expect(p).toContain('Their bank’s branch code (six digits)');
    expect(certificateProblems(certificate({ type: 'IT3(a)', taxNumber: undefined, payeCents: 0 }))).toEqual([]);
  });

  it('writes Latin-1 bytes', () => {
    expect([...latin1('É?')]).toEqual([0xc9, 0x3f]);
    expect([...latin1('Ŵ')]).toEqual([0x3f]);
  });
});

describe('the e@syFile file, from the payroll', () => {
  let env: TestEnv;
  let me: Awaited<ReturnType<typeof login>>;
  let settings: Record<string, unknown>;
  beforeAll(async () => {
    env = await setup();
    me = await login(env.app, 'owner@example.co.za');
    settings = (await me.get('/api/reference')).settings;
  });
  afterAll(() => env.close());
  const save = async (changes: Record<string, unknown>) => {
    const r = await me.call({ method: 'PUT', url: '/api/settings', payload: { ...settings, ...changes } as never });
    expect(r.statusCode).toBe(200);
    settings = r.json();
  };

  let thandi: Record<string, unknown>;
  let sipho: Record<string, unknown>;
  const thandiDetails = {
    surname: 'Mokoena',
    firstNames: 'Thandi Grace Naledi',
    cell: '+27 82 555 0101',
    email: 'thandi@example.co.za',
    residential: { streetNo: '4', street: 'Example Road, Unit 2', suburb: 'Observatory', city: 'Cape Town', postalCode: '7925' },
    bankType: 1,
    bankNumber: '1234567890',
    bankBranch: '250655',
    bankName: 'Example Bank',
    bankHolder: 'T G N Mokoena',
    bankRelationship: 1,
  };

  it('lists what the file still needs, and refuses to make it until then', async () => {
    const bank = await (await ref(env.sql)).src('Business bank');
    await save({ businessType: 'company', regNumber: '2024/733128/07', taxNumber: '0001339050', payeRegistered: true, payeRef: '7230767891', sdl: true, phone: '021 555 0100', email: 'books@example.co.za', features: { ...(settings.features as object), payroll: true } });
    thandi = await me.post('/api/employees', { name: 'Thandi Mokoena', salaryCents: 2_500_000, startDate: '2026-03-01', idNumber: '8001015009087', taxNumber: '0001339050' });
    sipho = await me.post('/api/employees', { name: 'Sipho Dlamini', salaryCents: 600_000, startDate: '2026-03-01', endDate: '2026-04-30', idNumber: 'A1234567' });
    for (const m of ['03', '04']) {
      const run = await me.post('/api/pay-runs', { period: `2026-${m}`, payDate: `2026-${m}-25`, sourceId: bank });
      await me.post(`/api/pay-runs/${run.id}/finalise`);
    }
    const e = await me.get('/api/payroll/emp501?year=2027&kind=interim');
    expect(e.easyfile.employer).toEqual(expect.arrayContaining(['The contact person’s first name and surname', 'The business’s SIC7 code (five digits, from SARS’s list)']));
    // The phone and email come from Settings when they aren't given for SARS.
    expect(e.easyfile.employer.join(' ')).not.toMatch(/phone|email/i);
    const t = e.easyfile.employees.find((x: { id: string }) => x.id === thandi.id);
    expect(t.problems).toEqual(expect.arrayContaining(['Their surname', 'Their home street (or farm name)', 'How they’re paid (the account type, or not into a bank account)']));
    // The employer's SIC7 code and address are said once, with the employer's details, not for each employee.
    expect(t.problems.join(' ')).not.toMatch(/SIC7|work address|bank account number/);
    expect(t.problems.join(' ')).not.toMatch(/date of birth/); // from the ID number
    const s = e.easyfile.employees.find((x: { id: string }) => x.id === sipho.id);
    expect(s.problems).toEqual(expect.arrayContaining(['The country that issued their passport', 'Their date of birth']));
    const refused = await me.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=interim' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/^The e@syFile file needs: The contact person’s first name and surname;/);
    const [n] = await env.sql<{ n: number }[]>`select count(*)::int as n from tax_certificates`;
    expect(n!.n).toBe(0); // nothing numbered for a file not made
  });

  it('keeps the employer’s details for SARS, checked', async () => {
    expect((await me.call({ method: 'PUT', url: '/api/payroll/sars-employer', payload: { sic7: '4520' } })).json().error).toMatch(/five digits/);
    await me.post('/api/payroll/sars-employer', { contactFirstName: 'Lerato', contactSurname: 'Nkosi', contactPosition: 'Director', sic7: '45201', address: { streetNo: '12', street: 'Voorbeeld Street', suburb: 'Gardens', city: 'Cape Town', postalCode: '8001' } }, 'PUT');
    const got = await me.get('/api/payroll/sars-employer');
    expect(got.details).toMatchObject({ contactFirstName: 'Lerato', sic7: '45201', address: { street: 'Voorbeeld Street', country: 'ZA' } });
    expect(got.fallback).toMatchObject({ businessTel: '021 555 0100', email: 'books@example.co.za' });
    expect((await me.get('/api/payroll/emp501?year=2027&kind=interim')).easyfile.employer).toEqual([]);
  });

  it('keeps each employee’s details for their certificate, and leaves them when they aren’t sent', async () => {
    const base = { name: 'Thandi Mokoena', salaryCents: 2_500_000, startDate: '2026-03-01', idNumber: '8001015009087', taxNumber: '0001339050' };
    expect((await me.call({ method: 'PUT', url: `/api/employees/${thandi.id}`, payload: { ...base, taxDetails: { ...thandiDetails, bankBranch: '25065' } } })).json().error).toMatch(/six digits/);
    await me.post(`/api/employees/${thandi.id}`, { ...base, taxDetails: thandiDetails }, 'PUT');
    await me.post(`/api/employees/${thandi.id}`, { ...base, salaryCents: 2_600_000 }, 'PUT');
    const listed = (await me.get('/api/employees')).find((x: { id: string }) => x.id === thandi.id);
    expect(listed.taxDetails).toMatchObject({ surname: 'Mokoena', bankBranch: '250655', residential: { street: 'Example Road, Unit 2' } });
    await me.post(`/api/employees/${sipho.id}`, { name: 'Sipho Dlamini', salaryCents: 600_000, startDate: '2026-03-01', endDate: '2026-04-30', idNumber: 'A1234567', taxDetails: { surname: 'Dlamini', firstNames: 'Sipho', passportCountry: 'zwe', birthDate: '1990-06-15', residential: { street: 'Église Lane', suburb: 'Woodstock', postalCode: '7925' }, bankType: 0 } }, 'PUT');
    const e = await me.get('/api/payroll/emp501?year=2027&kind=interim');
    expect(e.easyfile.employees.flatMap((x: { problems: string[] }) => x.problems)).toEqual([]);
  });

  it('makes the file: Latin-1, the codes, a number for each certificate kept when it’s made again', async () => {
    const res = await me.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=interim' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=iso-8859-1');
    expect(res.headers['content-disposition']).toBe('attachment; filename="PAYE-7230767891-202608.csv"');
    const bytes = res.rawPayload;
    expect(bytes.includes(0xc9)).toBe(true); // É, one byte
    const text = bytes.toString('latin1');
    const rows = text.trimEnd().split('\r\n');
    expect(rows).toHaveLength(4);
    const [head, a, b, trailer] = rows as [string, string, string, string];
    expect(value(head, 2010)).toBe(`"${String(settings.tradingName || settings.companyName)}"`);
    expect(value(head, 2022)).toBe('"L230767891"');
    expect(value(head, 2024)).toBe('"U230767891"'); // UIF was paid: SARS's UIF reference
    expect(value(head, 2026)).toBe('"0215550100"'); // from Settings
    expect(value(head, 2027)).toBe('"books@example.co.za"');
    expect(value(head, 2031)).toBe('202608');
    // In name order: Sipho (left in April: a final certificate, 02), then Thandi (interim, 08).
    expect(value(a, 3010)).toMatch(/^"7230767891202702\d{14}"$/);
    expect(value(a, 3015)).toBe('"IT3(a)"');
    expect(value(a, 3075)).toBe('"ZWE"');
    expect(value(a, 3080)).toBe('19900615');
    expect(value(a, 3180)).toBe('20260430');
    expect(value(a, 3214)).toBe('"Église Lane"');
    expect(value(a, 4150)).toBe('02');
    expect(value(b, 3010)).toMatch(/^"7230767891202708\d{14}"$/);
    expect(value(b, 3015)).toBe('"IRP5"');
    expect(value(b, 3080)).toBe('19800101');
    expect(value(b, 3214)).toBe('"Example Road Unit 2"'); // the comma's gone
    expect(value(b, 3138)).toBe('"0825550101"');
    expect(value(b, 3147)).toBe('"Voorbeeld Street"'); // the work address: the business's
    expect(value(b, 3210)).toBe('2.0000');
    expect(value(b, 3601)).toBe('50000');
    const e = await me.get('/api/payroll/emp501?year=2027&kind=interim');
    const t = e.employees.find((x: { id: string }) => x.id === thandi.id);
    expect(value(b, 4102)).toBe((t.codes['4102'] / 100).toFixed(2));
    expect(value(b, 4149)).toBe((t.codes['4149'] / 100).toFixed(2));
    expect(trailer.startsWith('6010,3,')).toBe(true);
    // Made again: the same numbers.
    const again = (await me.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=interim' })).rawPayload.toString('latin1').split('\r\n');
    expect(value(again[1]!, 3010)).toBe(value(a, 3010));
    expect(value(again[2]!, 3010)).toBe(value(b, 3010));
    // The annual reconciliation: final certificates. Sipho's 02 for the year is the one he has; Thandi gets a new one.
    const annual = (await me.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=annual' })).rawPayload.toString('latin1').split('\r\n');
    expect(value(annual[1]!, 3010)).toBe(value(a, 3010));
    expect(value(annual[2]!, 3010)).toMatch(/^"7230767891202702\d{14}"$/);
    const numbers = await env.sql<{ number: string }[]>`select number from tax_certificates order by number`;
    expect(numbers).toHaveLength(3);
    expect(new Set(numbers.map((x) => x.number.slice(16))).size).toBe(3);
    // A test file says so.
    const test = await me.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=interim&test=1' });
    expect(value(test.rawPayload.toString('latin1').split('\r\n')[0]!, 2015)).toBe('"TEST"');
    expect(test.headers['content-disposition']).toMatch(/-TEST\.csv"$/);
    // In the audit log: the file carries ID, tax and bank account numbers.
    const log = await me.get('/api/audit?entity=easyfile&limit=1');
    expect(log.items[0]).toMatchObject({ action: 'export', entity: 'easyfile', details: { taxYear: 2027, kind: 'interim', certificates: 2, test: true } });
  });

  it('leaves out the certificate of someone whose PAYE had the medical scheme fees tax credit taken off, whatever their medical aid is now, with the credit', async () => {
    const id = String(thandi.id);
    const leftOut = async () => (await me.get('/api/payroll/emp501?year=2027&kind=interim')).easyfile.employees.find((x: { id: string }) => x.id === id).leftOut ?? null;
    expect(await leftOut()).toBeNull();
    // On medical aid today, but no credit taken off in the period: not left out (the credit decides).
    await env.sql`update employees set medical_members = 2 where id = ${id}`;
    expect(await leftOut()).toBeNull();
    await env.sql`update employees set medical_members = 0 where id = ${id}`;
    // March's PAYE had the credit off, though they've left the medical aid since (1.34's second SARS review).
    const march = env.sql`select id from pay_runs where period = '2026-03'`;
    await env.sql`update pay_lines set medical_credit_cents = 37_600 where employee_id = ${id} and run_id in (${march})`;
    expect(await leftOut()).toMatch(/codes 4005, 4116 and 4497\). Capture their certificate in e@syFile, with the contributions, after importing the rest\. The credit Shap took off their PAYE in the period \(4116\): R\s?376\.00\./);
    const csv = (await me.call({ method: 'GET', url: '/api/payroll/emp501?year=2027&kind=interim&format=csv' })).body;
    expect(csv).toContain('4116 Medical scheme fees tax credit taken off PAYE');
    expect(csv.split('\n').find((l) => l.includes('Thandi Mokoena'))).toContain('376.00');
    const res = await me.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=annual' });
    expect(res.statusCode).toBe(200);
    const text = res.rawPayload.toString('latin1');
    expect(text).not.toContain('"Mokoena"');
    expect(text).toContain('"Dlamini"');
    // A line from before Shap kept the credit: worked out again from it where it works out exactly
    // with their medical aid on file now (the PAYE without the credit, less what it had).
    await env.sql`update employees set medical_members = 1 where id = ${id}`;
    await env.sql`update pay_lines set medical_credit_cents = null, paye_cents = paye_cents - 37_600 where employee_id = ${id} and run_id in (${march})`;
    expect(await leftOut()).toMatch(/\(4116\): R\s?376\.00\./);
    // Where it works out exactly neither way (they've left the medical aid since): Shap can't tell,
    // and says so (1.34's third SARS review).
    await env.sql`update employees set medical_members = 0 where id = ${id}`;
    expect(await leftOut()).toMatch(/their PAYE then doesn’t work out again exactly from what’s on file now .* Check it from their payslips/);
    await env.sql`update pay_lines set medical_credit_cents = 0, paye_cents = paye_cents + 37_600 where employee_id = ${id} and run_id in (${march})`;
    expect(await leftOut()).toBeNull();
  });

  it('is made only by someone who may run the payroll', async () => {
    const email = 'viewer@example.co.za';
    await me.post('/api/users', { name: 'Payroll viewer (made up)', email, role: 'staff', profileId: null, access: ['payroll.view'], password: 'test-password-1' });
    const viewer = await login(env.app, email);
    expect((await viewer.call({ method: 'GET', url: '/api/payroll/emp501/easyfile?year=2027&kind=interim' })).statusCode).toBe(403);
    expect((await viewer.call({ method: 'PUT', url: '/api/payroll/sars-employer', payload: { sic7: '12345' } })).statusCode).toBe(403);
    expect((await viewer.get('/api/payroll/sars-employer')).details.sic7).toBe('45201');
  });

  it('passes the books audit: nothing to fix', async () => {
    await expectCleanAudit(env.sql, '2026-08-31');
  });
});
