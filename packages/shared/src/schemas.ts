import { lineFits, STATEMENT_LINE_KEYS, type StatementLineKey } from './statement-lines.js';
import { z } from 'zod';

// What a refused request says when a schema has no words of its own, as before zod 4: a field
// left out is "Required", a text that doesn't fit its pattern "Invalid" (zod 4 would say
// "Invalid input: expected string, received undefined" and show the pattern). Global: one zod.
z.config({
  customError: (iss) => (iss.code === 'invalid_type' && iss.input === undefined ? 'Required' : iss.code === 'invalid_format' && iss.format === 'regex' ? 'Invalid' : undefined),
});
import { BUSINESS_TYPES } from './entities.js';
import { clientVatNumberProblem, compact, idNumberProblem, taxNumberProblem } from './ids.js';
import { PURCHASE_VAT_CODES, SALE_VAT_CODES } from './vat.js';
import { bceaAnnualDays, FAMILY_REASONS, LEAVE_KINDS, type FamilyReason } from './leave.js';
import { VAT_CATEGORIES } from './tax.js';
import {
  ACCOUNT_TYPES,
  ASSET_CATEGORIES,
  CATEGORY_KINDS,
  LINE_CATEGORIES,
  PAYMENT_METHODS,
  PROJECT_STATUSES,
  QUOTE_STATUSES,
  ROLES,
  SOURCE_KINDS,
  WORKER_KINDS,
} from './enums.js';

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-03-31')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'Not a real date');
export const uuid = z.string().uuid();
const cents = z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00);
const positiveCents = z.number().int().min(0).max(1_000_000_000_00);
const text = (max = 200) => z.string().trim().max(max);
const optionalUuid = uuid.nullable().optional();
/** A reference number: tidied (spaces out), then checked for its shape (ids.ts). */
const refNumber = (problem: (v: string) => string | null, max = 30) =>
  text(max)
    .default('')
    .transform((v) => compact(v))
    .superRefine((v, ctx) => {
      const p = problem(v);
      if (p) ctx.addIssue({ code: 'custom', message: p });
    });
/**
 * A number already on file that isn't being changed: kept as it is, so an old record that
 * predates the checks can still be edited (the screen shows what's wrong with it).
 */
export const keptNumber = (max = 30) => text(max).default('').transform((v) => compact(v));

export const loginInput = z.object({
  email: z.string().trim().toLowerCase().email('Enter your email address'),
  password: z.string().min(1, 'Enter your password').max(200),
});

export const userInput = z.object({
  name: text(100).min(1, 'Name is needed'),
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  role: z.enum(ROLES),
  /** Staff: the profile they're on (none: only what's ticked for them). */
  profileId: z.string().uuid().nullable().optional(),
  /** Staff: everything they should be able to do (the profile's, changed for them). Stored as what differs from the profile. */
  access: z.array(z.string().max(40)).max(100).optional(),
  password: z.string().min(10, 'At least 10 characters').max(200).optional(),
  active: z.boolean().optional(),
  /** Changing your own email or password: your current password, in case someone else has your session. */
  currentPassword: z.string().max(200).optional(),
});

export const profileInput = z.object({
  name: text(60).min(1, 'Give the profile a name'),
  access: z.array(z.string().max(40)).max(100).default([]),
});

/** At most this many people at once, in setup (Shap Accountant's team step). */
export const TEAM_MAX = 50;
/** A practice's people, from setup: its profiles and a sign-in for each person, on one of them. */
export const teamInput = z.object({
  profiles: z.array(profileInput).max(12).default([]),
  people: z
    .array(
      z.object({
        name: text(100).min(1, 'Name is needed'),
        email: z.string().trim().toLowerCase().email('Enter a valid email'),
        password: z.string().min(10, 'At least 10 characters').max(200),
        profile: text(60).min(1, 'Choose a profile'),
      }),
    )
    .min(1, 'Add someone, or skip this step for now')
    .max(TEAM_MAX),
});

