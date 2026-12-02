import { useRef, useState } from "hono/jsx";
import { island } from "./island";
import { postJson, refresh } from "./net";
import { CATEGORIES } from "@/lib/categories";

type RuleCategoryOption = { key: string; label: string; kind: string };

const FALLBACK_CATEGORIES: RuleCategoryOption[] = Object.entries(CATEGORIES)
  .filter(([k]) => k !== "UNCATEGORIZED")
  .map(([key, v]) => ({
    key,
    label: v.label,
    kind: key === "INCOME" ? "income" : key === "TRANSFER_IN" || key === "TRANSFER_OUT" ? "transfer" : "spend",
  }))
  .sort((a, b) => a.label.localeCompare(b.label));

export const AddRuleForm = island("AddRuleForm", function AddRuleForm({ categories }: { categories?: RuleCategoryOption[] } = {}) {
  const options = (categories && categories.length > 0 ? categories : FALLBACK_CATEGORIES).filter(
    (c) => c.key !== "UNCATEGORIZED",
  );
  const formRef = useRef<HTMLFormElement>(null);
  // Submitted by hand so a validation error doesn't clear what the user typed (React resets forms after actions).
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<{ error?: string; ok?: boolean }>({});
  return (
    <form ref={formRef} className="rule-form" onSubmit={async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement)) as Record<string, string>;
      setPending(true);
      try { await postJson("/actions/rules", fd); setState({ ok: true }); formRef.current?.reset(); setTimeout(refresh, 800); }
      catch (err) { setState({ error: (err as Error).message }); }
      setPending(false);
    }}>
      <div className="field"><label htmlFor="rule-merchant">Merchant contains</label>
        <input id="rule-merchant" name="merchant" className="input" placeholder="e.g. costco" autoComplete="off" /></div>
      <div className="field"><label htmlFor="rule-name">Name <span className="muted">(optional)</span></label>
        <input id="rule-name" name="name" className="input" placeholder="e.g. Costco is groceries" autoComplete="off" /></div>
      <div className="field"><label htmlFor="rule-min">Amount from <span className="muted">(optional)</span></label>
        <input id="rule-min" name="amount_min" className="input" inputMode="decimal" placeholder="−500" autoComplete="off" /></div>
      <div className="field"><label htmlFor="rule-max">Amount to <span className="muted">(optional)</span></label>
        <input id="rule-max" name="amount_max" className="input" inputMode="decimal" placeholder="−10" autoComplete="off" /></div>
      <div className="field"><label htmlFor="rule-category">Set category</label>
        <select id="rule-category" name="category" className="input">
          <option value="">Don&rsquo;t change</option>
          {options.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select></div>
      <div className="field"><label htmlFor="rule-transfer">Transfer flag</label>
        <select id="rule-transfer" name="transfer" className="input">
          <option value="">Don&rsquo;t change</option>
          <option value="yes">Mark as transfer</option>
          <option value="no">Mark as not a transfer</option>
        </select></div>
      <div className="rule-form-foot">
        <span className="help">Amounts are signed: money out is negative, so −500 to −10 means spending between $10 and $500.</span>
        {state.error ? <span className="err" role="alert">{state.error}</span> : null}
        {state.ok ? <span className="pos" role="status">Rule added and applied.</span> : null}
        <button className="btn btn-primary btn-sm" disabled={pending}>{pending ? <span className="spinner" /> : null}Add rule</button>
      </div>
    </form>
  );
});

export const ReapplyButton = island("ReapplyButton", function ReapplyButton() {
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  return (
    <span className="row">
      <button type="button" className="btn btn-secondary btn-sm" disabled={pending} aria-busy={pending} onClick={async () => {
        setMsg(null); setPending(true);
        try {
          const r = await postJson<{ changed?: number }>("/actions/rules/reapply");
          setMsg({ text: r.changed ? `Updated ${r.changed} transaction${r.changed === 1 ? "" : "s"}.` : "Nothing needed updating." });
        } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
        setPending(false);
      }}>{pending ? <span className="spinner" /> : null}Re-apply to all transactions</button>
      {msg ? <span className={msg.error ? "err" : "help"} role="status">{msg.text}</span> : null}
    </span>
  );
});
