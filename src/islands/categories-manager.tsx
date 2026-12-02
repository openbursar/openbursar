import { useState } from "hono/jsx";
import { island } from "./island";
import { postJson, refresh } from "./net";
import type { Category, CategoryKind } from "@/lib/categories";

const KINDS: { kind: CategoryKind; title: string }[] = [
  { kind: "spend", title: "Spending" },
  { kind: "income", title: "Income" },
  { kind: "transfer", title: "Transfers" },
];

const SLOTS: { slot: number; name: string; color: string }[] = [
  { slot: 1, name: "Purple", color: "var(--chart-1)" },
  { slot: 2, name: "Orange", color: "var(--chart-2)" },
  { slot: 3, name: "Teal", color: "var(--chart-3)" },
  { slot: 4, name: "Amber", color: "var(--chart-4)" },
  { slot: 5, name: "Pink", color: "var(--chart-5)" },
  { slot: 6, name: "Green", color: "var(--chart-6)" },
  { slot: 7, name: "Blue", color: "var(--chart-7)" },
  { slot: 8, name: "Red", color: "var(--chart-8)" },
  { slot: 0, name: "Grey", color: "var(--chart-other)" },
];

function orderGroupItems(kind: CategoryKind, list: Category[]): Category[] {
  const items = list.filter((c) => c.kind === kind);
  if (kind !== "spend") return items;
  const uncat = items.find((c) => c.key === "UNCATEGORIZED");
  if (!uncat) return items;
  return [...items.filter((c) => c.key !== "UNCATEGORIZED"), uncat];
}

function slotColor(slot: number | null): string | null {
  if (slot === null) return null;
  return slot > 0 ? `var(--chart-${slot})` : "var(--chart-other)";
}

function Mark({ slot }: { slot: number | null }) {
  const color = slotColor(slot);
  return (
    <span
      className={`dot${color ? "" : " dot-none"}`}
      style={color ? ({ "--c": color } as Record<string, string>) : undefined}
      aria-hidden="true"
    />
  );
}

