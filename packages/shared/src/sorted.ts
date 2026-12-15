/**
 * The books of a practice that runs Sorted (OpenWorksIT/sorted, its practice software): the
 * patients' side of the books arrives here by itself, day by day (docs/SORTED.md). Sorted keeps the
 * patients' accounts; the accounting is Shap's. In Sorted, the practice manager makes a link
 * (Books → Books settings → Link to Shap) and the owner pastes it here (Accounts → From Sorted).
 * Shap uses it once for a credential, and from then on asks that Sorted for each day's invoices,
 * credit notes, payments and write-offs: documents and money (each invoice with its date and the
 * discipline), never a patient's name, ID or membership number, contact details or diagnosis.
 *
 * Sorted's link has the same shape as Shap's own (its address, then /link# and a code), so
 * `readLink` (link.ts) reads it.
 */

/** The conversation Sorted's side speaks (its SHAP_LINK_API). */
export const SORTED_LINK_API = 1;
/** The most days one request to Sorted covers (it allows 400); fewer keeps each answer small. */
export const SORTED_DAYS_PER_REQUEST = 31;
/** Days already brought in are asked for again this far back, while Sorted's books are open there. */
export const SORTED_LOOK_BACK_DAYS = 60;
/** How often the books are brought up to date by themselves. */
export const SORTED_EVERY_HOURS = 6;

/** How a payment came in, as Sorted says it, and the money account Shap keeps for each. */
export const SORTED_METHODS = ['cash', 'card_terminal', 'card_online', 'eft', 'scheme_eft'] as const;
export type SortedMethod = (typeof SORTED_METHODS)[number];

/**
 * Where each kind of money Sorted records waits until the bank statement shows it arrive: an
 * account of its own for each, so a day's takings are never counted twice and the bank
 * reconciliation books each deposit as a transfer from here (Bank → a line → Transfer).
 */
export const SORTED_MONEY: Record<SortedMethod, { key: string; name: string; code: string; kind: 'cash' | 'other'; line: 'cash' | 'other_current_assets' }> = {
  cash: { key: 'sorted_cash', name: 'Cash taken in Sorted (to bank)', code: '1061', kind: 'cash', line: 'cash' },
  card_terminal: { key: 'sorted_card_terminal', name: 'Card machine takings in Sorted (to be paid in)', code: '1062', kind: 'other', line: 'other_current_assets' },
  card_online: { key: 'sorted_card_online', name: 'Online card payments in Sorted (to be paid in)', code: '1063', kind: 'other', line: 'other_current_assets' },
  eft: { key: 'sorted_eft', name: 'EFTs recorded in Sorted (to match to the bank)', code: '1064', kind: 'other', line: 'cash' },
  scheme_eft: { key: 'sorted_scheme_eft', name: 'Medical aid payments in Sorted (to match to the bank)', code: '1065', kind: 'other', line: 'cash' },
};

/** The patients' accounts, as Sorted keeps them: one debtors account for all of them. */
export const SORTED_DEBTORS = { key: 'sorted_debtors', name: 'Patients’ accounts (Sorted)', code: '1110' } as const;
/** What Sorted wrote off as a bad debt: an expense, its VAT kept in it (docs/SORTED.md). */
export const SORTED_WRITTEN_OFF = { key: 'sorted_written_off', name: 'Patients’ accounts written off (Sorted)', code: '6171' } as const;
/**
 * What a medical scheme didn't pay and the practice accepted (Sorted writes the shortfall off as it
 * posts a remittance): a lower fee, not a bad debt, so it comes off the fees (IFRS for SMEs 23.3;
 * the third edition's variable consideration, 23.26 to 23.31). Its VAT stays in it too.
 */
export const SORTED_SHORTFALLS = { key: 'sorted_shortfalls', name: 'Medical aid shortfalls accepted (Sorted)', code: '4190' } as const;
/** Why Sorted wrote something off, as it says (older Sorteds don't say: a bad debt). */
export const SORTED_WRITE_OFF_KINDS = ['shortfall', 'bad_debt'] as const;
/** Whose account an invoice is on, as Sorted names it to Shap (anything else isn't kept). */
export const SORTED_ACCOUNT_KINDS = ['private', 'medical_aid', 'company'] as const;

