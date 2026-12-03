// A GET filter form that works without JS (`form.filterbar`); with JS, selects submit on change and the search box
// debounces (ui-design §6 Filter bar). The page is re-rendered by the server with the new query string.
export function initFilterForm(form: HTMLFormElement) {
  // The long placeholder shows only when it fits whole in the box; otherwise the short one (the HTML default, so no-JS never clips).
  const q = form.querySelector<HTMLInputElement>("input[data-ph-short]");
  if (q) {
    const ctx = document.createElement("canvas").getContext("2d");
    const fit = () => {
      const full = q.dataset.phFull, short = q.dataset.phShort;
      if (!full || !short || !ctx) return;
      const cs = getComputedStyle(q);
      ctx.font = cs.font || `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const avail = q.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const need = ctx.measureText(full).width + (parseFloat(cs.letterSpacing) || 0) * full.length;
      q.placeholder = need + 2 <= avail ? full : short;
    };
    fit();
    document.fonts?.ready.then(fit);
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(q); else addEventListener("resize", fit);
  }
  const menu = form.querySelector<HTMLDetailsElement>("details.tx-menu");
  if (menu) {
    document.addEventListener("click", (e) => { if (menu.open && !menu.contains(e.target as Node)) menu.open = false; });
    menu.addEventListener("keydown", (e) => { if (e.key === "Escape" && menu.open) { menu.open = false; menu.querySelector("summary")?.focus(); } });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = () => {
    const qs = new URLSearchParams();
    new FormData(form).forEach((v, k) => { if (String(v)) qs.set(k, String(v)); });
    form.dataset.pending = "true";
    location.assign(`${location.pathname}?${qs.toString()}`);
  };
  form.addEventListener("input", (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type === "search") { clearTimeout(timer); timer = setTimeout(go, 300); }
  });
  form.addEventListener("change", (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLSelectElement) go();
  });
  form.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(timer); go(); });
}
