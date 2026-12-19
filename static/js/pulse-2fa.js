/* Telegram 2FA Login Step for PMTA Pulse (Unified with Aura Mailer) */
(function () {
  "use strict";

  let pollTimer = null;
  let activeToken = "";

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function clearPanel() {
    stopPoll();
    activeToken = "";
    const existing = document.getElementById("pulse-2fa-panel");
    if (existing) existing.remove();
    const form = document.getElementById("login-form");
    if (form) form.style.display = "";
  }

  function showChallenge(res, onAuthenticated) {
    clearPanel();
    activeToken = String(res.challenge_token || "");
    const form = document.getElementById("login-form");
    if (!form) return;
    form.style.display = "none";

    const panel = document.createElement("div");
    panel.id = "pulse-2fa-panel";
    panel.style.cssText = "margin-top:8px;";
    const bot = res.bot_username ? `@${escHtml(res.bot_username)}` : "Telegram";
    const target = escHtml(res.masked_target || "Telegram DM");
    const warnHtml = res.dm_warning
      ? `<div class="alert alert-danger" style="margin-bottom:10px;font-size:12px;">${escHtml(res.dm_warning)}</div>`
      : "";

    panel.innerHTML = `
      <div style="padding:12px 14px;border-radius:10px;border:1px solid rgba(14,165,233,0.35);background:rgba(14,165,233,0.08);margin-bottom:14px;">
        <div style="font-weight:700;font-size:14px;margin-bottom:4px;">🔐 Telegram 2FA Verification</div>
        <div style="font-size:12px;color:var(--text-muted);line-height:1.45;">
          Sent to <strong>${target}</strong> via <strong>${bot}</strong>.<br/>
          Tap <strong>✅ Approve Login</strong> in Telegram to sign in automatically, or enter the 6-digit code / emergency backup code below.
        </div>
      </div>
      ${warnHtml}
      <div id="pulse-2fa-status" style="font-size:12px;color:var(--accent, #0ea5e9);margin-bottom:10px;display:flex;align-items:center;gap:8px;">
        <span>⏳ Waiting for Telegram 1-tap approval or code...</span>
      </div>
      <div id="pulse-2fa-err" class="alert alert-danger hidden" style="margin-bottom:10px;"></div>
      <form id="pulse-2fa-form">
        <div class="form-group">
          <label for="pulse-2fa-code">6-Digit Code or Backup Code (XXXX-XXXX)</label>
          <input id="pulse-2fa-code" type="text" inputmode="text" autocomplete="one-time-code"
                 placeholder="123456 or ABCD-EFGH" required
                 style="letter-spacing:0.14em;font-family:var(--font-mono, monospace);font-size:15px;text-align:center;" />
        </div>
        <button type="submit" class="btn btn-primary btn-block" id="pulse-2fa-verify-btn">Verify &amp; Sign In</button>
      </form>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;gap:8px;">
        <button type="button" class="btn btn-ghost btn-sm" id="pulse-2fa-resend">↻ Resend Code</button>
        <button type="button" class="btn btn-ghost btn-sm" id="pulse-2fa-back">← Back</button>
      </div>
    `;
    form.parentNode.insertBefore(panel, form.nextSibling);

    const errBox = panel.querySelector("#pulse-2fa-err");
    const statusBox = panel.querySelector("#pulse-2fa-status");
    const codeInput = panel.querySelector("#pulse-2fa-code");
    const verifyBtn = panel.querySelector("#pulse-2fa-verify-btn");
    const resendBtn = panel.querySelector("#pulse-2fa-resend");
    const backBtn = panel.querySelector("#pulse-2fa-back");

    function showErr(msg) {
      errBox.textContent = msg;
      errBox.classList.remove("hidden");
    }

    function finishLogin(data) {
      clearPanel();
      if (data && data.csrf_token && window.API && API.setCsrfToken) {
        API.setCsrfToken(data.csrf_token);
      }
      if (typeof onAuthenticated === "function") {
        onAuthenticated(data.user);
      }
    }

    panel.querySelector("#pulse-2fa-form").onsubmit = async (ev) => {
      ev.preventDefault();
      errBox.classList.add("hidden");
      const code = (codeInput.value || "").trim();
      if (!code) return;
      verifyBtn.disabled = true;
      try {
        const data = await API.post("/api/auth/2fa/verify", {
          challenge_token: activeToken,
          code,
        });
        if (data && data.ok && data.user) {
          finishLogin(data);
        } else {
          showErr((data && data.error) || "Verification failed.");
        }
      } catch (err) {
        showErr(err.message || "Verification failed.");
      } finally {
        verifyBtn.disabled = false;
      }
    };

    resendBtn.onclick = async () => {
      errBox.classList.add("hidden");
      resendBtn.disabled = true;
      try {
        const data = await API.post("/api/auth/2fa/resend", { challenge_token: activeToken });
        statusBox.textContent = "✅ " + (data.message || "New code sent to Telegram DM.");
      } catch (err) {
        showErr(err.message || "Could not resend code.");
      } finally {
        setTimeout(() => { resendBtn.disabled = false; }, 3000);
      }
    };

    backBtn.onclick = () => {
      clearPanel();
    };

    pollTimer = setInterval(async () => {
      if (!activeToken) return stopPoll();
      try {
        const r = await fetch("/api/auth/2fa/poll", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ challenge_token: activeToken }),
        });
        const data = await r.json().catch(() => null);
        if (!data) return;
        if (data.ok && data.status === "logged_in" && data.user) {
          finishLogin(data);
          return;
        }
        if (data.status === "denied" || data.status === "expired") {
          stopPoll();
          showErr(data.error || "2FA challenge expired or denied.");
          statusBox.textContent = "⛔ " + (data.error || "Please go back and sign in again.");
        }
      } catch (_) {}
    }, 2000);

    setTimeout(() => { try { codeInput.focus(); } catch (_) {} }, 50);
  }

  function showMandatorySetup(res, onAuthenticated) {
    clearPanel();
    const form = document.getElementById("login-form");
    if (!form) return;
    form.style.display = "none";

    const setupToken = String(res.setup_token || "");
    const botName = String(res.bot_username || "auraupdates_bot");
    const botId = String(res.bot_id || "");
    const botLink = String(res.bot_link || `https://t.me/${botName}?start=2fa`);
    const assignedHandle = String(
      res.assigned_tg_handle ||
      (res.assigned_tg_username ? ("@" + String(res.assigned_tg_username).replace(/^@+/, "")) : "") ||
      res.assigned_tg_chat_id ||
      ""
    ).trim();
    const locked = !!res.tg_chat_id_locked && !!assignedHandle;

    const panel = document.createElement("div");
    panel.id = "pulse-2fa-panel";
    panel.style.cssText = "margin-top:8px;";
    panel.innerHTML = `
      <div style="padding:11px 13px;border-radius:10px;border:1px solid rgba(245,158,11,0.45);background:rgba(245,158,11,0.10);margin-bottom:11px;font-size:12px;line-height:1.45;">
        <div style="font-weight:700;font-size:13px;margin-bottom:3px;">🛡️ Mandatory Telegram 2FA Setup Required</div>
        <div>Welcome <strong>${escHtml(res.user_name || res.user_email || "")}</strong>! Activate Telegram 2FA before entering PMTA Pulse.</div>
      </div>

      <div style="padding:11px 13px;border-radius:10px;border:1px solid rgba(14,165,233,0.38);background:rgba(14,165,233,0.08);margin-bottom:12px;font-size:12px;line-height:1.45;">
        <div style="font-weight:700;margin-bottom:6px;">Step 1: Start our Telegram Bot in DM</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 9px;border-radius:8px;background:rgba(15,23,42,0.22);border:1px solid rgba(148,163,184,0.22);margin-bottom:7px;">
          <div>
            <div style="font-weight:700;">Bot: <code>@${escHtml(botName)}</code></div>
            ${botId ? `<div style="font-size:11px;opacity:0.8;">Bot Telegram ID: <code>${escHtml(botId)}</code></div>` : ""}
          </div>
          <a href="${escHtml(botLink)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm" style="text-decoration:none;">✈️ Open Bot &amp; Start ↗</a>
        </div>
        <div>${locked
          ? `Signed into Telegram as <strong>${escHtml(assignedHandle)}</strong>, tap <strong>Start</strong> (<code>/start</code>) in <strong>@${escHtml(botName)}</strong> so it can DM your 2FA codes.`
          : `Tap <strong>Start</strong> (<code>/start</code>) in <strong>@${escHtml(botName)}</strong>, then enter your Telegram <strong>@username</strong> below.`}</div>
      </div>

      <div id="pulse-2fa-err" class="alert alert-danger hidden" style="margin-bottom:10px;font-size:12px;"></div>
      <div id="pulse-2fa-ok" class="alert alert-success hidden" style="margin-bottom:10px;font-size:12px;padding:8px 10px;border-radius:8px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.4);color:#10b981;"></div>

      <div class="form-group">
        <label for="pulse-setup-tgid" style="display:flex;justify-content:space-between;align-items:center;">
          <span>Step 2: Telegram @username</span>
          ${locked ? `<span style="font-size:11px;color:#10b981;font-weight:700;">✓ Assigned by Admin</span>` : ""}
        </label>
        <div style="display:flex;gap:8px;">
          <input id="pulse-setup-tgid" type="text" value="${escHtml(assignedHandle)}" ${locked ? "readonly" : ""}
                 placeholder="@example" style="flex:1;font-family:var(--font-mono, monospace);${locked ? "opacity:0.85;cursor:not-allowed;" : ""}" />
          <button type="button" class="btn btn-primary btn-sm" id="pulse-setup-send">📨 Send Code</button>
        </div>
      </div>

      <form id="pulse-setup-form">
        <div class="form-group">
          <label for="pulse-setup-code">Step 3: 6-Digit Verification Code from Telegram DM</label>
          <input id="pulse-setup-code" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" required
                 style="letter-spacing:0.14em;font-family:var(--font-mono, monospace);font-size:15px;text-align:center;" />
        </div>
        <button type="submit" class="btn btn-primary btn-block" id="pulse-setup-verify">✅ Verify, Activate 2FA &amp; Sign In</button>
      </form>
      <div style="margin-top:10px;text-align:right;">
        <button type="button" class="btn btn-ghost btn-sm" id="pulse-setup-back">← Back</button>
      </div>
    `;
    form.parentNode.insertBefore(panel, form.nextSibling);

    const errBox = panel.querySelector("#pulse-2fa-err");
    const okBox = panel.querySelector("#pulse-2fa-ok");
    const tgInp = panel.querySelector("#pulse-setup-tgid");
    const sendBtn = panel.querySelector("#pulse-setup-send");
    const codeInp = panel.querySelector("#pulse-setup-code");
    const verifyBtn = panel.querySelector("#pulse-setup-verify");

    const showErr = (m) => { okBox.classList.add("hidden"); errBox.textContent = m; errBox.classList.remove("hidden"); };
    const showOk = (m) => { errBox.classList.add("hidden"); okBox.textContent = m; okBox.classList.remove("hidden"); };

    sendBtn.onclick = async () => {
      const handle = (tgInp.value || "").trim();
      if (!locked && !handle) return showErr(`Open @${botName} in Telegram, tap Start, then enter your Telegram @username above.`);
      sendBtn.disabled = true;
      sendBtn.textContent = "Sending...";
      try {
        const data = await API.post("/api/auth/2fa/setup-login/send", { setup_token: setupToken, tg_handle: handle, tg_chat_id: handle });
        showOk(data.message || "Verification code sent to your Telegram DM!");
        setTimeout(() => { try { codeInp.focus(); } catch (_) {} }, 40);
      } catch (err) {
        showErr(err.message || "Could not send verification code.");
      } finally {
        sendBtn.disabled = false;
        sendBtn.textContent = "📨 Send Code";
      }
    };

    panel.querySelector("#pulse-setup-form").onsubmit = async (ev) => {
      ev.preventDefault();
      const code = (codeInp.value || "").trim();
      if (!code) return;
      verifyBtn.disabled = true;
      verifyBtn.textContent = "Activating 2FA...";
      try {
        const data = await API.post("/api/auth/2fa/setup-login/confirm", { setup_token: setupToken, code });
        if (data && data.csrf_token && window.API && API.setCsrfToken) API.setCsrfToken(data.csrf_token);
        const backups = Array.isArray(data.backup_codes) ? data.backup_codes : [];
        if (backups.length) {
          panel.innerHTML = `
            <div style="padding:12px 14px;border-radius:10px;border:1px solid rgba(16,185,129,0.45);background:rgba(16,185,129,0.10);margin-bottom:12px;font-size:12px;">
              <div style="font-weight:700;font-size:14px;color:#10b981;margin-bottom:4px;">✅ Telegram 2FA Activated!</div>
              <div>Save these 8 single-use emergency backup codes offline before continuing:</div>
              <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:10px 0;font-family:var(--font-mono,monospace);font-weight:700;">
                ${backups.map(c => `<div style="padding:5px;border-radius:6px;border:1px solid rgba(148,163,184,0.3);text-align:center;">${escHtml(c)}</div>`).join("")}
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="pulse-copy-bk">📋 Copy Backup Codes</button>
            </div>
            <button type="button" class="btn btn-primary btn-block" id="pulse-setup-go">🚀 Continue to PMTA Pulse →</button>
          `;
          panel.querySelector("#pulse-copy-bk").onclick = async (e) => {
            try { await navigator.clipboard.writeText(backups.join("\n")); e.currentTarget.textContent = "✓ Copied"; } catch (_) {}
          };
          panel.querySelector("#pulse-setup-go").onclick = () => {
            clearPanel();
            if (typeof onAuthenticated === "function") onAuthenticated(data.user);
          };
        } else {
          clearPanel();
          if (typeof onAuthenticated === "function") onAuthenticated(data.user);
        }
      } catch (err) {
        showErr(err.message || "Verification failed.");
        verifyBtn.disabled = false;
        verifyBtn.textContent = "✅ Verify, Activate 2FA & Sign In";
      }
    };

    panel.querySelector("#pulse-setup-back").onclick = () => clearPanel();
    if (!locked) setTimeout(() => { try { tgInp.focus(); } catch (_) {} }, 50);
  }

  window.Pulse2FA = { showChallenge, showMandatorySetup, clearPanel };
})();