/** Sorted's disciplines (its DISCIPLINES): the fees accounts Shap makes. Anything else goes to "Fees (Sorted)". */
export const SORTED_DISCIPLINES = [
  'gp',
  'psychiatry',
  'psychology',
  'counselling',
  'psychometry',
  'psychiatric_nursing',
  'nursing',
  'social_work',
  'occupational_therapy',
  'audiology',
  'physiotherapy',
  'other',
] as const;
/** Sorted's names for its disciplines, where the word alone isn't what a person would write. */
const DISCIPLINE_WORDS: Record<string, string> = { gp: 'GP' };
/** Fees by discipline: an income account each, made the first time a discipline appears ("Psychiatric nursing fees (Sorted)"). */
export const sortedFeesName = (discipline: string) => {
  const d = DISCIPLINE_WORDS[discipline] ?? discipline.replace(/_/g, ' ').trim();
  return d ? `${d[0]!.toUpperCase()}${d.slice(1)} fees (Sorted)` : 'Fees (Sorted)';
};

/** One request's answer (Sorted's booksForShap, modules/books/shap-link.ts). */
export interface SortedBooks {
  api: number;
  from: string;
  to: string;
  owedBeforeCents: number;
  days: SortedDay[];
  invoices: { number: string; date: string; account: string; discipline: string; exclVatCents: number; vatCents: number; vatRateBp: number; totalCents: number }[];
  creditNotes: { number: string; date: string; invoice: string; discipline: string; exclVatCents: number; vatCents: number; totalCents: number }[];
  payments: { id: string; date: string; invoice: string; method: string; amountCents: number }[];
  writeOffs: { id: string; date: string; invoice: string; amountCents: number; kind?: (typeof SORTED_WRITE_OFF_KINDS)[number] }[];
}

/** Sorted's own totals for a day (its dailyTotals): what Shap's entries for the day must come to. */
export interface SortedDay {
  date: string;
  invoiced: number;
  invoicedVat: number;
  credited: number;
  creditedVat: number;
  received: number;
  writtenOff: number;
}

/** Sorted's health answer: where its books stand, nothing more. */
export interface SortedHealth {
  api: number;
  version: string;
  practice: { name: string; vatRegistered: boolean; vatNumber: string; booksLockedTo: string | null; fyEndMonth: number };
  check: { fails: number; warns: number };
}

/** That the figures are the practice's to check: before linking, and beside them once they come in. */
export const SORTED_CHECK_NOTE =
  'Shap reads what Sorted sends as it comes, and checks only that each day comes to Sorted’s own totals. The figures are the practice’s, kept in Sorted: check them, and the VAT201 they go into, with your accountant before you rely on them or file anything. Shap is free software from OpenWorks IT, who aren’t accountants, tax practitioners or auditors, and none of this is advice.';

/** What the owner is told before pasting a link in: each a point on the screen. */
export const SORTED_WHAT_HAPPENS: readonly string[] = [
  'Shap uses the link once, and sends Sorted this business’s name and this Shap’s address, so the practice manager can see who linked. Nothing else goes from here.',
  'From then on Shap asks that Sorted for each day’s invoices, credit notes, payments and write-offs: numbers, dates, amounts, VAT, the kind of account and the discipline. Never a patient’s name, ID or membership number, contact details or diagnosis.',
  'They come into these books by themselves every few hours, from the day you choose: the patients’ accounts, fees by discipline, the VAT on Sorted’s tax invoices (and on this Shap’s VAT201), and the money in accounts of their own until the bank statement shows it arrive.',
  'Nothing dated in a closed month or VAT period comes in: it waits, and this screen says so, until that month is reopened.',
  SORTED_CHECK_NOTE,
  'Unlink whenever you like. What came in stays in the books.',
];
