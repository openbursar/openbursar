---
slug: "csv"
title: "Importing CSV files"
time: "About 5 minutes per file"
cost: "Free"
needs: "A CSV export from your bank or another app"
outcome: "History and accounts that no bank connection covers"
time_checked: false  # estimate; time it on a clean account before publishing
---

# Importing CSV files

Use CSV import for history and accounts no bank connection covers: a bank export, an old Mint, YNAB or Quicken export, a card statement download. Go to **Settings → Data sources**, find **CSV import**, and click **Import CSV**.

The file is read by your own Worker. Nothing is sent to any third party.

## The steps

1. **File.** Choose or drop a `.csv`. Limits: 5 MB and 50,000 rows. Split bigger files by year.
2. **Columns.** OpenBursar guesses which columns hold the date, description and amount (or separate debit and credit columns), and optionally a category and a running balance. The preview shows the first 10 rows and what each will import as. Fix anything that is wrong.
3. **Account.** Import into a new account (name, type, currency) or add to a CSV account you imported before. A dry run tells you how many transactions are new and how many are already there.
4. **Done.** A summary shows N new transactions and M duplicates skipped.

## Supported formats

| Thing | Handled |
|---|---|
| Delimiter | comma, semicolon, tab, pipe (auto-detected) |
| Encoding | UTF-8 (with or without BOM), UTF-16, Windows-1252 |
| Line endings | LF, CRLF, CR |
| Quoting | `"quoted, fields"`, `""` escapes, newlines inside quotes |
| Header | detected; untick "First row is a header" if the file has none |
| Amounts | `1,234.56`, `$1,234.56`, `(12.34)`, `-12.34`, `12.34-`, `1.234,56`, `12,34`, `USD 5.00`, `12.34 CR` / `DR` |
| Dates | `YYYY-MM-DD`, `MM/DD/YYYY`, `DD/MM/YYYY`, 2-digit years, `Jan 5, 2026`, `05-Jan-2026`, trailing times are ignored |
| Amount layout | one signed column, **or** separate money-out and money-in columns, **or** an unsigned amount plus a `debit`/`credit` label column (Mint) |

### Signs

OpenBursar stores money out as negative. Bank exports usually already do. Credit-card exports often list purchases as positive: tick **Positive numbers are money out**. The importer suggests this when most amounts are positive, and the preview column "Will import as" always shows the final sign. Check it before importing.

### Dates that could be read two ways

`03/04/2026` is March 4 in the US and 3 April elsewhere. If every date in the column fits both readings, you must choose one. If any date has a day above 12, the format is clear and is picked for you.

### Categories

If you map a category column, text that obviously matches a canonical category (for example "Groceries", "Food & Dining" or "Gas & Electric") is mapped to it. Anything else is left uncategorized so rules or you can decide later. Transfers and credit card payments are marked as transfers so they don't count as spending. The original text is kept on the transaction.

### Balances and net worth

If you map a balance column, the closing balance of each day becomes a balance snapshot, so **net-worth history backfills** from the file. The latest balance becomes the account's current balance. Without a balance column the account has no balance, and so contributes nothing to net worth. For a credit card or loan, balances should be positive amounts owed. If your file shows them as negative numbers, tick the box on the Account step.

A closed or old account still counts toward today's net worth with its last balance. Use **Hide** on the account in Settings to leave it out of totals.

## Importing the same data twice

Every transaction gets a deterministic id: a hash of its date, amount, normalized description (case and spacing ignored) and an occurrence number among identical rows in that file. Two real $4.50 coffees on one day get different ids, and the same two rows in an overlapping export get the same ids again. So you can re-import last month's file, or a file that overlaps the previous one, and only the new rows are added. Edits you made to existing transactions (category, notes) are never touched.

If you change a row's description or amount in a later export, it counts as a different transaction.

## Tips

- Export the widest date range you can in one file; overlaps are fine.
- Keep one CSV account per real account. Use "Existing CSV account" for each later file.
- If a bank puts a summary or "Total" line at the bottom, it is reported as an unreadable row and skipped.
- Large files are compressed in your browser before upload so they stay under request-size limits. The server unpacks them and checks the 5 MB limit again.
- Re-sync from Settings does nothing for a CSV account; there is no connection to refresh. Daily sync keeps its last balance.

## Samples

- [`samples/bank-debit-credit.csv`](samples/bank-debit-credit.csv): a bank export with separate Debit and Credit columns, a running Balance, a quoted comma and a newline inside a field.
- [`samples/card-positive-spend.csv`](samples/card-positive-spend.csv): a card export where purchases are positive and payments and returns are negative.

## How it works (for contributors)

Providers never write to the database, so the flow is: the server parses and validates the file (`lib/csv/*`), then `lib/csv/import.ts` creates one `csv` connection per imported account (`csvProvider.complete`, random external id), stores the parsed, already-deduplicated rows on the connection's `cursor` as `pending`, and runs the normal `syncConnection`. `csvProvider.sync` (`lib/providers/csv.ts`) turns `pending` into a `SyncBatch` (including `balanceHistory`) and returns a cursor with `pending: null`; core writes rows and cursor in one transaction. No migration is needed. See `work/csv-import.md` for the design decisions.
