import { useEffect, useRef, useState } from "hono/jsx";
import { categoryLookup, type Category, type CategoryKind } from "@/lib/categories";
import { mask } from "@/lib/format";
import { IconCheck, IconDown, IconUp, IconX } from "../ui/icons";
import { Amount, CategoryChip, Money } from "../ui/ui";
import { island } from "./island";
import { postJson } from "./net";

export type TxLedgerRow = {
  id: string;
  date: string;
  dateLabel: string;
  dayHeader: string;
  merchant: string;
  description: string;
  account: string;
  accountMask: string;
  category: string | null;
  amount: number;
  currency: string;
  pending: boolean;
  isTransfer: boolean;
  reviewedAt: string | null;
};

export type TransactionLedgerProps = {
  rows: TxLedgerRow[];
  categories: Category[];
  byDate: boolean;
  baseCurrency: string;
  sort: string;
  sortDateHref: string;
  sortDateAria?: "descending" | "ascending";
  sortAmtHref: string;
  sortAmtAria?: "descending" | "ascending";
  tab: "all" | "review" | "uncategorized";
  unreviewedCount: number;
};

const KIND_LABELS: Record<CategoryKind, string> = {
  spend: "Spending",
  income: "Income",
  transfer: "Transfers",
};
const KIND_ORDER: readonly CategoryKind[] = ["spend", "income", "transfer"];
const MONEY_IN_KIND_ORDER: readonly CategoryKind[] = ["income", "spend", "transfer"];

export function isReviewableUnreviewed(row: Pick<TxLedgerRow, "reviewedAt" | "pending" | "isTransfer">): boolean {
  return !row.reviewedAt && !row.pending && !row.isTransfer;
}

export type CategoryMenuEntry = {
  key: string | null;
  label: string;
  kind: CategoryKind | "clear";
  slot: number | null;
  shortcut: string | null;
};

/** Initial category selection when opening the phone edit sheet; uncategorized rows start with nothing selected. */
export function initialSheetCategory(category: string | null): string | undefined {
  return category && category !== "UNCATEGORIZED" ? category : undefined;
}

/** Whether the phone sheet Save actions are enabled for the current selection. */
export function canSaveSheet(sheetCatKey: string | null | undefined, hadCategory: boolean): boolean {
  return hadCategory ? sheetCatKey !== undefined : typeof sheetCatKey === "string";
}

/** Build ordered category menu entries with 1-9 shortcuts on the first 9 non-UNCATEGORIZED categories in display order. */
export function buildCategoryMenuItems(
  categories: readonly Category[],
  filter = "",
  opts?: { moneyIn?: boolean; includeClear?: boolean },
): CategoryMenuEntry[] {
  const q = filter.trim().toLowerCase();
  const order = opts?.moneyIn ? MONEY_IN_KIND_ORDER : KIND_ORDER;
  const nonUncat = categories.filter((c) => c.key !== "UNCATEGORIZED");
  const ordered: Category[] = [];
  for (const kind of order) {
    for (const c of nonUncat) {
      if (c.kind === kind) ordered.push(c);
    }
  }
  let n = 0;
  const numbered: CategoryMenuEntry[] = ordered.map((c) => {
    const shortcut = n < 9 ? String(++n) : null;
    return { key: c.key, label: c.label, kind: c.kind, slot: c.slot, shortcut };
  });
  const out = numbered.filter((c) => !q || c.label.toLowerCase().includes(q));
  if (opts?.includeClear !== false && (!q || "clear category uncategorized".includes(q))) {
    out.push({ key: null, label: "Clear category (Uncategorized)", kind: "clear", slot: 0, shortcut: null });
  }
  return out;
}

type ToastState = {
  message: string;
  undo?: () => Promise<void>;
};