export const settingsInput = z.object({
  companyName: text(120).min(1, 'Company name is needed'),
  tradingName: text(120).default(''),
  regNumber: text(60).default(''),
  vatNumber: text(30).default(''),
  address: text(400).default(''),
  phone: text(40).default(''),
  email: z.string().trim().max(120).default(''),
  website: text(120).default(''),
  bankDetails: text(600).default(''),
  businessType: z.enum(BUSINESS_TYPES).default('company'),
  /** A non-profit company that SARS has approved as a public benefit organisation (tax-exempt). */
  approvedPbo: z.boolean().default(false),
  features: z.record(z.string(), z.boolean()).default({}),
  /** Casual ("Howzit, lekker") or formal words in the app. */
  tone: z.enum(['casual', 'formal']).default('casual'),
  watermark: z.boolean().default(true),
  /** What the business does (setup.ts INDUSTRIES), for the defaults and, if allowed, anonymous counts. */
  industry: text(40).default(''),
  /** May the app tell OpenWorks, anonymously, what kind of business uses it. */
  usageConsent: z.boolean().default(false),
  /** May the app share, anonymously, what the trade’s standard items cost (market.ts). On unless switched off (left unchanged when not sent). */
  marketConsent: z.boolean().optional(),
  /** The owner has been told about sharing market rates (left unchanged when not sent). */
  marketNoticeSeen: z.boolean().optional(),
  /** Registered for the Skills Development Levy (payroll expected over R500 000 in the next 12 months). */
  sdl: z.boolean().default(false),
  /** The business's income tax reference number (on the IRP6, ITR14 or ITR12, and the EMP501). */
  taxNumber: text(20).default(''),
  /** Registered with SARS as an employer (PAYE), and the reference (7…). */
  payeRegistered: z.boolean().nullable().optional(),
  payeRef: text(20).default(''),
  /** A company's or CC's date of incorporation (its registration certificate): CIPC's annual return dates. Left unchanged when not sent. */
  incorporatedOn: isoDate.nullable().optional(),
  /** Registered with the Compensation Fund (COIDA) as an employer: a return of earnings each year. Left unchanged when not sent. */
  coidaRegistered: z.boolean().nullable().optional(),
  /** Registered for UIF, and the employer reference (1234567/8, or SARS's U…). */
  uifRegistered: z.boolean().nullable().optional(),
  uifRef: text(20).default(''),
  /** The version of the terms of use the owner accepted (terms.ts). Left unchanged when not sent. */
  termsVersion: text(20).optional(),
  /** The usual card payment link (Yoco, SnapScan…), printed on invoices. */
  payLink: z.string().trim().max(500).refine((v) => !v || /^https:\/\//.test(v), 'A payment link starts with https://').default(''),
  setupDone: z.boolean().optional(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #e8731c').default('#e8731c'),
  logoLayout: z.object({ zoom: z.number().min(0.2).max(5), x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }).partial().default({}),
  vatRegistered: z.boolean().default(false),
  vatRateBp: z.number().int().min(0).max(5000).default(1500),
  fyEndMonth: z.number().int().min(1).max(12).default(2),
  invoicePrefix: text(12).default(''),
  invoiceNext: z.number().int().min(1).max(10_000_000),
  invoicePad: z.number().int().min(0).max(8).default(0),
  quotePrefix: text(12).default('Q'),
  quoteNext: z.number().int().min(1).max(10_000_000),
  quotePad: z.number().int().min(0).max(8).default(4),
  creditPrefix: text(10).default('CN'),
  creditNext: z.number().int().min(1).max(10_000_000).default(1),
  creditPad: z.number().int().min(0).max(8).default(4),
  proformaPrefix: text(10).default('PF'),
  proformaNext: z.number().int().min(1).max(10_000_000).default(1),
  /** PayShap: the ShapID or cellphone number clients pay to. */
  payshapId: text(80).default(''),
  vatCategory: z.enum(VAT_CATEGORIES).default('B'),
  turnoverTax: z.boolean().default(false),
  /** The usual hourly rate for time not on a job (or a job without its own rate). */
  hourlyRateCents: positiveCents.default(0),
  paymentDays: z.number().int().min(0).max(365).default(7),
  quoteValidDays: z.number().int().min(0).max(365).default(30),
  invoiceTerms: text(2000).default(''),
  quoteTerms: text(2000).default(''),
  defaultReceiptSourceId: optionalUuid,
  defaultWageSourceId: optionalUuid,
  defaultCostSourceId: optionalUuid,
  defaultBrandId: optionalUuid,
  lockDate: isoDate.nullable().optional(),
  markupBp: z.number().int().min(0).max(100000).default(0),
});
export type SettingsInput = z.infer<typeof settingsInput>;

export const clientInput = z.object({
  code: text(30).default(''),
  name: text(150).min(1, 'Name is needed'),
  contactPerson: text(120).default(''),
  email: z.string().trim().max(150).default(''),
  phone: text(40).default(''),
  address: text(400).default(''),
  /** Needed on a full tax invoice (over R5 000) when the client is a VAT vendor. A client abroad's starts with their country code. */
  vatNumber: refNumber(clientVatNumberProblem),
  notes: text(2000).default(''),
  active: z.boolean().default(true),
  brandId: optionalUuid,
});

export const projectInput = z.object({
  name: text(150).min(1, 'Give the job a name'),
  clientId: optionalUuid,
  status: z.enum(PROJECT_STATUSES).default('active'),
  siteAddress: text(300).default(''),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
  estLabourCents: positiveCents.default(0),
  estMaterialsCents: positiveCents.default(0),
  estDemoCents: positiveCents.default(0),
  notes: text(4000).default(''),
  brandId: optionalUuid,
  hourlyRateCents: positiveCents.default(0),
});

export const workerInput = z.object({
  name: text(100).min(1, 'Name is needed'),
  kind: z.enum(WORKER_KINDS).default('permanent'),
  dayRateCents: positiveCents.default(0),
  allowanceCents: positiveCents.default(0),
  phone: text(40).default(''),
  notes: text(2000).default(''),
  active: z.boolean().default(true),
});

/** One or more workers on the same day. Either a project or a general work type (or neither: to allocate later). */
export const labourBatchInput = z.object({
  date: isoDate,
  projectId: optionalUuid,
  workTypeId: optionalUuid,
  note: text(300).default(''),
  entries: z
    .array(
      z.object({
        workerId: uuid,
        days: z.number().min(0).max(31).default(1),
        wageCents: positiveCents,
        allowanceCents: positiveCents.default(0),
      }),
    )
    .min(1, 'Pick at least one worker'),
});

export const labourEntryInput = z.object({
  date: isoDate,
  workerId: uuid,
  projectId: optionalUuid,
  workTypeId: optionalUuid,
  days: z.number().min(0).max(31),
  wageCents: positiveCents,
  allowanceCents: positiveCents.default(0),
  note: text(300).default(''),
});

export const allocateInput = z.object({
  ids: z.array(uuid).min(1).max(2000),
  projectId: optionalUuid,
  workTypeId: optionalUuid,
});

export const wagePaymentInput = z.object({
  date: isoDate,
  workerId: uuid,
  amountCents: cents.refine((v) => v !== 0, 'Enter an amount'),
  sourceId: uuid,
  note: text(300).default(''),
});

export const savingsInput = z.object({
  date: isoDate,
  workerId: uuid,
  amountCents: cents.refine((v) => v !== 0, 'Enter an amount'),
  note: text(300).default(''),
});

export const costInput = z.object({
  date: isoDate,
  description: text(200).min(1, 'What was it?'),
  amountCents: cents.refine((v) => v !== 0, 'Enter the amount'),
  vatCents: cents.default(0),
  /** What VAT was on it (vat.ts): only standard-rated VAT is claimed. */
  vatCode: z.enum(PURCHASE_VAT_CODES).default('standard'),
  supplier: text(120).default(''),
  categoryId: uuid,
  /** null = not captured yet: you'll say later which account or card paid it. */
  sourceId: uuid.nullable(),
  projectId: optionalUuid,
  note: text(1000).default(''),
  receiptId: optionalUuid,
  plannedItemId: optionalUuid,
  /** A supplier's bill to pay later: its number and when it's due. */
  billNumber: text(60).default(''),
  dueDate: isoDate.nullable().default(null),
});

export const attachmentInput = z.object({
  filename: text(200).min(1),
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  dataBase64: z.string().min(10).max(8_000_000),
});

export const plannedItemInput = z.object({
  description: text(200).min(1, 'Describe the item'),
  qty: z.number().min(0).max(1_000_000).default(1),
  unit: text(20).default(''),
  unitCostCents: positiveCents.default(0),
  supplier: text(120).default(''),
  category: z.enum(['materials', 'demo']).default('materials'),
  note: text(300).default(''),
});

export const documentLineInput = z.object({
  category: z.enum(LINE_CATEGORIES).default('labour'),
  description: text(1000).min(1, 'Describe the line'),
  qty: z.number().min(-1_000_000).max(1_000_000).default(1),
  unit: text(20).default(''),
  unitPriceCents: cents,
  /** What kind of supply the line is (vat.ts): standard-rated unless said otherwise. */
  vatCode: z.enum(SALE_VAT_CODES).default('standard'),
  /** The item sold (a stocked one moves stock when the invoice is issued). */
  itemId: optionalUuid,
});

export const documentInput = z.object({
  /** When the screen last loaded the document: a save from an out-of-date screen is refused. */
  // A timestamp: text over HTTP, but a Date when the phone's engine is called directly.
  expectUpdatedAt: z.union([z.string().max(40), z.date()]).optional(),
  brandId: optionalUuid,
  projectId: optionalUuid,
  clientId: optionalUuid,
  issueDate: isoDate,
  dueDate: isoDate.nullable().optional(),
  title: text(200).default(''),
  notes: text(4000).default(''),
  terms: text(4000).default(''),
  lines: z.array(documentLineInput).max(300).default([]),
  /** Prices typed including VAT (the total is then exactly what was typed), or excluding it. */
  /** Prices typed including VAT. Left out when changing a document: it stays as it was. */
  pricesIncludeVat: z.boolean().optional(),
  number: text(30).optional(),
  /** Deposit asked for up front: a percentage (basis points) or a fixed amount, not both. */
  depositBp: z.number().int().min(1).max(10000).nullable().default(null),
  depositCents: z.number().int().min(1).max(1_000_000_000_00).nullable().default(null),
  depositShowBalance: z.boolean().default(true),
  /** A card payment link for this invoice (blank: the business's usual one). */
  payLink: z.string().trim().max(500).refine((v) => !v || /^https:\/\//.test(v), 'A payment link starts with https://').default(''),
  /** A quote that asks to be paid up front: titled "Pro-forma invoice". */
  proforma: z.boolean().default(false),
  /** For a credit note: the invoice it reduces, and why. */
  creditedInvoiceId: optionalUuid,
  creditReason: text(300).default(''),
}).refine((d) => !(d.depositBp && d.depositCents), { message: 'Give the deposit as a percentage or an amount, not both', path: ['depositCents'] });

/** Delinquent: write off what's left on an invoice (the client won't pay the rest). */
export const writeOffInput = z.object({
  date: isoDate,
  reason: text(300).default(''),
});

export const quoteStatusInput = z.object({ status: z.enum(QUOTE_STATUSES) });

export const receiptInput = z.object({
  date: isoDate,
  amountCents: cents.refine((v) => v !== 0, 'Enter the amount'),
  sourceId: uuid,
  method: z.enum(PAYMENT_METHODS).default('eft'),
  reference: text(120).default(''),
  note: text(300).default(''),
});

export const accountInput = z
  .object({
    code: text(10).min(1, 'Give it a code, e.g. 6200'),
    name: text(120).min(1, 'Name is needed'),
    type: z.enum(ACCOUNT_TYPES),
    /** Where it shows on the financial statements (statement-lines.ts); left out, Shap picks by type. */
    statementLine: z.enum(STATEMENT_LINE_KEYS as [StatementLineKey, ...StatementLineKey[]]).optional(),
    active: z.boolean().default(true),
  })
  .refine((a) => !a.statementLine || lineFits(a.statementLine, a.type), { message: 'That line of the financial statements doesn’t fit this kind of account', path: ['statementLine'] });

export const sourceInput = z.object({
  name: text(80).min(1, 'Name is needed'),
  kind: z.enum(SOURCE_KINDS),
  accountId: uuid,
  active: z.boolean().default(true),
  /** Keep this account's monthly bank statement (PDF) on file, from this month on. */
  statementsRequired: z.boolean().default(false),
  statementsFrom: isoDate.nullable().default(null),
});

export const statementFileInput = z.object({
  sourceId: uuid,
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Choose the month'),
  filename: text(200).min(1),
  mime: z.literal('application/pdf', { message: 'Upload the statement as a PDF' }),
  dataBase64: z.string().min(10).max(8_000_000),
});

export const categoryInput = z.object({
  name: text(80).min(1, 'Name is needed'),
  kind: z.enum(CATEGORY_KINDS),
  accountId: uuid,
  active: z.boolean().default(true),
});

export const workTypeInput = z.object({
  name: text(80).min(1, 'Name is needed'),
  active: z.boolean().default(true),
});

export const journalInput = z.object({
  date: isoDate,
  description: text(300).min(1, 'Say what this journal is for'),
  reference: text(60).default(''),
  lines: z
    .array(
      z.object({
        accountId: uuid,
        debitCents: positiveCents.default(0),
        creditCents: positiveCents.default(0),
        memo: text(200).default(''),
      }),
    )
    .min(2, 'A journal needs at least two lines')
    .max(1000, 'A journal takes up to 1 000 lines: split a longer one into journals that each balance'),
});

export const assetInput = z.object({
  name: text(150).min(1, 'Name is needed'),
  category: z.enum(ASSET_CATEGORIES).default('tools'),
  purchaseDate: isoDate,
  costCents: positiveCents.refine((v) => v > 0, 'Enter the cost'),
  sourceId: optionalUuid,
  costId: optionalUuid,
  lifeMonths: z.number().int().min(1).max(600).default(36),
  residualCents: positiveCents.default(0),
  disposedOn: isoDate.nullable().optional(),
  disposalProceedsCents: positiveCents.default(0),
  /** VAT vendors: the VAT in what it sold for (output VAT on a sale of the business's assets). */
  disposalVatCents: positiveCents.default(0),
  disposalSourceId: optionalUuid,
  /** VAT vendors, bought straight from an account: the VAT on the purchase (cost is before VAT). */
  vatCents: positiveCents.default(0),
  /** A motor car (sedan, station wagon, minibus, double cab): no VAT back on it, none charged when it's sold. */
  inputVatDenied: z.boolean().default(false),
  notes: text(1000).default(''),
});

export const balanceCheckInput = z.object({
  accountId: uuid,
  date: isoDate,
  statementBalanceCents: cents,
  note: text(300).default(''),
});

export const brandInput = z.object({
  name: text(80).min(1, 'Give the trading name'),
  legalLine: text(200).default(''),
  email: z.string().trim().max(150).default(''),
  phone: text(40).default(''),
  website: text(120).default(''),
  address: text(400).default(''),
  bankDetails: text(600).default(''),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #e8731c').default('#e8731c'),
  active: z.boolean().default(true),
  logoLayout: z.object({ zoom: z.number().min(0.2).max(5), x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }).partial().default({}),
});

export const assignSourceInput = z.object({
  ids: z.array(uuid).min(1).max(5000),
  sourceId: uuid,
});

/** Accountant's figures for a closed year: natural signs (income, liabilities and equity positive). */
export const yearEndInput = z.object({
  fyEnd: isoDate,
  note: text(500).default(''),
  lock: z.boolean().default(true),
  figures: z.array(z.object({ accountId: uuid, amountCents: cents })).max(500),
});

export const taxEstimateInput = z.object({
  fyEnd: isoDate,
  period: z.number().int().min(1).max(3),
  asAt: isoDate,
  note: text(1000).default(''),
  lines: z
    .array(
      z.object({
        accountId: uuid.nullable(),
        name: text(120),
        type: z.enum(['income', 'cost_of_sales', 'expense']),
        actualCents: cents,
        projectedCents: cents,
      }),
    )
    .max(300),
  assessedLossCents: positiveCents.default(0),
  paidCents: positiveCents.default(0),
  /** On the small business corporation table (s12E); left out, as the business said in Settings. */
  sbc: z.boolean().optional(),
  /** Who pays (set by the server from the kind of business; entities.ts). */
  kind: z.enum(['company', 'individual', 'trust', 'npc', 'partners']).default('company'),
  ageBand: z.enum(['under65', '65to74', '75plus']).default('under65'),
  otherIncomeCents: positiveCents.default(0),
  retirementCents: positiveCents.default(0),
  /** Individuals: PAYE taken off a salary this year (it counts toward the year's tax). */
  payeCents: positiveCents.default(0),
});

// ---------------------------------------------------------------- payroll and dividends
/** An address as SARS's e@syFile file takes it (packages/shared easyfile.ts). */
export const sarsAddressInput = z.object({
  unit: text(8).default(''),
  complex: text(26).default(''),
  streetNo: text(8).default(''),
  street: text(26).default(''),
  suburb: text(33).default(''),
  city: text(21).default(''),
  postalCode: text(10).default(''),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Two letters, like ZA').default('ZA'),
});

/** The employer's details for the e@syFile file: the contact person, SIC7 code and street address. */
export const sarsEmployerInput = z.object({
  contactFirstName: text(50).default(''),
  contactSurname: text(50).default(''),
  contactPosition: text(50).default(''),
  businessTel: text(20).default(''),
  cell: text(20).default(''),
  email: z.string().trim().max(70).default(''),
  sic7: z.string().trim().regex(/^(\d{5})?$/, 'A SIC7 code is five digits').default(''),
  address: sarsAddressInput.prefault({}),
});
export type SarsEmployerInput = z.infer<typeof sarsEmployerInput>;

/** An employee's details for their tax certificate in the e@syFile file. */
export const employeeTaxDetailsInput = z.object({
  surname: text(120).default(''),
  firstNames: text(90).default(''),
  /** For a passport (an ID number has the date of birth in it). */
  passportCountry: z.string().trim().toUpperCase().regex(/^([A-Z]{3})?$/, 'Three letters, like ZWE').default(''),
  birthDate: isoDate.nullable().default(null),
  cell: text(20).default(''),
  email: z.string().trim().max(70).default(''),
  residential: sarsAddressInput.prefault({}),
  /** 0 not paid by EFT, 1 current, 2 savings, 3 transmission, 4 bond, 5 credit card, 6 subscription share, 7 foreign. */
  bankType: z.number().int().min(0).max(7).nullable().default(null),
  bankNumber: z.string().trim().regex(/^\d{0,16}$/, 'Digits only').default(''),
  bankBranch: z.string().trim().regex(/^(\d{6})?$/, 'A branch code is six digits').default(''),
  bankName: text(50).default(''),
  bankHolder: text(49).default(''),
  bankRelationship: z.number().int().min(1).max(3).nullable().default(null),
});
export type EmployeeTaxDetailsInput = z.infer<typeof employeeTaxDetailsInput>;

export const employeeInput = z.object({
  name: text(120).min(1, 'Give the employee’s name'),
  /** The 13-digit ID number (or a passport number): needed on the IRP5. */
  idNumber: refNumber(idNumberProblem, 20),
  /** The employee's income tax number: SARS enforces it on the EMP501. */
  taxNumber: refNumber(taxNumberProblem, 20),
  isDirector: z.boolean().default(false),
  salaryCents: positiveCents,
  ageBand: z.enum(['under65', '65to74', '75plus']).default('under65'),
  medicalMembers: z.number().int().min(0).max(20).default(0),
  uif: z.boolean().default(true),
  startDate: isoDate,
  endDate: isoDate.nullable().default(null),
  bankDetails: text(300).default(''),
  active: z.boolean().default(true),
  /** Leave (packages/shared leave.ts): the days worked in a usual week, the annual and family responsibility leave in a cycle. */
  leaveDaysPerWeek: z.number().min(0.5, 'Give the days they work in a usual week').max(7, 'A week has seven days').default(5),
  /** Null: the BCEA's three weeks for the days they work. */
  annualLeaveDays: z.number().min(0).max(366).nullable().default(null),
  familyLeaveDays: z.number().min(0).max(30).default(3),
  /** When Shap's leave records start, if after the start date, and what was owed or taken by then. */
  leaveFrom: isoDate.nullable().default(null),
  leaveOpeningAnnual: z.number().min(-366).max(366).default(0),
  leaveOpeningSick: z.number().min(0).max(366).default(0),
  leaveOpeningFamily: z.number().min(0).max(30).default(0),
  /** The owner says the openings above are what was owed and taken then (even nothing): Leave stops asking. */
  leaveOpeningGiven: z.boolean().optional(),
  /** For their tax certificate (e@syFile): left as it is when not sent. */
  taxDetails: employeeTaxDetailsInput.optional(),
});
/** What's wrong with an employee's leave terms: less annual leave than the BCEA's three weeks (s20(2)), or records starting before they did. */
export function employeeLeaveProblem(e: { leaveDaysPerWeek: number; annualLeaveDays: number | null; leaveFrom: string | null; startDate: string }): string | null {
  const least = bceaAnnualDays(e.leaveDaysPerWeek);
  if (e.annualLeaveDays != null && e.annualLeaveDays < least) return `The BCEA gives at least three weeks’ annual leave a year: ${least} working days for ${e.leaveDaysPerWeek} days a week`;
  if (e.leaveFrom && e.leaveFrom < e.startDate) return 'Leave records start on or after the day they started';
  return null;
}
export type EmployeeInput = z.infer<typeof employeeInput>;

/** Leave taken (or, for annual leave, added or taken off by an adjustment with its reason). */
export const leaveInput = z
  .object({
    employeeId: uuid,
    kind: z.enum(LEAVE_KINDS),
    adjustment: z.boolean().default(false),
    fromDate: isoDate,
    toDate: isoDate,
    days: z.number().min(-366).max(366),
    paid: z.boolean().optional(),
    /** Sick leave: a medical certificate was handed in (s23). */
    certificate: z.boolean().default(false),
    /** Family responsibility leave: why (s27(2)). */
    reason: z.enum(['', ...(Object.keys(FAMILY_REASONS) as FamilyReason[])]).default(''),
    note: text(300).default(''),
  })
  .superRefine((l, ctx) => {
    if (l.toDate < l.fromDate) ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'The last day is before the first' });
    if (l.adjustment) {
      if (l.kind !== 'annual') ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Only annual leave is adjusted: record other leave as taken' });
      if (l.days === 0) ctx.addIssue({ code: 'custom', path: ['days'], message: 'Give the days added (or, with a minus, taken off)' });
      if (!l.note.trim()) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Say why: an adjustment needs its reason' });
    } else if (l.days <= 0) ctx.addIssue({ code: 'custom', path: ['days'], message: 'Give the working days taken' });
    if (l.kind === 'family' && !l.adjustment && !l.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Say what it was for: a sick child, or a death in the family' });
  });
export type LeaveInput = z.infer<typeof leaveInput>;

export const payRunInput = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Choose the month'),
  payDate: isoDate,
  sourceId: uuid,
});

