/**
 * The employer reconciliation's import file for e@syFile Employer: the EMP501's tax certificates
 * (IRP5 or IT3(a)) as SARS's PAYE Employer Reconciliation BRS lays them out (version 25, for the
 * 2027 tax year: docs/SARS.md has the links). Shap makes the file; the employer (or their
 * practitioner) imports it into e@syFile, checks it there and submits it. Shap files nothing.
 *
 * The layout (BRS section 3 and 4):
 *   - one employer: its header record first (code 2010 first), a record per certificate (3010
 *     first), then the trailer (6010 first); every record ends with 9999, nothing after it;
 *   - each field is code,value: alpha, alphanumeric and free-text values in double quotes, numbers
 *     and dates not; no commas or pipes inside a value; no field that starts with a space;
 *   - a zero is left out (unless a field says otherwise), no negative amounts;
 *   - rand amounts without cents (rounded down), except the tax codes (4101, 4102, 4115, 4141,
 *     4142, 4149 and others) and 6030, which always carry them;
 *   - dates CCYYMMDD (or CCYYMM, CCYY); Latin-1 text.
 * Records are written one to a line (CR LF): the BRS doesn't say, and that's how payroll packages
 * write them.
 */
import { compact, idNumberProblem, luhnOk, payeRefProblem, taxNumberProblem } from './ids.js';

export const EASYFILE_BRS = { version: '25', taxYear: 2027, url: 'https://www.sars.gov.za/wp-content/uploads/Docs/PAYE/BRS/SARS_PAYE_BRS-PAYE-Employer-Reconciliation_V25-1-0.pdf' };

export interface SarsAddress {
  unit?: string;
  complex?: string;
  streetNo?: string;
  street: string;
  suburb?: string;
  city?: string;
  postalCode: string;
  /** Two letters (ZA). */
  country?: string;
}

export interface EasyfileEmployer {
  /** 2010: the trading or other name. */
  name: string;
  live: boolean;
  payeRef: string;
  /** 2022, 2024: when registered (L and U with the PAYE reference's last nine digits). */
  sdlRef: string | null;
  uifRef: string | null;
  contactFirstName: string;
  contactSurname: string;
  contactPosition?: string;
  /** A business number or a cellphone: at least one. */
  businessTel?: string;
  cell?: string;
  email?: string;
  /** 2030: the year the reconciliation is for (the tax year's end); 2031: CCYYMM (08 interim, 02 final). */
  transactionYear: number;
  period: string;
  /** Five digits (SARS's Appendix C, Statistics South Africa's SIC7). */
  sic7: string;
  address: SarsAddress;
}

export interface EasyfileCertificate {
  /** 30 characters: PAYE reference, transaction year, 08 or 02, and a unique 14-digit number. */
  number: string;
  type: 'IRP5' | 'IT3(a)';
  yearOfAssessment: number;
  surname: string;
  firstNames: string;
  /** A South African ID number, or a passport with its country (three letters) and date of birth. */
  idNumber?: string;
  passportNumber?: string;
  passportCountry?: string;
  birthDate: string;
  taxNumber?: string;
  sic7: string;
  email?: string;
  cell?: string;
  /** 3136: the business number they're reached on at work (the employer's when they've none of their own). */
  businessTel: string;
  workAddress: SarsAddress;
  periodFrom: string;
  periodTo: string;
  /** 3200, 3210: pay periods in the year (12 for monthly) and the ones they were paid in. */
  payPeriodsInYear: number;
  payPeriodsWorked: number;
  residential: SarsAddress;
  /** 3240: 0 not paid by EFT, 1 current, 2 savings, 3 transmission, 4 bond, 5 credit card, 6 subscription share, 7 foreign. */
  bank: { type: number; number?: string; branch?: string; bankName?: string; branchName?: string; holder?: string; relationship?: 1 | 2 | 3 };
  /** In cents, rounded down to rands in the file: 3601 salary, 3605 annual payments, 3606 commission, 3607 overtime. */
  income: Partial<Record<'3601' | '3605' | '3606' | '3607', number>>;
  payeCents: number;
  /** Employee's and employer's UIF together (4141), and SDL (4142). */
  uifCents: number;
  sdlCents: number;
  /**
   * 4150, an IT3(a)'s reason no tax was taken: 02 (they earn less than the tax threshold), or 08
   * (none because of the medical scheme fees tax credit: then their income tax number is needed).
   */
  noTaxReason?: '02' | '08';
}