function SlotPicker({
  value,
  onChange,
  disabled,
  label,
}: {
  value: number | null;
  onChange: (slot: number) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div className="cat-slots" role="radiogroup" aria-label={label}>
      {SLOTS.map((s) => {
        const selected = value === s.slot;
        return (
          <button
            key={s.slot}
            type="button"
            role="radio"
            aria-checked={selected ? "true" : "false"}
            aria-label={s.name}
            title={s.name}
            disabled={disabled}
            className={`cat-slot${selected ? " is-selected" : ""}`}
            onClick={() => onChange(s.slot)}
          >
            <span className="dot" style={{ "--c": s.color } as Record<string, string>} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

export const CategoriesManager = island("CategoriesManager", function CategoriesManager({
  categories: initialCategories,
  maxCustom = 50,
}: {
  categories: Category[];
  maxCustom?: number;
}) {
  const [categories, setCategories] = useState<Category[]>(initialCategories);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Inline edit / delete state (keyed by category key)
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editKind, setEditKind] = useState<CategoryKind>("spend");
  const [editSlot, setEditSlot] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [reassignTo, setReassignTo] = useState<string>("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Add category form state
  const [addLabel, setAddLabel] = useState("");
  const [addKind, setAddKind] = useState<CategoryKind>("spend");
  const [addSlot, setAddSlot] = useState<number | null>(null);
  const [addPending, setAddPending] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addOk, setAddOk] = useState(false);

  const customCount = categories.filter((c) => !c.builtin).length;
  const atCap = customCount >= maxCustom;

  const grouped = KINDS.map((g) => ({
    ...g,
    items: orderGroupItems(g.kind, categories),
  }));

  async function moveInGroup(kind: CategoryKind, movableIdx: number, delta: -1 | 1) {
    const group = orderGroupItems(kind, categories);
    const movable = group.filter((c) => c.key !== "UNCATEGORIZED");
    const uncat = group.find((c) => c.key === "UNCATEGORIZED");
    const target = movableIdx + delta;
    if (target < 0 || target >= movable.length) return;
    const nextMovable = [...movable];
    const [moved] = nextMovable.splice(movableIdx, 1);
    nextMovable.splice(target, 0, moved);
    const nextGroup = uncat ? [...nextMovable, uncat] : nextMovable;

    const nextAll = KINDS.flatMap((g) => (g.kind === kind ? nextGroup : orderGroupItems(g.kind, categories)));
    setListError(null);
    setStatusMsg(null);
    setBusyKey(moved.key);
    try {
      await postJson("/actions/categories/reorder", { keys: nextAll.map((c) => c.key) });
      setCategories(nextAll);
    } catch (e) {
      setListError((e as Error).message);
    }
    setBusyKey(null);
  }

  function startEdit(cat: Category) {
    if (editingKey === cat.key) {
      setEditingKey(null);
      return;
    }
    setDeletingKey(null);
    setEditError(null);
    setEditingKey(cat.key);
    setEditLabel(cat.label);
    setEditKind(cat.kind);
    setEditSlot(cat.slot);
  }

  async function saveEdit(e: Event, key: string) {
    e.preventDefault();
    if (editKind === "spend" && editSlot === null) return;
    setEditError(null);
    setBusyKey(key);
    try {
      const res = await postJson<{ category: Category; categories?: Category[] }>(
        `/actions/categories/${encodeURIComponent(key)}/update`,
        {
          label: editLabel,
          kind: editKind,
          slot: editKind === "spend" ? editSlot : null,
        },
      );
      setCategories((prev) => res.categories ?? prev.map((c) => (c.key === key ? res.category : c)));
      setEditingKey(null);
      setTimeout(refresh, 800);
    } catch (err) {
      setEditError((err as Error).message);
    }
    setBusyKey(null);
  }

  function startDelete(cat: Category) {
    if (deletingKey === cat.key) {
      setDeletingKey(null);
      return;
    }
    setEditingKey(null);
    setDeleteError(null);
    setReassignTo("");
    setDeletingKey(cat.key);
  }

  async function confirmDelete(key: string) {
    setDeleteError(null);
    setBusyKey(key);
    try {
      const res = await postJson<{ transactions?: number; rules?: number }>(`/actions/categories/${encodeURIComponent(key)}/delete`, {
        reassignTo: reassignTo || null,
      });
      const txCount = Number(res.transactions ?? 0);
      const ruleCount = Number(res.rules ?? 0);
      setCategories((prev) => prev.filter((c) => c.key !== key));
      setDeletingKey(null);
      setStatusMsg(`Deleted. Updated ${txCount} ${txCount === 1 ? "transaction" : "transactions"} and ${ruleCount} ${ruleCount === 1 ? "rule" : "rules"}.`);
      setTimeout(refresh, 900);
    } catch (err) {
      setDeleteError((err as Error).message);
    }
    setBusyKey(null);
  }

  async function handleAdd(e: Event) {
    e.preventDefault();
    if (addKind === "spend" && addSlot === null) return;
    setAddError(null);
    setAddOk(false);
    setAddPending(true);
    try {
      const res = await postJson<{ category: Category; categories?: Category[] }>("/actions/categories", {
        label: addLabel,
        kind: addKind,
        slot: addKind === "spend" ? addSlot : null,
      });
      setCategories((prev) => res.categories ?? [...prev, res.category]);
      setAddLabel("");
      setAddKind("spend");
      setAddSlot(null);
      setAddOk(true);
      setTimeout(refresh, 800);
    } catch (err) {
      setAddError((err as Error).message);
    }
    setAddPending(false);
  }

  return (
    <div className="cat-manager">
      {listError ? <p className="err cat-msg" role="alert">{listError}</p> : null}
      {statusMsg ? <p className="pos cat-msg" role="status">{statusMsg}</p> : null}

      {grouped.map((group) => {
        const movable = group.items.filter((c) => c.key !== "UNCATEGORIZED");
        return (
          <div key={group.kind} className="cat-group">
            <h3 className="cat-group-title">{group.title}</h3>
            <ul className="cat-list">
              {group.items.map((cat) => {
                const isBusy = busyKey === cat.key;
                const isAnyBusy = busyKey !== null;
                const isEditing = editingKey === cat.key;
                const isDeleting = deletingKey === cat.key;
                const isUncat = cat.key === "UNCATEGORIZED";
                const movableIdx = isUncat ? -1 : movable.findIndex((c) => c.key === cat.key);
                const showMoveButtons = !isUncat && movable.length > 1;
                const reassignOptions = categories.filter((c) => c.key !== cat.key && c.key !== "UNCATEGORIZED");

                return (
                  <li key={cat.key} className="cat-item">
                    <div className="cat-row">
                      <div className="cat-main">
                        {isUncat ? <span className="dot cat-no-mark" aria-hidden="true" /> : <Mark slot={cat.slot} />}
                        <span className="cat-label">{cat.label}</span>
                        {!cat.builtin ? <span className="cat-tag">Custom</span> : null}
                      </div>
                      <div className="cat-actions">
                        {showMoveButtons ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm cat-move"
                              disabled={movableIdx === 0 || isAnyBusy}
                              aria-label={`Move ${cat.label} up`}
                              onClick={() => moveInGroup(group.kind, movableIdx, -1)}
                            >
                              Up
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm cat-move"
                              disabled={movableIdx === movable.length - 1 || isAnyBusy}
                              aria-label={`Move ${cat.label} down`}
                              onClick={() => moveInGroup(group.kind, movableIdx, 1)}
                            >
                              Down
                            </button>
                          </>
                        ) : null}
                        {!cat.builtin ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              aria-expanded={isEditing ? "true" : "false"}
                              disabled={isBusy}
                              onClick={() => startEdit(cat)}
                            >
                              {isEditing ? "Cancel" : "Edit"}
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              aria-expanded={isDeleting ? "true" : "false"}
                              disabled={isBusy}
                              onClick={() => startDelete(cat)}
                            >
                              {isDeleting ? "Cancel" : "Delete"}
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {isEditing ? (
                      <form className="cat-inline" onSubmit={(e) => saveEdit(e, cat.key)}>
                        <div className="cat-inline-fields">
                          <div className="field">
                            <label htmlFor={`cat-edit-name-${cat.key}`}>Name</label>
                            <input
                              id={`cat-edit-name-${cat.key}`}
                              className="input"
                              maxLength={40}
                              value={editLabel}
                              onInput={(e) => setEditLabel((e.currentTarget as HTMLInputElement).value)}
                              autoComplete="off"
                            />
                          </div>
                          <div className="field">
                            <label htmlFor={`cat-edit-kind-${cat.key}`}>Kind</label>
                            <select
                              id={`cat-edit-kind-${cat.key}`}
                              className="input"
                              value={editKind}
                              onChange={(e) => setEditKind((e.currentTarget as HTMLSelectElement).value as CategoryKind)}
                            >
                              <option value="spend">Spending</option>
                              <option value="income">Income</option>
                              <option value="transfer">Transfer</option>
                            </select>
                          </div>
                        </div>
                        {editKind === "spend" ? (
                          <div className="field">
                            <span className="cat-field-label">Colour mark</span>
                            <SlotPicker
                              value={editSlot}
                              onChange={setEditSlot}
                              disabled={isBusy}
                              label={`Colour mark for ${cat.label}`}
                            />
                            <p className="help">Colours are shared with the built-in categories. Grey categories are grouped as Other in charts.</p>
                          </div>
                        ) : (
                          <p className="help">Income and transfer categories use the hollow mark.</p>
                        )}
                        {editError ? <p className="err" role="alert">{editError}</p> : null}
                        <div className="row">
                          <button
                            type="submit"
                            className="btn btn-primary btn-sm"
                            disabled={isBusy || (editKind === "spend" && editSlot === null)}
                          >
                            {isBusy ? <span className="spinner" /> : null}Save changes
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingKey(null)}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : null}

                    {isDeleting ? (
                      <div className="cat-inline">
                        <div className="field">
                          <label htmlFor={`cat-del-reassign-${cat.key}`}>Move transactions and rules to…</label>
                          <select
                            id={`cat-del-reassign-${cat.key}`}
                            className="input"
                            value={reassignTo}
                            onChange={(e) => setReassignTo((e.currentTarget as HTMLSelectElement).value)}
                          >
                            <option value="">Uncategorized</option>
                            {reassignOptions.map((opt) => (
                              <option key={opt.key} value={opt.key}>{opt.label}</option>
                            ))}
                          </select>
                        </div>
                        {deleteError ? <p className="err" role="alert">{deleteError}</p> : null}
                        <div className="row">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={isBusy}
                            onClick={() => confirmDelete(cat.key)}
                          >
                            {isBusy ? <span className="spinner" /> : null}Delete category
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeletingKey(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}

      <form className="cat-add-form" onSubmit={handleAdd}>
        <h3 className="cat-group-title">Add category</h3>
        {atCap ? (
          <p className="help" role="status">
            You have reached the limit of {maxCustom} custom categories. Delete an unused custom category to add another.
          </p>
        ) : null}
        <div className="cat-inline-fields">
          <div className="field">
            <label htmlFor="cat-add-name">Name</label>
            <input
              id="cat-add-name"
              name="label"
              className="input"
              maxLength={40}
              placeholder="e.g. Coffee shops"
              value={addLabel}
              disabled={atCap || addPending}
              onInput={(e) => setAddLabel((e.currentTarget as HTMLInputElement).value)}
              autoComplete="off"
            />
          </div>
          <div className="field">
            <label htmlFor="cat-add-kind">Kind</label>
            <select
              id="cat-add-kind"
              name="kind"
              className="input"
              value={addKind}
              disabled={atCap || addPending}
              onChange={(e) => setAddKind((e.currentTarget as HTMLSelectElement).value as CategoryKind)}
            >
              <option value="spend">Spending</option>
              <option value="income">Income</option>
              <option value="transfer">Transfer</option>
            </select>
          </div>
        </div>
        {addKind === "spend" ? (
          <div className="field">
            <span className="cat-field-label">Colour mark</span>
            <SlotPicker
              value={addSlot}
              onChange={setAddSlot}
              disabled={atCap || addPending}
              label="Colour mark"
            />
            <p className="help">Colours are shared with the built-in categories. Grey categories are grouped as Other in charts.</p>
          </div>
        ) : (
          <p className="help">Income and transfer categories use the hollow mark.</p>
        )}
        <div className="cat-add-foot">
          {addError ? <span className="err" role="alert">{addError}</span> : null}
          {addOk ? <span className="pos" role="status">Category added.</span> : null}
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={atCap || addPending || (addKind === "spend" && addSlot === null)}
          >
            {addPending ? <span className="spinner" /> : null}Add category
          </button>
        </div>
      </form>
    </div>
  );
});
