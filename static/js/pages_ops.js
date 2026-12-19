/* Operations Pages: Test History & Logs, Mailboxes + Schedules + Settings (Tabbed) */

const PagesOps = {
  historyState: { page: 1, q: "", status: "", server_id: "", provider: "", run_id: "" },
  settingsTab: "mailboxes",

  viewRunInHistory(runId) {
    this.historyState = { page: 1, q: "", status: "", server_id: "", provider: "", run_id: String(runId) };
    App.go("history");
  },

  /* =========================================================================
     HISTORY & DETAILED LOGS (with inline filtered Excel export)
     ========================================================================= */
  async renderHistory(container) {
    PagesCore.stopTimers();
    const srvRes = await API.get("/api/infrastructure/servers");
    const servers = srvRes.servers || [];
    const st = this.historyState;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div><div class="card-title">Test History &amp; Full Transaction Logs</div><div class="card-sub">Search by IP, server, VMTA, Message-ID, SMTP code, or DSN · Click any row for full logs</div></div>
          <div style="display:flex;gap:8px;align-items:center;">
            ${st.run_id ? `<span class="badge badge-blue">Run #${esc(st.run_id)} <button class="btn btn-ghost btn-sm" style="margin-left:6px;padding:1px 6px;" id="hist-clear-run">×</button></span>` : ""}
            <button class="btn btn-success btn-sm" id="h-export">Export Filtered Excel</button>
          </div>
        </div>
        <div class="filter-bar">
          <div class="field" style="flex:2;"><label>Search (IP, Server, VMTA, Message-ID, Code, Email)</label><input type="text" id="h-q" value="${esc(st.q)}" placeholder="e.g. 550, 5.1.1, vsys01, gmail..."></div>
          <div class="field"><label>Server</label>
            <select id="h-srv">
              <option value="">All Servers</option>
              ${servers.map((s) => `<option value="${s.id}" ${String(st.server_id) === String(s.id) ? "selected" : ""}>${esc(s.name)}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>Status</label>
            <select id="h-status">
              <option value="">All Statuses</option>
              ${Object.entries(STATUS_META).slice(0, 14).map(([k, v]) => `<option value="${k}" ${st.status === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>Provider</label><input type="text" id="h-prov" value="${esc(st.provider)}" placeholder="gmail, outlook..."></div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-primary" id="h-search">Search</button>
            <button class="btn btn-ghost" id="h-reset">Reset</button>
          </div>
        </div>
        <div id="h-table"></div>
        <div id="h-pager" style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;"></div>
      </div>
    `;

    const load = async () => {
      const qs = new URLSearchParams({ page: String(this.historyState.page), per_page: "50" });
      ["q", "status", "server_id", "provider", "run_id"].forEach((k) => {
        if (this.historyState[k]) qs.set(k, this.historyState[k]);
      });
      const res = await API.get(`/api/tests/items?${qs.toString()}`);
      const items = res.items || [];
      document.getElementById("h-table").innerHTML = items.length ? `
        <div class="table-wrap hist-table-wrap"><table class="hist-table">
          <thead><tr><th>Test ID</th><th>Date</th><th>Server</th><th>VMTA / User</th><th>Sending IP</th><th>Destination</th><th>SMTP</th><th>Status &amp; Inspect</th><th>DSN / Reason</th></tr></thead>
          <tbody>
            ${items.map((it) => `
              <tr class="clickable-row" onclick="openTestItemDetail(${it.id})">
                <td class="mono hist-clip" style="max-width:130px;" title="${esc(it.test_uid)}">${esc(it.test_uid)}</td>
                <td style="white-space:nowrap;">${fmtDate(it.created_at)}</td>
                <td style="white-space:nowrap;"><b>${esc(it.server_name)}</b></td>
                <td class="mono hist-clip" style="max-width:185px;" title="${esc(it.smtp_user || it.vmta_name)}">${esc(it.smtp_user || it.vmta_name)}</td>
                <td class="mono" style="white-space:nowrap;">${esc(it.sending_ip)}</td>
                <td class="mono hist-clip" style="max-width:190px;" title="${esc(it.destination_email)} (${esc(it.destination_provider)})">${esc(it.destination_email)} <span class="badge badge-gray" style="font-size:10px;padding:1px 5px;">${esc(it.destination_provider)}</span></td>
                <td class="mono" style="white-space:nowrap;">${esc(it.smtp_code || "—")}${it.enhanced_status_code ? ` <span style="opacity:.7">${esc(it.enhanced_status_code)}</span>` : ""}</td>
                <td style="white-space:nowrap;">
                  <div style="display:inline-flex;gap:4px;align-items:center;flex-wrap:nowrap;">
                    ${statusBadge(it.status)}${it.mailbox_evidence ? ` ${sclBadgeHtml(it.mailbox_evidence)} ${vadeBadgeHtml(it.mailbox_evidence, true)}` : ""}
                    ${it.mailbox_verified ? `
                      <button type="button" class="btn btn-ghost btn-sm hist-act" title="View Header" onclick="event.stopPropagation();openPulseEmailInspect(${it.id}, 'header')">Hdr</button>
                      <button type="button" class="btn btn-ghost btn-sm hist-act" title="View Body" onclick="event.stopPropagation();openPulseEmailInspect(${it.id}, 'body')">Body</button>
                      <button type="button" class="btn btn-ghost btn-sm hist-act" title="View Full Source" onclick="event.stopPropagation();openPulseEmailInspect(${it.id}, 'source')">Raw</button>
                    ` : ""}
                    ${(it.destination_mailbox_id || it.destination_email) ? `<button type="button" class="btn btn-ghost btn-sm hist-act" data-mb-id="${Number(it.destination_mailbox_id || 0)}" data-mb-email="${esc(it.destination_email || "")}" data-mb-folder="${esc(it.mailbox_folder || "")}" onclick="event.stopPropagation();openPulseMailboxViewer(Number(this.dataset.mbId||0),{email:this.dataset.mbEmail||'',folder:this.dataset.mbFolder||''})" title="Open live IMAP mailbox for ${esc(it.destination_email || "")}">📬</button>` : ""}
                  </div>
                </td>
                <td class="mono hist-clip" style="max-width:210px;color:var(--text-muted);" title="${esc(it.dsn_raw || it.bounce_reason || it.error_log)}">${esc(it.dsn_raw || it.bounce_reason || it.error_log || (it.mailbox_folder ? `Folder: ${it.mailbox_folder}` : "—"))}</td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>` : `<div style="color:var(--text-muted);padding:12px;">No test records match your filters.</div>`;

      const totalPages = Math.max(1, Math.ceil((res.total || 0) / (res.per_page || 50)));
      document.getElementById("h-pager").innerHTML = `
        <span style="font-size:12px;color:var(--text-muted);">Showing ${items.length} of ${fmtNum(res.total)} tests (Page ${res.page} of ${totalPages})</span>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-ghost btn-sm" ${res.page <= 1 ? "disabled" : ""} id="h-prev">Prev</button>
          <button class="btn btn-ghost btn-sm" ${res.page >= totalPages ? "disabled" : ""} id="h-next">Next</button>
        </div>
      `;
      document.getElementById("h-prev")?.addEventListener("click", () => { this.historyState.page--; load(); });
      document.getElementById("h-next")?.addEventListener("click", () => { this.historyState.page++; load(); });
    };

    document.getElementById("h-search").onclick = () => {
      this.historyState.page = 1;
      this.historyState.q = document.getElementById("h-q").value.trim();
      this.historyState.server_id = document.getElementById("h-srv").value;
      this.historyState.status = document.getElementById("h-status").value;
      this.historyState.provider = document.getElementById("h-prov").value.trim();
      load();
    };
    document.getElementById("h-reset").onclick = () => {
      this.historyState = { page: 1, q: "", status: "", server_id: "", provider: "", run_id: "" };
      this.renderHistory(container);
    };
    document.getElementById("h-export").onclick = () => {
      const qs = new URLSearchParams({ report_type: "all" });
      ["status", "server_id", "provider", "run_id"].forEach((k) => { if (this.historyState[k]) qs.set(k, this.historyState[k]); });
      window.open(`/api/reports/excel?${qs.toString()}`, "_blank");
    };
    document.getElementById("hist-clear-run")?.addEventListener("click", () => {
      this.historyState.run_id = "";
      this.renderHistory(container);
    });
    await load();
  },

  /* =========================================================================
     MAILBOXES, SCHEDULES & SETTINGS (Clean Combined Page)
     ========================================================================= */
  async renderMailboxesAndSettings(container) {
    PagesCore.stopTimers();
    container.innerHTML = `
      <div class="tabs" id="ms-tabs">
        <button class="tab-btn ${this.settingsTab === "mailboxes" ? "active" : ""}" data-tab="mailboxes">Test Mailboxes (IMAP / POP3)</button>
        <button class="tab-btn ${this.settingsTab === "schedules" ? "active" : ""}" data-tab="schedules">Automated Schedules</button>
        <button class="tab-btn ${this.settingsTab === "settings" ? "active" : ""}" data-tab="settings">Telegram, Limits &amp; Password</button>
      </div>
      <div id="ms-body"></div>
    `;
    document.querySelectorAll("#ms-tabs .tab-btn").forEach((b) => {
      b.onclick = () => {
        this.settingsTab = b.dataset.tab;
        this.renderMailboxesAndSettings(container);
      };
    });
    const body = document.getElementById("ms-body");
    if (this.settingsTab === "mailboxes") await this._renderMailboxes(body);
    else if (this.settingsTab === "schedules") await this._renderSchedules(body);
    else await this._renderSettings(body);
  },

  async _renderMailboxes(container) {
    const [mbRes, defRes] = await Promise.all([
      API.get("/api/mailboxes"),
      API.get("/api/mailboxes/provider-defaults"),
    ]);
    const mailboxes = mbRes.mailboxes || [];
    const defaults = defRes.defaults || {};
    const domainPresets = defRes.domain_presets || {};
    const presetList = Object.values(domainPresets);

    const mainHubUrl = (location.origin || '').replace('pulse.', '') + '/#mailboxes-hub';
    container.innerHTML = `
      <div class="card" style="margin-bottom:14px;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;border-left:4px solid var(--primary,#3b82f6);">
        <div>
          <div style="font-weight:800;font-size:13.5px;">📬 Auto-Synced with Main App Master Mailboxes</div>
          <div style="font-size:12px;color:var(--text-muted);">Seeds, credentials, and Direct/Residential Proxy routing are managed centrally in Main App <b>Mailboxes</b> and synced automatically here without breaking test history.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-success btn-sm" id="mb-sync-main-btn">🔄 Sync from Main App Now</button>
          <a class="btn btn-primary btn-sm" href="${mainHubUrl}" target="_blank" rel="noopener">Manage Seeds &amp; Proxies in Main App ↗</a>
        </div>
      </div>
      <div class="grid grid-2">
        <div class="card">
          <div class="card-header"><div><div class="card-title" id="mb-form-title">Add Test Destination Mailbox</div><div class="card-sub">Configure owned IMAP or POP3 mailboxes for placement verification · Domain IMAP/POP3 settings are automatically remembered</div></div></div>
          <input type="hidden" id="mb-id" value="">
          <div class="grid grid-2">
            <div class="form-group">
              <label>Mailbox Email *</label>
              <input type="email" id="mb-email" placeholder="seed@yourdomain.com">
              <div id="mb-domain-hint" style="font-size:11.5px;margin-top:4px;min-height:16px;"></div>
            </div>
            <div class="form-group"><label>Label</label><input type="text" id="mb-label" placeholder="e.g. Gmail Seed #1"></div>
          </div>
          <div class="grid grid-2">
            <div class="form-group"><label>Provider</label>
              <select id="mb-provider">${Object.keys(defaults).map((p) => `<option value="${p}">${p.toUpperCase()}</option>`).join("")}</select>
            </div>
            <div class="form-group"><label>Verification Protocol</label>
              <select id="mb-protocol">
                <option value="imap">IMAP (Inbox &amp; Spam Verification)</option>
                <option value="pop3">POP3 (Inbox Verification — e.g. Juno, NetZero)</option>
                <option value="none">None (SMTP Acceptance Only)</option>
              </select>
            </div>
          </div>
          <div id="mb-imap-fields">
            <div class="grid grid-3">
              <div class="form-group"><label id="mb-host-lbl">IMAP Host</label><input type="text" id="mb-host"></div>
              <div class="form-group"><label id="mb-port-lbl">IMAP Port</label><input type="number" id="mb-port" value="993"></div>
              <div class="form-group"><label>SSL</label><select id="mb-ssl"><option value="true" selected>SSL (993)</option><option value="false">STARTTLS</option></select></div>
            </div>
            <div class="grid grid-2">
              <div class="form-group"><label id="mb-user-lbl">IMAP Username</label><input type="text" id="mb-user" placeholder="Blank = email"></div>
              <div class="form-group"><label id="mb-pass-lbl">IMAP Password / App Password</label><input type="password" id="mb-pass"></div>
            </div>
            <div class="grid grid-2" id="mb-folders-row">
              <div class="form-group"><label>Inbox Folder</label><input type="text" id="mb-inbox" value="INBOX"></div>
              <div class="form-group"><label>Spam / Junk Folder</label><input type="text" id="mb-spam" value="Spam"></div>
            </div>
            <div id="mb-pop3-note" class="hidden" style="font-size:12px;color:var(--text-muted);margin:-4px 0 12px;">POP3 checks INBOX automatically (POP3 servers do not expose Spam/Junk folders).</div>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-primary" id="mb-save">Save Mailbox</button>
            <button class="btn btn-ghost hidden" id="mb-cancel-edit">Cancel</button>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">Saved Test Mailboxes (${mailboxes.length})</div></div>
          ${mailboxes.length ? `
            <div class="table-wrap"><table>
              <thead><tr><th>Mailbox</th><th>Provider</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${mailboxes.map((m) => `
                  <tr>
                    <td><b>${esc(m.label || m.email)}</b><div class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc(m.email)}</div></td>
                    <td><span class="badge badge-blue">${esc(m.provider)}</span>${m.connection_mode === "proxy" && m.proxy_host ? `<div style="margin-top:3px;"><span class="badge badge-amber" title="${esc(m.proxy_host + ":" + (m.proxy_port||""))}">🛡️ ${esc(m.proxy_label || m.proxy_host)}</span></div>` : `<div style="margin-top:3px;font-size:10.5px;color:var(--text-muted);">🖥️ Direct IP</div>`}</td>
                    <td>${m.protocol === "none" ? `<span class="badge badge-gray">SMTP-only</span>` : (m.last_check_ok === true ? `<span class="badge badge-green">${m.protocol === "pop3" ? "POP3 OK" : "IMAP OK"}</span>` : (m.last_check_ok === false ? `<span class="badge badge-red">Failed</span>` : `<span class="badge badge-amber">Unchecked</span>`))}</td>
                    <td style="white-space:nowrap;">
                      ${m.protocol !== "none" ? `<button type="button" class="btn btn-primary btn-sm" onclick="openPulseMailboxViewer(${m.id})" title="Open live IMAP mailbox popup">📬 Open</button> ` : ""}<button class="btn btn-success btn-sm" onclick="PagesOps.testMailbox(${m.id})">Verify</button>
                      <button class="btn btn-ghost btn-sm" onclick='PagesOps.editMailbox(${JSON.stringify(m).replace(/'/g, "&#39;")})'>Edit</button>
                      <button class="btn btn-danger btn-sm" onclick="PagesOps.deleteMailbox(${m.id})">Del</button>
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table></div>` : `<div style="color:var(--text-muted);">No saved mailboxes yet. You can also type emails directly in the Send to box on the PMTA Test page.</div>`}

          ${presetList.length ? `
            <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);">
              <div style="font-size:12px;font-weight:600;color:var(--text-muted);margin-bottom:8px;">Remembered Domain IMAPs (${presetList.length}) — auto-filled when adding any email on that domain</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${presetList.map((p) => `
                  <span class="badge badge-gray" style="gap:6px;padding:4px 8px;font-size:11.5px;">
                    <span style="cursor:pointer;" class="mb-preset-fill" data-domain="${esc(p.domain)}" title="Click to pre-fill IMAP settings for @${esc(p.domain)}">
                      <b>${esc(p.domain)}</b> &rarr; <span class="mono">${esc(p.imap_host)}:${p.imap_port}</span>
                    </span>
                    <button type="button" class="mb-preset-del" data-domain="${esc(p.domain)}" title="Forget saved IMAP for ${esc(p.domain)}" style="background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:13px;line-height:1;padding:0 2px;">&times;</button>
                  </span>
                `).join("")}
              </div>
            </div>` : ""}
        </div>
      </div>
    `;

    const syncMainBtn = document.getElementById("mb-sync-main-btn");
    if (syncMainBtn) {
      syncMainBtn.onclick = async () => {
        syncMainBtn.disabled = true;
        syncMainBtn.textContent = "⏳ Syncing…";
        try {
          const r = await API.post("/api/mailboxes/sync-from-main", {});
          toast(`Synced with Main App Master Mailboxes (${r.active || 0} active seeds, +${r.inserted || 0} new, ${r.updated || 0} updated).`, "success");
          this._renderMailboxes(container);
        } catch (err) {
          toast("Sync failed: " + err.message, "error");
          syncMainBtn.disabled = false;
          syncMainBtn.textContent = "🔄 Sync from Main App Now";
        }
      };
    }

    const applyPreset = () => {
      const d = defaults[document.getElementById("mb-provider").value] || {};
      if (!document.getElementById("mb-id").value) {
        document.getElementById("mb-host").value = d.imap_host || "";
        document.getElementById("mb-port").value = d.imap_port || 993;
        document.getElementById("mb-ssl").value = String(d.imap_ssl !== false);
        document.getElementById("mb-inbox").value = d.inbox_folder || "INBOX";
        document.getElementById("mb-spam").value = d.spam_folder || "Spam";
      }
    };

    const builtinProviderForDomain = (dom) => {
      if (!dom) return "";
      if (dom === "gmail.com" || dom === "googlemail.com") return "gmail";
      if (/^(outlook|hotmail|live|msn)\./.test(dom)) return "outlook";
      if (/^(yahoo|ymail|rocketmail)\./.test(dom)) return "yahoo";
      if (/^aol\./.test(dom)) return "aol";
      if (dom === "icloud.com" || dom === "me.com" || dom === "mac.com") return "icloud";
      if (/^zoho\./.test(dom)) return "zoho";
      return "";
    };

    const fillFromDomainPreset = (dom, p) => {
      const provSel = document.getElementById("mb-provider");
      const provVal = p.provider && defaults[p.provider] ? p.provider : "custom";
      provSel.value = provVal;
      document.getElementById("mb-protocol").value = (p.protocol || "imap").toLowerCase();
      if (typeof this._syncProtocolUi === "function") this._syncProtocolUi(false);
      else document.getElementById("mb-imap-fields").classList.remove("hidden");
      document.getElementById("mb-host").value = p.imap_host || "";
      document.getElementById("mb-port").value = p.imap_port || 993;
      document.getElementById("mb-ssl").value = String(p.imap_ssl !== false);
      document.getElementById("mb-inbox").value = p.inbox_folder || "INBOX";
      document.getElementById("mb-spam").value = p.spam_folder || "Spam";
      const hint = document.getElementById("mb-domain-hint");
      if (hint) {
        hint.innerHTML = `<span style="color:var(--success);font-weight:600;">&#10003; Loaded saved IMAP for @${esc(dom)}</span> <span class="mono" style="color:var(--text-muted);">(${esc(p.imap_host)}:${p.imap_port})</span>`;
      }
    };

    let lastMatchedDomain = "";
    const handleEmailDomainAutoFill = () => {
      if (document.getElementById("mb-id").value) return; // Don't overwrite while editing an existing mailbox
      const raw = (document.getElementById("mb-email").value || "").trim().toLowerCase();
      const at = raw.indexOf("@");
      const dom = at !== -1 ? raw.slice(at + 1).replace(/\.+$/, "") : "";
      const hint = document.getElementById("mb-domain-hint");
      if (!dom || !dom.includes(".")) {
        lastMatchedDomain = "";
        if (hint) hint.innerHTML = "";
        return;
      }
      if (dom === lastMatchedDomain) return;
      if (domainPresets[dom]) {
        lastMatchedDomain = dom;
        fillFromDomainPreset(dom, domainPresets[dom]);
        return;
      }
      if (dom === "juno.com" || dom === "netzero.net" || dom === "netzero.com") {
        lastMatchedDomain = dom;
        const pHost = dom === "juno.com" ? "pop.juno.com" : "pop.netzero.net";
        fillFromDomainPreset(dom, { provider: "custom", protocol: "pop3", imap_host: pHost, imap_port: 995, imap_ssl: true, inbox_folder: "INBOX", spam_folder: "Spam" });
        if (hint) hint.innerHTML = `<span style="color:var(--info);">Auto-detected POP3 (${esc(pHost)}:995)</span>`;
        return;
      }
      const builtIn = builtinProviderForDomain(dom);
      if (builtIn && defaults[builtIn]) {
        lastMatchedDomain = dom;
        fillFromDomainPreset(dom, { provider: builtIn, ...defaults[builtIn] });
        if (hint) {
          hint.innerHTML = `<span style="color:var(--info);">Auto-detected ${builtIn.toUpperCase()} IMAP (${esc(defaults[builtIn].imap_host)})</span>`;
        }
        return;
      }
      lastMatchedDomain = dom;
      if (hint) {
        hint.innerHTML = `<span style="color:var(--text-muted);">New domain — IMAP host &amp; folders will be remembered for @${esc(dom)} after saving.</span>`;
      }
    };

    document.getElementById("mb-email").addEventListener("input", handleEmailDomainAutoFill);
    document.getElementById("mb-email").addEventListener("change", handleEmailDomainAutoFill);
    document.getElementById("mb-provider").onchange = applyPreset;
    applyPreset();
    const syncProtocolUi = (autoPort = true) => {
      const proto = (document.getElementById("mb-protocol")?.value || "imap").toLowerCase();
      const isPop = proto === "pop3";
      const isNone = proto === "none";
      document.getElementById("mb-imap-fields")?.classList.toggle("hidden", isNone);
      document.getElementById("mb-folders-row")?.classList.toggle("hidden", isPop);
      document.getElementById("mb-pop3-note")?.classList.toggle("hidden", !isPop);
      const pref = isPop ? "POP3" : "IMAP";
      const setT = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
      setT("mb-host-lbl", `${pref} Host`);
      setT("mb-port-lbl", `${pref} Port`);
      setT("mb-user-lbl", `${pref} Username`);
      setT("mb-pass-lbl", `${pref} Password / App Password`);
      const sslSel = document.getElementById("mb-ssl");
      if (sslSel && sslSel.options.length >= 2) {
        sslSel.options[0].textContent = isPop ? "SSL (995)" : "SSL (993)";
        sslSel.options[1].textContent = isPop ? "STARTTLS / Plain (110)" : "STARTTLS (143)";
      }
      if (autoPort && !isNone) {
        const portEl = document.getElementById("mb-port");
        const useSsl = (sslSel?.value || "true") === "true";
        const curPort = Number(portEl?.value || 0);
        if (isPop && (!curPort || curPort === 993 || curPort === 143)) {
          portEl.value = useSsl ? 995 : 110;
        } else if (!isPop && (!curPort || curPort === 995 || curPort === 110)) {
          portEl.value = useSsl ? 993 : 143;
        }
      }
    };
    this._syncProtocolUi = syncProtocolUi;
    document.getElementById("mb-protocol").onchange = () => syncProtocolUi(true);
    document.getElementById("mb-ssl").onchange = () => {
      const proto = (document.getElementById("mb-protocol")?.value || "imap").toLowerCase();
      const portEl = document.getElementById("mb-port");
      const useSsl = document.getElementById("mb-ssl").value === "true";
      const cur = Number(portEl?.value || 0);
      if (proto === "pop3" && (cur === 995 || cur === 110 || !cur)) portEl.value = useSsl ? 995 : 110;
      if (proto === "imap" && (cur === 993 || cur === 143 || !cur)) portEl.value = useSsl ? 993 : 143;
    };
    syncProtocolUi(false);
    document.getElementById("mb-cancel-edit").onclick = () => this._renderMailboxes(container);

    container.querySelectorAll(".mb-preset-fill").forEach((el) => {
      el.onclick = () => {
        const dom = el.dataset.domain;
        const p = domainPresets[dom];
        if (!p) return;
        document.getElementById("mb-id").value = "";
        const emEl = document.getElementById("mb-email");
        if (!emEl.value.includes("@" + dom)) emEl.value = "@" + dom;
        lastMatchedDomain = dom;
        fillFromDomainPreset(dom, p);
        emEl.focus();
        emEl.setSelectionRange(0, 0);
      };
    });

    container.querySelectorAll(".mb-preset-del").forEach((btn) => {
      btn.onclick = async () => {
        const dom = btn.dataset.domain;
        if (!confirm(`Forget saved IMAP settings for @${dom}?`)) return;
        try {
          await API.del(`/api/mailboxes/domain-presets/${encodeURIComponent(dom)}`);
          toast(`Removed remembered IMAP for ${dom}.`);
          this._renderMailboxes(container);
        } catch (err) {
          toast(err.message, "err");
        }
      };
    });

    document.getElementById("mb-save").onclick = async () => {
      try {
        const id = document.getElementById("mb-id").value;
        const body = {
          email: document.getElementById("mb-email").value.trim(),
          label: document.getElementById("mb-label").value.trim(),
          provider: document.getElementById("mb-provider").value,
          protocol: document.getElementById("mb-protocol").value,
          imap_host: document.getElementById("mb-host").value.trim(),
          imap_port: Number(document.getElementById("mb-port").value || 993),
          imap_ssl: document.getElementById("mb-ssl").value === "true",
          imap_username: document.getElementById("mb-user").value.trim(),
          imap_password: document.getElementById("mb-pass").value,
          inbox_folder: document.getElementById("mb-inbox").value.trim(),
          spam_folder: document.getElementById("mb-spam").value.trim(),
        };
        if (id) await API.put(`/api/mailboxes/${id}`, body);
        else await API.post("/api/mailboxes", body);
        toast(id ? "Mailbox updated." : "Mailbox added.");
        this._renderMailboxes(container);
      } catch (err) {
        toast(err.message, "err");
      }
    };
  },

  editMailbox(m) {
    document.getElementById("mb-form-title").textContent = `Edit Mailbox — ${m.email}`;
    document.getElementById("mb-id").value = m.id;
    document.getElementById("mb-email").value = m.email;
    document.getElementById("mb-label").value = m.label || "";
    document.getElementById("mb-provider").value = m.provider || "custom";
    document.getElementById("mb-protocol").value = m.protocol || "imap";
    document.getElementById("mb-host").value = m.imap_host || "";
    document.getElementById("mb-port").value = m.imap_port || 993;
    document.getElementById("mb-ssl").value = String(m.imap_ssl !== false);
    document.getElementById("mb-user").value = m.imap_username || "";
    document.getElementById("mb-pass").value = "";
    document.getElementById("mb-inbox").value = m.inbox_folder || "INBOX";
    document.getElementById("mb-spam").value = m.spam_folder || "Spam";
    if (typeof this._syncProtocolUi === "function") this._syncProtocolUi(false);
    else document.getElementById("mb-imap-fields").classList.toggle("hidden", m.protocol === "none");
    document.getElementById("mb-cancel-edit").classList.remove("hidden");
  },

  async testMailbox(id) {
    try {
      toast("Testing mailbox connectivity...");
      const res = await API.post(`/api/mailboxes/${id}/test`, {});
      toast(res.result.message, res.result.ok ? "ok" : "err");
      this.renderMailboxesAndSettings(document.getElementById("page-content"));
    } catch (err) {
      toast(err.message, "err");
    }
  },

  async deleteMailbox(id) {
    if (!confirm("Delete this mailbox?")) return;
    await API.del(`/api/mailboxes/${id}`);
    toast("Mailbox deleted.");
    this.renderMailboxesAndSettings(document.getElementById("page-content"));
  },

  async _renderSchedules(container) {
    const [schRes, srvRes, mbRes] = await Promise.all([
      API.get("/api/schedules"),
      API.get("/api/infrastructure/servers"),
      API.get("/api/mailboxes"),
    ]);
    const schedules = schRes.schedules || [];
    const servers = srvRes.servers || [];
    const mailboxes = mbRes.mailboxes || [];

    container.innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Create Automated Recurring Test</div></div>
        <div class="grid grid-3">
          <div class="form-group"><label>Schedule Name</label><input type="text" id="sc-name" placeholder="Every 6h Default IPs"></div>
          <div class="form-group"><label>Scope</label>
            <select id="sc-scope">
              <option value="default_route">Default IPs (All Servers)</option>
              <option value="route">Domain Routes</option>
              <option value="full">Default IPs + Routes</option>
            </select>
          </div>
          <div class="form-group"><label>Interval (Minutes)</label><input type="number" id="sc-interval" value="360" min="5"></div>
        </div>
        <div class="grid grid-2">
          <div class="form-group"><label>Servers (blank = all)</label><div style="display:flex;gap:12px;flex-wrap:wrap;">${servers.map((s) => `<label class="checkbox-row"><input type="checkbox" class="sc-srv" value="${s.id}"> ${esc(s.name)}</label>`).join("")}</div></div>
          <div class="form-group"><label>Mailboxes (blank = all active)</label><div style="display:flex;gap:12px;flex-wrap:wrap;">${mailboxes.map((m) => `<label class="checkbox-row"><input type="checkbox" class="sc-mb" value="${m.id}"> ${esc(m.email)}</label>`).join("")}</div></div>
        </div>
        <button class="btn btn-primary" id="sc-create">Create Schedule</button>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title">Active Schedules (${schedules.length})</div></div>
        ${schedules.length ? `
          <div class="table-wrap"><table>
            <thead><tr><th>Name</th><th>Scope</th><th>Frequency</th><th>Status</th><th>Last Run</th><th>Next Run</th><th>Actions</th></tr></thead>
            <tbody>
              ${schedules.map((s) => `
                <tr>
                  <td><b>${esc(s.name)}</b></td>
                  <td><span class="badge badge-gray">${esc(s.scope_type)}</span></td>
                  <td class="mono">Every ${s.interval_minutes} min</td>
                  <td>${s.enabled ? `<span class="badge badge-green">Enabled</span>` : `<span class="badge badge-gray">Paused</span>`}</td>
                  <td>${fmtDate(s.last_run_at)}</td>
                  <td>${fmtDate(s.next_run_at)}</td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-primary btn-sm" onclick="PagesOps.runScheduleNow(${s.id})">Run Now</button>
                    <button class="btn btn-ghost btn-sm" onclick="PagesOps.toggleSchedule(${s.id}, ${!s.enabled})">${s.enabled ? "Pause" : "Enable"}</button>
                    <button class="btn btn-danger btn-sm" onclick="PagesOps.deleteSchedule(${s.id})">Del</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table></div>` : `<div style="color:var(--text-muted);">No schedules yet.</div>`}
      </div>
    `;

    document.getElementById("sc-create").onclick = async () => {
      try {
        await API.post("/api/schedules", {
          name: document.getElementById("sc-name").value.trim(),
          scope_type: document.getElementById("sc-scope").value,
          interval_minutes: Number(document.getElementById("sc-interval").value || 360),
          scope_filter: { server_ids: Array.from(document.querySelectorAll(".sc-srv:checked")).map((c) => Number(c.value)), vmta_types: ["default", "route"] },
          mailbox_ids: Array.from(document.querySelectorAll(".sc-mb:checked")).map((c) => Number(c.value)),
        });
        toast("Schedule created.");
        this._renderSchedules(container);
      } catch (err) {
        toast(err.message, "err");
      }
    };
  },

  async _renderSettings(container) {
    const [res, tgRes] = await Promise.all([
      API.get("/api/settings"),
      API.get("/api/telegram/settings").catch(() => ({ telegram: {} })),
    ]);
    const settings = res.settings || {};
    const tg = tgRes.telegram || {};
    const currentLayout = settings.runner_layout === "send_style" ? "send_style" : "classic";
    container.innerHTML = `
      <div class="card" style="margin-bottom:14px;border-left:4px solid var(--accent);">
        <div class="card-header" style="margin-bottom:12px;">
          <div>
            <div class="card-title">&#127912; Test Page Design &amp; Layout</div>
            <div class="card-sub">Switch between the original Classic PMTA Pulse stacked view and the new Main App Send Page compact layout (with Live Test Results in the footer).</div>
          </div>
          <span class="badge ${currentLayout === "send_style" ? "badge-blue" : "badge-gray"}" id="st-layout-badge">${currentLayout === "send_style" ? "Active: Send Page Style" : "Active: Classic PMTA Pulse"}</span>
        </div>
        <div class="grid grid-2 sp-layout-picker" style="gap:12px;margin-bottom:12px;">
          <label class="sp-layout-card ${currentLayout === "classic" ? "is-selected" : ""}" data-layout="classic">
            <div class="sp-layout-card-head">
              <div>
                <div class="sp-layout-card-title">Classic PMTA Pulse</div>
                <div class="sp-layout-card-sub">Original step-by-step stacked workflow</div>
              </div>
              <input type="radio" name="st-runner-layout" value="classic" ${currentLayout === "classic" ? "checked" : ""} style="width:auto;margin-top:2px;">
            </div>
            <div class="sp-layout-wireframe">
              <div class="wf-bar">1. Header &amp; Envelope</div>
              <div class="wf-bar">2. Recipients &amp; Seeds &middot; 3. Subject &amp; Body</div>
              <div class="wf-bar">4. PowerMTA / Office Targets &rarr; Launch</div>
              <div class="wf-bar wf-results">Live Test Results</div>
            </div>
            <div class="sp-layout-card-foot">Keeps your original PMTA Pulse layout 100% untouched.</div>
          </label>

          <label class="sp-layout-card ${currentLayout === "send_style" ? "is-selected" : ""}" data-layout="send_style">
            <div class="sp-layout-card-head">
              <div>
                <div class="sp-layout-card-title">Send Page Style (Compact Grid) <span class="badge badge-blue" style="font-size:10px;margin-left:5px;">NEW</span></div>
                <div class="sp-layout-card-sub">Mirrors Main App Send Page + Live Results footer</div>
              </div>
              <input type="radio" name="st-runner-layout" value="send_style" ${currentLayout === "send_style" ? "checked" : ""} style="width:auto;margin-top:2px;">
            </div>
            <div class="sp-layout-wireframe">
              <div class="wf-row-6">
                <span class="wf-cell wf-accent">Servers</span>
                <span class="wf-cell wf-accent">Avail</span>
                <span class="wf-cell">&harr;</span>
                <span class="wf-cell wf-accent">Selected</span>
                <span class="wf-cell">Filter</span>
                <span class="wf-cell wf-accent">Offer</span>
              </div>
              <div class="wf-row-2">
                <span class="wf-cell">Header &amp; Envelope</span>
                <span class="wf-cell">Body + Body Studio</span>
              </div>
              <div class="wf-bar wf-results">Live Test Results Footer (replaces Data Lists)</div>
            </div>
            <div class="sp-layout-card-foot">Same compact muscle memory as Main App Send Page with Live Results at the bottom.</div>
          </label>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
          <span style="font-size:12px;color:var(--text-muted);">Switching layout never deletes runs, templates, or IMAP seeds.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost btn-sm" id="st-layout-save">Save Layout</button>
            <button type="button" class="btn btn-primary btn-sm" id="st-layout-save-open">Save &amp; Open Test Page</button>
          </div>
        </div>
      </div>
      <div class="card" style="margin-bottom:14px;border-left:4px solid var(--info);">
        <div class="card-header">
          <div>
            <div class="card-title">📱 PMTA Pulse Telegram Notifications</div>
            <div class="card-sub">Receive Auto Warmup daily reports (e.g. Account X · Day 6 · 320/320 · Completed) &amp; Warmup Finished alerts in your PMTA Pulse Telegram group/bot</div>
          </div>
          <span class="badge ${tg.enabled ? "badge-green" : "badge-amber"}" id="tg-status-badge">${tg.enabled ? "Connected" : "Not Configured"}</span>
        </div>
        <div class="grid grid-2" style="gap:12px;">
          <div class="form-group">
            <label>Telegram Bot Token ${tg.token_configured ? `<span class="badge badge-green" style="font-size:10px;margin-left:6px;">Saved (${esc(tg.token_masked || "***")})</span>` : ""}</label>
            <input type="password" id="tg-bot-token" placeholder="${tg.token_configured ? "Leave blank to keep saved token, or paste new token" : "1234567890:AA..."}" autocomplete="off">
          </div>
          <div class="form-group">
            <label>Telegram Group / Chat ID</label>
            <div style="display:flex;gap:6px;">
              <input type="text" id="tg-chat-id" value="${esc(tg.chat_id || "")}" placeholder="-1001234567890" style="flex:1;">
              <button type="button" class="btn btn-ghost btn-sm" id="tg-detect-btn" title="Auto-detect groups/chats where your bot received a recent message">🔍 Detect Chat ID</button>
            </div>
          </div>
        </div>
        <div id="tg-detected-chats" style="margin-bottom:10px;"></div>
        <div style="display:flex;gap:16px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);margin-bottom:12px;">
          <label class="checkbox-row"><input type="checkbox" id="tg-daily" ${tg.tg_warmup_daily !== false ? "checked" : ""}> <b>Auto Warmup Daily Report</b> (Day #, Sent/Target, Status)</label>
          <label class="checkbox-row"><input type="checkbox" id="tg-finished" ${tg.tg_warmup_finished !== false ? "checked" : ""}> <b>Finish Warmup Notification</b> (when account is Warmed Up)</label>
          <label class="checkbox-row"><input type="checkbox" id="tg-errors" ${tg.tg_warmup_errors !== false ? "checked" : ""}> Alert on Aborted (Spam) / Failed cycles</label>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn btn-primary" id="tg-save-btn">Save Telegram Settings</button>
          <button type="button" class="btn btn-success" id="tg-test-btn">✉ Send Test Message</button>
          <span id="tg-msg" style="font-size:12.5px;"></span>
        </div>
      </div>

      <div class="grid grid-2">
        <div class="card">
          <div class="card-header"><div class="card-title">Global Concurrency, Retries &amp; Retention</div></div>
          <div class="grid grid-2">
            <div class="form-group"><label>Max Concurrent Tests</label><input type="number" id="st-conc" value="${settings.max_concurrent_tests || 8}" min="1" max="16"></div>
            <div class="form-group"><label>Default Delay (ms)</label><input type="number" id="st-delay" value="${settings.default_delay_ms || 250}" min="0"></div>
            <div class="form-group"><label>Max Retries</label><input type="number" id="st-ret" value="${settings.default_max_retries || 2}" min="0" max="5"></div>
            <div class="form-group"><label>Accounting Wait (sec)</label><input type="number" id="st-wait" value="${settings.default_verify_wait_sec || 18}" min="5" max="120"></div>
            <div class="form-group"><label>IMAP Poll (sec)</label><input type="number" id="st-imap" value="${settings.default_imap_poll_sec || 45}" min="10" max="180"></div>
            <div class="form-group"><label>History Retention (days)</label><input type="number" id="st-days" value="${settings.retention_days || 90}" min="0"></div>
          </div>
          <button class="btn btn-primary" id="st-save">Save Settings</button>
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">Change Admin Password</div></div>
          <div class="form-group"><label>Current Password</label><input type="password" id="pw-cur"></div>
          <div class="form-group"><label>New Password (min 8 chars)</label><input type="password" id="pw-new"></div>
          <button class="btn btn-primary" id="pw-save">Update Password</button>
        </div>
      </div>
    `;

    let chosenLayout = currentLayout;
    const syncLayoutCards = () => {
      container.querySelectorAll(".sp-layout-card").forEach((c) => {
        const isSel = c.dataset.layout === chosenLayout;
        c.classList.toggle("is-selected", isSel);
        const r = c.querySelector('input[type="radio"]');
        if (r) r.checked = isSel;
      });
      const badge = document.getElementById("st-layout-badge");
      if (badge) {
        badge.className = `badge ${chosenLayout === "send_style" ? "badge-blue" : "badge-gray"}`;
        badge.textContent = chosenLayout === "send_style" ? "Active: Send Page Style" : "Active: Classic PMTA Pulse";
      }
    };
    container.querySelectorAll(".sp-layout-card").forEach((c) => {
      c.addEventListener("click", () => {
        chosenLayout = c.dataset.layout === "send_style" ? "send_style" : "classic";
        syncLayoutCards();
      });
    });
    const saveLayoutPref = async (openRunner = false) => {
      try {
        await API.put("/api/settings", { runner_layout: chosenLayout });
        try { localStorage.setItem("pmta_runner_layout", chosenLayout); } catch {}
        if (window.App) window.App.runnerMounted = false;
        toast(`Test Page Layout set to ${chosenLayout === "send_style" ? "Send Page Style" : "Classic PMTA Pulse"}.`);
        if (openRunner && window.App) {
          window.App.go("runner", { forceRefresh: true });
        }
      } catch (err) {
        toast(err.message, "err");
      }
    };
    document.getElementById("st-layout-save")?.addEventListener("click", () => saveLayoutPref(false));
    document.getElementById("st-layout-save-open")?.addEventListener("click", () => saveLayoutPref(true));

    document.getElementById("tg-detect-btn")?.addEventListener("click", async () => {
      const btn = document.getElementById("tg-detect-btn");
      const box = document.getElementById("tg-detected-chats");
      const tok = (document.getElementById("tg-bot-token")?.value || "").trim();
      btn.disabled = true;
      btn.textContent = "Detecting…";
      try {
        const r = await API.post("/api/telegram/detect-chats", { bot_token: tok });
        const chats = r.chats || [];
        if (!chats.length) {
          box.innerHTML = `<div class="alert alert-info" style="margin:0;font-size:12px;">Bot <b>@${esc(r.bot_username || "")}</b> is valid, but no recent messages were found. Add the bot to your <b>PMTA Pulse</b> Telegram group, send any message (e.g. <code>/start</code> or <code>hi</code>) in that group, then click <b>Detect Chat ID</b> again.</div>`;
        } else {
          box.innerHTML = `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:12px;">
            <span style="color:var(--text-muted);">Detected chats (click to select):</span>
            ${chats.map((c) => `<button type="button" class="btn btn-ghost btn-sm tg-pick-chat" data-cid="${esc(c.chat_id)}"><b>${esc(c.title)}</b> <span class="mono" style="opacity:0.75;">(${esc(c.chat_id)})</span></button>`).join("")}
          </div>`;
          box.querySelectorAll(".tg-pick-chat").forEach((b) => {
            b.onclick = () => {
              document.getElementById("tg-chat-id").value = b.dataset.cid || "";
              toast(`Selected Chat ID ${b.dataset.cid}`);
            };
          });
        }
      } catch (err) {
        box.innerHTML = `<div class="alert alert-danger" style="margin:0;font-size:12px;">${esc(err.message)}</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = "🔍 Detect Chat ID";
      }
    });

    document.getElementById("tg-save-btn")?.addEventListener("click", async () => {
      const msg = document.getElementById("tg-msg");
      try {
        const resSave = await API.put("/api/telegram/settings", {
          bot_token: (document.getElementById("tg-bot-token")?.value || "").trim(),
          chat_id: (document.getElementById("tg-chat-id")?.value || "").trim(),
          tg_warmup_daily: document.getElementById("tg-daily").checked,
          tg_warmup_finished: document.getElementById("tg-finished").checked,
          tg_warmup_errors: document.getElementById("tg-errors").checked,
        });
        toast("Telegram settings saved!");
        if (msg) msg.innerHTML = `<span style="color:var(--success);font-weight:600;">✓ Saved</span>`;
        if (resSave?.telegram?.enabled) {
          const b = document.getElementById("tg-status-badge");
          if (b) { b.className = "badge badge-green"; b.textContent = "Connected"; }
        }
        this._renderSettings(container);
      } catch (err) {
        toast(err.message, "err");
        if (msg) msg.innerHTML = `<span style="color:var(--danger);">${esc(err.message)}</span>`;
      }
    });

    document.getElementById("tg-test-btn")?.addEventListener("click", async () => {
      const btn = document.getElementById("tg-test-btn");
      const msg = document.getElementById("tg-msg");
      btn.disabled = true;
      try {
        await API.post("/api/telegram/test", {
          bot_token: (document.getElementById("tg-bot-token")?.value || "").trim(),
          chat_id: (document.getElementById("tg-chat-id")?.value || "").trim(),
        });
        toast("Test notification sent to Telegram!");
        if (msg) msg.innerHTML = `<span style="color:var(--success);font-weight:600;">✓ Test message delivered!</span>`;
      } catch (err) {
        toast(err.message, "err");
        if (msg) msg.innerHTML = `<span style="color:var(--danger);">${esc(err.message)}</span>`;
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("st-save").onclick = async () => {
      try {
        await API.put("/api/settings", {
          max_concurrent_tests: Number(document.getElementById("st-conc").value),
          default_delay_ms: Number(document.getElementById("st-delay").value),
          default_max_retries: Number(document.getElementById("st-ret").value),
          default_verify_wait_sec: Number(document.getElementById("st-wait").value),
          default_imap_poll_sec: Number(document.getElementById("st-imap").value),
          retention_days: Number(document.getElementById("st-days").value),
        });
        toast("Settings saved.");
      } catch (err) {
        toast(err.message, "err");
      }
    };
    document.getElementById("pw-save").onclick = async () => {
      try {
        await API.post("/api/auth/change-password", {
          current_password: document.getElementById("pw-cur").value,
          new_password: document.getElementById("pw-new").value,
        });
        toast("Password updated.");
      } catch (err) {
        toast(err.message, "err");
      }
    };
  },

  async runScheduleNow(id) {
    try {
      const res = await API.post(`/api/schedules/${id}/run-now`, {});
      toast(`Queued run ${res.run.run_uid}!`);
    } catch (err) { toast(err.message, "err"); }
  },

  async toggleSchedule(id, enabled) {
    await API.put(`/api/schedules/${id}`, { enabled });
    toast(enabled ? "Enabled." : "Paused.");
    this.renderMailboxesAndSettings(document.getElementById("page-content"));
  },

  async deleteSchedule(id) {
    if (!confirm("Delete this schedule?")) return;
    await API.del(`/api/schedules/${id}`);
    toast("Deleted.");
    this.renderMailboxesAndSettings(document.getElementById("page-content"));
  },
};
