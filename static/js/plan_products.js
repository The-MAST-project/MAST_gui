/* Plan-products page: fetches the control endpoint /data/plan-products/<ulid> and renders a bare
 * page with an execution Gantt and a collapsible Stage -> producer -> files tree. FITS open in JS9
 * on demand; thumbnails load lazily. No framework -- plain DOM. */
(function () {
  "use strict";

  const PHASE_OF = { "unit-focusing": "focusing", "unit-acquiring": "acquiring", "unit-guiding": "guiding" };
  const TERMINAL = ["completed", "failed", "aborted", "canceled"];
  const THUMB_KINDS = new Set(["star_map", "shadow", "vcurve", "image"]);

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === "class") n.className = attrs[k];
      else if (k === "text") n.textContent = attrs[k];
      else if (k === "html") n.innerHTML = attrs[k];
      else if (k in n) n[k] = attrs[k];       // src, href, value, title, loading, onclick…
      else n.setAttribute(k, attrs[k]);
    }
    (children || []).forEach((c) => c != null && n.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
    return n;
  }
  const ms = (s) => (s ? Date.parse(s) : NaN);
  const whenOf = (events, what) => { const e = events.find((x) => x.what === what); return e ? ms(e.when) : NaN; };
  const fmtBytes = (b) => (b == null ? "" : b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(0) + " KB" : (b / 1048576).toFixed(1) + " MB");
  const fmtTime = (s) => (s ? new Date(s).toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z") : "—");

  // ---- Gantt ---------------------------------------------------------------
  function buildLanes(events) {
    const units = {};
    let specStart = NaN, specEnd = NaN;
    for (const e of events) {
      if (PHASE_OF[e.what]) {
        const u = (e.details && e.details[0]) || "unit";
        (units[u] = units[u] || []).push({ phase: PHASE_OF[e.what], t: ms(e.when) });
      } else if (e.what === "exposing") specStart = ms(e.when);
      else if (e.what === "spec-completed" || e.what === "spec-failed") specEnd = ms(e.when);
    }
    const t0 = whenOf(events, "executing");
    let tEnd = NaN;
    for (const w of TERMINAL) { const t = whenOf(events, w); if (!isNaN(t)) tEnd = t; }
    const lanes = [];
    Object.keys(units).forEach((u) => {
      const ph = units[u].sort((a, b) => a.t - b.t);
      const segs = ph.map((p, i) => {
        let end = i + 1 < ph.length ? ph[i + 1].t : (!isNaN(specStart) ? specStart : tEnd);
        if (!(end > p.t)) end = p.t + 1000;
        return { phase: p.phase, start: p.t, end };
      });
      lanes.push({ label: u, segs });
    });
    if (!isNaN(specStart)) lanes.push({ label: "spec", segs: [{ phase: "spec", start: specStart, end: !isNaN(specEnd) ? specEnd : tEnd }] });
    const allStarts = lanes.flatMap((l) => l.segs.map((s) => s.start));
    const allEnds = lanes.flatMap((l) => l.segs.map((s) => s.end));
    const lo = !isNaN(t0) ? t0 : (allStarts.length ? Math.min(...allStarts) : 0);
    const hi = !isNaN(tEnd) ? tEnd : (allEnds.length ? Math.max(...allEnds) : lo + 1000);
    return { lo, hi: hi > lo ? hi : lo + 1000, lanes };
  }

  const SVGNS = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs) { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }

  function renderGantt(exec) {
    const wrap = document.getElementById("pp-gantt");
    const host = document.getElementById("pp-gantt-svg");
    host.innerHTML = "";
    const events = exec.events || [];
    const { lo, hi, lanes } = buildLanes(events);
    if (!lanes.length) { wrap.style.display = "none"; return; }
    wrap.style.display = "";

    const W = Math.max(640, host.clientWidth || 900), padL = 90, padR = 16, padT = 10, rowH = 26, gap = 8;
    const plotW = W - padL - padR, H = padT + lanes.length * (rowH + gap) + 24;
    const x = (t) => padL + ((t - lo) / (hi - lo)) * plotW;
    const svg = svgEl("svg", { width: "100%", viewBox: `0 0 ${W} ${H}`, height: H });

    lanes.forEach((lane, i) => {
      const y = padT + i * (rowH + gap);
      svg.appendChild(svgEl("line", { x1: padL, y1: y + rowH + gap / 2, x2: W - padR, y2: y + rowH + gap / 2, stroke: "#eee" }));
      const lbl = svgEl("text", { x: padL - 8, y: y + rowH / 2 + 4, "text-anchor": "end", class: "pp-gantt-row-label" });
      lbl.textContent = lane.label;
      svg.appendChild(lbl);
      lane.segs.forEach((s) => {
        const x0 = x(s.start), w = Math.max(2, x(s.end) - x(s.start));
        const rect = svgEl("rect", { x: x0, y, width: w, height: rowH, rx: 3, class: "pp-seg pp-seg-" + s.phase });
        rect.appendChild(svgEl("title", {})).textContent =
          `${lane.label} · ${s.phase}\n${fmtTime(s.start)} → ${fmtTime(s.end)}`;
        svg.appendChild(rect);
        if (w > 44) { const t = svgEl("text", { x: x0 + 4, y: y + rowH / 2 + 4, class: "pp-seg-label" }); t.textContent = s.phase; svg.appendChild(t); }
      });
    });
    // time axis: start + end ticks
    [lo, hi].forEach((t, k) => {
      const tx = svgEl("text", { x: k === 0 ? padL : W - padR, y: H - 6, "text-anchor": k === 0 ? "start" : "end", class: "pp-gantt-row-label" });
      tx.textContent = fmtTime(t).replace(/^.* /, "");
      svg.appendChild(tx);
    });
    host.appendChild(svg);
  }

  // ---- Tree ----------------------------------------------------------------
  function tile(f) {
    if (THUMB_KINDS.has(f.kind) && f.exists && f.url) {
      const a = el("a", { href: f.url, target: "_blank", class: "pp-tile text-decoration-none text-reset" }, [
        el("img", { src: f.url, loading: "lazy", alt: f.name, title: f.name }),
        el("div", { class: "pp-name text-muted mt-1", text: f.name }),
      ]);
      return a;
    }
    if (f.kind === "fits") {
      const btn = el("button", {
        class: "btn btn-outline-secondary d-flex flex-column align-items-center justify-content-center pp-fits-btn",
        title: f.name, onclick: () => openJs9(f.url, f.name),
      }, [el("i", { class: "bi bi-image fs-3" }), el("div", { class: "small", text: "Open in JS9" })]);
      if (!f.exists || !f.url) { btn.disabled = true; btn.title = f.name + " (not on the share yet)"; }
      return el("div", { class: "pp-tile" }, [btn, el("div", { class: "pp-name text-muted mt-1", text: `${f.name} · ${fmtBytes(f.bytes)}` })]);
    }
    if (f.kind === "marker") return null; // shown as a tag on the group header instead
    const icon = f.kind === "guide_log" ? "bi-journal-text" : f.kind === "json" ? "bi-filetype-json" : "bi-file-earmark-text";
    const a = el("a", { href: f.url || "#", target: "_blank", class: "btn btn-sm btn-outline-secondary text-truncate", title: f.name, style: "max-width: 320px;" },
      [el("i", { class: "bi " + icon + " me-1" }), f.name]);
    if (!f.url) a.classList.add("disabled");
    return a;
  }

  function renderTree(exec) {
    const root = document.getElementById("pp-tree");
    root.innerHTML = "";
    (exec.stages || []).forEach((stage) => {
      root.appendChild(el("h5", { class: "mt-3 mb-2", text: stage.stage }));
      (stage.producers || []).forEach((prod) => {
        // group this producer's files by subpath
        const groups = {};
        (prod.files || []).forEach((f) => { (groups[f.subpath] = groups[f.subpath] || []).push(f); });
        Object.keys(groups).sort().forEach((sub) => {
          const files = groups[sub];
          const markers = files.filter((f) => f.kind === "marker");
          const shown = files.filter((f) => f.kind !== "marker");
          const label = sub ? sub : "(root)";
          const det = el("details", { class: "card mb-2" });
          const sum = el("summary", { class: "card-header py-2 d-flex align-items-center gap-2" }, [
            el("i", { class: "bi bi-folder2 text-secondary" }),
            el("strong", { text: prod.producer }),
            el("span", { class: "text-muted small", text: "/ " + label }),
            el("span", { class: "badge bg-secondary ms-1", text: String(shown.length) }),
          ]);
          markers.forEach((m) => sum.appendChild(el("span", { class: "badge bg-light text-dark border", title: "marker file", text: m.name })));
          det.appendChild(sum);
          const body = el("div", { class: "card-body d-flex flex-wrap gap-3 align-items-start" });
          shown.forEach((f) => { const t = tile(f); if (t) body.appendChild(t); });
          det.appendChild(body);
          root.appendChild(det);
        });
      });
    });
  }

  // ---- JS9 -----------------------------------------------------------------
  function openJs9(url, name) {
    if (!url) return;
    document.getElementById("js9-title").textContent = name;
    const modalEl = document.getElementById("js9-modal");
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    const load = () => {
      modalEl.removeEventListener("shown.bs.modal", load);
      try {
        // The display was registered while the modal was hidden; make sure it has a real size now.
        if (window.JS9 && JS9.ResizeDisplay) { try { JS9.ResizeDisplay("JS9", 680, 680); } catch (_) { /* older JS9 */ } }
        JS9.Load(url, { display: "JS9" });
      } catch (e) { console.error("JS9 load failed", e); document.getElementById("js9-title").textContent = name + " — JS9 unavailable"; }
    };
    modalEl.addEventListener("shown.bs.modal", load);
    modal.show();
  }

  // ---- Identity + execution switch ----------------------------------------
  function outcomeBadge(outcome) {
    const b = document.getElementById("pp-outcome");
    b.textContent = outcome || "unknown";
    b.className = "badge rounded-pill text-dark pp-badge-" + (outcome || "unknown");
  }

  function renderExecution(resp, idx) {
    const exec = resp.executions[idx];
    const plan = resp.plan || {};
    document.getElementById("pp-target").textContent = plan.target || resp.ulid;
    outcomeBadge(exec.outcome);
    document.getElementById("pp-when").textContent =
      `exec ${exec.name}  ·  ${fmtTime(exec.started)} → ${fmtTime(exec.ended)}`;
    renderGantt(exec);
    renderTree(exec);
  }

  function renderExecSwitch(resp, onPick) {
    const host = document.getElementById("pp-exec-switch");
    host.innerHTML = "";
    if ((resp.executions || []).length <= 1) return;
    const sel = el("select", { class: "form-select form-select-sm", style: "min-width: 230px;" });
    resp.executions.forEach((e, i) => sel.appendChild(el("option", { value: String(i), text: `${e.name} (${e.outcome})` })));
    sel.addEventListener("change", () => onPick(parseInt(sel.value, 10)));
    host.appendChild(el("label", { class: "form-label small text-muted mb-0 me-2", text: "Execution" }));
    host.appendChild(sel);
  }

  async function init() {
    const ulid = window.PLAN_ULID;
    const resp = await ControlApi("/data/plan-products/" + encodeURIComponent(ulid));
    if (!resp || !resp.executions || resp.executions.length === 0) {
      document.getElementById("pp-empty").style.display = "";
      document.getElementById("pp-target").textContent = (resp && resp.plan && resp.plan.target) || ulid;
      outcomeBadge("unknown");
      return;
    }
    renderExecSwitch(resp, (i) => renderExecution(resp, i));
    renderExecution(resp, 0); // newest first
    window.addEventListener("resize", () => renderGantt(resp.executions[0]));
  }

  document.addEventListener("DOMContentLoaded", init);
})();
