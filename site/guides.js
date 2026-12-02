(function () {
  // Attach Copy buttons to every <pre class="g-code">
  document.querySelectorAll("pre.g-code").forEach((pre) => {
    if (pre.querySelector(".g-copy")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "g-copy";
    btn.textContent = "Copy";
    pre.appendChild(btn);
  });

  // Parse minutes from a guide's front-matter `time` string
  function parseMinutes(timeStr, useLast) {
    if (!timeStr) return 0;
    const matches = String(timeStr).match(/\d+/g);
    if (!matches || matches.length === 0) return 0;
    return Number(useLast ? matches[matches.length - 1] : matches[0]);
  }

  function loadGuideData() {
    const el = document.getElementById("guide-picker-data");
    if (!el) return {};
    try {
      return JSON.parse(el.textContent || "{}");
    } catch {
      return {};
    }
  }

  const GUIDES = loadGuideData();

  function renderPicker(pk) {
    const hostBtn = pk.querySelector('[data-host][aria-pressed="true"]');
    const dataBtn = pk.querySelector('[data-data][aria-pressed="true"]');
    if (!hostBtn || !dataBtn) return;

    const host = hostBtn.dataset.host;
    const data = dataBtn.dataset.data;

    const slugs = [];
    slugs.push(host === "cloudflare" || host === "railway" || host === "pikapods" ? host : "docker");
    if (data === "simplefin") {
      slugs.push("simplefin", "snaptrade");
    } else if (data !== "demo") {
      slugs.push(data);
    }
    slugs.push(host === "docker" ? "local-mcp" : "assistant");

    let totalMins = 0;
    const isPublicDocker = host === "dockerpublic";
    const itemsHtml = slugs
      .map((slug) => {
        const g = GUIDES[slug] || { title: slug, subtitle: "", time: "" };
        const useLast = slug === "docker" && isPublicDocker;
        const mins = parseMinutes(g.time, useLast);
        totalMins += mins;
        const minLabel = mins ? `${mins}${useLast ? "+" : ""} min` : "";
        return `<li><a class="path-link" href="/guides/${slug}/"><span><b>${escapeText(g.title)}</b><span>${escapeText(g.subtitle)}</span></span><small>${escapeText(minLabel)}</small></a></li>`;
      })
      .join("");

    const notes = [];
    if (data === "demo") {
      notes.push("Demo data needs no guide: choose it at the data source step of the setup screen and a fictional household with 13 months of history loads in one click.");
    }
    if (data === "plaid") {
      notes.push("The time covers Plaid's Sandbox with a test bank. For real accounts, apply for Plaid's free Trial plan (US and Canada, up to 10 bank connections). Approval is usually quick; the guide covers both.");
    }
    if (host === "docker") {
      notes.push("On localhost, agents that run on the same machine connect with Local MCP. Hosted chat assistants need a public address: choose the public Docker option for those.");
    }

    const headSpan = pk.querySelector(".path-head span");
    const list = pk.querySelector(".path ol");
    const noteEl = pk.querySelector(".path-note");
    if (headSpan) {
      headSpan.textContent = `${slugs.length} guides \u00b7 about ${totalMins}${isPublicDocker ? "+" : ""} minutes`;
    }
    if (list) list.innerHTML = itemsHtml;
    if (noteEl) noteEl.textContent = notes.join(" ");
  }

  function escapeText(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  document.querySelectorAll(".picker").forEach(renderPicker);

  document.addEventListener("click", (e) => {
    const opt = e.target.closest(".opt");
    if (opt) {
      const attr = opt.hasAttribute("data-host") ? "data-host" : "data-data";
      const pk = opt.closest(".picker");
      if (!pk) return;
      pk.querySelectorAll(`[${attr}]`).forEach((b) => b.setAttribute("aria-pressed", b === opt ? "true" : "false"));
      renderPicker(pk);
      return;
    }

    const copyBtn = e.target.closest(".g-copy");
    if (copyBtn) {
      const pre = copyBtn.parentElement;
      const codeEl = pre.querySelector("code");
      const text = codeEl ? codeEl.textContent : [...pre.childNodes].filter((n) => n !== copyBtn).map((n) => n.textContent).join("");
      const done = () => {
        copyBtn.textContent = "Copied";
        setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => fallbackSelect(codeEl || pre));
      } else {
        fallbackSelect(codeEl || pre);
      }
    }
  });

  function fallbackSelect(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
})();
