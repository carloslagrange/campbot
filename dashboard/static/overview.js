/* All-parks view: one row per weekend, one column per campground. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const md = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const shortName = (n) => n.replace(/ SP Beach Cottages$/, " Cottages");
  const PAGE = 8;
  const state = { shown: PAGE, openOnly: false };
  let parks = [], root = null, run = 0;

  // Counts for the Fri + Sat nights starting `fri`; null if that Friday is outside the park's data.
  function weekend(p, fri) {
    if (!p.data || fri < p.data.start || fri >= p.data.end) return null;
    const sat = iso(addDays(parse(fri), 1)), satKnown = sat < p.data.end;
    const both = satKnown ? p.sites.filter((s) => s.set.has(fri) && s.set.has(sat)) : [];
    return {
      fri, sat, satKnown, both: both.length,
      friN: p.sites.filter((s) => s.set.has(fri)).length,
      satN: satKnown ? p.sites.filter((s) => s.set.has(sat)).length : 0,
      premium: p.cg.premium ? both.filter((s) => s.premium).length : 0,
    };
  }

  // Every upcoming Friday covered by at least one park.
  function fridays() {
    const today = iso(new Date());
    const end = parks.reduce((m, p) => (p.data && p.data.end > m ? p.data.end : m), "");
    const out = [];
    let d = parse(today);
    while (d.getDay() !== 5) d = addDays(d, 1);
    for (; iso(d) < end; d = addDays(d, 7)) if (parks.some((p) => weekend(p, iso(d)))) out.push(iso(d));
    return out;
  }
  const hasOpening = (fri) => parks.some((p) => { const w = weekend(p, fri); return w && (w.friN || w.satN); });

  function cell(p, fri) {
    const w = weekend(p, fri);
    if (!w) return `<td><div class="ov-cell out">${p.data ? "Not in search window" : "No data"}</div></td>`;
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

  function render() {
    const all = fridays();
    const list = state.openOnly ? all.filter(hasOpening) : all;
    const rows = list.slice(0, state.shown);
    root.innerHTML = `
      <div class="card-head"><div><div class="eyebrow">Weekends at a glance</div><h2>Where can we go?</h2></div>
        <button class="pill" data-ov="filter" aria-pressed="${state.openOnly}">Only weekends with openings</button></div>
      ${rows.length ? `<div class="ov-scroll"><table class="ov">
        <thead><tr><th scope="col"><span class="eyebrow">Weekend</span></th>${parks.map((p) => `<th scope="col">
          <button class="ov-park" data-ov-cg="${esc(p.cg.id)}">${esc(shortName(p.cg.name))}</button>
          <span class="ov-sub">${p.data ? `through ${md(addDays(parse(p.data.end), -1))}` : esc(p.error)}</span></th>`).join("")}</tr></thead>
        <tbody>${rows.map((fri) => `<tr><th scope="row"><span>${md(parse(fri))} – ${md(addDays(parse(fri), 1))}</span></th>${parks.map((p) => cell(p, fri)).join("")}</tr>`).join("")}</tbody>
      </table></div>` : `<p class="faint">No ${state.openOnly ? "weekends with openings" : "upcoming weekends"} in the data. Press Refresh to fetch live availability.</p>`}
      <div class="ov-foot">
        <span class="faint">Large number = sites free both Friday and Saturday · ★ = premium among them · weather is Saturday's forecast, surf is a Saturday-morning estimate</span>
        ${list.length > rows.length ? `<button class="pill" data-ov="more">Show more weekends (${list.length - rows.length})</button>` : ""}
      </div>`;
    fillWeather(rows);
  }

  // Forecasts arrive after the table; weekends beyond the forecast range stay blank.
  async function fillWeather(rows) {
    const mine = ++run;
    await Promise.all(parks.map(async (p) => {
      const days = rows.map((fri) => iso(addDays(parse(fri), 1)));
      const out = await Wx.outlook(p.cg, days);
      if (mine !== run) return;
      rows.forEach((fri, i) => {
        const el = root.querySelector(`[data-wx="${CSS.escape(`${p.cg.id}|${fri}`)}"]`), o = out[i];
        if (!el) return;
        el.textContent = [o.weather, o.surf].filter(Boolean).join(" · ");
        el.title = o.title;
      });
    }));
  }

  // `load(cg)` resolves to the park's availability entry.
  async function show(el, cgs, load) {
    root = el;
    const mine = ++run;
    el.innerHTML = `<p class="skeleton"><span class="spin"></span> Loading all parks…</p>`;
    const loaded = await Promise.all(cgs.map(async (cg) => {
      try {
        const data = await load(cg);
        return { cg, data, sites: data.sites.map((s) => ({ premium: s.premium, set: new Set(s.dates) })) };
      } catch (e) {
        return { cg, data: null, sites: [], error: e.message };
      }
    }));
    if (mine !== run) return null;
    parks = loaded;
    render();
    return parks;
  }

  function click(e) {
    const b = e.target.closest("[data-ov]");
    if (!b) return;
    if (b.dataset.ov === "more") state.shown += PAGE;
    if (b.dataset.ov === "filter") { state.openOnly = !state.openOnly; state.shown = PAGE; }
    render();
  }

  window.Overview = { show, click, cancel: () => { run++; } };
})();