/** Latin-1, no commas or pipes, no leading space, no doubled spaces, at most `max` characters. */
export function easyText(v: string | undefined | null, max: number): string {
  const s = String(v ?? '')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”"]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/[,|]/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, max).trim();
}

/** A phone number as SARS takes it: digits only, 0 first (00 for abroad), at least 10. */
export function easyPhone(v: string | undefined | null): string {
  let s = String(v ?? '').replace(/[^\d+]/g, '');
  if (s.startsWith('+27')) s = `0${s.slice(3)}`;
  else if (s.startsWith('+')) s = `00${s.slice(1)}`;
  else if (s.startsWith('27') && s.length === 11) s = `0${s.slice(2)}`;
  return s.replace(/\D/g, '');
}
const phoneOk = (s: string) => /^0\d{9,14}$/.test(s);

/** SARS's e-mail rules (2027, 3125): one @, a dot in the domain, no brackets, backslash, pipe or %. */
export function easyEmailProblem(v: string | undefined | null): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (s.length > 70) return 'is longer than 70 characters';
  if (/[()[\]{}<>\\|%,\s]/.test(s)) return 'has a character SARS doesn’t take (brackets, \\, |, %, a comma or a space)';
  const at = s.split('@');
  if (at.length !== 2 || !at[0] || !at[1]) return 'needs exactly one @';
  if (!at[1].includes('.') || at[1].startsWith('.') || /[^A-Za-z0-9]$/.test(s) || /^[^A-Za-z0-9]/.test(s) || /[^A-Za-z0-9]{2}/.test(s)) return 'isn’t an address SARS takes';
  return null;
}

/** The date of birth in a South African ID number (YYMMDD; a year ahead of this one is the 1900s). */
export function birthDateFromId(id: string, thisYear = new Date().getUTCFullYear()): string | null {
  const s = compact(id);
  if (!/^\d{13}$/.test(s) || !luhnOk(s)) return null;
  const yy = Number(s.slice(0, 2));
  const century = 2000 + yy > thisYear ? 1900 : 2000;
  return `${century + yy}-${s.slice(2, 4)}-${s.slice(4, 6)}`;
}

/** A South African ID number (13 digits that add up) rather than a passport. */
export const isSaId = (v: string | undefined | null) => /^\d{13}$/.test(compact(v ?? '')) && !idNumberProblem(compact(v ?? ''));

/** Letters that don't come apart into a plain letter and an accent, as they're usually written in A to Z. */
const PLAIN: Record<string, string> = { Ø: 'O', ø: 'o', Æ: 'A', æ: 'a', Œ: 'O', œ: 'o', Ð: 'D', ð: 'd', Þ: 'T', þ: 't', ß: 's', Ł: 'L', ł: 'l', Đ: 'D', đ: 'd' };

/** Initials from first names: A to Z only, at most five (SARS refuses accented letters: "Élise" is E, "Øystein" O). */
export const initialsOf = (firstNames: string) =>
  firstNames
    .split(/[\s-]+/)
    .map((n) => n.replace(/[ØøÆæŒœÐðÞþßŁłĐđ]/g, (ch) => PLAIN[ch] ?? '').normalize('NFD').replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase())
    .join('')
    .slice(0, 5);

/** A certificate number: PAYE reference, transaction year, 08 (interim) or 02 (final), then 14 digits. */
export function certificateNumber(payeRef: string, transactionYear: number, month: '08' | '02', sequence: number): string {
  return `${compact(payeRef)}${transactionYear}${month}${String(sequence).padStart(14, '0')}`;
}

const postalOk = (p: string | undefined, country = 'ZA') => (country !== 'ZA' ? true : /^\d{4}$/.test(String(p ?? '')) && p !== '0000');

