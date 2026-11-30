export const GROUP_BY = ["category", "merchant", "month"] as const;
export async function overview() { return { net_worth: 12345, stub: true }; }
const none = async () => ({});
export const listAccounts = async () => ({ totals: {}, accounts: [] });
export const searchTransactions = none, spendingSummary = none, previousPeriod = none, netWorthSeries = none, holdings = none,
  portfolioHistory = none, investmentActivity = none, recurring = none;
