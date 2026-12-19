/** Unified AI Autopilot Hub — Autonomous Inbox Fixer, Opponent Analyzer & Drop Watchdog.
 *  Works natively in BOTH Main App (Pages['ai-autopilot']) and PMTA Pulse (window.PagesAutopilot).
 */
(function () {
  "use strict";

  const st = {
    appKind: "main_app", // 'main_app' | 'pmta_pulse'
    tab: "fixer",        // 'fixer' | 'opponents' | 'watchdog'
    models: [],
    defaultModel: "ds/deepseek-chat",
    mailboxes: [],
    drops: [],
    servers: [],
    officeAccounts: [],
    missions: [],
    activeMissionId: null,
    watchdog: null,
    pollTimer: null,
    container: null,
  };

  function apEsc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function apMd(raw) {
    let s = apEsc(raw || "");
    s = s.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, _l, c) => `<pre style="background:rgba(2,6,23,0.5);color:#e2e8f0;padding:9px;border-radius:8px;overflow:auto;font-size:11.5px;"><code>${c}</code></pre>`);
    s = s.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    return s.replace(/\r?\n/g, "<br>");
  }

  function apToast(msg, kind) {
    if (typeof window.toast === "function") { try { window.toast(msg, kind || "info"); return; } catch (_e) {} }
    if (typeof toast === "function") { try { toast(msg, kind === "ok" ? "ok" : (kind === "err" ? "err" : "info")); return; } catch (_e) {} }
    const box = document.getElementById("ap-banner-msg");
    if (box) {
      box.hidden = false;
      box.textContent = msg;
      box.style.color = kind === "err" ? "#ef4444" : (kind === "ok" ? "#10b981" : "inherit");
    }
  }

  function apiPrefix() {
    return st.appKind === "pmta_pulse" ? "/api/ai" : "/api/jm/ai";
  }

  async function apReq(fullPath, opts) {
    const method = String((opts && opts.method) || "GET").toUpperCase();
    const body = opts && opts.body;
    if (st.appKind === "pmta_pulse") {
      const pulseApi = (typeof API !== "undefined" && API && typeof API.req === "function") ? API : window.API;
      if (pulseApi) return pulseApi.req(fullPath, { method, body });
    }
    const fetchOpts = { method, credentials: "same-origin", headers: { "Content-Type": "application/json" } };
    if (body !== undefined) fetchOpts.body = JSON.stringify(body);
    const resp = await fetch(fullPath, fetchOpts);
    const data = await resp.json().catch(() => ({ ok: false, error: "HTTP " + resp.status }));
    if (!resp.ok) throw new Error((data && data.error) || ("HTTP " + resp.status));
    return data;
  }

  function stopPolling() {
    if (st.pollTimer) {
      clearInterval(st.pollTimer);
      st.pollTimer = null;
    }
  }

  function statusBadge(status) {
    const s = String(status || "").toLowerCase();
    const map = {
      running: ["#6366f1", "rgba(99,102,241,0.16)", "● Running"],
      waiting_approval: ["#10b981", "rgba(16,185,129,0.16)", "✓ Ready for 1-Click Approval"],
      completed: ["#10b981", "rgba(16,185,129,0.14)", "✓ Completed"],
      failed: ["#ef4444", "rgba(239,68,68,0.16)", "✕ Failed"],
      stopped: ["#f59e0b", "rgba(245,158,11,0.16)", "■ Stopped"],
    };
    const [fg, bg, lbl] = map[s] || ["#94a3b8", "rgba(148,163,184,0.16)", s || "unknown"];
    return `<span style="display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:11.5px;font-weight:700;color:${fg};background:${bg};">${lbl}</span>`;
  }

  async function loadBootstrap() {
    const aiBase = apiPrefix();
    const reqs = [
      apReq(`${aiBase}/status`).catch(() => ({ models: ["ds/deepseek-chat", "auto/best-chat"], default_model: "ds/deepseek-chat" })),
      apReq(`${aiBase}/autopilot/missions?limit=20`).catch(() => ({ missions: [], watchdog: null })),
    ];
    if (st.appKind === "pmta_pulse") {
      reqs.push(
        apReq("/api/mailboxes").catch(() => ({ mailboxes: [] })),
        apReq("/api/infrastructure/servers").catch(() => ({ servers: [] })),
        apReq("/api/office/accounts").catch(() => ({ accounts: [] }))
      );
    } else {
      reqs.push(
        apReq("/api/jm/test-mailboxes?active_only=1").catch(() => ({ mailboxes: [] })),
        apReq("/api/jm/mta-drops?limit=25").catch(() => []),
        apReq("/api/jm/mta-servers").catch(() => [])
      );
    }

    const res = await Promise.all(reqs);
    const aiSt = res[0] || {};
    const misRes = res[1] || {};
    st.models = (aiSt.models && aiSt.models.length) ? aiSt.models : ["ds/deepseek-chat", "auto/best-chat"];
    st.defaultModel = aiSt.default_model || st.models[0];
    st.missions = misRes.missions || [];
    st.watchdog = misRes.watchdog || null;
    if (!st.activeMissionId && st.missions.length) st.activeMissionId = st.missions[0].id;

    if (st.appKind === "pmta_pulse") {
      st.mailboxes = ((res[2] && res[2].mailboxes) || []).filter((m) => m.active !== false && m.protocol !== "none");
      st.servers = (res[3] && res[3].servers) || [];
      const allAccts = (res[4] && res[4].accounts) || [];
      st.officeAccounts = allAccts.filter((a) => {
        const lbl = String(a.account_label || a.warmup_status || "").toLowerCase();
        return (lbl === "warmed_up" || a.is_warmed_up === true) && !a.is_paused;
      });
    } else {
      st.mailboxes = ((res[2] && res[2].mailboxes) || []).filter((m) => m.active !== false && m.protocol !== "none");
      const rawDrops = res[3];
      st.drops = Array.isArray(rawDrops) ? rawDrops : (rawDrops && (rawDrops.rows || rawDrops.drops || rawDrops.items) || []);
      const rawSrvs = res[4];
      st.servers = Array.isArray(rawSrvs) ? rawSrvs : (rawSrvs && (rawSrvs.servers || rawSrvs.rows) || []);
    }
  }

  function renderModelOpts() {
    return st.models.slice(0, 30).map((m) => `<option value="${apEsc(m)}"${m === st.defaultModel ? " selected" : ""}>${apEsc(m)}</option>`).join("");
  }

  function renderMailboxChecks(prefix, defaultCheckFirst) {
    if (!st.mailboxes.length) {
      return `<div style="font-size:12px;opacity:0.75;">No active IMAP/POP3 mailboxes saved yet. Add or import them on <strong>Test Mailboxes</strong> first.</div>`;
    }
    return `<div style="display:flex;flex-wrap:wrap;gap:6px;">` + st.mailboxes.map((m, idx) => {
      const tag = m.isp_name || m.label || m.provider || "ISP";
      const proto = String(m.protocol || "imap").toUpperCase();
      return `<label style="display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:8px;border:1px solid var(--border,rgba(148,163,184,0.28));cursor:pointer;font-size:12px;">
        <input type="checkbox" class="${prefix}-mb-chk" value="${m.id}"${defaultCheckFirst && idx === 0 ? " checked" : ""} />
        <strong>${apEsc(tag)}</strong>
        <span style="opacity:0.75;font-size:11.5px;">${apEsc(m.email)}</span>
        <span style="font-size:10px;opacity:0.65;">${apEsc(proto)}</span>
      </label>`;
    }).join("") + `</div>`;
  }

  function renderActionCard(act, labelOverride) {
    if (!act || !act.id) return "";
    const isPending = act.status === "pending";
    const isExec = act.status === "executed";
    const isHigh = act.risk_level === "high";
    return `
      <div style="margin-top:10px;padding:12px 14px;border-radius:10px;border:1px solid ${isExec ? "rgba(16,185,129,0.55)" : (isHigh ? "rgba(245,158,11,0.6)" : "rgba(99,102,241,0.45)")};background:rgba(99,102,241,0.06);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13px;">${apEsc(labelOverride || act.title)}</strong>
          <span style="font-size:11px;font-weight:700;text-transform:uppercase;color:${isExec ? "#10b981" : (isHigh ? "#f59e0b" : "#818cf8")};">${apEsc(act.status)}</span>
        </div>
        <div style="font-size:12px;opacity:0.85;margin:4px 0 8px;">${apEsc(act.summary || "")}</div>
        <details style="font-size:11.5px;margin-bottom:8px;">
          <summary style="cursor:pointer;opacity:0.8;">Inspect exact parameters</summary>
          <pre style="margin:6px 0 0;padding:8px;border-radius:6px;background:rgba(2,6,23,0.45);color:#cbd5e1;max-height:170px;overflow:auto;font-size:11px;">${apEsc(JSON.stringify(act.payload || {}, null, 2))}</pre>
        </details>
        ${isPending ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-success btn-sm" style="background:#10b981;color:#fff;border:none;" data-ap-approve="${act.id}">&#10003; Approve &amp; Execute</button>
            <button type="button" class="btn btn-ghost btn-sm secondary sm" data-ap-cancel="${act.id}">&#10005; Cancel</button>
          </div>` : (isExec ? `<div style="color:#10b981;font-size:12px;font-weight:600;">&#10003; ${apEsc((act.result && act.result.message) || "Executed!")}</div>` : `<div style="font-size:12px;opacity:0.75;">${apEsc((act.result && act.result.error) || act.status)}</div>`)}
      </div>`;
  }

  function renderActiveMissionDetail() {
    const m = st.missions.find((x) => x.id === st.activeMissionId) || st.missions[0];
    if (!m) {
      return `<div style="padding:18px;text-align:center;opacity:0.7;font-size:12.5px;">No autopilot missions run yet. Launch an <strong>Inbox Fixer</strong> or <strong>Opponent Analyzer</strong> above!</div>`;
    }
    const steps = Array.isArray(m.steps) ? m.steps : [];
    const res = m.result || {};
    const isRunning = m.status === "running";

    let extraHtml = "";

    // Opponent Analyzer rich table + report
    if (m.mission_type === "opponent_analyzer" && res.opponents && res.opponents.length) {
      const stats = res.stats || {};
      const espPills = Object.entries(stats.esp_breakdown || {}).map(([k, v]) =>
        `<span style="padding:3px 9px;border-radius:999px;background:rgba(99,102,241,0.14);color:#818cf8;font-size:11.5px;font-weight:600;">${apEsc(k)}: ${v}</span>`
      ).join("");
      extraHtml += `
        <div style="margin-top:12px;">
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;align-items:center;">
            <strong style="font-size:12.5px;">ESP &amp; Infrastructure Breakdown:</strong>
            ${espPills}
            <span style="padding:3px 9px;border-radius:999px;background:rgba(16,185,129,0.14);color:#10b981;font-size:11.5px;font-weight:600;">List-Unsubscribe: ${stats.list_unsubscribe_pct || 0}%</span>
          </div>
          <div style="overflow-x:auto;margin-bottom:12px;">
            <table class="tbl" style="width:100%;border-collapse:collapse;font-size:11.5px;">
              <thead>
                <tr style="border-bottom:1px solid var(--border,rgba(148,163,184,0.22));">
                  <th style="text-align:left;padding:6px;">Placement</th>
                  <th style="text-align:left;padding:6px;">From &amp; Subject</th>
                  <th style="text-align:left;padding:6px;">ESP / IP</th>
                  <th style="text-align:left;padding:6px;">Auth &amp; Scores</th>
                  <th style="text-align:left;padding:6px;">Structure &amp; Msg-ID Pattern</th>
                </tr>
              </thead>
              <tbody>
                ${res.opponents.map((o) => {
                  const sig = o.signals || {};
                  const authTxt = [
                    sig.spf ? `SPF:${sig.spf}` : "",
                    sig.dkim ? `DKIM:${sig.dkim}${sig.dkim_domain ? "(" + sig.dkim_domain + ")" : ""}` : "",
                    sig.dmarc ? `DMARC:${sig.dmarc}` : "",
                    sig.scl != null ? `SCL:${sig.scl}` : "",
                    sig.vade_state ? `Vade:${sig.vade_state}` : "",
                  ].filter(Boolean).join(" · ") || "—";
                  return `<tr style="border-bottom:1px solid var(--border,rgba(148,163,184,0.14));">
                    <td style="padding:6px;white-space:nowrap;">
                      <span style="font-weight:700;color:${o.placement === "inbox" ? "#10b981" : "#ef4444"};">${apEsc((o.placement || "inbox").toUpperCase())}</span>
                      <div style="opacity:0.7;font-size:10.5px;">${apEsc(o.isp_name || "")}</div>
                    </td>
                    <td style="padding:6px;max-width:250px;">
                      <div style="font-weight:600;">${apEsc(o.from_name || o.from_domain || "")} &lt;${apEsc(o.from_domain || "")}&gt;</div>
                      <div style="opacity:0.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${apEsc(o.subject)}">${apEsc(o.subject || "(no subject)")}</div>
                    </td>
                    <td style="padding:6px;">
                      <div style="font-weight:600;">${apEsc(o.esp_detected || "")}</div>
                      <div style="font-family:monospace;font-size:10.5px;opacity:0.75;">${apEsc(o.sending_ip || "—")} ${o.sending_rdns ? "(" + apEsc(o.sending_rdns) + ")" : ""}</div>
                    </td>
                    <td style="padding:6px;font-size:11px;">${apEsc(authTxt)}</td>
                    <td style="padding:6px;font-size:11px;">
                      <div>${apEsc(o.content_type || "—")} · ${o.link_count || 0} links · ${o.image_count || 0} imgs${o.has_list_unsubscribe ? " · List-Unsub" : ""}</div>
                      <code style="font-size:10.5px;">${apEsc(o.mirrored_msgid_tag || "")}</code>
                    </td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
          ${res.summary_markdown ? `<div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border,rgba(148,163,184,0.22));background:rgba(15,23,42,0.18);font-size:12.5px;line-height:1.55;">${apMd(res.summary_markdown)}</div>` : ""}
          ${renderActionCard(res.approval_action)}
        </div>`;
    }

    // Inbox Fixer winning cards
    if (m.mission_type === "inbox_fixer" || m.mission_type === "office_inbox_fixer") {
      if (res.drop_approval_action) extraHtml += renderActionCard(res.drop_approval_action);
      if (res.push_approval_action) extraHtml += renderActionCard(res.push_approval_action);
      if (res.fill_approval_action) extraHtml += renderActionCard(res.fill_approval_action);
    }

    // Watchdog diagnosis
    if (m.mission_type === "drop_watchdog" && res.ai_diagnosis) {
      extraHtml += `<div style="margin-top:10px;padding:12px;border-radius:10px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.08);font-size:12.5px;line-height:1.5;">${apMd(res.ai_diagnosis)}</div>`;
    }

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        <div>
          <strong style="font-size:14px;">Mission #${m.id}: ${apEsc(m.title)}</strong>
          <span style="margin-left:8px;">${statusBadge(m.status)}</span>
        </div>
        ${isRunning ? `<button type="button" class="btn btn-danger btn-sm danger sm" id="ap-stop-mission" data-mid="${m.id}">&#9632; Stop Mission</button>` : ""}
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${steps.map((s) => {
          const icon = s.status === "ok" ? "&#10003;" : (s.status === "err" ? "&#10005;" : (s.status === "warn" ? "&#9888;" : "&#8987;"));
          const col = s.status === "ok" ? "#10b981" : (s.status === "err" ? "#ef4444" : (s.status === "warn" ? "#f59e0b" : "#818cf8"));
          return `<div style="padding:8px 10px;border-radius:8px;border-left:3px solid ${col};background:rgba(148,163,184,0.08);font-size:12px;">
            <div style="display:flex;justify-content:space-between;gap:8px;">
              <strong style="color:${col};">${icon} ${apEsc(s.title)}</strong>
              <span style="font-size:10.5px;opacity:0.65;">${apEsc(String(s.ts || "").slice(11, 19))} UTC</span>
            </div>
            ${s.detail ? `<div style="margin-top:3px;opacity:0.85;white-space:pre-wrap;font-size:11.5px;">${apEsc(s.detail)}</div>` : ""}
          </div>`;
        }).join("")}
      </div>
      ${extraHtml}
    `;
  }

  function renderTabBody() {
    if (st.tab === "fixer") {
      if (st.appKind === "pmta_pulse") {
        return `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:10px;">
            <div class="form-group field">
              <label>Office Sending Mode</label>
              <select id="ap-p-mode">
                <option value="smtp">Office 365 SMTP (via PowerMTA)</option>
                <option value="graph">Office 365 Graph API</option>
              </select>
            </div>
            <div class="form-group field">
              <label>Max Auto-Fix Attempts</label>
              <input id="ap-max-att" type="number" min="1" max="5" value="3" />
            </div>
            <div class="form-group field">
              <label>Wait per Attempt (sec)</label>
              <input id="ap-wait-sec" type="number" min="20" max="180" value="45" />
            </div>
            <div class="form-group field">
              <label>AI Model (OmniRoute)</label>
              <select id="ap-model">${renderModelOpts()}</select>
            </div>
          </div>
          <div class="form-group field" style="margin-bottom:10px;">
            <label>Warmed Up Office Accounts (non-warmed strictly blocked)</label>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${st.officeAccounts.length ? st.officeAccounts.map((a, idx) => `
                <label style="display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:8px;border:1px solid rgba(16,185,129,0.4);cursor:pointer;font-size:12px;">
                  <input type="checkbox" class="ap-oacct-chk" value="${a.id}"${idx === 0 ? " checked" : ""} />
                  <strong>${apEsc(a.name)}</strong> <span style="opacity:0.7;">(${a.domains_count || 0} doms)</span>
                </label>`).join("") : `<span style="color:#f59e0b;font-size:12px;">No Warmed Up Office accounts available.</span>`}
            </div>
          </div>
          <div class="form-group field" style="margin-bottom:10px;">
            <label>PowerMTA Servers</label>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${st.servers.map((s, idx) => `
                <label style="display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:8px;border:1px solid var(--border,rgba(148,163,184,0.28));cursor:pointer;font-size:12px;">
                  <input type="checkbox" class="ap-srv-chk" value="${s.id}"${idx === 0 ? " checked" : ""} />
                  <strong>${apEsc(s.name)}</strong> <span style="opacity:0.7;">${apEsc(s.main_ip || "")}</span>
                </label>`).join("")}
            </div>
          </div>
          <div class="form-group field" style="margin-bottom:10px;">
            <label>Seed Mailboxes (blank = all active)</label>
            ${renderMailboxChecks("ap-fix", false)}
          </div>
          <div class="form-group field" style="margin-bottom:10px;">
            <label>Starting Subject (optional)</label>
            <input id="ap-start-subj" type="text" placeholder="e.g. Account update [a_5] (AI will optimize automatically if Spam)" />
          </div>
          <button type="button" class="btn btn-primary" id="ap-launch-fixer">&#9654; Launch Autonomous Office Inbox Fixer</button>
        `;
      }

      // Main App Inbox Fixer -> 1-Click Drop Push
      const dropOpts = st.drops.slice(0, 25).map((d) =>
        `<option value="${d.id}">#${d.id} · ${apEsc(String(d.name || d.subject || "Drop").slice(0, 60))} (${apEsc(d.status || "")})</option>`
      ).join("");
      return `
        <div style="padding:9px 12px;border-radius:8px;background:rgba(99,102,241,0.08);border:1px solid rgba(99,102,241,0.25);font-size:12px;margin-bottom:12px;">
          <strong>How it works:</strong> Sends a real test to your selected ISP seed mailbox(es) &rarr; checks IMAP/POP3 placement &rarr; if Spam, AI reads the exact headers (Vade/SCL/SPF/DKIM/DMARC), rewrites Subject/From/Headers/Body preserving your real <code>[tags]</code>, and re-tests automatically &rarr; once it hits <strong>INBOX</strong>, pauses with a <strong>1-Click Approve &amp; Push Drop</strong> card!
        </div>
        <div class="field" style="margin-bottom:10px;">
          <label>1. Select Target ISP Seed Mailbox(es) to Test &amp; Verify *</label>
          ${renderMailboxChecks("ap-fix", true)}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:10px;">
          <div class="field">
            <label>2. Source Drop / Template (inherits Servers, VMTAs, List &amp; Offer) *</label>
            <select id="ap-src-drop">
              <option value="">— Pick a recent drop (or select servers below) —</option>
              ${dropOpts}
            </select>
          </div>
          <div class="field">
            <label>Target Drop Batch Start (after Inbox win)</label>
            <input id="ap-batch-start" type="number" min="0" value="0" />
          </div>
          <div class="field">
            <label>Target Drop Batch Count (0 = reuse source)</label>
            <input id="ap-batch-count" type="number" min="0" value="10000" />
          </div>
          <div class="field">
            <label>Max Auto-Fix Attempts (1–5)</label>
            <input id="ap-max-att" type="number" min="1" max="5" value="3" />
          </div>
          <div class="field">
            <label>Wait Before IMAP/POP3 Check (sec)</label>
            <input id="ap-wait-sec" type="number" min="12" max="90" value="22" />
          </div>
          <div class="field">
            <label>AI Model (OmniRoute)</label>
            <select id="ap-model">${renderModelOpts()}</select>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-bottom:12px;">
          <div class="field">
            <label>Starting Subject Override (optional — blank uses Source Drop)</label>
            <input id="ap-start-subj" type="text" placeholder="Leave blank to start from Source Drop's Subject" />
          </div>
          <div class="field">
            <label>Starting From Name Override (optional)</label>
            <input id="ap-start-from" type="text" placeholder="Leave blank to start from Source Drop's From Name" />
          </div>
        </div>
        <button type="button" id="ap-launch-fixer">&#9654; Launch Autonomous Inbox Fixer</button>
      `;
    }

    if (st.tab === "opponents") {
      return `
        <div style="padding:9px 12px;border-radius:8px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.28);font-size:12px;margin-bottom:12px;">
          <strong>Opponent Intelligence Spy:</strong> Scans INBOX of your saved seed mailboxes in <strong>read-only mode</strong> (never marks or deletes anything) and/or analyzes raw competitor emails you paste. Extracts their ESP, IP, rDNS, SPF/DKIM/DMARC, SCL, Vade, Message-ID pattern &amp; HTML layout, then generates a <strong>1-Click Cloned Blueprint</strong> using your app <code>[tags]</code>!
        </div>
        <div class="form-group field" style="margin-bottom:10px;">
          <label>Option A — Scan Saved Seed Mailboxes (INBOX)</label>
          ${renderMailboxChecks("ap-opp", true)}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:10px;">
          <div class="form-group field">
            <label>Keyword / Brand Filter (optional)</label>
            <input id="ap-opp-kw" type="text" placeholder="e.g. McAfee, insurance, loan (or blank = all)" />
          </div>
          <div class="form-group field">
            <label>Emails per Mailbox (1–15)</label>
            <input id="ap-opp-limit" type="number" min="1" max="15" value="8" />
          </div>
          <div class="form-group field">
            <label>AI Model (OmniRoute)</label>
            <select id="ap-opp-model">${renderModelOpts()}</select>
          </div>
          <div class="form-group field" style="justify-content:flex-end;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-top:18px;">
              <input id="ap-opp-spam" type="checkbox" /> Also scan Spam folder (compare Inbox vs Spam)
            </label>
          </div>
        </div>
        <div class="form-group field" style="margin-bottom:12px;">
          <label>Option B — Or Paste Raw Opponent Email Source (.eml / Show Original — separate multiple with =====)</label>
          <textarea id="ap-opp-raw" rows="6" style="font-family:monospace;font-size:11.5px;" placeholder="Optional: paste full raw opponent headers + HTML body here…"></textarea>
        </div>
        <button type="button" class="btn btn-primary" id="ap-launch-opp">&#128269; Scan &amp; Reverse-Engineer Opponents</button>
      `;
    }

    // Watchdog tab (Main App)
    const wd = st.watchdog || { enabled: false, max_bounce_pct: 12, min_sent_threshold: 300, auto_pause: true, interval_sec: 120 };
    return `
      <div style="padding:9px 12px;border-radius:8px;background:rgba(245,158,11,0.09);border:1px solid rgba(245,158,11,0.3);font-size:12px;margin-bottom:12px;">
        <strong>Autonomous Drop Watchdog:</strong> Runs quietly in the background while drops are sending. If hard bounces exceed your limit, it <strong>auto-pauses the drop immediately</strong> and logs an AI root-cause diagnosis!
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:10px;">
        <div class="field">
          <label>Max Hard Bounce % Threshold</label>
          <input id="ap-wd-maxb" type="number" step="0.5" min="1" max="90" value="${apEsc(wd.max_bounce_pct)}" />
        </div>
        <div class="field">
          <label>Minimum Sent Before Checking</label>
          <input id="ap-wd-mins" type="number" min="10" max="100000" value="${apEsc(wd.min_sent_threshold)}" />
        </div>
        <div class="field">
          <label>Check Interval (seconds)</label>
          <input id="ap-wd-int" type="number" min="30" max="3600" value="${apEsc(wd.interval_sec)}" />
        </div>
      </div>
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:12px;font-size:12.5px;">
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input id="ap-wd-enabled" type="checkbox"${wd.enabled ? " checked" : ""} /> <strong>Enable Background Watchdog</strong>
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input id="ap-wd-autopause" type="checkbox"${wd.auto_pause !== false ? " checked" : ""} /> Auto-Pause Drop when bounce limit hit
        </label>
      </div>
      ${wd.last_summary ? `<div style="font-size:12px;opacity:0.8;margin-bottom:10px;">Last sweep: ${apEsc(wd.last_summary)}</div>` : ""}
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" id="ap-wd-save">Save Watchdog Settings</button>
        <button type="button" class="secondary sm" id="ap-wd-run-now">&#9654; Run Watchdog Sweep Now</button>
      </div>
    `;
  }

  function renderFullHtml() {
    const tabBtnStyle = (active) => active
      ? "background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;border-color:transparent;"
      : "";
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <div>
          <h2 style="margin:0;">&#9889; AI Autopilot Hub</h2>
          <p style="margin:3px 0 0;font-size:12.5px;opacity:0.75;">Autonomous Inbox Fixer (auto-test &rarr; rewrite &rarr; 1-click push), Opponent Intelligence Spy${st.appKind === "main_app" ? ", and Drop Watchdog" : ""}.</p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm secondary sm" id="ap-refresh-all">&#8635; Refresh</button>
      </div>
      <div id="ap-banner-msg" hidden style="margin-bottom:10px;font-size:12.5px;font-weight:600;"></div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <button type="button" class="btn btn-ghost btn-sm secondary sm" data-ap-tab="fixer" style="${tabBtnStyle(st.tab === "fixer")}">&#127919; Inbox Fixer &amp; ${st.appKind === "pmta_pulse" ? "Push to Main App" : "Drop Push"}</button>
        <button type="button" class="btn btn-ghost btn-sm secondary sm" data-ap-tab="opponents" style="${tabBtnStyle(st.tab === "opponents")}">&#128373; Opponent Analyzer</button>
        ${st.appKind === "main_app" ? `<button type="button" class="btn btn-ghost btn-sm secondary sm" data-ap-tab="watchdog" style="${tabBtnStyle(st.tab === "watchdog")}">&#128737; Drop Watchdog</button>` : ""}
      </div>

      <div class="card" style="margin-bottom:14px;" id="ap-form-card">
        ${renderTabBody()}
      </div>

      <div style="display:grid;grid-template-columns:minmax(220px,280px) 1fr;gap:14px;align-items:start;" id="ap-missions-grid">
        <div class="card" style="padding:12px;">
          <div style="font-weight:700;font-size:13px;margin-bottom:8px;">Missions (${st.missions.length})</div>
          <div id="ap-mission-list" style="display:flex;flex-direction:column;gap:6px;max-height:520px;overflow-y:auto;">
            ${st.missions.length ? st.missions.map((m) => `
              <button type="button" data-ap-select="${m.id}" style="text-align:left;padding:8px 9px;border-radius:8px;border:1px solid ${m.id === st.activeMissionId ? "#6366f1" : "var(--border,rgba(148,163,184,0.22))"};background:${m.id === st.activeMissionId ? "rgba(99,102,241,0.14)" : "transparent"};color:inherit;cursor:pointer;">
                <div style="font-size:12px;font-weight:600;margin-bottom:3px;">#${m.id} · ${apEsc(m.title)}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;">
                  ${statusBadge(m.status)}
                </div>
              </button>`).join("") : `<div style="font-size:12px;opacity:0.7;">No missions yet.</div>`}
          </div>
        </div>
        <div class="card" id="ap-mission-detail">
          ${renderActiveMissionDetail()}
        </div>
      </div>
    `;
  }

  function ensurePollingIfRunning() {
    const anyRunning = st.missions.some((m) => m.status === "running");
    if (!anyRunning) {
      stopPolling();
      return;
    }
    if (st.pollTimer) return;
    st.pollTimer = setInterval(async () => {
      if (!document.getElementById("ap-mission-detail")) {
        stopPolling();
        return;
      }
      try {
        const res = await apReq(`${apiPrefix()}/autopilot/missions?limit=20`);
        st.missions = res.missions || [];
        if (res.watchdog) st.watchdog = res.watchdog;
        const det = document.getElementById("ap-mission-detail");
        if (det) det.innerHTML = renderActiveMissionDetail();
        const listEl = document.getElementById("ap-mission-list");
        if (listEl) {
          listEl.innerHTML = st.missions.map((m) => `
            <button type="button" data-ap-select="${m.id}" style="text-align:left;padding:8px 9px;border-radius:8px;border:1px solid ${m.id === st.activeMissionId ? "#6366f1" : "var(--border,rgba(148,163,184,0.22))"};background:${m.id === st.activeMissionId ? "rgba(99,102,241,0.14)" : "transparent"};color:inherit;cursor:pointer;">
              <div style="font-size:12px;font-weight:600;margin-bottom:3px;">#${m.id} · ${apEsc(m.title)}</div>
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;">${statusBadge(m.status)}</div>
            </button>`).join("");
        }
        if (!st.missions.some((m) => m.status === "running")) stopPolling();
      } catch (_e) {}
    }, 2500);
  }

  function paint() {
    if (!st.container) return;
    st.container.innerHTML = renderFullHtml();
    bindContainerEvents(st.container);
    ensurePollingIfRunning();
  }

  function bindContainerEvents(root) {
    if (!root || root.dataset.apEventsBound === "1") return;
    root.dataset.apEventsBound = "1";

    root.addEventListener("click", async (e) => {
      const tabBtn = e.target.closest("[data-ap-tab]");
      if (tabBtn) {
        st.tab = tabBtn.getAttribute("data-ap-tab");
        paint();
        return;
      }
      const selBtn = e.target.closest("[data-ap-select]");
      if (selBtn) {
        st.activeMissionId = Number(selBtn.getAttribute("data-ap-select"));
        paint();
        return;
      }
      if (e.target.closest("#ap-refresh-all")) {
        await loadBootstrap();
        paint();
        return;
      }
      const stopBtn = e.target.closest("#ap-stop-mission");
      if (stopBtn) {
        const mid = Number(stopBtn.getAttribute("data-mid"));
        stopBtn.disabled = true;
        await apReq(`${apiPrefix()}/autopilot/missions/${mid}/stop`, { method: "POST", body: {} });
        apToast("Stop signal sent to mission #" + mid, "info");
        await loadBootstrap();
        paint();
        return;
      }

      // Approve / Cancel cards directly inside mission view
      const appBtn = e.target.closest("[data-ap-approve]");
      if (appBtn) {
        const aid = Number(appBtn.getAttribute("data-ap-approve"));
        appBtn.disabled = true;
        appBtn.textContent = "Executing…";
        try {
          const resp = await apReq(`${apiPrefix()}/actions/${aid}/approve`, { method: "POST", body: {} });
          if (resp.client_apply) {
            const ca = resp.client_apply;
            const applyFields = () => {
              const setF = (id, v) => { const el = document.getElementById(id); if (el && v != null) { el.value = String(v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; } return false; };
              let hit = false;
              if (ca.target === "main_app_send_page") {
                hit = setF("send-subject", ca.subject) || setF("send-from-name", ca.from_name) || setF("send-headers", ca.headers) || setF("send-body", ca.body_html) || hit;
              } else if (ca.target === "pmta_pulse_editor") {
                hit = setF("pt-subject", ca.subject) || setF("pt-header-format", ca.headers) || setF("pt-body", ca.body_html) || hit;
              }
              return hit;
            };
            if (!applyFields()) {
              if (st.appKind === "main_app" && typeof navigate === "function") {
                await navigate("send-page");
                setTimeout(applyFields, 500);
              } else if (st.appKind === "pmta_pulse" && window.App && typeof window.App.go === "function") {
                await window.App.go("runner");
                setTimeout(applyFields, 500);
              }
            }
          }
          apToast(resp.message || "Approved & executed!", "ok");
          await loadBootstrap();
          paint();
        } catch (err) {
          apToast(err.message || String(err), "err");
          appBtn.disabled = false;
          appBtn.textContent = "✓ Approve & Execute";
        }
        return;
      }

      const canBtn = e.target.closest("[data-ap-cancel]");
      if (canBtn) {
        const aid = Number(canBtn.getAttribute("data-ap-cancel"));
        canBtn.disabled = true;
        await apReq(`${apiPrefix()}/actions/${aid}/cancel`, { method: "POST", body: {} });
        apToast("Action cancelled.", "info");
        await loadBootstrap();
        paint();
        return;
      }

      // Launch Inbox Fixer
      if (e.target.closest("#ap-launch-fixer")) {
        const btn = document.getElementById("ap-launch-fixer");
        const mbIds = Array.from(root.querySelectorAll(".ap-fix-mb-chk:checked")).map((c) => Number(c.value));
        const maxAtt = Number(document.getElementById("ap-max-att")?.value || 3);
        const waitSec = Number(document.getElementById("ap-wait-sec")?.value || 25);
        const model = document.getElementById("ap-model")?.value || st.defaultModel;
        const subject = (document.getElementById("ap-start-subj")?.value || "").trim();

        let payload;
        if (st.appKind === "pmta_pulse") {
          const acctIds = Array.from(root.querySelectorAll(".ap-oacct-chk:checked")).map((c) => Number(c.value));
          const srvIds = Array.from(root.querySelectorAll(".ap-srv-chk:checked")).map((c) => Number(c.value));
          const mode = document.getElementById("ap-p-mode")?.value || "smtp";
          if (!acctIds.length) return apToast("Select at least one Warmed Up Office account.", "err");
          if (mode === "smtp" && !srvIds.length) return apToast("Select at least one PowerMTA server.", "err");
          payload = { mode, account_ids: acctIds, server_ids: srvIds, mailbox_ids: mbIds, max_attempts: maxAtt, wait_sec: waitSec, model, subject: subject || undefined };
        } else {
          const srcId = document.getElementById("ap-src-drop")?.value || "";
          const bStart = Number(document.getElementById("ap-batch-start")?.value || 0);
          const bCount = Number(document.getElementById("ap-batch-count")?.value || 0);
          const fromName = (document.getElementById("ap-start-from")?.value || "").trim();
          if (!mbIds.length) return apToast("Check at least one saved ISP seed mailbox.", "err");
          if (!srcId) return apToast("Select a Source Drop / Template to inherit validated servers & VMTAs.", "err");
          const firstMb = st.mailboxes.find((m) => m.id === mbIds[0]);
          payload = {
            isp: (firstMb && (firstMb.isp_name || firstMb.label)) || "ISP",
            mailbox_ids: mbIds,
            source_process_id: Number(srcId),
            batch_start: bStart,
            batch_count: bCount,
            max_attempts: maxAtt,
            wait_sec: waitSec,
            model,
            subject: subject || undefined,
            from_name: fromName || undefined,
          };
        }
        btn.disabled = true;
        try {
          const res = await apReq(`${apiPrefix()}/autopilot/inbox-fixer`, { method: "POST", body: payload });
          if (res.mission) st.activeMissionId = res.mission.id;
          apToast("Autonomous Inbox Fixer launched!", "ok");
          await loadBootstrap();
          paint();
        } catch (err) {
          apToast(err.message || String(err), "err");
          btn.disabled = false;
        }
        return;
      }

      // Launch Opponent Analyzer
      if (e.target.closest("#ap-launch-opp")) {
        const btn = document.getElementById("ap-launch-opp");
        const mbIds = Array.from(root.querySelectorAll(".ap-opp-mb-chk:checked")).map((c) => Number(c.value));
        const raw = (document.getElementById("ap-opp-raw")?.value || "").trim();
        if (!mbIds.length && !raw) return apToast("Check at least one seed mailbox OR paste raw opponent email source.", "err");
        const firstMb = mbIds.length ? st.mailboxes.find((m) => m.id === mbIds[0]) : null;
        const payload = {
          isp: (firstMb && (firstMb.isp_name || firstMb.label)) || "",
          mailbox_ids: mbIds,
          raw_emails: raw,
          keyword: (document.getElementById("ap-opp-kw")?.value || "").trim(),
          limit: Number(document.getElementById("ap-opp-limit")?.value || 8),
          include_spam: Boolean(document.getElementById("ap-opp-spam")?.checked),
          model: document.getElementById("ap-opp-model")?.value || st.defaultModel,
        };
        btn.disabled = true;
        try {
          const res = await apReq(`${apiPrefix()}/autopilot/opponent-analyzer`, { method: "POST", body: payload });
          if (res.mission) st.activeMissionId = res.mission.id;
          apToast("Opponent Analyzer started! Scanning INBOX & reverse-engineering…", "ok");
          await loadBootstrap();
          paint();
        } catch (err) {
          apToast(err.message || String(err), "err");
          btn.disabled = false;
        }
        return;
      }

      // Save Watchdog Settings
      if (e.target.closest("#ap-wd-save")) {
        try {
          const res = await apReq("/api/jm/ai/autopilot/watchdog", {
            method: "POST",
            body: {
              enabled: Boolean(document.getElementById("ap-wd-enabled")?.checked),
              max_bounce_pct: Number(document.getElementById("ap-wd-maxb")?.value || 12),
              min_sent_threshold: Number(document.getElementById("ap-wd-mins")?.value || 300),
              auto_pause: Boolean(document.getElementById("ap-wd-autopause")?.checked),
              interval_sec: Number(document.getElementById("ap-wd-int")?.value || 120),
            },
          });
          st.watchdog = res.watchdog;
          apToast("Drop Watchdog settings saved!", "ok");
          paint();
        } catch (err) {
          apToast(err.message || String(err), "err");
        }
        return;
      }

      // Run Watchdog Now
      if (e.target.closest("#ap-wd-run-now")) {
        const btn = document.getElementById("ap-wd-run-now");
        btn.disabled = true;
        try {
          const res = await apReq("/api/jm/ai/autopilot/watchdog/run-now", { method: "POST", body: {} });
          apToast(res.summary || "Watchdog sweep complete!", "ok");
          await loadBootstrap();
          paint();
        } catch (err) {
          apToast(err.message || String(err), "err");
        } finally {
          btn.disabled = false;
        }
      }
    });
  }

  // Export for Main App (Pages['ai-autopilot'])
  if (typeof window !== "undefined") {
    const attachMain = () => {
      const reg = window.Pages || (typeof Pages !== "undefined" ? Pages : null);
      if (!reg) return;
      reg["ai-autopilot"] = async function () {
        st.appKind = "main_app";
        stopPolling();
        await loadBootstrap();
        setTimeout(() => {
          const pc = document.getElementById("page-content");
          if (pc) {
            st.container = pc;
            bindContainerEvents(pc);
            ensurePollingIfRunning();
          }
        }, 0);
        return renderFullHtml();
      };
    };
    attachMain();

    // Export for PMTA Pulse (window.PagesAutopilot)
    window.PagesAutopilot = {
      async render(container) {
        st.appKind = "pmta_pulse";
        st.tab = st.tab === "watchdog" ? "fixer" : st.tab;
        st.container = container;
        stopPolling();
        await loadBootstrap();
        paint();
      },
    };
  }
})();