export const payLineInput = z.object({
  salaryCents: positiveCents,
  /** Overtime and commission: regular pay, taxed with the salary. */
  overtimeCents: positiveCents.default(0),
  commissionCents: positiveCents.default(0),
  /** A bonus or other once-off payment. */
  extraCents: positiveCents.default(0),
  note: text(200).default(''),
  /** Annual leave paid out on leaving (s40): null for the days Shap works out from the leave records. */
  leavePaidOutDays: z.number().min(0).max(366).nullable().default(null),
});

export const dividendInput = z.object({
  declaredOn: isoDate,
  paidOn: isoDate.nullable().default(null),
  shareholder: text(120).min(1, 'Who is it paid to?'),
  grossCents: positiveCents.refine((c) => c > 0, 'Enter the dividend'),
  /** The shareholder is a South African company: no dividends tax. */
  exempt: z.boolean().default(false),
  /** Trusts: this year's income, to a beneficiary who is a South African resident (taxed in their hands). */
  conduit: z.boolean().default(true),
  sourceId: uuid.nullable().default(null),
  note: text(300).default(''),
});

/** What SARS's statements of account are kept for: VAT, PAYE (the employer's statement, EMPSA) and income tax. */
export const SARS_STATEMENT_KINDS = ['vat', 'paye', 'income_tax'] as const;
export type SarsStatementKind = (typeof SARS_STATEMENT_KINDS)[number];
export const SARS_STATEMENT_WORDS: Record<SarsStatementKind, string> = { vat: 'VAT', paye: 'PAYE, UIF and SDL (EMPSA)', income_tax: 'Income tax' };

