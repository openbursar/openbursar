// Progressive enhancement for server-rendered markup that needs no component state.
import { initChart } from "./chart-hover";
import { initFilterForm } from "./filter-form";

export function initBehaviors(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("figure.chart").forEach(initChart);
  root.querySelectorAll<HTMLFormElement>("form.filterbar").forEach(initFilterForm);
  // "…" menus (<details class="menu">) close on an outside click.
  document.addEventListener("click", (e) => {
    document.querySelectorAll<HTMLDetailsElement>("details.menu[open]").forEach((d) => { if (!d.contains(e.target as Node)) d.open = false; });
  });
}
