import { useEffect, useRef, useState } from "hono/jsx";
import { island } from "./island";

const STORAGE_KEY = "ob.investments.compareSp500";

function readSaved(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeSaved(on: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  } catch {
    // Ignore storage failures in private browsing.
  }
}

function applyState(el: HTMLElement | null, on: boolean) {
  const root = el?.closest("[data-compare-root]");
  if (!root) return;
  root.querySelectorAll<HTMLElement>("[data-compare-panel]").forEach((panel) => {
    const isCompare = panel.dataset.comparePanel === "compare";
    panel.hidden = isCompare ? !on : on;
  });
  root.querySelectorAll<HTMLElement>("[data-compare-only]").forEach((node) => {
    node.hidden = !on;
  });
}

export const PortfolioCompareToggle = island("PortfolioCompareToggle", function PortfolioCompareToggle() {
  const [on, setOn] = useState(true);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const saved = readSaved();
    setOn(saved);
    applyState(wrapRef.current, saved);
  }, []);

  const toggle = () => {
    const next = !on;
    setOn(next);
    writeSaved(next);
    applyState(wrapRef.current, next);
  };

  return (
    <span ref={wrapRef} className="iv-toggle">
      <label className="iv-toggle-label" htmlFor="iv-compare-switch">Compare with S&amp;P 500</label>
      <button
        id="iv-compare-switch"
        type="button"
        className="switch"
        role="switch"
        aria-checked={on ? "true" : "false"}
        aria-label="Compare with S&P 500"
        onClick={toggle}
      />
    </span>
  );
});