/**
 * A SARS statement of account, as read off eFiling: its date, the balance it shows (owed to SARS;
 * a credit SARS owes, negative) and the last period on it (a VAT period's last day, a PAYE month's
 * last day, a year of assessment's last day).
 */
export const sarsStatementInput = z.object({
  kind: z.enum(SARS_STATEMENT_KINDS),
  statementDate: isoDate,
  balanceCents: cents,
  lastPeriod: isoDate,
  note: text(300).default(''),
});
export type SarsStatementInput = z.infer<typeof sarsStatementInput>;

export const sarsPaymentInput = z.object({
  /** EMP201 (PAYE, UIF, SDL), dividends tax, or provisional tax (IRP6: paid towards the year's income tax). */
  kind: z.enum(['emp201', 'dwt', 'irp6']),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose the month'),
  date: isoDate,
  amountCents: positiveCents,
  sourceId: uuid,
  reference: text(60).default(''),
});

export const billPaymentInput = z.object({
  date: isoDate,
  amountCents: cents.refine((v) => v > 0, 'Enter the amount'),
  sourceId: uuid,
  note: text(300).default(''),
});

/** A supplier's credit note taken off one of their bills. */
export const billCreditInput = z.object({
  date: isoDate,
  creditId: uuid,
  amountCents: cents.refine((v) => v > 0, 'Enter the amount'),
});