export const TransactionLedger = island("TransactionLedger", function TransactionLedger(props: TransactionLedgerProps) {
  const [rows, setRows] = useState<TxLedgerRow[]>(props.rows);
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [openPopId, setOpenPopId] = useState<string | null>(null);
  const [popAbove, setPopAbove] = useState(false);
  const [popFilter, setPopFilter] = useState("");
  const [popActiveIdx, setPopActiveIdx] = useState(0);
  const [alwaysMerchant, setAlwaysMerchant] = useState(false);
  const [bulkCatOpen, setBulkCatOpen] = useState(false);
  const [sheetRowId, setSheetRowId] = useState<string | null>(null);
  const [sheetCatKey, setSheetCatKey] = useState<string | null | undefined>(undefined);
  const [sheetAlways, setSheetAlways] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const popFilterRef = useRef<HTMLInputElement>(null);
  const popCellRef = useRef<HTMLTableCellElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const catLookup = categoryLookup(props.categories);
  const openRow = openPopId ? rows.find((r) => r.id === openPopId) ?? null : null;
  const sheetRow = sheetRowId ? rows.find((r) => r.id === sheetRowId) ?? null : null;
  const menuItems = buildCategoryMenuItems(props.categories, popFilter, { moneyIn: (openRow?.amount ?? 0) > 0 });

  const showToast = (message: string, undo?: () => Promise<void>) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, undo });
    toastTimerRef.current = setTimeout(() => setToast(null), 6500);
  };

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (openPopId) {
      setTimeout(() => popFilterRef.current?.focus(), 0);
    }
  }, [openPopId]);

  useEffect(() => {
    if (!openPopId && !bulkCatOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".pop") || target.closest(".trig") || target.closest(".bulk-pop") || target.closest(".bulk")) return;
      setOpenPopId(null);
      setBulkCatOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [openPopId, bulkCatOpen]);

  const openPopoverFor = (row: TxLedgerRow, idx: number, cellEl?: HTMLTableCellElement | null) => {
    setFocusIdx(idx);
    setPopFilter("");
    setPopActiveIdx(0);
    setAlwaysMerchant(false);
    if (cellEl && typeof window !== "undefined") {
      const rect = cellEl.getBoundingClientRect();
      setPopAbove(rect.bottom + 360 > window.innerHeight && rect.top > 360);
    } else {
      setPopAbove(idx >= Math.max(3, rows.length - 4));
    }
    setOpenPopId((cur) => (cur === row.id ? null : row.id));
  };

  type ActionResult = { ok: true; undo: () => Promise<void>; message: string } | { ok: false };

  const applyCategoryToRow = async (
    row: TxLedgerRow,
    key: string | null,
    applyMerchant: boolean,
    opts?: { silent?: boolean },
  ): Promise<ActionResult> => {
    setBusy(true);
    setOpenPopId(null);
    try {
      if (applyMerchant && key !== null) {
        const res = await postJson<{ previousCategory?: string | null }>("/actions/merchant-category", {
          merchant: row.merchant,
          category: key,
        });
        const previousCategory = typeof res.previousCategory === "string" ? res.previousCategory : null;
        const prevById = new Map(rows.filter((r) => r.merchant === row.merchant).map((r) => [r.id, r.category]));
        setRows((cur) => cur.map((r) => (r.merchant === row.merchant ? { ...r, category: key } : r)));
        const label = catLookup.label(key);
        const message = `Always categorizing ${row.merchant} as ${label}.`;
        const undo = async () => {
          await postJson("/actions/merchant-category", { merchant: row.merchant, category: previousCategory });
          setRows((cur) => cur.map((r) => (prevById.has(r.id) ? { ...r, category: prevById.get(r.id) ?? null } : r)));
        };
        if (!opts?.silent) {
          showToast(message, async () => {
            await undo();
            setToast(null);
          });
        }
        return { ok: true, undo, message };
      } else {
        const res = await postJson<{ previous: { id: string; key: string | null }[] }>("/actions/transactions/category", {
          items: [{ id: row.id, key }],
        });
        const oldDisplay = row.category;
        const nextDisplay = key ?? "UNCATEGORIZED";
        setRows((cur) => cur.map((r) => (r.id === row.id ? { ...r, category: nextDisplay } : r)));
        const label = key ? catLookup.label(key) : "Uncategorized";
        const message = `${row.merchant} moved to ${label}.`;
        const undo = async () => {
          await postJson("/actions/transactions/category", { items: res.previous });
          setRows((cur) => cur.map((r) => (r.id === row.id ? { ...r, category: oldDisplay } : r)));
        };
        if (!opts?.silent) {
          showToast(message, async () => {
            await undo();
            setToast(null);
          });
        }
        return { ok: true, undo, message };
      }
    } catch (e) {
      showToast((e as Error).message);
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  const toggleReviewedIds = async (
    ids: string[],
    reviewed: boolean,
    message: string,
    opts?: { silent?: boolean },
  ): Promise<ActionResult> => {
    if (!ids.length) return { ok: false };
    setBusy(true);
    try {
      const res = await postJson<{ previous: { id: string; reviewed_at: string | null }[] }>("/actions/transactions/reviewed", {
        ids,
        reviewed,
      });
      const nowIso = new Date().toISOString();
      const idSet = new Set(ids);
      const prevMap = new Map(res.previous.map((p) => [p.id, p.reviewed_at]));
      setRows((cur) => cur.map((r) => (idSet.has(r.id) ? { ...r, reviewedAt: reviewed ? nowIso : null } : r)));
      const undo = async () => {
        const toTrue = res.previous.filter((p) => p.reviewed_at !== null).map((p) => p.id);
        const toFalse = res.previous.filter((p) => p.reviewed_at === null).map((p) => p.id);
        if (toTrue.length) await postJson("/actions/transactions/reviewed", { ids: toTrue, reviewed: true });
        if (toFalse.length) await postJson("/actions/transactions/reviewed", { ids: toFalse, reviewed: false });
        setRows((cur) => cur.map((r) => (prevMap.has(r.id) ? { ...r, reviewedAt: prevMap.get(r.id) ?? null } : r)));
      };
      if (!opts?.silent) {
        showToast(message, async () => {
          await undo();
          setToast(null);
        });
      }
      return { ok: true, undo, message };
    } catch (e) {
      showToast((e as Error).message);
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  const applyBulkCategory = async (key: string | null) => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    setBulkCatOpen(false);
    setBusy(true);
    try {
      const oldMap = new Map(rows.filter((r) => selectedIds.has(r.id)).map((r) => [r.id, r.category]));
      const res = await postJson<{ previous: { id: string; key: string | null }[] }>("/actions/transactions/category", {
        items: ids.map((id) => ({ id, key })),
      });
      const nextDisplay = key ?? "UNCATEGORIZED";
      setRows((cur) => cur.map((r) => (selectedIds.has(r.id) ? { ...r, category: nextDisplay } : r)));
      const label = key ? catLookup.label(key) : "Uncategorized";
      showToast(`${ids.length} transaction${ids.length === 1 ? "" : "s"} moved to ${label}.`, async () => {
        await postJson("/actions/transactions/category", { items: res.previous });
        setRows((cur) => cur.map((r) => (oldMap.has(r.id) ? { ...r, category: oldMap.get(r.id) ?? null } : r)));
        setToast(null);
      });
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const inEditable = !!target && (
        target.tagName === "INPUT" ||
        target.tagName === "SELECT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
      );
      if (e.key === "Escape") {
        if (openPopId || sheetRowId || bulkCatOpen) {
          e.preventDefault();
          setOpenPopId(null);
          setSheetRowId(null);
          setBulkCatOpen(false);
          return;
        }
        if (!inEditable && selectedIds.size > 0) {
          e.preventDefault();
          setSelectedIds(new Set());
        }
        return;
      }
      if (inEditable || openPopId || sheetRowId) return;
      if (!rows.length) return;

      const key = e.key.toLowerCase();
      if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setFocusIdx((cur) => (cur === null ? 0 : Math.min(rows.length - 1, cur + 1)));
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIdx((cur) => (cur === null ? 0 : Math.max(0, cur - 1)));
      } else if (key === "c") {
        if (busy) return;
        e.preventDefault();
        const idx = focusIdx ?? 0;
        const row = rows[idx];
        if (row) openPopoverFor(row, idx);
      } else if (key === "r") {
        if (busy) return;
        const idx = focusIdx ?? 0;
        const row = rows[idx];
        if (row && !row.pending && !row.isTransfer) {
          e.preventDefault();
          const next = !row.reviewedAt;
          void toggleReviewedIds([row.id], next, next ? `Marked ${row.merchant} reviewed.` : `Marked ${row.merchant} unreviewed.`);
        }
      } else if (key === "x") {
        if (busy) return;
        const idx = focusIdx ?? 0;
        const row = rows[idx];
        if (row) {
          e.preventDefault();
          setFocusIdx(idx);
          toggleSelect(row.id);
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [rows, focusIdx, openPopId, sheetRowId, bulkCatOpen, selectedIds, busy]);

  const byDay = new Map<string, { row: TxLedgerRow; idx: number }[]>();
  if (props.byDate) {
    rows.forEach((row, idx) => {
      const list = byDay.get(row.date) ?? [];
      list.push({ row, idx });
      byDay.set(row.date, list);
    });
  }

  const sortIcon = (col: "date" | "amount") => {
    if (!props.sort.startsWith(col)) return null;
    return props.sort.endsWith("desc") ? <IconDown /> : <IconUp />;
  };

  const unreviewedVisibleIds = rows.filter(isReviewableUnreviewed).map((r) => r.id).slice(0, 100);
  const selectedTotal = rows.filter((r) => selectedIds.has(r.id)).reduce((s, r) => s + r.amount, 0);

  const renderMerchantRuleOption = (
    merchant: string,
    categoryLabel: string,
    checked: boolean,
    onToggle: () => void,
    extraClass?: string,
  ) => (
    <div className={extraClass ? `rule-opt ${extraClass}` : "rule-opt"} onClick={onToggle}>
      <button
        type="button"
        role="checkbox"
        aria-checked={checked ? "true" : "false"}
        aria-label={`Always use ${categoryLabel} for ${merchant}`}
        className={`tx-check${checked ? " is-on" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
      >
        {checked ? <IconCheck /> : null}
      </button>
      <div>
        Always use <b>{categoryLabel}</b> for {merchant}
        <small>Adds a rule for future transactions.</small>
      </div>
    </div>
  );

  const renderPop = (row: TxLedgerRow) => {
    const activeEntry = menuItems[popActiveIdx] ?? menuItems[0];
    let lastKind: string | null = null;
    return (
      <div
        className={`pop${popAbove ? " is-above" : ""}`}
        role="dialog"
        aria-label={`Categorize ${row.merchant}`}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setPopActiveIdx((i) => Math.min(menuItems.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setPopActiveIdx((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter" && activeEntry) {
            if (busy) return;
            e.preventDefault();
            void applyCategoryToRow(row, activeEntry.key, alwaysMerchant);
          } else if (!popFilter && /^[1-9]$/.test(e.key)) {
            if (busy) return;
            const match = menuItems.find((m) => m.shortcut === e.key);
            if (match) {
              e.preventDefault();
              void applyCategoryToRow(row, match.key, alwaysMerchant);
            }
          }
        }}
      >
        <input
          ref={popFilterRef}
          className="in"
          type="search"
          placeholder="Filter categories…"
          aria-label="Filter categories"
          value={popFilter}
          onInput={(e) => {
            setPopFilter((e.currentTarget as HTMLInputElement).value);
            setPopActiveIdx(0);
          }}
        />
        <div className="pop-list">
          {menuItems.map((item, i) => {
            const showGroup = item.kind !== "clear" && item.kind !== lastKind;
            if (item.kind !== "clear") lastKind = item.kind;
            return (
              <div key={item.key ?? "__clear"}>
                {showGroup ? <div className="pop-l">{KIND_LABELS[item.kind as CategoryKind]}</div> : null}
                <button
                  type="button"
                  className={`pi${i === popActiveIdx ? " is-active" : ""}`}
                  disabled={busy}
                  onClick={() => { if (!busy) void applyCategoryToRow(row, item.key, alwaysMerchant); }}
                >
                  {item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
                  {item.key ? <CategoryChip category={item.key} lookup={catLookup} /> : <span>{item.label}</span>}
                </button>
              </div>
            );
          })}
        </div>
        {activeEntry && activeEntry.key !== null
          ? renderMerchantRuleOption(
              row.merchant,
              activeEntry.label,
              alwaysMerchant,
              () => setAlwaysMerchant((v) => !v),
              "pop-f",
            )
          : null}
      </div>
    );
  };

  const renderDesktopRow = (row: TxLedgerRow, idx: number) => {
    const isSel = selectedIds.has(row.id);
    const isFocus = focusIdx === idx;
    const isUn = isReviewableUnreviewed(row);
    const isOpen = openPopId === row.id;
    const rowCls = [row.pending ? "tx is-pending" : "tx", isSel ? "is-selected" : "", isFocus ? "is-focus" : ""].filter(Boolean).join(" ");
    return (
      <tr
        key={row.id}
        className={rowCls}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("button, input, a, .pop")) return;
          setFocusIdx(idx);
        }}
      >
        <td className="sel">
          <button
            type="button"
            className={`tx-check${isSel ? " is-on" : ""}`}
            aria-label={`Select ${row.merchant}`}
            aria-pressed={isSel}
            onClick={() => {
              setFocusIdx(idx);
              toggleSelect(row.id);
            }}
          >
            {isSel ? <IconCheck /> : null}
          </button>
          {isUn ? <i className="gm" title="Needs review" /> : null}
          {isFocus ? <i className="rcaret" aria-hidden="true" /> : null}
        </td>
        <td className="d num"><time dateTime={row.date}>{row.dateLabel}</time></td>
        <td className="de" title={row.description}>
          <span className="tx-merchant">
            <b>{row.merchant}</b>
            {row.pending ? <span className="badge badge-outline">Pending</span> : null}
          </span>
          <small>{row.account} <span className="mask">{mask(row.accountMask)}</span></small>
        </td>
        <td className="ca" ref={isOpen ? popCellRef : undefined}>
          <button
            type="button"
            className={`trig${isOpen ? " is-open" : ""}`}
            aria-expanded={isOpen}
            disabled={busy}
            onClick={(e) => {
              if (busy) return;
              const td = (e.currentTarget as HTMLElement).closest("td") as HTMLTableCellElement | null;
              openPopoverFor(row, idx, td);
            }}
          >
            <CategoryChip category={row.category} lookup={catLookup} />
            <IconDown />
          </button>
          {isOpen ? renderPop(row) : null}
        </td>
        <td className="an dk-w" title={`${row.account} ${mask(row.accountMask)}`.trim()}>{row.account}</td>
        <td className="am r">
          <Money value={row.amount} currency={row.currency} base={props.baseCurrency} kind={row.isTransfer ? "transfer" : undefined} />
        </td>
        <td className="ac">
          {!row.pending && !row.isTransfer ? (
            <button
              type="button"
              className={`mk${row.reviewedAt ? " is-on" : ""}`}
              disabled={busy}
              title={row.reviewedAt ? "Mark unreviewed" : "Mark reviewed"}
              aria-label={row.reviewedAt ? `Mark ${row.merchant} unreviewed` : `Mark ${row.merchant} reviewed`}
              onClick={() => {
                const next = !row.reviewedAt;
                void toggleReviewedIds([row.id], next, next ? `Marked ${row.merchant} reviewed.` : `Marked ${row.merchant} unreviewed.`);
              }}
            >
              <IconCheck />
            </button>
          ) : null}
        </td>
      </tr>
    );
  };

  const renderPhoneRow = (row: TxLedgerRow, showDate: boolean) => {
    const isUn = isReviewableUnreviewed(row);
    const cls = [row.pending ? "tx is-pending" : "tx", isUn ? "is-un" : ""].filter(Boolean).join(" ");
    return (
      <li key={row.id} className={cls}>
        <button
          type="button"
          className="txl-row-btn"
          onClick={() => {
            setSheetRowId(row.id);
            setSheetCatKey(initialSheetCategory(row.category));
            setSheetAlways(false);
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div className="t">
              <span className="tx-merchant">
                <span>{row.merchant}</span>
                {row.pending ? <span className="badge badge-outline">Pending</span> : null}
              </span>
            </div>
            <div className="s">
              <CategoryChip category={row.category} lookup={catLookup} />
              {showDate ? <span>· {row.dateLabel}</span> : null}
              <span>· {row.account} {mask(row.accountMask)}</span>
            </div>
          </div>
        </button>
        <span className="amt">
          <Money value={row.amount} currency={row.currency} base={props.baseCurrency} kind={row.isTransfer ? "transfer" : undefined} />
        </span>
      </li>
    );
  };

  return (
    <>
      <div className="lab tbl-l">Ledger</div>
      <div className="only-desktop">
        <table className="ledger">
          <thead>
            <tr>
              <th scope="col" className="c-sel"><span className="sr-only">Select</span></th>
              <th scope="col" className="c-date" aria-sort={props.sortDateAria}><a href={props.sortDateHref}>Date{sortIcon("date")}</a></th>
              <th scope="col">Description</th>
              <th scope="col" className="c-cat">Category</th>
              <th scope="col" className="c-acct dk-w">Account</th>
              <th scope="col" className="c-amt r" aria-sort={props.sortAmtAria}><a href={props.sortAmtHref}>Amount{sortIcon("amount")}</a></th>
              <th scope="col" className="c-act"><span className="sr-only">Review</span></th>
            </tr>
          </thead>
          <tbody>
            {props.byDate
              ? [...byDay.entries()].flatMap(([d, entries]) => [
                  <tr key={`day-${d}`} className="dayh">
                    <td colSpan={6}><span className="lab">{entries[0]?.row.dayHeader}</span></td>
                    <td className="dk-w" />
                  </tr>,
                  ...entries.map(({ row, idx }) => renderDesktopRow(row, idx)),
                ])
              : rows.map((row, idx) => renderDesktopRow(row, idx))}
          </tbody>
        </table>
        <div className="kh">
          <span><kbd>J</kbd><kbd>K</kbd>move</span>
          <span><kbd>C</kbd>categorize</span>
          <span><kbd>R</kbd>reviewed</span>
          <span><kbd>X</kbd>select</span>
        </div>
      </div>

      <div className="only-phone">
        {props.byDate ? (
          [...byDay.entries()].map(([d, entries]) => (
            <div key={`pday-${d}`}>
              <div className="dayp"><span className="lab">{entries[0]?.row.dayHeader}</span></div>
              <ul className="txl">{entries.map(({ row }) => renderPhoneRow(row, false))}</ul>
            </div>
          ))
        ) : (
          <ul className="txl">{rows.map((row) => renderPhoneRow(row, true))}</ul>
        )}
      </div>

      {props.tab === "review" && unreviewedVisibleIds.length > 0 ? (
        <div className="foot">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => void toggleReviewedIds(
              unreviewedVisibleIds,
              true,
              `Marked ${unreviewedVisibleIds.length} transaction${unreviewedVisibleIds.length === 1 ? "" : "s"} reviewed.`,
            )}
          >
            Mark {unreviewedVisibleIds.length} reviewed
          </button>
        </div>
      ) : null}

      {selectedIds.size > 0 ? (
        <div className="bulk" role="region" aria-label="Bulk actions">
          <b>{selectedIds.size} selected</b>
          <span className="muted"><Amount value={selectedTotal} currency={props.baseCurrency} sign="auto" /> total</span>
          <span className="grow" />
          <div style={{ position: "relative" }}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setBulkCatOpen((o) => !o)}>
              Set category
            </button>
            {bulkCatOpen ? (
              <div className="bulk-pop">
                {buildCategoryMenuItems(props.categories).map((item) => (
                  <button
                    key={item.key ?? "__clear"}
                    type="button"
                    className="pi"
                    disabled={busy}
                    onClick={() => { if (!busy) void applyBulkCategory(item.key); }}
                  >
                    {item.key ? <CategoryChip category={item.key} lookup={catLookup} /> : <span>{item.label}</span>}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              const ids = [...selectedIds].slice(0, 100);
              void toggleReviewedIds(ids, true, `Marked ${ids.length} transaction${ids.length === 1 ? "" : "s"} reviewed.`);
              setSelectedIds(new Set());
            }}
          >
            Mark reviewed
          </button>
          <button type="button" className="mk" title="Clear selection" aria-label="Clear selection" onClick={() => setSelectedIds(new Set())}>
            <IconX />
          </button>
        </div>
      ) : null}

      {sheetRow ? (() => {
        const rowHasCategory = initialSheetCategory(sheetRow.category) !== undefined;
        const sheetItems = buildCategoryMenuItems(props.categories, "", {
          moneyIn: sheetRow.amount > 0,
          includeClear: rowHasCategory,
        });
        const saveDisabled = busy || !canSaveSheet(sheetCatKey, rowHasCategory);
        let lastKind: string | null = null;
        return (
        <div
          className="sheet-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSheetRowId(null);
          }}
        >
          <div className="sheet" role="dialog" aria-label={`Edit ${sheetRow.merchant}`}>
            <div className="sheet-h">
              <b>{sheetRow.merchant}</b>
              <b className="num"><Money value={sheetRow.amount} currency={sheetRow.currency} base={props.baseCurrency} kind={sheetRow.isTransfer ? "transfer" : undefined} /></b>
            </div>
            <div className="sheet-list">
              {sheetItems.map((item) => {
                const showGroup = item.kind !== "clear" && item.kind !== lastKind;
                if (item.kind !== "clear") lastKind = item.kind;
                const active = sheetCatKey !== undefined && sheetCatKey === item.key;
                return (
                  <div key={item.key ?? "__clear"}>
                    {showGroup ? <div className="pop-l">{KIND_LABELS[item.kind as CategoryKind]}</div> : null}
                    <button
                      type="button"
                      className={`sheet-opt${active ? " is-on" : ""}`}
                      onClick={() => setSheetCatKey(item.key)}
                    >
                      {item.key ? <CategoryChip category={item.key} lookup={catLookup} /> : <span>{item.label}</span>}
                      {active ? <IconCheck /> : null}
                    </button>
                  </div>
                );
              })}
            </div>
            {typeof sheetCatKey === "string"
              ? renderMerchantRuleOption(
                  sheetRow.merchant,
                  catLookup.label(sheetCatKey),
                  sheetAlways,
                  () => setSheetAlways((v) => !v),
                )
              : null}
            <div className="sheet-acts">
              <button
                type="button"
                className="btn btn-primary"
                disabled={saveDisabled}
                onClick={async () => {
                  if (saveDisabled || sheetCatKey === undefined) return;
                  const target = sheetRow;
                  const cat = sheetCatKey;
                  const always = sheetAlways;
                  const catRes = await applyCategoryToRow(target, cat, always, { silent: true });
                  if (!catRes.ok) return;
                  if (!target.pending && !target.isTransfer && !target.reviewedAt) {
                    const revRes = await toggleReviewedIds([target.id], true, "Saved and marked reviewed.", { silent: true });
                    if (!revRes.ok) return;
                    setSheetRowId(null);
                    showToast("Saved and marked reviewed.", async () => {
                      await revRes.undo();
                      await catRes.undo();
                      setToast(null);
                    });
                  } else {
                    setSheetRowId(null);
                    showToast(catRes.message, async () => {
                      await catRes.undo();
                      setToast(null);
                    });
                  }
                }}
              >
                Save and mark reviewed
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saveDisabled}
                onClick={async () => {
                  if (saveDisabled || sheetCatKey === undefined) return;
                  const target = sheetRow;
                  const cat = sheetCatKey;
                  const always = sheetAlways;
                  const catRes = await applyCategoryToRow(target, cat, always);
                  if (catRes.ok) setSheetRowId(null);
                }}
              >
                Save
              </button>
              {!sheetRow.pending && !sheetRow.isTransfer ? (
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={busy}
                  onClick={async () => {
                    const target = sheetRow;
                    const next = !target.reviewedAt;
                    setSheetRowId(null);
                    await toggleReviewedIds([target.id], next, next ? `Marked ${target.merchant} reviewed.` : `Marked ${target.merchant} unreviewed.`);
                  }}
                >
                  {sheetRow.reviewedAt ? "Mark unreviewed" : "Mark reviewed"}
                </button>
              ) : null}
            </div>
          </div>
        </div>
        );
      })() : null}

      {toast ? (
        <div className="toast" role="status">
          <IconCheck />
          <span>{toast.message}</span>
          {toast.undo ? (
            <button
              type="button"
              className="btn-link"
              onClick={async () => {
                try {
                  await toast.undo?.();
                } catch (e) {
                  showToast((e as Error).message);
                }
              }}
            >
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
});
