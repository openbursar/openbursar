// Canonical categories (Plaid personal-finance-category primaries) with fixed chart slots (ui-design §2).
export const CATEGORIES: Record<string, { label: string; slot: number | null }> = {
  FOOD_AND_DRINK: { label: "Food & drink", slot: 1 },
  GENERAL_MERCHANDISE: { label: "Shopping", slot: 2 },
  RENT_AND_UTILITIES: { label: "Rent & utilities", slot: 3 },
  TRANSPORTATION: { label: "Transportation", slot: 4 },
  ENTERTAINMENT: { label: "Entertainment", slot: 5 },
  TRAVEL: { label: "Travel", slot: 6 },
  MEDICAL: { label: "Medical", slot: 7 },
  LOAN_PAYMENTS: { label: "Loan payments", slot: 8 },
  PERSONAL_CARE: { label: "Personal care", slot: 0 },
  GENERAL_SERVICES: { label: "Services", slot: 0 },
  HOME_IMPROVEMENT: { label: "Home improvement", slot: 0 },
  GOVERNMENT_AND_NON_PROFIT: { label: "Government & non-profit", slot: 0 },
  BANK_FEES: { label: "Bank fees", slot: 0 },
  INCOME: { label: "Income", slot: null },
  TRANSFER_IN: { label: "Transfer in", slot: null },
  TRANSFER_OUT: { label: "Transfer out", slot: null },
  UNCATEGORIZED: { label: "Uncategorized", slot: 0 },
};

export function categoryLabel(key: string | null | undefined) {
  if (!key) return "Uncategorized";
  return CATEGORIES[key]?.label ?? key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** CSS color for the category dot; null slot = hollow ring (income/transfers). */
export function categoryColor(key: string | null | undefined): string | null {
  const slot = key ? CATEGORIES[key]?.slot : 0;
  if (slot === null) return null;
  return slot && slot > 0 ? `var(--chart-${slot})` : "var(--chart-other)";
}
