/* Home: search every park, hard-to-get openings, when dates become bookable, and the watch list.
   Reads /api/find, /api/home and /api/watches (all from the saved snapshot; nothing asks ReserveCalifornia). */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const day = (s) => parse(s).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const md = (s) => parse(s).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const stay = (s, n) => `${day(s)} → ${day(isoOf(addDays(parse(s), n)))}`;
  const nightsText = (n) => `${n} night${n > 1 ? "s" : ""}`;
  const TYPES = [["", "Any site"], ["standard", "Standard"], ["tent", "Tent"], ["hookup", "Hook-up (RV)"], ["cabin", "Cabin / Cottage"]];
  const BINOCULARS = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.2 3h4v2.6h-4zM14.8 3h4v2.6h-4zM4.7 6.6h5l1 4.2v5.4H2.4v-2.4zM19.3 6.6h-5l-1 4.2v5.4h8.3v-2.4zM11.4 8.8h1.2v4.4h-1.2zM2.4 17.4h8.3v2.4a1.2 1.2 0 0 1-1.2 1.2H3.6a1.2 1.2 0 0 1-1.2-1.2zM13.3 17.4h8.3v2.4a1.2 1.2 0 0 1-1.2 1.2h-5.9a1.2 1.2 0 0 1-1.2-1.2z"/></svg>';
  // Areas cover only the parks on your list: they're the ones CampBot keeps availability for.
  const AREAS = [["all", "Anywhere", "All your parks"], ["beach", "Beach parks", "Your coastal parks"], ["inland", "Inland parks", "Your inland parks"]];

  let el = null, hooks = null, run = 0;
  // The search bar's choices; dates are "Your stay" from the sidebar.
  // `where`: {kind: "area" (all, beach, inland) | "park" (one of yours) | "place" (any ReserveCalifornia park), id, name}
  const ANYWHERE = { kind: "area", id: "all", name: "Anywhere" };
  const q = { where: ANYWHERE, type: "", premium: false, searched: false };
  // Where suggestions: the flat list shown, the highlighted one, and the all-parks search results for `remoteFor`.
  const ac = { list: [], active: -1, remote: [], remoteFor: "", timer: null, run: 0 };

  async function api(url) {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }

  function show(root, h) {
    el = root; hooks = h;
    if (!el.dataset.bound) { el.dataset.bound = "1"; bind(); }
    el.innerHTML = `
      <section class="home-search home-hero" aria-labelledby="home-title">
        <h1 id="home-title">Find your next campsite</h1>
        <p class="home-sub">Search your favorite campgrounds, catch hard-to-get openings, and see when dates become bookable.</p>
        <form class="sb" id="sb" role="search"></form>
        <div id="hs-results" aria-live="polite"></div>
      </section>
      ${hooks.parks().length ? "" : `<section class="card glass home-welcome" aria-labelledby="home-welcome-title">
        <div class="eyebrow">Getting started</div><h2 id="home-welcome-title">Add the parks you want to watch</h2>
        <p class="muted">CampBot starts with no parks. Add the ReserveCalifornia campgrounds you care about; it keeps their
          availability on this computer, ranks hard-to-get openings, and can alert you in Slack when something opens.
          You can also type any park in <b>Where</b> above to check it once without adding it.</p>
        <button type="button" class="pill primary" data-home="addpark">＋ Add a park</button></section>`}
      <section class="card glass" aria-labelledby="home-feed-title"${hooks.parks().length ? "" : " hidden"}>
        <div class="card-head"><div><div class="eyebrow">Open now</div><h2 id="home-feed-title">Hard to get</h2></div>
          <span class="faint home-note" id="hf-note"></span></div>
        <div class="hf-grid" id="hf-grid"><p class="skeleton"><span class="spin"></span> Looking for the best openings…</p></div>
      </section>
      <div class="home-pair">
        <section class="card glass" aria-labelledby="home-rel-title">
          <div class="eyebrow">Booking window</div><h2 id="home-rel-title">When dates open</h2>
          <div id="hr-body"><p class="skeleton"><span class="spin"></span> Loading…</p></div>
        </section>
        <section class="card glass" aria-labelledby="home-wl-title">
          <div class="card-head"><div><div class="eyebrow">Watch list</div><h2 id="home-wl-title">Watching</h2></div>
            <button class="pill" data-home="watchlist">Open watch list</button></div>
          <div id="hw-body"><p class="skeleton"><span class="spin"></span> Loading…</p></div>
        </section>
      </div>`;
    renderBar();
    if (q.searched && q.where.kind === "area") search();  // a park of yours was opened, not listed; a live check isn't repeated
    loadHome();
    loadWatches();
  }

  // ---------- search bar (Where | Check in | Check out | Site | Search) ----------
  const placeName = (id) => hooks.parks().find((p) => p.id === id)?.name.replace(/ SP Beach Cottages$/, " Cottages");
  function whereText() { return q.where.name; }
  function siteText() {
    const t = TYPES.find((x) => x[0] === q.type)[1];
    return q.premium ? (q.type ? `${t} ★` : "Premium sites") : t;
  }

  function renderBar() {
    const t = hooks.trip(), out = isoOf(addDays(parse(t.checkin), t.nights));
    $("#sb").innerHTML = `
      <div class="sb-seg sb-where">
        <label class="sb-k" for="sb-where">Where</label>
        <input class="sb-v sb-in" id="sb-where" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false"
          aria-controls="sb-menu" autocomplete="off" spellcheck="false" placeholder="Anywhere · search parks"
          value="${q.where === ANYWHERE ? "" : esc(q.where.name)}"></div>
      <span class="sb-sep" aria-hidden="true"></span>
      <button type="button" class="sb-seg sb-fit" data-sb="dates" aria-haspopup="dialog">
        <span class="sb-k">Check in</span><span class="sb-v">${esc(day(t.checkin))}</span></button>
      <span class="sb-sep" aria-hidden="true"></span>
      <button type="button" class="sb-seg sb-out sb-fit" data-sb="dates" aria-haspopup="dialog">
        <span class="sb-k">Check out</span><span class="sb-v">${esc(day(out))} <span class="faint">· ${nightsText(t.nights)}</span></span></button>
      <span class="sb-sep" aria-hidden="true"></span>
      <button type="button" class="sb-seg sb-site" data-sb="site" aria-haspopup="listbox" aria-expanded="false">
        <span class="sb-k">Site</span><span class="sb-v">${esc(siteText())}</span></button>
      <button type="submit" class="sb-go" aria-label="Search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg><span>Search</span></button>
      <div class="sb-menu" id="sb-menu" hidden></div>`;
  }

  function openMenu(which, seg) {
    const menu = $("#sb-menu");
    if (!menu.hidden && menu.dataset.for === which) return closeMenu();
    const opt = (attr, v, label, sub, on) => `<button type="button" class="sb-opt" role="option" aria-selected="${on}" ${attr}="${esc(v)}">
      <span>${esc(label)}</span>${sub ? `<span class="faint">${esc(sub)}</span>` : ""}</button>`;
    menu.innerHTML = `<div role="listbox" aria-label="Site type">${TYPES.map(([v, n]) => opt("data-type", v, n, "", q.type === v)).join("")}</div>
          <label class="sb-check"><input type="checkbox" id="sb-premium" ${q.premium ? "checked" : ""}> ★ Premium sites only</label>`;
    menu.dataset.for = which;
    menu.hidden = false;
    // Under its section, but never past the bar's right end.
    menu.style.left = `${Math.max(0, Math.min(seg.offsetLeft, $("#sb").clientWidth - menu.offsetWidth))}px`;
    seg.setAttribute("aria-expanded", "true");
    menu.querySelector('[aria-selected="true"]')?.focus();
  }
  function closeMenu() {
    const menu = el && $("#sb-menu");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    el.querySelectorAll('[aria-expanded="true"]').forEach((b) => b.setAttribute("aria-expanded", "false"));
    $("#sb-where")?.removeAttribute("aria-activedescendant");
  }

  // ---------- Where: type to find any park ----------
  function suggestions(text) {
    const t = text.trim().toLowerCase(), mine = hooks.parks();
    const has = (name) => !t || name.toLowerCase().includes(t);
    const areas = AREAS.filter(([, n]) => has(n)).map(([id, name, sub]) => ({ kind: "area", id, name, sub }));
    const parks = mine.filter((p) => has(p.name)).map((p) => ({ kind: "park", id: p.id, name: placeName(p.id) }));
    const yours = new Set(mine.map((p) => p.place_id));
    const ready = t.length >= 3 && ac.remoteFor === t;
    const others = ready ? ac.remote.filter((r) => !yours.has(r.place_id))
      .map((r) => ({ kind: "place", id: r.place_id, name: r.name, sub: r.city, tag: "Not tracked" })) : [];
    return { groups: [["", areas], ["Your parks", parks], ["All ReserveCalifornia parks", others]],
      note: !t ? "" : t.length < 3 ? "Type 3 letters to search every park" : ready ? (others.length ? "" : "No other parks match") : "Searching every park…" };
  }

  function renderWhere() {
    const input = $("#sb-where"), menu = $("#sb-menu"), { groups, note } = suggestions(input.value);
    ac.list = groups.flatMap(([, items]) => items);
    if (ac.active >= ac.list.length) ac.active = ac.list.length - 1;
    let i = 0;
    const row = (o) => {
      const n = i++, on = n === ac.active, chosen = o.kind === q.where.kind && String(o.id) === String(q.where.id);
      return `<button type="button" class="sb-opt${on ? " active" : ""}" id="sb-opt-${n}" role="option" aria-selected="${chosen}" data-pick="${n}" tabindex="-1">
        <span>${esc(o.name)}${o.tag ? ` <span class="sb-tag">${esc(o.tag)}</span>` : ""}</span>${o.sub ? `<span class="faint">${esc(o.sub)}</span>` : ""}</button>`;
    };
    menu.innerHTML = `<div role="listbox" aria-label="Where">${groups.filter(([, items]) => items.length)
      .map(([label, items]) => `${label ? `<div class="sb-group">${esc(label)}</div>` : ""}${items.map(row).join("")}`).join("")}
      ${note ? `<p class="sb-note">${note.startsWith("Searching") ? `<span class="spin"></span> ` : ""}${esc(note)}</p>` : ""}</div>`;
    menu.dataset.for = "where";
    menu.hidden = false;
    menu.style.left = `${input.closest(".sb-seg").offsetLeft}px`;
    input.setAttribute("aria-expanded", "true");
    if (ac.active >= 0) input.setAttribute("aria-activedescendant", `sb-opt-${ac.active}`);
    else input.removeAttribute("aria-activedescendant");
    menu.querySelector(".sb-opt.active")?.scrollIntoView({ block: "nearest" });
  }

  function whereTyped() {
    const t = $("#sb-where").value.trim().toLowerCase();
    ac.active = t ? 0 : -1;
    renderWhere();
    clearTimeout(ac.timer);
    if (t.length < 3 || ac.remoteFor === t) return;
    ac.timer = setTimeout(async () => {
      const mine = ++ac.run;
      try {
        const rows = await api(`/api/search?q=${encodeURIComponent(t)}`);
        if (mine !== ac.run) return;
        ac.remote = rows; ac.remoteFor = t;
      } catch (e) { if (mine === ac.run) { ac.remote = []; ac.remoteFor = t; } }
      const menu = $("#sb-menu");
      if (!menu.hidden && menu.dataset.for === "where" && $("#sb-where").value.trim().toLowerCase() === t) renderWhere();
    }, 250);
  }

  function choose(n) {
    const o = ac.list[n];
    if (!o) return;
    q.where = o.kind === "area" && o.id === "all" ? ANYWHERE : { kind: o.kind, id: o.id, name: o.name };
    $("#sb-where").value = q.where === ANYWHERE ? "" : q.where.name;
    ac.active = -1;
    closeMenu();
  }

  // Search pressed with text typed but nothing picked: take the best match.
  function resolveWhere() {
    const input = $("#sb-where"), text = input.value.trim();
    if (!text) { q.where = ANYWHERE; return; }
    if (text === q.where.name) return;
    const { groups } = suggestions(text), list = groups.flatMap(([, items]) => items);
    const best = list.find((o) => o.kind !== "area") || list[0];
    if (best) { q.where = { kind: best.kind, id: best.id, name: best.name }; input.value = best.name; }
  }

  async function search() {
    q.searched = true;
    resolveWhere();
    closeMenu();
    const t = hooks.trip();
    if (q.where.kind === "park") return hooks.openPark(q.where.id, t.checkin, t.nights);  // one of yours: its page
    if (q.where.kind === "place") return lookup();
    const mine = ++run, out = $("#hs-results");
    const p = new URLSearchParams({ checkin: t.checkin, nights: t.nights, where: q.where.id, types: q.type, premium: q.premium ? "1" : "" });
    out.innerHTML = `<p class="skeleton sr-pad"><span class="spin"></span> Searching…</p>`;
    try {
      const r = await api(`/api/find?${p}`);
      if (mine !== run) return;
      out.innerHTML = results(r);
    } catch (e) { if (mine === run) out.innerHTML = `<p class="mg-error">${esc(e.message)}</p>`; }
  }

  // A park that isn't tracked: ask ReserveCalifornia now (nothing is saved).
  async function lookup() {
    const mine = ++run, t = hooks.trip(), out = $("#hs-results"), name = q.where.name;
    const p = new URLSearchParams({ place: q.where.id, checkin: t.checkin, nights: t.nights, types: q.type, premium: q.premium ? "1" : "" });
    out.innerHTML = `<div class="sr card glass"><p class="skeleton sr-pad"><span class="spin"></span> Checking ReserveCalifornia for ${esc(name)}…</p></div>`;
    try {
      const r = await api(`/api/lookup?${p}`);
      if (mine === run) out.innerHTML = liveResult(r);
    } catch (e) { if (mine === run) out.innerHTML = `<div class="sr card glass"><p class="mg-error sr-pad">${esc(e.message)}</p></div>`; }
  }

  function liveResult(r) {
    const book = `https://www.reservecalifornia.com/park/${encodeURIComponent(r.place_id)}?date=${r.date}&night=${r.nights}`;
    return `<div class="sr card glass sr-live">
      <div class="sr-head"><span><b>${esc(r.park)}</b>${r.city ? ` <span class="faint">· ${esc(r.city)}</span>` : ""}</span>
        <span class="sb-tag">Live from ReserveCalifornia · not on your list</span></div>
      <div class="sr-live-body">
        <p class="sr-live-count"><b>${r.count}</b> of ${r.total} sites open · ${esc(stay(r.date, r.nights))} · ${esc(siteText())}</p>
        ${r.sites.length ? `<div class="sr-sites">${r.sites.map((s) => `<span class="sr-site${s.premium ? " prem" : ""}" title="${esc(s.section)} · ${esc(s.type)}">${esc(s.number)}${s.premium ? " ★" : ""}</span>`).join("")}${r.count > r.sites.length ? `<span class="faint">+${r.count - r.sites.length}</span>` : ""}</div>` : ""}
        ${r.sections.length > 1 ? `<ul class="sr-secs">${r.sections.map((x) => `<li><span>${esc(x.name)}</span><span class="faint mono">${x.open} / ${x.total}</span></li>`).join("")}</ul>` : ""}
        <div class="sr-live-actions">
          <a class="pill primary" href="${book}" target="_blank" rel="noopener">Book on ReserveCalifornia ↗</a>
          <button type="button" class="pill" data-home="addpark" data-place="${esc(r.place_id)}">＋ Add to my parks</button>
        </div>
      </div></div>`;
  }

  // One row per park with openings; the rest in a line underneath.
  function results(r) {
    if (!r.parks.length) return `<div class="sr card glass"><p class="faint sr-pad">You haven't added any parks yet. Type a park in
      <b>Where</b> to check it now, or <button type="button" class="linkish" data-home="addpark">add a park</button> to keep watching it.</p></div>`;
    const open = r.parks.filter((p) => p.state === "ok" && p.count);
    const rest = r.parks.filter((p) => !(p.state === "ok" && p.count));
    const why = (p) => p.state === "outside" ? `${p.park} (searched through ${md(p.through)})` : p.park;
    return `<div class="sr card glass">
      <div class="sr-head"><span><b>${r.count}</b> site${r.count === 1 ? "" : "s"} open at ${open.length} park${open.length === 1 ? "" : "s"}</span>
        <span class="faint">${esc(stay(r.date, r.nights))} · ${esc(AREAS.find((a) => a[0] === q.where.id)?.[2] || whereText())} · ${esc(siteText())}</span></div>
      ${open.length ? `<ul class="sr-list">${open.map((p) => `
        <li><button type="button" class="sr-row" data-home="park" data-cg="${esc(p.cg)}" data-date="${r.date}" data-nights="${r.nights}">
          <span class="sr-name">${esc(p.park)}</span>
          <span class="sr-sites">${p.sites.map((s) => `<span class="sr-site${s.premium ? " prem" : ""}">${esc(s.number)}${s.premium ? " ★" : ""}</span>`).join("")}${p.count > p.sites.length ? `<span class="faint">+${p.count - p.sites.length}</span>` : ""}</span>
          <span class="sr-count"><b>${p.count}</b><span class="faint"> open</span></span><span class="sr-go" aria-hidden="true">→</span>
        </button></li>`).join("")}</ul>` : `<p class="faint sr-pad">Nothing open for these dates. Try other dates or the Weekends view.</p>`}
      ${rest.length && open.length ? `<p class="faint sr-rest">Nothing open at ${esc(rest.map(why).join(", "))}.</p>` : ""}
    </div>`;
  }

  // ---------- hard to get + booking window ----------
  async function loadHome() {
    try {
      const h = await api("/api/home");
      renderFeed(h.coveted);
      renderReleases(h.releases);
    } catch (e) {
      $("#hf-grid").innerHTML = `<p class="mg-error">${esc(e.message)}</p>`;
      $("#hr-body").innerHTML = "";
    }
  }

  function renderFeed(list) {
    $("#hf-note").textContent = "Premium sites, Fri + Sat nights and nearly full parks rank first. Booking speed is added as CampBot learns it.";
    $("#hf-grid").innerHTML = list.length ? list.map((c) => `
      <article class="hf-card">
        <div class="hf-photo">${c.unit_id ? `<img src="/unitimg/${encodeURIComponent(c.unit_id)}.jpg" alt="" loading="lazy" onerror="this.remove()">` : ""}
          <span class="hf-num">${esc(c.number)}</span></div>
        <div class="hf-body">
          <div class="eyebrow">${esc(c.park)}</div>
          <h3>${esc(c.type)} <span class="faint">· ${esc(c.section)}</span></h3>
          <div class="hf-when">${esc(stay(c.date, c.nights))} · ${nightsText(c.nights)}</div>
          <div class="hf-tags">${c.reasons.map((x) => `<span class="hf-tag${x === "Premium" ? " prem" : /New|Usually/.test(x) ? " hot" : ""}">${esc(x)}</span>`).join("")}</div>
          <div class="hf-actions">
            <button class="pill primary" data-home="book" data-cg="${esc(c.cg)}" data-key="${esc(c.key)}" data-date="${c.date}" data-nights="${c.nights}">Book</button>
            <button class="pill" data-home="watch" data-cg="${esc(c.cg)}" data-key="${esc(c.key)}" data-date="${c.date}" data-nights="${c.nights}">${BINOCULARS}Watch</button>
          </div>
        </div>
      </article>`).join("") : `<p class="faint">Nothing hard to get is open in the next 60 days.</p>`;
  }

  function renderReleases(r) {
    const next = r.days[0];
    const we = (s) => [5, 6].includes(parse(s).getDay());
    $("#hr-body").innerHTML = `
      <p class="hr-next">Tomorrow at 8:00 AM, <b>${esc(day(next.night))}</b> becomes bookable${we(next.night) ? " (a weekend night)" : ""}.</p>
      <p class="faint hr-lead">ReserveCalifornia opens one more night each morning, ${Math.round(r.lead_days / 30.4)} months ahead${r.estimated ? " (estimated: refresh a park to confirm)" : ""}. Furthest bookable now: ${esc(day(r.furthest))}.</p>
      ${r.holidays.length ? `<h3 class="eyebrow hr-h">Holiday weekends</h3><ul class="hr-list">${r.holidays.map((h) => `
        <li><span><b>${esc(h.name)}</b><span class="faint"> · ${esc(stay(h.night, h.nights))}</span></span>
          ${h.open ? `<span class="hr-open">Bookable now</span>` : `<span class="hr-rel">Opens ${esc(day(h.release))}, 8 AM</span>`}</li>`).join("")}</ul>` : ""}
      <h3 class="eyebrow hr-h">Next two weeks of releases</h3>
      <ul class="hr-days">${r.days.map((d) => `<li class="${we(d.night) ? "we" : ""}"><span class="faint">${esc(md(d.release))}</span> → ${esc(day(d.night))}</li>`).join("")}</ul>`;
  }

  // ---------- watch list ----------
  async function loadWatches() {
    try { renderWatches(await api("/api/watches")); }
    catch (e) { $("#hw-body").innerHTML = `<p class="mg-error">${esc(e.message)}</p>`; }
  }
  function renderWatches(data) {
    const items = data.items.filter((w) => w.note !== "passed" && w.note !== "removed");
    $("#hw-body").innerHTML = items.length ? `<ul class="hw-list">${items.map((w) => {
      const sites = w.label || (w.sites.length ? w.sites.map((s) => s.number).slice(0, 4).join(", ") + (w.sites.length > 4 ? "…" : "") : "Any site");
      const when = w.until ? `${md(w.checkin)} – ${md(w.until)}` : w.checkin ? `${md(w.checkin)} · ${nightsText(w.nights)}` : w.weekends ? "Any weekend night" : "Any night";
      const n = (w.found || []).length;
      return `<li><span><b>${esc(w.park)}</b><span class="faint"> · ${esc(sites)} · ${esc(when)}</span></span>
        ${n ? `<button class="pill primary" data-home="park" data-cg="${esc(w.cg)}" data-date="${w.found[0].date}" data-nights="${w.found[0].nights}">${n} open →</button>`
          : `<span class="faint">${w.note === "unreleased" ? "Not released yet" : "Nothing open"}</span>`}</li>`;
    }).join("")}</ul>` : `<p class="faint">Nothing on your watch list. Use Watch on any opening above, or the watch list button.</p>`;
  }

  // ---------- events ----------
  const $ = (s) => el.querySelector(s);
  function click(e) {
    if (e.target.closest(".sb-where") && e.target.id !== "sb-where") return $("#sb-where").focus();
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.pick !== undefined) return choose(Number(d.pick));
    if (d.sb === "site") { e.stopPropagation(); return openMenu("site", b); }
    if (d.sb === "dates") { e.stopPropagation(); closeMenu(); return hooks.editStay(b); }
    if (d.type !== undefined) { q.type = d.type; closeMenu(); return renderBar(); }
    if (d.home === "watchlist") return hooks.openWatchList();
    if (d.home === "addpark") return hooks.addPark(d.place ? Number(d.place) : undefined);
    if (d.home === "park") return hooks.openPark(d.cg, d.date, Number(d.nights));
    if (d.home === "book") return hooks.openPark(d.cg, d.date, Number(d.nights), d.key);
    if (d.home === "watch") return hooks.watch({ cg: d.cg, checkin: d.date, nights: Number(d.nights), sites: [d.key] }).then(loadWatches);
  }
  function bind() {
    el.addEventListener("click", click);
    el.addEventListener("submit", (e) => { if (e.target.id === "sb") { e.preventDefault(); search(); } });
    el.addEventListener("change", (e) => {
      if (e.target.id !== "sb-premium") return;
      q.premium = e.target.checked;
      $('[data-sb="site"] .sb-v').textContent = siteText();
    });
    document.addEventListener("click", (e) => { if (el && !e.target.closest("#sb-menu, .sb-where")) closeMenu(); });
    el.addEventListener("focusin", (e) => { if (e.target.id === "sb-where") { e.target.select(); ac.active = -1; renderWhere(); } });
    el.addEventListener("input", (e) => { if (e.target.id === "sb-where") whereTyped(); });
    el.addEventListener("keydown", (e) => {
      if (e.target.id !== "sb-where") return;
      const open = !$("#sb-menu").hidden && $("#sb-menu").dataset.for === "where";
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!open) return renderWhere();
        const n = ac.list.length;
        if (n) { ac.active = (ac.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n; renderWhere(); }
      } else if (e.key === "Enter" && open && ac.list.length) {
        e.preventDefault();  // the first Enter picks; the next one searches
        choose(ac.active >= 0 ? ac.active : 0);
      } else if (e.key === "Tab") closeMenu();
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  }

  // The stay changed in the sidebar: search again.
  function stayChanged() {
    if (!el || el.hidden || !el.querySelector("#sb")) return;
    renderBar();
    if (q.searched && q.where.kind !== "park") search();
  }

  window.Home = { show, stayChanged, refreshWatches: () => el && loadWatches() };
})();
