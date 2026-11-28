/* Watch list: dates and sites to watch for openings, and how often to check them. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const day = (s) => parse(s).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const later = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const nightsText = (n) => `${n} night${n > 1 ? "s" : ""}`;
  const every = (m) => (m < 60 ? `Every ${m} minutes` : m === 60 ? "Every hour" : `Every ${m / 60} hours`);
  let root = null, box = null, data = null, hooks = null, opener = null, busy = false, picker = null;
  let preset = null, sitesReady = null;  // a site picked on a map, to fill into the form
  let tab = "watching", chosenTab = false;  // chosenTab: don't switch away once the person has picked one
  const TABS = [["watching", "Watching"], ["add", "Add a watch"]];
  const $ = (s) => box.querySelector(s);

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const post = (url, body) => api(url, { method: "POST", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });

  // The top bar's button shows how many watches have something open.
  function badge() {
    const n = data ? data.items.filter((w) => w.found.length).length : 0;
    const el = document.getElementById("watch-count");
    el.textContent = n || ""; el.hidden = !n;
    document.getElementById("watch-open").setAttribute("aria-label", n ? `Watch list, ${n} with openings` : "Watch list");
  }
  async function load() { try { data = await api("/api/watches"); badge(); } catch (e) { /* the dashboard still works */ } }

  function describe(w) {
    const numbers = w.sites.map((s) => s.number);
    const sites = w.label ? `${w.label} (${numbers.length})` : !numbers.length ? "Any site"
      : numbers.length > 6 ? `${numbers.length} sites: ${numbers.slice(0, 4).join(", ")}…` : numbers.join(", ");
    const when = w.until ? `${day(w.checkin)} to ${day(w.until)} · ${w.nights}+ night${w.nights > 1 ? "s" : ""}`
      : w.checkin ? `${day(w.checkin)} · ${nightsText(w.nights)}` : w.weekends ? "any weekend night" : "any night";
    return `${sites} · ${when}`;
  }

  function state(w) {
    if (w.note === "passed") return `<span class="faint">These dates have passed.</span>`;
    if (w.note === "removed") return `<span class="faint">This park is no longer on your list.</span>`;
    const failed = w.error ? `<span class="wl-error">Last check failed: ${esc(w.error)}</span>` : "";
    if (w.note === "unreleased") return `${failed}<span class="faint">Waiting: these dates aren't released yet.</span>`;
    if (!w.found.length) return `${failed}<span class="faint">${w.checked_at ? "Waiting: nothing open." : "Not checked yet."}</span>`;
    const chip = (f) => {
      // In a range, openings are grouped by first night, so each says only how long it runs.
      const text = `${esc(f.number)}${w.until ? ` · ${nightsText(f.nights)}` : w.checkin ? "" : ` · ${day(f.date)}`}`;
      return f.url ? `<a class="wl-chip" href="${esc(f.url)}" target="_blank" rel="noopener" title="Book ${esc(f.type)} ${esc(f.number)}, ${day(f.date)}">${text} ↗</a>` : `<span class="wl-chip">${text}</span>`;
    };
    if (w.until) {
      const group = (list) => [...list.reduce((m, f) => m.set(f.date, [...(m.get(f.date) || []), f]), new Map())]
        .map(([date, found]) => `<div class="wl-date">From ${day(date)}</div><div class="wl-open">${found.map(chip).join("")}</div>`).join("");
      const rest = w.found.slice(12);
      return `${failed}<span class="wl-open"><b>Open now</b><span class="faint">${w.found.length}${w.found.length >= 200 ? " or more" : ""} opening${w.found.length > 1 ? "s" : ""}</span></span>${group(w.found.slice(0, 12))}${rest.length
        ? `<details class="wl-rest"><summary>Show ${rest.length} more</summary><div class="wl-state">${group(rest)}</div></details>` : ""}`;
    }
    const rest = w.found.slice(6);
    return `${failed}<span class="wl-open"><b>Open now</b>${w.found.slice(0, 6).map(chip).join("")}</span>${rest.length
      ? `<details class="wl-rest"><summary>Show ${rest.length} more</summary><div class="wl-open">${rest.map(chip).join("")}</div></details>` : ""}`;
  }

  function showTab(name) {
    tab = name;
    SitePicker.hidePreview();
    box.querySelectorAll('[role="tab"]').forEach((b) => { const on = b.dataset.tab === name; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
    box.querySelectorAll('[role="tabpanel"]').forEach((p) => (p.hidden = p.dataset.panel !== name));
    box.scrollTop = 0;
  }

  function renderList() {
    $("#wl-tab-watching").textContent = data.items.length ? `Watching (${data.items.length})` : "Watching";
    $("#wl-list").innerHTML = data.items.length ? data.items.map((w) => `
      <div class="wl-item" data-item="${esc(w.id)}">
        <div class="wl-text"><div><b>${esc(w.park)}</b> <span class="muted">${esc(describe(w))}</span></div>
          ${w.checked_at ? `<div class="faint wl-when">Checked ${new Date(w.checked_at * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</div>` : ""}</div>
        <div class="wl-buttons">${w.note === "passed" || w.note === "removed" ? "" : `<button type="button" class="pill" data-wl="check" data-id="${esc(w.id)}">Check now</button>`}
          <button type="button" class="pill" data-wl="remove" data-id="${esc(w.id)}" aria-label="Remove ${esc(w.park)}, ${esc(describe(w))}">Remove</button></div>
        <div class="wl-state">${state(w)}</div>
      </div>`).join("")
      : `<div class="wl-none"><p class="faint">Nothing on your watch list yet. Add dates or sites here, or use “Watch these dates” on a park page.</p>
          <button type="button" class="pill primary" data-wl="new">Add a watch</button></div>`;
  }

  function renderSchedule() {
    const s = data.settings, running = data.ran_at && Date.now() / 1000 - data.ran_at < 900;
    const options = (list, value) => list.map((m) => `<option value="${m}" ${m === value ? "selected" : ""}>${every(m)}${m === (list === data.choices.dated ? 15 : 60) ? " (recommended)" : ""}</option>`).join("");
    $("#wl-schedule").innerHTML = `
      <label class="wl-field"><span class="eyebrow">Dated watches</span><select data-set="dated_minutes">${options(data.choices.dated, s.dated_minutes)}</select></label>
      <label class="wl-field"><span class="eyebrow">Any-date watches</span><select data-set="any_minutes">${options(data.choices.any, s.any_minutes)}</select></label>
      <label class="wl-field" ${s.all_day ? "hidden" : ""}><span class="eyebrow">Start time</span><input type="time" data-set="start" value="${esc(s.start)}"></label>
      <label class="wl-field" ${s.all_day ? "hidden" : ""}><span class="eyebrow">End time</span><input type="time" data-set="end" value="${esc(s.end)}"></label>
      <label class="wl-check"><input type="checkbox" data-set="all_day" ${s.all_day ? "checked" : ""}> Around the clock</label>
      <label class="wl-check"><input type="checkbox" data-set="paused" ${s.paused ? "checked" : ""}> Pause these checks</label>
      <p class="wl-usage wide">About <b>${data.requests_per_day.toLocaleString()}</b> ReserveCalifornia requests a day for this list.</p>
      <p class="faint mg-note wide">${running ? "Automatic checks are running." : "Automatic checks aren't running on this computer, so no alerts will be sent."} You get an alert when something newly opens (choose where under Alerts in the sidebar). Checks only run while this computer is awake.</p>`;
  }

  function fail(message) {
    const el = $("#wl-error"); el.textContent = message || ""; el.hidden = !message;
    if (message) el.scrollIntoView({ block: "nearest" });  // the button that failed may be far below it
  }
  function render() { renderList(); renderSchedule(); badge(); }

  function frame() {
    SitePicker.hidePreview();
    const parks = hooks.parks(), current = preset?.cg || hooks.current();
    const first = iso(new Date());
    box.innerHTML = `
      <div class="bm-top"><div><div class="eyebrow">Watch list</div><h3 class="mg-title" id="wl-title">Watching for openings</h3></div>
        <button type="button" class="pill icon-pill" data-wl="close" aria-label="Close">✕</button></div>
      <div class="wl-tabs" role="tablist" aria-label="Watch list">${TABS.map(([id, name]) => `<button type="button" role="tab" id="wl-tab-${id}" data-tab="${id}" aria-controls="wl-panel-${id}">${name}</button>`).join("")}</div>
      <p class="mg-error" id="wl-error" role="alert" hidden></p>
      <div role="tabpanel" id="wl-panel-watching" data-panel="watching" aria-labelledby="wl-tab-watching"><div id="wl-list"><p class="skeleton"><span class="spin"></span> Loading…</p></div></div>
      <div role="tabpanel" id="wl-panel-add" data-panel="add" aria-labelledby="wl-tab-add"><form id="wl-form" class="wl-grid">
        <label class="wl-field wide"><span class="eyebrow">Park</span><select name="cg">${parks.map((p) => `<option value="${esc(p.id)}" ${p.id === current ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
        <div class="wl-field wide" role="radiogroup" aria-labelledby="wl-when"><span class="eyebrow" id="wl-when">When</span>
          <div class="wl-choices"><label><input type="radio" name="when" value="dates" checked> Certain dates</label>
            <label><input type="radio" name="when" value="range"> Date range</label>
            <label><input type="radio" name="when" value="any"> Any date</label></div></div>
        <label class="wl-field" data-dated><span class="eyebrow" id="wl-from">Check-in</span><input type="date" name="checkin" min="${first}" value="${esc(hooks.date() || first)}"></label>
        <label class="wl-field" data-range hidden><span class="eyebrow">To (check-out)</span><input type="date" name="until" min="${first}" value="${later(hooks.date() || first, 7)}"></label>
        <label class="wl-field" data-dated id="wl-nights"><span class="eyebrow">Nights</span><select name="nights">${Array.from({ length: 14 }, (_, i) => `<option value="${i + 1}" ${i + 1 === hooks.nights() ? "selected" : ""}>${nightsText(i + 1)}</option>`).join("")}</select></label>
        <label class="wl-check wide" id="wl-weekends" hidden><input type="checkbox" name="weekends" checked> Weekend nights only (Friday and Saturday)</label>
        <div class="wl-field wide"><span class="eyebrow">Sites</span><div id="wl-picker"></div></div>
        <div class="wl-sched wide" role="group" aria-labelledby="wl-sched-title">
          <div><span class="eyebrow" id="wl-sched-title">Check schedule</span> <span class="faint">Applies to every watch and saves as you change it.</span></div>
          <div id="wl-schedule" class="wl-grid"><p class="skeleton wide"><span class="spin"></span> Loading…</p></div></div>
        <button type="submit" class="pill primary mg-add wide">Add to watch list</button>
      </form></div>`;
    showTab(tab);
    const form = $("#wl-form");
    picker = SitePicker.create($("#wl-picker"));
    const loadSites = async () => {
      const id = form.cg.value;
      let sites = [], maps = [];
      try { ({ sites, facilities: maps } = await api(`/api/availability?cg=${encodeURIComponent(id)}`)); } catch (e) { /* the list says to refresh */ }
      if (!form.isConnected || form.cg.value !== id) return;
      picker.setSites(sites, maps);
      if (preset?.cg === id) picker.select(preset.sites);
      preset = null;
    };
    form.cg.addEventListener("change", loadSites); sitesReady = loadSites();
    const mode = () => {
      const any = form.when.value === "any", range = form.when.value === "range";
      form.querySelectorAll("[data-dated]").forEach((el) => (el.hidden = any));
      form.querySelector("[data-range]").hidden = !range;
      $("#wl-from").textContent = range ? "From" : "Check-in";
      $("#wl-nights").classList.toggle("wide", range);
      $("#wl-nights .eyebrow").textContent = range ? "Nights needed in a row (at least)" : "Nights";
      if (range && form.until.value <= form.checkin.value) form.until.value = later(form.checkin.value, 7);
      $("#wl-weekends").hidden = !any;
      picker.setRequired(any);
    };
    form.addEventListener("change", mode); mode();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const any = form.when.value === "any", range = form.when.value === "range";
      const sites = picker.keys();
      if (any && !sites.length) return fail("Choose at least one site for an any-date watch.");
      let added = false;
      act(form.querySelector(".mg-add"), async () => {
        data = await post("/api/watches", { cg: form.cg.value, sites, label: picker.label(), weekends: form.weekends.checked,
          ...(any ? {} : { checkin: form.checkin.value, nights: Number(form.nights.value), ...(range ? { until: form.until.value } : {}) }) });
        picker.clear(); added = true;
      }).then(() => { if (added) reveal(data.items[data.items.length - 1]); });
    });
  }

  // After adding, show the new watch (and whether anything is already open).
  function reveal(watch) {
    showTab("watching");
    $("#wl-tab-watching").focus({ preventScroll: true });
    const row = box.querySelector(`[data-item="${CSS.escape(watch.id)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    row?.classList.add("new");
  }

  async function act(button, work) {
    if (busy) return;
    busy = true; fail("");
    const label = button?.innerHTML;
    if (button) { button.disabled = true; button.innerHTML = `<span class="spin"></span> Checking…`; }
    try { await work(); render(); }
    catch (e) { fail(e.message); }
    finally { busy = false; if (button?.isConnected) { button.disabled = false; button.innerHTML = label; } }
  }

  function close() { SitePicker.hidePreview(); root.hidden = true; opener?.focus(); }

  /* h: {parks() -> campgrounds, current() -> id, date(), nights()}
     from: {cg, sites: [keys]} to open on the "Add a watch" tab with those sites chosen */
  async function open(h, from) {
    hooks = h; opener = document.activeElement; preset = from || null;
    root = document.getElementById("watchlist"); box = root.querySelector(".modal");
    if (!root.dataset.bound) {
      root.dataset.bound = "1";
      root.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.target === root) return close();
        const pick = e.target.closest('[role="tab"]');
        if (pick) { chosenTab = true; fail(""); return showTab(pick.dataset.tab); }
        const b = e.target.closest("[data-wl]");
        if (!b) return;
        if (b.dataset.wl === "close") return close();
        if (b.dataset.wl === "new") { chosenTab = true; showTab("add"); return $("#wl-tab-add").focus(); }
        const id = encodeURIComponent(b.dataset.id);
        if (b.dataset.wl === "remove") act(b, async () => { data = await api(`/api/watches?id=${id}`, { method: "DELETE" }); });
        if (b.dataset.wl === "check") act(b, async () => { data = await post(`/api/watches/check?id=${id}`); });
      });
      root.addEventListener("change", (e) => {
        const el = e.target.closest("[data-set]");
        if (!el) return;
        const value = el.type === "checkbox" ? el.checked : el.tagName === "SELECT" ? Number(el.value) : el.value;
        act(null, async () => { data = await post("/api/watches/settings", { [el.dataset.set]: value }); }).then(() => renderSchedule());
      });
      root.addEventListener("keydown", (e) => {  // arrow keys move between tabs
        if (e.key === "Enter" && e.target.matches("[data-set]")) return e.preventDefault();  // a setting, not "add"
        const at = TABS.findIndex(([id]) => id === e.target.dataset?.tab);
        const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: TABS.length - 1 }[e.key];
        if (at < 0 || to === undefined) return;
        e.preventDefault();
        const next = TABS[(to + TABS.length) % TABS.length][0];
        chosenTab = true; showTab(next); $(`#wl-tab-${next}`).focus();
      });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.hidden) close(); });
    }
    tab = from ? "add" : "watching"; chosenTab = !!from;
    frame(); root.hidden = false;
    box.querySelector('[data-wl="close"]').focus();
    try {
      data = await api("/api/watches"); render();
      if (!chosenTab && !data.items.length) showTab("add");  // nothing to look at yet
    } catch (e) { fail(e.message); }
    if (!from) return;
    await sitesReady;
    if (tab === "add") $('#wl-form [name="when"]:checked').focus({ preventScroll: true });
  }

  /* Add from a park page; resolves to a short message for the toast. */
  async function add(item) {
    data = await post("/api/watches", item);
    badge();
    const made = data.items[data.items.length - 1];
    return made.found.length ? "Added to your watch list. Something is open right now." : "Added to your watch list.";
  }

  window.Watchlist = { open, add, load };
})();
