/* A dropdown for choosing campsites, narrowed by section, type, premium, hook-up and site number. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const bare = (s) => String(s.number).replace(/^#/, "");
  const isHookup = (s) => /hook ?up/i.test(s.type || "");
  const byNumber = (a, b) => bare(a).localeCompare(bare(b), undefined, { numeric: true });

  // "21", "20-40" or "5, 7, 100-110": a typed number matches exactly, a range matches everything inside it.
  function numberTest(text) {
    const parts = text.toLowerCase().replace(/#/g, "").split(/[,\s]+/).filter(Boolean);
    if (!parts.length) return () => true;
    return (s) => parts.some((p) => {
      const range = p.match(/^(\d+)-(\d+)$/), own = bare(s).toLowerCase();
      if (!range) return /-$/.test(p) ? false : own === p || own.replace(/^[a-z]+0*/, "") === p;
      const n = Number((own.match(/\d+/) || [NaN])[0]);
      return n >= Number(range[1]) && n <= Number(range[2]);
    });
  }

  const TAGS = 12;  // chosen sites shown as chips before "Show more"

  const CAMERA = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l1.6 2.4H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.4a2 2 0 0 1 2-2h3.4zM12 9a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zm0 1.8a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8z" fill-rule="evenodd"/></svg>`;

  /* The photo preview: one card shared by every picker. It lives on the page itself because the dialog's
     blur would trap a floating element, and it never takes clicks. */
  const REST = 300;                // ms the pointer rests on a site before its photo is fetched
  const noPhoto = new Set();       // unit ids whose photo failed this session
  const peek = { card: null, anchor: null, timer: 0, pinned: false };  // pinned: opened with the camera button

  function hidePreview() {
    clearTimeout(peek.timer);
    peek.anchor = null; peek.pinned = false;
    if (peek.card) peek.card.hidden = true;
  }

  function place(card, anchor) {
    const r = anchor.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, gap = 10, edge = 8;
    const clamp = (v, max) => Math.max(edge, Math.min(v, max - edge));
    let x, y = clamp(r.top + r.height / 2 - h / 2, innerHeight - h);
    if (r.right + gap + w <= innerWidth - edge) x = r.right + gap;
    else if (r.left - gap - w >= edge) x = r.left - gap - w;
    else {  // no room beside it: above or below
      x = clamp(r.left + r.width / 2 - w / 2, innerWidth - w);
      y = clamp(r.top - gap - h >= edge ? r.top - gap - h : r.bottom + gap, innerHeight - h);
    }
    card.style.left = `${x}px`; card.style.top = `${y}px`;
  }

  // ---------- no photo: show where the site is instead (official map, else satellite, else a tent) ----------
  const ICON = 35;            // official map coordinates are the top-left of ReserveCalifornia's 35×35 icon
  const MAP_ZOOM = 1.25;      // official map pixels to card pixels
  const SAT_ZOOM = 18;        // about 130 m across the card
  const TENT = `<svg class="sp-tent" viewBox="0 0 48 36" aria-hidden="true"><path fill-rule="evenodd" d="M22.2 2h3.6l-.5 1.7L44 31h2v3H2v-3h2L22.7 3.7zM24 13 13.5 31h21zM24 18.5V31h-5.5z"/></svg>`;

  const loaded = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.alt = "";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
  // Each of these resolves to what goes in the frame, or rejects so the next one is tried.
  async function officialView(frame, site, facility) {
    if (site.x == null || site.y == null || !facility?.map_image) throw new Error("not on a drawing");
    const img = await loaded(`/mapimg/${facility.map_image}`);
    const w = frame.clientWidth, h = frame.clientHeight;
    const cx = (site.x + ICON / 2) * MAP_ZOOM, cy = (site.y + ICON / 2) * MAP_ZOOM;
    // Center on the site without running off the drawing; near an edge the ring moves instead.
    const shift = (c, view, full) => Math.min(0, Math.max(view - full, view / 2 - c));
    const left = shift(cx, w, img.naturalWidth * MAP_ZOOM), top = shift(cy, h, img.naturalHeight * MAP_ZOOM);
    img.className = "sp-drawing";
    img.style.cssText = `width:${img.naturalWidth * MAP_ZOOM}px;left:${left}px;top:${top}px`;
    return { nodes: [img, ring(cx + left, cy + top)], note: "No photo · map location" };
  }

  async function satelliteView(frame, site) {
    if (site.lat == null || site.lon == null) throw new Error("no position");
    const world = 256 * 2 ** SAT_ZOOM, lat = (site.lat * Math.PI) / 180;
    const px = ((site.lon + 180) / 360) * world, py = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * world;
    const w = frame.clientWidth, h = frame.clientHeight, left = px - w / 2, top = py - h / 2, tiles = [];
    for (let x = Math.floor(left / 256); x <= Math.floor((left + w) / 256); x++) {
      for (let y = Math.floor(top / 256); y <= Math.floor((top + h) / 256); y++) {
        tiles.push(loaded(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${SAT_ZOOM}/${y}/${x}`).then((img) => {
          img.className = "sp-tile";
          img.style.cssText = `left:${x * 256 - left}px;top:${y * 256 - top}px`;
          return img;
        }));
      }
    }
    const credit = Object.assign(document.createElement("span"), { className: "sp-credit", textContent: "© Esri" });
    return { nodes: [...(await Promise.all(tiles)), ring(w / 2, h / 2, site.geo_est), credit],
      note: `No photo · ${site.geo_est ? "approximate location" : "satellite location"}` };
  }

  function ring(x, y, rough) {  // a wide dashed ring where the position is only estimated
    const el = document.createElement("span");
    el.className = rough ? "sp-ring rough" : "sp-ring";
    el.style.cssText = `left:${x}px;top:${y}px`;
    return el;
  }

  async function fallback(frame, site, facility) {
    for (const view of [officialView, satelliteView]) {
      if (!frame.isConnected) return;  // the pointer has moved to another site
      try {
        const { nodes, note } = await view(frame, site, facility);
        if (!frame.isConnected) return;
        const label = Object.assign(document.createElement("span"), { className: "sp-note", textContent: note });
        return frame.replaceChildren(...nodes, label);
      } catch (e) { /* try the next one */ }
    }
    frame.innerHTML = `<div>${TENT}No photo</div>`;
  }

  function showPreview(anchor, site, section, facility) {
    if (!anchor.isConnected) return;
    if (!peek.card) {
      peek.card = document.body.appendChild(document.createElement("div"));
      peek.card.className = "sp-preview";
      peek.card.setAttribute("role", "tooltip");
    }
    const card = peek.card, unit = site.unit_id, none = !unit || noPhoto.has(unit);
    card.innerHTML = `<div class="sp-photo"><span class="spin"></span></div>
      <div class="eyebrow">${esc(section)}</div>
      <div class="sp-name"><b>${esc(site.number)}</b><span class="faint">${esc(site.type_label)}</span>${site.premium ? `<em title="Premium">★</em>` : ""}${isHookup(site) ? `<i title="Hook-up">⚡</i>` : ""}</div>`;
    card.hidden = false;
    place(card, anchor);
    // A picture that arrives after the pointer has moved on lands in a frame that is no longer shown.
    const frame = card.querySelector(".sp-photo");
    if (none) return fallback(frame, site, facility);
    loaded(`/unitimg/${encodeURIComponent(unit)}.jpg`).then(
      (img) => { img.className = "sp-real"; img.alt = `Photo of site ${site.number}`; frame.replaceChildren(img); },
      () => { noPhoto.add(unit); fallback(frame, site, facility); });
  }

  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hidePreview(); }, true);
  document.addEventListener("pointerdown", (e) => { if (peek.pinned && !e.target.closest(".sp-cam")) hidePreview(); }, true);
  window.addEventListener("resize", hidePreview);
  window.addEventListener("scroll", () => {  // the dialog or the list moved under the card
    const a = peek.anchor;
    if (!a) return;
    if (a.contains(document.activeElement) && document.activeElement.matches(":focus-visible")) {
      if (!peek.card?.hidden && peek.card) place(peek.card, a);  // tabbing scrolls the list: stay with the site
    } else hidePreview();
  }, true);

  /* create(el, {onChange}) -> {setSites(sites, facilities), setRequired(bool), keys(), label(), clear()} */
  function create(el, hooks = {}) {
    let sites = [], facilities = [], chosen = new Set(), open = false, required = false, picked = null;  // picked: how "select all" described it
    let allTags = false;
    const filters = { section: "", type: "", premium: false, hookup: false, number: "" };
    el.classList.add("sp");
    el.innerHTML = `
      <button type="button" class="sp-toggle" aria-expanded="false"><span class="sp-summary"></span><span class="sp-caret" aria-hidden="true"></span></button>
      <div class="sp-tags" role="group" aria-label="Chosen sites" hidden></div>
      <div class="sp-panel" hidden>
        <div class="sp-filters">
          <select data-f="section" aria-label="Section"></select>
          <select data-f="type" aria-label="Site type"></select>
          <input type="text" data-f="number" placeholder="Site number or range, e.g. 20-40" aria-label="Site number or range" autocomplete="off" inputmode="numeric">
          <button type="button" class="pill sp-chip" data-toggle="premium" aria-pressed="false">★ Premium</button>
          <button type="button" class="pill sp-chip" data-toggle="hookup" aria-pressed="false">⚡ Hook-up</button>
        </div>
        <div class="sp-bar"><span class="faint sp-count" aria-live="polite"></span>
          <span><button type="button" class="bm-link" data-act="all">Select all shown</button><button type="button" class="bm-link" data-act="none">Clear</button></span></div>
        <div class="sp-list" role="group" aria-label="Campsites"></div>
        <div class="sp-foot"><button type="button" class="pill primary" data-act="done">Done</button></div>
      </div>`;
    const $ = (s) => el.querySelector(s);
    const sectionName = (s) => {  // two sections can share a short name; then the full one tells them apart
      const twins = new Set(sites.filter((x) => x.section_label === s.section_label).map((x) => x.facility_id));
      return twins.size > 1 ? s.section : s.section_label;
    };
    const shown = () => {
      const number = numberTest(filters.number);
      return sites.filter((s) => (!filters.section || String(s.facility_id) === filters.section) && (!filters.type || s.type_label === filters.type)
        && (!filters.premium || s.premium) && (!filters.hookup || isHookup(s)) && number(s));
    };

    function summary() {
      if (!chosen.size) return required ? "Choose sites" : "Any site";
      if (picked) return `${picked} (${chosen.size})`;
      const names = sites.filter((s) => chosen.has(s.key)).sort(byNumber).map((s) => s.number);
      return names.length > 6 ? `${names.length} sites: ${names.slice(0, 4).join(", ")}…` : names.join(", ");
    }

    // Rows and chips preview their site's photo.
    const target = (node) => node.closest?.(".sp-row, .sp-tag");
    function preview(anchor, wait = REST) {
      const key = anchor.dataset.site || anchor.dataset.remove, site = sites.find((s) => s.key === key);
      if (!site) return;
      hidePreview();
      peek.anchor = anchor;
      peek.timer = setTimeout(() => showPreview(anchor, site, sectionName(site),
        facilities.find((x) => x.facility_id === site.facility_id)), wait);
    }
    el.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch" || peek.pinned) return;
      const at = target(e.target);
      if (!at) hidePreview();
      else if (at !== peek.anchor) preview(at);
    });
    el.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch" && !peek.pinned) hidePreview(); });
    el.addEventListener("focusin", (e) => { const at = target(e.target); if (at && e.target.matches(":focus-visible")) preview(at); });
    el.addEventListener("focusout", () => { if (!peek.pinned) hidePreview(); });

    function renderList() {
      hidePreview();
      const rows = shown();
      const groups = new Map();
      rows.forEach((s) => (groups.get(sectionName(s)) || groups.set(sectionName(s), []).get(sectionName(s))).push(s));
      $(".sp-list").innerHTML = rows.length ? [...groups].map(([name, list]) => `<div class="sp-group">${esc(name)}</div>` + list.sort(byNumber).map((s) => `
        <div class="sp-row" data-site="${esc(s.key)}"><label class="sp-site"><input type="checkbox" value="${esc(s.key)}" ${chosen.has(s.key) ? "checked" : ""}>
          <b>${esc(s.number)}</b><span class="faint">${esc(s.type_label)}</span>${s.premium ? `<em title="Premium">★</em>` : ""}${isHookup(s) ? `<i title="Hook-up">⚡</i>` : ""}</label>
          <button type="button" class="sp-cam" aria-label="Photo of site ${esc(s.number)}">${CAMERA}</button></div>`).join("")).join("")
        : `<p class="faint sp-empty">${sites.length ? "No sites match these filters." : "No site list yet. Refresh this park first."}</p>`;
      $(".sp-count").textContent = `${rows.length} shown · ${chosen.size} selected`;
      $('[data-act="all"]').disabled = !rows.length;
    }
    // One removable chip per chosen site, so a single one can go without opening the list.
    function renderTags() {
      const mine = sites.filter((s) => chosen.has(s.key)).sort(byNumber);
      if (mine.length <= TAGS) allTags = false;
      const shared = (s) => sites.some((x) => x !== s && x.number === s.number);  // then the chip needs its section
      const tags = (allTags ? mine : mine.slice(0, TAGS)).map((s) => {
        const name = shared(s) ? `${s.number} · ${sectionName(s)}` : s.number;
        return `<button type="button" class="sp-tag" data-remove="${esc(s.key)}" title="${esc(sectionName(s))}" aria-label="Remove ${esc(name)}"><span>${esc(name)}</span><span aria-hidden="true">✕</span></button>`;
      });
      if (mine.length > TAGS) tags.push(`<button type="button" class="bm-link" data-act="tags">${allTags ? "Show fewer" : `Show ${mine.length - TAGS} more`}</button>`);
      $(".sp-tags").innerHTML = tags.join("");
      $(".sp-tags").hidden = !mine.length;
      if (peek.anchor && !peek.anchor.isConnected) hidePreview();
    }
    function changed() { renderTags(); $(".sp-summary").textContent = summary(); $(".sp-count").textContent = `${shown().length} shown · ${chosen.size} selected`; hooks.onChange?.(); }
    function show(value) { open = value; $(".sp-panel").hidden = !open; $(".sp-toggle").setAttribute("aria-expanded", String(open)); if (open) renderList(); else hidePreview(); }

    // How the current filters read, for a selection made with "Select all shown".
    function describeFilters() {
      if (filters.number.trim()) return null;
      const kind = [filters.premium && "premium", filters.hookup && "hook-up"].filter(Boolean).join(" ");
      const type = filters.type ? `${filters.type} ` : "";
      const where = filters.section ? $('[data-f="section"]').selectedOptions[0].textContent : "";
      return `All ${type}${kind ? `${kind} ` : ""}sites${where ? ` in ${where}` : ""}`;
    }

    el.addEventListener("click", (e) => {
      const cam = e.target.closest(".sp-cam");
      if (cam) {
        const row = cam.closest(".sp-row");
        if (peek.pinned && peek.anchor === row) return hidePreview();
        preview(row, 0); peek.pinned = true;
        return;
      }
      if (e.target.closest(".sp-toggle")) return show(!open);
      const tag = e.target.closest("[data-remove]");
      if (tag) {
        const at = [...$(".sp-tags").children].indexOf(tag);
        chosen.delete(tag.dataset.remove); picked = null;
        if (open) renderList();
        changed();
        // Keep the keyboard where it was: on the chip that moved into this spot.
        const left = el.querySelectorAll("[data-remove]");
        return (left[Math.min(at, left.length - 1)] || $(".sp-toggle")).focus();
      }
      const chip = e.target.closest("[data-toggle]");
      if (chip) { const f = chip.dataset.toggle; filters[f] = !filters[f]; chip.setAttribute("aria-pressed", String(filters[f])); return renderList(); }
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "all") { const fresh = !chosen.size; shown().forEach((s) => chosen.add(s.key)); picked = fresh ? describeFilters() : null; renderList(); changed(); }
      if (act === "none") { chosen.clear(); picked = null; renderList(); changed(); }
      if (act === "tags") { allTags = !allTags; renderTags(); return $('[data-act="tags"]')?.focus(); }
      if (act === "done") { show(false); $(".sp-toggle").focus(); }
    });
    el.addEventListener("change", (e) => {
      const f = e.target.dataset?.f;
      if (f) { filters[f] = e.target.value; return renderList(); }
      if (e.target.type === "checkbox") { e.target.checked ? chosen.add(e.target.value) : chosen.delete(e.target.value); picked = null; changed(); }
    });
    el.addEventListener("input", (e) => { if (e.target.dataset?.f === "number") { filters.number = e.target.value; renderList(); } });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("input")) e.preventDefault();  // don't submit the form
      if (e.key === "Escape" && open) { e.stopPropagation(); show(false); $(".sp-toggle").focus(); }
    });

    return {
      setSites(list, maps = []) {  // maps: the park's sections with their official map images
        hidePreview();
        facilities = maps;
        sites = list; chosen = new Set(); picked = null;
        Object.assign(filters, { section: "", type: "", premium: false, hookup: false, number: "" });
        const sections = [...new Map(sites.map((s) => [String(s.facility_id), sectionName(s)]))];
        $('[data-f="section"]').innerHTML = `<option value="">All sections</option>` + sections.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("");
        $('[data-f="type"]').innerHTML = `<option value="">All types</option>` + [...new Set(sites.map((s) => s.type_label))].sort().map((t) => `<option>${esc(t)}</option>`).join("");
        $('[data-f="number"]').value = "";
        el.querySelectorAll("[data-toggle]").forEach((b) => {
          b.setAttribute("aria-pressed", "false");
          b.hidden = !sites.some(b.dataset.toggle === "premium" ? (s) => s.premium : isHookup);
        });
        if (open) renderList();
        changed();
      },
      select(keys) {
        chosen = new Set(keys.filter((k) => sites.some((s) => s.key === k))); picked = null;
        if (open) renderList();
        changed();
      },
      setRequired(value) { required = value; $(".sp-summary").textContent = summary(); },
      keys: () => [...chosen],
      label: () => (chosen.size && picked) || null,
      clear() { hidePreview(); chosen.clear(); picked = null; show(false); changed(); },
    };
  }

  window.SitePicker = { create, hidePreview };
})();