/** What stops the employer's header from being made, in words (empty when it can be). */
export function employerProblems(e: EasyfileEmployer): string[] {
  const out: string[] = [];
  if (!easyText(e.name, 90)) out.push('The business’s name');
  const paye = payeRefProblem(e.payeRef);
  if (!compact(e.payeRef)) out.push('The PAYE reference (Settings → Company)');
  else if (paye) out.push(`The PAYE reference: ${paye}`);
  if (!easyText(e.contactFirstName, 50) || !easyText(e.contactSurname, 50)) out.push('The contact person’s first name and surname');
  const tel = easyPhone(e.businessTel);
  const cell = easyPhone(e.cell);
  if (!phoneOk(tel) && !phoneOk(cell)) out.push('A business or cellphone number for the contact person (digits, starting with 0, at least 10)');
  const mail = easyEmailProblem(e.email);
  if (mail) out.push(`The contact email ${mail}`);
  if (!/^\d{5}$/.test(e.sic7)) out.push('The business’s SIC7 code (five digits, from SARS’s list)');
  if (!easyText(e.address.street, 26)) out.push('The business’s street (or farm name)');
  if (!easyText(e.address.suburb, 33) && !easyText(e.address.city, 21)) out.push('The business’s suburb or town');
  if (!postalOk(e.address.postalCode)) out.push('The business’s postal code (four digits)');
  return out;
}

/** What stops a certificate from being made, in words (empty when it can be). */
export function certificateProblems(c: EasyfileCertificate): string[] {
  const out: string[] = [];
  if (!easyText(c.surname, 120)) out.push('Their surname');
  else if (/\d/.test(c.surname)) out.push('Their surname (letters only)');
  if (!easyText(c.firstNames, 90)) out.push('Their first names');
  else if (/\d/.test(c.firstNames)) out.push('Their first names (letters only)');
  if (c.idNumber && !isSaId(c.idNumber)) out.push('Their ID number doesn’t add up');
  if (!c.idNumber) {
    if (!c.passportNumber || compact(c.passportNumber).length < 6) out.push('An ID number, or a passport number (6 or more characters)');
    if (c.passportNumber && !/^[A-Z]{3}$/.test(String(c.passportCountry ?? ''))) out.push('The country that issued their passport');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.birthDate)) out.push('Their date of birth');
  if (c.type === 'IRP5' && !c.taxNumber) out.push('Their income tax number (an IRP5 with PAYE needs one)');
  if (c.type === 'IT3(a)' && c.noTaxReason === '08' && !c.taxNumber) out.push('Their income tax number (no tax because of the medical scheme fees tax credit: SARS needs it then)');
  // SARS takes reason 08 only with the credit (4116) beside it, which this file doesn't carry.
  if (c.type === 'IT3(a)' && c.noTaxReason === '08') out.push('The medical scheme fees tax credit (4116) that made their tax nothing: capture their certificate in e@syFile');
  if (c.taxNumber && taxNumberProblem(c.taxNumber)) out.push(`Their income tax number: ${taxNumberProblem(c.taxNumber)}`);
  if (!/^\d{5}$/.test(c.sic7)) out.push('The SIC7 code');
  if (!phoneOk(easyPhone(c.businessTel))) out.push('A business number to reach them on (the business’s own will do)');
  if (c.cell && !phoneOk(easyPhone(c.cell))) out.push('Their cellphone number (digits, starting with 0)');
  const mail = easyEmailProblem(c.email);
  if (mail) out.push(`Their email ${mail}`);
  if (!easyText(c.residential.street, 26)) out.push('Their home street (or farm name)');
  if (!easyText(c.residential.suburb, 33) && !easyText(c.residential.city, 21)) out.push('Their home suburb or town');
  if (!postalOk(c.residential.postalCode, c.residential.country ?? 'ZA')) out.push('Their home postal code (four digits)');
  if (!easyText(c.workAddress.street, 26) || (!easyText(c.workAddress.suburb, 33) && !easyText(c.workAddress.city, 21)) || !postalOk(c.workAddress.postalCode)) out.push('The work address (the business’s, from its details)');
  if (!(c.bank.type >= 0 && c.bank.type <= 7)) out.push('How they’re paid (the account type, or not into a bank account)');
  // The account's details once it's one in South Africa (not cash or cheque, not abroad).
  if (c.bank.type >= 1 && c.bank.type <= 6) {
    if (!/^\d{1,16}$/.test(String(c.bank.number ?? ''))) out.push('Their bank account number (digits)');
    if (!/^\d{6}$/.test(String(c.bank.branch ?? ''))) out.push('Their bank’s branch code (six digits)');
    if (!easyText(c.bank.holder, 49)) out.push('The account holder’s name');
    if (![1, 2, 3].includes(Number(c.bank.relationship))) out.push('Whose account it is (their own, joint or someone else’s)');
  }
  const income = Object.values(c.income).reduce((t, v) => t + Math.floor(Number(v ?? 0) / 100), 0);
  if (income <= 0) out.push('No pay in the period: no certificate is made');
  return out;
}

