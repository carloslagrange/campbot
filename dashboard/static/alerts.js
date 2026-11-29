/* Alerts: where watch list alerts go (any of iMessage, a Mac notification, Slack, email and a webhook), with a test button. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let root, box, opener, cur = null, busy = false;
  const $ = (s) => box.querySelector(s);

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const post = (url, body) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  const LABEL = { imessage: "iMessage", macos: "Notification", slack: "Slack", email: "Email", webhook: "Webhook" };
  const names = (list) => list.map((c) => LABEL[c]).join(" + ");
  // The sidebar row shows where alerts go.
  async function badge() {
    try { cur = await api("/api/notify"); } catch { return; }
    const el = document.getElementById("alerts-state");
    if (el) { el.textContent = cur.ready ? LABEL[cur.active[0]] + (cur.active.length > 1 ? ` +${cur.active.length - 1}` : "") : "Off"; el.classList.toggle("off", !cur.ready); }
  }

  function render(note) {
    const s = cur, on = (v) => s.channels.includes(v);
    const choice = (v, title, sub, disabled) => `<label class="al-choice${disabled ? " disabled" : ""}">
      <input type="checkbox" name="channel" value="${v}" ${on(v) ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span><b>${title}</b><span class="faint">${sub}</span></span></label>`;
    box.innerHTML = `
      <div class="bm-top"><div><div class="eyebrow">Alerts</div><h3 class="mg-title" id="al-title">Where should alerts go?</h3></div>
        <button type="button" class="pill icon-pill" data-al="close" aria-label="Close">✕</button></div>
      <p class="muted al-intro">When something you're watching opens, CampBot tells you here. Good sites go fast, so
        pick somewhere you'll see it quickly.</p>
      <form id="al-form">
        <div class="al-choices" role="group" aria-label="Send alerts by (choose any)">
          ${choice("imessage", "iMessage", "A text to your phone, sent by Messages on this Mac. Free.", !s.mac)}
          ${choice("macos", "Mac notification", "Pops up on this Mac only.", !s.mac)}
          ${choice("slack", "Slack", "Posts to a Slack channel through a webhook.")}
          ${choice("email", "Email", "Sends an email through Gmail (or another provider). Works on any computer.")}
          ${choice("webhook", "Webhook", "Posts to a URL: Home Assistant, ntfy push notifications, Discord, Zapier and more.")}
        </div>
        <div class="al-detail" data-for="imessage" ${on("imessage") ? "" : "hidden"}>
          <label class="al-field"><span class="eyebrow">Send to</span>
            <input name="imessage_to" type="text" inputmode="email" autocomplete="off" placeholder="Your phone number or Apple ID email" value="${esc(s.imessage_to)}"></label>
          <p class="faint mg-note">Messages must be open and signed in to iMessage on this Mac. The first message asks you to
            let CampBot control Messages: choose OK. Texting your own number arrives as a message to yourself.</p>
        </div>
        <div class="al-detail" data-for="slack" ${on("slack") ? "" : "hidden"}>
          <label class="al-field"><span class="eyebrow">Incoming webhook</span>
            <input name="slack_webhook" type="password" autocomplete="off" placeholder="${s.slack_saved ? "Saved. Paste a new one to replace it" : s.slack_from_env ? "Using the one in your env file. Paste to replace" : "https://hooks.slack.com/services/…"}"></label>
          <p class="faint mg-note">Create one at api.slack.com/apps → Create New App → Incoming Webhooks → Add New Webhook,
            then pick a channel. Keep it private: anyone with it can post there.</p>
          <label class="mg-check"><input type="checkbox" name="digest" ${s.digest ? "checked" : ""}> Also post the twice-daily summary of open stays (8 AM and 5 PM)</label>
        </div>
        <div class="al-detail" data-for="email" ${on("email") ? "" : "hidden"}>
          <label class="al-field"><span class="eyebrow">Send alerts to</span>
            <input name="email_to" type="email" autocomplete="off" placeholder="you@example.com" value="${esc(s.email_to)}"></label>
          <label class="al-field"><span class="eyebrow">Send from (Gmail address)</span>
            <input name="email_from" type="email" autocomplete="off" placeholder="you@gmail.com" value="${esc(s.email_from)}"></label>
          <label class="al-field"><span class="eyebrow">App password</span>
            <input name="email_password" type="password" autocomplete="new-password" placeholder="${s.email_saved ? "Saved. Paste a new one to replace it" : "16-character app password"}"></label>
          <p class="faint mg-note">Make an app password at myaccount.google.com → Security → App passwords (2-Step
            Verification must be on). It's stored only on this computer and never shown again. Sending to yourself works.</p>
        </div>
        <div class="al-detail" data-for="webhook" ${on("webhook") ? "" : "hidden"}>
          <label class="al-field"><span class="eyebrow">Webhook URL</span>
            <input name="webhook_url" type="password" autocomplete="off" placeholder="${s.webhook_saved ? "Saved. Paste a new one to replace it" : "https://…"}"></label>
          <label class="al-field"><span class="eyebrow">Send as</span>
            <select name="webhook_format">
              <option value="json" ${s.webhook_format === "json" ? "selected" : ""}>JSON (Home Assistant, n8n, Zapier, Make, IFTTT)</option>
              <option value="ntfy" ${s.webhook_format === "ntfy" ? "selected" : ""}>ntfy (push to the ntfy app)</option>
              <option value="discord" ${s.webhook_format === "discord" ? "selected" : ""}>Discord</option>
            </select></label>
          <p class="faint mg-note">JSON sends <code>title</code>, <code>message</code>, <code>text</code> and <code>url</code>
            (the booking link). For ntfy, use your topic's URL, e.g. https://ntfy.sh/a-long-random-topic. Keep the URL
            private: anyone with it can post there.</p>
        </div>
        <div class="al-actions">
          <button type="submit" class="pill primary">Save</button>
          <button type="button" class="pill" data-al="test" ${s.channels.length ? "" : "disabled"}>Save and send a test</button>
          <span class="faint al-status" role="status">${note || (s.ready ? `Alerts go to ${names(s.active)}.` : "Alerts are off. Watches still show what's open in the dashboard.")}</span>
        </div>
        <p class="mg-error" id="al-error" role="alert" hidden></p>
      </form>
      <p class="faint mg-note">Checks run on this computer while it's awake. Set how often under the watch list's Add tab.</p>`;
  }

  function fail(m) { const el = $("#al-error"); el.textContent = m || ""; el.hidden = !m; }

  const picked = (form) => [...form.querySelectorAll('input[name="channel"]:checked')].map((i) => i.value);
  function choices(form) {
    const chosen = picked(form), body = { channels: chosen };
    if (chosen.includes("imessage")) body.imessage_to = form.imessage_to.value;
    if (chosen.includes("slack")) {
      if (form.slack_webhook.value.trim()) body.slack_webhook = form.slack_webhook.value;
      body.digest = form.digest.checked;
    }
    if (chosen.includes("webhook")) {
      if (form.webhook_url.value.trim()) body.webhook_url = form.webhook_url.value;
      body.webhook_format = form.webhook_format.value;
    }
    if (chosen.includes("email")) {
      body.email_to = form.email_to.value;
      body.email_from = form.email_from.value;
      if (form.email_password.value.trim()) body.email_password = form.email_password.value;
    }
    return body;
  }

  async function save(form) {
    const body = choices(form);
    busy = true; fail("");
    try { cur = await post("/api/notify", body); render(cur.ready ? `Saved. Alerts go to ${names(cur.active)}.` : "Saved. Alerts are off."); badge(); }
    catch (e) { fail(e.message); }
    finally { busy = false; }
  }

  // Saves what's chosen on screen, then sends a test there.
  async function test(b) {
    busy = true; fail(""); b.disabled = true; b.innerHTML = `<span class="spin"></span> Sending…`;
    try {
      cur = await post("/api/notify", choices($("#al-form")));
      badge();
      const r = await post("/api/notify/test");
      render(`Test sent to ${names(r.sent)}. Did it arrive?`);
      const missed = Object.entries(r.failed || {});
      if (missed.length) fail(missed.map(([c, e]) => `${LABEL[c]} didn't send: ${e}`).join(" "));
    }
    catch (e) { b.disabled = false; b.textContent = "Save and send a test"; fail(e.message); }
    finally { busy = false; }
  }

  function close() { if (busy) return; root.hidden = true; opener?.focus(); }

  async function open() {
    root = document.getElementById("alerts"); box = root.querySelector(".modal");
    opener = document.activeElement;
    if (!root.dataset.bound) {
      root.dataset.bound = "1";
      root.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.target === root) return close();
        const b = e.target.closest("[data-al]");
        if (b?.dataset.al === "close") return close();
        if (b?.dataset.al === "test" && !busy) return test(b);
      });
      root.addEventListener("change", (e) => {
        if (e.target.name !== "channel") return;
        const chosen = picked($("#al-form"));
        box.querySelectorAll(".al-detail").forEach((d) => (d.hidden = !chosen.includes(d.dataset.for)));
        $('[data-al="test"]').disabled = !chosen.length;
        const same = chosen.join() === cur.channels.join();
        $(".al-status").textContent = same ? "" : `Not saved yet: alerts still go to ${cur.ready ? names(cur.active) : "nowhere"}.`;
      });
      root.addEventListener("submit", (e) => { e.preventDefault(); if (!busy) save(e.target); });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.hidden) close(); });
    }
    box.innerHTML = `<p class="skeleton"><span class="spin"></span> Loading…</p>`;
    root.hidden = false;
    try { cur = await api("/api/notify"); render(); }
    catch (e) { box.innerHTML = `<p class="mg-error">${esc(e.message)}</p>`; }
    box.querySelector('input[name="channel"]:checked')?.focus();
  }

  window.Alerts = { open, badge };
})();
