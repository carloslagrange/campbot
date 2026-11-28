/* Set where a section's campsites really are: click a site on the official map, then the same spot on the
   satellite photo. Two sites are enough; four spread-out ones also correct a stretched drawing. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = 35, KY = 110950;
  let root = null, box = null, map = null, dots = null, opts = null, sites = [], pairs = [], picked = null, busy = false, opener = null;
  const $ = (s) => box.querySelector(s);
  const centre = (s) => [s.x + ICON / 2, s.y + ICON / 2];

  function solve3(rows, values) {
    const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows.reduce((t, r) => t + r[i] * r[j], 0)).concat(rows.reduce((t, r, k) => t + r[i] * values[k], 0)));
    for (let i = 0; i < 3; i++) {
      let p = i;
      for (let k = i + 1; k < 3; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k;
      [m[i], m[p]] = [m[p], m[i]];
      if (Math.abs(m[i][i]) < 1e-9) return null;
      for (let k = 0; k < 3; k++) if (k !== i) { const f = m[k][i] / m[i][i]; m[k] = m[k].map((v, j) => v - f * m[i][j]); }
    }
    return m.map((r, i) => r[3] / r[i]);
  }

  // Are the chosen pixels spread in two directions (not all along one row)?
  function spread(px) {
    const mx = px.reduce((t, p) => t + p[0], 0) / px.length, my = px.reduce((t, p) => t + p[1], 0) / px.length;
    let a = 0, b = 0, c = 0;
    px.forEach(([x, y]) => { a += (x - mx) ** 2; b += (x - mx) * (y - my); c += (y - my) ** 2; });
    const mid = (a + c) / 2, gap = Math.hypot((a - c) / 2, b);
    return (mid - gap) / (mid + gap || 1) > 0.04;
  }

  /* Matrix taking drawing pixels to [lat, lon]; null until the clicks are enough. */
  function fit() {
    if (pairs.length < 2) return null;
    const lat0 = pairs[0].at.lat, lon0 = pairs[0].at.lng, kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
    const P = pairs.map((p) => centre(p.site)), E = pairs.map((p) => (p.at.lng - lon0) * kx), N = pairs.map((p) => (p.at.lat - lat0) * KY);
    if (pairs.length >= 4 && spread(P)) {
      const rows = P.map(([x, y]) => [x, y, 1]), e = solve3(rows, E), n = solve3(rows, N);
      if (e && n) return [[n[0] / KY, n[1] / KY, lat0 + n[2] / KY], [e[0] / kx, e[1] / kx, lon0 + e[2] / kx]];
    }
    // Move, turn and resize only (v points up the drawing).
    const mean = (v) => v.reduce((t, x) => t + x, 0) / v.length;
    const u = P.map((p) => p[0]), v = P.map((p) => -p[1]), mu = mean(u), mv = mean(v), me = mean(E), mn = mean(N);
    let top = 0, side = 0, size = 0;
    u.forEach((_, i) => {
      const du = u[i] - mu, dv = v[i] - mv, de = E[i] - me, dn = N[i] - mn;
      top += du * de + dv * dn; side += du * dn - dv * de; size += du * du + dv * dv;
    });
    if (size < 400) return null;  // the two sites are practically on top of each other
    const a = top / size, b = side / size, tx = me - a * mu + b * mv, ty = mn - b * mu - a * mv;
    return [[b / KY, -a / KY, lat0 + ty / KY], [a / kx, b / kx, lon0 + tx / kx]];
  }

  const apply = (G, s) => { const [x, y] = centre(s); return G.map((r) => r[0] * x + r[1] * y + r[2]); };

  function draw() {
    const G = fit();
    dots.clearLayers();
    sites.forEach((s) => {
      const at = G ? apply(G, s) : s.lat != null ? [s.lat, s.lon] : null;
      if (!at) return;
      L.marker(at, { interactive: false, keyboard: false, icon: L.divIcon({ className: "", iconSize: null, html: `<span class="al-dot${G ? "" : " old"}">${esc(s.number.replace("#", ""))}</span>` }) }).addTo(dots);
    });
    pairs.forEach((p) => L.circleMarker(p.at, { radius: 6, color: "#fff", weight: 2, fillColor: "#e4572e", fillOpacity: 1, interactive: false }).addTo(dots));
    box.querySelectorAll(".al-site").forEach((b) => {
      const key = b.dataset.key;
      b.classList.toggle("picked", picked?.key === key);
      b.classList.toggle("done", pairs.some((p) => p.site.key === key));
    });
    $("#al-step").textContent = picked ? `Now click where site ${picked.number} is on the satellite photo.`
      : pairs.length === 0 ? "Click a site on the official map. Sites near one end work best."
      : pairs.length === 1 ? "Now pick a second site, far from the first."
      : pairs.length < 4 ? "Preview shown. Save, or add more sites to improve it (four spread-out sites correct stretching)."
      : "Preview shown. Save when the sites look right.";
    $("#al-undo").disabled = !pairs.length;
    $("#al-save").disabled = !G || busy;
  }

  async function save() {
    busy = true; $("#al-error").hidden = true; draw();
    try {
      const r = await fetch(`/api/align?cg=${encodeURIComponent(opts.cgId)}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ facility_id: opts.facility.facility_id, geo: fit() }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.statusText);
      close(); opts.saved();
    } catch (e) { $("#al-error").textContent = e.message; $("#al-error").hidden = false; }
    finally { busy = false; if (!root.hidden) draw(); }
  }

  function close() { root.hidden = true; map?.remove(); map = null; opener?.focus(); }

  /* o: {cgId, facility, sites, near: [lat, lon], saved()} */
  function open(o) {
    opts = o; pairs = []; picked = null; opener = document.activeElement;
    sites = o.sites.filter((s) => String(s.facility_id) === String(o.facility.facility_id) && s.x != null);
    root = document.getElementById("align"); box = root.querySelector(".modal");
    box.innerHTML = `
      <div class="bm-top"><div><div class="eyebrow">Adjust positions</div><h3 class="mg-title" id="al-title">${esc(o.facility.section_label)}</h3></div>
        <button type="button" class="pill icon-pill" id="al-close" aria-label="Close">✕</button></div>
      <p class="al-step" id="al-step" aria-live="polite"></p>
      <div class="al-panes"><div class="al-drawing"><div class="al-sheet"><img alt="Official site map" src="/mapimg/${esc(o.facility.map_image)}"></div></div><div class="al-map" id="al-map"></div></div>
      <p class="mg-error" id="al-error" role="alert" hidden></p>
      <div class="al-actions"><button type="button" class="pill" id="al-undo">Undo last</button><button type="button" class="pill primary" id="al-save">Save and rebuild</button></div>`;
    const img = box.querySelector(".al-sheet img");
    img.addEventListener("load", () => {
      sites.forEach((s) => {
        const [x, y] = centre(s), b = document.createElement("button");
        b.type = "button"; b.className = "al-site"; b.dataset.key = s.key; b.textContent = s.number.replace("#", "");
        b.style.left = `${(x / img.naturalWidth) * 100}%`; b.style.top = `${(y / img.naturalHeight) * 100}%`;
        b.addEventListener("click", () => { picked = s; draw(); });
        img.parentElement.appendChild(b);
      });
      draw();
    });
    root.hidden = false;
    map = L.map("al-map", { zoomControl: true }).setView(o.near, 17);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 20, maxNativeZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" }).addTo(map);
    dots = L.layerGroup().addTo(map);
    map.on("click", (e) => {
      if (!picked) return;
      pairs = pairs.filter((p) => p.site.key !== picked.key).concat({ site: picked, at: e.latlng });
      picked = null; draw();
    });
    $("#al-close").addEventListener("click", close);
    $("#al-undo").addEventListener("click", () => { pairs.pop(); picked = null; draw(); });
    $("#al-save").addEventListener("click", save);
    if (!root.dataset.bound) {
      root.dataset.bound = "1";
      root.addEventListener("click", (e) => e.stopPropagation());
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.hidden) close(); });
    }
    setTimeout(() => map?.invalidateSize(), 50);
    draw();
    $("#al-close").focus();
  }

  window.Align = { open };
})();
