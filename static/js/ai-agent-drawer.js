/* Unified AI Agent Drawer + OmniRoute Setup UI (shared by PMTA Pulse & Main App) */
(function () {
  "use strict";

  const TOOL_LABELS = {
    get_office_accounts_status: "Checked Office accounts",
    get_servers_status: "Checked PowerMTA servers",
    get_test_mailboxes: "Checked seed mailboxes",
    get_recent_test_runs: "Loaded recent test runs",
    diagnose_test_run: "Diagnosed test run",
    list_office_test_users: "Checked Office test users",
    propose_office_test: "Prepared Office test card",
    propose_push_to_main_app: "Prepared Push-to-Main-App card",
    propose_cleanup_office_users: "Prepared cleanup card",
    propose_clean_mailbox_emails: "Prepared mailbox clean card",
    propose_apply_pulse_editor: "Prepared composer fill card",
    get_recent_drops: "Loaded recent drops",
    get_drop_detail: "Inspected drop details",
    get_offers_summary: "Checked offers",
    get_servers_and_office_summary: "Checked servers & Office accounts",
    get_data_lists_summary: "Checked data lists",
    audit_send_creative: "Audited Send Page creative",
    get_test_mailboxes: "Checked saved ISP mailboxes",
    verify_mailbox_placement: "Checked IMAP Inbox vs Spam",
    propose_run_isp_test: "Prepared ISP test card",
    propose_clean_test_mailboxes: "Prepared mailbox clean card",
    start_inbox_fixer_mission: "Launched AI Inbox Fixer mission",
    start_office_inbox_fixer_mission: "Launched Office Inbox Fixer mission",
    start_opponent_analyzer_mission: "Launched Opponent Analyzer mission",
    propose_send_page_fill: "Prepared Send Page fill card",
    propose_drop_control: "Prepared drop control card",
    propose_clone_and_launch_drop: "Prepared drop launch card",
  };

  const STARTER_CHIPS = {
    pmta_pulse: [
      { label: "Diagnose latest test run", prompt: "Inspect my latest test run and explain why any domains landed in Spam vs Inbox (check SCL, Vade, SPF/DKIM/DMARC) and list my clean inboxed domains." },
      { label: "Analyze Opponents in my Inbox", prompt: "Check my saved test mailboxes and launch an Opponent Analyzer mission on my Inbox emails to see what ESPs, headers, and creatives competitors are using to hit Inbox." },
      { label: "Launch Office Inbox Fixer", prompt: "Check my Warmed Up Office accounts, servers, and active seed mailboxes, then ask me to confirm parameters or launch an autonomous Office Inbox Fixer mission." },
      { label: "Show Warmed Up Office accounts", prompt: "Check all my Office 365 accounts and tell me which ones are Warmed Up and ready for testing vs still warming up." },
      { label: "Prepare Office SMTP test", prompt: "Check my Warmed Up Office accounts, servers, and active seed mailboxes, then prepare a safe Office 365 SMTP test approval card for me to review." },
      { label: "Push inboxed domains to Main App", prompt: "Look at my latest test run, find the inboxed domains from Warmed Up Office accounts, and prepare a Push-to-Main-App approval card (do not execute until I approve)." },
      { label: "Clean seed mailbox emails", prompt: "Look at my latest test run and prepare an approval card to clean its test emails from my seed mailboxes." },
    ],
    main_app: [
      { label: "Analyze Opponents in my Inbox", prompt: "Launch an Opponent Analyzer mission on my saved seed mailboxes (like GMX / Juno / T-online) to reverse-engineer what competitors are doing to hit Inbox and build me a cloned header blueprint." },
      { label: "Auto-Fix Inbox & Prepare Drop", prompt: "Check my saved ISP mailboxes and recent drops, then launch an autonomous Inbox Fixer mission (auto-test, auto-rewrite if Spam, and pause with a 1-click Drop Launch card once it hits Inbox)." },
      { label: "Check IMAP Inbox vs Spam", prompt: "Check my saved seed test mailboxes via IMAP for the latest test emails (Inbox vs Spam, SPF/DKIM/DMARC, SCL/Vade)." },
      { label: "Analyze my recent drops", prompt: "Inspect my recent MTA drops and summarize delivery rate, bounce rate, opens, clicks, leads, and earnings. Highlight any drop that needs attention." },
      { label: "Audit current Send Page email", prompt: "Audit the Subject, From Name, Headers, and Body currently on my Send Page for spam triggers, header issues, and valid app [tags]." },
      { label: "Clone & prepare a new drop", prompt: "Show my last 5 drops and ask me which one I want to clone with a new batch range (or prepare a safe paused clone card for my approval)." },
    ],
  };

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderMarkdown(raw) {
    const text = String(raw || "");
    const codeBlocks = [];
    let safe = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, function (_m, _lang, code) {
      const idx = codeBlocks.length;
      codeBlocks.push("<pre><code>" + esc(code.replace(/\n$/, "")) + "</code></pre>");
      return "\u0000CODEBLOCK_" + idx + "\u0000";
    });

    safe = esc(safe);
    safe = safe.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    safe = safe.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    safe = safe.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

    const lines = safe.split(/\r?\n/);
    const html = [];
    let inUl = false;
    let inOl = false;

    function closeLists() {
      if (inUl) { html.push("</ul>"); inUl = false; }
      if (inOl) { html.push("</ol>"); inOl = false; }
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }
      if (/^\u0000CODEBLOCK_\d+\u0000$/.test(trimmed)) {
        closeLists();
        html.push(trimmed);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*•]\s+(.*)$/);
      if (ulMatch) {
        if (inOl) { html.push("</ol>"); inOl = false; }
        if (!inUl) { html.push("<ul>"); inUl = true; }
        html.push("<li>" + ulMatch[1] + "</li>");
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
      if (olMatch) {
        if (inUl) { html.push("</ul>"); inUl = false; }
        if (!inOl) { html.push("<ol>"); inOl = true; }
        html.push("<li>" + olMatch[1] + "</li>");
        continue;
      }
      const hMatch = trimmed.match(/^#{1,4}\s+(.*)$/);
      if (hMatch) {
        closeLists();
        html.push("<p><strong>" + hMatch[1] + "</strong></p>");
        continue;
      }
      closeLists();
      html.push("<p>" + trimmed + "</p>");
    }
    closeLists();

    let out = html.join("");
    for (let i = 0; i < codeBlocks.length; i++) {
      out = out.replace("\u0000CODEBLOCK_" + i + "\u0000", codeBlocks[i]);
    }
    return out;
  }

  function flashField(el) {
    if (!el) return;
    el.classList.add("ai-field-flash");
    setTimeout(function () { el.classList.remove("ai-field-flash"); }, 1800);
  }

  function setFieldValue(id, val) {
    if (val === undefined || val === null) return false;
    const el = document.getElementById(id);
    if (!el) return false;
    el.value = String(val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    flashField(el);
    return true;
  }

  function applyClientPayload(applyObj) {
    if (!applyObj || typeof applyObj !== "object") return { applied: 0, missing: false };
    let applied = 0;
    let attempted = 0;
    if (applyObj.target === "main_app_send_page") {
      if (applyObj.subject != null) { attempted++; if (setFieldValue("send-subject", applyObj.subject)) applied++; }
      if (applyObj.from_name != null) { attempted++; if (setFieldValue("send-from-name", applyObj.from_name)) applied++; }
      if (applyObj.headers != null) { attempted++; if (setFieldValue("send-headers", applyObj.headers)) applied++; }
      if (applyObj.body_html != null) { attempted++; if (setFieldValue("send-body", applyObj.body_html)) applied++; }
    } else if (applyObj.target === "pmta_pulse_editor") {
      if (applyObj.subject != null) { attempted++; if (setFieldValue("pt-subject", applyObj.subject)) applied++; }
      if (applyObj.headers != null) { attempted++; if (setFieldValue("pt-header-format", applyObj.headers)) applied++; }
      if (applyObj.body_html != null) { attempted++; if (setFieldValue("pt-body", applyObj.body_html)) applied++; }
    }
    return { applied: applied, attempted: attempted, missing: attempted > 0 && applied === 0 };
  }

  function notifyToast(msg, kind) {
    if (typeof window.toast === "function") {
      try { window.toast(msg, kind || "info"); return; } catch (_e) {}
    }
    if (window.UI && typeof window.UI.toast === "function") {
      try { window.UI.toast(msg, kind || "info"); return; } catch (_e) {}
    }
  }

  const state = {
    initialized: false,
    appKind: "pmta_pulse",
    apiBase: "/api/ai",
    open: false,
    settingsOpen: false,
    busy: false,
    status: null,
    selectedModel: "",
    messages: [], // [{ role, content, tools?, actions?, usage?, error? }]
    pendingActions: [],
    els: {},
  };

  let _fallbackCsrf = "";

  async function _getPulseCsrf(force) {
    if (_fallbackCsrf && !force) return _fallbackCsrf;
    try {
      const r = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (r.ok) {
        const d = await r.json().catch(function () { return null; });
        if (d && d.csrf_token) _fallbackCsrf = String(d.csrf_token);
      }
    } catch (_e) {}
    return _fallbackCsrf;
  }

  async function apiReq(subpath, opts) {
    const url = state.apiBase + subpath;
    const method = String((opts && opts.method) || "GET").toUpperCase();
    const body = opts && opts.body;

    // PMTA Pulse declares `const API = ...` in lexical global scope (not window.API)
    const pulseApi = (typeof API !== "undefined" && API && typeof API.req === "function")
      ? API
      : (window.API && typeof window.API.req === "function" ? window.API : null);

    if (state.appKind === "pmta_pulse" && pulseApi) {
      return pulseApi.req(url, { method: method, body: body });
    }

    const headers = { "Content-Type": "application/json" };
    const needsCsrf = state.appKind === "pmta_pulse" && ["POST", "PUT", "PATCH", "DELETE"].indexOf(method) !== -1;
    if (needsCsrf) {
      const tok = await _getPulseCsrf(false);
      if (tok) headers["X-CSRF-Token"] = tok;
    }

    const fetchOpts = {
      method: method,
      credentials: "same-origin",
      headers: headers,
    };
    if (body !== undefined) {
      fetchOpts.body = JSON.stringify(body);
    }

    let resp = await fetch(url, fetchOpts);
    if (resp.status === 403 && needsCsrf && !(opts && opts._csrfRetried)) {
      const tok = await _getPulseCsrf(true);
      if (tok) {
        fetchOpts.headers["X-CSRF-Token"] = tok;
        resp = await fetch(url, fetchOpts);
      }
    }

    const data = await resp.json().catch(function () { return { ok: false, error: "HTTP " + resp.status }; });
    if (data && data.csrf_token) _fallbackCsrf = String(data.csrf_token);
    if (!resp.ok) {
      throw new Error((data && data.error) || ("HTTP " + resp.status));
    }
    return data;
  }

  function collectContext() {
    const ctx = {};
    if (state.appKind === "pmta_pulse") {
      const titleEl = document.getElementById("page-title");
      if (titleEl) ctx.page = (titleEl.textContent || "").trim();
      if (window.PagesCore && window.PagesCore.activeRunId) {
        ctx.active_run_id = window.PagesCore.activeRunId;
      }
      const subj = document.getElementById("pt-subject");
      if (subj && subj.value) ctx.subject = subj.value;
      const hdr = document.getElementById("pt-header-format");
      if (hdr && hdr.value) ctx.headers = hdr.value.slice(0, 800);
    } else {
      const hash = (window.location.hash || "").replace(/^#/, "");
      ctx.page = hash || "dashboard";
      const subj = document.getElementById("send-subject");
      const fromName = document.getElementById("send-from-name");
      const hdr = document.getElementById("send-headers");
      const body = document.getElementById("send-body");
      if (subj && subj.value) ctx.subject = subj.value;
      if (fromName && fromName.value) ctx.from_name = fromName.value;
      if (hdr && hdr.value) ctx.headers = hdr.value.slice(0, 800);
      if (body && body.value) ctx.body_html = body.value.slice(0, 1000);
    }
    return ctx;
  }

  function renderTriggerStatus() {
    const st = state.status;
    const connected = Boolean(st && st.connected);
    const pendingCount = (state.pendingActions || []).filter(function (a) { return a.status === "pending"; }).length;

    document.querySelectorAll(".ai-status-dot-live").forEach(function (dot) {
      dot.classList.remove("is-online", "is-offline");
      if (!st) return;
      dot.classList.add(connected ? "is-online" : "is-offline");
    });

    document.querySelectorAll(".ai-pending-badge-live").forEach(function (b) {
      if (pendingCount > 0) {
        b.textContent = String(pendingCount);
        b.hidden = false;
      } else {
        b.hidden = true;
      }
    });

    const pill = state.els.statusPill;
    if (pill && st) {
      pill.className = "ai-pill " + (connected ? "is-online" : (st.omniroute_up ? "is-warn" : "is-err"));
      pill.textContent = connected
        ? "OmniRoute Connected"
        : (st.omniroute_up ? "Key Needed" : "Gateway Offline");
    }

    if (state.els.dashboardLink && st && st.dashboard_url) {
      state.els.dashboardLink.href = st.dashboard_url;
    }
    if (state.els.settingsDashboardLink && st && st.dashboard_url) {
      state.els.settingsDashboardLink.href = st.dashboard_url;
    }
  }

  function renderModelSelect() {
    const sel = state.els.modelSelect;
    if (!sel) return;
    const st = state.status;
    const models = (st && Array.isArray(st.models) && st.models.length)
      ? st.models
      : ["auto/best-chat", "auto/best-fast", "auto/best-reasoning"];

    const savedKey = "ai_agent_model_" + state.appKind;
    const stored = (function () { try { return localStorage.getItem(savedKey) || ""; } catch (_e) { return ""; } })();
    let chosen = state.selectedModel || stored || (st && st.default_model) || models[0];
    if (models.indexOf(chosen) === -1) {
      models.unshift(chosen);
    }
    state.selectedModel = chosen;

    sel.innerHTML = models.map(function (m) {
      const label = m.startsWith("auto/") ? ("⚡ " + m + " (OmniRoute Smart)") : m;
      return '<option value="' + esc(m) + '"' + (m === chosen ? " selected" : "") + ">" + esc(label) + "</option>";
    }).join("");
  }

  function populateSettingsFields() {
    const st = state.status;
    if (!st) return;
    if (state.els.setBaseUrl) state.els.setBaseUrl.value = st.base_url || "http://omniroute:20128/v1";
    if (state.els.setDefaultModel) state.els.setDefaultModel.value = st.default_model || "auto/best-chat";
    if (state.els.setApiKey) {
      state.els.setApiKey.value = "";
      state.els.setApiKey.placeholder = st.key_configured
        ? ("Saved (" + (st.key_hint || "configured") + ") — leave blank to keep")
        : "Paste OmniRoute API key (sk-...)";
    }
  }

  function renderActionCardHtml(act) {
    const risk = act.risk_level || "medium";
    const status = act.status || "pending";
    const isPending = status === "pending";
    const isExec = status === "executed";
    const isCancelled = status === "cancelled";
    const isFailed = status === "failed";
    const riskText = risk === "high" ? "High Risk · Review" : (risk === "low" ? "Safe Editor Fill" : "Confirm Action");

    let footerHtml = "";
    if (isPending) {
      footerHtml =
        '<div class="ai-action-btns">' +
        '<button type="button" class="ai-btn ai-btn--approve" data-ai-approve="' + act.id + '">&#10003; Approve &amp; Execute</button>' +
        '<button type="button" class="ai-btn ai-btn--danger" data-ai-cancel="' + act.id + '">&#10005; Cancel</button>' +
        "</div>";
    } else if (isExec) {
      const msg = (act.result && act.result.message) || "Executed successfully.";
      const hasClientApply = Boolean(act.result && act.result.client_apply);
      footerHtml =
        '<div class="ai-action-result">&#10003; ' + esc(msg) + "</div>" +
        (hasClientApply
          ? '<div class="ai-action-btns"><button type="button" class="ai-btn" data-ai-reapply="' + act.id + '">Re-apply to Form</button></div>'
          : "");
    } else if (isFailed) {
      const err = (act.result && act.result.error) || "Execution failed.";
      footerHtml = '<div class="ai-action-result is-err">&#9888; ' + esc(err) + "</div>";
    } else if (isCancelled) {
      footerHtml = '<div class="ai-action-summary">Cancelled by operator.</div>';
    }

    return (
      '<div class="ai-action-card risk-' + esc(risk) + (isExec ? " is-executed" : "") + (isCancelled ? " is-cancelled" : "") + '" data-action-id="' + act.id + '">' +
      '  <div class="ai-action-head">' +
      '    <span class="ai-action-title">' + esc(act.title || act.action_type) + "</span>" +
      '    <span class="ai-risk-tag risk-' + esc(risk) + '">' + esc(riskText) + "</span>" +
      "  </div>" +
      '  <div class="ai-action-summary">' + esc(act.summary || "") + "</div>" +
      '  <details class="ai-action-details"><summary>Inspect exact parameters</summary><pre>' + esc(JSON.stringify(act.payload || {}, null, 2)) + "</pre></details>" +
      "  " + footerHtml +
      "</div>"
    );
  }

  function renderChat() {
    const body = state.els.chatBody;
    if (!body) return;

    const parts = [];
    const chips = STARTER_CHIPS[state.appKind] || STARTER_CHIPS.pmta_pulse;

    if (!state.messages.length) {
      const appTitle = state.appKind === "pmta_pulse" ? "PMTA Pulse AI Copilot" : "EPD Main App AI Copilot";
      const dashUrl = (state.status && state.status.dashboard_url) || "http://95.217.224.188:20128/";
      parts.push(
        '<div class="ai-welcome">' +
        '  <div class="ai-welcome-card">' +
        "    <h4>&#10024; " + esc(appTitle) + "</h4>" +
        "    <p style=\"margin:0 0 8px;\">Powered privately by <strong>OmniRoute</strong>. I can inspect your live data automatically and prepare safe <strong>1-click Approval Cards</strong> for real actions (nothing runs until you click Approve).</p>" +
        '    <div class="ai-guide-box">' +
        "      <strong>First time?</strong> Open <a href=\"" + esc(dashUrl) + "\" target=\"_blank\" rel=\"noopener\" style=\"color:var(--ai-accent);font-weight:700;\">OmniRoute Dashboard &#8599;</a> &rarr; go to <strong>Providers</strong> &rarr; add 1 AI key (Gemini, DeepSeek, OpenAI, or Claude) &rarr; click any quick action below!" +
        "    </div>" +
        "  </div>" +
        '  <div class="ai-chips">' +
        chips.map(function (c, i) {
          return '<button type="button" class="ai-chip" data-chip-idx="' + i + '">&#10024; ' + esc(c.label) + "</button>";
        }).join("") +
        "  </div>" +
        "</div>"
      );
    }

    // Show unresolved pending actions from previous sessions if chat is empty
    const shownActionIds = new Set();
    for (let i = 0; i < state.messages.length; i++) {
      const m = state.messages[i];
      if (m.role === "user") {
        parts.push('<div class="ai-msg ai-msg--user"><div class="ai-bubble">' + esc(m.content).replace(/\n/g, "<br>") + "</div></div>");
      } else {
        const errCls = m.error ? " ai-msg--error" : "";
        let toolsHtml = "";
        if (m.tools && m.tools.length) {
          toolsHtml =
            '<div class="ai-tools-row">' +
            m.tools.map(function (t) {
              const lbl = TOOL_LABELS[t.tool] || t.tool;
              return '<span class="ai-tool-pill' + (t.ok ? "" : " is-fail") + '">' + (t.ok ? "&#10003; " : "&#9888; ") + esc(lbl) + "</span>";
            }).join("") +
            "</div>";
        }
        let actionsHtml = "";
        if (m.actions && m.actions.length) {
          actionsHtml = m.actions.map(function (a) {
            shownActionIds.add(a.id);
            return renderActionCardHtml(a);
          }).join("");
        }
        let metaHtml = "";
        if (m.usage && (m.usage.prompt_tokens || m.usage.completion_tokens)) {
          metaHtml = '<div class="ai-msg-meta">' + esc(m.model || "") + " · " + m.usage.prompt_tokens + " in / " + m.usage.completion_tokens + " out</div>";
        }
        parts.push(
          '<div class="ai-msg ai-msg--assistant' + errCls + '">' +
          toolsHtml +
          '<div class="ai-bubble">' + renderMarkdown(m.content) + "</div>" +
          actionsHtml +
          metaHtml +
          "</div>"
        );
      }
    }

    const orphanPending = (state.pendingActions || []).filter(function (a) {
      return a.status === "pending" && !shownActionIds.has(a.id);
    });
    if (orphanPending.length) {
      parts.push('<div class="ai-msg-meta" style="margin-top:4px;font-weight:600;">Pending Approvals Waiting for Review:</div>');
      orphanPending.forEach(function (a) { parts.push(renderActionCardHtml(a)); });
    }

    if (state.busy) {
      parts.push('<div class="ai-thinking"><span class="ai-spinner"></span><span>AI Agent is checking live data &amp; thinking…</span></div>');
    }

    body.innerHTML = parts.join("");
    body.scrollTop = body.scrollHeight;
  }

  function updateActionInState(updated) {
    if (!updated || !updated.id) return;
    let found = false;
    state.pendingActions = (state.pendingActions || []).map(function (a) {
      if (a.id === updated.id) { found = true; return updated; }
      return a;
    });
    if (!found && updated.status === "pending") {
      state.pendingActions.unshift(updated);
    }
    state.messages.forEach(function (m) {
      if (Array.isArray(m.actions)) {
        m.actions = m.actions.map(function (a) { return a.id === updated.id ? updated : a; });
      }
    });
    renderTriggerStatus();
    renderChat();
  }

  function findActionById(id) {
    const numId = Number(id);
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i];
      if (Array.isArray(m.actions)) {
        const hit = m.actions.find(function (a) { return a.id === numId; });
        if (hit) return hit;
      }
    }
    return (state.pendingActions || []).find(function (a) { return a.id === numId; }) || null;
  }

  async function refreshStatus() {
    try {
      const data = await apiReq("/status", { method: "GET" });
      state.status = data;
      state.pendingActions = Array.isArray(data.pending_actions) ? data.pending_actions : [];
      renderTriggerStatus();
      renderModelSelect();
      populateSettingsFields();
      if (state.open) renderChat();
    } catch (_err) {
      // Quietly handle unauthenticated state (before user logs in)
    }
  }

  async function sendMessage(textOverride) {
    if (state.busy) return;
    const input = state.els.input;
    const text = String(textOverride != null ? textOverride : (input ? input.value : "")).trim();
    if (!text) return;

    if (input && textOverride == null) {
      input.value = "";
      input.style.height = "auto";
    }

    state.messages.push({ role: "user", content: text });
    state.busy = true;
    if (state.els.sendBtn) state.els.sendBtn.disabled = true;
    renderChat();

    try {
      const history = state.messages
        .filter(function (m) { return !m.error; })
        .map(function (m) { return { role: m.role, content: m.content }; });

      const resp = await apiReq("/chat", {
        method: "POST",
        body: {
          model: state.selectedModel || undefined,
          messages: history,
          context: collectContext(),
        },
      });

      const queued = Array.isArray(resp.queued_actions) ? resp.queued_actions : [];
      queued.forEach(function (a) {
        state.pendingActions.unshift(a);
      });

      state.messages.push({
        role: "assistant",
        content: resp.reply || "Done.",
        tools: resp.tools_used || [],
        actions: queued,
        usage: resp.usage || null,
        model: resp.model || state.selectedModel,
      });
    } catch (err) {
      state.messages.push({
        role: "assistant",
        content: String(err && err.message ? err.message : err),
        error: true,
      });
    } finally {
      state.busy = false;
      if (state.els.sendBtn) state.els.sendBtn.disabled = false;
      renderTriggerStatus();
      renderChat();
    }
  }

  async function handleApprove(actionId, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "Executing…";
    }
    try {
      const resp = await apiReq("/actions/" + actionId + "/approve", { method: "POST", body: {} });
      if (resp.action) {
        updateActionInState(resp.action);
      }
      if (resp.client_apply) {
        const res = applyClientPayload(resp.client_apply);
        if (res.missing) {
          notifyToast("Open the Send Page / Composer tab, then click 'Re-apply to Form' on the card.", "warning");
        } else {
          notifyToast("Applied AI changes directly into your form!", "success");
        }
      } else {
        notifyToast(resp.message || "Action executed!", "success");
      }
    } catch (err) {
      notifyToast(String(err && err.message ? err.message : err), "error");
      await refreshStatus();
    }
  }

  async function handleCancel(actionId, btnEl) {
    if (btnEl) btnEl.disabled = true;
    try {
      const resp = await apiReq("/actions/" + actionId + "/cancel", { method: "POST", body: {} });
      if (resp.action) {
        updateActionInState(resp.action);
      }
      notifyToast("Action cancelled.", "info");
    } catch (err) {
      notifyToast(String(err && err.message ? err.message : err), "error");
    }
  }

  async function saveSettings() {
    const btn = state.els.saveSettingsBtn;
    const msgEl = state.els.settingsMsg;
    if (btn) btn.disabled = true;
    if (msgEl) msgEl.textContent = "Testing OmniRoute connection…";
    try {
      const rawKey = state.els.setApiKey ? state.els.setApiKey.value.trim() : "";
      const payload = {
        base_url: state.els.setBaseUrl ? state.els.setBaseUrl.value.trim() : "",
        default_model: state.els.setDefaultModel ? state.els.setDefaultModel.value.trim() : "",
      };
      if (rawKey) payload.api_key = rawKey;
      const resp = await apiReq("/settings", { method: "POST", body: payload });
      state.status = resp;
      if (payload.default_model) {
        state.selectedModel = payload.default_model;
        try { localStorage.setItem("ai_agent_model_" + state.appKind, payload.default_model); } catch (_e) {}
      }
      renderTriggerStatus();
      renderModelSelect();
      populateSettingsFields();
      if (msgEl) {
        msgEl.style.color = resp.connected ? "var(--ai-green)" : "var(--ai-amber)";
        msgEl.textContent = resp.connected
          ? ("Connected to OmniRoute! " + (resp.total_models || 0) + " models available.")
          : ("Saved, but not connected yet: " + (resp.error || "check OmniRoute"));
      }
    } catch (err) {
      if (msgEl) {
        msgEl.style.color = "var(--ai-red)";
        msgEl.textContent = String(err && err.message ? err.message : err);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function toggleSettings(force) {
    state.settingsOpen = typeof force === "boolean" ? force : !state.settingsOpen;
    if (state.els.settingsPanel) state.els.settingsPanel.hidden = !state.settingsOpen;
    if (state.els.settingsBtn) state.els.settingsBtn.classList.toggle("is-active", state.settingsOpen);
    if (state.settingsOpen) populateSettingsFields();
  }

  function openDrawer(prefillPrompt, autoSend) {
    state.open = true;
    if (state.els.backdrop) state.els.backdrop.classList.add("is-open");
    if (state.els.drawer) state.els.drawer.classList.add("is-open");
    refreshStatus();
    renderChat();
    if (prefillPrompt) {
      if (autoSend) {
        sendMessage(prefillPrompt);
      } else if (state.els.input) {
        state.els.input.value = prefillPrompt;
        state.els.input.focus();
      }
    } else if (state.els.input) {
      setTimeout(function () { state.els.input.focus(); }, 180);
    }
  }

  function closeDrawer() {
    state.open = false;
    if (state.els.backdrop) state.els.backdrop.classList.remove("is-open");
    if (state.els.drawer) state.els.drawer.classList.remove("is-open");
  }

  function buildDrawerDom() {
    if (document.getElementById("ai-agent-drawer")) return;

    const backdrop = document.createElement("div");
    backdrop.id = "ai-agent-backdrop";
    backdrop.className = "ai-drawer-backdrop";
    backdrop.addEventListener("click", closeDrawer);

    const drawer = document.createElement("aside");
    drawer.id = "ai-agent-drawer";
    drawer.className = "ai-drawer";
    drawer.setAttribute("aria-label", "AI Agent Assistant");
    drawer.innerHTML =
      '<div class="ai-drawer-head">' +
      '  <div class="ai-drawer-head-top">' +
      '    <div class="ai-drawer-title-wrap">' +
      '      <h3 class="ai-drawer-title">&#10024; AI Agent</h3>' +
      '      <span class="ai-pill" id="ai-status-pill">Checking…</span>' +
      "    </div>" +
      '    <div class="ai-head-actions">' +
      '      <a class="ai-icon-btn" id="ai-dashboard-link" href="http://95.217.224.188:20128/" target="_blank" rel="noopener" title="Open OmniRoute Dashboard">OmniRoute &#8599;</a>' +
      '      <button type="button" class="ai-icon-btn" id="ai-settings-btn" title="OmniRoute Settings">&#9881;</button>' +
      '      <button type="button" class="ai-icon-btn" id="ai-clear-btn" title="New chat">&#8635;</button>' +
      '      <button type="button" class="ai-icon-btn" id="ai-close-btn" title="Close (Esc)">&#10005;</button>' +
      "    </div>" +
      "  </div>" +
      '  <div class="ai-model-row">' +
      '    <span class="ai-model-label">Model:</span>' +
      '    <select class="ai-model-select" id="ai-model-select" title="Choose OmniRoute smart router or provider model"></select>' +
      "  </div>" +
      "</div>" +
      '<div class="ai-settings-panel" id="ai-settings-panel" hidden>' +
      '  <div class="ai-guide-box">' +
      "    <strong>Quick Setup (2 minutes):</strong><br>" +
      "    1. Click <strong>Open OmniRoute Dashboard</strong> below &amp; sign in.<br>" +
      "    2. Go to <strong>Providers</strong> &rarr; connect Gemini, DeepSeek, OpenAI, or Claude.<br>" +
      "    3. Come back here — this app is already linked to OmniRoute automatically!" +
      "  </div>" +
      '  <div class="ai-settings-field">' +
      '    <label for="ai-set-base-url">OmniRoute API Base URL (internal)</label>' +
      '    <input id="ai-set-base-url" type="text" value="http://omniroute:20128/v1" />' +
      "  </div>" +
      '  <div class="ai-settings-field">' +
      '    <label for="ai-set-api-key">OmniRoute API Key (optional override)</label>' +
      '    <input id="ai-set-api-key" type="password" autocomplete="off" placeholder="Leave blank to keep saved key" />' +
      "  </div>" +
      '  <div class="ai-settings-field">' +
      '    <label for="ai-set-default-model">Default Model or OmniRoute Combo Name</label>' +
      '    <input id="ai-set-default-model" type="text" placeholder="e.g. auto/best-chat or gemini/gemini-2.5-flash" />' +
      "  </div>" +
      '  <div class="ai-settings-actions">' +
      '    <button type="button" class="ai-btn ai-btn--primary" id="ai-save-settings-btn">Save &amp; Test Connection</button>' +
      '    <a class="ai-btn" id="ai-settings-dashboard-link" href="http://95.217.224.188:20128/" target="_blank" rel="noopener">Open OmniRoute Dashboard &#8599;</a>' +
      "  </div>" +
      '  <div id="ai-settings-msg" style="font-size:12px;"></div>' +
      "</div>" +
      '<div class="ai-chat-body" id="ai-chat-body"></div>' +
      '<div class="ai-composer">' +
      '  <div class="ai-composer-row">' +
      '    <textarea class="ai-input" id="ai-input" rows="1" placeholder="Ask anything or request an action (e.g. diagnose latest run, audit Send Page, prepare drop)…"></textarea>' +
      '    <button type="button" class="ai-btn ai-btn--primary" id="ai-send-btn" style="height:38px;padding:0 14px;">Send</button>' +
      "  </div>" +
      '  <div class="ai-composer-hint">' +
      "    <span>Safe mode: real actions always require your 1-click Approve</span>" +
      "    <span>Enter to send · Shift+Enter newline</span>" +
      "  </div>" +
      "</div>";

    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    state.els = {
      backdrop: backdrop,
      drawer: drawer,
      statusPill: drawer.querySelector("#ai-status-pill"),
      dashboardLink: drawer.querySelector("#ai-dashboard-link"),
      settingsBtn: drawer.querySelector("#ai-settings-btn"),
      clearBtn: drawer.querySelector("#ai-clear-btn"),
      closeBtn: drawer.querySelector("#ai-close-btn"),
      modelSelect: drawer.querySelector("#ai-model-select"),
      settingsPanel: drawer.querySelector("#ai-settings-panel"),
      setBaseUrl: drawer.querySelector("#ai-set-base-url"),
      setApiKey: drawer.querySelector("#ai-set-api-key"),
      setDefaultModel: drawer.querySelector("#ai-set-default-model"),
      saveSettingsBtn: drawer.querySelector("#ai-save-settings-btn"),
      settingsDashboardLink: drawer.querySelector("#ai-settings-dashboard-link"),
      settingsMsg: drawer.querySelector("#ai-settings-msg"),
      chatBody: drawer.querySelector("#ai-chat-body"),
      input: drawer.querySelector("#ai-input"),
      sendBtn: drawer.querySelector("#ai-send-btn"),
    };

    state.els.closeBtn.addEventListener("click", closeDrawer);
    state.els.settingsBtn.addEventListener("click", function () { toggleSettings(); });
    state.els.saveSettingsBtn.addEventListener("click", saveSettings);
    state.els.clearBtn.addEventListener("click", function () {
      state.messages = [];
      renderChat();
    });
    state.els.modelSelect.addEventListener("change", function () {
      state.selectedModel = state.els.modelSelect.value;
      try { localStorage.setItem("ai_agent_model_" + state.appKind, state.selectedModel); } catch (_e) {}
    });
    state.els.sendBtn.addEventListener("click", function () { sendMessage(); });
    state.els.input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
    state.els.input.addEventListener("input", function () {
      this.style.height = "auto";
      this.style.height = Math.min(this.scrollHeight, 130) + "px";
    });

    state.els.chatBody.addEventListener("click", function (e) {
      const chip = e.target.closest("[data-chip-idx]");
      if (chip) {
        const idx = Number(chip.getAttribute("data-chip-idx"));
        const chips = STARTER_CHIPS[state.appKind] || [];
        if (chips[idx]) sendMessage(chips[idx].prompt);
        return;
      }
      const approveBtn = e.target.closest("[data-ai-approve]");
      if (approveBtn) {
        handleApprove(approveBtn.getAttribute("data-ai-approve"), approveBtn);
        return;
      }
      const cancelBtn = e.target.closest("[data-ai-cancel]");
      if (cancelBtn) {
        handleCancel(cancelBtn.getAttribute("data-ai-cancel"), cancelBtn);
        return;
      }
      const reapplyBtn = e.target.closest("[data-ai-reapply]");
      if (reapplyBtn) {
        const act = findActionById(reapplyBtn.getAttribute("data-ai-reapply"));
        if (act && act.result && act.result.client_apply) {
          const res = applyClientPayload(act.result.client_apply);
          notifyToast(res.missing ? "Open the Send Page / Composer tab first, then click Re-apply." : "Re-applied to form!", res.missing ? "warning" : "success");
        }
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open) closeDrawer();
    });
  }

  function mountTriggerButton() {
    if (document.getElementById("ai-agent-trigger-btn")) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "ai-agent-trigger-btn";
    btn.title = "Open OmniRoute AI Agent Copilot";
    btn.addEventListener("click", function () { openDrawer(); });

    if (state.appKind === "pmta_pulse") {
      const topRight = document.querySelector(".topbar-right");
      if (!topRight) return;
      btn.className = "ai-trigger-btn";
      btn.innerHTML =
        '<span class="ai-status-dot ai-status-dot-live"></span>' +
        "<span>&#10024; AI Agent</span>" +
        '<span class="ai-pending-badge ai-pending-badge-live" hidden>0</span>';
      topRight.insertBefore(btn, topRight.firstChild);
    } else {
      const userBar = document.querySelector(".sidebar .user-bar");
      if (!userBar || !userBar.parentNode) return;
      btn.className = "ai-trigger-btn ai-trigger-btn--sidebar";
      btn.innerHTML =
        '<span style="display:inline-flex;align-items:center;gap:7px;">' +
        '  <span class="ai-status-dot ai-status-dot-live"></span>' +
        "  <span>&#10024; AI Agent</span>" +
        "</span>" +
        '<span class="ai-pending-badge ai-pending-badge-live" hidden>0</span>';
      userBar.parentNode.insertBefore(btn, userBar);
    }
  }

  window.AIAgentDrawer = {
    init: function (opts) {
      opts = opts || {};
      state.appKind = opts.app === "main_app" ? "main_app" : "pmta_pulse";
      state.apiBase = opts.apiBase || (state.appKind === "main_app" ? "/api/jm/ai" : "/api/ai");
      if (!state.initialized) {
        state.initialized = true;
        buildDrawerDom();
        mountTriggerButton();
        setTimeout(refreshStatus, 600);
      } else {
        mountTriggerButton();
      }
    },
    open: openDrawer,
    close: closeDrawer,
    refreshStatus: refreshStatus,
    diagnoseRun: function (runId) {
      openDrawer(
        "Diagnose Test Run #" + runId + ": give me a breakdown of Inbox vs Spam domains, SPF/DKIM/DMARC/ARC, SCL & Vade scores, and tell me what to fix or which clean domains are ready to push to Main App.",
        true
      );
    },
    auditSendPage: function () {
      openDrawer(
        "Audit the Subject, From Name, Headers, and Body currently on my Send Page for deliverability risks, spam triggers, and valid app [tags]. Suggest improvements and prepare a 1-click fill card if needed.",
        true
      );
    },
  };

  // Auto-init cleanly via script tag attributes (strict CSP safe — no inline scripts needed!)
  (function autoBootstrap() {
    const cur = document.currentScript;
    const appAttr = cur && cur.getAttribute("data-app");
    const apiAttr = cur && cur.getAttribute("data-api-base");
    if (!appAttr) return;
    const boot = function () {
      window.AIAgentDrawer.init({ app: appAttr, apiBase: apiAttr || undefined });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  })();
})();
