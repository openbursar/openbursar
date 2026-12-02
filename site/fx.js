/* Landing page scroll motion, progressive enhancement, and hero frame theme sync.
   Zero external libraries. Window-only scrolling.
   Contract:
   - Adds .fx-on to .lp ONLY when !prefers-reduced-motion and IntersectionObserver is supported.
   - All "before" states in site.css are scoped under .fx-on, so reduced motion or no JS shows the static finished state.
   - Hero frame theme sync runs regardless of reduced motion preference. */
(function () {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const canIO = "IntersectionObserver" in window;
  const allowMotion = !reduce && canIO;

  const viewport = () => ({ top: 0, h: window.innerHeight });
  const lps = () => [...document.querySelectorAll(".lp")];
  const each = (sel, fn) => lps().forEach((lp) => lp.querySelectorAll(sel).forEach((el) => fn(el, lp)));

  const reveal = (el, opts = {}) => {
    if (!allowMotion) {
      el.classList.add("is-in");
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            el.classList.add("is-in");
            if (!opts.repeat) io.disconnect();
          } else if (opts.repeat) {
            el.classList.remove("is-in");
          }
        }
      },
      { threshold: opts.threshold ?? 0.25 }
    );
    io.observe(el);
  };

  const tracked = [];
  let queued = false;
  const run = () => {
    queued = false;
    const v = viewport();
    for (const t of tracked) {
      const r = t.el.getBoundingClientRect();
      const lead = t.mode === "pin-lead" ? 0.65 * v.h : 0;
      let p =
        t.mode === "through"
          ? (v.top + v.h - r.top) / (v.h + r.height)
          : (v.top + lead - r.top) / Math.max(1, r.height - v.h + lead);
      p = Math.min(1, Math.max(0, p));
      if (Math.abs(p - t.last) < 0.002) continue;
      t.last = p;
      t.el.style.setProperty("--p", p.toFixed(4));
      if (t.cb) t.cb(p);
    }
  };
  const kick = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(run);
    }
  };
  const track = (el, cb, mode = "through") => {
    if (!allowMotion) {
      el.style.setProperty("--p", 1);
      if (cb) cb(1);
      return;
    }
    tracked.push({ el, cb, mode, last: -1 });
    kick();
  };

  if (allowMotion) {
    addEventListener("scroll", kick, { passive: true });
    addEventListener("resize", kick);
    lps().forEach((lp) => lp.classList.add("fx-on"));
  }

  window.obFx = { reduce, each, reveal, track, viewport };

  /* Hero frames follow the system color scheme: desktop matches it, phone takes the opposite theme.
     Runs even when reduced motion is preferred. Does not touch .st-scr .sx (CSS @media handles those). */
  const darkQuery = matchMedia("(prefers-color-scheme: dark)");
  const syncHeroTheme = () => {
    const t = darkQuery.matches ? "dark" : "light";
    const o = t === "dark" ? "light" : "dark";
    document.querySelectorAll(".lp .hx-zoom .sx").forEach((s) => {
      s.dataset.ob = t;
    });
    document.querySelectorAll(".lp .hx-phone-in .sx").forEach((s) => {
      s.dataset.ob = o;
    });
  };
  syncHeroTheme();
  if (darkQuery.addEventListener) darkQuery.addEventListener("change", syncHeroTheme);

  const init = () => {
    const EASE = "cubic-bezier(.2,.7,.2,1)";

    if (allowMotion) {
      const seen = (el, fn, margin) => {
        const io = new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              if (e.isIntersecting || e.boundingClientRect.bottom < viewport().top) {
                io.disconnect();
                fn();
              }
            }
          },
          { rootMargin: margin || "0px 0px -6% 0px" }
        );
        io.observe(el);
      };

      const countUp = (el, from, ms) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node, m;
        while ((node = w.nextNode())) {
          if ((m = /\d[\d,]*/.exec(node.nodeValue))) break;
        }
        if (!node || !m) return;
        const orig = node.nodeValue;
        const to = parseInt(m[0].replace(/,/g, ""), 10);
        const commas = m[0].includes(",");
        const fmt = (v) => (commas ? v.toLocaleString("en-US") : String(v));
        if (!(from < to) || fmt(to) !== m[0]) return;
        const t0 = performance.now();
        const dur = ms || 900;
        const set = (v) => {
          node.nodeValue = orig.slice(0, m.index) + fmt(v) + orig.slice(m.index + m[0].length);
        };
        set(from);
        const tick = (now) => {
          const k = Math.min(1, (now - t0) / dur);
          if (k >= 1) {
            node.nodeValue = orig;
            return;
          }
          set(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))));
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      };

      const lineLen = (path) => {
        const svg = path.ownerSVGElement;
        if (!svg) return 0;
        const r = svg.getBoundingClientRect();
        const z = svg.clientWidth ? r.width / svg.clientWidth : 1;
        const w = r.width / z;
        const h = r.height / z;
        const d = path.getAttribute("d") || "";
        const pts = (d.match(/-?\d+(\.\d+)?/g) || []).map(Number);
        let L = 0;
        for (let i = 2; i + 1 < pts.length; i += 2) {
          L += Math.hypot(((pts[i] - pts[i - 2]) * w) / 100, ((pts[i + 1] - pts[i - 1]) * h) / 100);
        }
        return L;
      };

      /* Hero chart line draw-in & net worth count-up */
      each(".hx-stage", (st) =>
        seen(
          st,
          () => {
            const lines = [...st.querySelectorAll(".chart-plot .line:not(.is-compare)")].filter(
              (p) => p.ownerSVGElement && p.ownerSVGElement.clientWidth
            );
            lines.forEach((p) => {
              const L = Math.ceil(lineLen(p)) + 2;
              p.style.strokeDasharray = L;
              p.style.strokeDashoffset = L;
              p.style.transition = "none";
            });
            st.getBoundingClientRect();
            requestAnimationFrame(() => {
              st.classList.add("hx-in");
              lines.forEach((p) => {
                p.style.transition = "stroke-dashoffset 1s " + EASE + " .25s";
                p.style.strokeDashoffset = 0;
              });
              setTimeout(
                () =>
                  lines.forEach((p) => {
                    p.style.strokeDasharray = "";
                    p.style.strokeDashoffset = "";
                    p.style.transition = "";
                  }),
                1400
              );
              setTimeout(
                () =>
                  st.querySelectorAll(".hero-fig").forEach((el) => {
                    if (el.offsetParent) countUp(el, 278375, 900);
                  }),
                200
              );
            });
          },
          "0px 0px -60px 0px"
        )
      );

      /* Hairline rules and section heading reveals */
      each(".lp-facts", (el) => seen(el, () => el.classList.add("hx-in"), "0px 0px -20px 0px"));
      each(".lp-sec .lp-in", (el) => seen(el, () => el.classList.add("hx-in"), "0px 0px -40px 0px"));
      each(".lp-sec h2", (el) => seen(el, () => el.classList.add("hx-in"), "0px 0px -8% 0px"));

      /* Deploy strip: ink rule fills with scroll progress; steps stay lit once reached */
      each(".hx-deploy", (dep) => {
        const ol = dep.querySelector(".hx-steps");
        if (!ol) return;
        const steps = [...ol.children];
        if (steps.length < 2) return;
        let f = 0;
        track(dep, () => {
          const rr = ol.getBoundingClientRect();
          const v = viewport();
          const vert = steps[1].offsetTop > steps[0].offsetTop + 4;
          const line = v.top + v.h * 0.72;
          f = Math.max(f, Math.min(1, Math.max(0, (line - rr.top) / Math.max(rr.height, 320))));
          dep.style.setProperty("--f", f.toFixed(4));
          const span = vert ? ol.offsetHeight : ol.offsetWidth;
          if (!span) return;
          steps.forEach((s) => {
            if (!s.classList.contains("is-lit") && f > (vert ? s.offsetTop : s.offsetLeft) / span + 0.001) {
              s.classList.add("is-lit");
            }
          });
        });
      });

      /* Story scenes: sticky sizing helper */
      const sticky = (el) => getComputedStyle(el).position === "sticky";
      const size = (scene) => {
        const h = viewport().h;
        const sh = Math.max(620, Math.min(760, h - 40));
        scene.style.setProperty("--st-h", sh + "px");
        scene.style.setProperty("--st-top", Math.max(0, (h - sh) / 2) + "px");
      };

      /* Story 1: "In practice" pinned ask scene */
      each(".st-ask", (root) => {
        const scene = root.querySelector(".st-ask-scene");
        const stick = root.querySelector(".st-ask-stick");
        if (!scene || !stick) return;
        const els = [...root.querySelectorAll("[data-n]")];
        const set = (n) => {
          scene.dataset.step = n;
          els.forEach((e) => e.classList.toggle("is-in", +e.dataset.n <= n));
        };
        if (sticky(stick)) {
          size(scene);
          addEventListener("resize", () => size(scene));
          track(scene, (p) => set(p >= 0.72 ? 4 : p >= 0.52 ? 3 : p >= 0.3 ? 2 : p >= 0.02 ? 1 : 0), "pin-lead");
        } else {
          els.forEach((e) => reveal(e, { threshold: 0.3 }));
        }
      });

      /* Story 2: "The dashboard" pinned 4-screen showcase on desktop */
      each(".st-scr", (root) => {
        const scene = root.querySelector(".st-scr-scene");
        const stick = root.querySelector(".st-scr-stick");
        const list = root.querySelector(".st-items");
        const items = [...root.querySelectorAll(".st-item")];
        if (!scene || !stick || !list || !items.length) return;
        let cur = -1;
        const go = (i) => {
          if (i === cur) return;
          cur = i;
          items.forEach((it, k) => it.classList.toggle("is-on", k === i));
          list.style.setProperty("--act", i);
        };
        if (sticky(stick)) {
          size(scene);
          addEventListener("resize", () => size(scene));
          go(0);
          track(scene, (p) => go(p < 0.4 ? 0 : p < 0.6 ? 1 : p < 0.8 ? 2 : 3), "pin-lead");
        }
      });
    }

    /* Phone carousel scroll dots (passive indicator, works even with reduced motion) */
    if (canIO) {
      each(".st-scr", (root) => {
        const list = root.querySelector(".st-items");
        const items = [...root.querySelectorAll(".st-item")];
        const dots = [...root.querySelectorAll(".st-dots i")];
        if (!list || !items.length || !dots.length) return;
        const io = new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              if (e.isIntersecting) {
                const i = items.indexOf(e.target);
                dots.forEach((d, k) => d.classList.toggle("is-on", k === i));
              }
            }
          },
          { root: list, threshold: 0.6 }
        );
        items.forEach((it) => io.observe(it));
      });
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