export const tripInput = z.object({
  date: isoDate,
  fromPlace: text(200).default(''),
  toPlace: text(200).default(''),
  reason: text(300).default(''),
  km: z.number().min(0).max(5000),
  business: z.boolean().default(true),
  projectId: optionalUuid,
  clientId: optionalUuid,
});

export const logbookYearInput = z.object({
  vehicle: text(120).default(''),
  odometerStart: z.number().min(0).max(5_000_000).nullable().default(null),
  odometerEnd: z.number().min(0).max(5_000_000).nullable().default(null),
});

export const timeEntryInput = z.object({
  projectId: optionalUuid,
  startedAt: z.string().datetime({ offset: true }),
  endedAt: z.string().datetime({ offset: true }).nullable().default(null),
  note: text(300).default(''),
});

// ---------------------------------------------------------------- sales and stock (docs/SALES_AND_STOCK.md)
const qty = z.number().gt(0, 'A quantity more than nothing').max(1_000_000);

export const saleLineInput = z.object({
  itemId: optionalUuid,
  description: text(300).min(1, 'Describe what was sold'),
  qty,
  unit: text(20).default(''),
  /** As typed, including VAT or not as the sale says. Negative for a discount line. */
  unitPriceCents: cents,
  vatCode: z.enum(SALE_VAT_CODES).default('standard'),
  category: z.enum(LINE_CATEGORIES).default('goods'),
});

