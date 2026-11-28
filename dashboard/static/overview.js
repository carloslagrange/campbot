/* Weekends at a glance: one row per weekend, one column per campground. Used for the all-parks view and, with a
   single column, at the foot of each campground's page. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const md = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const shortName = (n) => n.replace(/ SP Beach Cottages$/, " Cottages");
  const SOON = 60;  // days shown until "Load all"
  // One per place the table appears.
  const view = (single) => ({ single, root: null, parks: [], openOnly: false, loadAll: false, arranging: false, run: 0 });
  const all = view(false), one = view(true);
  const parkData = (cg, data) => ({ cg, data, sites: data.sites.map((s) => ({ premium: s.premium, set: new Set(s.dates) })) });

  const unlisted = (p, day) => !!p.data?.listed_through && day > p.data.listed_through;

  // Counts for the Fri + Sat nights starting `fri`; null if that Friday is outside the park's data (past its
  // search window, or past the last night ReserveCalifornia has released).
  function weekend(p, fri) {
    if (!p.data || fri < p.data.start || fri >= p.data.end || unlisted(p, fri)) return null;
    const sat = iso(addDays(parse(fri), 1)), satKnown = sat < p.data.end && !unlisted(p, sat);
    const both = satKnown ? p.sites.filter((s) => s.set.has(fri) && s.set.has(sat)) : [];
    return {
      fri, sat, satKnown, both: both.length,
      friN: p.sites.filter((s) => s.set.has(fri)).length,
      satN: satKnown ? p.sites.filter((s) => s.set.has(sat)).length : 0,
      premium: p.cg.premium ? both.filter((s) => s.premium).length : 0,
    };
  }

  // Every upcoming Friday covered by at least one park.
  function fridays(parks) {
    const today = iso(new Date());
    const end = parks.reduce((m, p) => (p.data && p.data.end > m ? p.data.end : m), "");
    const out = [];
    let d = parse(today);
    while (d.getDay() !== 5) d = addDays(d, 1);
    for (; iso(d) < end; d = addDays(d, 7)) if (parks.some((p) => weekend(p, iso(d)))) out.push(iso(d));
    return out;
  }
  const hasOpening = (parks, fri) => parks.some((p) => { const w = weekend(p, fri); return w && (w.friN || w.satN); });

  function cell(p, fri) {
    const w = weekend(p, fri);
    if (!w) return `<td><div class="ov-cell out">${!p.data ? "No data" : unlisted(p, fri) && fri < p.data.end ? "No dates released" : "Not in search window"}</div></td>`;
    const any = w.friN || w.satN;
    const kind = w.both ? "open" : any ? "partial" : "none";
    const main = w.both ? `<b>${w.both}</b> <span>Fri + Sat</span>` : any ? `<span>Fri <b>${w.friN}</b> · Sat <b>${w.satKnown ? w.satN : "—"}</b></span>` : `<span>Booked</span>`;
    const sub = w.both ? `Fri ${w.friN} · Sat ${w.satN}${w.premium ? ` · ★ ${w.premium}` : ""}` : any ? "No 2-night stay" : "";
    // Open the stay with the most to offer: both nights, else the better single night.
    const day = w.both || w.friN >= w.satN ? w.fri : w.sat;
    const label = `${p.cg.name}, ${md(parse(fri))} weekend: ${w.both} sites free both nights, ${w.friN} Friday, ${w.satKnown ? w.satN : "unknown"} Saturday`;
    return `<td><button class="ov-cell ${kind}" data-ov-cg="${esc(p.cg.id)}" data-ov-day="${day}" data-ov-n="${w.both ? 2 : 1}" aria-label="${esc(label)}">
      <span class="ov-main">${main}</span>${sub ? `<span class="ov-sub">${sub}</span>` : ""}
      <span class="ov-wx" data-wx="${esc(p.cg.id)}|${fri}"></span></button></td>`;
  }

  // A column heading. With several parks it can be dragged; "Reorder" adds arrows for touch and keyboard.
  function heading(v, p, i) {
    const name = esc(shortName(p.cg.name)), movable = !v.single && v.parks.length > 1;
    const arrow = (step, mark, way) => `<button type="button" class="ov-move" data-ov="move" data-step="${step}" data-id="${esc(p.cg.id)}" aria-label="Move ${name} ${way}" ${v.parks[i + step] ? "" : "disabled"}>${mark}</button>`;
    return `<th scope="col"${movable ? ` data-col="${esc(p.cg.id)}" title="Drag to reorder"` : ""}>
      ${v.single ? `<span class="ov-park">${name}</span>` : `<button class="ov-park" data-ov-cg="${esc(p.cg.id)}">${name}</button>`}
      <span class="ov-sub">${p.data ? `through ${md(addDays(parse(p.data.end), -1))}` : esc(p.error)}</span>
      ${movable && v.arranging ? `<span class="ov-moves">${arrow(-1, "←", "left")}${arrow(1, "→", "right")}</span>` : ""}</th>`;
  }

  function render(v) {
    const scrolled = v.root.querySelector(".ov-scroll")?.scrollLeft || 0;
    const { parks } = v, every = fridays(parks);
    const list = v.openOnly ? every.filter((fri) => hasOpening(parks, fri)) : every;
    const soon = iso(addDays(new Date(), SOON));
    const rows = v.loadAll ? list : list.filter((fri) => fri < soon);
    const later = list.length - rows.length;
    v.root.innerHTML = `
      <div class="card-head"><div><div class="eyebrow">Weekends at a glance</div><h2>${v.single ? "When can we go?" : "Where can we go?"}</h2></div>
        <div class="head-actions">${!v.single && parks.length > 1 ? `<button class="pill" data-ov="arrange" aria-pressed="${v.arranging}">${v.arranging ? "Done" : "Reorder"}</button>` : ""}
          <button class="pill" data-ov="filter" aria-pressed="${v.openOnly}">Only weekends with openings</button></div></div>
      ${!parks.length ? `<p class="faint">No parks yet. Add one with ＋ in the sidebar.</p>` : rows.length ? `<div class="ov-scroll"><table class="ov${v.single ? " single" : ""}" style="--cols:${parks.length}">
        <thead><tr><th scope="col"><span class="eyebrow">Weekend</span></th>${parks.map((p, i) => heading(v, p, i)).join("")}</tr></thead>
        <tbody>${rows.map((fri) => `<tr><th scope="row"><span>${md(parse(fri))} – ${md(addDays(parse(fri), 1))}</span></th>${parks.map((p) => cell(p, fri)).join("")}</tr>`).join("")}</tbody>
      </table></div>` : `<p class="faint">No ${v.openOnly ? "weekends with openings" : "upcoming weekends"} ${later ? "in the next 2 months." : "in the data. Press Refresh to fetch live availability."}</p>`}
      <div class="ov-foot">
        <span class="faint">Large number = sites free both Friday and Saturday · ★ = premium among them · weather is Saturday's forecast, surf is a Saturday-morning estimate</span>
        ${later ? `<button class="pill" data-ov="all">Load all weekends (${later} more)</button>` : ""}
      </div>`;
    const box = v.root.querySelector(".ov-scroll");
    if (box) box.scrollLeft = scrolled;
    fillWeather(v, rows);
  }

  // ---------- reordering the all-parks columns ----------
  let reordered = null, said = null;  // reordered(ids) saves the new order
  function moveTo(id, to) {
    const from = all.parks.findIndex((p) => p.cg.id === id);
    if (from < 0 || to < 0 || to >= all.parks.length || to === from) return;
    const [p] = all.parks.splice(from, 1);
    all.parks.splice(to, 0, p);
    render(all);
    if (!said) {
      said = document.body.appendChild(document.createElement("div"));
      said.className = "sr-only"; said.setAttribute("role", "status");
    }
    said.textContent = `${p.cg.name} moved to column ${to + 1} of ${all.parks.length}`;
    reordered?.(all.parks.map((x) => x.cg.id));
  }

  // Drag a heading to move its whole column, as on an Asana board: the column lifts and follows the pointer, and the
  // others slide aside to open the gap where it will land. Mouse and pen only; touch uses Reorder's arrows.
  const GAP = 6;  // the table's border-spacing
  function bindDrag(el) {
    let d = null;
    const box = () => el.querySelector(".ov-scroll");
    const column = (table, k) => [...table.rows].map((r) => r.cells[k]);

    el.addEventListener("pointerdown", (e) => {
      const th = e.target.closest?.("th[data-col]");
      if (!th || e.button !== 0 || e.pointerType === "touch" || e.target.closest(".ov-move")) return;
      d = { th, id: th.dataset.col, x0: e.clientX, y0: e.clientY, x: e.clientX, live: false };
    });

    function lift() {
      const table = d.th.closest("table"), head = table.rows[0], scroller = box(), sr = scroller.getBoundingClientRect();
      d.table = table; d.scroller = scroller;
      d.from = d.th.cellIndex - 1;
      // Every column's place in the scrolled content, measured before anything moves.
      d.cols = [...head.cells].slice(1).map((c, i) => {
        const r = c.getBoundingClientRect();
        return { cells: column(table, i + 1), left: r.left - sr.left + scroller.scrollLeft, width: r.width };
      });
      d.to = d.from;
      const me = d.cols[d.from], r = d.th.getBoundingClientRect();
      d.grab = d.x0 - r.left;
      // The lifted copy: the column's own cells in a table of their own, sized as they are now.
      const ghost = document.createElement("table");
      ghost.className = table.className + " ov-ghost";
      ghost.style.width = `${me.width}px`;
      [...table.rows].forEach((row, i) => {
        const tr = ghost.insertRow(), c = me.cells[i].cloneNode(true);
        c.style.height = `${row.getBoundingClientRect().height}px`;
        tr.appendChild(c);
      });
      const wrap = document.createElement("div");
      wrap.className = "ov-lift";
      wrap.appendChild(ghost);
      wrap.style.left = `${r.left - GAP}px`;
      wrap.style.top = `${r.top - GAP}px`;
      wrap.style.width = `${me.width + 2 * GAP}px`;
      document.body.appendChild(wrap);
      d.wrap = wrap; d.left0 = r.left - GAP;
      me.cells.forEach((c) => c.classList.add("ov-gap"));
      d.cols.forEach((c) => c.cells.forEach((x) => x.classList.add("ov-sliding")));
      el.classList.add("ov-dragging");
      document.body.classList.add("ov-grabbing");
      requestAnimationFrame(() => wrap.classList.add("up"));
      d.live = true;
      d.tick = requestAnimationFrame(edgeScroll);
    }

    // Near either edge of the table, keep scrolling so far columns can be reached.
    function edgeScroll() {
      if (!d?.live) return;
      const r = d.scroller.getBoundingClientRect(), zone = 48;
      const push = d.x < r.left + zone ? -(r.left + zone - d.x) : d.x > r.right - zone ? d.x - (r.right - zone) : 0;
      if (push) { d.scroller.scrollLeft += Math.max(-18, Math.min(18, push / 3)); place(); }
      d.tick = requestAnimationFrame(edgeScroll);
    }

    // Where the lifted column would land, and slide the others to open that gap.
    function place() {
      const sr = d.scroller.getBoundingClientRect(), me = d.cols[d.from];
      const centre = d.x - d.grab + me.width / 2 - sr.left + d.scroller.scrollLeft;
      let to = 0;
      d.cols.forEach((c, i) => { if (i !== d.from && c.left + c.width / 2 < centre) to++; });
      if (to === d.to) return;
      d.to = to;
      const step = me.width + GAP;
      let gap = 0;
      d.cols.forEach((c, i) => {
        if (i === d.from) return;
        let shift = 0;
        if (d.from < to && i > d.from && i <= to) { shift = -step; gap += c.width + GAP; }
        if (to < d.from && i >= to && i < d.from) { shift = step; gap -= c.width + GAP; }
        c.cells.forEach((x) => (x.style.transform = shift ? `translateX(${shift}px)` : ""));
      });
      me.cells.forEach((x) => (x.style.transform = gap ? `translateX(${gap}px)` : ""));
    }

    el.addEventListener("pointermove", (e) => {
      if (!d) return;
      d.x = e.clientX;
      if (!d.live) {
        if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return;
        if (!d.th.isConnected || !box()) { d = null; return; }
        try { el.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
        lift();
      }
      d.wrap.style.transform = `translateX(${e.clientX - d.x0}px)`;
      place();
    });

    function settle(keep) {
      const done = d;
      d = null;
      if (!done?.live) return;
      cancelAnimationFrame(done.tick);
      el.classList.remove("ov-dragging");
      document.body.classList.remove("ov-grabbing");
      // A drag ends without the click that would open the park.
      const eat = (e) => { e.stopPropagation(); e.preventDefault(); };
      window.addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
      const to = keep ? done.to : done.from;
      if (!keep) done.cols.forEach((c) => c.cells.forEach((x) => (x.style.transform = "")));
      // Glide the copy into the gap, then put the real column there.
      const target = done.cols[done.from].cells[0].getBoundingClientRect();
      const landed = () => {
        done.wrap.remove();
        if (to !== done.from) moveTo(done.id, to);
        else done.cols.forEach((c) => c.cells.forEach((x) => { x.style.transform = ""; x.classList.remove("ov-gap", "ov-sliding"); }));
      };
      done.wrap.classList.remove("up");
      done.wrap.classList.add("down");
      done.wrap.style.transform = `translateX(${target.left - GAP - done.left0}px)`;
      done.wrap.addEventListener("transitionend", landed, { once: true });
      setTimeout(() => done.wrap.isConnected && landed(), 300);  // in case no transition runs
    }
    el.addEventListener("pointerup", () => settle(true));
    el.addEventListener("pointercancel", () => settle(false));
    window.addEventListener("keydown", (e) => { if (e.key === "Escape" && d?.live) settle(false); });
  }

  // Forecasts arrive after the table; weekends beyond the forecast range stay blank.
  async function fillWeather(v, rows) {
    const mine = ++v.run;
    await Promise.all(v.parks.map(async (p) => {
      const days = rows.map((fri) => iso(addDays(parse(fri), 1)));
      const out = await Wx.outlook(p.cg, days);
      if (mine !== v.run) return;
      rows.forEach((fri, i) => {
        const el = v.root.querySelector(`[data-wx="${CSS.escape(`${p.cg.id}|${fri}`)}"]`), o = out[i];
        if (!el) return;
        el.textContent = [o.weather, o.surf].filter(Boolean).join(" · ");
        el.title = o.title;
      });
    }));
  }

  // `load(cg)` resolves to the park's availability entry.
  async function show(el, cgs, load) {
    all.root = el;
    if (!el.dataset.drag) { el.dataset.drag = "1"; bindDrag(el); }
    const mine = ++all.run;
    el.innerHTML = `<p class="skeleton"><span class="spin"></span> Loading all parks…</p>`;
    const loaded = await Promise.all(cgs.map(async (cg) => {
      try {
        return parkData(cg, await load(cg));
      } catch (e) {
        return { cg, data: null, sites: [], error: e.message };
      }
    }));
    if (mine !== all.run) return null;
    all.parks = loaded;
    render(all);
    return loaded;
  }

  // The same table for one park, from data the page already has.
  function park(el, cg, data) {
    if (one.parks[0]?.cg.id !== cg.id) one.loadAll = false;
    one.root = el;
    one.parks = [parkData(cg, data)];
    render(one);
  }

  // The openings filter, "Load all" and reordering.
  function click(e) {
    const b = e.target.closest("[data-ov]");
    if (!b) return;
    const v = one.root?.contains(b) ? one : all;
    const what = b.dataset.ov;
    if (what === "move") {
      const { id, step } = b.dataset;
      moveTo(id, all.parks.findIndex((p) => p.cg.id === id) + Number(step));
      // Stay on the same park's arrow, or its other one once it reaches an end.
      const mine = [...all.root.querySelectorAll(`.ov-move[data-id="${CSS.escape(id)}"]`)];
      return (mine.find((x) => x.dataset.step === step && !x.disabled) || mine.find((x) => !x.disabled))?.focus();
    }
    if (what === "all") v.loadAll = true;
    else if (what === "arrange") v.arranging = !v.arranging;
    else v.openOnly = !v.openOnly;
    render(v);
    v.root.querySelector(`[data-ov="${what}"]`)?.focus();
  }

  window.Overview = { show, park, click, cancel: () => { all.run++; }, onReorder: (fn) => (reordered = fn) };
})();
