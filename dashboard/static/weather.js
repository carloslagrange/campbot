/* Weather and surf (with water temperature and tides) for the selected campground and dates.
   Sources (all free, no keys): Open-Meteo forecast / archive / marine, NOAA CO-OPS tides,
   NDBC/CDIP wave buoys (relayed by the local server because NDBC sends no CORS headers). */
(function () {
  const TZ = "America/Los_Angeles";
  const cache = new Map();
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Outside answers are also kept in the browser between page loads: Open-Meteo's free tier limits requests
  // per minute and per hour, and reloading the dashboard (every park at once) used to ask for everything again.
  const STORE = "wx:";
  function stored(url, ttlMs) {
    try {
      const hit = JSON.parse(localStorage.getItem(STORE + url));
      return hit && Date.now() - hit.t < ttlMs ? hit : null;
    } catch { return null; }
  }
  function store(url, t, j) {
    const put = () => localStorage.setItem(STORE + url, JSON.stringify({ t, j }));
    try { put(); } catch {
      try {  // full: drop expired and older entries, then try once more
        Object.keys(localStorage).filter((k) => k.startsWith(STORE)).forEach((k) => localStorage.removeItem(k));
        put();
      } catch { /* too large to keep; the in-page cache still has it */ }
    }
  }

  async function getJSON(url, ttlMs = 15 * 60 * 1000) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.t < ttlMs) return hit.p;
    const outside = /^https:/.test(url), kept = outside && stored(url, ttlMs);
    if (kept) {
      const p = Promise.resolve(kept.j);
      cache.set(url, { t: kept.t, p });
      return p;
    }
    const t = Date.now();
    const p = fetch(url).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) {
        throw new Error(r.status === 429 ? "The weather service is busy (too many requests). Try again in a few minutes."
          : (j && (j.reason || j.error)) || r.statusText);
      }
      if (outside) store(url, t, j);
      return j;
    });
    cache.set(url, { t, p });
    p.catch(() => cache.delete(url));
    return p;
  }

  // ---------- helpers ----------
  const WMO = {
    0: ["Clear", "☀️"], 1: ["Mostly clear", "🌤"], 2: ["Partly cloudy", "⛅️"], 3: ["Overcast", "☁️"],
    45: ["Fog", "🌫"], 48: ["Fog", "🌫"], 51: ["Light drizzle", "🌦"], 53: ["Drizzle", "🌦"], 55: ["Drizzle", "🌧"],
    61: ["Light rain", "🌦"], 63: ["Rain", "🌧"], 65: ["Heavy rain", "🌧"], 66: ["Freezing rain", "🌧"], 67: ["Freezing rain", "🌧"],
    71: ["Snow", "🌨"], 73: ["Snow", "🌨"], 75: ["Snow", "🌨"], 80: ["Showers", "🌦"], 81: ["Showers", "🌧"], 82: ["Heavy showers", "⛈"],
    95: ["Thunderstorm", "⛈"], 96: ["Thunderstorm", "⛈"], 99: ["Thunderstorm", "⛈"],
  };
  const wmo = (c) => WMO[c] || ["—", "·"];
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const compass = (deg) => (deg == null ? "—" : COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]);
  const angDiff = (a, b) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const dayName = (d) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time12 = (s) => new Date(s).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const round = (v, p = 0) => (v == null || isNaN(v) ? null : Math.round(v * 10 ** p) / 10 ** p);

  function seaPoint(cg) {
    // Nudge ~2 km offshore (toward beach_facing) so the marine model has an ocean grid cell.
    const f = ((cg.beach_facing ?? 240) * Math.PI) / 180, km = 2;
    return {
      lat: cg.lat + (km / 111) * Math.cos(f),
      lon: cg.lon + (km / (111 * Math.cos((cg.lat * Math.PI) / 180))) * Math.sin(f),
    };
  }

  // ---------- data ----------
  const forecastURL = (cg) =>
    `https://api.open-meteo.com/v1/forecast?latitude=${cg.lat}&longitude=${cg.lon}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&hourly=wind_speed_10m,wind_direction_10m` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=${encodeURIComponent(TZ)}&forecast_days=16`;

  const marineURL = (cg) => {
    const p = seaPoint(cg);
    return `https://marine-api.open-meteo.com/v1/marine?latitude=${p.lat.toFixed(4)}&longitude=${p.lon.toFixed(4)}` +
      `&current=wave_height,sea_surface_temperature,swell_wave_height,swell_wave_period,swell_wave_direction` +
      `&hourly=wave_height,swell_wave_height,swell_wave_period,swell_wave_direction,wind_wave_height` +
      `&length_unit=imperial&temperature_unit=fahrenheit&timezone=${encodeURIComponent(TZ)}&forecast_days=10`;
  };

  function archiveURL(cg) {
    const y = new Date().getFullYear();
    return `https://archive-api.open-meteo.com/v1/archive?latitude=${cg.lat}&longitude=${cg.lon}` +
      `&start_date=${y - 10}-01-01&end_date=${y - 1}-12-31` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum` +
      `&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=${encodeURIComponent(TZ)}`;
  }

  const tideURL = (station, from, days) => {
    const ymd = (d) => iso(d).replaceAll("-", "");
    return `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&application=campbot` +
      `&station=${encodeURIComponent(station)}&begin_date=${ymd(from)}&end_date=${ymd(addDays(from, days))}` +
      `&datum=MLLW&interval=hilo&units=english&time_zone=lst_ldt&format=json`;
  };

  // Typical weather for the stay's calendar days (±3 days) across the last 10 years.
  function climatology(arch, nights) {
    const want = new Set();
    nights.forEach((d) => { for (let k = -3; k <= 3; k++) { const x = addDays(d, k); want.add(`${x.getMonth()}-${x.getDate()}`); } });
    const hi = [], lo = [], rain = [];
    arch.daily.time.forEach((t, i) => {
      const d = parse(t);
      if (!want.has(`${d.getMonth()}-${d.getDate()}`)) return;
      if (arch.daily.temperature_2m_max[i] != null) hi.push(arch.daily.temperature_2m_max[i]);
      if (arch.daily.temperature_2m_min[i] != null) lo.push(arch.daily.temperature_2m_min[i]);
      if (arch.daily.precipitation_sum[i] != null) rain.push(arch.daily.precipitation_sum[i]);
    });
    return {
      hi: round(avg(hi)), lo: round(avg(lo)),
      rainyPct: rain.length ? Math.round((100 * rain.filter((r) => r >= 0.04).length) / rain.length) : null,
      warmest: hi.length ? round(Math.max(...hi)) : null, coldest: lo.length ? round(Math.min(...lo)) : null,
      samples: hi.length,
    };
  }

  // ---------- surf model ----------
  // A transparent heuristic, not a human surf report: breaking face height from swell size and
  // period, cut by how squarely the swell hits this beach, then scored with the morning wind.
  function surfEstimate(sw, wind, facing) {
    if (sw.h == null) return null;
    const hitAngle = sw.dir == null ? 30 : angDiff(sw.dir, facing);
    const exposure = hitAngle >= 100 ? 0.15 : Math.max(0.15, Math.cos((Math.min(hitAngle, 90) * Math.PI) / 180));
    const per = sw.per ?? 10;
    const perFactor = per < 8 ? 0.75 : per < 11 ? 1.0 : per < 14 ? 1.3 : 1.5;
    const face = sw.h * perFactor * Math.sqrt(exposure) + (sw.windWave ?? 0) * 0.3;
    const lo = Math.max(0, Math.floor(face * 0.8)), hi = Math.max(lo + 1, Math.round(face * 1.2));

    let windClass = "—", rel = null;
    if (wind && wind.speed != null) {
      rel = wind.dir == null ? 90 : angDiff(wind.dir, (facing + 180) % 360);  // 0 = blowing straight offshore
      windClass = wind.speed < 5 ? "Glassy" : rel <= 50 ? "Offshore" : rel >= 130 ? "Onshore" : "Cross-shore";
    }
    let score = face < 1 ? 0 : face < 2 ? 1 : face < 3 ? 2 : face < 5 ? 3 : 4;
    if (per >= 13 && face >= 1) score += 1;
    if (wind && wind.speed != null) {
      if (windClass === "Glassy" || (windClass === "Offshore" && wind.speed < 15)) score += 1;
      if (windClass === "Onshore" && wind.speed > 10) score -= 2;
      if (windClass === "Cross-shore" && wind.speed > 12) score -= 1;
    }
    score = Math.max(0, Math.min(5, score));
    const label = ["Flat", "Poor", "Poor to fair", "Fair", "Good", "Epic"][score];
    return { face, range: face < 0.8 ? "Flat" : `${lo}–${hi} ft`, score, label, windClass };
  }

  function morning(hourly, dayISO, keys) {
    // Average 6am–11am values for one day.
    const out = {};
    keys.forEach((k) => (out[k] = []));
    hourly.time.forEach((t, i) => {
      if (!t.startsWith(dayISO)) return;
      const h = Number(t.slice(11, 13));
      if (h < 6 || h > 11) return;
      keys.forEach((k) => hourly[k][i] != null && out[k].push(hourly[k][i]));
    });
    const r = {};
    keys.forEach((k) => {
      if (k.includes("direction")) {  // circular mean
        const v = out[k];
        if (!v.length) return (r[k] = null);
        const s = avg(v.map((d) => Math.sin((d * Math.PI) / 180))), c = avg(v.map((d) => Math.cos((d * Math.PI) / 180)));
        r[k] = ((Math.atan2(s, c) * 180) / Math.PI + 360) % 360;
      } else r[k] = avg(out[k]);
    });
    return r;
  }

  const stars = (n) => `<span aria-label="${n} of 5" style="letter-spacing:1px">${"●".repeat(n)}<span class="faint">${"●".repeat(5 - n)}</span></span>`;

  // Tide highs and lows for today and the days of the stay (predictions exist for any date).
  async function surfTides(cg, checkin, nights) {
    if (!cg.tide_station) return "";
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const stay = Array.from({ length: nights }, (_, i) => iso(addDays(parse(checkin), i)));
    const all = [...new Set([iso(today), ...stay])], days = all.slice(0, 7);
    const title = `<div class="section-gap eyebrow">Tides · feet</div>`;
    try {
      const got = await Promise.all([getJSON(tideURL(cg.tide_station, today, 0), 6 * 3600e3),
        getJSON(tideURL(cg.tide_station, parse(checkin), nights - 1), 6 * 3600e3)]);
      const byDay = {};
      got.forEach((r, n) => (r.predictions || []).forEach((p) => {
        const day = p.t.slice(0, 10);
        if (n === 1 && day === iso(today)) return;  // today came from the first request
        (byDay[day] ||= []).push(p);
      }));
      const clock = (t) => time12(t.replace(" ", "T")).replace(/\s?([AP])M$/i, (_, m) => m.toLowerCase());
      const rows = days.filter((d) => byDay[d]).map((d) => `<div class="tide-day"><span>${d === iso(today) ? "Today" : dayName(parse(d))}</span>
        <div class="tide-list">${byDay[d].map((p) => `<span class="tide"><b>${p.type === "H" ? "High" : "Low"}</b> ${clock(p.t)} · ${Number(p.v).toFixed(1)}</span>`).join("")}</div></div>`).join("");
      if (!rows) throw new Error("no predictions");
      return title + rows + (all.length > days.length ? `<p class="faint" style="margin:8px 0 0;font-size:12px">Showing the first ${days.length} days.</p>` : "");
    } catch (e) {
      return title + `<p class="faint">Tides unavailable.</p>`;
    }
  }

  // ---------- renderers ----------
  async function renderWeather(cg, checkin, nights, el) {
    if (cg.lat == null) { el.innerHTML = `<div class="eyebrow">Weather</div><p class="faint">No location yet. Press Refresh.</p>`; return; }
    el.innerHTML = `<div class="card-head"><div><div class="eyebrow">Weather</div><h2>Conditions</h2></div></div><p class="skeleton"><span class="spin"></span> Loading weather…</p>`;
    const stay = Array.from({ length: nights }, (_, i) => addDays(parse(checkin), i));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const inForecast = (stay[stay.length - 1] - today) / 864e5 <= 15;

    const [fc] = await Promise.allSettled([getJSON(forecastURL(cg))]);
    let html = `<div class="card-head"><div><div class="eyebrow">Weather · right now</div><h2>Conditions</h2></div></div>`;

    if (fc.status === "fulfilled") {
      const c = fc.value.current, d = fc.value.daily;
      const [txt, ico] = wmo(c.weather_code);
      html += `
        <div class="wx-now"><span class="wx-icon" aria-hidden="true">${ico}</span>
          <div><div class="temp">${Math.round(c.temperature_2m)}°</div>
          <div class="muted">${esc(txt)} · feels ${Math.round(c.apparent_temperature)}°</div></div></div>
        <div class="wx-grid">
          <div class="wx-cell"><div class="eyebrow">Wind</div><div class="v">${Math.round(c.wind_speed_10m)} mph ${compass(c.wind_direction_10m)}</div></div>
          <div class="wx-cell"><div class="eyebrow">Gusts</div><div class="v">${Math.round(c.wind_gusts_10m)} mph</div></div>
          <div class="wx-cell"><div class="eyebrow">Humidity</div><div class="v">${Math.round(c.relative_humidity_2m)}%</div></div>
          <div class="wx-cell"><div class="eyebrow">Sunrise</div><div class="v">${time12(d.sunrise[0])}</div></div>
          <div class="wx-cell"><div class="eyebrow">Sunset</div><div class="v">${time12(d.sunset[0])}</div></div>
          <div class="wx-cell"><div class="eyebrow">UV max</div><div class="v">${round(d.uv_index_max[0]) ?? "—"}</div></div>
        </div>`;

      html += `<div class="section-gap eyebrow">${inForecast ? "Forecast for your stay" : "Typical for your dates · last 10 years"}</div>`;
      if (inForecast) {
        const all = d.temperature_2m_max.concat(d.temperature_2m_min);
        const mn = Math.min(...all), mx = Math.max(...all);
        html += `<div class="days">` + stay.map((day) => {
          const i = d.time.indexOf(iso(day));
          if (i < 0) return "";
          const [t, ic] = wmo(d.weather_code[i]);
          const l = ((d.temperature_2m_min[i] - mn) / (mx - mn || 1)) * 100, r = ((d.temperature_2m_max[i] - mn) / (mx - mn || 1)) * 100;
          return `<div class="day" title="${esc(t)}"><span>${dayName(day)}</span><span aria-hidden="true">${ic}</span>
            <span class="range"><span style="left:${l}%;right:${100 - r}%"></span></span>
            <span class="mono">${Math.round(d.temperature_2m_min[i])}° / ${Math.round(d.temperature_2m_max[i])}° · ${d.precipitation_probability_max[i] ?? 0}%☂</span></div>`;
        }).join("") + `</div>`;
      } else {
        html += `<div id="wx-clim" class="skeleton"><span class="spin"></span> Averaging 10 years…</div>`;
      }
    } else {
      html += `<p class="faint">Weather unavailable: ${esc(fc.reason.message)}</p>`;
    }

    el.innerHTML = html;

    if (fc.status === "fulfilled" && !inForecast) {
      try {
        const k = climatology(await getJSON(archiveURL(cg), 30 * 24 * 3600e3), stay);
        const box = el.querySelector("#wx-clim");
        if (box) box.outerHTML = `
          <div class="wx-grid">
            <div class="wx-cell"><div class="eyebrow">Avg high</div><div class="v">${k.hi}°</div></div>
            <div class="wx-cell"><div class="eyebrow">Avg low</div><div class="v">${k.lo}°</div></div>
            <div class="wx-cell"><div class="eyebrow">Rainy days</div><div class="v">${k.rainyPct}%</div></div>
          </div>
          <p class="faint" style="margin:8px 0 0;font-size:12.5px">Range seen: ${k.coldest}° to ${k.warmest}° across ${k.samples} days. Forecast appears 16 days out.</p>`;
      } catch (e) {
        const box = el.querySelector("#wx-clim");
        if (box) box.textContent = "Historical weather unavailable.";
      }
    }
  }

  async function renderSurf(cg, checkin, nights, el) {
    el.hidden = cg.coastal === false;
    el.surfRequest = null;  // drop any report still loading for another park
    if (el.hidden) { el.innerHTML = ""; return; }
    if (cg.lat == null) { el.innerHTML = `<div class="eyebrow">Surf</div><p class="faint">No location yet.</p>`; return; }
    el.innerHTML = `<div class="card-head"><div><div class="eyebrow">Surf</div><h2>Report</h2></div></div><p class="skeleton"><span class="spin"></span> Reading the buoy…</p>`;
    const facing = cg.beach_facing ?? 240;
    const request = (el.surfRequest = {});  // a newer park or date choice wins
    const [mar, fc, by, tide] = await Promise.allSettled([
      getJSON(marineURL(cg)), getJSON(forecastURL(cg)),
      cg.surf_buoy ? getJSON(`/api/buoy?station=${encodeURIComponent(cg.surf_buoy)}`, 10 * 60e3) : Promise.reject(new Error("no buoy")),
      surfTides(cg, checkin, nights),
    ]);
    if (el.surfRequest !== request) return;
    let html = `<div class="card-head"><div><div class="eyebrow">Surf · faces ${compass(facing)}</div><h2>Report</h2></div></div>`;

    // Water temperature: the buoy's reading, or the ocean model when the buoy has none.
    const measured = by.status === "fulfilled" ? by.value.water_f : null;
    const modelled = mar.status === "fulfilled" ? mar.value.current?.sea_surface_temperature : null;
    const water = measured ?? (modelled != null ? Math.round(modelled) : null);
    const waterBlock = water == null ? "" : `<div class="wx-water"><div class="eyebrow">Water</div><div class="temp">${water}°</div>
      <div class="faint">${measured != null ? "at the buoy" : "model estimate"}</div></div>`;

    // Observed (buoy)
    if (by.status === "fulfilled") {
      const b = by.value;
      const ageMin = Math.round((Date.now() - new Date(b.time)) / 60000);
      const hit = b.direction_deg == null ? null : angDiff(b.direction_deg, facing);
      const tr = b.trend.slice().reverse();
      const mx = Math.max(...tr.map((t) => t.wave_ft), 1), mn = Math.min(...tr.map((t) => t.wave_ft), 0);
      const pts = tr.map((t, i) => `${(i / Math.max(1, tr.length - 1)) * 100},${28 - ((t.wave_ft - mn) / (mx - mn || 1)) * 24}`).join(" ");
      html += `
        <div class="wx-now"><div><div class="temp">${b.wave_ft}<small style="font-size:18px" class="faint"> ft</small></div>
          <div class="muted">${b.period_s ?? "—"} s from ${compass(b.direction_deg)}${hit != null && hit > 95 ? " · mostly blocked here" : ""}</div></div>${waterBlock}</div>
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" class="spark" style="height:36px" aria-label="Wave height, last readings">
          <polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>
        <p class="faint" style="margin:4px 0 0;font-size:12px">Buoy ${esc(b.station)} · ${ageMin} min ago · significant wave height</p>`;
    } else {
      html += `<p class="faint">Buoy unavailable: ${esc(by.reason.message)}</p>` + (waterBlock ? `<div class="wx-now">${waterBlock}</div>` : "");
    }

    // Forecast (model): stay days if within range, else the next 7 days
    if (mar.status === "fulfilled") {
      const h = mar.value.hourly;
      const fcHourly = fc.status === "fulfilled" ? fc.value.hourly : null;
      const days = [...new Set(h.time.map((t) => t.slice(0, 10)))];
      const stay = Array.from({ length: nights }, (_, i) => iso(addDays(parse(checkin), i)));
      const showStay = stay.every((s) => days.includes(s));
      const today = days[0];
      const list = showStay ? (stay.includes(today) ? stay : [today, ...stay]) : days.slice(0, 7);
      html += `<div class="section-gap eyebrow">${showStay ? "Forecast for your stay · mornings" : "Next 7 days · mornings"}</div><div class="days">`;
      html += list.map((day) => {
        const m = morning(h, day, ["swell_wave_height", "swell_wave_period", "swell_wave_direction", "wind_wave_height"]);
        const w = fcHourly ? morning(fcHourly, day, ["wind_speed_10m", "wind_direction_10m"]) : {};
        const est = surfEstimate({ h: m.swell_wave_height, per: m.swell_wave_period, dir: m.swell_wave_direction, windWave: m.wind_wave_height },
          w.wind_speed_10m != null ? { speed: w.wind_speed_10m, dir: w.wind_direction_10m } : null, facing);
        if (!est) return "";
        return `<div class="day" style="grid-template-columns:74px 1fr auto" title="Swell ${round(m.swell_wave_height, 1)} ft @ ${round(m.swell_wave_period)} s ${compass(m.swell_wave_direction)}; wind ${round(w.wind_speed_10m) ?? "—"} mph ${compass(w.wind_direction_10m)}">
          <span>${day === today ? "Today" : dayName(parse(day))}</span>
          <span><b style="font-weight:500">${est.range}</b> <span class="faint">· ${esc(est.label)} · ${esc(est.windClass)}</span></span>
          <span>${stars(est.score)}</span></div>`;
      }).join("") + `</div>`;
      if (!showStay) html += `<p class="faint" style="margin:8px 0 0;font-size:12px">Your dates are beyond the 10-day surf forecast.</p>`;
      html += `<p class="faint" style="margin:8px 0 0;font-size:12px">Estimated from swell and wind models (6–11am), not a human surf report.</p>`;
    } else {
      html += `<p class="faint">Surf forecast unavailable: ${esc(mar.reason.message)}</p>`;
    }
    el.innerHTML = html + (tide.value || "");
  }

  // Compact per-day weather and surf for the all-parks view; blank where no forecast covers the day.
  async function outlook(cg, days) {
    if (cg.lat == null) return days.map(() => ({ weather: "", surf: "", title: "" }));
    const [fc, mar] = await Promise.allSettled([getJSON(forecastURL(cg)), getJSON(marineURL(cg))]);
    return days.map((day) => {
      let weather = "", surf = "";
      const title = [];
      if (fc.status === "fulfilled") {
        const d = fc.value.daily, i = d.time.indexOf(day);
        if (i >= 0 && d.temperature_2m_max[i] != null) {
          const [text, icon] = wmo(d.weather_code[i]);
          weather = `${icon} ${Math.round(d.temperature_2m_max[i])}°`;
          title.push(`${text}, ${Math.round(d.temperature_2m_min[i])}° / ${Math.round(d.temperature_2m_max[i])}°, ${d.precipitation_probability_max[i] ?? 0}% rain`);
        }
      }
      if (cg.coastal !== false && mar.status === "fulfilled") {
        const m = morning(mar.value.hourly, day, ["swell_wave_height", "swell_wave_period", "swell_wave_direction", "wind_wave_height"]);
        const wind = fc.status === "fulfilled" ? morning(fc.value.hourly, day, ["wind_speed_10m", "wind_direction_10m"]) : {};
        const est = surfEstimate({ h: m.swell_wave_height, per: m.swell_wave_period, dir: m.swell_wave_direction, windWave: m.wind_wave_height },
          wind.wind_speed_10m != null ? { speed: wind.wind_speed_10m, dir: wind.wind_direction_10m } : null, cg.beach_facing ?? 240);
        if (est) { surf = `🌊 ${est.range}`; title.push(`Surf ${est.range}, ${est.label}`); }
      }
      return { weather, surf, title: title.join(" · ") };
    });
  }

  window.Wx = { renderWeather, renderSurf, surfEstimate, outlook };
})();