/**
 * What a certificate lacks that's the employer's to give (the SIC7 code, the work address, a
 * business number): said once, with the employer's details, not again for each employee.
 */
export const FROM_THE_EMPLOYER = /^(The SIC7 code|A business number to reach them|The work address)/;

/** The file, as text (CR LF between records). Problems first: call it only when there are none. */
export function easyfileText(e: EasyfileEmployer, certs: readonly EasyfileCertificate[]): string {
  const rows: string[] = [];
  let codeTotal = 0;
  let amountCents = 0;
  const record = (fields: [number, string | number | null | undefined, 'q' | 'n'][]) => {
    const parts: string[] = [];
    for (const [code, value, how] of fields) {
      if (value == null || value === '') continue;
      parts.push(`${code},${how === 'q' ? `"${value}"` : value}`);
      codeTotal += code;
    }
    parts.push('9999');
    codeTotal += 9999;
    rows.push(parts.join(','));
  };
  const rands = (cents: number) => Math.floor(Math.max(0, cents) / 100);
  const withCents = (cents: number) => (Math.max(0, Math.round(cents)) / 100).toFixed(2);
  const ymd = (iso: string) => iso.replace(/-/g, '');
  // A postal code is letters and digits only, abroad too (a quote or comma in it would break the line).
  const addr = (a: SarsAddress) => ({ unit: easyText(a.unit, 8), complex: easyText(a.complex, 26), no: easyText(a.streetNo, 8), street: easyText(a.street, 26), suburb: easyText(a.suburb, 33), city: easyText(a.city, 21), code: String(a.postalCode ?? '').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 10), country: (a.country || 'ZA').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'ZA' });

  // ---------------------------------------------------------------- the employer
  const ea = addr(e.address);
  const tel = easyPhone(e.businessTel);
  const cell = easyPhone(e.cell);
  record([
    [2010, easyText(e.name, 90), 'q'],
    [2015, e.live ? 'LIVE' : 'TEST', 'q'],
    [2020, compact(e.payeRef), 'n'],
    [2022, e.sdlRef ? compact(e.sdlRef) : null, 'q'],
    [2024, e.uifRef ? compact(e.uifRef) : null, 'q'],
    [2025, easyText(e.contactFirstName, 50), 'q'],
    [2036, easyText(e.contactSurname, 50), 'q'],
    [2038, easyText(e.contactPosition, 50), 'q'],
    [2026, phoneOk(tel) ? tel : null, 'q'],
    [2040, phoneOk(cell) ? cell : null, 'q'],
    [2027, String(e.email ?? '').trim() || null, 'q'],
    [2028, 'OpenWorks IT', 'q'],
    [2029, 'Shap', 'q'],
    [2030, e.transactionYear, 'n'],
    [2031, e.period, 'n'],
    [2082, e.sic7, 'q'],
    [2037, 'N', 'q'],
    [2061, ea.unit, 'q'],
    [2062, ea.complex, 'q'],
    [2063, ea.no, 'q'],
    [2064, ea.street, 'q'],
    [2065, ea.suburb, 'q'],
    [2066, ea.city, 'q'],
    [2080, ea.code, 'q'],
    [2081, 'ZA', 'q'],
  ]);

  // ---------------------------------------------------------------- a record per certificate
  for (const c of certs) {
    const irp5 = c.type === 'IRP5';
    const w = addr(c.workAddress);
    const r = addr(c.residential);
    const first2 = easyText(c.firstNames, 90).split(' ').slice(0, 2).join(' ');
    const income = (['3601', '3605', '3606', '3607'] as const).map((k) => [Number(k), rands(Number(c.income[k] ?? 0))] as const).filter(([, v]) => v > 0);
    const gross = income.reduce((t, [, v]) => t + v, 0);
    const paye = Math.max(0, Math.round(c.payeCents));
    const uif = Math.max(0, Math.round(c.uifCents));
    const sdl = Math.max(0, Math.round(c.sdlCents));
    const sa = Boolean(c.idNumber);
    const bank = c.bank.type !== 0 && c.bank.type !== 7;
    const total = (irp5 ? paye : 0) + (e.uifRef ? uif : 0) + (e.sdlRef ? sdl : 0);
    record([
      [3010, c.number, 'q'],
      [3015, c.type, 'q'],
      [3020, 'A', 'q'],
      [3025, c.yearOfAssessment, 'n'],
      [3030, easyText(c.surname, 120), 'q'],
      [3040, first2, 'q'],
      [3050, initialsOf(c.firstNames), 'q'],
      [3060, sa ? compact(c.idNumber!) : null, 'n'],
      [3070, sa ? null : compact(c.passportNumber ?? '').slice(0, 18), 'q'],
      [3075, sa ? null : String(c.passportCountry ?? '').toUpperCase(), 'q'],
      [3080, ymd(c.birthDate), 'n'],
      [3100, c.taxNumber ? compact(c.taxNumber) : null, 'n'],
      [3263, c.sic7, 'q'],
      [3125, String(c.email ?? '').trim() || null, 'q'],
      [3136, easyPhone(c.businessTel), 'q'],
      [3138, c.cell ? easyPhone(c.cell) : null, 'q'],
      [3144, w.unit, 'q'],
      [3145, w.complex, 'q'],
      [3146, w.no, 'q'],
      [3147, w.street, 'q'],
      [3148, w.suburb, 'q'],
      [3149, w.city, 'q'],
      [3150, w.code, 'q'],
      [3151, w.country, 'q'],
      [3170, ymd(c.periodFrom), 'n'],
      [3180, ymd(c.periodTo), 'n'],
      [3195, irp5 ? 'N' : null, 'q'],
      [3200, c.payPeriodsInYear.toFixed(4), 'n'],
      [3210, Math.min(c.payPeriodsWorked, c.payPeriodsInYear).toFixed(4), 'n'],
      [3220, irp5 ? 'N' : null, 'q'],
      [3211, r.unit, 'q'],
      [3212, r.complex, 'q'],
      [3213, r.no, 'q'],
      [3214, r.street, 'q'],
      [3215, r.suburb, 'q'],
      [3216, r.city, 'q'],
      [3217, r.country === 'ZA' ? r.code : r.code || null, 'q'],
      [3285, r.country, 'q'],
      [3279, 'N', 'q'],
      // Postal address: the same as the home address.
      [3288, 1, 'n'],
      [3240, c.bank.type, 'n'],
      [3241, bank ? String(c.bank.number) : null, 'q'],
      [3242, bank ? String(c.bank.branch) : null, 'n'],
      [3243, bank ? easyText(c.bank.bankName, 50) || null : null, 'q'],
      [3244, bank ? easyText(c.bank.branchName, 50) || null : null, 'q'],
      [3245, bank ? easyText(c.bank.holder, 49) : null, 'q'],
      [3246, bank ? c.bank.relationship : null, 'n'],
      ...income.map(([k, v]) => [k, v, 'n'] as [number, number, 'n']),
      // 3699: the taxable gross, the income codes above added up (3696, non-taxable, is none).
      [3699, gross, 'n'],
      [4102, irp5 ? withCents(paye) : null, 'n'],
      // UIF and SDL when the employer is registered for them (then even when nothing: 0.00).
      [4141, e.uifRef ? withCents(uif) : null, 'n'],
      [4142, e.sdlRef ? withCents(sdl) : null, 'n'],
      [4149, irp5 || e.uifRef || e.sdlRef ? withCents(total) : null, 'n'],
      // An IT3(a): no tax taken off because they earn less than the tax threshold (02), or because
      // of the medical scheme fees tax credit (08).
      [4150, irp5 ? null : (c.noTaxReason ?? '02'), 'n'],
    ]);
    // 6030 adds up the amounts under 3601 to 4497: the income codes, 3699, and the tax codes with 4149.
    amountCents += gross * 100 * 2 + total * 2;
  }

  // ---------------------------------------------------------------- the trailer
  const count = rows.length;
  rows.push(`6010,${count},6020,${codeTotal},6030,${(amountCents / 100).toFixed(2)},9999`);
  return `${rows.join('\r\n')}\r\n`;
}

/** Latin-1 bytes (e@syFile reads ISO-8859-1): characters beyond it are already '?'. */
export function latin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out[i] = c <= 0xff ? c : 0x3f;
  }
  return out;
}
