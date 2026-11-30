// Map the free-text category column of an export (Mint, YNAB, bank exports...) onto OpenBursar's canonical
// keys (lib/categories.ts). Conservative on purpose: only obvious matches; anything else stays null so the
// rules engine / the user can decide. The original text is kept in the transaction's `raw`.
import { CATEGORIES } from "../categories";

// [canonical key, words/phrases that obviously mean it]. First match wins, so order matters.
const RULES: [string, RegExp][] = [
  ["TRANSFER_IN", /^transfers?\s*(in|from)\b|\bincoming transfer\b/],
  ["TRANSFER_OUT", /^transfers?\s*(out|to)\b|\boutgoing transfer\b/],
  ["LOAN_PAYMENTS", /\b(credit card payments?|loan payments?|mortgage( payments?)?|student loan|auto loan|car payment|loans?)\b/],
  ["INCOME", /\b(income|paycheck|payroll|salary|wages?|bonus|interest income|dividends?|deposit|refund|reimbursement)\b/],
  ["BANK_FEES", /\b(bank fees?|service fees?|atm fees?|finance charges?|late fees?|overdraft|fees?( & | and )charges|fees)\b/],
  ["FOOD_AND_DRINK", /\b(food|dining|restaurants?|groceries|grocery|coffee|cafes?|fast food|bars?|alcohol|takeout|supermarkets?)\b/],
  ["RENT_AND_UTILITIES", /\b(rent|utilities|utility|electric(ity)?|water|internet|cable|phone|mobile|gas & electric|sewer|trash)\b/],
  ["TRANSPORTATION", /\b(transport(ation)?|gas|fuel|auto|parking|taxi|ride ?share|public transit|transit|tolls?|uber|lyft|car (service|wash))\b/],
  ["HOME_IMPROVEMENT", /\b(home improvement|home (services|supplies|maintenance)|furnishings|lawn|garden|hardware)\b/],
  ["TRAVEL", /\b(travel|air ?travel|airfare|flights?|hotels?|lodging|vacation|rental car|airlines?)\b/],
  ["MEDICAL", /\b(medical|health(care)?|doctor|dentist|dental|pharmacy|pharmacies|vision|hospital|prescription)\b/],
  ["ENTERTAINMENT", /\b(entertainment|movies?|music|streaming|games?|concerts?|hobbies|amusement|arts?)\b/],
  ["PERSONAL_CARE", /\b(personal care|gym|fitness|hair|spa|beauty|salon|laundry)\b/],
  ["GOVERNMENT_AND_NON_PROFIT", /\b(taxes|tax|government|charity|charitable|donations?|gifts? & donations)\b/],
  ["GENERAL_MERCHANDISE", /\b(shopping|merchandise|clothing|clothes|electronics|books|online shopping|department stores?|general merchandise|household)\b/],
  ["GENERAL_SERVICES", /\b(services?|insurance|education|tuition|childcare|pets?|subscriptions?|professional)\b/],
];

const norm = (s: string) => s.toLowerCase().replace(/[_\-/]+/g, " ").replace(/\s+/g, " ").trim();

export type CategoryGuess = { category: string | null; transfer: boolean };

/** `amount` is signed (negative = out), used to pick TRANSFER_IN vs TRANSFER_OUT for plain "Transfer". */
export function mapCategory(text: string | null | undefined, amount: number): CategoryGuess {
  const raw = (text ?? "").trim();
  if (!raw) return { category: null, transfer: false };
  // Already canonical (our own export, or a Plaid-style label such as FOOD_AND_DRINK).
  const key = raw.toUpperCase().replace(/[\s&-]+/g, "_").replace(/_+/g, "_");
  if (key in CATEGORIES && key !== "UNCATEGORIZED") return { category: key, transfer: key === "TRANSFER_IN" || key === "TRANSFER_OUT" };
  const t = norm(raw);
  if (/^(uncategori[sz]ed|none|n\/a|other|misc(ellaneous)?|unknown)$/.test(t)) return { category: null, transfer: false };
  if (/^(internal )?transfers?$/.test(t)) return { category: amount < 0 ? "TRANSFER_OUT" : "TRANSFER_IN", transfer: true };
  for (const [cat, re] of RULES) {
    if (re.test(t)) {
      const transfer = cat === "TRANSFER_IN" || cat === "TRANSFER_OUT" || /credit card payment/.test(t);
      return { category: cat, transfer };
    }
  }
  return { category: null, transfer: false };
}
