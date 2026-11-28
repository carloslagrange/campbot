/* CampBot dashboard app: all-parks view, campground switcher, dates, map styles, stats. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const STYLES = ["aerial", "official", "satellite", "street"];
  const WHOLE_PARK = ["aerial", "satellite", "street"];  // styles that can show every section at once
  const ICON = 35;  // ReserveCalifornia map icons are 35×35; coordinates are their top-left corner

  // ---------- dates ----------
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const isWeekendNight = (d) => d.getDay() === 5 || d.getDay() === 6;
  const short = (d) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const numKey = (n) => { const m = String(n).match(/(\d+(?:\.\d+)?)/); return [m ? Number(m[1]) : 0, String(n)]; };
  const byNum = (a, b) => { const x = numKey(a.number), y = numKey(b.number); return x[0] - y[0] || x[1].localeCompare(y[1]); };

  // ---------- state ----------
  const st = {
    cgs: [], cg: null, data: null, sites: [],
    style: "aerial",  // each park opens in Aerial when it has one
    section: null, checkin: null, nights: 2, highlight: null,
    trip: { checkin: null, nights: 2 },  // the stay in the sidebar; each park page starts from it and can differ map: null, mapSection: "all", mapSectionAuto: true,
  };
  const ALL = { id: "all" };  // the all-parks weekends view stands in for a campground
  const HOME = { id: "home" };  // so does Home
  const imgSize = new Map();  // map image path -> {w, h}

  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    return { cg: h.get("cg"), d: h.get("d"), n: Number(h.get("n")) || null, s: h.get("s"), sec: h.get("sec"),
      t: h.get("t"), tn: Number(h.get("tn")) || null };
  }
  const tripParams = () => ({ t: st.trip.checkin, tn: st.trip.nights });
  function writeHash() {
    if (st.cg === ALL || st.cg === HOME) return setHash(new URLSearchParams({ cg: st.cg.id, ...tripParams() }).toString());
    const h = new URLSearchParams({ cg: st.cg?.id || "", d: st.checkin || "", n: st.nights, s: st.style, sec: st.section || "", ...tripParams() });
    setHash(h.toString());
  }
  // Switching parks adds a history entry, so Back and Forward move between parks; date and map changes don't.
  function setHash(text) {
    const was = readHash().cg, now = new URLSearchParams(text).get("cg");
    history[was && was !== now ? "pushState" : "replaceState"](null, "", "#" + text);
  }
  function followHash() {
    const h = readHash(), linked = st.cgs.find((c) => c.id === h.cg);
    if (linked) { if (linked.id !== st.cg?.id) selectCampground(linked, { date: h.d, section: h.sec, view: h.s }); }
    else if (h.cg === "all") { if (st.cg !== ALL) selectOverview(); }
    else if (st.cg !== HOME) selectHome();
  }

  // ---------- availability ----------
  const stayNights = () => Array.from({ length: st.nights }, (_, i) => iso(addDays(parse(st.checkin), i)));
  function status(site, nights = stayNights()) {
    const hits = nights.filter((n) => site.set.has(n)).length;
    if (hits === nights.length) return site.premium ? "premium" : "open";
    return hits ? "partial" : "booked";
  }
  // Map marker kind: "open" (all nights) or "partial" (some nights); booked sites aren't drawn.
  const markerKind = (s) => { const x = status(s); return x === "open" || x === "premium" ? "open" : x; };
  const visible = (s) => markerKind(s) !== "booked";
  const isHookup = (s) => /hook ?up/i.test(s.type || "");   // electric/water/sewer hook-up sites
  const BOLT = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M6.2 0 1.4 5.6h3L3.6 10l5-6.1H5.6z"/></svg>';
  const pinHtml = (s, tag = "span", extra = "") => {
    const k = markerKind(s), words = k === "open" ? "open all nights" : k === "partial" ? "open some nights" : "booked for your stay";
    const hk = isHookup(s);
    return `<${tag} class="site-dot ${k}${s.premium ? " prem" : ""}${hk ? " hook" : ""}${st.highlight === s.key ? " hl" : ""}" data-key="${esc(s.key)}" ${extra}
      aria-label="${esc(s.number)} ${esc(s.type_label)}: ${words}${s.premium ? ", premium" : ""}${hk ? ", hook-up" : ""}" title="${esc(s.number)} · ${esc(s.type_label)}${s.premium ? " · premium" : ""} · ${words}">${esc(s.number.replace("#", ""))}${s.premium ? `<b class="star" aria-hidden="true">★</b>` : ""}${hk ? `<b class="bolt">${BOLT}</b>` : ""}</${tag}>`;
  };
  const openForStay = () => st.sites.filter((s) => { const x = status(s); return x === "open" || x === "premium"; });

  function windowDays() {
    const out = [];
    for (let d = parse(st.data.start); d <= parse(st.data.end); d = addDays(d, 1)) out.push(iso(d));
    return out;
  }
  const openCount = (day) => st.sites.reduce((n, s) => n + (s.set.has(day) ? 1 : 0), 0);

  function nextWeekends(limit = 3) {
    const res = [];
    for (const day of windowDays()) {
      const d = parse(day);
      if (d.getDay() !== 5) continue;
      const sat = iso(addDays(d, 1));
      const both = st.sites.filter((s) => s.set.has(day) && s.set.has(sat)).length;
      const fri = openCount(day), satN = openCount(sat);
      if (both || fri || satN) res.push({ day, both, fri, sat: satN });
      if (res.length >= limit) break;
    }
    return res;
  }

  // ---------- loading ----------
  async function api(url, opts) {
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status });
    return j;
  }

  async function init() {
    applyThemeIcon();
    $("#nights").innerHTML = Array.from({ length: 14 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
    st.cgs = await api("/api/campgrounds");
    const h = readHash();
    const nightsOk = (n) => (n ? Math.min(14, Math.max(1, n)) : null);
    // The stay: from the address, else a park link's dates, else the coming weekend.
    st.trip.nights = nightsOk(h.tn) || nightsOk(h.n) || 2;
    st.trip.checkin = (/^\d{4}-\d\d-\d\d$/.test(h.t || "") && h.t) || (/^\d{4}-\d\d-\d\d$/.test(h.d || "") && h.d) || comingFriday();
    st.nights = nightsOk(h.n) || st.trip.nights;
    $("#trip-nights").innerHTML = $("#nights").innerHTML;
    bind();
    renderTrip();
    watchBuilds();
    Watchlist.load();
    $("#watch-open").addEventListener("click", (e) => {
      e.stopPropagation();
      openWatchList();
    });
    $("#watch-dates").addEventListener("click", () => watch());
    window.addEventListener("popstate", followHash);  // also covers edits to the address
    window.addEventListener("hashchange", followHash);
    const linked = st.cgs.find((c) => c.id === h.cg);
    await (linked ? selectCampground(linked, { date: h.d || st.trip.checkin, section: h.sec, view: h.s })
      : h.cg === "all" ? selectOverview() : selectHome());
    fillCounts();
  }

  async function selectCampground(cg, { date, section, view } = {}) {
    // Opening a different park starts in Aerial (Official if it has none); reloading the same one keeps the view.
    if (STYLES.includes(view)) st.style = view;
    else if (st.cg?.id !== cg.id) st.style = cg.aerial ? "aerial" : "official";
    st.cg = cg;
    st.highlight = null;
    st.mapSection = "all"; st.mapSectionAuto = true;  // satellite/street pick the best section again
    hidePop();
    renderTabs();
    $("#hero-title").textContent = cg.name;
    setView("park");
    // A park without a 3D scene opens on the official map; choosing Aerial there offers to build one.
    if (st.style === "aerial" && !cg.aerial && !isBuilding(cg)) st.style = "official";
    let data;
    try {
      data = await api(`/api/availability?cg=${encodeURIComponent(cg.id)}`);
      keepPark(cg.id, data);
      if (st.cg !== cg) return;  // switched away while loading
      st.data = data;
    } catch (e) {
      if (st.cg !== cg) return;
      st.data = null; st.sites = [];
      renderNoData(e.message);
      return;
    }
    st.sites = st.data.sites.map((s) => ({ ...s, set: new Set(s.dates) })).sort(byNum);
    const secs = st.data.facilities.map((f) => String(f.facility_id));
    st.section = section && secs.includes(section) ? section : secs[0] || null;
    const first = parse(st.data.start), last = addDays(parse(st.data.end), -1);
    const want = date && parse(date) >= first && parse(date) <= last ? date : defaultCheckin();
    st.checkin = want;
    renderAll();
    $("#weekends").hidden = false;
    Overview.park($("#weekends"), cg, st.data);
  }

  // ---------- all parks ----------
  function setView(which) {  // "park", "all" (weekends table) or "home"
    $("#home").hidden = which !== "home";
    $(".hero").hidden = which === "home";  // Home has its own, larger heading around the search
    $("#overview").hidden = which !== "all";
    $(".grid").hidden = which !== "park";
    $(".controls").hidden = which !== "park";
    if (which !== "all") Overview.cancel();
  }
  const updatedText = (when) => {
    const f = new Date(when);
    return `Updated ${f.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${f.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  };

  function selectHome() {
    st.cg = HOME; st.data = null; st.sites = []; st.highlight = null;
    hidePop(); closeDatePicker(); renderTabs(); setView("home");
    $("#hero-title").textContent = "Find your next campsite";
    $("#hero-sub").textContent = "Search your favorite campgrounds, catch hard-to-get openings, and see when dates become bookable.";
    $("#updated").textContent = "";
    writeHash();
    Home.show($("#home"), homeHooks);
  }
  const homeHooks = {
    parks: () => st.cgs,
    trip: () => st.trip,
    editStay: (anchor) => openDatePicker("trip", anchor),
    openWatchList: () => openWatchList(),
    addPark: (place) => Manage.open({ list: () => st.cgs, changed: campgroundsChanged }, { place }),
    async openPark(id, date, nights, key) {
      const cg = st.cgs.find((c) => c.id === id);
      if (!cg) return;
      st.nights = nights || st.trip.nights;
      scrollTo(0, 0);
      await selectCampground(cg, { date });
      if (key && st.cg === cg && st.sites.some((x) => x.key === key)) openBooking(key, date, nights);
    },
    async watch(item) {
      try { toast(await Watchlist.add(item), 4500); } catch (e) { toast(e.message, 4500); }
    },
  };

  async function selectOverview() {
    st.cg = ALL; st.data = null; st.sites = []; st.highlight = null;
    hidePop(); closeDatePicker(); renderTabs(); setView("all");
    $("#hero-title").textContent = "Weekends";
    $("#hero-sub").textContent = "Open Friday and Saturday nights across every campground. Pick a cell to see the sites.";
    $("#updated").textContent = "";
    writeHash();
    const parks = await Overview.show($("#overview"), st.cgs, (c) => api(`/api/availability?cg=${encodeURIComponent(c.id)}`).then((d) => keepPark(c.id, d)));
    renderTabs();
    if (!parks || st.cg !== ALL) return;
    const times = parks.filter((p) => p.data).map((p) => p.data.fetched_at).sort();
    if (times.length) $("#updated").textContent = updatedText(times[0]);  // the stalest park
  }

  // Refresh every park in turn; ones refreshed in the last few minutes are skipped by the server.
  async function refreshAll() {
    let done = 0;
    const failed = [];
    for (const c of st.cgs) {
      try { await api(`/api/refresh?cg=${encodeURIComponent(c.id)}`, { method: "POST" }); done++; }
      catch (e) { if (e.status !== 429) failed.push(c.name); }
    }
    st.cgs = await api("/api/campgrounds");
    parkSites.clear();  // every park was fetched again: the sidebar counts start over
    fillCounts();
    if (st.cg === ALL) await selectOverview();
    if (st.cg === HOME) selectHome();
    toast(failed.length ? `Couldn't refresh ${failed.join(", ")}` : done ? "Live availability loaded" : "Refreshed recently. Try again in a few minutes.", 4500);
  }

  function defaultCheckin() {
    const wk = nextWeekends(1)[0];
    if (wk) return wk.day;
    let d = parse(st.data.start);
    while (d.getDay() !== 5) d = addDays(d, 1);
    return iso(d);
  }

  // ---------- rendering ----------
  // ---------- sidebar: parks with how many sites are open for the chosen stay ----------
  // park id -> {start, end, sets: [Set of open nights per site]}, or null when it has no data
  const parkSites = new Map();
  const keepPark = (id, data) => {
    parkSites.set(id, data ? { start: data.start, end: data.end, sets: data.sites.map((x) => new Set(x.dates)) } : null);
    return data;
  };
  function comingFriday() { let d = addDays(new Date(), 1); while (d.getDay() !== 5) d = addDays(d, 1); return iso(d); }
  const stayDays = () => Array.from({ length: st.trip.nights }, (_, i) => iso(addDays(parse(st.trip.checkin), i)));
  // Fetch saved availability for parks not yet seen (from the snapshot; never asks ReserveCalifornia).
  let filling = null;
  function fillCounts() {
    const missing = st.cgs.filter((c) => !parkSites.has(c.id));
    if (!missing.length || filling) return;
    filling = Promise.allSettled(missing.map((c) => api(`/api/availability?cg=${encodeURIComponent(c.id)}`)
      .then((d) => keepPark(c.id, d), () => keepPark(c.id, null))))
      .then(() => { filling = null; renderTabs(); });
  }

  // The stay in the sidebar (and its short form in the phone bar).
  function renderTrip() {
    const ci = parse(st.trip.checkin), co = addDays(ci, st.trip.nights);
    const md = (d) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    const sd = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    $("#trip-btn").textContent = `${md(ci)} → ${md(co)}`;
    $("#trip-btn").setAttribute("aria-label", `Your stay: ${md(ci)} to ${md(co)}. Change dates`);
    $("#trip-nights").value = String(st.trip.nights);
    $("#trip-short").textContent = `${sd(ci)} → ${sd(co)}`;
  }
  // A new stay in the sidebar: the counts follow it, and so does the open park's page.
  function setTrip(day, nights) {
    if (day) st.trip.checkin = day;
    if (nights) st.trip.nights = nights;
    renderTrip();
    if (st.cg && st.cg !== ALL && st.data) {
      const last = iso(addDays(parse(st.data.end), -1));
      if (st.trip.checkin >= st.data.start && st.trip.checkin <= last) {
        st.checkin = st.trip.checkin; st.nights = st.trip.nights;
        hidePop();
        return renderAll();
      }
      toast(`${st.cg.name} isn't searched that far ahead; its page keeps its own dates.`, 4500);
    }
    renderTabs();
    writeHash();
    if (st.cg === HOME) Home.stayChanged();
  }

  function renderTabs() {
    const all = st.cg === ALL, days = stayDays();
    const when = `${short(parse(days[0]))} → ${short(addDays(parse(days[days.length - 1]), 1))}`;
    const row = (c) => {
      const on = st.cg?.id === c.id, park = parkSites.get(c.id);
      const n = park ? park.sets.filter((set) => days.every((d) => set.has(d))).length : null;
      const count = park === undefined ? "" : `<b class="side-count${n ? "" : " zero"}" aria-hidden="true">${n ?? "—"}</b>`;
      const label = `${c.name}${n == null ? "" : `, ${n} open ${when}`}`;
      return `<button class="side-row${on ? " active" : ""}" data-cg="${esc(c.id)}" aria-pressed="${on}" aria-label="${esc(label)}" title="${esc(label)}">
        <span class="side-name">${esc(c.name.replace(/ SP Beach Cottages$/, " Cottages"))}</span>${count}</button>`;
    };
    const nav = $("#tabs");
    document.querySelectorAll("[data-home-link]").forEach((a) => (st.cg === HOME ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    nav.innerHTML = `<button class="side-row${all ? " active" : ""}" data-cg="all" aria-pressed="${all}"><span class="side-ico" aria-hidden="true">▦</span><span class="side-name">Weekends</span></button>
      <div class="side-label">Parks</div>${st.cgs.length ? st.cgs.map(row).join("")
        : `<button class="side-row side-empty" data-add-park><span class="side-ico" aria-hidden="true">＋</span><span class="side-name">Add your first park</span></button>`}`;
    // A long list scrolls inside the sidebar: keep the selected park in view.
    const on = nav.querySelector(".active");
    if (on && (on.offsetTop < nav.scrollTop || on.offsetTop + on.offsetHeight > nav.scrollTop + nav.clientHeight)) {
      nav.scrollTop = on.offsetTop - nav.clientHeight / 2;
    }
  }

  function renderNoData(msg) {
    $("#hero-sub").textContent = msg;
    $("#stage").innerHTML = `<div class="empty"><div><div class="eyebrow">No data yet</div><p>${esc(msg)}</p>
      <button class="pill primary" onclick="document.getElementById('refresh').click()">Refresh now</button></div></div>`;
    ["#sections", "#open-list", "#stats"].forEach((s) => ($(s).innerHTML = ""));
    $("#weekends").hidden = true;
    $("#open-title").textContent = "—";
    $("#updated").textContent = "";
    Wx.renderWeather(st.cg, iso(addDays(new Date(), 1)), 1, $("#weather"));
    Wx.renderSurf(st.cg, iso(addDays(new Date(), 1)), 1, $("#surf"));
  }

  function renderAll() {
    const ci = parse(st.checkin), co = addDays(ci, st.nights);
    const md = (d) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    $("#date-btn").textContent = `${md(ci)} → ${md(co)}`;
    $("#nights").value = String(st.nights);
    document.querySelectorAll("#styles button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.style === st.style)));
    renderHero();
    renderTabs();  // the counts follow the chosen stay
    renderMap();
    renderOpenList();
    renderStats();
    Wx.renderWeather(st.cg, st.checkin, st.nights, $("#weather"));
    Wx.renderSurf(st.cg, st.checkin, st.nights, $("#surf"));
    writeHash();
  }

  function renderHero() {
    const open = openForStay().length;
    const ci = parse(st.checkin), co = addDays(ci, st.nights);
    $("#hero-sub").innerHTML = `<b style="font-weight:500;color:var(--text)">${open}</b> of ${st.sites.length} ${st.cg.name.includes("Cottages") ? "cottages" : "sites"} open · ${short(ci)} → ${short(co)}`;
    $("#updated").textContent = updatedText(st.data.fetched_at);
    // This park's dates can differ from the stay in the sidebar; offer the way back.
    const own = st.checkin !== st.trip.checkin || st.nights !== st.trip.nights;
    const tci = parse(st.trip.checkin), tco = addDays(tci, st.trip.nights);
    const sd = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    $("#use-trip").hidden = !own;
    $("#use-trip").textContent = `Use your stay (${sd(tci)} → ${sd(tco)})`;
    const url = `https://www.reservecalifornia.com/park/${st.cg.place_id}?date=${st.checkin}&night=${st.nights}`;
    $("#book").href = url;
  }

  function renderOpenList() {
    const open = openForStay();
    $("#open-title").textContent = open.length ? `${open.length} open` : "Nothing open";
    if (!open.length) {
      const wk = nextWeekends(1)[0];
      $("#open-list").innerHTML = `<p class="faint" style="margin:0">No site is free for every night of this stay.${wk ? ` The next weekend with openings is ${short(parse(wk.day))}.` : ""}</p>`;
      return;
    }
    const groups = {};
    open.forEach((s) => (groups[s.section_label] ||= []).push(s));
    $("#open-list").innerHTML = Object.entries(groups).map(([sec, list]) => `
      <div class="open-sec"><h3>${esc(sec)} <span class="faint mono" style="font-size:11.5px">${list.length}</span></h3>
        <div class="chips">${list.map((s) => `<button class="chip${s.premium ? " premium" : ""}" data-key="${esc(s.key)}">
          <span class="mono">${esc(s.number)}</span>${esc(s.type_label)}${s.premium ? " ⭐" : ""}${isHookup(s) ? `<span class="chip-bolt" title="Hook-up">${BOLT}</span>` : ""}</button>`).join("")}</div></div>`).join("");
  }

  function renderStats() {
    const days = windowDays();
    const counts = days.map(openCount);
    const we = days.map((d, i) => [isWeekendNight(parse(d)), counts[i]]);
    const pct = (rows) => { const t = rows.length * st.sites.length; return t ? (100 * rows.reduce((a, r) => a + r[1], 0)) / t : 0; };
    const wePct = pct(we.filter((r) => r[0])), wdPct = pct(we.filter((r) => !r[0]));
    const anyNights = counts.filter((c) => c > 0).length;
    const open = openForStay();
    const prem = st.sites.filter((s) => s.premium);
    const premOpen = open.filter((s) => s.premium).length;
    const fmtPct = (v) => (v < 1 && v > 0 ? v.toFixed(1) : Math.round(v)) + "%";

    // sparkline
    const W = 300, H = 64, max = Math.max(1, ...counts);
    const x = (i) => (i / Math.max(1, days.length - 1)) * W, y = (c) => H - 4 - (c / max) * (H - 10);
    const path = counts.map((c, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(c).toFixed(1)}`).join("");
    const sel = days.indexOf(st.checkin);
    const weDots = days.map((d, i) => (isWeekendNight(parse(d)) && counts[i] ? `<circle cx="${x(i).toFixed(1)}" cy="${y(counts[i]).toFixed(1)}" r="2.2" fill="var(--premium)"/>` : "")).join("");

    const wk = nextWeekends(3);
    $("#stats").innerHTML = `
      <div class="card-head"><div><div class="eyebrow">Overview · ${days.length} nights ahead</div><h2>Availability</h2></div></div>
      <div class="big">${open.length}<small>/ ${st.sites.length} open for your stay</small></div>
      <div class="kpis">
        <div class="kpi"><div class="eyebrow">Fri + Sat nights</div><div class="v">${fmtPct(wePct)}</div><div class="bar"><span style="width:${Math.min(100, wePct)}%"></span></div></div>
        <div class="kpi"><div class="eyebrow">Sun – Thu nights</div><div class="v">${fmtPct(wdPct)}</div><div class="bar"><span style="width:${Math.min(100, wdPct)}%"></span></div></div>
        <div class="kpi"><div class="eyebrow">Nights with any</div><div class="v">${anyNights}<span class="faint" style="font-size:15px"> / ${days.length}</span></div></div>
        ${prem.length ? `<div class="kpi"><div class="eyebrow">Premium · your stay</div><div class="v">${premOpen}<span class="faint" style="font-size:15px"> / ${prem.length}</span></div><div class="bar prem"><span style="width:${(100 * premOpen) / prem.length}%"></span></div></div>` : `<div class="kpi"><div class="eyebrow">Sites tracked</div><div class="v">${st.sites.length}</div></div>`}
      </div>
      <div class="section-gap eyebrow">Open sites per night</div>
      <svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" id="spark" role="img" aria-label="Open sites per night; gold dots are Friday and Saturday nights">
        <path d="${path} L${W},${H} L0,${H} Z" fill="color-mix(in srgb, var(--accent) 14%, transparent)"/>
        <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
        ${weDots}
        ${sel >= 0 ? `<line x1="${x(sel)}" x2="${x(sel)}" y1="0" y2="${H}" stroke="var(--text)" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>` : ""}
      </svg>
      <div class="mono faint" style="display:flex;justify-content:space-between;font-size:10.5px;margin-top:4px"><span>${short(parse(days[0]))}</span><span>peak ${max}</span><span>${short(parse(days[days.length - 1]))}</span></div>
      <div class="section-gap eyebrow">Next weekends with openings</div>
      <div class="weekends">${wk.length ? wk.map((w) => `
        <button class="wk" data-day="${w.day}"><span>${short(parse(w.day))}</span>
          <span class="mono">${w.both ? `${w.both} for Fri + Sat` : `Fri ${w.fri} · Sat ${w.sat}`}</span></button>`).join("")
        : `<p class="faint" style="margin:0">No Friday or Saturday openings in this window.</p>`}</div>`;
  }

  // ---------- maps ----------
  function facility() { return st.data.facilities.find((f) => String(f.facility_id) === String(st.section)); }
  const sectionSites = () => st.sites.filter((s) => String(s.facility_id) === String(st.section) && s.x != null);

  function renderSections() {
    const wide = WHOLE_PARK.includes(st.style);
    const show = st.data.facilities.length > 1;
    const current = wide ? st.mapSection : String(st.section);
    const allPill = wide ? `<button class="pill${current === "all" ? " active" : ""}" data-sec="all">All sections</button>` : "";
    $("#sections").innerHTML = show ? allPill + st.data.facilities.map((f) => {
      const n = st.sites.filter((s) => String(s.facility_id) === String(f.facility_id));
      const o = n.filter((s) => ["open", "premium"].includes(status(s))).length;
      return `<button class="pill${String(f.facility_id) === current ? " active" : ""}" data-sec="${f.facility_id}">${esc(f.section_label)} <span class="mono" style="opacity:.7">${o}</span></button>`;
    }).join("") : "";
  }

  function renderMap() {
    if (st.map) { st.map.remove(); st.map = null; }
    renderSections();
    const stage = $("#stage");
    $("#booked-note").textContent = st.style === "aerial" ? "Booked sites show a tent, RV or cottage" : "Hover to reveal booked sites";
    if (st.style === "official") return renderOfficial(stage);
    if (st.style === "aerial") return renderAerial(stage);
    return renderLeaflet(stage, st.style);
  }

  function loadImage(path) {
    if (imgSize.has(path)) return Promise.resolve(imgSize.get(path));
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => { const s = { w: im.naturalWidth, h: im.naturalHeight }; imgSize.set(path, s); res(s); };
      im.onerror = () => rej(new Error("Map image unavailable"));
      im.src = "/mapimg/" + path;
    });
  }

  async function renderOfficial(stage) {
    const f = facility();
    if (!f || !f.map_image) { stage.innerHTML = `<div class="empty">No official map for this section.</div>`; return; }
    stage.innerHTML = `<div class="empty"><span class="spin"></span></div>`;
    let size;
    try { size = await loadImage(f.map_image); } catch (e) { stage.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (st.style !== "official") return;
    stage.innerHTML = `<div class="official" style="--map-ratio:${size.w / size.h}"><img src="/mapimg/${esc(f.map_image)}" alt="${esc(f.section_label)} official site map">` +
      // Booked sites go underneath, unseen until pointed at, so they can still be picked.
      sectionSites().filter((s) => s.x != null).sort((a, b) => visible(a) - visible(b)).map((s) => {
        const left = ((s.x + ICON / 2) / size.w) * 100, top = ((s.y + ICON / 2) / size.h) * 100;
        return pinHtml(s, "button", `style="left:${left}%;top:${top}%"${visible(s) ? "" : ' tabindex="-1"'}`);
      }).join("") + `</div>`;
  }

  // ---------- building aerial views ----------
  const isBuilding = (cg) => ["queued", "locating", "downloading", "building"].includes(cg?.aerial_build?.state);
  let watching = 0;

  async function buildAerial(cg) {
    try {
      const { build } = await api(`/api/aerial?cg=${encodeURIComponent(cg.id)}`, { method: "POST" });
      cg.aerial_build = build;
      if (st.cg === cg && st.style === "aerial") renderMap();
      watchBuilds();
    } catch (e) { toast(e.message, 5000); }
  }

  // While anything is building, check on it every few seconds.
  function watchBuilds() {
    if (watching || !st.cgs.some(isBuilding)) return;
    watching = setTimeout(async () => {
      let rows = null;
      try { rows = await api("/api/campgrounds"); } catch (e) { /* try again next time */ }
      watching = 0;
      for (const row of rows || []) {
        const cg = st.cgs.find((c) => c.id === row.id);
        if (!cg) continue;
        const was = isBuilding(cg), had = cg.aerial, before = cg.aerial_build?.message;
        Object.assign(cg, row);
        if (was && !isBuilding(cg)) {
          toast(cg.aerial_build?.state === "error" ? `${cg.name}: ${cg.aerial_build.message}` : `${cg.name}: Aerial view ready`, 6000);
          if (st.cg === cg) {  // positions may be new
            if (!had && cg.aerial && st.style === "official") st.style = "aerial";  // its first 3D view
            const view = [st.mapSection, st.mapSectionAuto];
            await selectCampground(cg, { date: st.checkin, section: st.section });
            if (!view[1]) { [st.mapSection, st.mapSectionAuto] = view; renderMap(); }
          }
        } else if (st.cg === cg && st.style === "aerial" && !cg.aerial && before !== cg.aerial_build?.message) renderMap();
      }
      watchBuilds();
    }, 3000);
  }

  function aerialPrompt(stage, cg) {
    if (isBuilding(cg)) {
      stage.innerHTML = `<div class="empty"><div><span class="spin"></span> ${esc(cg.aerial_build.message)}…<br><span class="faint">This takes a minute or two. You can keep using the dashboard.</span></div></div>`;
      return watchBuilds();
    }
    const failed = cg.aerial_build?.state === "error" ? `<div class="faint">Last try failed: ${esc(cg.aerial_build.message)}</div>` : "";
    stage.innerHTML = `<div class="empty"><div>No 3D view for this park yet.<br><span class="faint">Building it takes a minute or two. Where campsites aren't mapped, their positions are approximate and you can correct them.</span>${failed}<br><button type="button" class="pill primary" data-build>Build 3D view</button></div></div>`;
    stage.querySelector("[data-build]").addEventListener("click", (e) => { e.stopPropagation(); buildAerial(cg); });
  }

  // Offer to correct positions where a shown section was only placed roughly.
  function adjustBar(stage) {
    const drawn = (f) => f.map_image && st.sites.some((s) => s.facility_id === f.facility_id && s.x != null);
    const shown = st.data.facilities.filter((f) => drawn(f) && (st.mapSection === "all" || String(f.facility_id) === st.mapSection));
    if (!shown.length) return;
    const rough = shown.filter((f) => (st.cg.aerial_rough || []).includes(f.facility_id));
    const one = st.mapSection !== "all" ? shown[0] : rough[0];
    const text = rough.length ? "Site positions are approximate" : "Sites in the wrong place?";
    stage.querySelector(".av-adjust")?.remove();
    stage.insertAdjacentHTML("beforeend", `<div class="av-adjust glass"><span>${text}</span><button type="button" class="pill">Adjust${one ? "" : "…"}</button></div>`);
    stage.querySelector(".av-adjust button").addEventListener("click", (e) => {
      e.stopPropagation();
      if (!one) return toast("Choose a section below, then press Adjust");
      const cg = st.cg, at = st.sites.find((s) => s.facility_id === one.facility_id && s.lat != null);
      Align.open({ cgId: cg.id, facility: one, sites: st.sites, near: at ? [one.lat || at.lat, one.lon || at.lon] : [one.lat || cg.lat, one.lon || cg.lon],
        saved: async () => {
          const row = (await api("/api/campgrounds")).find((c) => c.id === cg.id);
          Object.assign(cg, row);
          await selectCampground(cg, { date: st.checkin, section: st.section });
          st.mapSection = String(one.facility_id); st.mapSectionAuto = false; renderMap();  // stay on the adjusted section
          toast("Positions saved. Rebuilding the 3D view…", 5000);
          watchBuilds();
        } });
    });
  }

  // 3D model of the park (aerial.js, loaded on first use).
  async function renderAerial(stage) {
    if (!st.cg.aerial) return aerialPrompt(stage, st.cg);
    if (st.mapSectionAuto) { st.mapSection = bestSection(); renderSections(); }
    const cg = st.cg, current = () => st.style === "aerial" && st.cg === cg && !!st.data;
    if (!stage.querySelector(".av")) stage.innerHTML = `<div class="empty"><span class="spin"></span></div>`;
    const sites = st.sites.filter((s) => s.lat != null && s.lon != null).map((s) => ({
      key: s.key, lat: s.lat, lon: s.lon, facility_id: s.facility_id, premium: s.premium, state: markerKind(s),
      kind: /cottage/i.test(s.type) ? "cottage" : isHookup(s) ? "rv" : "tent",
      number: s.number, typeLabel: s.type_label, numberHtml: esc(s.number.replace("#", "")),
      badges: `${s.premium ? `<em class="av-star">★</em>` : ""}${isHookup(s) ? `<span class="chip-bolt">${BOLT}</span>` : ""}`,
      caption: markerKind(s) === "open" ? "All nights" : "Some nights",
    }));
    try {
      const aerial = await import("./aerial.js");
      await aerial.mount(stage, {
        parkId: `${cg.id}@${cg.aerial_version || ""}`, sites, section: st.mapSection, highlight: st.highlight, facing: cg.beach_facing ?? 240,
        dark: document.documentElement.dataset.theme === "dark", isCurrent: current,
        onPick: (key, ev) => showPop(key, ev),
      });
      if (current()) adjustBar(stage);
    } catch (e) {
      if (current()) stage.innerHTML = `<div class="empty">Aerial view unavailable: ${esc(e.message)}</div>`;
    }
  }

  // Section with the most sites open all nights (ties broken by "some nights"); "all" if nothing is open.
  function bestSection() {
    let best = "all", bestScore = 0;
    for (const f of st.data.facilities) {
      const inSec = st.sites.filter((s) => String(s.facility_id) === String(f.facility_id) && s.lat != null);
      const score = inSec.reduce((t, s) => t + (markerKind(s) === "open" ? 1 : markerKind(s) === "partial" ? 0.001 : 0), 0);
      if (score > bestScore) { best = String(f.facility_id); bestScore = score; }
    }
    return best;
  }

  function renderLeaflet(stage, kind) {
    if (!window.L) { stage.innerHTML = `<div class="empty">Map library didn't load (offline?).</div>`; return; }
    if (st.mapSectionAuto) { st.mapSection = bestSection(); renderSections(); }
    stage.innerHTML = `<div class="leaflet-host ${kind === "satellite" ? "sat" : "street"}" id="lmap"></div>`;
    const dark = document.documentElement.dataset.theme === "dark";
    const map = L.map("lmap", { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    st.map = map;
    if (kind === "satellite") {
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" }).addTo(map);
    } else {
      // OpenStreetMap standard tiles; dark mode is a CSS filter on the tile pane (see .street-dark).
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
    }
    const bounds = [];
    const located = st.sites.filter((s) => s.lat != null && s.lon != null);
    const gps = located.filter(visible).sort((x, y) => (markerKind(x) === "open") - (markerKind(y) === "open"));  // open-all-nights on top
    const inView = (s) => st.mapSection === "all" || String(s.facility_id) === st.mapSection;
    located.forEach((s) => { if (inView(s)) bounds.push([s.lat, s.lon]); });  // frame the section even if all booked
    located.filter((s) => !visible(s) && inView(s)).forEach((s) => {  // booked: revealed on hover
      const icon = L.divIcon({ className: "pin-icon", html: pinHtml(s), iconSize: null });
      L.marker([s.lat, s.lon], { icon, keyboard: false, riseOnHover: true, zIndexOffset: -1000 }).addTo(map);
    });
    gps.forEach((s) => {
      const icon = L.divIcon({ className: "pin-icon", html: pinHtml(s), iconSize: null });
      L.marker([s.lat, s.lon], { icon, keyboard: false, riseOnHover: true }).addTo(map);  // clicks reach #stage's data-key handler
    });
    const resize = () => {
      const off = map.getZoom() < 18;  // numbers only when readable; dots below that
      map.getContainer().classList.toggle("labels-off", off);
      const zn = map.getContainer().parentElement.querySelector(".zoom-note");
      if (zn) zn.hidden = !off;
    };
    // Section pins for sites without their own GPS point.
    st.data.facilities.forEach((f) => {
      const inSec = st.sites.filter((s) => String(s.facility_id) === String(f.facility_id));
      const withGps = inSec.filter((s) => s.lat != null).length;
      if (!f.lat || !f.lon || withGps >= inSec.length * 0.8) return;  // sites already have their own pins
      const o = inSec.filter((s) => ["open", "premium"].includes(status(s))).length;
      const icon = L.divIcon({ className: "", html: `<div class="sec-marker${o ? "" : " none"}">${esc(f.section_label)} <b>${o} open</b></div>`, iconSize: null });
      L.marker([f.lat, f.lon], { icon }).addTo(map).on("click", () => { st.section = String(f.facility_id); setStyle("official"); });
      if (st.mapSection === "all" || String(f.facility_id) === st.mapSection) bounds.push([f.lat, f.lon]);
    });
    if (bounds.length) map.fitBounds(bounds, { padding: [40, 40], maxZoom: located.length ? 19 : 17 });
    else map.setView([st.cg.lat, st.cg.lon], 16);
    // A chosen section opens close enough to read site numbers (pan to see the rest).
    if (st.mapSection !== "all" && located.length && map.getZoom() < 18) map.setView(L.latLngBounds(bounds).getCenter(), 18);
    if (gps.length) stage.insertAdjacentHTML("beforeend", `<button class="zoom-note glass" type="button">Zoom in to see site numbers</button>`);
    if (located.length && !gps.length) stage.insertAdjacentHTML("beforeend", `<div class="zoom-note glass">Nothing open for these dates</div>`);
    const zn = stage.querySelector(".zoom-note");
    if (zn) zn.onclick = (e) => { e.stopPropagation(); map.setZoom(18); };
    resize();
    map.on("zoomend", resize);
    if (located.length < st.sites.length * 0.8) {
      stage.insertAdjacentHTML("beforeend", `<div class="map-note glass">Pins show sections · tap one for its site map</div>`);
    } else if (located.some((s) => s.geo_est)) {
      stage.insertAdjacentHTML("beforeend", `<div class="map-note glass">Site positions estimated from the official map · within a few meters</div>`);
    }
    setTimeout(() => st.map === map && map.invalidateSize(), 50);  // unless the view already changed
  }

  // Side by side, the map card ends level with the Availability card; its map takes up the difference.
  function matchCardHeights() {
    const card = $(".map-card"), stats = $("#stats"), side = matchMedia("(min-width: 1081px)");  // two columns
    const match = () => (card.style.minHeight = side.matches && stats.offsetHeight ? `${stats.offsetHeight}px` : "");
    new ResizeObserver(match).observe(stats);
    side.addEventListener("change", match);
    new ResizeObserver(() => st.map?.invalidateSize()).observe($("#stage"));
  }

  // ---------- popover ----------
  // Month calendar for one site: open nights filled, your stay outlined, outside the data window dimmed.
  function siteCalendar(s, monthStart) {
    const first = new Date(monthStart.getFullYear(), monthStart.getMonth(), 1);
    const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const winStart = st.data.start, winEnd = st.data.end;
    const stay = new Set(stayNights());
    const minMonth = parse(winStart), maxMonth = parse(winEnd);
    const canPrev = first > new Date(minMonth.getFullYear(), minMonth.getMonth(), 1);
    const canNext = first < new Date(maxMonth.getFullYear(), maxMonth.getMonth(), 1);
    const cells = [];
    for (let i = 0; i < first.getDay(); i++) cells.push(`<span class="cal-blank"></span>`);
    let open = 0;
    for (let d = 1; d <= daysIn; d++) {
      const day = new Date(first.getFullYear(), first.getMonth(), d), k = iso(day);
      const inWin = k >= winStart && k < winEnd;
      const free = inWin && s.set.has(k);
      if (free) open++;
      const cls = ["cal-d", free ? "free" : inWin ? "booked" : "out", stay.has(k) ? "stay" : "", isWeekendNight(day) ? "we" : ""].join(" ");
      const label = `${short(day)}: ${free ? "open" : inWin ? "booked" : "no data"}${stay.has(k) ? " (your stay)" : ""}`;
      cells.push(inWin
        ? `<button class="${cls}" data-day="${k}" title="${label}" aria-label="${label}">${d}</button>`
        : `<span class="${cls}" title="${label}">${d}</span>`);
    }
    const name = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    return `
      <div class="cal-head">
        <button class="cal-nav" data-cal="-1" aria-label="Previous month" ${canPrev ? "" : "disabled"}>‹</button>
        <span>${name} <span class="faint mono" style="font-size:11px">· ${open} open</span></span>
        <button class="cal-nav" data-cal="1" aria-label="Next month" ${canNext ? "" : "disabled"}>›</button>
      </div>
      <div class="cal">${["S", "M", "T", "W", "T", "F", "S"].map((w, i) => `<span class="cal-w${i >= 5 ? " we" : ""}">${w}</span>`).join("")}${cells.join("")}</div>
      <div class="cal-key"><span><i class="k-free"></i>Open</span><span><i class="k-book"></i>Booked</span><span><i class="k-stay"></i>Your stay</span></div>`;
  }

  function showPop(key, ev, month) {
    const s = st.sites.find((x) => x.key === key);
    if (!s) return;
    st.highlight = key;
    st.popMonth = month || parse(st.checkin);
    st.popEv = ev ? { clientX: ev.clientX, clientY: ev.clientY } : null;
    const stt = status(s);
    const words = { open: "Open for your stay", premium: "Premium · open for your stay", partial: "Open some of your nights", booked: "Booked for your stay" };
    const pop = $("#pop");
    pop.innerHTML = `
      <button class="pill icon-pill close" aria-label="Close" style="width:28px;height:28px">✕</button>
      <div class="eyebrow">${esc(s.section_label)}</div>
      <h4>${esc(s.number)} <span class="faint" style="font-size:16px">${esc(s.type_label)}</span></h4>
      <div class="muted" style="font-size:13px">${words[stt]}</div>
      <div class="pop-cal">${siteCalendar(s, st.popMonth)}</div>
      <button class="pill primary" id="pop-book" style="width:100%;justify-content:center">Book now…</button>
      <button class="pill pop-watch" id="pop-watch">${$("#watch-dates .ico").outerHTML}Add to watch list…</button>`;
    pop.hidden = false;
    const r = pop.getBoundingClientRect();
    const x = ev ? ev.clientX : innerWidth / 2, y = ev ? ev.clientY : innerHeight / 2;
    pop.style.left = Math.min(innerWidth - r.width - 12, Math.max(12, x + 14)) + "px";
    pop.style.top = Math.min(innerHeight - r.height - 12, Math.max(12, y - 20)) + "px";
    pop.querySelector(".close").onclick = hidePop;
    pop.querySelector("#pop-book").onclick = (e) => {
      e.stopPropagation();
      const days = [...s.set].filter((d) => d >= st.checkin).sort();
      openBooking(key, days[0] || st.checkin);
    };
    pop.querySelector("#pop-watch").onclick = (e) => { e.stopPropagation(); hidePop(); openWatchList({ cg: st.cg.id, sites: [key] }); };
    pop.querySelector(".pop-cal").onclick = (e) => {
      e.stopPropagation();
      const nav = e.target.closest("[data-cal]");
      if (nav && !nav.disabled) {
        const m = st.popMonth;
        st.popMonth = new Date(m.getFullYear(), m.getMonth() + Number(nav.dataset.cal), 1);
        pop.querySelector(".pop-cal").innerHTML = siteCalendar(s, st.popMonth);
        return;
      }
      const day = e.target.closest("[data-day]");
      if (day) openBooking(key, day.dataset.day);
    };
    markHighlight();
  }
  function hidePop() { $("#pop").hidden = true; }

  // Put the chosen dates, for any site, on the watch list.
  async function watch() {
    try { toast(await Watchlist.add({ cg: st.cg.id, checkin: st.checkin, nights: st.nights, sites: [] }), 4500); }
    catch (e) { toast(e.message, 4500); }
  }
  const openWatchList = (preset) =>
    Watchlist.open({ parks: () => st.cgs, current: () => st.cg?.id, date: () => st.checkin, nights: () => st.nights }, preset);

  // ---------- booking panel (like ReserveCalifornia's site modal) ----------
  const money = (v) => (v == null ? "—" : "$" + (Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, ""));
  const fmtTime = (hhmm) => {
    if (!hhmm) return "—";
    const [h, m] = hhmm.split(":").map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  };
  const openRun = (s, day) => { let n = 0; while (s.set.has(iso(addDays(parse(day), n)))) n++; return n; };
  const bookingUrl = (s, day, nights) =>
    `https://www.reservecalifornia.com/park/${st.cg.place_id}/${s.facility_id}?date=${day}&night=${nights}`;

  async function openBooking(key, day, nights) {
    const s = st.sites.find((x) => x.key === key);
    if (!s) return;
    hidePop();
    const run = openRun(s, day);
    const maxN = 14;
    nights = Math.max(1, Math.min(nights || st.nights, Math.max(run, 1)));
    const modal = $("#book-modal"), box = modal.querySelector(".modal");
    const d = parse(day), out = addDays(d, nights);
    const long = (x) => x.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    const siteName = `${s.type_label === "Standard" ? "Campsite" : s.type_label} ${s.number}`;
    box.innerHTML = `
      <div class="bm-top">
        <div class="eyebrow">${esc(st.cg.name)} · ${esc(s.section_label)}</div>
        <button class="pill icon-pill" data-bm="close" aria-label="Close" style="width:32px;height:32px">✕</button>
      </div>
      <div class="bm-body">
        <div id="bm-photo"><div class="bm-photo none"><span class="spin"></span></div></div>
        <div>
          <h3 class="bm-title" id="bm-title">${esc(siteName)}</h3>
          <div class="bm-price" id="bm-price"><span class="skeleton">Loading rate…</span></div>
          <div class="bm-row">
            <div class="bm-date"><div class="eyebrow">Check-in → out</div><div class="v">${long(d)} → ${out.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</div></div>
            <label class="bm-nights"><div class="eyebrow">Nights</div>
              <select id="bm-n">${Array.from({ length: maxN }, (_, i) => i + 1).map((n) =>
                `<option value="${n}" ${n === nights ? "selected" : ""} ${n > run ? "disabled" : ""}>${n} night${n > 1 ? "s" : ""}${n > run ? " · booked" : ""}</option>`).join("")}</select></label>
          </div>
          ${run === 0 ? `<p class="bm-help" style="color:var(--premium)">This site is booked on ${short(d)}.</p>` : ""}
          <div class="bm-total" id="bm-total"></div>
          <a class="pill bm-book" id="bm-book" target="_blank" rel="noopener" href="${bookingUrl(s, day, nights)}">Book now on ReserveCalifornia ↗</a>
          <p class="bm-help">Opens ${esc(s.section_label)} on ${short(d)} for ${nights} night${nights > 1 ? "s" : ""}. Tap <b>${esc(s.number)}</b> there to reserve; ReserveCalifornia confirms the price.
            <br><button class="bm-link" data-bm="use">Use these dates on the dashboard</button></p>
        </div>
      </div>
      <div class="bm-more" id="bm-more"></div>`;
    modal.hidden = false;
    box.querySelector('[data-bm="close"]').focus();
    box.onclick = (e) => {
      const b = e.target.closest("[data-bm]");
      if (!b) return;
      if (b.dataset.bm === "close") closeBooking();
      if (b.dataset.bm === "use") { closeBooking(); setDates(day, nights); }
    };
    box.querySelector("#bm-n").onchange = (e) => openBooking(key, day, Number(e.target.value));

    let info;
    try {
      info = await api(`/api/unit?unit=${encodeURIComponent(s.unit_id)}&date=${day}&nights=${nights}`);
    } catch (e) {
      $("#bm-price").innerHTML = `<span class="faint" style="font-size:14px">Rate unavailable (${esc(e.message)})</span>`;
      $("#bm-photo").innerHTML = `<div class="bm-photo none">No photo</div>`;
      return;
    }
    if (modal.hidden || !$("#bm-n") || Number($("#bm-n").value) !== nights) return;  // superseded
    $("#bm-photo").innerHTML = info.image
      ? `<img class="bm-photo" src="${esc(info.image)}" alt="Photo of ${esc(siteName)}" onerror="this.outerHTML='<div class=&quot;bm-photo none&quot;>No photo</div>'">`
      : `<div class="bm-photo none">No photo</div>`;
    $("#bm-price").innerHTML = `${money(info.rate)} <small>per night</small>`;
    if (info.rate != null) {
      const total = info.rate * nights + (info.fee || 0);
      $("#bm-total").innerHTML = `Estimated total <b>${money(total)}</b> · ${money(info.rate)} × ${nights}${info.fee ? ` + ${money(info.fee)} reservation fee` : ""}`;
    }
    const facts = [
      ["Max people", info.max_occupancy], ["Vehicles", info.max_vehicles], ["Parking", info.pull_in],
      ["Check-in", fmtTime(info.check_in)], ["Check-out", fmtTime(info.check_out)], ["Max stay", info.max_stay ? info.max_stay + " nights" : null],
      ["Tent / RV", [info.tent && "Tent", info.rv && "RV"].filter(Boolean).join(" · ") || null],
      ["Max vehicle", info.vehicle_length ? info.vehicle_length + " ft" : null], ["ADA", info.ada ? "Yes" : null],
    ].filter(([, v]) => v != null && v !== "");
    const remarks = (info.description_html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    $("#bm-more").innerHTML = `
      <details open><summary>Site details</summary>
        <div class="bm-facts">${facts.map(([k, v]) => `<div class="bm-fact"><div class="eyebrow">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join("")}</div></details>
      ${info.amenities?.length ? `<details><summary>Amenities</summary>
        <div class="bm-amen">${info.amenities.map((a) => `<div><span>${esc(a.name)}</span><span>${esc(a.value)}</span></div>`).join("")}</div></details>` : ""}
      ${remarks ? `<details><summary>Remarks</summary><div class="bm-remarks">${esc(remarks)}</div></details>` : ""}`;
  }

  function closeBooking() { $("#book-modal").hidden = true; }

  // ---------- date range picker ----------
  // One picker for two jobs: the stay in the sidebar (counts across every park) and a park's own dates (that park).
  // Each day shows how many sites are free for a stay of the current length starting that day.
  const dp = { ctx: null, month: null, start: null, hover: null, counts: new Map() };

  function pickerFor(target, anchor) {
    if (target === "trip") {
      const parks = [...parkSites.values()].filter(Boolean);
      if (!parks.length) return null;
      return { target, btn: anchor || $("#trip-btn"), anchor: anchor || $("#trip-btn"), checkin: st.trip.checkin, nights: st.trip.nights,
        start: parks.map((p) => p.start).sort()[0], end: parks.map((p) => p.end).sort().pop(),
        sets: parks.flatMap((p) => p.sets), where: " across all parks", apply: setTrip };
    }
    if (!st.data) return null;
    return { target, btn: $("#date-btn"), anchor: $("#date-btn").closest(".field"), checkin: st.checkin, nights: st.nights,
      start: st.data.start, end: st.data.end, sets: st.sites.map((x) => x.set), where: "", apply: setDates };
  }

  function stayCounts(c) {
    const m = new Map();
    for (let d = parse(c.start); iso(d) < c.end; d = addDays(d, 1)) {
      const nn = Array.from({ length: c.nights }, (_, i) => iso(addDays(d, i)));
      if (nn[nn.length - 1] >= c.end) continue;
      m.set(iso(d), c.sets.reduce((n, set) => n + (nn.every((x) => set.has(x)) ? 1 : 0), 0));
    }
    return m;
  }
  // The first Friday from which some site is free Fri + Sat (else just one of them).
  function nextOpenWeekend(c) {
    let single = null;
    for (let d = parse(c.start); iso(d) < c.end; d = addDays(d, 1)) {
      if (d.getDay() !== 5) continue;
      const fri = iso(d), sat = iso(addDays(d, 1));
      if (c.sets.some((set) => set.has(fri) && set.has(sat))) return { day: fri, nights: 2 };
      if (!single && c.sets.some((set) => set.has(fri) || set.has(sat))) single = { day: c.sets.some((set) => set.has(fri)) ? fri : sat, nights: 1 };
    }
    return single;
  }

  function openDatePicker(target = "park", anchor) {
    const c = pickerFor(target, anchor);
    if (!c) return;
    closeDatePicker();
    dp.ctx = c; dp.start = null; dp.hover = null;
    dp.month = new Date(parse(c.checkin).getFullYear(), parse(c.checkin).getMonth(), 1);
    dp.counts = stayCounts(c);
    renderDatePicker();
    const pop = $("#datepop"), r = c.anchor.getBoundingClientRect();
    pop.hidden = false;
    const w = pop.getBoundingClientRect().width;
    pop.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left)) + "px";
    pop.style.top = Math.max(12, Math.min(r.bottom + 8, innerHeight - pop.getBoundingClientRect().height - 12)) + "px";
    c.btn.setAttribute("aria-expanded", "true");
  }
  function closeDatePicker() {
    $("#datepop").hidden = true;
    ["#date-btn", "#trip-btn"].forEach((b) => $(b).setAttribute("aria-expanded", "false"));
    dp.ctx?.btn?.setAttribute("aria-expanded", "false");
  }

  function dpMonth(first) {
    const c = dp.ctx;
    const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const lastIn = iso(addDays(parse(c.end), -1));
    // range to highlight: picking (start + hover) or the current stay
    let a, b;
    if (dp.start) { a = dp.start; b = dp.hover && dp.hover > dp.start ? dp.hover : null; }
    else { a = c.checkin; b = iso(addDays(parse(c.checkin), c.nights)); }
    const max = Math.max(1, ...dp.counts.values());
    const cells = [];
    for (let i = 0; i < first.getDay(); i++) cells.push("<span></span>");
    for (let d = 1; d <= daysIn; d++) {
      const day = new Date(first.getFullYear(), first.getMonth(), d), k = iso(day);
      const ok = k >= c.start && k <= lastIn;
      const n = dp.counts.get(k);
      const cls = ["dp-d", isWeekendNight(day) ? "we" : "", k === a ? "start" : "", b && k === b ? "end" : "",
        b && k > a && k < b ? "in" : "", n === 0 ? "none" : ""].join(" ");
      const heat = n ? `background-image:linear-gradient(color-mix(in srgb, var(--accent) ${Math.round(8 + 30 * n / max)}%, transparent),color-mix(in srgb, var(--accent) ${Math.round(8 + 30 * n / max)}%, transparent));` : "";
      const label = `${short(day)}${n != null ? `: ${n} site${n === 1 ? "" : "s"} free${c.where} for ${c.nights} night${c.nights > 1 ? "s" : ""}` : ""}`;
      cells.push(`<button class="${cls}" data-dp="${k}" ${ok ? "" : "disabled"} title="${label}" aria-label="${label}"
        style="${k === a || (b && k === b) ? "" : heat}">${d}<small>${n != null ? n : ""}</small></button>`);
    }
    return `<div class="dp-month"><h4>${first.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h4>
      <div class="dp-grid">${["S", "M", "T", "W", "T", "F", "S"].map((w) => `<span class="dp-w">${w}</span>`).join("")}${cells.join("")}</div></div>`;
  }

  function renderDatePicker() {
    const c = dp.ctx;
    const m1 = dp.month, m2 = new Date(m1.getFullYear(), m1.getMonth() + 1, 1);
    const minM = new Date(parse(c.start).getFullYear(), parse(c.start).getMonth(), 1);
    const lastIn = addDays(parse(c.end), -1);
    const maxM = new Date(lastIn.getFullYear(), lastIn.getMonth(), 1);
    const hint = dp.start ? `Check-in ${short(parse(dp.start))} · now pick check-out` : c.target === "trip" ? "Your stay: pick check-in, then check-out" : "Pick check-in, then check-out";
    $("#datepop").innerHTML = `
      <div class="dp-head">
        <button class="cal-nav" data-dpnav="-1" aria-label="Previous month" ${m1 > minM ? "" : "disabled"}>‹</button>
        <span class="hint">${hint}</span>
        <button class="cal-nav" data-dpnav="1" aria-label="Next month" ${(innerWidth <= 640 ? m1 : m2) < maxM ? "" : "disabled"}>›</button>
      </div>
      <div class="dp-months">${dpMonth(m1)}${dpMonth(m2)}</div>
      <div class="dp-foot">
        <span class="faint">Numbers = sites free${c.where} for ${c.nights} night${c.nights > 1 ? "s" : ""} from that day · up to 14 nights</span>
        <span style="display:flex;gap:6px">
          <button class="pill" data-dpq="weekend">Next open weekend</button>
          <button class="pill primary" data-dpq="done">Done</button>
        </span>
      </div>`;
  }

  function bindDatePicker() {
    const pop = $("#datepop");
    pop.addEventListener("click", (e) => {
      e.stopPropagation();
      const c = dp.ctx;
      const nav = e.target.closest("[data-dpnav]");
      if (nav && !nav.disabled) {
        dp.month = new Date(dp.month.getFullYear(), dp.month.getMonth() + Number(nav.dataset.dpnav), 1);
        return renderDatePicker();
      }
      const q = e.target.closest("[data-dpq]");
      if (q) {
        if (q.dataset.dpq === "done") { if (dp.start) c.apply(dp.start); return closeDatePicker(); }
        const w = nextOpenWeekend(c);
        closeDatePicker();
        return w ? c.apply(w.day, w.nights) : toast("No weekend openings in this window");
      }
      const b = e.target.closest("[data-dp]");
      if (!b || b.disabled) return;
      const k = b.dataset.dp;
      if (!dp.start || k <= dp.start) { dp.start = k; dp.hover = null; return renderDatePicker(); }
      const nights = Math.round((parse(k) - parse(dp.start)) / 864e5);
      if (nights > 14) return toast("Up to 14 nights");
      closeDatePicker();
      c.apply(dp.start, nights);
    });
    pop.addEventListener("mouseover", (e) => {
      const b = e.target.closest("[data-dp]");
      if (!dp.start || !b || b.dataset.dp === dp.hover) return;
      dp.hover = b.dataset.dp;
      const m = dp.month; renderDatePicker(); dp.month = m;
    });
  }
  function markHighlight() {
    document.querySelectorAll(".site-dot").forEach((d) => d.classList.toggle("hl", d.dataset.key === st.highlight));
    if (st.style === "aerial") import("./aerial.js").then((a) => a.highlight(st.highlight)).catch(() => {});
  }

  // ---------- actions ----------
  function setStyle(s) {
    st.style = s;
    document.querySelectorAll("#styles button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.style === s)));
    renderMap();
    writeHash();
  }

  function setDates(day, nights) {
    if (day) st.checkin = day;
    if (nights) st.nights = nights;
    hidePop();
    renderAll();
  }

  function toast(msg, ms = 3200) {
    const t = $("#toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
  }

  async function refresh() {
    const b = $("#refresh");
    b.disabled = true; $("#refresh-icon").innerHTML = `<span class="spin"></span>`;
    try {
      if (st.cg === ALL || st.cg === HOME) return await refreshAll();
      const id = st.cg.id;
      await api(`/api/refresh?cg=${encodeURIComponent(id)}`, { method: "POST" });
      st.cgs = await api("/api/campgrounds");
      if (st.cg.id !== id) return;  // switched away during the fetch
      const keep = { date: st.checkin, section: st.section };
      await selectCampground(st.cgs.find((c) => c.id === id), keep);
      toast("Live availability loaded");
    } catch (e) {
      toast(e.message, 4500);
    } finally {
      b.disabled = false; $("#refresh-icon").textContent = "↻";
    }
  }

  // The list was edited: reload it, then show the new campground, the current one, or the overview.
  async function campgroundsChanged(selectId, message) {
    st.cgs = await api("/api/campgrounds");
    fillCounts();
    watchBuilds();
    const next = st.cgs.find((c) => c.id === (selectId || st.cg?.id));
    if (next) { st.nights = st.trip.nights; await selectCampground(next, { date: st.trip.checkin }); }
    else await selectOverview();
    toast(message, 4500);
  }

  // Column order set in the Weekends table is the park order everywhere; saves go one at a time.
  let saving = Promise.resolve();
  function reorderParks(ids) {
    st.cgs.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    renderTabs();
    saving = saving.then(() => api("/api/campgrounds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: ids }) }))
      .catch(async (e) => {
        toast(`Couldn't save the new order: ${e.message}`, 5000);
        st.cgs = await api("/api/campgrounds");
        if (st.cg === ALL) await selectOverview();
      });
  }

  function applyThemeIcon() {
    const dark = document.documentElement.dataset.theme === "dark";
    $("#theme").innerHTML = `<span class="side-ico" aria-hidden="true">${dark ? "☀︎" : "☾"}</span><span class="side-name">${dark ? "Light mode" : "Dark mode"}</span>`;
    $("#theme").setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  }
  function setTheme(t, save) {
    document.documentElement.dataset.theme = t;
    if (save) localStorage.setItem("campbot-theme", t);
    applyThemeIcon();
    if (st.data && WHOLE_PARK.includes(st.style)) renderMap();
  }

  // Narrow screens: the sidebar slides in over the page.
  function menu(open) {
    document.body.classList.toggle("nav-open", open);
    $("#nav-backdrop").hidden = !open;
    $("#menu-open").setAttribute("aria-expanded", String(open));
    if (open) ($("#tabs .active") || $("#tabs .side-row"))?.focus();
    else if (document.activeElement?.closest("#sidebar") && matchMedia("(max-width: 900px)").matches) $("#menu-open").focus();
  }

  function bind() {
    bindDatePicker();
    $("#menu-open").addEventListener("click", () => menu(true));
    // The wordmark is the way home.
    document.querySelectorAll("[data-home-link]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      if (document.body.classList.contains("nav-open")) menu(false);
      scrollTo(0, 0);
      if (st.cg !== HOME) selectHome();
    }));
    $("#nav-backdrop").addEventListener("click", () => menu(false));
    // Going somewhere or opening a dialog closes the menu; Refresh and the theme leave it open.
    $("#sidebar").addEventListener("click", (e) => {
      const b = e.target.closest(".side-row");
      if (b && b.id !== "refresh" && b.id !== "theme" && document.body.classList.contains("nav-open")) menu(false);
    });
    $("#tabs").addEventListener("click", (e) => {
      if (e.target.closest("[data-add-park]")) return $("#manage-open").click();
      const b = e.target.closest("[data-cg]");
      if (!b || b.dataset.cg === st.cg.id) return;
      if (b.dataset.cg === "all") return selectOverview();
      st.nights = st.trip.nights;  // a park opened from the list starts from your stay
      selectCampground(st.cgs.find((c) => c.id === b.dataset.cg), { date: st.trip.checkin });
    });
    Overview.onReorder(reorderParks);
    $("#overview").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ov-cg]");
      if (!b) return Overview.click(e);
      if (b.dataset.ovN) st.nights = Number(b.dataset.ovN);
      scrollTo(0, 0);
      selectCampground(st.cgs.find((c) => c.id === b.dataset.ovCg), { date: b.dataset.ovDay || st.checkin });
    });
    // A weekend picked in the park's own table becomes the chosen stay, shown on the map above.
    $("#weekends").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ov-day]");
      if (!b) return Overview.click(e);
      setDates(b.dataset.ovDay, Number(b.dataset.ovN));
      scrollTo(0, 0);
    });
    $("#styles").addEventListener("click", (e) => { const b = e.target.closest("[data-style]"); if (b) setStyle(b.dataset.style); });
    $("#sections").addEventListener("click", (e) => {
      const b = e.target.closest("[data-sec]"); if (!b) return;
      if (WHOLE_PARK.includes(st.style)) { st.mapSection = b.dataset.sec; st.mapSectionAuto = false; }
      else if (b.dataset.sec !== "all") st.section = b.dataset.sec;
      hidePop(); renderMap(); writeHash();
    });
    const togglePicker = (target) => (e) => {
      e.stopPropagation();
      if (!$("#datepop").hidden && dp.ctx?.target === target) return closeDatePicker();
      openDatePicker(target);
    };
    $("#date-btn").addEventListener("click", togglePicker("park"));
    $("#trip-btn").addEventListener("click", togglePicker("trip"));
    $("#trip-nights").addEventListener("change", (e) => setTrip(null, Number(e.target.value)));
    $("#trip-short").addEventListener("click", () => menu(true));
    $("#use-trip").addEventListener("click", () => {
      const last = iso(addDays(parse(st.data.end), -1));
      if (st.trip.checkin < st.data.start || st.trip.checkin > last) return toast(`${st.cg.name} isn't searched that far ahead.`, 4500);
      setDates(st.trip.checkin, st.trip.nights);
    });
    $("#nights").addEventListener("change", (e) => setDates(null, Number(e.target.value)));
    $("#next-weekend").addEventListener("click", () => {
      if (!st.data) return;
      let d = parse(st.data.start); while (d.getDay() !== 5) d = addDays(d, 1);
      setDates(iso(d), 2);
    });
    $("#next-open").addEventListener("click", () => {
      if (!st.data) return;
      const w = nextWeekends(1)[0];
      if (!w) return toast("No weekend openings in this window");
      setDates(w.day, w.both ? 2 : 1);
    });
    $("#refresh").addEventListener("click", refresh);
    $("#manage-open").addEventListener("click", () => Manage.open({ list: () => st.cgs, changed: campgroundsChanged }));
    $("#alerts-open").addEventListener("click", (e) => { e.stopPropagation(); Alerts.open(); });
    Alerts.badge();
    $("#theme").addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true));
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      if (!localStorage.getItem("campbot-theme")) setTheme(e.matches ? "dark" : "light", false);
    });
    $("#stage").addEventListener("click", (e) => {
      const el = e.target.closest("[data-key]");
      if (!el) return;
      if (!e.clientX && !e.clientY) { const r = el.getBoundingClientRect(); return showPop(el.dataset.key, { clientX: r.right, clientY: r.top }); }
      showPop(el.dataset.key, e);
    });
    $("#stage").addEventListener("keydown", (e) => {
      const el = e.target.closest("[data-key]");
      if (el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); const r = el.getBoundingClientRect(); showPop(el.dataset.key, { clientX: r.right, clientY: r.top }); }
    });
    $("#open-list").addEventListener("click", (e) => {
      const c = e.target.closest("[data-key]"); if (!c) return;
      const s = st.sites.find((x) => x.key === c.dataset.key);
      if (s && String(s.facility_id) !== String(st.section) && st.style === "official") { st.section = String(s.facility_id); renderMap(); }
      st.highlight = c.dataset.key;
      $("#stage").scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => {
        markHighlight();
        const dot = document.querySelector(`#stage [data-key="${CSS.escape(c.dataset.key)}"]`);
        const r = (dot || c).getBoundingClientRect();
        showPop(c.dataset.key, { clientX: r.right, clientY: r.top });
      }, 400);
    });
    matchCardHeights();
    $("#stats").addEventListener("click", (e) => { const w = e.target.closest("[data-day]"); if (w) setDates(w.dataset.day, 2); });
    $("#stats").addEventListener("click", (e) => {
      const svg = e.target.closest("#spark"); if (!svg) return;
      const r = svg.getBoundingClientRect(), days = windowDays();
      const i = Math.round(((e.clientX - r.left) / r.width) * (days.length - 1));
      if (days[i] && days[i] < st.data.end) setDates(days[i]);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!$("#datepop").hidden) closeDatePicker();
      else if (document.body.classList.contains("nav-open")) menu(false);
      else if (!$("#book-modal").hidden) closeBooking(); else hidePop();
    });
    $("#book-modal").addEventListener("click", (e) => { if (e.target.id === "book-modal") closeBooking(); });
    document.addEventListener("click", (e) => {
      if (!$("#pop").hidden && !e.target.closest("#pop, [data-key], .leaflet-interactive, #book-modal")) hidePop();
      if (!$("#datepop").hidden && !e.target.closest("#datepop, #date-btn, #trip-btn")) closeDatePicker();
    });
  }

  init().catch((e) => {
    document.querySelector("#hero-title").textContent = "Couldn't start";
    document.querySelector("#hero-sub").textContent = e.message;
  });
})();
