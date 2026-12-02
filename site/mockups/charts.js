/* Mock chart renderer. Reads data-chart JSON, draws geometry in a 0..100 stretched SVG and all text as HTML,
   the same split the app's src/ui/line-chart.tsx already uses, so marks stay crisp at any width.
   line:  {"type":"line","series":[..],"compare":[..]?,"labels":["Dec",..],"min":0?,"max":?,"ticks":[..],"fmt":"$k"|"$"|"%","name":"Net worth","compareName":"Typical","end":"$284,615"?}
   cols:  {"type":"cols","groups":[{"l":"Jun","v":[8650,4120]},..],"ticks":[..],"fmt":"$k","names":["Income","Spending"],"colors":["var(--chart-in)","var(--chart-out)"],"dimBefore":n?}
   spark: {"type":"spark","series":[..]}
   donut: {"type":"donut","parts":[{"v":1284,"c":"var(--chart-1)"},..]}  */
(function () {
  const fmt = (v, f) => f === "%" ? (v > 0 ? "+" : "") + v.toFixed(1) + "%"
    : f === "$k" ? (Math.abs(v) >= 1000 ? "$" + (v / 1000).toFixed(Math.abs(v) % 1000 ? 1 : 0).replace(/\.0$/, "") + "K" : "$" + v)
    : "$" + Math.round(v).toLocaleString("en-US");
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const NS = "http://www.w3.org/2000/svg";
  const svg = (inner) => { const s = document.createElementNS(NS, "svg"); s.setAttribute("viewBox", "0 0 100 100"); s.setAttribute("preserveAspectRatio", "none"); s.setAttribute("aria-hidden", "true"); s.innerHTML = inner; return s; };

  function frame(host, d, lo, hi) {
    host.classList.add("chart"); host.textContent = "";
    const y = el("div", "chart-y"), plot = el("div", "chart-plot"), x = el("div", "chart-x");
    const yp = (v) => 100 - ((v - lo) / (hi - lo)) * 100;
    (d.ticks || []).forEach((t) => { const s = el("span", "", fmt(t, d.fmt)); s.style.top = yp(t) + "%"; y.appendChild(s); });
    (d.labels || (d.groups || []).map((g) => g.l)).forEach((l) => x.appendChild(el("span", "", l)));
    const grid = (d.ticks || []).map((t) => `<line class="grid-l" x1="0" x2="100" y1="${yp(t)}" y2="${yp(t)}"/>`).join("");
    host.append(y, plot, x);
    return { plot, yp, grid };
  }

  function line(host, d) {
    const all = d.series.concat(d.compare || []);
    const lo = d.min != null ? d.min : Math.min(...all, ...(d.ticks || [])), hi = d.max != null ? d.max : Math.max(...all, ...(d.ticks || []));
    const { plot, yp, grid } = frame(host, d, lo, hi);
    const n = Math.max(d.series.length, (d.compare || []).length);
    const xp = (i) => (i / (n - 1)) * 100;
    const path = (s) => s.map((v, i) => i ? (d.step ? `H${xp(i).toFixed(2)}V${yp(v).toFixed(2)}` : `L${xp(i).toFixed(2)},${yp(v).toFixed(2)}`) : `M${xp(i).toFixed(2)},${yp(v).toFixed(2)}`).join("");
    const last = d.series.length - 1;
    plot.appendChild(svg(grid
      + (d.compare ? `<path class="line is-compare" d="${path(d.compare)}"/>` : "")
      + `<path class="area" d="${path(d.series)}L${xp(last)},100L0,100Z"/><path class="line" d="${path(d.series)}"/>`));
    const dot = el("i", "chart-dot"); dot.style.left = xp(last) + "%"; dot.style.top = yp(d.series[last]) + "%"; plot.appendChild(dot);
    if (d.end) { const e = el("span", "chart-end", d.end); e.style.left = xp(last) + "%"; e.style.top = yp(d.series[last]) + "%"; plot.appendChild(e); }
    // hover: crosshair + tooltip
    const cross = el("i", "chart-cross"), tip = el("div", "chart-tip"); cross.hidden = tip.hidden = true; plot.append(cross, tip);
    plot.addEventListener("pointermove", (ev) => {
      const r = plot.getBoundingClientRect(); const i = Math.max(0, Math.min(n - 1, Math.round(((ev.clientX - r.left) / r.width) * (n - 1))));
      cross.hidden = tip.hidden = false; cross.style.left = xp(i) + "%";
      tip.innerHTML = `<div class="tt-date">${(d.points && d.points[i]) || "Point " + (i + 1)}</div>`
        + (d.series[i] != null ? `<div class="tt-row"><i class="key"></i><span>${d.name || "Value"}</span><b>${fmt(d.series[i], d.fmt === "$k" ? "$" : d.fmt)}</b></div>` : "")
        + (d.compare && d.compare[i] != null ? `<div class="tt-row"><i class="key" style="--c:var(--chart-other)"></i><span>${d.compareName || "Compare"}</span><b>${fmt(d.compare[i], d.fmt === "$k" ? "$" : d.fmt)}</b></div>` : "");
      const left = xp(i) > 60; tip.style.left = left ? "auto" : `calc(${xp(i)}% + 10px)`; tip.style.right = left ? `calc(${100 - xp(i)}% + 10px)` : "auto";
    });
    plot.addEventListener("pointerleave", () => { cross.hidden = tip.hidden = true; });
  }

  function cols(host, d) {
    const hi = d.max != null ? d.max : Math.max(...d.groups.flatMap((g) => g.v), ...(d.ticks || []));
    const { plot, grid } = frame(host, d, 0, hi);
    plot.appendChild(svg(grid));
    const wrap = el("div", "cols");
    d.groups.forEach((g, gi) => {
      const grp = el("div", "col-group");
      grp.title = g.l + ": " + g.v.map((v, i) => `${(d.names || [])[i] || ""} ${fmt(v, "$")}`).join(", ");
      g.v.forEach((v, i) => { const c = el("i", "col" + (d.dimBefore != null && gi < d.dimBefore ? " is-dim" : "")); c.style.height = (v / hi) * 100 + "%"; c.style.setProperty("--c", (d.colors || [])[i] || "var(--chart-1)"); grp.appendChild(c); });
      wrap.appendChild(grp);
    });
    plot.appendChild(wrap);
    host.querySelector(".chart-x").style.justifyContent = "space-around";
  }

  function spark(host, d) {
    const lo = Math.min(...d.series), hi = Math.max(...d.series), n = d.series.length;
    const p = d.series.map((v, i) => `${i ? "L" : "M"}${(2 + (i / (n - 1)) * 68).toFixed(1)},${(25 - ((v - lo) / (hi - lo || 1)) * 22).toFixed(1)}`).join("");
    const ly = 25 - ((d.series[n - 1] - lo) / (hi - lo || 1)) * 22;
    host.innerHTML = `<svg class="spark" viewBox="0 0 72 28" aria-hidden="true"><path d="${p}" class="spark-l"/><circle class="spark-d" cx="70" cy="${ly.toFixed(1)}" r="3"/></svg>`;
  }

  function donut(host, d) {
    const total = d.parts.reduce((t, p) => t + p.v, 0), R = 42, C = 2 * Math.PI * R, gap = 1.6;
    let off = 0;
    const arcs = d.parts.map((p) => { const len = (p.v / total) * C; const a = `<circle cx="50" cy="50" r="${R}" stroke="${p.c}" stroke-dasharray="${Math.max(0.5, len - gap).toFixed(2)} ${(C - Math.max(0.5, len - gap)).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>`; off += len; return a; }).join("");
    const keep = host.querySelector(".donut-center");
    host.classList.add("donut"); host.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">${arcs}</svg>`; if (keep) host.appendChild(keep);
  }

  const R = { line, cols, spark, donut };
  window.obCharts = (root) => (root || document).querySelectorAll("[data-chart]").forEach((h) => { try { const d = JSON.parse(h.getAttribute("data-chart")); R[d.type] && R[d.type](h, d); } catch (e) { h.textContent = "chart data error"; } });
})();