/** A sale at the counter, paid on the spot. With a client it's an invoice paid at once. */
export const saleInput = z.object({
  date: isoDate,
  sourceId: uuid,
  method: z.enum(PAYMENT_METHODS).default('cash'),
  reference: text(80).default(''),
  /** Prices as on the shelf, VAT included (usual at a counter), or excluding it. */
  pricesIncludeVat: z.boolean().default(true),
  customerName: text(120).default(''),
  clientId: optionalUuid,
  note: text(500).default(''),
  lines: z.array(saleLineInput).min(1, 'Add something to sell').max(200),
});

/** A sale made into an invoice afterwards: the client's details on it, the amounts as they were. */
export const saleCustomerInput = z.object({ clientId: uuid });

/**
 * Goods back on a sale or an invoice: a credit note for what's returned, the money paid out (a
 * refund), or, on an invoice still owed, taken off what's owed.
 */
export const refundInput = z.object({
  date: isoDate,
  money: z.enum(['paid_out', 'off_owing']).default('paid_out'),
  /** Where the money was paid out of (a refund). */
  sourceId: optionalUuid,
  method: z.enum(PAYMENT_METHODS).default('cash'),
  reference: text(80).default(''),
  reason: text(300).min(2, 'Say why it’s refunded (it goes on the credit note)'),
  lines: z
    .array(z.object({ lineId: uuid, qty, restock: z.boolean().default(true) }))
    .min(1, 'Choose what’s being returned')
    .max(200),
});

