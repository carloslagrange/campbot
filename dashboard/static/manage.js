/* Add and remove campgrounds. The server keeps the changes; this is the dialog for them. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const FACING = [["North", 0], ["Northwest", 315], ["West", 270], ["Southwest", 225], ["South", 180], ["Southeast", 135], ["East", 90], ["Northeast", 45]];
  // Sections that start unticked. "(… & group sites)" after a normal loop doesn't count; "(Group site)" does.
  const extra = (name) => /group|day ?use|en ?route|hike|boat|volunteer/i.test(name.replace(/\(.*?\)/g, "")) || /\(\s*group/i.test(name);
  const SPANS = [[14, "2 weeks"], [30, "1 month"], [60, "2 months, suggested"], [91, "3 months"], [122, "4 months"], [152, "5 months"], [183, "Max, 6 months"]];
  let hooks = null, root = null, box = null, opener = null, timer = 0, ticket = 0, busy = false, confirming = null, park = null;
  let saving = null;  // the park whose window is being fetched; survives closing the dialog
  const $ = (s) => box.querySelector(s);

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status });
    return j;
  }
  const post = (body) => api("/api/campgrounds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  // Menu choices for how far ahead to search, each with the last night it reaches (never past what's bookable).
  function spans(current) {
    const last = hooks.list().map((c) => c.max_date).filter(Boolean).sort().pop();
    // Before any fetch has reported it, assume the usual six months.
    const limit = last ? new Date(`${last}T00:00`) : new Date(new Date().setHours(0, 0, 0, 0) + 181 * 864e5);
    const through = (days) => {
      let d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + days);
      if (limit && d > limit) d = limit;
      return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    };
    const list = SPANS.some(([v]) => v === current) ? SPANS : [...SPANS, [current, `${current} days`]].sort((a, b) => a[0] - b[0]);
    return list.map(([v, name]) => `<option value="${v}" ${v === current ? "selected" : ""}>${name} · to ${through(v)}</option>`).join("");
  }

  async function setWindow(id, days) {
    const cg = hooks.list().find((c) => c.id === id);
    saving = { id, days }; fail("");
    await renderList();
    let note;
    try {
      const r = await post({ window: id, days_ahead: days });
      note = r.warning ? `${cg.name}: window saved. ${r.warning}` : `${cg.name}: availability updated`;
    } catch (e) { note = `${cg.name}: ${e.message}`; fail(note); }
    saving = null;
    await hooks.changed(null, note);
    if (!root.hidden) await renderList();
  }

  function frame() {
    box.innerHTML = `
      <div class="bm-top"><div><div class="eyebrow">Campgrounds</div><h3 class="mg-title" id="mg-title">Manage your list</h3></div>
        <button type="button" class="pill icon-pill" data-mg="close" aria-label="Close">✕</button></div>
      <div id="mg-list"></div>
      <div class="section-gap eyebrow">Add a campground</div>
      <input type="search" class="mg-search" id="mg-search" placeholder="Search ReserveCalifornia parks, e.g. Carpinteria" autocomplete="off" aria-label="Search parks">
      <div id="mg-results" aria-live="polite"></div>
      <p class="mg-error" id="mg-error" role="alert" hidden></p>`;
    $("#mg-search").addEventListener("input", (e) => {
      clearTimeout(timer); park = null;
      const q = e.target.value.trim();
      timer = setTimeout(() => search(q), 300);
    });
  }

  function fail(message) { const el = $("#mg-error"); el.textContent = message || ""; el.hidden = !message; }

  async function renderList() {
    const cgs = hooks.list();
    const removed = await api("/api/removed").catch(() => []);
    const off = saving ? "disabled" : "";
    $("#mg-list").innerHTML = (cgs.length ? cgs.map((c) => `
      <div class="mg-row"><span class="mg-name">${esc(c.name)}</span>
        ${saving?.id === c.id ? `<span class="faint" role="status"><span class="spin"></span> Fetching availability…</span>` : ""}
        <label class="mg-span"><span class="eyebrow">Look ahead</span><select data-window="${esc(c.id)}" aria-label="How far ahead to search ${esc(c.name)}" ${off}>${spans(saving?.id === c.id ? saving.days : c.days_ahead)}</select></label>
        ${confirming === c.id
          ? `<span class="mg-confirm"><span class="faint">Stop tracking it?</span><button type="button" class="pill" data-mg="keep">Keep</button><button type="button" class="pill mg-danger" data-mg="remove" data-id="${esc(c.id)}">Remove</button></span>`
          : `<button type="button" class="pill" data-mg="ask" data-id="${esc(c.id)}" aria-label="Remove ${esc(c.name)}" ${off}>Remove</button>`}</div>`).join("")
      : `<p class="faint">No campgrounds yet. Search below to add one.</p>`)
      + removed.map((n) => `<div class="mg-row off"><span>${esc(n)} <span class="faint">· removed</span></span><button type="button" class="pill" data-mg="restore" data-name="${esc(n)}">Restore</button></div>`).join("");
  }

  async function search(q) {
    const mine = ++ticket, out = $("#mg-results");
    fail("");
    if (q.length < 3) { out.innerHTML = q ? `<p class="faint">Type at least 3 letters.</p>` : ""; return; }
    out.innerHTML = `<p class="skeleton"><span class="spin"></span> Searching…</p>`;
    try {
      const rows = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (mine !== ticket) return;
      out.innerHTML = rows.length ? rows.map((r) => `<button type="button" class="mg-result" data-mg="pick" data-id="${r.place_id}" ${r.tracked ? "disabled" : ""}>
        <span>${esc(r.name)}</span><span class="faint">${r.tracked ? "Already added" : esc(r.city)}</span></button>`).join("")
        : `<p class="faint">No ReserveCalifornia parks with bookable campsites match.</p>`;
    } catch (e) { if (mine === ticket) { out.innerHTML = ""; fail(e.message); } }
  }

  async function pick(id) {
    const mine = ++ticket, out = $("#mg-results");
    fail("");
    out.innerHTML = `<p class="skeleton"><span class="spin"></span> Loading sections…</p>`;
    try {
      const p = await api(`/api/place?id=${encodeURIComponent(id)}`);
      if (mine !== ticket) return;
      park = p;
      out.innerHTML = `<form id="mg-form">
        <h4 class="mg-park">${esc(p.name)} <span class="faint">${esc(p.city)}</span></h4>
        <fieldset><legend class="eyebrow">Sections to watch</legend>${p.sections.length ? p.sections.map((s) => `
          <label class="mg-check"><input type="checkbox" name="section" value="${s.facility_id}" ${extra(s.name) ? "" : "checked"}> ${esc(s.name)}</label>`).join("") : `<p class="faint">This park has no bookable sections.</p>`}</fieldset>
        <div class="mg-options">
          <label class="mg-field"><span class="eyebrow">Look ahead</span><select name="days">${spans(60)}</select></label>
          <label class="mg-check"><input type="checkbox" name="weekends" checked> Slack: weekend stays only</label>
          <label class="mg-check"><input type="checkbox" name="beach" ${p.beach ? "checked" : ""}> Beach campground (surf, tides, water temperature)</label>
          <label class="mg-field" id="mg-facing"><span class="eyebrow">Beach faces</span><select name="facing">${FACING.map(([n, v]) => `<option value="${v}" ${v === 225 ? "selected" : ""}>${n}</option>`).join("")}</select></label>
          <label class="mg-check"><input type="checkbox" name="aerial" checked> Build 3D Aerial view</label>
        </div>
        <button type="submit" class="pill primary mg-add" ${p.sections.length ? "" : "disabled"}>Add campground</button>
        <p class="faint mg-note">The 3D view takes a minute or two to build after adding. Where campsites aren't mapped, positions are approximate and you can correct them.</p></form>`;
      const form = $("#mg-form"), facing = () => ($("#mg-facing").hidden = !form.beach.checked);
      form.beach.addEventListener("change", facing); facing();
      form.addEventListener("submit", (e) => { e.preventDefault(); add(form); });
    } catch (e) { if (mine === ticket) { out.innerHTML = ""; fail(e.message); } }
  }

  async function add(form) {
    const facility_ids = [...form.querySelectorAll('[name="section"]:checked')].map((i) => Number(i.value));
    if (!facility_ids.length) return fail("Choose at least one section.");
    const button = form.querySelector(".mg-add");
    fail(""); busy = true; button.disabled = true; button.innerHTML = `<span class="spin"></span> Adding and fetching availability…`;
    try {
      const { id } = await post({ place_id: park.place_id, facility_ids, days_ahead: Number(form.days.value),
        weekends_only: form.weekends.checked, beach: form.beach.checked, beach_facing: Number(form.facing.value) });
      await finishAdding(id, park.name, form.aerial.checked);
    } catch (e) { fail(e.message); button.disabled = false; button.textContent = "Add campground"; }
    finally { busy = false; }
  }

  async function finishAdding(id, name, aerial) {
    let note = `${name} added`;
    try { await api(`/api/refresh?cg=${encodeURIComponent(id)}`, { method: "POST" }); }
    catch (e) { note = `${name} added. Press Refresh to fetch availability (${e.message})`; aerial = false; }
    if (aerial) {
      try { await api(`/api/aerial?cg=${encodeURIComponent(id)}`, { method: "POST" }); note = `${name} added. Building its 3D view…`; }
      catch (e) { note = `${name} added, but the 3D view didn't start (${e.message})`; }
    }
    close(true);
    await hooks.changed(id, note);
  }

  async function click(e) {
    if (e.target === root && !busy) return close();
    const b = e.target.closest("[data-mg]");
    if (!b || busy) return;
    const what = b.dataset.mg;
    if (what === "close") return close();
    if (what === "pick") return pick(b.dataset.id);
    if (what === "ask") { confirming = b.dataset.id; await renderList(); return box.querySelector('[data-mg="keep"]')?.focus(); }
    if (what === "keep") { confirming = null; return renderList(); }
    busy = true; b.disabled = true; fail("");
    try {
      if (what === "remove") {
        const { removed } = await api(`/api/campgrounds?cg=${encodeURIComponent(b.dataset.id)}`, { method: "DELETE" });
        confirming = null;
        await hooks.changed(null, `${removed} removed`);
        await renderList();
        const q = $("#mg-search").value.trim(); if (q) search(q);
      } else if (what === "restore") {
        const { id } = await post({ restore: b.dataset.name });
        await finishAdding(id, b.dataset.name);
      }
    } catch (err) { fail(err.message); b.disabled = false; }
    finally { busy = false; }
  }

  function close(force) {
    if (busy && force !== true) return;
    root.hidden = true; ticket++; clearTimeout(timer);
    opener?.focus();
  }

  /* hooks: {list() -> campgrounds, changed(selectId, message)} */
  function open(h, { place } = {}) {
    hooks = h; opener = document.activeElement; confirming = null;
    root = document.getElementById("manage"); box = root.querySelector(".modal");
    if (!root.dataset.bound) {
      root.dataset.bound = "1";
      root.addEventListener("click", (e) => { e.stopPropagation(); click(e); });
      root.addEventListener("change", (e) => { const m = e.target.closest("[data-window]"); if (m) setWindow(m.dataset.window, Number(m.value)); });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.hidden) close(); });
    }
    frame(); root.hidden = false; renderList();
    $("#mg-search").focus();
    if (place) pick(place);  // opened from Home's search with a park already chosen: go straight to its sections
  }

  window.Manage = { open };
})();
