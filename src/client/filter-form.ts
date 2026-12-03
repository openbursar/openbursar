// A GET filter form that works without JS (`form.filterbar`); with JS, selects submit on change and the search box
// debounces (ui-design §6 Filter bar). The page is re-rendered by the server with the new query string.
export function initFilterForm(form: HTMLFormElement) {
  const q = form.querySelector<HTMLInputElement>("input[data-ph-short]");
  if (q) {
    const mq = matchMedia("(min-width:721px) and (max-width:1359px)");
    const ph = () => { q.placeholder = (mq.matches || form.classList.contains("is-acct") ? q.dataset.phShort : q.dataset.phFull) ?? q.placeholder; };
    ph(); mq.addEventListener("change", ph);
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