export const itemInput = z.object({
  description: text(200).min(1, 'Name the item'),
  sku: text(40).default(''),
  category: z.enum(LINE_CATEGORIES).default('goods'),
  unit: text(20).default(''),
  unitPriceCents: positiveCents.default(0),
  priceIncludesVat: z.boolean().default(true),
  vatCode: z.enum(SALE_VAT_CODES).default('standard'),
  stocked: z.boolean().default(false),
  reorderLevel: z.number().min(0).max(1_000_000).default(0),
  active: z.boolean().default(true),
});

/** Stock already on hand when an item starts being tracked. */
export const openingStockInput = z.object({
  date: isoDate,
  qty,
  unitCostCents: positiveCents,
  /** Already in the books as a cost (bought before), or part of the opening balances moved in. */
  from: z.enum(['costs', 'opening_balances']).default('costs'),
  reason: text(300).default(''),
});

/** A supplier's invoice for stock: what was invoiced, and what arrived. */
export const stockPurchaseInput = z.object({
  date: isoDate,
  supplier: text(120).min(1, 'Who is the supplier?'),
  reference: text(60).default(''),
  /** Where it was paid from, or the bills account (paid later). */
  sourceId: uuid,
  dueDate: isoDate.nullable().optional(),
  receiptId: optionalUuid,
  note: text(500).default(''),
  lines: z
    .array(
      z.object({
        itemId: uuid,
        qtyInvoiced: qty,
        /** Less than invoiced: short supplied (a claim against the supplier). Left out: all of it. */
        qtyReceived: z.number().min(0).max(1_000_000).optional(),
        /** Per unit, excluding VAT. */
        unitCostCents: positiveCents,
        vatCode: z.enum(['standard', 'zero', 'exempt', 'no_vat', 'not_claimable']).default('standard'),
      }),
    )
    .min(1, 'Add what was bought')
    .max(200),
  /** The VAT on the supplier's invoice, if it differs from Shap's sum by their rounding (a cent or two). */
  vatCents: positiveCents.optional(),
});

