import { useState } from "hono/jsx";
import { island } from "./island";
import { postJson, refresh } from "./net";
import type { Category, CategoryKind } from "@/lib/categories";

const KINDS: { kind: CategoryKind; title: string }[] = [
  { kind: "spend", title: "Spending" },
  { kind: "income", title: "Income" },
  { kind: "transfer", title: "Transfers" },
];

const SLOTS: { slot: number; label: string; aria: string; color: string }[] = [
  { slot: 1, label: "1", aria: "Colour 1", color: "var(--chart-1)" },
  { slot: 2, label: "2", aria: "Colour 2", color: "var(--chart-2)" },
  { slot: 3, label: "3", aria: "Colour 3", color: "var(--chart-3)" },
  { slot: 4, label: "4", aria: "Colour 4", color: "var(--chart-4)" },
  { slot: 5, label: "5", aria: "Colour 5", color: "var(--chart-5)" },
  { slot: 6, label: "6", aria: "Colour 6", color: "var(--chart-6)" },
  { slot: 7, label: "7", aria: "Colour 7", color: "var(--chart-7)" },
  { slot: 8, label: "8", aria: "Colour 8", color: "var(--chart-8)" },
  { slot: 0, label: "Grey", aria: "Grey", color: "var(--chart-other)" },
];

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
  value: number;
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
            aria-label={s.aria}
            disabled={disabled}
            className={`cat-slot${selected ? " is-selected" : ""}`}
            onClick={() => onChange(s.slot)}
          >
            <span className="dot" style={{ "--c": s.color } as Record<string, string>} aria-hidden="true" />
            <span>{s.label}</span>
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
  const [editSlot, setEditSlot] = useState<number>(1);
  const [editError, setEditError] = useState<string | null>(null);

  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [reassignTo, setReassignTo] = useState<string>("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Add category form state
  const [addLabel, setAddLabel] = useState("");
  const [addKind, setAddKind] = useState<CategoryKind>("spend");
  const [addSlot, setAddSlot] = useState<number>(1);
  const [addPending, setAddPending] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addOk, setAddOk] = useState(false);

  const customCount = categories.filter((c) => !c.builtin).length;
  const atCap = customCount >= maxCustom;

  const grouped = KINDS.map((g) => ({
    ...g,
    items: categories.filter((c) => c.kind === g.kind),
  }));

  async function moveInGroup(kind: CategoryKind, index: number, delta: -1 | 1) {
    const group = categories.filter((c) => c.kind === kind);
    const target = index + delta;
    if (target < 0 || target >= group.length) return;
    const nextGroup = [...group];
    const [moved] = nextGroup.splice(index, 1);
    nextGroup.splice(target, 0, moved);

    const nextAll = KINDS.flatMap((g) => (g.kind === kind ? nextGroup : categories.filter((c) => c.kind === g.kind)));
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
    setEditSlot(cat.slot ?? 1);
  }

  async function saveEdit(e: Event, key: string) {
    e.preventDefault();
    setEditError(null);
    setBusyKey(key);
    try {
      const res = await postJson<{ category: Category }>(`/actions/categories/${encodeURIComponent(key)}/update`, {
        label: editLabel,
        kind: editKind,
        slot: editKind === "spend" ? editSlot : null,
      });
      setCategories((prev) => prev.map((c) => (c.key === key ? res.category : c)));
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
    setAddError(null);
    setAddOk(false);
    setAddPending(true);
    try {
      const res = await postJson<{ category: Category }>("/actions/categories", {
        label: addLabel,
        kind: addKind,
        slot: addKind === "spend" ? addSlot : null,
      });
      setCategories((prev) => [...prev, res.category]);
      setAddLabel("");
      setAddKind("spend");
      setAddSlot(1);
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

      {grouped.map((group) => (
        <div key={group.kind} className="cat-group">
          <h3 className="cat-group-title">{group.title}</h3>
          <ul className="cat-list">
            {group.items.map((cat, idx) => {
              const isBusy = busyKey === cat.key;
              const isAnyBusy = busyKey !== null;
              const isEditing = editingKey === cat.key;
              const isDeleting = deletingKey === cat.key;
              const reassignOptions = categories.filter((c) => c.key !== cat.key && c.key !== "UNCATEGORIZED");

              return (
                <li key={cat.key} className="cat-item">
                  <div className="cat-row">
                    <div className="cat-main">
                      <Mark slot={cat.slot} />
                      <span className="cat-label">{cat.label}</span>
                      <span className="cat-tag">{cat.builtin ? "Built-in" : "Custom"}</span>
                    </div>
                    <div className="cat-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm cat-move"
                        disabled={idx === 0 || isAnyBusy}
                        aria-label={`Move ${cat.label} up`}
                        onClick={() => moveInGroup(group.kind, idx, -1)}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm cat-move"
                        disabled={idx === group.items.length - 1 || isAnyBusy}
                        aria-label={`Move ${cat.label} down`}
                        onClick={() => moveInGroup(group.kind, idx, 1)}
                      >
                        Down
                      </button>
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
                        </div>
                      ) : (
                        <p className="help">Uses hollow square mark.</p>
                      )}
                      {editError ? <p className="err" role="alert">{editError}</p> : null}
                      <div className="row">
                        <button type="submit" className="btn btn-primary btn-sm" disabled={isBusy}>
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
                          <option value="">Clear category (Uncategorized)</option>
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
                          {isBusy ? <span className="spinner" /> : null}Delete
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
      ))}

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
          </div>
        ) : (
          <p className="help">Uses hollow square mark.</p>
        )}
        <div className="cat-add-foot">
          {addError ? <span className="err" role="alert">{addError}</span> : null}
          {addOk ? <span className="pos" role="status">Category added.</span> : null}
          <button type="submit" className="btn btn-primary btn-sm" disabled={atCap || addPending}>
            {addPending ? <span className="spinner" /> : null}Add category
          </button>
        </div>
      </form>
    </div>
  );
});
