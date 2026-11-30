"use client";
// The one chart client island: crosshair + tooltip on hover/keyboard (ui-design §7). textContent only.
import { useEffect, useRef } from "react";

export default function ChartHover() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const fig = ref.current?.closest("figure.chart") as HTMLElement | null;
    if (!fig) return;
    const pts = JSON.parse(fig.dataset.chart ?? "[]") as (string | number | null)[][];
    const keys = JSON.parse(fig.dataset.keys ?? "[]") as string[];
    const plot = fig.querySelector(".chart-plot") as HTMLElement;
    const cross = plot.querySelector(".crosshair") as HTMLElement, dot = plot.querySelector(".hover-dot") as HTMLElement;
    const tip = plot.querySelector(".tooltip") as HTMLElement;
    let idx = -1;
    const el = (tag: string, cls: string, text?: string) => { const e = document.createElement(tag); e.className = cls; if (text != null) e.textContent = text; return e; };
    const show = (i: number) => {
      idx = Math.max(0, Math.min(pts.length - 1, i));
      const p = pts[idx];
      cross.hidden = tip.hidden = false;
      dot.hidden = p[1] == null;
      cross.style.left = dot.style.left = `${p[0]}%`;
      if (p[1] != null) dot.style.top = `${p[1]}%`;
      tip.replaceChildren(el("div", "tt-date", String(p[2])));
      keys.forEach((k, j) => {
        const row = el("div", "tt-row");
        row.append(el("i", `key ${j === 0 ? "key-1" : "key-muted"}`), el("span", "", k), el("b", "", String(p[3 + j])));
        tip.append(row);
      });
      const x = Number(p[0]);
      if (x > 55) { tip.style.left = "auto"; tip.style.right = `calc(${100 - x}% + 12px)`; }
      else { tip.style.right = "auto"; tip.style.left = `calc(${x}% + 12px)`; }
    };
    const hide = () => { cross.hidden = dot.hidden = tip.hidden = true; idx = -1; };
    const move = (e: PointerEvent) => {
      const r = plot.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 100;
      let best = 0;
      for (let i = 1; i < pts.length; i++) if (Math.abs(Number(pts[i][0]) - x) < Math.abs(Number(pts[best][0]) - x)) best = i;
      show(best);
    };
    const key = (e: KeyboardEvent) => {
      const step = e.shiftKey ? 7 : 1;
      if (e.key === "ArrowLeft") show((idx < 0 ? pts.length : idx) - step);
      else if (e.key === "ArrowRight") show(idx < 0 ? pts.length - 1 : idx + step);
      else if (e.key === "Home") show(0);
      else if (e.key === "End") show(pts.length - 1);
      else if (e.key === "Escape") hide();
      else return;
      e.preventDefault();
    };
    plot.addEventListener("pointermove", move);
    plot.addEventListener("pointerleave", hide);
    fig.addEventListener("blur", hide);
    fig.addEventListener("keydown", key);
    return () => {
      plot.removeEventListener("pointermove", move); plot.removeEventListener("pointerleave", hide);
      fig.removeEventListener("blur", hide); fig.removeEventListener("keydown", key);
    };
  }, []);
  return <span ref={ref} hidden />;
}