/** Stock sent back to the supplier: received in bad order, or the wrong item. */
export const stockReturnInput = z.object({
  date: isoDate,
  supplier: text(120).min(1, 'Who is it going back to?'),
  /** The purchase it came in on (its cost per unit is what the supplier owes back). */
  costId: optionalUuid,
  itemId: uuid,
  qty,
  reason: text(300).min(2, 'Say why it’s going back'),
});

/** A supplier's credit note: what it settles of the claims against them. */
export const supplierCreditInput = z.object({
  date: isoDate,
  supplier: text(120).min(1, 'Which supplier?'),
  reference: text(60).default(''),
  /** Where the money goes: the bills account (less owed) or back into the bank. */
  sourceId: uuid,
  /** What they credited, including VAT, and the VAT on it. */
  amountCents: positiveCents.refine((v) => v > 0, 'How much did they credit?'),
  vatCents: positiveCents.default(0),
  vatCode: z.enum(['standard', 'zero', 'exempt', 'no_vat', 'not_claimable']).default('standard'),
  /** The claims it settles, oldest first; anything beyond them is a discount on stock bought. */
  claimIds: z.array(uuid).max(100).default([]),
  /** Taken off what's owed to them: the bill it comes off (with "Not paid yet"). */
  billId: optionalUuid,
  note: text(500).default(''),
});

export const claimWriteOffInput = z.object({ date: isoDate, reason: text(300).min(2, 'Say why it’s written off') });

/** A count of what's on the shelf: each difference corrected, with why. */
export const stockTakeInput = z.object({
  date: isoDate,
  note: text(500).default(''),
  lines: z
    .array(z.object({ itemId: uuid, countedQty: z.number().min(0).max(1_000_000), reason: text(300).default('') }))
    .min(1, 'Count at least one item')
    .max(5000),
});
