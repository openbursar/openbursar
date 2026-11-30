"use client";
import { useRef, useState, useTransition } from "react";
import { addRule, reapplyRules } from "@/app/actions";
import { CATEGORIES } from "@/lib/categories";

const CATEGORY_OPTIONS = Object.entries(CATEGORIES)
  .filter(([k]) => k !== "UNCATEGORIZED")
  .sort((a, b) => a[1].label.localeCompare(b[1].label));

export function AddRuleForm() {
  const formRef = useRef<HTMLFormElement>(null);
  // Submitted by hand so a validation error doesn't clear what the user typed (React resets forms after actions).
  const [pending, start] = useTransition();
  const [state, setState] = useState<{ error?: string; ok?: boolean }>({});
  return (
    <form ref={formRef} className="rule-form" onSubmit={(e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      start(async () => { const r = await addRule(null, fd); setState(r); if (r.ok) formRef.current?.reset(); });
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
        <select id="rule-category" name="category" className="input" defaultValue="">
          <option value="">Don&rsquo;t change</option>
          {CATEGORY_OPTIONS.map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select></div>
      <div className="field"><label htmlFor="rule-transfer">Transfer flag</label>
        <select id="rule-transfer" name="transfer" className="input" defaultValue="">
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
}

export function ReapplyButton() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  return (
    <span className="row">
      <button type="button" className="btn btn-secondary btn-sm" disabled={pending} aria-busy={pending} onClick={() => start(async () => {
        setMsg(null);
        const r = await reapplyRules();
        setMsg(r.error ? { text: r.error, error: true } : { text: r.changed ? `Updated ${r.changed} transaction${r.changed === 1 ? "" : "s"}.` : "Nothing needed updating." });
      })}>{pending ? <span className="spinner" /> : null}Re-apply to all transactions</button>
      {msg ? <span className={msg.error ? "err" : "help"} role="status">{msg.text}</span> : null}
    </span>
  );
}
