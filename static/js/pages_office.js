/* Simple 100% Manual Office 365 Warmup & Account Health Suite */

const DEFAULT_WARMUP_HEADER = `From: [from_name] <[custom_domain]>
To: <[email]>
Subject: [subject]
Date: [mail_date]
MIME-Version: 1.0
Content-Type: text/plain; charset="UTF-8"`;

const PagesOffice = {
  subTab: "auto",
  selectedAccountId: null,
  autoAccountId: null,
  _autoPollTimer: null,
  accFilter: "all",
  accSearch: "",
  accSort: "priority",
  awAccFilter: "all",
  awAccSearch: "",

  _stopAutoPoll() {
    if (this._autoPollTimer) {
      clearTimeout(this._autoPollTimer);
      this._autoPollTimer = null;
    }
  },

  _getAccountWarmupState(acc, autoConfig) {
    const bm = acc && acc.warmup_bookmark;
    const ac = autoConfig || (acc && acc.auto_config) || null;
    const bmStatus = String((bm && bm.status) || "").toLowerCase();
    const acStatus = String((ac && ac.status) || "").toLowerCase();
    if (bmStatus === "warmed_up") return "warmed_up";
    if (bmStatus === "finished_warmup" || bmStatus === "completed" || acStatus === "completed") return "finished_warmup";
    if (bm) return "in_warmup";
    return "none";
  },

  _renderFinishedWarmupBanner(finishedAccounts, autoConfigs, trackerData) {
    if (!finishedAccounts || !finishedAccounts.length) return "";
    const trkByAcc = new Map(((trackerData && trackerData.accounts) || []).map((x) => [Number(x.account_id), x]));
    const cfgByAcc = new Map((autoConfigs || []).map((c) => [Number(c.account_id), c]));
    return `
      <div class="ow-fin-strip">
        <div class="ow-fin-head">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:17px;">🏁</span>
            <div>
              <div style="font-weight:800;font-size:13.5px;color:#fbbf24;">Finished Warmup — ${finishedAccounts.length} Account${finishedAccounts.length > 1 ? "s" : ""} Ready for Action</div>
              <div style="font-size:11.8px;color:var(--text-muted);">Mark ready accounts as <b>Warmed Up</b> or <b>Continue Warmup</b> with a new schedule.</div>
            </div>
          </div>
        </div>
        <div class="ow-fin-list">
          ${finishedAccounts.map((a) => {
            const ac = cfgByAcc.get(Number(a.id)) || a.auto_config || null;
            const trk = trkByAcc.get(Number(a.id)) || null;
            const curDay = ac ? (ac.current_day || 0) : ((a.warmup_bookmark && a.warmup_bookmark.current_day) || 0);
            const tgtDays = ac ? (ac.target_days || 0) : ((a.warmup_bookmark && a.warmup_bookmark.target_days) || 0);
            const totalSent = trk ? trk.total_sent : ((a.warmup_stats && a.warmup_stats.total_sent) || 0);
            const winDom = (trk && trk.winning_domain) || "";
            return `
              <div class="ow-fin-row">
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <b style="font-size:13px;">${esc(a.name)}</b>
                    <span class="badge badge-amber" style="font-size:10.5px;">🏁 Day ${curDay}/${tgtDays || curDay}</span>
                    <span style="font-size:11.8px;color:var(--text-muted);"><b>${fmtNum(totalSent)}</b> total sent${winDom ? ` · Inbox: <span class="mono">${esc(winDom)}</span>` : ""}</span>
                  </div>
                  ${ac && ac.last_status_summary ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${esc(ac.last_status_summary)}</div>` : ""}
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;">
                  <button type="button" class="btn btn-success btn-sm" onclick="PagesOffice.setLabel(${a.id}, 'warmed_up')">✓ Mark Warmed Up</button>
                  <button type="button" class="btn btn-primary btn-sm" onclick="PagesOffice.openContinueWarmupModal(${a.id})">↻ Continue (New Config)</button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  },

  async render(container) {
    PagesCore.stopTimers();
    this._stopAutoPoll();
    const [accRes, srvRes, wlRes, histRes, mbRes, autoCfgRes, autoRunRes, trackerRes] = await Promise.all([
      API.get("/api/office/accounts"),
      API.get("/api/infrastructure/servers"),
      API.get("/api/office/warmup/lists"),
      API.get("/api/office/warmup/history"),
      API.get("/api/mailboxes").catch(() => ({ mailboxes: [] })),
      API.get("/api/office/auto-warmup/configs").catch(() => ({ configs: [] })),
      API.get("/api/office/auto-warmup/runs").catch(() => ({ runs: [] })),
      API.get("/api/office/warmup-tracker").catch(() => ({ summary: {}, accounts: [] })),
    ]);

    const accounts = accRes.accounts || [];
    const servers = srvRes.servers || [];
    const warmupLists = wlRes.lists || [];
    const historyLogs = histRes.logs || [];
    const savedMailboxes = (mbRes.mailboxes || []).filter((m) => m.active !== false);
    const autoConfigs = autoCfgRes.configs || [];
    const autoRuns = autoRunRes.runs || [];
    const trackerData = trackerRes || { summary: {}, accounts: [] };

    this._lastData = { accounts, servers, warmupLists, historyLogs, savedMailboxes, autoConfigs, autoRuns, trackerData };

    const cfgByAccId = new Map(autoConfigs.map((c) => [Number(c.account_id), c]));
    const inWarmupAccounts = accounts.filter((a) => a.warmup_bookmark && a.warmup_bookmark.status !== "warmed_up");
    const finishedAccounts = accounts.filter((a) => this._getAccountWarmupState(a, cfgByAccId.get(Number(a.id))) === "finished_warmup");
    const activeWarmupCount = accounts.filter((a) => this._getAccountWarmupState(a, cfgByAccId.get(Number(a.id))) === "in_warmup").length;
    const warmedUpCount = accounts.filter((a) => this._getAccountWarmupState(a, cfgByAccId.get(Number(a.id))) === "warmed_up").length;
    const enabledAutoCount = autoConfigs.filter((c) => c.enabled && c.status !== "completed").length;
    const finishedAutoCount = autoConfigs.filter((c) => {
      const acc = accounts.find((a) => Number(a.id) === Number(c.account_id));
      return c.status === "completed" && this._getAccountWarmupState(acc, c) === "finished_warmup";
    }).length;
    const trackedCount = (trackerData.accounts || []).length;

    // Aggregate top KPI metrics cleanly across any number of accounts (5 to 100+)
    const trkSum = trackerData.summary || {};
    const sentTodayTotal = trkSum.sent_today_all != null
      ? trkSum.sent_today_all
      : accounts.reduce((s, a) => s + Number((a.warmup_stats && a.warmup_stats.sent_today) || 0), 0);
    const totalDomains = accounts.reduce((s, a) => s + Number((a.latest_health && a.latest_health.domains_total) || a.db_domains_count || 0), 0);
    const healthyDomains = accounts.reduce((s, a) => s + Number((a.latest_health && a.latest_health.domains_healthy) || a.verified_domains_count || 0), 0);
    const totalFreeLicenses = accounts.reduce((s, a) => {
      const h = a.latest_health;
      const avail = h ? Number(h.licenses_available || 0) : Math.max(0, Number(a.licenses_total || 0) - Number(a.licenses_used || 0));
      return s + avail;
    }, 0);
    const totalAccN = Math.max(1, accounts.length);
    const pctActive = Math.round((activeWarmupCount / totalAccN) * 100);
    const pctFin = Math.round((finishedAccounts.length / totalAccN) * 100);
    const pctWarmed = Math.round((warmedUpCount / totalAccN) * 100);

    container.innerHTML = `
      <div class="ow-shell">
        <!-- Command Header -->
        <div class="ow-hero">
          <div>
            <div class="ow-hero-title">
              <h2>Office 365 Warmup &amp; Health</h2>
              <span class="badge ${enabledAutoCount ? "badge-green" : "badge-gray"}">${enabledAutoCount ? `● ${enabledAutoCount} Auto Active` : "Auto Idle"}</span>
              ${finishedAccounts.length ? `<span class="badge badge-amber">🏁 ${finishedAccounts.length} Finished</span>` : ""}
            </div>
            <div class="ow-hero-sub">Manage tenant health, automated inbox-gated warmup ramps, manual drops, and seed lists across all Office accounts.</div>
          </div>
          <div class="ow-hero-actions">
            <button type="button" class="btn btn-ghost btn-sm" id="ow-top-check-all">🩺 Check All Health</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="App.go('runner', {mode:'office'})">Office SMTP Test →</button>
          </div>
        </div>

        <!-- 4 Live KPI Cards -->
        <div class="ow-kpi-grid">
          <div class="ow-kpi ow-kpi-clickable" id="ow-kpi-tenants" title="View all Office accounts & health">
            <div class="ow-kpi-head">
              <span>Office Tenants</span>
              <span style="color:var(--accent);">${enabledAutoCount} auto ON</span>
            </div>
            <div class="ow-kpi-val-row">
              <span class="ow-kpi-val">${fmtNum(accounts.length)}</span>
              <span class="ow-kpi-meta">${activeWarmupCount} warmup · ${warmedUpCount} warmed</span>
            </div>
            <div class="ow-kpi-bar">
              <div style="width:${pctActive}%;background:var(--accent);"></div>
              <div style="width:${pctFin}%;background:var(--warning);"></div>
              <div style="width:${pctWarmed}%;background:var(--success);"></div>
            </div>
          </div>

          <div class="ow-kpi ow-kpi-clickable" id="ow-kpi-sent" title="Open Unified Progress Tracker">
            <div class="ow-kpi-head">
              <span>Warmup Sent Today</span>
              <span style="color:var(--success);">${trkSum.overall_delivery_pct != null ? `${trkSum.overall_delivery_pct}% deliv` : "Live"}</span>
            </div>
            <div class="ow-kpi-val-row">
              <span class="ow-kpi-val">${fmtNum(sentTodayTotal)}</span>
              <span class="ow-kpi-meta">all-time ${fmtNum(trkSum.total_sent_all || 0)}</span>
            </div>
            <div class="ow-kpi-meta">Auto + Manual combined across ${trackedCount} tracked</div>
          </div>

          <div class="ow-kpi ow-kpi-clickable ${finishedAccounts.length ? "ow-kpi-warn" : ""}" id="ow-kpi-finished" title="Filter Finished Warmup accounts">
            <div class="ow-kpi-head">
              <span>Finished Warmup</span>
              <span style="color:${finishedAccounts.length ? "var(--warning)" : "var(--success)"};">${finishedAccounts.length ? "Action Needed" : "All Clear ✓"}</span>
            </div>
            <div class="ow-kpi-val-row">
              <span class="ow-kpi-val" style="color:${finishedAccounts.length ? "var(--warning)" : "inherit"};">${fmtNum(finishedAccounts.length)}</span>
              <span class="ow-kpi-meta">${finishedAccounts.length ? "ready to mark or continue" : "no pending finishes"}</span>
            </div>
            <div class="ow-kpi-meta">${finishedAccounts.length ? esc(finishedAccounts.slice(0, 3).map((x) => x.name).join(", ")) + (finishedAccounts.length > 3 ? ` +${finishedAccounts.length - 3}` : "") : `${warmedUpCount} account(s) Warmed Up ✓`}</div>
          </div>

          <div class="ow-kpi ow-kpi-clickable" id="ow-kpi-domains" title="Inspect domain health & licenses">
            <div class="ow-kpi-head">
              <span>Domains &amp; Licenses</span>
              <span style="color:var(--info);">${totalDomains ? Math.round((healthyDomains / totalDomains) * 100) : 100}% verified</span>
            </div>
            <div class="ow-kpi-val-row">
              <span class="ow-kpi-val">${fmtNum(healthyDomains)} <span style="font-size:14px;color:var(--text-muted);font-weight:600;">/ ${fmtNum(totalDomains)}</span></span>
            </div>
            <div class="ow-kpi-meta">${fmtNum(totalFreeLicenses)} free Office licenses available</div>
          </div>
        </div>

        ${this._renderFinishedWarmupBanner(finishedAccounts, autoConfigs, trackerData)}

        <!-- Clean Scrollable Segmented Tabs -->
        <div class="ow-tabs-wrap">
          <div class="ow-tabs-scroll" id="o365-tabs">
            <button class="ow-tab-pill ${this.subTab === "auto" ? "active" : ""}" data-tab="auto">
              <span>⚡</span><span>Auto Warmup</span>
              <span class="ow-tab-cnt">${enabledAutoCount}</span>
              ${finishedAutoCount ? `<span class="ow-tab-cnt ow-tab-cnt-warn">🏁 ${finishedAutoCount}</span>` : ""}
            </button>
            <button class="ow-tab-pill ${this.subTab === "accounts" ? "active" : ""}" data-tab="accounts">
              <span>🛡️</span><span>Accounts &amp; Health</span>
              <span class="ow-tab-cnt">${accounts.length}</span>
            </button>
            <button class="ow-tab-pill ${this.subTab === "send" ? "active" : ""}" data-tab="send">
              <span>🚀</span><span>Manual Send</span>
              <span class="ow-tab-cnt">${inWarmupAccounts.length}</span>
            </button>
            <button class="ow-tab-pill ${this.subTab === "lists" ? "active" : ""}" data-tab="lists">
              <span>📋</span><span>Warmup Lists</span>
              <span class="ow-tab-cnt">${warmupLists.length}</span>
            </button>
            <button class="ow-tab-pill ${this.subTab === "tracker" ? "active" : ""}" data-tab="tracker">
              <span>📈</span><span>Progress Tracker</span>
              <span class="ow-tab-cnt">${trackedCount}</span>
            </button>
          </div>
        </div>

        <div id="o365-body"></div>
      </div>
    `;

    document.querySelectorAll("#o365-tabs .ow-tab-pill").forEach((b) => {
      b.onclick = () => {
        this.subTab = b.dataset.tab;
        this.render(container);
      };
    });

    document.getElementById("ow-kpi-tenants").onclick = () => { this.subTab = "accounts"; this.accFilter = "all"; this.render(container); };
    document.getElementById("ow-kpi-sent").onclick = () => { this.subTab = "tracker"; this.render(container); };
    document.getElementById("ow-kpi-finished").onclick = () => { this.subTab = "accounts"; this.accFilter = finishedAccounts.length ? "finished_warmup" : "all"; this.render(container); };
    document.getElementById("ow-kpi-domains").onclick = () => { this.subTab = "accounts"; this.render(container); };

    document.getElementById("ow-top-check-all").onclick = async () => {
      const btn = document.getElementById("ow-top-check-all");
      btn.disabled = true;
      toast("Auditing all Office accounts...");
      try {
        await API.post("/api/office/health-check-all", {});
        toast("All Office accounts checked!");
        this.render(container);
      } catch (err) { toast(err.message, "err"); }
      finally { btn.disabled = false; }
    };

    const body = document.getElementById("o365-body");
    if (this.subTab === "accounts") {
      this._renderAccountsHealthTab(body, accounts, autoConfigs);
    } else if (this.subTab === "send") {
      this._renderWarmupSendTab(body, inWarmupAccounts, servers, warmupLists, historyLogs, savedMailboxes);
    } else if (this.subTab === "auto") {
      this._renderAutoWarmupTab(body, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns);
    } else if (this.subTab === "tracker") {
      this._renderWarmupTrackerTab(body, trackerData, accounts);
    } else {
      this._renderListsTab(body, warmupLists);
    }
  },

  /* =========================================================================
     TAB 2: ACCOUNTS & HEALTH (SCALABLE FOR 20–100+ ACCOUNTS + MOBILE CARDS)
     ========================================================================= */
  _renderAccountsHealthTab(body, accounts, autoConfigs = []) {
    const cfgByAcc = new Map((autoConfigs || []).map((c) => [Number(c.account_id), c]));
    const countState = (st) => accounts.filter((a) => {
      if (st === "all") return true;
      if (st === "paused") return Boolean(a.is_paused);
      return this._getAccountWarmupState(a, cfgByAcc.get(Number(a.id))) === st;
    }).length;

    const filterPills = [
      ["all", `All (${accounts.length})`],
      ["in_warmup", `In Warmup (${countState("in_warmup")})`],
      ["finished_warmup", `Finished (${countState("finished_warmup")})`],
      ["warmed_up", `Warmed Up (${countState("warmed_up")})`],
      ["paused", `Paused (${countState("paused")})`],
      ["none", `Idle (${countState("none")})`],
    ];

    body.innerHTML = `
      <div class="ow-panel">
        <div class="ow-toolbar">
          <div class="ow-acc-nav-filters" id="hc-filter-pills">
            ${filterPills.map(([k, lbl]) => `
              <button type="button" class="ow-filter-pill ${this.accFilter === k ? "active" : ""}" data-af="${k}">${lbl}</button>
            `).join("")}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;justify-content:flex-end;min-width:240px;">
            <input type="search" id="hc-search" class="ow-acc-search" value="${esc(this.accSearch || "")}" placeholder="Search ${accounts.length} accounts or domains...">
            <select id="hc-sort" style="width:170px;padding:6px 10px;font-size:12px;">
              <option value="priority" ${this.accSort === "priority" ? "selected" : ""}>Sort: Status Priority</option>
              <option value="name" ${this.accSort === "name" ? "selected" : ""}>Sort: Name A–Z</option>
              <option value="sent_today" ${this.accSort === "sent_today" ? "selected" : ""}>Sort: Sent Today ↓</option>
              <option value="total_sent" ${this.accSort === "total_sent" ? "selected" : ""}>Sort: Total Sent ↓</option>
              <option value="licenses" ${this.accSort === "licenses" ? "selected" : ""}>Sort: Free Licenses ↓</option>
            </select>
            <button class="btn btn-primary btn-sm" id="hc-run-all">🩺 Check All Health</button>
          </div>
        </div>
        <div id="hc-count-line" style="font-size:11.5px;color:var(--text-muted);margin-bottom:8px;"></div>
        <div id="hc-list-root"></div>
      </div>
    `;

    const stateRank = (st, paused) => {
      if (st === "finished_warmup") return 0;
      if (st === "in_warmup" && !paused) return 1;
      if (st === "warmed_up") return 2;
      if (paused) return 4;
      return 3;
    };

    const renderRows = () => {
      const q = (this.accSearch || "").trim().toLowerCase();
      let list = accounts.filter((a) => {
        const st = this._getAccountWarmupState(a, cfgByAcc.get(Number(a.id)));
        if (this.accFilter === "paused") { if (!a.is_paused) return false; }
        else if (this.accFilter !== "all" && st !== this.accFilter) return false;
        if (q) {
          const hay = `${a.name || ""} ${a.primary_domain || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      list.sort((a, b) => {
        const sta = this._getAccountWarmupState(a, cfgByAcc.get(Number(a.id)));
        const stb = this._getAccountWarmupState(b, cfgByAcc.get(Number(b.id)));
        if (this.accSort === "name") return String(a.name || "").localeCompare(String(b.name || ""));
        if (this.accSort === "sent_today") return Number((b.warmup_stats && b.warmup_stats.sent_today) || 0) - Number((a.warmup_stats && a.warmup_stats.sent_today) || 0);
        if (this.accSort === "total_sent") return Number((b.warmup_stats && b.warmup_stats.total_sent) || 0) - Number((a.warmup_stats && a.warmup_stats.total_sent) || 0);
        if (this.accSort === "licenses") {
          const la = a.latest_health ? Number(a.latest_health.licenses_available || 0) : Math.max(0, Number(a.licenses_total || 0) - Number(a.licenses_used || 0));
          const lb = b.latest_health ? Number(b.latest_health.licenses_available || 0) : Math.max(0, Number(b.licenses_total || 0) - Number(b.licenses_used || 0));
          return lb - la;
        }
        return stateRank(sta, a.is_paused) - stateRank(stb, b.is_paused) || String(a.name || "").localeCompare(String(b.name || ""));
      });

      const countLine = document.getElementById("hc-count-line");
      if (countLine) countLine.textContent = `Showing ${list.length} of ${accounts.length} Office 365 account(s)`;

      const root = document.getElementById("hc-list-root");
      if (!list.length) {
        root.innerHTML = `<div class="alert alert-info" style="margin-bottom:0;">No Office accounts match the current search or filter.</div>`;
        return;
      }

      const desktopRows = list.map((a) => {
        const h = a.latest_health;
        const ac = cfgByAcc.get(Number(a.id)) || a.auto_config || null;
        const ws = a.warmup_stats || {};
        const curLabel = this._getAccountWarmupState(a, ac);
        const isFin = curLabel === "finished_warmup";
        const rowStyle = a.is_paused
          ? "opacity:0.72;border-left:3px solid var(--danger);"
          : (isFin ? "border-left:3px solid #f59e0b;background:rgba(245,158,11,0.05);" : "");
        const dayStr = ac ? `Day ${ac.current_day || 0}/${ac.target_days || "∞"}` : (ws.last_day ? `${ws.last_day} drops` : "No plan");
        const pct = ac && ac.target_days > 0 ? Math.min(100, Math.round(((ac.current_day || 0) / ac.target_days) * 100)) : (curLabel === "warmed_up" ? 100 : 0);
        const availLic = h ? h.licenses_available : Math.max(0, (a.licenses_total || 0) - (a.licenses_used || 0));
        return `
          <tr style="${rowStyle}">
            <td>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <b>${esc(a.name)}</b>
                ${a.is_paused ? `<span class="badge badge-red" style="font-size:10px;">PAUSED</span>` : ""}
                ${isFin ? `<span class="badge badge-amber" style="font-size:10px;">🏁 Finished</span>` : ""}
                ${ac && ac.enabled && !isFin && curLabel !== "warmed_up" ? `<span class="badge badge-green" style="font-size:10px;">Auto ON</span>` : ""}
              </div>
              <div class="mono" style="font-size:11px;color:var(--text-muted);">${esc(a.primary_domain)}</div>
            </td>
            <td style="white-space:nowrap;">
              ${a.is_paused ? `
                <span class="badge badge-red" title="Paused in Main App — resume in Main App to modify or send">Locked (Paused)</span>
              ` : `
                <div class="ow-seg-group">
                  <button type="button" class="ow-seg-btn ${curLabel === "in_warmup" ? "active-blue" : ""}" onclick="PagesOffice.setLabel(${a.id}, 'in_warmup')">In Warmup</button>
                  <button type="button" class="ow-seg-btn ${curLabel === "warmed_up" ? "active-green" : ""}" onclick="PagesOffice.setLabel(${a.id}, 'warmed_up')">Warmed ✓</button>
                  <button type="button" class="ow-seg-btn ${curLabel === "none" ? "active-amber" : ""}" onclick="PagesOffice.setLabel(${a.id}, 'none')">None</button>
                </div>
              `}
            </td>
            <td>
              <div style="font-size:12px;"><b>${esc(dayStr)}</b> · Today: <b style="color:var(--info);">${fmtNum(ws.sent_today)}</b></div>
              ${ac && ac.target_days > 0 ? `<div class="progress-bar" style="height:5px;width:120px;margin:4px 0;"><div class="progress-fill" style="width:${pct}%;"></div></div>` : ""}
              <div style="font-size:11px;color:var(--text-muted);">Total: ${fmtNum(ws.total_sent)} · Last: ${fmtNum(ws.last_sent)}</div>
            </td>
            <td>
              ${h ? statusBadge(h.overall_status) : `<span class="badge badge-gray">Unchecked</span>`}
              ${h ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${h.graph_ok ? "Graph OK" : "Auth Fail"}</div>` : ""}
            </td>
            <td>
              ${h ? `<b style="color:var(--success);">${h.domains_healthy}</b> / ${h.domains_total}` : `${a.verified_domains_count} / ${a.db_domains_count}`}
            </td>
            <td class="mono" style="font-weight:700;">${fmtNum(availLic)}</td>
            <td style="white-space:nowrap;">
              ${a.is_paused ? `
                <span style="font-size:11.5px;color:var(--text-muted);">Paused — manage/delete users in Main App</span>
              ` : `
                <div style="display:flex;gap:4px;flex-wrap:wrap;">
                  <button class="btn btn-ghost btn-sm" onclick="PagesOffice.goToAuto(${a.id})">Auto Plan</button>
                  ${isFin ? `<button class="btn btn-primary btn-sm" onclick="PagesOffice.openContinueWarmupModal(${a.id})">↻ Continue</button>` : ""}
                  ${curLabel === "in_warmup" ? `<button class="btn btn-primary btn-sm" onclick="PagesOffice.goToSend(${a.id})">Manual →</button>` : ""}
                  ${curLabel === "warmed_up" ? `<button class="btn btn-ghost btn-sm" onclick="PagesOffice.openContinueWarmupModal(${a.id})">↻ Re-Warm</button>` : ""}
                  <button class="btn btn-ghost btn-sm" onclick="PagesOffice.checkOneHealth(${a.id})">Health</button>
                  ${h ? `<button class="btn btn-ghost btn-sm" onclick='PagesOffice.inspectHealth(${JSON.stringify(h).replace(/'/g, "&#39;")})'>DNS</button>` : ""}
                </div>
              `}
            </td>
          </tr>
        `;
      }).join("");

      const mobileCards = list.map((a) => {
        const h = a.latest_health;
        const ac = cfgByAcc.get(Number(a.id)) || a.auto_config || null;
        const ws = a.warmup_stats || {};
        const curLabel = this._getAccountWarmupState(a, ac);
        const isFin = curLabel === "finished_warmup";
        const availLic = h ? h.licenses_available : Math.max(0, (a.licenses_total || 0) - (a.licenses_used || 0));
        return `
          <div class="ow-mcard" style="${isFin ? "border-color:rgba(245,158,11,0.55);" : (a.is_paused ? "border-color:rgba(239,68,68,0.45);opacity:0.8;" : "")}">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
              <div>
                <div style="font-weight:800;font-size:14px;">${esc(a.name)} ${a.is_paused ? `<span class="badge badge-red" style="font-size:10px;">PAUSED</span>` : ""}</div>
                <div class="mono" style="font-size:11px;color:var(--text-muted);">${esc(a.primary_domain)}</div>
              </div>
              ${isFin ? `<span class="badge badge-amber">🏁 Finished</span>` : (h ? statusBadge(h.overall_status) : `<span class="badge badge-gray">Unchecked</span>`)}
            </div>
            <div class="ow-rail-stats">
              <div class="ow-rail-stat"><div class="ow-rail-stat-k">Day</div><div class="ow-rail-stat-v" style="font-size:13px;">${ac ? `${ac.current_day || 0}/${ac.target_days || "∞"}` : "—"}</div></div>
              <div class="ow-rail-stat"><div class="ow-rail-stat-k">Today</div><div class="ow-rail-stat-v" style="font-size:13px;color:var(--info);">${fmtNum(ws.sent_today)}</div></div>
              <div class="ow-rail-stat"><div class="ow-rail-stat-k">Licenses</div><div class="ow-rail-stat-v" style="font-size:13px;">${fmtNum(availLic)}</div></div>
            </div>
            ${a.is_paused ? `
              <div style="font-size:12px;color:var(--danger);font-weight:600;">Account PAUSED — resume in Main App (or delete users in Main App &rarr; Office Users List).</div>
            ` : `
              <div class="ow-seg-group" style="width:100%;justify-content:space-between;">
                <button type="button" class="ow-seg-btn ${curLabel === "in_warmup" ? "active-blue" : ""}" style="flex:1;" onclick="PagesOffice.setLabel(${a.id}, 'in_warmup')">In Warmup</button>
                <button type="button" class="ow-seg-btn ${curLabel === "warmed_up" ? "active-green" : ""}" style="flex:1;" onclick="PagesOffice.setLabel(${a.id}, 'warmed_up')">Warmed ✓</button>
                <button type="button" class="ow-seg-btn ${curLabel === "none" ? "active-amber" : ""}" style="flex:1;" onclick="PagesOffice.setLabel(${a.id}, 'none')">None</button>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-primary btn-sm" style="flex:1;" onclick="PagesOffice.goToAuto(${a.id})">Auto Plan</button>
                ${isFin ? `<button class="btn btn-success btn-sm" style="flex:1;" onclick="PagesOffice.openContinueWarmupModal(${a.id})">↻ Continue</button>` : ""}
                <button class="btn btn-ghost btn-sm" onclick="PagesOffice.checkOneHealth(${a.id})">Health</button>
                ${h ? `<button class="btn btn-ghost btn-sm" onclick='PagesOffice.inspectHealth(${JSON.stringify(h).replace(/'/g, "&#39;")})'>DNS</button>` : ""}
              </div>
            `}
          </div>
        `;
      }).join("");

      root.innerHTML = `
        <div class="table-wrap ow-desktop-table" style="max-height:640px;overflow-y:auto;">
          <table>
            <thead>
              <tr>
                <th>Office Tenant</th>
                <th>Warmup Label (1-Click)</th>
                <th>Progress &amp; Today</th>
                <th>Health</th>
                <th>Domains</th>
                <th>Licenses</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>${desktopRows}</tbody>
          </table>
        </div>
        <div class="ow-mobile-cards">${mobileCards}</div>
      `;
    };

    document.querySelectorAll("#hc-filter-pills .ow-filter-pill").forEach((b) => {
      b.onclick = () => {
        this.accFilter = b.dataset.af;
        document.querySelectorAll("#hc-filter-pills .ow-filter-pill").forEach((x) => x.classList.toggle("active", x.dataset.af === this.accFilter));
        renderRows();
      };
    });
    document.getElementById("hc-search").oninput = (e) => {
      this.accSearch = e.target.value || "";
      renderRows();
    };
    document.getElementById("hc-sort").onchange = (e) => {
      this.accSort = e.target.value || "priority";
      renderRows();
    };
    document.getElementById("hc-run-all").onclick = async () => {
      const btn = document.getElementById("hc-run-all");
      btn.disabled = true;
      toast("Auditing all Office accounts...");
      try {
        await API.post("/api/office/health-check-all", {});
        toast("All accounts checked!");
        this.render(document.getElementById("page-content"));
      } catch (err) { toast(err.message, "err"); }
      finally { btn.disabled = false; }
    };

    renderRows();
  },

  async setLabel(accountId, label) {
    try {
      let cleanVmtas = false;
      if (label === "warmed_up" || label === "none") {
        cleanVmtas = false;
      }
      await API.post(`/api/office/accounts/${accountId}/warmup-label`, { label, cleanup_vmtas: cleanVmtas });
      const txt = label === "in_warmup" ? "Labeled as In Warmup" : (label === "warmed_up" ? "Marked as Warmed Up ✓" : "Removed warmup label");
      toast(txt);
      this.render(document.getElementById("page-content"));
    } catch (err) { toast(err.message, "err"); }
  },

  goToSend(accountId) {
    this.selectedAccountId = accountId;
    this.subTab = "send";
    this.render(document.getElementById("page-content"));
  },

  goToAuto(accountId) {
    this.autoAccountId = accountId;
    this.subTab = "auto";
    this.render(document.getElementById("page-content"));
  },

  /* =========================================================================
     TAB 2: MANUAL WARMUP SEND & PROGRESS (100% MANUAL — NO AUTO CRON)
     ========================================================================= */
  _renderWarmupSendTab(body, inWarmupAccounts, servers, warmupLists, historyLogs, savedMailboxes = []) {
    if (!inWarmupAccounts.length) {
      body.innerHTML = `
        <div class="card">
          <div class="alert alert-info" style="margin-bottom:12px;">
            No Office accounts are labeled <b>In Warmup</b> yet.
          </div>
          <button class="btn btn-primary" onclick="PagesOffice.subTab='accounts'; PagesOffice.render(document.getElementById('page-content'));">
            Go to Accounts &amp; Health to label accounts for warmup →
          </button>
        </div>
      `;
      return;
    }

    if (!this.selectedAccountId || !inWarmupAccounts.some((a) => a.id === this.selectedAccountId)) {
      this.selectedAccountId = inWarmupAccounts[0].id;
    }
    const selAcc = inWarmupAccounts.find((a) => a.id === this.selectedAccountId) || inWarmupAccounts[0];
    const selBm = selAcc.warmup_bookmark || {};
    let bodyMode = selBm.body_mode || "text";

    body.innerHTML = `
      <div class="card" style="margin:0 0 18px;">
        <div class="card-header">
          <div>
            <div class="card-title">Manual Warmup Send (Test Inbox First, Then Push Drop)</div>
            <div class="card-sub">100% manual — nothing sends automatically. Choose your account, domain(s), users/domain, server(s), test inbox first, then push your drop.</div>
          </div>
          <button class="btn btn-danger btn-sm" id="ws-cleanup">Clean Up Isolated Warmup VMTAs</button>
        </div>

        <!-- 1. Choose Account (ONLY accounts labeled In Warmup — searchable for 20+ accounts) -->
        <div style="display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;flex:1;min-width:260px;max-width:660px;align-items:flex-end;">
            ${inWarmupAccounts.length > 5 ? `
              <div class="form-group" style="margin-bottom:0;width:200px;">
                <label>Filter Account</label>
                <input type="search" id="ws-acc-search" placeholder="Search ${inWarmupAccounts.length} accounts...">
              </div>
            ` : ""}
            <div class="form-group" style="margin-bottom:0;flex:1;min-width:240px;">
              <label>1. Account in Warmup (${inWarmupAccounts.length})</label>
              <select id="ws-acc">
                ${inWarmupAccounts.map((a) => {
                  const ws = a.warmup_stats || {};
                  return `<option value="${a.id}" ${a.id === selAcc.id ? "selected" : ""}>${esc(a.name)} (${esc(a.primary_domain || "")}) — Today: ${ws.sent_today || 0} · Last: ${ws.last_sent || 0}</option>`;
                }).join("")}
              </select>
            </div>
          </div>
          <div id="ws-quick-pills" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span class="badge badge-gray" id="ws-pill-doms">Loading domains…</span>
            <span class="badge badge-green" id="ws-pill-inboxed" style="display:none;">0 Inboxed Domains</span>
            <span class="badge badge-blue" id="ws-pill-testusers" style="display:none;">0 Test Users</span>
          </div>
        </div>

        <!-- 2. WARMUP SMTP USERS ON ACCOUNT (Creation & Domain Testing now live in a clean Popup!) -->
        <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--bg-input);margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
            <div>
              <span style="font-size:13px;font-weight:700;">2. Warmup SMTP Users on ${esc(selAcc.name)}</span>
              <span id="ws-users-count" style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">Loading...</span>
              <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Click <b>+ Create / Test Users</b> to test domains for Inbox first in a clean popup, then create Warmup Send users on the green inboxed domains.</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" id="ws-open-popup-btn">+ Create / Test Users</button>
              <button type="button" class="btn btn-danger btn-sm" id="ws-del-selected-btn">Delete Selected</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ws-del-all-btn" style="color:var(--danger);border-color:var(--danger);">Delete All Warmup Users</button>
            </div>
          </div>
          <div id="ws-users-table" style="max-height:230px;overflow-y:auto;">Loading created warmup SMTP users...</div>
        </div>

        <!-- 5. From, Subject, Full Header Format & Bigger Body -->
        <div class="grid grid-2" style="gap:12px;">
          <div class="form-group">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">
              <label style="margin:0;">From Name</label>
              <button type="button" class="etm-trigger-pill" id="ws-from-studio-btn" title="Open Email Tools for From Name">&#10024; Studio</button>
            </div>
            <input type="text" id="ws-from-name" value="${esc(selBm.from_name || "")}" placeholder="e.g. Alex Miller (blank = SMTP user name)">
          </div>
          <div class="form-group">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">
              <label style="margin:0;">Subject</label>
              <button type="button" class="etm-trigger-pill" id="ws-subj-studio-btn" title="Open Email Tools for Subject">&#10024; Studio</button>
            </div>
            <input type="text" id="ws-subj" value="${esc(selBm.subject_template || "Quick update [un_4]")}">
          </div>
        </div>

        <div class="form-group">
          <label>Header Format <span style="font-weight:400;color:var(--text-muted);">(<code>[custom_domain]</code> = SMTP user email, Return-Path = user email)</span></label>
          <textarea id="ws-header" class="mono" rows="6" style="line-height:1.45;">${esc(selBm.header_format || DEFAULT_WARMUP_HEADER)}</textarea>
        </div>

        <div class="form-group">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
            <label style="margin:0;margin-right:8px;">Message Body</label>
            <button type="button" class="btn btn-sm ${bodyMode === "text" ? "btn-primary" : "btn-ghost"} ws-bmode" data-bm="text">Text</button>
            <button type="button" class="btn btn-sm ${bodyMode === "html" ? "btn-primary" : "btn-ghost"} ws-bmode" data-bm="html">Html</button>
            <button type="button" class="btn btn-sm ${bodyMode === "multipart" ? "btn-primary" : "btn-ghost"} ws-bmode" data-bm="multipart">Multipart</button>
            <button type="button" class="pt-bs-tool-btn" id="ws-body-css-inliner" style="margin-left:auto;" title="CSS Inliner">&#129513; CSS Inliner</button>
            <button type="button" class="pt-bs-tool-btn" id="ws-body-hex-encoder" title="Hex Encoder">&#128272; Hex</button>
            <button type="button" class="pt-bs-tool-btn" id="ws-body-img-remover" title="Remove Images (keeps [open] tracking pixel)">&#128683; No Img</button>
            <button type="button" class="etm-trigger-pill" id="ws-body-studio-btn" title="Open Email Tools (Tag Injector, Homoglyph Mixer &amp; Subject Converter)">&#10024; Email Tools</button>
          </div>
          <textarea id="ws-body" rows="8" style="min-height:175px;line-height:1.5;">${esc(selBm.body_template || "Hello,\n\nSharing a brief update for our thread.\n\nBest regards,")}</textarea>
        </div>

        <!-- 5. STEP A: TEST INBOX FIRST (Always-Visible Grouped Multi/Single User Picker + Live Refresh) -->
        <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--bg-input);margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <label style="font-size:12.5px;font-weight:700;margin:0;">Step A — Test Inbox Placement Before Sending Warmup</label>
            <span id="ws-user-badge" style="font-size:11.5px;color:var(--text-muted);">Loading created SMTP users...</span>
          </div>

          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;">
            <select id="ws-group-by" style="width:165px;" title="Group created users by Domain or Account">
              <option value="domain" selected>Group by: Domain</option>
              <option value="account">Group by: Account</option>
            </select>
            <select id="ws-sender-scope" style="width:205px;" title="Show created users from this account or all In-Warmup accounts">
              <option value="account" selected>Users: ${esc(selAcc.name)} only</option>
              <option value="all_warmup">Users: All In-Warmup Accounts</option>
            </select>
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-left:auto;">
              <button type="button" class="btn btn-ghost btn-sm" id="ws-pick-one">1st Only</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ws-next-user" title="Switch to only the next created SMTP user">Next 1 User ↻</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ws-pick-1perdom">1 / Domain</button>
              <button type="button" class="btn btn-primary btn-sm" id="ws-multi-all">Select All</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ws-multi-none">Clear</button>
            </div>
          </div>

          <!-- Always-visible grouped checkbox picker (check 1 user, multiple users, a whole domain/account, or Select All!) -->
          <div id="ws-multi-users-wrap" style="margin-bottom:10px;border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:var(--bg-card);">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
              <span id="ws-multi-count" style="font-size:12px;color:var(--text-muted);">0 user(s) selected</span>
              <span style="font-size:11px;color:var(--text-muted);">Check 1 user, multiple users, a whole group, or click <b>Select All</b></span>
            </div>
            <div id="ws-multi-users-box" style="max-height:210px;overflow-y:auto;"></div>
          </div>

          <!-- Saved Test Mailboxes Picker (with IMAP Inbox/Spam verification!) -->
          <div style="margin-bottom:8px;border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:var(--bg-card);">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
              <span style="font-size:12px;font-weight:700;">Saved Test Mailboxes <span style="font-weight:400;color:var(--text-muted);">(IMAP auto-checks Inbox vs Spam)</span></span>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-ghost btn-sm" id="ws-mb-all">All</button>
                <button type="button" class="btn btn-ghost btn-sm" id="ws-mb-none">None</button>
              </div>
            </div>
            ${savedMailboxes.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${savedMailboxes.map((m, idx) => {
                  const hasImap = m.protocol !== "none" && !!m.imap_host;
                  return `
                    <label style="display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border:1px solid var(--border);border-radius:999px;font-size:12px;cursor:pointer;background:var(--bg-input);">
                      <input type="checkbox" class="ws-mb-cb" value="${m.id}" data-email="${esc(m.email)}">
                      <span class="mono">${esc(m.email)}</span>
                      <span class="badge ${hasImap ? "badge-green" : "badge-gray"}" style="font-size:10px;">${hasImap ? "IMAP" : esc(m.provider || "Manual")}</span>
                    </label>
                  `;
                }).join("")}
              </div>
            ` : `<div style="font-size:12px;color:var(--text-muted);">No saved test mailboxes yet — add them in <b>Test Mailboxes</b> or type email(s) below.</div>`}
          </div>

          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input type="text" id="ws-test-emails" placeholder="Optional extra test mailbox(es): test1@gmail.com; test2@outlook.com" style="flex:1;min-width:260px;">
            <button class="btn btn-primary" id="ws-test-btn" style="white-space:nowrap;">Send Test Email</button>
            <button class="btn btn-ghost" id="ws-test-refresh" style="white-space:nowrap;display:none;">Refresh Status &amp; IMAP</button>
          </div>
          <div id="ws-test-results" style="margin-top:10px;"></div>
        </div>

        <!-- 6. STEP B: PUSH MANUAL WARMUP DROP -->
        <div style="border:1px solid var(--success);border-radius:10px;padding:14px;background:var(--bg-input);">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
            <label style="font-size:12.5px;font-weight:700;color:var(--success);margin:0;">Step B — Push Manual Warmup Drop (After Confirming Inbox Above)</label>
            <span id="ws-drop-senders-hint" style="font-size:11.5px;color:var(--text-muted);">Uses selected user(s) or all created users on ${esc(selAcc.name)}</span>
          </div>
          <div style="display:grid;grid-template-columns:2fr 1fr 1fr 0.8fr;gap:10px;align-items:end;">
            <div class="form-group" style="margin-bottom:0;">
              <label>Uploaded Warmup Email List</label>
              <select id="ws-list">
                <option value="">-- Choose an uploaded warmup list --</option>
                ${warmupLists.map((l) => `<option value="${l.id}" data-total="${l.email_count || 0}" data-offset="${l.last_offset || 0}" ${String(selBm.warmup_list_id || "") === String(l.id) ? "selected" : ""}>${esc(l.name)} (${fmtNum(l.email_count)} emails${l.last_offset ? ` · next #${fmtNum(l.last_offset)}` : ""})</option>`).join("")}
              </select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Start From Email # (Offset)</label>
              <input type="number" id="ws-offset" value="0" min="0" step="1" placeholder="e.g. 0, 1000, 10000">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>How Many Emails to Send</label>
              <input type="number" id="ws-count" value="10" min="1" max="50000">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Delay (sec)</label>
              <input type="number" id="ws-delay" value="0.5" min="0" max="30" step="0.1">
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px;">
            <span id="ws-slice-preview" style="font-size:12px;color:var(--text-muted);">Select a warmup list to see the exact email slice (#start → #end).</span>
            <button class="btn btn-success" id="ws-drop-btn" style="padding:10px 30px;font-size:14px;">Send Warmup Drop</button>
          </div>
        </div>
      </div>

      <!-- WARMUP PROGRESS HISTORY RIGHT BELOW -->
      <div class="card" style="max-width:1180px;margin:0 auto;">
        <div class="card-header">
          <div>
            <div class="card-title">Warmup Progress Tracker</div>
            <div class="card-sub">Every manual warmup drop you push is tracked day-by-day here and reflected in Accounts &amp; Health</div>
          </div>
          <select id="ws-hist-filter" style="width:240px;">
            <option value="">All Accounts</option>
            ${inWarmupAccounts.map((a) => `<option value="${a.id}" ${a.id === selAcc.id ? "selected" : ""}>${esc(a.name)} only</option>`).join("")}
          </select>
        </div>
        <div id="ws-hist-table"></div>
      </div>
    `;

    // Body mode switcher
    document.querySelectorAll(".ws-bmode").forEach((b) => {
      b.onclick = () => {
        bodyMode = b.dataset.bm;
        document.querySelectorAll(".ws-bmode").forEach((x) => x.className = `btn btn-sm ws-bmode ${x.dataset.bm === bodyMode ? "btn-primary" : "btn-ghost"}`);
      };
    });

    // Email Tools buttons for Warmup Send
    const openWsStudio = (target, elId, label) => {
      if (!window.EmailToolsModal) return toast("Email Tools unavailable — refresh page (Ctrl+F5)", "err");
      const ctx = {
        fromName: document.getElementById("ws-from-name")?.value || "",
        subject: document.getElementById("ws-subj")?.value || "",
        body: document.getElementById("ws-body")?.value || "",
      };
      window.EmailToolsModal.open({
        target,
        label,
        initialValue: document.getElementById(elId)?.value || "",
        context: ctx,
        undoKey: elId,
        onApply: (val, meta) => {
          const eff = meta?.applyTarget || target;
          const destId = eff === "body" ? "ws-body" : (eff === "from_name" ? "ws-from-name" : "ws-subj");
          const destLabel = eff === "body" ? "Warmup Body" : (eff === "from_name" ? "Warmup FromName" : "Warmup Subject");
          const el = document.getElementById(destId);
          if (el) el.value = val;
          if (eff === "body" && bodyMode === "text" && /<[a-zA-Z!/]|&#/.test(String(val || ""))) {
            bodyMode = "html";
            document.querySelectorAll(".ws-bmode").forEach((x) => x.className = `btn btn-sm ws-bmode ${x.dataset.bm === bodyMode ? "btn-primary" : "btn-ghost"}`);
            toast(`Applied changes to ${destLabel} (switched Body Mode to Html)`);
          } else {
            toast(`Applied changes to ${destLabel}`);
          }
        },
      });
    };
    document.getElementById("ws-from-studio-btn")?.addEventListener("click", () => openWsStudio("from_name", "ws-from-name", "Warmup FromName"));
    document.getElementById("ws-subj-studio-btn")?.addEventListener("click", () => openWsStudio("subject", "ws-subj", "Warmup Subject"));
    document.getElementById("ws-body-studio-btn")?.addEventListener("click", () => openWsStudio("body", "ws-body", "Warmup Body"));
    const openWsTransform = (tab) => { /* BTS_WS_HANDLERS */
      if (!window.BodyTransformStudio) return toast("Body HTML Studio unavailable — refresh (Ctrl+F5)", "err");
      window.BodyTransformStudio.open({
        tab,
        undoKey: "ws-body-transform",
        getHtml: () => document.getElementById("ws-body")?.value || "",
        onApply: (val) => {
          const el = document.getElementById("ws-body");
          if (el) { el.value = val; el.dispatchEvent(new Event("input", { bubbles: true })); }
        },
      });
    };
    document.getElementById("ws-body-css-inliner")?.addEventListener("click", () => openWsTransform("inliner"));
    document.getElementById("ws-body-hex-encoder")?.addEventListener("click", () => openWsTransform("hex"));
    document.getElementById("ws-body-img-remover")?.addEventListener("click", () => openWsTransform("images"));

    // Domain loader & created SMTP Users manager for selected account
    let domList = [];
    let allAccountUsers = [];
    let accountUsers = []; // Warmup Send users shown on main page
    let testUsers = [];    // Test users managed inside the popup
    let domainInboxMap = {};
    let availSenders = [];
    let lastTestState = null;

    const groupSenders = (senders, groupBy) => {
      const map = new Map();
      for (const s of (senders || [])) {
        const gKey = groupBy === "account"
          ? `${s.account_name || ("Account #" + (s.account_id || ""))}`
          : `${s.domain || "unknown"}`;
        if (!map.has(gKey)) map.set(gKey, []);
        map.get(gKey).push(s);
      }
      return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    };

    const syncGroupHeaderStates = () => {
      const box = document.getElementById("ws-multi-users-box");
      if (!box) return;
      box.querySelectorAll(".ws-grp-cb").forEach((gcb) => {
        const g = gcb.dataset.grp;
        const items = Array.from(box.querySelectorAll(`.ws-multi-cb[data-grp="${g}"]`));
        gcb.checked = items.length > 0 && items.every((c) => c.checked);
        gcb.indeterminate = items.some((c) => c.checked) && !gcb.checked;
      });
    };

    const updateMultiCount = () => {
      syncGroupHeaderStates();
      const cnt = document.querySelectorAll(".ws-multi-cb:checked").length;
      const tot = document.querySelectorAll(".ws-multi-cb").length;
      const el = document.getElementById("ws-multi-count");
      if (el) el.innerHTML = `<b style="color:var(--info);">${cnt}</b> of <b>${tot}</b> user(s) selected`;
      const btn = document.getElementById("ws-test-btn");
      if (btn && !btn.disabled) {
        btn.textContent = cnt > 0 ? `Send Test Email (${cnt} user${cnt > 1 ? "s" : ""})` : "Send Test Email";
      }
      updateDropHint();
    };

    const updateDropHint = () => {
      const el = document.getElementById("ws-drop-senders-hint");
      if (!el) return;
      const tableChecked = document.querySelectorAll(".ws-u-cb:checked").length;
      const multiChecked = document.querySelectorAll(".ws-multi-cb:checked").length;
      if (multiChecked > 0) {
        el.innerHTML = `Will send with <b style="color:var(--success);">${multiChecked}</b> user(s) checked in Step A`;
      } else if (tableChecked > 0) {
        el.innerHTML = `Will send with <b style="color:var(--success);">${tableChecked}</b> user(s) checked in section 4`;
      } else {
        el.innerHTML = `Will send with all <b>${availSenders.length}</b> created user(s) (no need to re-select domains)`;
      }
    };

    const populateUserPicker = (senders, selectOnlyKey = null) => {
      availSenders = senders || [];
      const multiBox = document.getElementById("ws-multi-users-box");
      const badgeEl = document.getElementById("ws-user-badge");
      const groupBy = document.getElementById("ws-group-by") ? document.getElementById("ws-group-by").value : "domain";
      if (!multiBox) return;
      const prevMulti = selectOnlyKey
        ? new Set([selectOnlyKey])
        : new Set(Array.from(document.querySelectorAll(".ws-multi-cb:checked")).map((c) => c.value));

      if (!availSenders.length) {
        multiBox.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:6px;">No created SMTP users available yet — create them in section 4 above.</div>`;
        if (badgeEl) badgeEl.textContent = "0 created warmup SMTP users";
        updateMultiCount();
        return;
      }
      if (badgeEl) {
        const uniq = new Set(availSenders.map((s) => s.smtp_user)).size;
        badgeEl.innerHTML = `<b style="color:var(--success);">${uniq}</b> created SMTP user(s) ready (${availSenders.length} server VMTA slot(s))`;
      }

      const groups = groupSenders(availSenders, groupBy);
      // If nothing was checked yet (first load), auto-check the 1st user so user can test immediately or check more!
      const hasPrevValid = Array.from(prevMulti).some((k) =>
        availSenders.some((s) => `${s.server_id}|${String(s.smtp_user || "").toLowerCase()}` === k)
      );
      let firstKey = "";
      if (!hasPrevValid && groups.length && groups[0][1].length) {
        const f = groups[0][1][0];
        firstKey = `${f.server_id}|${String(f.smtp_user || "").toLowerCase()}`;
      }

      multiBox.innerHTML = groups.map(([gLabel, items], gi) => `
        <div style="margin-bottom:6px;border:1px solid var(--border);border-radius:6px;padding:6px 8px;">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;margin-bottom:4px;cursor:pointer;color:var(--info);">
            <input type="checkbox" class="ws-grp-cb" data-grp="${gi}">
            <span>${groupBy === "account" ? "Account: " : "Domain: "}${esc(gLabel)}</span>
            <span style="font-weight:400;color:var(--text-muted);">(${items.length})</span>
          </label>
          <div style="display:flex;flex-direction:column;gap:3px;padding-left:18px;">
            ${items.map((s) => {
              const key = `${s.server_id}|${String(s.smtp_user || "").toLowerCase()}`;
              const isChecked = hasPrevValid ? prevMulti.has(key) : (key === firstKey);
              const extra = groupBy === "account" ? s.server_name : `${s.account_name ? s.account_name + " · " : ""}${s.server_name}`;
              return `
                <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;cursor:pointer;">
                  <span><input type="checkbox" class="ws-multi-cb" data-grp="${gi}" data-dom="${esc(String(s.domain || "").toLowerCase())}" value="${esc(key)}" ${isChecked ? "checked" : ""}> <span class="mono">${esc(s.smtp_user)}</span></span>
                  <span class="badge badge-blue" style="font-size:10.5px;">${esc(extra)}</span>
                </label>
              `;
            }).join("")}
          </div>
        </div>
      `).join("");

      multiBox.querySelectorAll(".ws-grp-cb").forEach((gcb) => {
        gcb.onchange = () => {
          const g = gcb.dataset.grp;
          multiBox.querySelectorAll(`.ws-multi-cb[data-grp="${g}"]`).forEach((cb) => cb.checked = gcb.checked);
          updateMultiCount();
        };
      });
      multiBox.querySelectorAll(".ws-multi-cb").forEach((cb) => {
        cb.onchange = updateMultiCount;
      });
      updateMultiCount();
    };

    const updateQuickPills = () => {
      const domPill = document.getElementById("ws-pill-doms");
      const inbPill = document.getElementById("ws-pill-inboxed");
      const tstPill = document.getElementById("ws-pill-testusers");
      if (domPill) domPill.textContent = `${domList.length} verified domain${domList.length === 1 ? "" : "s"}`;
      const inboxedDoms = Object.entries(domainInboxMap || {}).filter(([, v]) => v && v.placement === "inbox");
      if (inbPill) {
        inbPill.style.display = inboxedDoms.length ? "inline-flex" : "none";
        inbPill.textContent = `✓ ${inboxedDoms.length} Inboxed Domain${inboxedDoms.length === 1 ? "" : "s"}`;
      }
      if (tstPill) {
        tstPill.style.display = testUsers.length ? "inline-flex" : "none";
        tstPill.textContent = `${testUsers.length} Test User${testUsers.length === 1 ? "" : "s"} in Popup`;
      }
    };

    const renderUsersTable = () => {
      const box = document.getElementById("ws-users-table");
      const cntEl = document.getElementById("ws-users-count");
      if (!box) return;
      if (cntEl) cntEl.innerHTML = `<b>${accountUsers.length}</b> warmup send user(s)`;
      if (!accountUsers.length) {
        box.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:12px 6px;">No warmup send users yet on <b>${esc(selAcc.name)}</b>. Click <b>+ Create / Test Users</b> above to test domains for Inbox and create warmup send users!</div>`;
        return;
      }
      box.innerHTML = `
        <div class="table-wrap"><table style="font-size:12px;">
          <thead>
            <tr>
              <th style="width:28px;"><input type="checkbox" id="ws-u-all"></th>
              <th>SMTP User</th>
              <th>Domain</th>
              <th>PowerMTA Server(s) &amp; VMTA</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${accountUsers.map((u) => {
              const srvs = (u.deployed_servers || []).filter((d) => d.active !== false);
              const srvHtml = srvs.length
                ? srvs.map((d) => `<span class="badge badge-blue" title="${esc(d.vmta_name || "")}">${esc(d.server_name)}</span>`).join(" ")
                : `<span class="badge badge-gray">No VMTA</span>`;
              const domKey = String(u.domain || "").toLowerCase();
              const domInfo = domainInboxMap[domKey];
              const domBadge = domInfo && domInfo.placement === "inbox"
                ? `<span class="badge badge-green" style="font-size:10px;margin-left:4px;">INBOX ✓</span>`
                : (domInfo && domInfo.placement === "spam" ? `<span class="badge badge-red" style="font-size:10px;margin-left:4px;">SPAM</span>` : "");
              const firstSrvId = srvs.length ? srvs[0].server_id : "";
              return `
                <tr>
                  <td><input type="checkbox" class="ws-u-cb" value="${u.id}"></td>
                  <td class="mono">${esc(u.user_principal_name)}</td>
                  <td class="mono">${esc(u.domain)}${domBadge}</td>
                  <td>${srvHtml}</td>
                  <td>${statusBadge(u.status || "active")}</td>
                  <td style="white-space:nowrap;">
                    <button type="button" class="btn btn-ghost btn-sm ws-pick-user" data-upn="${esc(u.user_principal_name)}" data-dom="${esc(u.domain)}" data-sid="${firstSrvId}">Test</button>
                    <button type="button" class="btn btn-danger btn-sm ws-del-one" data-uid="${u.id}" data-upn="${esc(u.user_principal_name)}">Delete</button>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table></div>
      `;
      const allCb = document.getElementById("ws-u-all");
      if (allCb) {
        allCb.onchange = () => {
          document.querySelectorAll(".ws-u-cb").forEach((c) => c.checked = allCb.checked);
          updateDropHint();
        };
      }
      document.querySelectorAll(".ws-u-cb").forEach((c) => { c.onchange = updateDropHint; });
      document.querySelectorAll(".ws-pick-user").forEach((btn) => {
        btn.onclick = () => {
          const upn = (btn.dataset.upn || "").toLowerCase();
          const sid = btn.dataset.sid || "";
          const targetKey = sid ? `${sid}|${upn}` : "";
          document.querySelectorAll(".ws-multi-cb").forEach((cb) => {
            cb.checked = (targetKey && cb.value === targetKey) || (!targetKey && cb.value.endsWith(`|${upn}`));
          });
          updateMultiCount();
          document.getElementById("ws-test-emails").focus();
          toast(`Selected ${upn} in Step A — ready to test!`);
        };
      });
      document.querySelectorAll(".ws-del-one").forEach((btn) => {
        btn.onclick = () => deleteWarmupUsers([Number(btn.dataset.uid)], `Delete ${btn.dataset.upn} from Office 365 account, PowerMTA server(s)/VMTAs, and this app?`);
      });
    };

    const syncUsersState = (usersArr, inboxMap) => {
      allAccountUsers = usersArr || [];
      accountUsers = allAccountUsers.filter((u) => (u.user_purpose || "warmup") !== "test");
      testUsers = allAccountUsers.filter((u) => u.user_purpose === "test");
      if (inboxMap && typeof inboxMap === "object") {
        domainInboxMap = inboxMap;
      }
      updateQuickPills();
      renderUsersTable();
    };

    const loadAccountUsers = async () => {
      const aid = Number(document.getElementById("ws-acc").value);
      try {
        const res = await API.get(`/api/office/accounts/${aid}/warmup-users?purpose=all`);
        syncUsersState(res.users || [], res.domain_inbox_map || {});
      } catch (_) {}
    };

    const loadWarmupSenders = async () => {
      const aid = Number(document.getElementById("ws-acc").value);
      const scope = document.getElementById("ws-sender-scope") ? document.getElementById("ws-sender-scope").value : "account";
      const qs = new URLSearchParams();
      qs.set("scope", scope);
      try {
        const res = await API.get(`/api/office/accounts/${aid}/warmup-senders?${qs.toString()}`);
        populateUserPicker(res.senders || []);
      } catch (_) {}
      renderUsersTable();
    };

    const deleteWarmupUsers = async (userIds, confirmMsg, deleteAllAccount = false, purposeFilter = null) => {
      if (confirmMsg && !confirm(confirmMsg)) return false;
      const aid = Number(document.getElementById("ws-acc").value);
      toast("Deleting user(s) from PowerMTA VMTAs & Office 365 account...");
      try {
        const payload = deleteAllAccount
          ? { account_id: aid, delete_from_office: true, ...(purposeFilter ? { user_purpose: purposeFilter } : {}) }
          : { user_ids: userIds, delete_from_office: true };
        const res = await API.post("/api/office/warmup/users/delete", payload);
        const pmtaRem = Number(
          res.removed_vmtas != null
            ? res.removed_vmtas
            : (res.pmta_results || []).reduce((s, r) => s + (r.removed || 0), 0)
        );
        const officeErrs = Array.isArray(res.office_errors) ? res.office_errors.filter(Boolean) : [];
        const pmtaErrs = Array.isArray(res.pmta_errors) ? res.pmta_errors.filter(Boolean) : [];
        const warn = officeErrs.length ? ` (Office warnings: ${officeErrs[0]})` : "";
        toast(`Deleted ${res.deleted_db} user(s) · Office 365: ${res.deleted_office} · PMTA VMTAs removed: ${pmtaRem}${warn}`);
        await loadAccountUsers();
        await loadWarmupSenders();
        // Completion confirmation popup
        document.getElementById("po-o365-delete-done-modal")?.remove();
        const hasWarn = officeErrs.length > 0 || pmtaErrs.length > 0 || res.ok === false;
        const pop = document.createElement("div");
        pop.id = "po-o365-delete-done-modal";
        pop.className = "modal-backdrop";
        pop.style.zIndex = "1100";
        pop.innerHTML = `
          <div class="modal-card" style="max-width:460px;width:92vw;padding:20px 22px;">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
              <span style="width:38px;height:38px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;flex-shrink:0;${hasWarn ? "background:rgba(245,158,11,0.16);color:#d97706;" : "background:rgba(34,197,94,0.16);color:#16a34a;"}">${hasWarn ? "!" : "&#10003;"}</span>
              <div>
                <h3 style="margin:0;font-size:16px;">${hasWarn ? "Users Deleted (With Warnings)" : "Users Deleted Successfully"}</h3>
                <div style="font-size:12px;color:var(--text-muted);">Office 365 &amp; PowerMTA cleanup finished</div>
              </div>
            </div>
            <div style="padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);font-size:13px;line-height:1.6;margin-bottom:14px;">
              <div><b>Users Deleted (App DB):</b> ${Number(res.deleted_db || 0)} user(s)</div>
              <div><b>Deleted from Microsoft 365:</b> ${Number(res.deleted_office || 0)} user(s)</div>
              <div><b>PowerMTA VMTAs Removed:</b> ${pmtaRem} VMTA(s)</div>
              ${officeErrs.length ? `<div style="margin-top:8px;color:var(--warning);font-size:12px;"><b>Office Warnings (${officeErrs.length}):</b> ${esc(officeErrs.slice(0, 3).join(" · "))}</div>` : ""}
              ${pmtaErrs.length ? `<div style="margin-top:6px;color:var(--danger);font-size:12px;"><b>PMTA Errors (${pmtaErrs.length}):</b> ${esc(pmtaErrs.slice(0, 3).join(" · "))}</div>` : ""}
            </div>
            <div style="display:flex;justify-content:flex-end;">
              <button type="button" class="btn btn-primary" id="po-del-done-ok">OK</button>
            </div>
          </div>
        `;
        document.body.appendChild(pop);
        pop.querySelector("#po-del-done-ok").onclick = () => pop.remove();
        pop.onclick = (ev) => { if (ev.target === pop) pop.remove(); };
        return true;
      } catch (err) {
        toast(err.message, "err");
        return false;
      }
    };

    const loadDoms = async (aid) => {
      const res = await API.get(`/api/office/accounts/${aid}/domains?verified_only=true`);
      domList = (res.domains || []).filter((d) => !String(d.domain || "").endsWith(".onmicrosoft.com"));
      await loadAccountUsers();
      await loadWarmupSenders();
    };
    loadDoms(selAcc.id);

    /* -----------------------------------------------------------------------
       POPUP MODAL: CREATE TEST USERS (INBOX CHECK) OR WARMUP SEND USERS
       ----------------------------------------------------------------------- */
    const openCreateTestPopup = (initialPurpose = "test", precheckDomains = null) => {
      const existing = document.getElementById("ws-users-popup-overlay");
      if (existing) existing.remove();

      let popupPurpose = initialPurpose; // "test" | "warmup"
      let selectedDoms = new Set((precheckDomains || []).map((d) => String(d).toLowerCase()));
      let selectedServerIds = new Set(servers.map((s) => Number(s.id)));
      let selectedMbIds = new Set(savedMailboxes.length ? [Number(savedMailboxes[0].id)] : []);
      let testingBusy = false;

      const overlay = document.createElement("div");
      overlay.id = "ws-users-popup-overlay";
      overlay.style.cssText = "position:fixed;inset:0;background:rgba(2,6,23,0.72);backdrop-filter:blur(3px);z-index:9999;display:flex;align-items:center;justify-content:center;padding:18px;";

      overlay.innerHTML = `
        <div id="ws-popup-card" style="width:100%;max-width:1140px;max-height:92vh;overflow-y:auto;background:var(--bg-card);border:1px solid var(--border);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,0.45);padding:18px 20px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:12px;border-bottom:1px solid var(--border);margin-bottom:14px;">
            <div>
              <div style="font-size:16px;font-weight:800;">Create &amp; Test Office SMTP Users — <span style="color:var(--info);">${esc(selAcc.name)}</span></div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                Fast batch user creation ($batch + 1-shot VMTA deploy). Choose <b>Test Domains</b> to check Inbox first in green, or <b>Warmup Send Users</b> to add directly to the main page.
              </div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="pop-close-x" style="font-size:16px;padding:4px 10px;">✕</button>
          </div>

          <!-- Purpose Switcher -->
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">
            <button type="button" id="pop-mode-test" style="text-align:left;padding:12px 14px;border-radius:10px;cursor:pointer;border:2px solid var(--info);background:var(--bg-input);color:var(--text-primary);">
              <div style="font-weight:800;font-size:13.5px;">1. Test Users (Inbox Check Domains)</div>
              <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Create 1 test user per domain, test All at Once or One by One with clean inbox-guaranteed email, highlight green INBOX domains.</div>
            </button>
            <button type="button" id="pop-mode-warmup" style="text-align:left;padding:12px 14px;border-radius:10px;cursor:pointer;border:2px solid var(--border);background:var(--bg-input);color:var(--text-primary);">
              <div style="font-weight:800;font-size:13.5px;">2. Warmup Send Users (Appear on Main Page)</div>
              <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Pick your green inboxed domains, choose number of users/domain &amp; servers, and create Warmup Send users ready to warm up.</div>
            </button>
          </div>

          <!-- Green Inboxed Domains Promotion Bar (shown whenever >=1 domain is verified INBOX!) -->
          <div id="pop-inboxed-bar" style="display:none;border:1px solid #22c55e;background:rgba(34,197,94,0.10);border-radius:10px;padding:10px 14px;margin-bottom:14px;"></div>

          <!-- Domain Picker -->
          <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:var(--bg-input);margin-bottom:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
              <div style="font-size:12.5px;font-weight:700;">
                Choose Domain(s) <span id="pop-dom-count" style="color:var(--info);font-weight:600;"></span>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                <input type="text" id="pop-dom-filter" placeholder="Filter domains..." style="width:170px;padding:4px 8px;font-size:12px;">
                <button type="button" class="btn btn-sm" id="pop-dom-inboxed" style="background:#16a34a;color:#fff;border:none;">✓ Inboxed Only</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pop-dom-first5">First 5</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pop-dom-first10">First 10</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pop-dom-all">All</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pop-dom-none">None</button>
              </div>
            </div>
            <div class="scroll-box" id="pop-dom-box" style="max-height:175px;"></div>
          </div>

          <!-- Servers + Users per Domain + Distribution -->
          <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:10px;align-items:end;margin-bottom:12px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);">
            <div>
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">PowerMTA Server(s)</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px;">
                ${servers.map((s) => `<label class="checkbox-row"><input type="checkbox" class="pop-srv-cb" value="${s.id}" checked> <b>${esc(s.name)}</b> <span class="mono" style="font-size:11px;color:var(--text-muted);">${esc(s.main_ip)}</span></label>`).join("")}
              </div>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label style="font-size:12px;">Users per Domain</label>
              <input type="number" id="pop-upd" value="1" min="1" max="50">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label style="font-size:12px;">Server Distribution</label>
              <select id="pop-dist">
                <option value="replicate">All checked servers</option>
                <option value="split">Split across servers</option>
              </select>
            </div>
            <div class="form-group" style="margin-bottom:0;grid-column:1 / -1;">
              <label for="pop-display-name" style="font-size:12px;">Display Name / From Name <span style="font-weight:400;color:var(--text-muted);">(optional — leave blank for random person names, or enter 1 name / multiple lines to rotate)</span></label>
              <textarea id="pop-display-name" rows="2" style="min-height:42px;font-size:12.5px;" placeholder="Optional: e.g. McAfee Associate (one per line to rotate across created users)"></textarea>
            </div>
          </div>

          <!-- Saved Test Mailboxes (shown in Test Mode!) -->
          <div id="pop-mb-wrap" style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:var(--bg-input);margin-bottom:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
              <div style="font-size:12px;font-weight:700;">Saved Test Mailboxes <span style="font-weight:400;color:var(--text-muted);">(IMAP auto-checks Inbox vs Spam · ultra-clean plain email)</span></div>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-ghost btn-sm" id="pop-mb-all">All</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pop-mb-none">None</button>
              </div>
            </div>
            ${savedMailboxes.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${savedMailboxes.map((m, idx) => {
                  const hasImap = m.protocol !== "none" && !!m.imap_host;
                  return `
                    <label style="display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border:1px solid var(--border);border-radius:999px;font-size:12px;cursor:pointer;background:var(--bg-card);">
                      <input type="checkbox" class="pop-mb-cb" value="${m.id}" ${idx === 0 ? "checked" : ""}>
                      <span class="mono">${esc(m.email)}</span>
                      <span class="badge ${hasImap ? "badge-green" : "badge-gray"}" style="font-size:10px;">${hasImap ? "IMAP" : esc(m.provider || "Manual")}</span>
                    </label>
                  `;
                }).join("")}
              </div>
            ` : `<div style="font-size:12px;color:var(--warning);">No saved test mailboxes configured yet. Add one in <b>Mailboxes &amp; Settings</b> to verify Inbox placement.</div>`}
          </div>

          <!-- Primary Create Action Row -->
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
            <span id="pop-action-hint" style="font-size:12px;color:var(--text-muted);"></span>
            <div style="display:flex;gap:8px;align-items:center;">
              <button type="button" class="btn btn-primary" id="pop-create-btn" style="padding:9px 20px;font-weight:700;"></button>
            </div>
          </div>

          <!-- Popup Test Users & Live Inbox Results Table (Visible in Test Mode) -->
          <div id="pop-test-section" style="border:1px solid var(--border);border-radius:10px;padding:12px;background:var(--bg-input);">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
              <div>
                <span style="font-size:13px;font-weight:700;">Created Test Users &amp; Live Domain Inbox Results</span>
                <span id="pop-test-count" style="font-size:11.5px;color:var(--text-muted);margin-left:6px;"></span>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-success btn-sm" id="pop-test-all-btn">▶ Test All at Once (Clean Inbox Check)</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pop-del-all-test-btn" style="color:var(--danger);border-color:var(--danger);">Clean Up All Test Users</button>
              </div>
            </div>
            <div id="pop-test-status" style="display:none;margin-bottom:8px;"></div>
            <div id="pop-test-table" style="max-height:240px;overflow-y:auto;"></div>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      const closePopup = () => {
        overlay.remove();
        document.removeEventListener("keydown", onEsc);
      };
      const onEsc = (e) => { if (e.key === "Escape") closePopup(); };
      document.addEventListener("keydown", onEsc);
      overlay.onclick = (e) => { if (e.target === overlay) closePopup(); };
      overlay.querySelector("#pop-close-x").onclick = closePopup;

      const getSelectedPopupMailboxes = () =>
        Array.from(overlay.querySelectorAll(".pop-mb-cb:checked")).map((c) => Number(c.value));

      const getSelectedPopupServers = () =>
        Array.from(overlay.querySelectorAll(".pop-srv-cb:checked")).map((c) => Number(c.value));

      const renderInboxedBar = () => {
        const bar = overlay.querySelector("#pop-inboxed-bar");
        const inboxedList = Object.entries(domainInboxMap || {})
          .filter(([, info]) => info && info.placement === "inbox")
          .map(([d, info]) => ({ domain: d, detail: info.detail || "INBOX" }))
          .sort((a, b) => a.domain.localeCompare(b.domain));
        if (!inboxedList.length) {
          bar.style.display = "none";
          return;
        }
        bar.style.display = "block";
        bar.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div style="font-weight:800;font-size:13px;color:#22c55e;">✓ ${inboxedList.length} Inboxed Domain${inboxedList.length > 1 ? "s" : ""} Ready for Warmup Send</div>
            <button type="button" class="btn btn-success btn-sm" id="pop-promote-inboxed-btn">Use Selected Inboxed Domains → Create Warmup Users</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${inboxedList.map((it) => `
              <label style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #22c55e;border-radius:999px;background:rgba(34,197,94,0.16);color:#22c55e;font-size:12px;font-weight:700;cursor:pointer;">
                <input type="checkbox" class="pop-inb-cb" value="${esc(it.domain)}" checked>
                <span class="mono">${esc(it.domain)}</span>
                <span style="font-size:10.5px;opacity:0.9;">(${esc(it.detail)})</span>
              </label>
            `).join("")}
          </div>
        `;
        bar.querySelector("#pop-promote-inboxed-btn").onclick = () => {
          const picked = Array.from(bar.querySelectorAll(".pop-inb-cb:checked")).map((c) => c.value.toLowerCase());
          if (!picked.length) return toast("Check at least one green inboxed domain first.", "err");
          selectedDoms = new Set(picked);
          popupPurpose = "warmup";
          const updEl = overlay.querySelector("#pop-upd");
          if (updEl && Number(updEl.value || 1) < 2) updEl.value = Math.max(2, Number(selBm.users_per_domain || 2));
          syncModeUI();
          renderPopupDoms();
          toast(`Loaded ${picked.length} inboxed domain(s) into Warmup Send mode — pick your user count & click Create!`);
        };
      };

      const renderPopupDoms = () => {
        const q = (overlay.querySelector("#pop-dom-filter").value || "").trim().toLowerCase();
        const warmupCountByDom = {};
        const testCountByDom = {};
        for (const u of accountUsers) {
          const d = String(u.domain || "").toLowerCase();
          warmupCountByDom[d] = (warmupCountByDom[d] || 0) + 1;
        }
        for (const u of testUsers) {
          const d = String(u.domain || "").toLowerCase();
          testCountByDom[d] = (testCountByDom[d] || 0) + 1;
        }
        // Sort green INBOX domains to the top so they're effortless to spot!
        const rows = domList
          .filter((d) => !q || String(d.domain || "").toLowerCase().includes(q))
          .sort((a, b) => {
            const pa = (domainInboxMap[String(a.domain || "").toLowerCase()] || {}).placement === "inbox" ? 0 : 1;
            const pb = (domainInboxMap[String(b.domain || "").toLowerCase()] || {}).placement === "inbox" ? 0 : 1;
            if (pa !== pb) return pa - pb;
            return String(a.domain || "").localeCompare(String(b.domain || ""));
          });

        overlay.querySelector("#pop-dom-count").textContent = `(${selectedDoms.size} selected / ${domList.length} verified)`;
        overlay.querySelector("#pop-dom-box").innerHTML = rows.length ? rows.map((d) => {
          const domLow = String(d.domain || "").toLowerCase();
          const wCnt = warmupCountByDom[domLow] || 0;
          const tCnt = testCountByDom[domLow] || 0;
          const info = domainInboxMap[domLow];
          const isInb = info && info.placement === "inbox";
          const isSpam = info && info.placement === "spam";
          const rowStyle = isInb
            ? "background:rgba(34,197,94,0.14);border-color:#22c55e;"
            : (isSpam ? "background:rgba(239,68,68,0.08);border-color:rgba(239,68,68,0.35);" : "");
          return `
            <label class="select-row" style="${rowStyle}">
              <span>
                <input type="checkbox" class="pop-dom-cb" value="${esc(domLow)}" ${selectedDoms.has(domLow) ? "checked" : ""}>
                <span class="mono" style="${isInb ? "color:#22c55e;font-weight:700;" : ""}">${esc(d.domain)}</span>
              </span>
              <span style="display:flex;gap:4px;align-items:center;">
                ${isInb ? `<span class="badge badge-green" title="${esc(info.detail || "")}">✓ INBOX</span>` : ""}
                ${isSpam ? `<span class="badge badge-red" title="${esc(info.detail || "")}">SPAM</span>` : ""}
                ${wCnt ? `<span class="badge badge-blue">${wCnt} warmup</span>` : ""}
                ${tCnt ? `<span class="badge badge-amber">${tCnt} test</span>` : ""}
                <span class="badge badge-gray" style="font-size:10px;">Verified</span>
              </span>
            </label>
          `;
        }).join("") : `<div style="color:var(--text-muted);padding:8px;">No matching verified domains.</div>`;

        overlay.querySelectorAll(".pop-dom-cb").forEach((cb) => {
          cb.onchange = () => {
            if (cb.checked) selectedDoms.add(cb.value);
            else selectedDoms.delete(cb.value);
            overlay.querySelector("#pop-dom-count").textContent = `(${selectedDoms.size} selected / ${domList.length} verified)`;
            syncActionHint();
          };
        });
        syncActionHint();
      };

      const renderPopupTestUsers = () => {
        const box = overlay.querySelector("#pop-test-table");
        const cntEl = overlay.querySelector("#pop-test-count");
        if (cntEl) cntEl.innerHTML = `<b>${testUsers.length}</b> test user(s)`;
        if (!testUsers.length) {
          box.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:10px 4px;">No test users created yet. Check domain(s) above and click <b>+ Create Test Users</b>, then test them All at Once or One by One right here!</div>`;
          return;
        }
        box.innerHTML = `
          <div class="table-wrap"><table style="font-size:12px;">
            <thead>
              <tr>
                <th>Test SMTP User</th>
                <th>Domain</th>
                <th>Server(s)</th>
                <th>Inbox Placement (IMAP)</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${testUsers.map((u) => {
                const srvs = (u.deployed_servers || []).filter((d) => d.active !== false);
                const pl = u.last_placement || "";
                const isInb = pl === "inbox";
                const isSpam = pl === "spam";
                const rowBg = isInb
                  ? "background:rgba(34,197,94,0.14);"
                  : (isSpam ? "background:rgba(239,68,68,0.09);" : "");
                let plBadge = `<span class="badge badge-gray">Not Tested Yet</span>`;
                if (isInb) plBadge = `<span class="badge badge-green">✓ INBOX</span> <span style="font-size:11px;color:#22c55e;font-weight:600;">${esc(u.last_placement_detail || "")}</span>`;
                else if (isSpam) plBadge = `<span class="badge badge-red">SPAM</span> <span style="font-size:11px;color:var(--danger);">${esc(u.last_placement_detail || "")}</span>`;
                else if (pl === "pending") plBadge = `<span class="badge badge-amber">Pending / Not Found</span>`;
                else if (pl === "failed") plBadge = `<span class="badge badge-red">SMTP Failed</span>`;
                return `
                  <tr style="${rowBg}">
                    <td class="mono" style="font-size:11.5px;word-break:break-all;${isInb ? "color:#22c55e;font-weight:700;" : ""}">${esc(u.user_principal_name)}</td>
                    <td class="mono" style="font-size:11.5px;word-break:break-all;${isInb ? "color:#22c55e;font-weight:700;" : ""}">${esc(u.domain)}</td>
                    <td>${srvs.map((d) => `<span class="badge badge-blue">${esc(d.server_name)}</span>`).join(" ") || `<span class="badge badge-gray">—</span>`}</td>
                    <td>${plBadge}</td>
                    <td style="white-space:nowrap;">
                      <button type="button" class="btn btn-primary btn-sm pop-test-one" style="padding:4px 8px;" data-uid="${u.id}" ${testingBusy ? "disabled" : ""}>Test</button>
                      <button type="button" class="btn btn-danger btn-sm pop-del-test-one" style="padding:4px 8px;" data-uid="${u.id}" data-upn="${esc(u.user_principal_name)}">Delete</button>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table></div>
        `;
        box.querySelectorAll(".pop-test-one").forEach((btn) => {
          btn.onclick = () => runPopupTest([Number(btn.dataset.uid)], btn);
        });
        box.querySelectorAll(".pop-del-test-one").forEach((btn) => {
          btn.onclick = async () => {
            const ok = await deleteWarmupUsers([Number(btn.dataset.uid)], `Delete test user ${btn.dataset.upn}?`);
            if (ok) {
              renderInboxedBar();
              renderPopupDoms();
              renderPopupTestUsers();
            }
          };
        });
      };

      const runPopupTest = async (userIds, triggerBtn = null) => {
        const mbIds = getSelectedPopupMailboxes();
        if (!mbIds.length) return toast("Select at least one saved Test Mailbox first.", "err");
        if (!testUsers.length) return toast("Create test users first before testing.", "err");
        testingBusy = true;
        const statusEl = overlay.querySelector("#pop-test-status");
        const allBtn = overlay.querySelector("#pop-test-all-btn");
        if (allBtn) allBtn.disabled = true;
        if (triggerBtn) triggerBtn.disabled = true;
        statusEl.style.display = "block";
        statusEl.innerHTML = `<div class="alert alert-info" style="margin:0;">Sending clean inbox-guaranteed test email from <b>${userIds ? userIds.length : testUsers.length}</b> user(s) to <b>${mbIds.length}</b> saved IMAP mailbox(es) and checking Inbox vs Spam…</div>`;
        try {
          const res = await API.post("/api/office/warmup/popup-test", {
            account_id: selAcc.id,
            user_ids: userIds || testUsers.map((u) => u.id),
            mailbox_ids: mbIds,
            wait_seconds: 18,
          });
          syncUsersState(res.users || [], res.domain_inbox_map || {});
          const inb = res.inboxed_domains || [];
          const spm = res.spam_domains || [];
          statusEl.innerHTML = inb.length
            ? `<div class="alert alert-success" style="margin:0;border-color:#22c55e;">✓ Test finished! <b style="color:#22c55e;">${inb.length} INBOXED domain(s): ${esc(inb.join(", "))}</b>${spm.length ? ` · <span style="color:var(--danger);">${spm.length} Spam (${esc(spm.join(", "))})</span>` : ""}</div>`
            : `<div class="alert alert-warning" style="margin:0;">Test finished — 0 INBOX hits${spm.length ? ` (${spm.length} landed in Spam: ${esc(spm.join(", "))})` : " (pending IMAP arrival — you can click Test again)"}.</div>`;
          renderInboxedBar();
          renderPopupDoms();
          renderPopupTestUsers();
        } catch (err) {
          toast(err.message, "err");
          statusEl.innerHTML = `<div class="alert alert-danger" style="margin:0;">${esc(err.message)}</div>`;
        } finally {
          testingBusy = false;
          if (allBtn) allBtn.disabled = false;
          renderPopupTestUsers();
        }
      };

      const syncActionHint = () => {
        const upd = Math.max(1, Number(overlay.querySelector("#pop-upd").value || 1));
        const totalCreate = selectedDoms.size * upd;
        const hintEl = overlay.querySelector("#pop-action-hint");
        const createBtn = overlay.querySelector("#pop-create-btn");
        if (popupPurpose === "test") {
          hintEl.innerHTML = `Will create <b>${totalCreate}</b> temporary <b>Test User(s)</b> (${selectedDoms.size} domain × ${upd}/domain) inside this popup for Inbox testing.`;
          createBtn.textContent = `+ Create Test Users (${totalCreate})`;
          createBtn.className = "btn btn-primary";
        } else {
          hintEl.innerHTML = `Will create <b>${totalCreate}</b> <b>Warmup Send User(s)</b> (${selectedDoms.size} domain × ${upd}/domain) and add them straight to the main page!`;
          createBtn.textContent = `+ Create Warmup Send Users (${totalCreate})`;
          createBtn.className = "btn btn-success";
        }
      };

      const syncModeUI = () => {
        const bTest = overlay.querySelector("#pop-mode-test");
        const bWarm = overlay.querySelector("#pop-mode-warmup");
        const mbWrap = overlay.querySelector("#pop-mb-wrap");
        const testSec = overlay.querySelector("#pop-test-section");
        if (popupPurpose === "test") {
          bTest.style.borderColor = "var(--info)";
          bTest.style.background = "rgba(59,130,246,0.12)";
          bWarm.style.borderColor = "var(--border)";
          bWarm.style.background = "var(--bg-input)";
          mbWrap.style.display = "block";
          testSec.style.display = "block";
        } else {
          bWarm.style.borderColor = "#22c55e";
          bWarm.style.background = "rgba(34,197,94,0.12)";
          bTest.style.borderColor = "var(--border)";
          bTest.style.background = "var(--bg-input)";
          mbWrap.style.display = "none";
          testSec.style.display = "none";
        }
        syncActionHint();
      };

      overlay.querySelector("#pop-mode-test").onclick = () => {
        popupPurpose = "test";
        overlay.querySelector("#pop-upd").value = 1;
        syncModeUI();
      };
      overlay.querySelector("#pop-mode-warmup").onclick = () => {
        popupPurpose = "warmup";
        syncModeUI();
      };
      overlay.querySelector("#pop-dom-filter").oninput = renderPopupDoms;
      overlay.querySelector("#pop-upd").oninput = syncActionHint;
      overlay.querySelector("#pop-dom-all").onclick = () => {
        overlay.querySelectorAll(".pop-dom-cb").forEach((c) => { c.checked = true; selectedDoms.add(c.value); });
        renderPopupDoms();
      };
      overlay.querySelector("#pop-dom-none").onclick = () => {
        selectedDoms.clear();
        renderPopupDoms();
      };
      overlay.querySelector("#pop-dom-first5").onclick = () => {
        selectedDoms.clear();
        Array.from(overlay.querySelectorAll(".pop-dom-cb")).slice(0, 5).forEach((c) => selectedDoms.add(c.value));
        renderPopupDoms();
      };
      overlay.querySelector("#pop-dom-first10").onclick = () => {
        selectedDoms.clear();
        Array.from(overlay.querySelectorAll(".pop-dom-cb")).slice(0, 10).forEach((c) => selectedDoms.add(c.value));
        renderPopupDoms();
      };
      overlay.querySelector("#pop-dom-inboxed").onclick = () => {
        const inb = Object.entries(domainInboxMap || {}).filter(([, v]) => v && v.placement === "inbox").map(([d]) => d);
        if (!inb.length) return toast("No inboxed domains verified yet — test domains first!", "err");
        selectedDoms = new Set(inb);
        renderPopupDoms();
        toast(`Selected ${inb.length} green inboxed domain(s)!`);
      };
      overlay.querySelector("#pop-mb-all").onclick = () => overlay.querySelectorAll(".pop-mb-cb").forEach((c) => c.checked = true);
      overlay.querySelector("#pop-mb-none").onclick = () => overlay.querySelectorAll(".pop-mb-cb").forEach((c) => c.checked = false);

      overlay.querySelector("#pop-create-btn").onclick = async () => {
        const doms = Array.from(selectedDoms);
        const sids = getSelectedPopupServers();
        const upd = Math.max(1, Math.min(50, Number(overlay.querySelector("#pop-upd").value || 1)));
        const dist = overlay.querySelector("#pop-dist").value;
        if (!doms.length) return toast("Check at least one domain first.", "err");
        if (!sids.length) return toast("Check at least one PowerMTA server first.", "err");

        const btn = overlay.querySelector("#pop-create-btn");
        btn.disabled = true;
        btn.textContent = `Creating ${doms.length * upd} user(s) via fast $batch…`;
        try {
          const res = await API.post("/api/office/warmup/users/create", {
            account_id: selAcc.id,
            domains: doms,
            server_ids: sids,
            users_per_domain: upd,
            distribute_mode: dist,
            user_purpose: popupPurpose,
            display_name: overlay.querySelector("#pop-display-name")?.value || "",
          });
          syncUsersState(res.users || [], res.domain_inbox_map || {});
          await loadWarmupSenders();
          const sec = res.elapsed_seconds != null ? ` in ${res.elapsed_seconds}s` : "";
          toast(`Created ${res.users_created} ${popupPurpose === "test" ? "Test" : "Warmup Send"} user(s)${sec}!`);
          renderInboxedBar();
          renderPopupDoms();
          renderPopupTestUsers();
          if (popupPurpose === "warmup") {
            closePopup();
          }
        } catch (err) {
          toast(err.message, "err");
        } finally {
          btn.disabled = false;
          syncActionHint();
        }
      };

      overlay.querySelector("#pop-test-all-btn").onclick = () => runPopupTest(null, overlay.querySelector("#pop-test-all-btn"));
      overlay.querySelector("#pop-del-all-test-btn").onclick = async () => {
        if (!testUsers.length) return toast("No test users to delete.", "err");
        const ok = await deleteWarmupUsers(null, `Delete all ${testUsers.length} temporary Test User(s) on ${selAcc.name}? (Your Warmup Send users are kept!)`, true, "test");
        if (ok) {
          renderInboxedBar();
          renderPopupDoms();
          renderPopupTestUsers();
        }
      };

      syncModeUI();
      renderInboxedBar();
      renderPopupDoms();
      renderPopupTestUsers();
    };

    document.getElementById("ws-open-popup-btn").onclick = () => openCreateTestPopup("test");

    document.getElementById("ws-del-selected-btn").onclick = () => {
      const ids = Array.from(document.querySelectorAll(".ws-u-cb:checked")).map((c) => Number(c.value));
      if (!ids.length) return toast("Check at least one user in the Warmup SMTP Users table to delete.", "err");
      deleteWarmupUsers(ids, `Delete ${ids.length} selected SMTP user(s) from Office 365 account, PowerMTA server(s)/VMTAs, and this app?`);
    };

    document.getElementById("ws-del-all-btn").onclick = () => {
      if (!accountUsers.length) return toast("No created warmup SMTP users on this account to delete.", "err");
      deleteWarmupUsers(null, `Delete ALL ${accountUsers.length} warmup SMTP user(s) on ${selAcc.name} from Office 365 account, PowerMTA server(s)/VMTAs, and this app?`, true, "warmup");
    };

    document.getElementById("ws-acc").onchange = (e) => {
      this.selectedAccountId = Number(e.target.value);
      this.render(document.getElementById("page-content"));
    };
    const wsAccSearch = document.getElementById("ws-acc-search");
    if (wsAccSearch) {
      wsAccSearch.oninput = () => {
        const q = (wsAccSearch.value || "").trim().toLowerCase();
        const sel = document.getElementById("ws-acc");
        if (!sel) return;
        const curVal = Number(sel.value);
        const matches = inWarmupAccounts.filter((a) => !q || `${a.name} ${a.primary_domain || ""}`.toLowerCase().includes(q) || a.id === curVal);
        sel.innerHTML = matches.map((a) => {
          const ws = a.warmup_stats || {};
          return `<option value="${a.id}" ${a.id === curVal ? "selected" : ""}>${esc(a.name)} (${esc(a.primary_domain || "")}) — Today: ${ws.sent_today || 0} · Last: ${ws.last_sent || 0}</option>`;
        }).join("");
      };
    }

    document.getElementById("ws-group-by").onchange = () => populateUserPicker(availSenders);
    document.getElementById("ws-sender-scope").onchange = loadWarmupSenders;
    document.getElementById("ws-pick-one").onclick = () => {
      const cbs = Array.from(document.querySelectorAll(".ws-multi-cb"));
      cbs.forEach((c, idx) => c.checked = idx === 0);
      updateMultiCount();
    };
    document.getElementById("ws-pick-1perdom").onclick = () => {
      const seen = new Set();
      document.querySelectorAll(".ws-multi-cb").forEach((c) => {
        const d = c.dataset.dom || "";
        if (d && !seen.has(d)) {
          seen.add(d);
          c.checked = true;
        } else {
          c.checked = false;
        }
      });
      updateMultiCount();
    };
    document.getElementById("ws-multi-all").onclick = () => {
      document.querySelectorAll(".ws-multi-cb, .ws-grp-cb").forEach((c) => c.checked = true);
      updateMultiCount();
    };
    document.getElementById("ws-multi-none").onclick = () => {
      document.querySelectorAll(".ws-multi-cb, .ws-grp-cb").forEach((c) => c.checked = false);
      updateMultiCount();
    };
    document.getElementById("ws-next-user").onclick = () => {
      const cbs = Array.from(document.querySelectorAll(".ws-multi-cb"));
      if (cbs.length <= 1) return toast("Only 1 user available to switch.", "err");
      const curIdx = cbs.findIndex((c) => c.checked);
      const nextIdx = (curIdx + 1) % cbs.length;
      cbs.forEach((c, idx) => c.checked = idx === nextIdx);
      updateMultiCount();
      toast(`Switched test user to ${cbs[nextIdx].value.split("|")[1] || ""}`);
    };

    document.getElementById("ws-cleanup").onclick = async () => {
      if (!confirm("Remove all isolated pmtatest-o365-*.conf VMTAs from PowerMTA servers?")) return;
      await API.post("/api/office/cleanup-vmtas", {});
      toast("Isolated VMTAs cleaned & PowerMTA reloaded.");
      await loadAccountUsers();
      await loadWarmupSenders();
    };

    const collectCommon = () => {
      const doms = Array.from(new Set(accountUsers.map((u) => String(u.domain || "").toLowerCase()).filter(Boolean)));
      const sids = Array.from(new Set(
        accountUsers.flatMap((u) => (u.deployed_servers || []).filter((d) => d.active !== false).map((d) => Number(d.server_id)))
          .filter((x) => x > 0)
      ));
      return {
        account_id: Number(document.getElementById("ws-acc").value),
        domains: doms,
        users_per_domain: 1,
        server_ids: sids.length ? sids : servers.map((s) => Number(s.id)),
        distribute_mode: "replicate",
        reuse_existing: true,
        from_name: document.getElementById("ws-from-name").value.trim(),
        subject: document.getElementById("ws-subj").value.trim(),
        header_format: document.getElementById("ws-header").value,
        body_mode: bodyMode,
        body: document.getElementById("ws-body").value,
      };
    };

    const renderStepAResults = (state) => {
      const outEl = document.getElementById("ws-test-results");
      const refreshBtn = document.getElementById("ws-test-refresh");
      const rows = (state && state.results) || [];
      if (refreshBtn) refreshBtn.style.display = state && state.job_id ? "inline-flex" : "none";
      if (!rows.length) {
        outEl.innerHTML = `<div style="color:var(--text-muted);">No test results returned.</div>`;
        return;
      }
      const dlvTot = rows.reduce((s, r) => s + (r.dlv || 0), 0);
      const bndTot = rows.reduce((s, r) => s + (r.bnd || 0), 0);
      const dfrTot = rows.reduce((s, r) => s + (r.dfr || 0), 0);
      const inboxTot = rows.filter((r) => r.placement === "inbox" || r.status === "delivered_inbox").length;
      const spamTot = rows.filter((r) => r.placement === "spam" || r.status === "delivered_spam").length;
      const inQ = Number(state.in_queue_count || 0);
      outEl.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;font-size:12px;">
          <div>
            <b>Sent: ${rows.length}</b> ·
            <span style="color:var(--success);font-weight:700;">Inbox: ${inboxTot}</span> ·
            <span style="color:var(--danger);font-weight:700;">Spam: ${spamTot}</span> ·
            <span style="color:var(--info);font-weight:700;">Delivered: ${dlvTot}</span> ·
            <span style="color:var(--danger);">Bounced: ${bndTot}</span> ·
            <span style="color:var(--warning);">Deferred: ${dfrTot}</span> ·
            <span>In Queue: <b>${inQ}</b></span>
          </div>
          <div style="color:var(--text-muted);font-size:11.5px;">
            Job <span class="mono">${esc(state.job_id || "")}</span> · Checked ${esc(state.refreshed_at || "")}
          </div>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Server</th><th>SMTP User</th><th>Mailbox</th><th>Placement (IMAP)</th><th>RCV</th><th>DLV</th><th>BND</th><th>Status</th><th>DSN / Queue</th></tr></thead>
          <tbody>
            ${rows.map((r) => {
              let plHtml = `<span class="badge badge-gray">Awaiting IMAP</span>`;
              if (r.placement === "inbox" || r.status === "delivered_inbox") {
                plHtml = `<span class="badge badge-green">INBOX${r.scl != null ? ` · SCL ${r.scl}` : ""}</span>${r.imap_folder ? `<div style="font-size:10.5px;color:var(--text-muted);">${esc(r.imap_folder)}</div>` : ""}`;
              } else if (r.placement === "spam" || r.status === "delivered_spam") {
                plHtml = `<span class="badge badge-red">SPAM${r.scl != null ? ` · SCL ${r.scl}` : ""}</span>${r.imap_folder ? `<div style="font-size:10.5px;color:var(--text-muted);">${esc(r.imap_folder)}</div>` : ""}`;
              } else if (r.placement === "unknown") {
                plHtml = `<span class="badge badge-amber">Other (${esc(r.imap_folder || "Archive")})</span>`;
              }
              return `
              <tr>
                <td><b>${esc(r.server_name)}</b></td>
                <td class="mono">${esc(r.sender)}</td>
                <td class="mono">${esc(r.recipient)}</td>
                <td>${plHtml}</td>
                <td>${r.rcv}</td>
                <td style="color:${r.dlv ? "var(--success)" : "var(--text-muted)"};font-weight:700;">${r.dlv}</td>
                <td style="color:${r.bnd ? "var(--danger)" : "var(--text-muted)"};font-weight:700;">${r.bnd}</td>
                <td>${statusBadge(r.status)}</td>
                <td class="mono" style="font-size:11px;color:var(--text-muted);">${esc(r.dsn || "—")}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table></div>
      `;
    };

    const mbAllBtn = document.getElementById("ws-mb-all");
    const mbNoneBtn = document.getElementById("ws-mb-none");
    if (mbAllBtn) mbAllBtn.onclick = () => document.querySelectorAll(".ws-mb-cb").forEach((c) => c.checked = true);
    if (mbNoneBtn) mbNoneBtn.onclick = () => document.querySelectorAll(".ws-mb-cb").forEach((c) => c.checked = false);

    // STEP A: Send Test Email (tests all checked users in Step A against saved mailboxes and/or manual emails!)
    document.getElementById("ws-test-btn").onclick = async () => {
      const btn = document.getElementById("ws-test-btn");
      const outEl = document.getElementById("ws-test-results");
      const testEmails = document.getElementById("ws-test-emails").value.trim();
      const selectedMailboxIds = Array.from(document.querySelectorAll(".ws-mb-cb:checked")).map((c) => Number(c.value));
      const senderScope = document.getElementById("ws-sender-scope").value;
      const selectedKeys = Array.from(document.querySelectorAll(".ws-multi-cb:checked")).map((c) => c.value);
      const payload = collectCommon();
      if (!testEmails && !selectedMailboxIds.length) return toast("Select at least one saved Test Mailbox or enter an email address.", "err");
      if (!availSenders.length && !payload.domains.length) {
        return toast("No created SMTP users yet. Check domain(s) in section 2 and click '+ Create Users & Add to Server(s)' first.", "err");
      }
      if (availSenders.length && !selectedKeys.length) {
        return toast("Check at least one SMTP user in Step A (or click Select All).", "err");
      }

      btn.disabled = true;
      btn.textContent = `Sending (${selectedKeys.length || 1})...`;
      outEl.innerHTML = `<div class="alert alert-info" style="margin:0;">Sending inbox test with ${selectedKeys.length || 1} SMTP user(s) via PowerMTA &amp; checking IMAP Inbox/Spam placement (~12–18s)...</div>`;
      try {
        const res = await API.post("/api/office/warmup/manual-test", {
          ...payload,
          mailbox_ids: selectedMailboxIds,
          test_emails: testEmails,
          test_user_mode: selectedKeys.length > 1 ? "multi" : "single",
          sender_scope: senderScope,
          selected_sender_key: selectedKeys.length === 1 ? selectedKeys[0] : "",
          selected_sender_keys: selectedKeys,
        });
        lastTestState = {
          job_id: res.job_id,
          server_ids: res.server_ids || payload.server_ids,
          results: res.results || [],
          in_queue_count: res.in_queue_count || 0,
          refreshed_at: res.refreshed_at || "",
        };
        if (res.available_senders && res.available_senders.length) {
          populateUserPicker(res.available_senders);
        }
        if (res.users_created) {
          loadAccountUsers();
        }
        renderStepAResults(lastTestState);
        toast(`Test complete (${(res.results || []).length} sent).`);
      } catch (err) {
        toast(err.message, "err");
        outEl.innerHTML = `<div class="alert alert-danger" style="margin:0;">${esc(err.message)}</div>`;
      } finally {
        btn.disabled = false;
        updateMultiCount();
      }
    };

    // STEP A: Refresh Status against live PMTA logs + archived logs + pmta show queues
    document.getElementById("ws-test-refresh").onclick = async () => {
      if (!lastTestState || !lastTestState.job_id) return;
      const btn = document.getElementById("ws-test-refresh");
      btn.disabled = true;
      btn.textContent = "Refreshing...";
      try {
        const res = await API.post("/api/office/warmup/manual-test/refresh", {
          job_id: lastTestState.job_id,
          server_ids: lastTestState.server_ids,
          results: lastTestState.results,
        });
        lastTestState = {
          job_id: res.job_id,
          server_ids: res.server_ids,
          results: res.results || [],
          in_queue_count: res.in_queue_count || 0,
          refreshed_at: res.refreshed_at || "",
        };
        renderStepAResults(lastTestState);
        const dlv = lastTestState.results.reduce((s, r) => s + (r.dlv || 0), 0);
        const bnd = lastTestState.results.reduce((s, r) => s + (r.bnd || 0), 0);
        toast(`Status refreshed — Delivered: ${dlv}, Bounced: ${bnd}, In PMTA Queue: ${lastTestState.in_queue_count}`);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Refresh Status";
      }
    };

    // Live email slice preview & auto-fill next offset when list changes
    const updateSlicePreview = () => {
      const listEl = document.getElementById("ws-list");
      const offEl = document.getElementById("ws-offset");
      const cntEl = document.getElementById("ws-count");
      const prevEl = document.getElementById("ws-slice-preview");
      if (!listEl || !prevEl) return;
      const opt = listEl.options[listEl.selectedIndex];
      if (!opt || !opt.value) {
        prevEl.textContent = "Select a warmup list to see the exact email slice (#start → #end).";
        return;
      }
      const total = Number(opt.dataset.total || 0);
      const start = Math.max(0, Number(offEl.value || 0));
      const cnt = Math.max(1, Number(cntEl.value || 1));
      if (start >= total) {
        prevEl.innerHTML = `<span style="color:var(--danger);font-weight:600;">Start offset #${fmtNum(start)} is past the end of this list (${fmtNum(total)} emails).</span>`;
        return;
      }
      const end = Math.min(total - 1, start + cnt - 1);
      const actual = end - start + 1;
      prevEl.innerHTML = `Will send <b>${fmtNum(actual)}</b> email(s): <b style="color:var(--info);">#${fmtNum(start)} → #${fmtNum(end)}</b> out of ${fmtNum(total)} (next drop starts at <b>#${fmtNum(end + 1)}</b>)`;
    };

    const syncOffsetFromSelectedList = () => {
      const listEl = document.getElementById("ws-list");
      const offEl = document.getElementById("ws-offset");
      if (!listEl || !offEl) return;
      const opt = listEl.options[listEl.selectedIndex];
      if (opt && opt.value) {
        const lastOff = Number(opt.dataset.offset || 0);
        const total = Number(opt.dataset.total || 0);
        offEl.value = lastOff < total ? lastOff : 0;
      }
      updateSlicePreview();
    };
    document.getElementById("ws-list").onchange = syncOffsetFromSelectedList;
    document.getElementById("ws-offset").oninput = updateSlicePreview;
    document.getElementById("ws-count").oninput = updateSlicePreview;
    syncOffsetFromSelectedList();

    // STEP B: Send Manual Warmup Drop (uses selected users or all created users on account — NO domain re-selection required!)
    document.getElementById("ws-drop-btn").onclick = async () => {
      const btn = document.getElementById("ws-drop-btn");
      const payload = collectCommon();
      const listId = document.getElementById("ws-list").value;
      const startOffset = Math.max(0, Number(document.getElementById("ws-offset").value || 0));
      const count = Number(document.getElementById("ws-count").value || 0);
      const delay = Number(document.getElementById("ws-delay").value || 0.5);
      const multiKeys = Array.from(document.querySelectorAll(".ws-multi-cb:checked")).map((c) => c.value);
      const tableUserIds = Array.from(document.querySelectorAll(".ws-u-cb:checked")).map((c) => Number(c.value));

      if (!availSenders.length && !payload.domains.length) {
        return toast("No created SMTP users yet. Check domain(s) in section 2 and click '+ Create Users & Add to Server(s)' first.", "err");
      }
      if (!listId) return toast("Choose an uploaded warmup email list.", "err");
      if (count <= 0) return toast("Enter how many emails to send.", "err");

      btn.disabled = true;
      toast(`Sending warmup drop (${count} emails starting at #${startOffset})...`);
      try {
        const res = await API.post("/api/office/warmup/manual-drop", {
          ...payload,
          selected_sender_keys: multiKeys,
          selected_user_ids: multiKeys.length ? [] : tableUserIds,
          warmup_list_id: Number(listId),
          start_offset: startOffset,
          email_count: count,
          delay_seconds: delay,
        });
        const l = res.log;
        toast(`Drop #${l.warmup_day} finished (#${res.start_offset}→#${res.end_offset}): Sent ${l.sent_count}, Accepted ${l.smtp_accepted_count}, Bounced ${l.bounced_count}. Next offset: #${res.next_offset}`);
        this.render(document.getElementById("page-content"));
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
      }
    };

    // History table renderer
    const renderHist = (filterAid) => {
      const rows = historyLogs.filter((l) => !filterAid || String(l.account_id) === String(filterAid));
      document.getElementById("ws-hist-table").innerHTML = rows.length ? `
        <div class="table-wrap"><table>
          <thead><tr><th>Drop #</th><th>Date</th><th>Account</th><th>Warmup List</th><th>Senders</th><th>Sent</th><th>SMTP Accepted</th><th>Bounced</th><th>Errors</th><th>Status</th><th>DSN</th></tr></thead>
          <tbody>
            ${rows.map((l) => `
              <tr>
                <td><b>#${l.warmup_day}</b></td>
                <td>${esc(l.run_date)}</td>
                <td><b>${esc(l.account_name || `#${l.account_id}`)}</b></td>
                <td>${esc(l.server_name || "—")}</td>
                <td>${l.senders_used}</td>
                <td><b>${l.sent_count}</b> / ${l.target_volume}</td>
                <td style="color:var(--success);font-weight:600;">${l.smtp_accepted_count}</td>
                <td style="color:var(--danger);font-weight:600;">${l.bounced_count}</td>
                <td>${l.error_count}</td>
                <td>${statusBadge(l.status)}</td>
                <td style="white-space:nowrap;">
                  <button class="btn btn-ghost btn-sm" onclick="PagesOffice.refreshWarmupLog(${l.id})">Refresh</button>
                  <button class="btn btn-ghost btn-sm" onclick='PagesOffice.inspectWarmupDay(${JSON.stringify(l).replace(/'/g, "&#39;")})'>Details</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>` : `<div style="color:var(--text-muted);padding:10px;">No warmup drops logged yet.</div>`;
    };

    document.getElementById("ws-hist-filter").onchange = (e) => renderHist(e.target.value);
    renderHist(selAcc.id);
  },

  async refreshWarmupLog(logId) {
    try {
      toast("Refreshing drop status from PowerMTA logs...");
      const res = await API.post(`/api/office/warmup/logs/${logId}/refresh`, {});
      const l = res.log;
      toast(`Drop #${l.warmup_day} refreshed: Delivered ${l.smtp_accepted_count}, Bounced ${l.bounced_count}`);
      this.render(document.getElementById("page-content"));
    } catch (err) { toast(err.message, "err"); }
  },

  inspectWarmupDay(l) {
    const items = l.details_json || [];
    openDrawer(`Warmup Drop #${l.warmup_day} — ${l.account_name || ""} (${l.run_date})`, items.length ? `
      <div class="table-wrap"><table>
        <thead><tr><th>Server</th><th>SMTP User</th><th>Recipient</th><th>Status</th><th>DSN</th></tr></thead>
        <tbody>
          ${items.map((it) => `
            <tr>
              <td>${esc(it.server_name || "")}</td>
              <td class="mono">${esc(it.sender)}</td>
              <td class="mono">${esc(it.recipient)}</td>
              <td>${statusBadge(it.status)}</td>
              <td class="mono" style="font-size:11px;color:var(--text-muted);">${esc(it.dsn || "—")}</td>
            </tr>
          `).join("")}
        </tbody>
      </table></div>` : `<div style="color:var(--text-muted);">No per-email details stored.</div>`);
  },

  /* =========================================================================
     TAB 4: WARMUP EMAIL LISTS (UPLOAD & MANAGE)
     ========================================================================= */
  _renderListsTab(body, warmupLists) {
    body.innerHTML = `
      <div class="ow-lists-grid">
        <div class="ow-panel">
          <div class="ow-panel-head">
            <div>
              <div class="ow-panel-title"><span class="ow-step-num">+</span> Upload Warmup Email List</div>
              <div style="font-size:11.8px;color:var(--text-muted);margin-top:2px;">Upload a .txt / .csv file or paste warmup seed addresses (auto-deduplicated)</div>
            </div>
          </div>
          <div class="form-group"><label>List Name *</label><input type="text" id="wl-name" placeholder="e.g. Gmail &amp; Outlook Warmup Pool"></div>
          <div class="form-group"><label>Description</label><input type="text" id="wl-desc" placeholder="Optional notes"></div>
          <div class="form-group"><label>Upload File (.txt or .csv)</label><input type="file" id="wl-file" accept=".txt,.csv"></div>
          <div class="form-group"><label>Or Paste Emails</label><textarea id="wl-emails" rows="6" placeholder="seed1@gmail.com&#10;seed2@outlook.com"></textarea></div>
          <button class="btn btn-primary" style="width:100%;" id="wl-upload-btn">Save Warmup List</button>
        </div>

        <div class="ow-panel">
          <div class="ow-panel-head">
            <div>
              <div class="ow-panel-title">Uploaded Warmup Lists (${warmupLists.length})</div>
              <div style="font-size:11.8px;color:var(--text-muted);margin-top:2px;">Round-robin pointer automatically tracks which seed addresses were used last</div>
            </div>
          </div>
          ${warmupLists.length ? `
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${warmupLists.map((l) => {
                const cnt = Math.max(1, Number(l.email_count || 0));
                const off = Number(l.last_offset || 0);
                const pct = Math.min(100, Math.round((off / cnt) * 100));
                return `
                  <div class="ow-list-card">
                    <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:6px;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <b style="font-size:13.5px;">${esc(l.name)}</b>
                        <span class="badge badge-blue">${fmtNum(l.email_count)} emails</span>
                        <span style="font-size:11px;color:var(--text-muted);">Created ${fmtDate(l.created_at)}</span>
                      </div>
                      ${l.description ? `<div style="font-size:11.5px;color:var(--text-muted);">${esc(l.description)}</div>` : ""}
                      <div style="display:flex;align-items:center;gap:10px;max-width:360px;">
                        <div class="progress-bar" style="flex:1;height:6px;"><div class="progress-fill" style="width:${pct}%;"></div></div>
                        <span class="mono" style="font-size:11px;color:var(--text-muted);">Offset ${fmtNum(off)} / ${fmtNum(l.email_count)} (${pct}%)</span>
                      </div>
                    </div>
                    <div style="display:flex;gap:6px;flex-shrink:0;">
                      <button class="btn btn-ghost btn-sm" onclick="PagesOffice.viewListEmails(${l.id}, '${esc(l.name)}')">View Emails</button>
                      <button class="btn btn-danger btn-sm" onclick="PagesOffice.deleteWarmupList(${l.id})">Delete</button>
                    </div>
                  </div>
                `;
              }).join("")}
            </div>` : `<div class="alert alert-info" style="margin-bottom:0;">No warmup lists uploaded yet.</div>`}
        </div>
      </div>
    `;
    document.getElementById("wl-upload-btn").onclick = async () => {
      try {
        const fileEl = document.getElementById("wl-file");
        const fd = new FormData();
        fd.append("name", document.getElementById("wl-name").value.trim() || "Warmup List");
        fd.append("description", document.getElementById("wl-desc").value.trim());
        if (fileEl.files && fileEl.files[0]) fd.append("file", fileEl.files[0]);
        else fd.append("emails", document.getElementById("wl-emails").value);
        const res = await API.post("/api/office/warmup/lists", fd);
        toast(`Saved "${res.list.name}" (${res.list.email_count} emails).`);
        this.render(document.getElementById("page-content"));
      } catch (err) { toast(err.message, "err"); }
    };
  },

  async viewListEmails(listId, name) {
    const res = await API.get(`/api/office/warmup/lists/${listId}/emails`);
    const rows = res.emails || [];
    openDrawer(`Warmup List — ${name} (${rows.length})`, `
      <div class="table-wrap"><table>
        <thead><tr><th>#</th><th>Email</th><th>Provider</th></tr></thead>
        <tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td><td class="mono">${esc(r.email)}</td><td><span class="badge badge-gray">${esc(r.provider)}</span></td></tr>`).join("")}</tbody>
      </table></div>
    `);
  },

  async deleteWarmupList(id) {
    if (!confirm("Delete this warmup list?")) return;
    await API.del(`/api/office/warmup/lists/${id}`);
    toast("Deleted.");
    this.render(document.getElementById("page-content"));
  },

  async checkOneHealth(accountId) {
    try {
      toast("Auditing Office account & DNS...");
      const res = await API.post(`/api/office/accounts/${accountId}/health-check`, {});
      toast(`Health: ${res.health.overall_status.toUpperCase()}`);
      this.inspectHealth(res.health);
      this.render(document.getElementById("page-content"));
    } catch (err) { toast(err.message, "err"); }
  },

  inspectHealth(h) {
    const issues = h.issues_json || [];
    const doms = h.domain_details_json || [];
    openDrawer(`Office Health — ${h.account_name}`, `
      <div style="margin-bottom:12px;">${statusBadge(h.overall_status)} <span style="margin-left:8px;color:var(--text-muted);">Checked ${fmtDate(h.checked_at)}</span></div>
      ${issues.length ? `<div class="alert alert-danger"><b>Issues:</b><ul style="margin:6px 0 0 18px;">${issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></div>` : `<div class="alert alert-info">Account looks healthy.</div>`}
      <div class="table-wrap"><table>
        <thead><tr><th>Domain</th><th>MX</th><th>SPF</th><th>DKIM</th><th>DMARC</th><th>Status</th></tr></thead>
        <tbody>
          ${doms.map((d) => `
            <tr>
              <td class="mono">${esc(d.domain)}</td>
              <td>${d.mx_ok ? `<span class="badge badge-green">OK</span>` : `<span class="badge badge-red">No</span>`}</td>
              <td>${d.spf_ok ? `<span class="badge badge-green">OK</span>` : `<span class="badge badge-red">No</span>`}</td>
              <td>${d.dkim_ok ? `<span class="badge badge-green">OK</span>` : `<span class="badge badge-amber">No</span>`}</td>
              <td>${d.dmarc_ok ? `<span class="badge badge-green">OK</span>` : `<span class="badge badge-amber">No</span>`}</td>
              <td>${statusBadge(d.dns_status === "healthy" ? "healthy" : "degraded")}</td>
            </tr>
          `).join("")}
        </tbody>
      </table></div>
    `);
  },

  /* =========================================================================
     TAB 3: AUTO WARMUP (SCHEDULED ACCOUNT WARMUP + INBOX GATE + AUTO-REGEN)
     ========================================================================= */
  _renderAutoWarmupTab(body, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns) {
    if (!accounts.length) {
      body.innerHTML = `<div class="card"><div class="alert alert-info">No Office 365 accounts found.</div></div>`;
      return;
    }

    if (!this.autoAccountId || !accounts.some((a) => a.id === this.autoAccountId)) {
      const firstEnabled = autoConfigs.find((c) => c.enabled) || autoConfigs[0];
      const firstWarmup = accounts.find((a) => a.warmup_bookmark && a.warmup_bookmark.status !== "warmed_up");
      this.autoAccountId = firstEnabled ? firstEnabled.account_id : (firstWarmup ? firstWarmup.id : accounts[0].id);
    }

    const selAcc = accounts.find((a) => a.id === this.autoAccountId) || accounts[0];
    const cfg = autoConfigs.find((c) => Number(c.account_id) === Number(selAcc.id)) || {
      id: null,
      account_id: selAcc.id,
      enabled: false,
      status: "idle",
      warmup_list_id: warmupLists[0] ? warmupLists[0].id : null,
      test_mailbox_ids: savedMailboxes.length ? [savedMailboxes[0].id] : [],
      backup_warmup_list_id: null,
      backup_test_mailbox_ids: [],
      server_ids: servers.map((s) => s.id),
      domain_pool: [],
      user_mode: "create_fresh",
      cleanup_old_users: true,
      max_emails_per_user: 25,
      sku_id: "",
      distribute_mode: "replicate",
      start_volume: 20,
      ramp_mode: "add",
      ramp_step: 10,
      ramp_multiplier: 2.0,
      max_daily_volume: 5000,
      target_days: 30,
      current_day: 0,
      delay_seconds: 0.5,
      run_hour_utc: 9,
      require_inbox_before_send: true,
      regen_body: true,
      regen_subject: true,
      regen_from: true,
      regen_domain: true,
      max_inbox_attempts: 5,
      stage_max_attempts: 5,
      high_vol_threshold: 1000,
      high_vol_max_attempts: 10,
      inbox_wait_seconds: 60,
      burned_domains: [],
      burned_domains_by_mailbox: {},
      burned_bodies: [],
      burned_bodies_by_mailbox: {},
      from_name: "",
      subject_template: "Quick check-in [un_4]",
      body_template: "Hi,\n\nHope your week is going smoothly. Just sharing a quick note to stay in touch.\n\nBest regards,",
      body_mode: "text",
      header_format: DEFAULT_WARMUP_HEADER,
      last_status_summary: "",
    };

    const selMbSet = new Set((cfg.test_mailbox_ids || []).map(Number));
    const selBackupMbSet = new Set((cfg.backup_test_mailbox_ids || []).map(Number));
    const mbEmailById = new Map((savedMailboxes || []).map((m) => [String(m.id), m.email]));
    const selSrvSet = new Set((cfg.server_ids || []).map(Number));
    const selDomSet = new Set((cfg.domain_pool || []).map((d) => String(d).toLowerCase()));
    const burnedList = cfg.burned_domains || [];
    const burnedBodiesList = cfg.burned_bodies || [];
    const burnedDomsByMb = (cfg.burned_domains_by_mailbox && typeof cfg.burned_domains_by_mailbox === "object") ? cfg.burned_domains_by_mailbox : {};
    const burnedBodiesByMb = (cfg.burned_bodies_by_mailbox && typeof cfg.burned_bodies_by_mailbox === "object") ? cfg.burned_bodies_by_mailbox : {};
    const accRuns = (autoRuns || []).filter((r) => Number(r.account_id) === Number(selAcc.id));
    const activeRun = accRuns.find((r) => r.status === "running") || null;
    const selAccState = this._getAccountWarmupState(selAcc, cfg.id ? cfg : null);
    const isFinishedWarmup = selAccState === "finished_warmup";
    const isWarmedUp = selAccState === "warmed_up";
    const cfgByAcc = new Map((autoConfigs || []).map((c) => [Number(c.account_id), c]));

    const calcPlanVol = (acObj, dayNum) => {
      if (!acObj) return 20;
      const d = Math.max(1, Number(dayNum || 1));
      const mode = String(acObj.ramp_mode || "add").toLowerCase();
      const st = Math.max(1, Number(acObj.start_volume || 20));
      const step = Math.max(0, Number(acObj.ramp_step || 10));
      const mult = Math.max(1.05, Number(acObj.ramp_multiplier || 2.0));
      const cap = Math.max(1, Math.min(100000, Number(acObj.max_daily_volume || 5000)));
      let raw = st;
      if (mode === "add") raw = st + (d - 1) * step;
      else if (mode === "double") raw = st * Math.pow(2, Math.min(d - 1, 16));
      else if (mode === "multiply") raw = Math.round(st * Math.pow(mult, Math.min(d - 1, 25)));
      return Math.max(1, Math.min(cap, Math.round(raw)));
    };

    const awCounts = {
      all: accounts.length,
      active_auto: accounts.filter((a) => { const ac = cfgByAcc.get(Number(a.id)); const st = this._getAccountWarmupState(a, ac); return ac && ac.enabled && st !== "finished_warmup" && st !== "warmed_up" && !a.is_paused; }).length,
      finished: accounts.filter((a) => this._getAccountWarmupState(a, cfgByAcc.get(Number(a.id))) === "finished_warmup").length,
      in_warmup: accounts.filter((a) => this._getAccountWarmupState(a, cfgByAcc.get(Number(a.id))) === "in_warmup").length,
      paused: accounts.filter((a) => Boolean(a.is_paused)).length,
      idle: accounts.filter((a) => { const ac = cfgByAcc.get(Number(a.id)); return (!ac || !ac.enabled) && this._getAccountWarmupState(a, ac) === "none"; }).length,
    };

    const isFailedRun = (r) => ["failed", "aborted_spam", "error"].includes(String(r.status || "").toLowerCase());
    const failedRuns = accRuns.filter(isFailedRun);
    const showFailed = Boolean(this.showFailedAutoRuns);
    const visibleRuns = showFailed ? accRuns : accRuns.filter((r) => !isFailedRun(r));
    const subTitle = failedRuns.length && !showFailed
      ? `${visibleRuns.length} shown · ${failedRuns.length} failed/aborted hidden`
      : `${accRuns.length} total`;

    body.innerHTML = `
      <!-- Scalable 20–100+ Account Navigator (Search + Filter Pills + Quick Jump + Card Strip) -->
      <div class="ow-acc-nav">
        <div class="ow-acc-nav-top">
          <div class="ow-acc-nav-filters" id="aw-acc-filters">
            <button type="button" class="ow-filter-pill ${this.awAccFilter === "all" ? "active" : ""}" data-awf="all">All (${awCounts.all})</button>
            <button type="button" class="ow-filter-pill ${this.awAccFilter === "active_auto" ? "active" : ""}" data-awf="active_auto">Auto ON (${awCounts.active_auto})</button>
            ${awCounts.finished ? `<button type="button" class="ow-filter-pill ${this.awAccFilter === "finished" ? "active" : ""}" data-awf="finished">🏁 Finished (${awCounts.finished})</button>` : ""}
            <button type="button" class="ow-filter-pill ${this.awAccFilter === "in_warmup" ? "active" : ""}" data-awf="in_warmup">In Warmup (${awCounts.in_warmup})</button>
            ${awCounts.paused ? `<button type="button" class="ow-filter-pill ${this.awAccFilter === "paused" ? "active" : ""}" data-awf="paused">Paused (${awCounts.paused})</button>` : ""}
            <button type="button" class="ow-filter-pill ${this.awAccFilter === "idle" ? "active" : ""}" data-awf="idle">Idle (${awCounts.idle})</button>
          </div>
          <div class="ow-acc-nav-tools">
            <input type="search" id="aw-acc-search" class="ow-acc-search" value="${esc(this.awAccSearch || "")}" placeholder="Search ${accounts.length} accounts or domains...">
            <select id="aw-acc" class="ow-acc-jump" title="Quick jump to any Office 365 account">
              ${accounts.map((a) => {
                const ac = cfgByAcc.get(Number(a.id));
                const st = this._getAccountWarmupState(a, ac);
                const pTag = a.is_paused ? " · [PAUSED]" : "";
                let tag = "";
                if (st === "finished_warmup") tag = ` · 🏁 Day ${(ac && ac.current_day) || 0}/${(ac && ac.target_days) || 0}`;
                else if (st === "warmed_up") tag = ` · Warmed ✓`;
                else if (ac) tag = ac.enabled ? ` · Auto ON (D${ac.current_day || 0}/${ac.target_days || "∞"})` : ` · Saved (D${ac.current_day || 0})`;
                return `<option value="${a.id}" ${a.id === selAcc.id ? "selected" : ""}>${esc(a.name)}${esc(pTag)}${esc(tag)}</option>`;
              }).join("")}
            </select>
          </div>
        </div>
        <div class="ow-acc-strip" id="aw-acc-strip"></div>
        <div id="aw-acc-count" style="font-size:11px;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"></div>
      </div>

      ${isFinishedWarmup ? `
        <div class="ow-fin-row" style="border-color:rgba(245,158,11,0.55);background:rgba(245,158,11,0.10);padding:12px 14px;">
          <div>
            <div style="font-weight:800;font-size:13.5px;color:#fbbf24;">🏁 ${esc(selAcc.name)} — Finished Warmup (Day ${cfg.current_day || 0}/${cfg.target_days || 0})</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">This account completed its scheduled warmup days and is paused until you mark it Warmed Up or continue with a new config.</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-success btn-sm" onclick="PagesOffice.setLabel(${selAcc.id}, 'warmed_up')">✓ Mark as Warmed Up</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="PagesOffice.openContinueWarmupModal(${selAcc.id})">↻ Continue Warmup (New Config)</button>
          </div>
        </div>
      ` : (isWarmedUp ? `
        <div class="ow-fin-row" style="border-color:rgba(34,197,94,0.45);background:rgba(34,197,94,0.08);padding:11px 14px;">
          <div style="font-size:12.5px;">
            <b style="color:var(--success);">✓ ${esc(selAcc.name)} is marked as Warmed Up</b>
            <span style="color:var(--text-muted);"> — Daily auto-warmup is stopped. Ready to scale further?</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" onclick="PagesOffice.openContinueWarmupModal(${selAcc.id})">↻ Continue Warmup (New Config)</button>
        </div>
      ` : "")}

      ${cfg.last_status_summary ? `<div class="alert ${cfg.status === "aborted_spam" || cfg.status === "error" ? "alert-danger" : "alert-info"}" style="margin:0;font-size:12.5px;"><b>Last status (${esc(selAcc.name)}):</b> ${esc(cfg.last_status_summary)}</div>` : ""}

      <!-- 2-Column Studio Workspace: Configuration Left + Sticky Control Rail Right -->
      <div class="ow-studio-grid">
        <div class="ow-studio-main">

          <!-- CARD 1: Daily Volume & Visual Ramp-Up Schedule -->
          <section class="ow-panel">
            <div class="ow-panel-head">
              <div>
                <div class="ow-panel-title"><span class="ow-step-num">1</span> Daily Volume &amp; Ramp-Up Schedule</div>
                <div style="font-size:11.8px;color:var(--text-muted);margin-top:2px;">Configure daily start volume, growth rate, ceiling cap, and UTC run schedule for <b>${esc(selAcc.name)}</b></div>
              </div>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="add" data-step="10">+10/d</button>
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="add" data-step="25">+25/d</button>
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="add" data-step="50">+50/d</button>
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="add" data-step="100">+100/d</button>
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="add" data-step="250">+250/d</button>
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="double" data-step="0">×2 / day</button>
                <button type="button" class="btn btn-ghost btn-sm aw-preset" data-mode="multiply" data-mult="1.5">×1.5 / day</button>
              </div>
            </div>

            <div id="aw-day-banner" style="margin-bottom:10px;display:none;"></div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;align-items:end;">
              <div class="form-group" style="margin-bottom:0;">
                <label>Day 1 Start Volume</label>
                <input type="number" id="aw-start-vol" value="${cfg.start_volume || 20}" min="1" max="50000">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Daily Growth Mode</label>
                <select id="aw-ramp-mode">
                  <option value="add" ${cfg.ramp_mode === "add" ? "selected" : ""}>Add Fixed (+N / day)</option>
                  <option value="double" ${cfg.ramp_mode === "double" ? "selected" : ""}>Double Each Day (×2)</option>
                  <option value="multiply" ${cfg.ramp_mode === "multiply" ? "selected" : ""}>Multiply by Factor (×N)</option>
                  <option value="flat" ${cfg.ramp_mode === "flat" ? "selected" : ""}>Flat (Same Every Day)</option>
                </select>
              </div>
              <div class="form-group" id="aw-step-wrap" style="margin-bottom:0;">
                <label>Add Per Day (+N)</label>
                <input type="number" id="aw-ramp-step" value="${cfg.ramp_step != null ? cfg.ramp_step : 10}" min="0" max="50000">
              </div>
              <div class="form-group" id="aw-mult-wrap" style="margin-bottom:0;display:none;">
                <label>Daily Multiplier (×)</label>
                <input type="number" id="aw-ramp-mult" value="${cfg.ramp_multiplier || 1.5}" min="1.05" max="10" step="0.05">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Max Daily Cap</label>
                <input type="number" id="aw-max-vol" value="${cfg.max_daily_volume || 5000}" min="1" max="100000">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Target Days (0 = ∞)</label>
                <input type="number" id="aw-target-days" value="${cfg.target_days != null ? cfg.target_days : 30}" min="0" max="365">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Max Emails / User</label>
                <input type="number" id="aw-max-per-user" value="${cfg.max_emails_per_user || 25}" min="1" max="5000">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Run Hour (UTC 0–23)</label>
                <input type="number" id="aw-run-hour" value="${cfg.run_hour_utc != null ? cfg.run_hour_utc : 9}" min="0" max="23">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Delay / Email (sec)</label>
                <input type="number" id="aw-delay" value="${cfg.delay_seconds != null ? cfg.delay_seconds : 0.5}" min="0" max="30" step="0.1">
              </div>
            </div>

            <div id="aw-sched-preview" class="ow-ramp-box"></div>
          </section>

          <!-- CARD 2: Sending Pool, Servers, Domains & User Strategy -->
          <section class="ow-panel">
            <div class="ow-panel-head">
              <div>
                <div class="ow-panel-title"><span class="ow-step-num">2</span> Sending Pool, Domains &amp; User Strategy</div>
                <div style="font-size:11.8px;color:var(--text-muted);margin-top:2px;">Choose warmup recipient list, PowerMTA servers, user provisioning, and verified domain pool</div>
              </div>
            </div>

            <div class="grid grid-2" style="gap:12px;">
              <div class="form-group">
                <label>Primary Warmup Email List (Lane 1)</label>
                <select id="aw-list">
                  <option value="">-- Choose a Warmup Email List --</option>
                  ${warmupLists.map((l) => `<option value="${l.id}" ${String(cfg.warmup_list_id || "") === String(l.id) ? "selected" : ""}>${esc(l.name)} (${fmtNum(l.email_count)} emails · offset #${fmtNum(l.last_offset || 0)})</option>`).join("")}
                </select>
              </div>
              <div class="form-group">
                <label>Before Starting Each Warmup Cycle</label>
                <select id="aw-user-mode">
                  <option value="create_fresh" ${cfg.user_mode === "create_fresh" ? "selected" : ""}>Create NEW fresh user(s) each cycle</option>
                  <option value="reuse_existing" ${cfg.user_mode === "reuse_existing" ? "selected" : ""}>Continue with SAME existing users</option>
                </select>
              </div>
            </div>

            <div class="grid grid-2" style="gap:12px;">
              <div class="form-group">
                <label>PowerMTA Server(s)</label>
                <div style="display:flex;flex-wrap:wrap;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:9px;background:var(--bg-input);">
                  ${servers.map((s) => `<label class="checkbox-row"><input type="checkbox" class="aw-srv-cb" value="${s.id}" ${selSrvSet.has(Number(s.id)) ? "checked" : ""}> <b>${esc(s.name)}</b> <span class="mono" style="color:var(--text-muted);font-size:11px;">${esc(s.main_ip)}</span></label>`).join("")}
                </div>
              </div>
              <div class="form-group">
                <label>Server VMTA Distribution</label>
                <select id="aw-dist" style="margin-bottom:8px;">
                  <option value="replicate" ${cfg.distribute_mode === "replicate" ? "selected" : ""}>Deploy on ALL checked servers</option>
                  <option value="split" ${cfg.distribute_mode === "split" ? "selected" : ""}>Split across checked servers</option>
                </select>
                <label class="checkbox-row" style="font-size:12px;"><input type="checkbox" id="aw-cleanup-old" ${cfg.cleanup_old_users !== false ? "checked" : ""}> Auto-delete previous cycle's temp users before creating new ones</label>
              </div>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
                <label style="margin:0;">Verified Domain Pool <span style="font-weight:400;color:var(--text-muted);font-size:11px;">(empty = auto-use ALL verified domains)</span></label>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                  <input type="search" id="aw-dom-search" placeholder="Filter domains..." style="width:165px;padding:4px 8px;font-size:11.5px;">
                  <button type="button" class="btn btn-ghost btn-sm" id="aw-dom-all">All</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="aw-dom-none">Clear (Auto)</button>
                </div>
              </div>
              <div id="aw-dom-box" class="scroll-box" style="max-height:135px;">Loading verified domains...</div>
              ${burnedList.length ? `
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:7px 10px;border:1px solid rgba(239,68,68,0.45);border-radius:9px;background:rgba(239,68,68,0.08);margin-top:8px;font-size:12px;">
                  <div>
                    <b style="color:var(--danger);">Burned Spam Domains (${burnedList.length} — permanent per mailbox):</b>
                    <span class="mono">${esc(burnedList.slice(0, 8).join(", "))}${burnedList.length > 8 ? ` +${burnedList.length - 8} more` : ""}</span>
                    ${Object.keys(burnedDomsByMb).length ? `<div style="font-size:11px;color:var(--text-muted);margin-top:3px;">${Object.entries(burnedDomsByMb).map(([mk, arr]) => `${esc(mbEmailById.get(String(mk)) || `Mailbox #${mk}`)}: <b>${(arr || []).length}</b>`).join(" · ")}</div>` : ""}
                  </div>
                  ${cfg.id ? `<button type="button" class="btn btn-ghost btn-sm" id="aw-reset-burned">Reset Burned</button>` : ""}
                </div>
              ` : ""}
            </div>
          </section>

          <!-- CARD 3: Pre-Warmup Inbox Gate & Auto-Regeneration -->
          <section class="ow-panel ow-panel-green">
            <div class="ow-panel-head">
              <div class="ow-panel-title" style="color:var(--success);"><span class="ow-step-num ow-step-num-green">3</span> Pre-Warmup Inbox Gate &amp; Auto-Regeneration</div>
              <label class="checkbox-row" style="font-weight:700;font-size:12.5px;">
                <input type="checkbox" id="aw-req-inbox" ${cfg.require_inbox_before_send !== false ? "checked" : ""}> Test Inbox placement BEFORE warming up
              </label>
            </div>

            <div style="font-size:11.5px;padding:7px 10px;border:1px solid rgba(34,197,94,0.35);border-radius:8px;background:rgba(34,197,94,0.06);margin-bottom:10px;color:var(--text-muted);">
              <b style="color:var(--success);">4-Stage Isolation Pipeline:</b>
              <b>1. Domain</b> (neutral probe) → <b>2. Body</b> → <b>3. Subject</b> → <b>4. From Name</b> · Stops on 1st INBOX per stage. If Primary fails, automatically switches to <b>Backup Mailbox + Backup List</b>. Burned domains/bodies are tracked <b>per mailbox</b> and never auto-reset.
            </div>

            <div class="form-group">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
                <label style="margin:0;">Primary Test Mailbox(es) — Lane 1 (IMAP)</label>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="btn btn-ghost btn-sm" id="aw-mb-all">All</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="aw-mb-none">None</button>
                </div>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border);border-radius:9px;background:var(--bg-input);max-height:115px;overflow-y:auto;">
                ${savedMailboxes.length ? savedMailboxes.map((m) => {
                  const hasImap = m.protocol !== "none" && !!m.imap_host;
                  return `
                    <label style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border:1px solid var(--border);border-radius:999px;font-size:11.5px;cursor:pointer;background:var(--bg-card);">
                      <input type="checkbox" class="aw-mb-cb" value="${m.id}" ${selMbSet.has(Number(m.id)) ? "checked" : ""}>
                      <span class="mono">${esc(m.email)}</span>
                      <span class="badge ${hasImap ? "badge-green" : "badge-red"}" style="font-size:9.5px;padding:1px 6px;">${hasImap ? "IMAP" : "No IMAP"}</span>
                    </label>
                  `;
                }).join("") : `<span style="font-size:12px;color:var(--danger);">No saved test mailboxes! Add an IMAP mailbox in <b>Mailboxes &amp; Settings</b> first.</span>`}
              </div>
            </div>

            <!-- BACKUP FALLBACK LANE (MAILBOX #2 + SEED LIST #2) -->
            <div style="padding:10px 12px;border:1px dashed rgba(245,158,11,0.55);border-radius:10px;background:rgba(245,158,11,0.05);margin-bottom:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
                <b style="font-size:12.5px;color:var(--warning);">🛡️ Backup Fallback Lane (Lane 2 — Mailbox #2 + Seed List #2)</b>
                <span style="font-size:11px;color:var(--text-muted);">Used automatically if Primary fails or runs out of unburned domains</span>
              </div>
              <div class="grid grid-2" style="gap:10px;align-items:start;">
                <div class="form-group" style="margin-bottom:0;">
                  <label style="font-size:11.5px;">Backup Warmup Email List</label>
                  <select id="aw-backup-list">
                    <option value="">-- Same as Primary / No Backup List --</option>
                    ${warmupLists.map((l) => `<option value="${l.id}" ${String(cfg.backup_warmup_list_id || "") === String(l.id) ? "selected" : ""}>${esc(l.name)} (${fmtNum(l.email_count)} emails · offset #${fmtNum(l.last_offset || 0)})</option>`).join("")}
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                    <label style="margin:0;font-size:11.5px;">Backup Test Mailbox(es) (IMAP)</label>
                    <button type="button" class="btn btn-ghost btn-sm" id="aw-bmb-none" style="padding:1px 7px;font-size:10.5px;">Clear</button>
                  </div>
                  <div style="display:flex;flex-wrap:wrap;gap:5px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);max-height:95px;overflow-y:auto;">
                    ${savedMailboxes.length ? savedMailboxes.map((m) => {
                      const hasImap = m.protocol !== "none" && !!m.imap_host;
                      return `
                        <label style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border:1px solid var(--border);border-radius:999px;font-size:11px;cursor:pointer;background:var(--bg-card);">
                          <input type="checkbox" class="aw-bmb-cb" value="${m.id}" ${selBackupMbSet.has(Number(m.id)) ? "checked" : ""}>
                          <span class="mono">${esc(m.email)}</span>
                          <span class="badge ${hasImap ? "badge-green" : "badge-red"}" style="font-size:9px;padding:0px 5px;">${hasImap ? "IMAP" : "No"}</span>
                        </label>
                      `;
                    }).join("") : `<span style="font-size:11.5px;color:var(--text-muted);">No saved mailboxes</span>`}
                  </div>
                </div>
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:9px 11px;border:1px solid var(--border);border-radius:9px;background:var(--bg-input);margin-bottom:10px;">
              <span style="font-size:12px;font-weight:600;color:var(--text-muted);">If a stage hits SPAM, auto-try next:</span>
              <label class="checkbox-row"><input type="checkbox" id="aw-regen-domain" ${cfg.regen_domain !== false ? "checked" : ""}> <b>1. Domain</b></label>
              <label class="checkbox-row"><input type="checkbox" id="aw-regen-body" ${cfg.regen_body !== false ? "checked" : ""}> <b>2. Body</b></label>
              <label class="checkbox-row"><input type="checkbox" id="aw-regen-subj" ${cfg.regen_subject !== false ? "checked" : ""}> <b>3. Subject</b></label>
              <label class="checkbox-row"><input type="checkbox" id="aw-regen-from" ${cfg.regen_from !== false ? "checked" : ""}> <b>4. From Name</b></label>
              <button type="button" class="btn btn-primary btn-sm" id="aw-regen-all" style="margin-left:auto;">Select All</button>
            </div>

            <div class="grid grid-4" style="gap:10px;">
              <div class="form-group" style="margin-bottom:0;">
                <label title="Max tries per stage (Domain / Body / Subject / From) when daily volume is at or below threshold">Max / Stage (Normal)</label>
                <input type="number" id="aw-max-att" value="${cfg.stage_max_attempts || cfg.max_inbox_attempts || 5}" min="1" max="25">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label title="When today's target warmup volume exceeds this number, max attempts per stage increases automatically">High-Vol Threshold</label>
                <input type="number" id="aw-hi-thresh" value="${cfg.high_vol_threshold || 1000}" min="100" max="100000" step="100">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label title="Max tries per stage when daily volume is above High-Vol Threshold">Max / Stage (&gt;1000)</label>
                <input type="number" id="aw-hi-max" value="${cfg.high_vol_max_attempts || 10}" min="1" max="30">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label title="Max seconds to wait for each IMAP probe (exits immediately once email arrives)">IMAP Wait (sec)</label>
                <input type="number" id="aw-wait-sec" value="${cfg.inbox_wait_seconds || 60}" min="10" max="180">
              </div>
            </div>
            <div style="display:flex;gap:10px;align-items:center;padding-top:8px;flex-wrap:wrap;font-size:12px;">
              <span class="badge badge-blue">Day ${cfg.current_day || 0} completed</span>
              <label class="checkbox-row" style="font-size:11.5px;"><input type="checkbox" id="aw-reset-day"> Reset to Day 0</label>
              <span style="color:var(--text-muted);font-size:11px;margin-left:auto;">If both Primary &amp; Backup fail → stops safely &amp; sends Telegram alert</span>
            </div>
          </section>

          <!-- CARD 4: Collapsible Warmup Message, Headers & Email Studio -->
          <details class="ow-panel">
            <summary style="cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <span class="ow-panel-title"><span class="ow-step-num">4</span> Warmup Message, Headers &amp; Email Tools</span>
              <span style="font-size:11.5px;color:var(--text-muted);">Click to expand base template (Attempt #1)</span>
            </summary>
            <div style="margin-top:12px;">
              <div class="grid grid-3" style="gap:10px;">
                <div class="form-group">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;">
                    <label style="margin:0;">Base From Name (blank = user)</label>
                    <button type="button" class="etm-trigger-pill" id="aw-from-studio-btn">&#10024; Studio</button>
                  </div>
                  <input type="text" id="aw-from-name" value="${esc(cfg.from_name || "")}">
                </div>
                <div class="form-group">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;">
                    <label style="margin:0;">Base Subject</label>
                    <button type="button" class="etm-trigger-pill" id="aw-subj-studio-btn">&#10024; Studio</button>
                  </div>
                  <input type="text" id="aw-subj" value="${esc(cfg.subject_template || "Quick check-in [un_4]")}">
                </div>
                <div class="form-group"><label>Body Mode</label>
                  <select id="aw-bmode">
                    <option value="text" ${cfg.body_mode === "text" ? "selected" : ""}>Text</option>
                    <option value="html" ${cfg.body_mode === "html" ? "selected" : ""}>Html</option>
                    <option value="multipart" ${cfg.body_mode === "multipart" ? "selected" : ""}>Multipart</option>
                  </select>
                </div>
              </div>
              <div class="form-group">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;">
                  <label style="margin:0;">Base Body</label>
                  <span style="display:inline-flex;gap:5px;align-items:center;">
                    <button type="button" class="pt-bs-tool-btn" id="aw-body-css-inliner" title="CSS Inliner">&#129513; CSS Inliner</button>
                    <button type="button" class="pt-bs-tool-btn" id="aw-body-hex-encoder" title="Hex Encoder">&#128272; Hex</button>
                    <button type="button" class="pt-bs-tool-btn" id="aw-body-img-remover" title="Remove Images (keeps [open] tracking pixel)">&#128683; No Img</button>
                    <button type="button" class="etm-trigger-pill" id="aw-body-studio-btn">&#10024; Email Tools</button>
                  </span>
                </div>
                <textarea id="aw-body" rows="4">${esc(cfg.body_template || "")}</textarea>
                <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">&#128737; Any body that lands in Spam is automatically saved &amp; skipped on future warmup days (subjects are never burned).</div>
                ${burnedBodiesList.length ? `
                  <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:7px 10px;border:1px solid rgba(239,68,68,0.45);border-radius:9px;background:rgba(239,68,68,0.08);margin-top:8px;font-size:12px;">
                    <div style="min-width:0;flex:1;"><b style="color:var(--danger);">Burned Spam Bodies (${burnedBodiesList.length}):</b> <span style="color:var(--text-muted);">${esc(burnedBodiesList.slice(0, 3).map((b) => (typeof b === "string" ? b : (b.preview || b.hash || ""))).join(" · "))}${burnedBodiesList.length > 3 ? ` +${burnedBodiesList.length - 3} more` : ""}</span></div>
                    ${cfg.id ? `<button type="button" class="btn btn-ghost btn-sm" id="aw-reset-burned-bodies">Reset Burned Bodies</button>` : ""}
                  </div>
                ` : ""}
              </div>
              <div class="form-group" style="margin-bottom:0;"><label>Header Format</label><textarea id="aw-header" class="mono" rows="4">${esc(cfg.header_format || DEFAULT_WARMUP_HEADER)}</textarea></div>
            </div>
          </details>
        </div>

        <!-- RIGHT STICKY CONTROL & TELEMETRY RAIL -->
        <aside class="ow-studio-rail">
          <div class="ow-panel" style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
              <div style="min-width:0;">
                <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.04em;font-weight:700;">Selected Tenant</div>
                <div style="font-size:16px;font-weight:800;display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;">
                  <span>${esc(selAcc.name)}</span>
                  ${isFinishedWarmup ? `<span class="badge badge-amber" style="font-size:10px;">🏁 Finished</span>` : (isWarmedUp ? `<span class="badge badge-green" style="font-size:10px;">Warmed ✓</span>` : (cfg.id ? statusBadge(cfg.status || "idle") : `<span class="badge badge-gray" style="font-size:10px;">Unsaved</span>`))}
                </div>
                <div class="mono" style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;">${esc(selAcc.primary_domain || "")}</div>
              </div>
              <label class="checkbox-row" style="font-weight:700;font-size:12px;white-space:nowrap;padding:4px 8px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);">
                <input type="checkbox" id="aw-enabled" ${cfg.enabled && !isFinishedWarmup && !isWarmedUp ? "checked" : (cfg.enabled && cfg.status !== "completed" ? "checked" : "")}> Auto ON
              </label>
            </div>

            <div class="ow-rail-stats">
              <div class="ow-rail-stat"><div class="ow-rail-stat-k">Next Day</div><div class="ow-rail-stat-v" id="aw-rail-day">Day ${(cfg.current_day || 0) + 1}</div></div>
              <div class="ow-rail-stat"><div class="ow-rail-stat-k">Volume</div><div class="ow-rail-stat-v" id="aw-rail-vol" style="color:var(--success);">—</div></div>
              <div class="ow-rail-stat"><div class="ow-rail-stat-k">Users</div><div class="ow-rail-stat-v" id="aw-rail-users">—</div></div>
            </div>

            <div id="aw-rail-meta" style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;color:var(--text-muted);padding:0 2px;"></div>

            <div style="display:flex;flex-direction:column;gap:8px;">
              <button type="button" class="btn btn-success" style="width:100%;justify-content:center;font-weight:700;" id="aw-run-now-btn" ${cfg.is_running ? "disabled" : ""}>▶ Run Cycle Now (Day #${(cfg.current_day || 0) + 1})</button>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn-primary" style="flex:1;justify-content:center;" id="aw-save-btn">Save Plan</button>
                <button type="button" class="btn btn-ghost btn-sm" id="aw-tg-btn" title="Configure PMTA Pulse Telegram daily warmup reports & finish notifications">📱 Telegram</button>
              </div>
            </div>

            <!-- Live Running Progress Panel -->
            <div id="aw-live-box" style="display:${activeRun ? "block" : "none"};padding:11px;border:1px solid var(--info);border-radius:10px;background:var(--bg-input);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:12px;">
                <b id="aw-live-stage" style="overflow:hidden;text-overflow:ellipsis;">${activeRun ? esc(activeRun.stage || "Running...") : "Starting..."}</b>
                <b id="aw-live-pct" class="mono">${activeRun ? Number(activeRun.percent || 0) : 0}%</b>
              </div>
              <div style="height:8px;border-radius:999px;background:rgba(148,163,184,0.2);overflow:hidden;margin-bottom:8px;">
                <div id="aw-live-bar" style="height:100%;width:${activeRun ? Math.max(4, Number(activeRun.percent || 0)) : 4}%;background:linear-gradient(90deg,#2563eb,#16a34a);transition:width 0.35s;"></div>
              </div>
              <div id="aw-live-attempts"></div>
            </div>
          </div>

          <!-- Recent Cycles Mini-Timeline -->
          <div class="ow-panel" style="display:flex;flex-direction:column;gap:9px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <div style="font-size:11.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);">Recent Cycles (${visibleRuns.length})</div>
              ${failedRuns.length ? `<button type="button" class="btn ${showFailed ? "btn-primary" : "btn-ghost"} btn-sm" style="padding:2px 7px;font-size:11px;" id="aw-toggle-failed">${showFailed ? "Hide" : "Show"} Failed (${failedRuns.length})</button>` : ""}
            </div>
            ${visibleRuns.length ? `
              <div style="display:flex;flex-direction:column;gap:7px;max-height:320px;overflow-y:auto;">
                ${visibleRuns.slice(0, 8).map((r) => {
                  const sentN = Number(r.sent_count || 0);
                  const tgtN = Number(r.target_volume || 0);
                  const stLow = String(r.status || "").toLowerCase();
                  const isPartial = stLow === "partial" || (stLow === "completed" && tgtN > 0 && sentN < Math.ceil(tgtN * 0.95));
                  const stBadge = isPartial ? `<span class="badge badge-amber" style="font-size:10px;padding:1px 6px;">Partial</span>`
                    : (stLow === "completed" ? `<span class="badge badge-green" style="font-size:10px;padding:1px 6px;">Completed</span>`
                    : (stLow === "aborted_spam" ? `<span class="badge badge-red" style="font-size:10px;padding:1px 6px;">Spam</span>`
                    : (stLow === "running" ? `<span class="badge badge-blue" style="font-size:10px;padding:1px 6px;">${r.percent || 0}%</span>` : `<span class="badge badge-red" style="font-size:10px;padding:1px 6px;">${esc(r.status)}</span>`)));
                  return `
                    <button type="button" class="ow-cycle-item aw-inspect-run" data-rid="${r.id}">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;">
                        <b>Day #${r.warmup_day} · ${fmtNum(sentN)}/${fmtNum(tgtN)}</b>
                        ${stBadge}
                      </div>
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--text-muted);">
                        <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px;">${esc(r.winning_domain || "—")}</span>
                        <span>${esc(String(r.started_at || "").slice(5, 16).replace("T", " "))}</span>
                      </div>
                    </button>
                  `;
                }).join("")}
              </div>
            ` : `<div style="font-size:12px;color:var(--text-muted);text-align:center;padding:8px 0;">${accRuns.length ? `No completed cycles yet (${failedRuns.length} failed hidden).` : `No cycles run yet for ${esc(selAcc.name)}.`}</div>`}
          </div>
        </aside>
      </div>

      <!-- Full Cycle History Table (Collapsible for clean workspace) -->
      ${accRuns.length ? `
        <details class="ow-panel">
          <summary style="cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <span class="ow-panel-title">Full Cycle History Table (${subTitle} for ${esc(selAcc.name)})</span>
            <span style="font-size:11.5px;color:var(--text-muted);">Click to expand detailed table</span>
          </summary>
          <div style="margin-top:12px;">
            ${visibleRuns.length ? `
              <div class="table-wrap"><table style="font-size:12.5px;">
                <thead><tr><th>Day</th><th>Date</th><th>Sent / Target</th><th>Users (Cap)</th><th>Winning Domain</th><th>Inbox Gate</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  ${visibleRuns.map((r) => {
                    const atts = r.inbox_attempts_json || [];
                    const sentN = Number(r.sent_count || 0);
                    const tgtN = Number(r.target_volume || 0);
                    const stLow = String(r.status || "").toLowerCase();
                    const isPartial = stLow === "partial" || (stLow === "completed" && tgtN > 0 && sentN < Math.ceil(tgtN * 0.95));
                    const stBadge = isPartial ? `<span class="badge badge-amber" title="${esc(r.stage || "")}">Partial (${sentN}/${tgtN})</span>`
                      : (stLow === "completed" ? `<span class="badge badge-green">Completed</span>`
                      : (stLow === "aborted_spam" ? `<span class="badge badge-red">Aborted (Spam)</span>`
                      : (stLow === "running" ? `<span class="badge badge-blue">Running (${r.percent || 0}%)</span>` : statusBadge(r.status))));
                    return `
                      <tr>
                        <td><b>Day #${r.warmup_day}</b></td>
                        <td>${fmtDate(r.started_at)}</td>
                        <td><b>${sentN}</b> / ${tgtN}</td>
                        <td>${r.users_used || 0} user(s) <span style="color:var(--text-muted);">(≤${r.max_per_user}/u)</span></td>
                        <td class="mono">${esc(r.winning_domain || "—")}${r.winning_lane === "backup" ? ` <span class="badge badge-amber" style="font-size:9.5px;padding:1px 5px;" title="${esc(r.winning_mailbox_label || "Backup Lane")}">Backup</span>` : ""}</td>
                        <td>${atts.length} attempt(s)</td>
                        <td>${stBadge}</td>
                        <td><button type="button" class="btn btn-ghost btn-sm aw-inspect-run" data-rid="${r.id}">Inspect Gate Log</button></td>
                      </tr>
                    `;
                  }).join("")}
                </tbody>
              </table></div>
            ` : `<div style="color:var(--text-muted);font-size:12.5px;">No visible cycles. Toggle <b>Show Failed</b> in the right rail to inspect failed runs.</div>`}
          </div>
        </details>
      ` : ""}
    `;

    // Render filterable Account Card Strip (scales effortlessly to 20–100+ accounts)
    const renderAccNavigatorStrip = () => {
      const q = (this.awAccSearch || "").trim().toLowerCase();
      const matched = accounts.filter((a) => {
        const ac = cfgByAcc.get(Number(a.id));
        const st = this._getAccountWarmupState(a, ac);
        if (this.awAccFilter === "active_auto" && !(ac && ac.enabled && st !== "finished_warmup" && st !== "warmed_up" && !a.is_paused)) return false;
        if (this.awAccFilter === "finished" && st !== "finished_warmup") return false;
        if (this.awAccFilter === "in_warmup" && st !== "in_warmup") return false;
        if (this.awAccFilter === "paused" && !a.is_paused) return false;
        if (this.awAccFilter === "idle" && !((!ac || !ac.enabled) && st === "none")) return false;
        if (q && !`${a.name || ""} ${a.primary_domain || ""}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const stripEl = document.getElementById("aw-acc-strip");
      const cntEl = document.getElementById("aw-acc-count");
      if (cntEl) {
        cntEl.innerHTML = `<span>Showing <b>${matched.length}</b> of <b>${accounts.length}</b> Office account(s) — click any card or use Quick Jump</span><span>Active: <b>${esc(selAcc.name)}</b></span>`;
      }
      if (!stripEl) return;
      if (!matched.length) {
        stripEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:8px 4px;">No accounts match "${esc(this.awAccSearch || this.awAccFilter)}".</div>`;
        return;
      }
      stripEl.innerHTML = matched.map((a) => {
        const ac = cfgByAcc.get(Number(a.id));
        const st = this._getAccountWarmupState(a, ac);
        const isSel = a.id === selAcc.id;
        const curD = ac ? Number(ac.current_day || 0) : 0;
        const tgtD = ac ? Number(ac.target_days || 0) : 0;
        const nxtV = ac ? calcPlanVol(ac, curD + 1) : 20;
        const dotCls = a.is_paused ? "ow-dot-red" : (st === "finished_warmup" ? "ow-dot-amber" : (ac && ac.enabled ? "ow-dot-green" : "ow-dot-gray"));
        return `
          <button type="button" class="ow-acc-card ${isSel ? "active" : ""} ${a.is_paused ? "paused" : ""} ${st === "finished_warmup" ? "finished" : ""}" data-aw-card="${a.id}">
            <div class="ow-acc-card-head">
              <span class="ow-acc-card-name">${esc(a.name)}</span>
              <span class="ow-dot ${dotCls}" title="${a.is_paused ? "Paused" : (st === "finished_warmup" ? "Finished Warmup" : (ac && ac.enabled ? "Auto Warmup ON" : "Auto OFF"))}"></span>
            </div>
            <div class="ow-acc-card-dom">${esc(a.primary_domain || "—")}</div>
            <div class="ow-acc-card-foot">
              <b style="color:${isSel ? "var(--accent)" : "var(--text)"};">${ac ? `Day ${curD}/${tgtD || "∞"}` : "No plan"}</b>
              <span class="mono">${ac ? `Next: ${fmtNum(nxtV)}` : (st === "warmed_up" ? "Warmed ✓" : "Idle")}</span>
            </div>
          </button>
        `;
      }).join("");

      stripEl.querySelectorAll(".ow-acc-card").forEach((btn) => {
        btn.onclick = () => {
          this.autoAccountId = Number(btn.dataset.awCard);
          this.render(document.getElementById("page-content"));
        };
      });
      const actCard = stripEl.querySelector(".ow-acc-card.active");
      if (actCard && actCard.scrollIntoView) {
        actCard.scrollIntoView({ behavior: "instant", inline: "nearest", block: "nearest" });
      }
    };

    document.querySelectorAll("#aw-acc-filters .ow-filter-pill").forEach((b) => {
      b.onclick = () => {
        this.awAccFilter = b.dataset.awf;
        document.querySelectorAll("#aw-acc-filters .ow-filter-pill").forEach((x) => x.classList.toggle("active", x.dataset.awf === this.awAccFilter));
        renderAccNavigatorStrip();
      };
    });
    const awSearchEl = document.getElementById("aw-acc-search");
    if (awSearchEl) {
      awSearchEl.oninput = (e) => {
        this.awAccSearch = e.target.value || "";
        renderAccNavigatorStrip();
      };
    }
    renderAccNavigatorStrip();

    // Helper: live visual 7-day Ramp Bar Chart, Next Run highlight, Sticky Rail sync & Restart from Day 1 warning
    const updateRampPreview = () => {
      const mode = document.getElementById("aw-ramp-mode").value;
      document.getElementById("aw-step-wrap").style.display = mode === "add" ? "" : "none";
      document.getElementById("aw-mult-wrap").style.display = mode === "multiply" ? "" : "none";
      const start = Math.max(1, Number(document.getElementById("aw-start-vol").value || 20));
      const step = Math.max(0, Number(document.getElementById("aw-ramp-step").value || 10));
      const mult = Math.max(1.05, Number(document.getElementById("aw-ramp-mult").value || 1.5));
      const cap = Math.max(1, Math.min(100000, Number(document.getElementById("aw-max-vol").value || 5000)));
      const maxPer = Math.max(1, Number(document.getElementById("aw-max-per-user").value || 25));
      const targetDays = Math.max(0, Number(document.getElementById("aw-target-days")?.value || 0));
      const runHour = Math.max(0, Math.min(23, Number(document.getElementById("aw-run-hour")?.value ?? 9)));
      const delaySec = Math.max(0, Number(document.getElementById("aw-delay")?.value ?? 0.5));

      const resetEl = document.getElementById("aw-reset-day");
      const resetChecked = Boolean(resetEl && resetEl.checked);
      const savedCompleted = Math.max(0, Number(cfg.current_day || 0));
      const effectiveCompleted = resetChecked ? 0 : savedCompleted;
      const nextDay = effectiveCompleted + 1;

      const calcDayVol = (d) => {
        let raw = start;
        if (mode === "add") raw = start + (d - 1) * step;
        else if (mode === "double") raw = start * Math.pow(2, Math.min(d - 1, 16));
        else if (mode === "multiply") raw = Math.round(start * Math.pow(mult, Math.min(d - 1, 25)));
        const vol = Math.max(1, Math.min(cap, Math.round(raw)));
        return { vol, raw: Math.round(raw), capped: Math.round(raw) > cap };
      };

      const nextCalc = calcDayVol(nextDay);
      const nextUsers = Math.max(1, Math.ceil(nextCalc.vol / maxPer));
      const targetReached = !resetChecked && targetDays > 0 && savedCompleted >= targetDays;
      const estMin = Math.max(1, Math.round((nextCalc.vol * delaySec) / 60 / Math.max(1, Math.min(nextUsers, 12))));

      // Prominent current_day > 0 warning banner with synchronized "Restart from Day 1" toggle
      const bannerEl = document.getElementById("aw-day-banner");
      if (bannerEl) {
        if (savedCompleted > 0) {
          bannerEl.style.display = "block";
          if (resetChecked) {
            bannerEl.innerHTML = `
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:9px 12px;border-radius:10px;border:1px solid rgba(34,197,94,0.55);background:rgba(34,197,94,0.10);font-size:12px;">
                <div>
                  <b style="color:var(--success);">✓ Restarting from Day 1</b> — Day counter resets from Day ${savedCompleted} → Day 0 on Save / Run Now.
                  Next run will send <b>Day 1: ${fmtNum(nextCalc.vol)} emails</b> (${nextUsers}u).
                </div>
                <label class="checkbox-row" style="font-weight:700;padding:4px 10px;border-radius:7px;border:1px solid rgba(34,197,94,0.5);background:var(--bg-card);cursor:pointer;">
                  <input type="checkbox" id="aw-reset-day-top" checked> Restart from Day 1
                </label>
              </div>
            `;
          } else {
            bannerEl.innerHTML = `
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:9px 12px;border-radius:10px;border:1px solid rgba(245,158,11,0.65);background:rgba(245,158,11,0.12);font-size:12px;">
                <div style="line-height:1.45;flex:1;min-width:220px;">
                  <b style="color:var(--warning);">⚠ Day ${savedCompleted} already completed</b> — continuing from Day ${savedCompleted}, so your next run is
                  <b>Day ${nextDay} = ${fmtNum(nextCalc.vol)} emails (${nextUsers}u)</b>${nextCalc.capped ? ` <span style="opacity:0.9;">(capped from ${fmtNum(nextCalc.raw)} at Max Daily Cap)</span>` : ""}, <b>NOT Day 1 (${fmtNum(calcDayVol(1).vol)})</b>.
                  ${targetReached ? `<div style="margin-top:3px;color:var(--danger);font-weight:700;">Target Days (${targetDays}) already reached — daily auto-scheduler won't auto-run unless you enable "Restart from Day 1" or raise Target Days above ${savedCompleted}.</div>` : ""}
                </div>
                <label class="checkbox-row" style="font-weight:700;padding:5px 10px;border-radius:7px;border:1px solid rgba(245,158,11,0.7);background:var(--bg-card);cursor:pointer;white-space:nowrap;">
                  <input type="checkbox" id="aw-reset-day-top"> Restart from Day 1
                </label>
              </div>
            `;
          }
          const topCb = document.getElementById("aw-reset-day-top");
          if (topCb) {
            topCb.onchange = () => {
              if (resetEl) resetEl.checked = topCb.checked;
              updateRampPreview();
            };
          }
        } else {
          bannerEl.style.display = "none";
          bannerEl.innerHTML = "";
        }
      }

      // Build 7-day visual Ramp Bar Chart window that ALWAYS highlights the actual Next Day
      const startDay = nextDay <= 7 ? 1 : Math.max(1, nextDay - 1);
      const endDay = startDay + 6;
      const chartItems = [];
      for (let d = startDay; d <= endDay; d++) {
        const info = calcDayVol(d);
        chartItems.push({
          d,
          vol: info.vol,
          capped: info.capped,
          uNeed: Math.max(1, Math.ceil(info.vol / maxPer)),
          isDone: d <= effectiveCompleted,
          isNext: d === nextDay,
          pastTarget: targetDays > 0 && d > targetDays,
        });
      }
      const maxBarVol = Math.max(cap, ...chartItems.map((x) => x.vol), 1);
      const fmtShort = (v) => v >= 1000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(v);
      const heroBadgeCls = (!resetChecked && savedCompleted > 0 && (nextCalc.vol > start || targetReached)) ? "badge-amber" : "badge-green";
      // Build clean, zero-overlap SVG Ramp Chart
      const svgW = 720, svgH = 195, padL = 36, padR = 16, padT = 32, padB = 40;
      const plotW = svgW - padL - padR, plotH = svgH - padT - padB;
      const slotW = plotW / Math.max(1, chartItems.length);
      const barW = Math.min(44, slotW * 0.54);
      const capY = padT + plotH - (Math.min(cap, maxBarVol) / maxBarVol) * plotH;
      const svgBars = chartItems.map((it, idx) => {
        const cx = padL + idx * slotW + slotW / 2;
        const bh = Math.max(10, (it.vol / maxBarVol) * plotH);
        const by = padT + plotH - bh;
        const fill = it.isNext
          ? (targetReached ? "#d97706" : "#2563eb")
          : (it.isDone ? "#16a34a" : (it.pastTarget ? "#94a3b8" : "#60a5fa"));
        const dayFill = it.isNext ? (targetReached ? "#d97706" : "#2563eb") : (it.isDone ? "#16a34a" : "#64748b");
        const valY = Math.max(14, by - 6);
        const tip = `Day ${it.d}: ${fmtNum(it.vol)} emails (${it.uNeed} users)${it.isDone ? " · Completed" : ""}${it.pastTarget ? " · Past target days" : ""}`;
        return `
          <g>
            <title>${esc(tip)}</title>
            <rect x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="${fill}" opacity="${it.pastTarget ? "0.45" : "0.95"}" />
            <text x="${cx.toFixed(1)}" y="${valY.toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor">${fmtShort(it.vol)}</text>
            <text x="${cx.toFixed(1)}" y="${svgH - 20}" text-anchor="middle" font-size="11" font-weight="${it.isNext ? "800" : "600"}" fill="${dayFill}">${it.isNext ? "▶ " : (it.isDone ? "✓ " : "")}D${it.d}</text>
            <text x="${cx.toFixed(1)}" y="${svgH - 6}" text-anchor="middle" font-size="10" fill="#94a3b8">${it.uNeed}u</text>
          </g>`;
      }).join("");

      document.getElementById("aw-sched-preview").innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="badge ${heroBadgeCls}" style="font-size:12px;padding:4px 10px;font-weight:700;">▶ Next Run: Day ${nextDay} = ${fmtNum(nextCalc.vol)} emails (${nextUsers}u)</span>
            ${nextCalc.capped ? `<span class="badge badge-amber" style="font-size:10.5px;">Capped at ${fmtNum(cap)}/day</span>` : ""}
            ${start > cap ? `<span class="badge badge-red" style="font-size:10.5px;">Start (${fmtNum(start)}) &gt; Max Cap (${fmtNum(cap)})</span>` : ""}
          </div>
          <span style="font-size:11.5px;color:var(--text-muted);">🟢 Done · 🔵 Next · Ceiling: <b>${fmtNum(cap)}/day</b> · ≤<b>${maxPer}/user</b></span>
        </div>
        <div style="overflow-x:auto;padding-top:4px;">
          <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;min-width:460px;height:195px;display:block;color:var(--text);">
            <line x1="${padL}" y1="${capY.toFixed(1)}" x2="${svgW - padR}" y2="${capY.toFixed(1)}" stroke="#d97706" stroke-dasharray="4 4" stroke-width="1.2" opacity="0.7" />
            <text x="${svgW - padR}" y="13" text-anchor="end" font-size="10.5" font-weight="700" fill="#d97706">Daily Ceiling: ${fmtNum(cap)}/day</text>
            ${svgBars}
          </svg>
        </div>
      `;

      // Sync Sticky Right Rail live metrics & Run Cycle Now button
      const railDay = document.getElementById("aw-rail-day");
      const railVol = document.getElementById("aw-rail-vol");
      const railUsers = document.getElementById("aw-rail-users");
      const railMeta = document.getElementById("aw-rail-meta");
      if (railDay) railDay.textContent = `Day ${nextDay}`;
      if (railVol) {
        railVol.textContent = fmtNum(nextCalc.vol);
        railVol.style.color = nextCalc.capped || targetReached ? "var(--warning)" : "var(--success)";
      }
      if (railUsers) railUsers.textContent = fmtNum(nextUsers);
      if (railMeta) railMeta.innerHTML = `<span>Daily run: <b style="color:var(--text);">${String(runHour).padStart(2, "0")}:00 UTC</b></span><span>Est. time: <b style="color:var(--text);">~${estMin} min</b></span>`;

      const runNowBtn = document.getElementById("aw-run-now-btn");
      if (runNowBtn && !cfg.is_running) {
        runNowBtn.textContent = `▶ Run Cycle Now (Day #${nextDay} · ${fmtNum(nextCalc.vol)} emails)`;
      }
    };
    ["aw-start-vol", "aw-ramp-mode", "aw-ramp-step", "aw-ramp-mult", "aw-max-vol", "aw-max-per-user", "aw-target-days", "aw-run-hour", "aw-delay", "aw-reset-day"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) { el.oninput = updateRampPreview; el.onchange = updateRampPreview; }
    });
    document.querySelectorAll(".aw-preset").forEach((b) => {
      b.onclick = () => {
        document.getElementById("aw-ramp-mode").value = b.dataset.mode;
        if (b.dataset.step != null) document.getElementById("aw-ramp-step").value = b.dataset.step;
        if (b.dataset.mult != null) document.getElementById("aw-ramp-mult").value = b.dataset.mult;
        updateRampPreview();
      };
    });
    updateRampPreview();

    // Load verified domains for selected account (with live search filter for large domain pools)
    let loadedAccountDomains = [];
    const renderDomainPoolList = () => {
      const box = document.getElementById("aw-dom-box");
      if (!box) return;
      const dq = (document.getElementById("aw-dom-search")?.value || "").trim().toLowerCase();
      const filtered = loadedAccountDomains.filter((d) => !dq || String(d.domain || "").toLowerCase().includes(dq));
      box.innerHTML = filtered.length ? filtered.map((d) => {
        const dl = String(d.domain || "").toLowerCase();
        const isBurned = burnedList.includes(dl);
        return `
          <label class="select-row">
            <span><input type="checkbox" class="aw-dom-cb" value="${esc(dl)}" ${selDomSet.has(dl) ? "checked" : ""}> <span class="mono">${esc(dl)}</span></span>
            ${isBurned ? `<span class="badge badge-red">Spam</span>` : `<span class="badge badge-green">Clean</span>`}
          </label>
        `;
      }).join("") : `<div style="color:var(--text-muted);padding:6px;">${loadedAccountDomains.length ? "No domains match your filter." : "No verified custom domains on this account."}</div>`;
      box.querySelectorAll(".aw-dom-cb").forEach((cb) => {
        cb.onchange = () => {
          if (cb.checked) selDomSet.add(cb.value);
          else selDomSet.delete(cb.value);
        };
      });
    };
    document.getElementById("aw-dom-search")?.addEventListener("input", renderDomainPoolList);
    API.get(`/api/office/accounts/${selAcc.id}/domains?verified_only=true`).then((res) => {
      loadedAccountDomains = (res.domains || []).filter((d) => !String(d.domain || "").endsWith(".onmicrosoft.com"));
      renderDomainPoolList();
    }).catch(() => {});

    document.getElementById("aw-acc").onchange = (e) => {
      this.autoAccountId = Number(e.target.value);
      this.render(document.getElementById("page-content"));
    };
    document.getElementById("aw-toggle-failed")?.addEventListener("click", () => {
      this.showFailedAutoRuns = !this.showFailedAutoRuns;
      this.render(document.getElementById("page-content"));
    });
    document.getElementById("aw-tg-btn")?.addEventListener("click", () => {
      PagesOps.settingsTab = "settings";
      App.go("mailboxes");
    });
    API.get("/api/telegram/settings").then((r) => {
      const btn = document.getElementById("aw-tg-btn");
      if (!btn || !r?.telegram) return;
      if (r.telegram.enabled) {
        btn.classList.remove("btn-ghost");
        btn.classList.add("btn-success");
        btn.textContent = "📱 TG: ON";
      } else {
        btn.textContent = "📱 Telegram";
      }
    }).catch(() => {});
    document.getElementById("aw-mb-all").onclick = () => document.querySelectorAll(".aw-mb-cb").forEach((c) => c.checked = true);
    document.getElementById("aw-mb-none").onclick = () => document.querySelectorAll(".aw-mb-cb").forEach((c) => c.checked = false);
    const bmbNone = document.getElementById("aw-bmb-none");
    if (bmbNone) bmbNone.onclick = () => document.querySelectorAll(".aw-bmb-cb").forEach((c) => c.checked = false);
    document.getElementById("aw-dom-all").onclick = () => {
      loadedAccountDomains.forEach((d) => selDomSet.add(String(d.domain || "").toLowerCase()));
      renderDomainPoolList();
    };
    document.getElementById("aw-dom-none").onclick = () => {
      selDomSet.clear();
      renderDomainPoolList();
    };
    document.getElementById("aw-regen-all").onclick = () => {
      ["aw-regen-body", "aw-regen-subj", "aw-regen-from", "aw-regen-domain"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.checked = true;
      });
    };

    const collectAutoPayload = () => ({
      account_id: Number(document.getElementById("aw-acc").value),
      enabled: document.getElementById("aw-enabled").checked,
      warmup_list_id: Number(document.getElementById("aw-list").value || 0) || null,
      test_mailbox_ids: Array.from(document.querySelectorAll(".aw-mb-cb:checked")).map((c) => Number(c.value)),
      backup_warmup_list_id: Number(document.getElementById("aw-backup-list")?.value || 0) || null,
      backup_test_mailbox_ids: Array.from(document.querySelectorAll(".aw-bmb-cb:checked")).map((c) => Number(c.value)),
      server_ids: Array.from(document.querySelectorAll(".aw-srv-cb:checked")).map((c) => Number(c.value)),
      domain_pool: Array.from(selDomSet),
      user_mode: document.getElementById("aw-user-mode").value,
      cleanup_old_users: document.getElementById("aw-cleanup-old").checked,
      max_emails_per_user: Number(document.getElementById("aw-max-per-user").value || 25),
      distribute_mode: document.getElementById("aw-dist").value,
      start_volume: Number(document.getElementById("aw-start-vol").value || 20),
      ramp_mode: document.getElementById("aw-ramp-mode").value,
      ramp_step: Number(document.getElementById("aw-ramp-step").value || 10),
      ramp_multiplier: Number(document.getElementById("aw-ramp-mult").value || 1.5),
      max_daily_volume: Number(document.getElementById("aw-max-vol").value || 5000),
      target_days: Number(document.getElementById("aw-target-days").value || 0),
      run_hour_utc: Number(document.getElementById("aw-run-hour").value || 9),
      delay_seconds: Number(document.getElementById("aw-delay").value || 0.5),
      require_inbox_before_send: document.getElementById("aw-req-inbox").checked,
      regen_body: document.getElementById("aw-regen-body").checked,
      regen_subject: document.getElementById("aw-regen-subj").checked,
      regen_from: document.getElementById("aw-regen-from").checked,
      regen_domain: document.getElementById("aw-regen-domain").checked,
      max_inbox_attempts: Number(document.getElementById("aw-max-att").value || 5),
      stage_max_attempts: Number(document.getElementById("aw-max-att").value || 5),
      high_vol_threshold: Number(document.getElementById("aw-hi-thresh")?.value || 1000),
      high_vol_max_attempts: Number(document.getElementById("aw-hi-max")?.value || 10),
      inbox_wait_seconds: Number(document.getElementById("aw-wait-sec").value || 60),
      reset_day: document.getElementById("aw-reset-day").checked,
      from_name: document.getElementById("aw-from-name").value.trim(),
      subject_template: document.getElementById("aw-subj").value.trim(),
      body_mode: document.getElementById("aw-bmode").value,
      body_template: document.getElementById("aw-body").value,
      header_format: document.getElementById("aw-header").value,
    });

    const renderAttemptsHtml = (atts) => {
      if (!atts || !atts.length) return "";
      return `
        <div class="table-wrap"><table style="font-size:11.5px;">
          <thead><tr><th>#</th><th>Lane / Stage</th><th>Time</th><th>Action</th><th>Domain / User</th><th>Subject / From</th><th>Placement</th><th>Details</th></tr></thead>
          <tbody>
            ${atts.map((a) => `
              <tr>
                <td><b>#${a.attempt}</b></td>
                <td>
                  ${a.lane ? `<span class="badge ${a.lane === "Backup" ? "badge-amber" : "badge-blue"}" style="font-size:9.5px;padding:1px 5px;">${esc(a.lane)}</span>` : ""}
                  ${a.stage ? `<div style="font-size:10.5px;font-weight:700;margin-top:2px;">${esc(a.stage)}</div>` : ""}
                </td>
                <td class="mono">${esc(a.ts || "")}</td>
                <td>${esc(a.action || "")}</td>
                <td class="mono"><b>${esc(a.domain || "")}</b><div style="color:var(--text-muted);font-size:10.5px;">${esc(a.smtp_user || "")}</div></td>
                <td>${esc(a.subject || "")}${a.from_name ? `<div style="color:var(--text-muted);font-size:10.5px;">From: ${esc(a.from_name)}</div>` : ""}</td>
                <td>${a.passed ? `<span class="badge badge-green">INBOX ✓</span>` : (a.placement === "spam" ? `<span class="badge badge-red">SPAM</span>` : `<span class="badge badge-amber">${esc(a.placement || "wait")}</span>`)}</td>
                <td>${esc(a.details || "")}</td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>
      `;
    };

    const pollAutoRun = async (runId) => {
      this._stopAutoPoll();
      try {
        const res = await API.get(`/api/office/auto-warmup/runs/${runId}`);
        const run = res.run;
        if (!run) return;
        const box = document.getElementById("aw-live-box");
        if (!box) return;
        box.style.display = "block";
        document.getElementById("aw-live-stage").textContent = run.stage || "Running...";
        document.getElementById("aw-live-pct").textContent = `${Number(run.percent || 0)}%`;
        document.getElementById("aw-live-bar").style.width = `${Math.max(4, Number(run.percent || 0))}%`;
        document.getElementById("aw-live-attempts").innerHTML = renderAttemptsHtml(run.inbox_attempts_json || []);

        if (run.status === "running") {
          this._autoPollTimer = setTimeout(() => pollAutoRun(runId), 2500);
        } else {
          toast(run.status === "completed" ? `Auto Warmup Day #${run.warmup_day} completed!` : `Auto Warmup finished: ${run.status}`, run.status === "completed" ? "ok" : "err");
          setTimeout(() => this.render(document.getElementById("page-content")), 1200);
        }
      } catch (_) {}
    };

    if (activeRun) {
      document.getElementById("aw-live-attempts").innerHTML = renderAttemptsHtml(activeRun.inbox_attempts_json || []);
      pollAutoRun(activeRun.id);
    }

    const openAwStudio = (target, elId, label) => {
      if (!window.EmailToolsModal) return toast("Email Tools unavailable — refresh page (Ctrl+F5)", "err");
      const ctx = {
        fromName: document.getElementById("aw-from-name")?.value || "",
        subject: document.getElementById("aw-subj")?.value || "",
        body: document.getElementById("aw-body")?.value || "",
      };
      window.EmailToolsModal.open({
        target,
        label,
        initialValue: document.getElementById(elId)?.value || "",
        context: ctx,
        undoKey: elId,
        onApply: (val, meta) => {
          const eff = meta?.applyTarget || target;
          const destId = eff === "body" ? "aw-body" : (eff === "from_name" ? "aw-from-name" : "aw-subj");
          const destLabel = eff === "body" ? "Auto-Warmup Body" : (eff === "from_name" ? "Auto-Warmup FromName" : "Auto-Warmup Subject");
          const el = document.getElementById(destId);
          if (el) el.value = val;
          const bmSel = document.getElementById("aw-bmode");
          if (eff === "body" && bmSel && bmSel.value === "text" && /<[a-zA-Z!/]|&#/.test(String(val || ""))) {
            bmSel.value = "html";
            toast(`Applied changes to ${destLabel} (switched Body Mode to Html)`);
          } else {
            toast(`Applied changes to ${destLabel}`);
          }
        },
      });
    };
    document.getElementById("aw-from-studio-btn")?.addEventListener("click", () => openAwStudio("from_name", "aw-from-name", "Auto-Warmup FromName"));
    document.getElementById("aw-subj-studio-btn")?.addEventListener("click", () => openAwStudio("subject", "aw-subj", "Auto-Warmup Subject"));
    document.getElementById("aw-body-studio-btn")?.addEventListener("click", () => openAwStudio("body", "aw-body", "Auto-Warmup Body"));
    const openAwTransform = (tab) => { /* BTS_AW_HANDLERS */
      if (!window.BodyTransformStudio) return toast("Body HTML Studio unavailable — refresh (Ctrl+F5)", "err");
      window.BodyTransformStudio.open({
        tab,
        undoKey: "aw-body-transform",
        getHtml: () => document.getElementById("aw-body")?.value || "",
        onApply: (val) => {
          const el = document.getElementById("aw-body");
          if (el) { el.value = val; el.dispatchEvent(new Event("input", { bubbles: true })); }
        },
      });
    };
    document.getElementById("aw-body-css-inliner")?.addEventListener("click", () => openAwTransform("inliner"));
    document.getElementById("aw-body-hex-encoder")?.addEventListener("click", () => openAwTransform("hex"));
    document.getElementById("aw-body-img-remover")?.addEventListener("click", () => openAwTransform("images"));

    document.getElementById("aw-save-btn").onclick = async () => {
      const btn = document.getElementById("aw-save-btn");
      btn.disabled = true;
      try {
        await API.post("/api/office/auto-warmup/configs", collectAutoPayload());
        toast("Auto Warmup plan saved!");
        this.render(document.getElementById("page-content"));
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
      }
    };

    document.getElementById("aw-run-now-btn").onclick = async () => {
      const btn = document.getElementById("aw-run-now-btn");
      btn.disabled = true;
      try {
        // Auto-save latest form settings before triggering cycle!
        const saved = await API.post("/api/office/auto-warmup/configs", collectAutoPayload());
        const cid = saved.config && saved.config.id;
        if (!cid) throw new Error("Failed to save config.");
        await API.post(`/api/office/auto-warmup/configs/${cid}/run-now`, {});
        toast("Auto Warmup cycle started! Monitoring Inbox Gate & sending progress...");
        document.getElementById("aw-live-box").style.display = "block";
        document.getElementById("aw-live-stage").textContent = "Launching Auto Warmup cycle...";
        setTimeout(async () => {
          const runsRes = await API.get(`/api/office/auto-warmup/runs?account_id=${selAcc.id}`);
          const latest = (runsRes.runs || [])[0];
          if (latest) pollAutoRun(latest.id);
        }, 1200);
      } catch (err) {
        toast(err.message, "err");
        btn.disabled = false;
      }
    };

    const resetBurnedBtn = document.getElementById("aw-reset-burned");
    if (resetBurnedBtn && cfg.id) {
      resetBurnedBtn.onclick = async () => {
        await API.post(`/api/office/auto-warmup/configs/${cfg.id}/reset-burned`, {});
        toast("Burned spam domains reset.");
        this.render(document.getElementById("page-content"));
      };
    }

    const resetBurnedBodiesBtn = document.getElementById("aw-reset-burned-bodies");
    if (resetBurnedBodiesBtn && cfg.id) {
      resetBurnedBodiesBtn.onclick = async () => {
        await API.post(`/api/office/auto-warmup/configs/${cfg.id}/reset-burned-bodies`, {});
        toast("Burned spam bodies reset.");
        this.render(document.getElementById("page-content"));
      };
    }

    document.querySelectorAll(".aw-inspect-run").forEach((btn) => {
      btn.onclick = () => {
        const run = accRuns.find((x) => Number(x.id) === Number(btn.dataset.rid));
        if (!run) return;
        openDrawer(`Auto Warmup Day #${run.warmup_day} — ${run.account_name}`, `
          <div style="margin-bottom:10px;">
            <b>Status:</b> ${esc(run.status)} · <b>Sent:</b> ${run.sent_count || 0}/${run.target_volume || 0} ·
            <b>Users:</b> ${run.users_used || 0} (max ${run.max_per_user}/user) ·
            <b>Winning Domain:</b> <span class="mono">${esc(run.winning_domain || "None")}</span>
          </div>
          ${run.winning_subject ? `<div style="margin-bottom:10px;font-size:12px;"><b>Winning From:</b> ${esc(run.winning_from || "User name")} · <b>Winning Subject:</b> ${esc(run.winning_subject)}</div>` : ""}
          ${run.error_text ? `<div class="alert alert-danger">${esc(run.error_text)}</div>` : ""}
          <div style="font-weight:700;margin-bottom:6px;">Pre-Warmup Inbox Gate Attempts</div>
          ${renderAttemptsHtml(run.inbox_attempts_json || []) || `<div style="color:var(--text-muted);">No Inbox Gate attempts logged.</div>`}
        `);
      };
    });
  },

  /* =========================================================================
     TAB 5: UNIFIED WARMUP PROGRESS TRACKER (AUTO WARMUP + MANUAL WARMUP)
     ========================================================================= */
  _renderWarmupTrackerTab(body, trackerData, accounts) {
    const sum = (trackerData && trackerData.summary) || {};
    const allItems = (trackerData && trackerData.accounts) || [];
    let modeFilter = "all"; // all | auto | manual | both
    let statusFilter = "all";
    let searchQuery = "";

    const renderSparkline = (series) => {
      const arr = (series || []).slice(-14);
      const maxVal = Math.max(1, ...arr.map((d) => d.total_sent || 0));
      return `
        <div style="display:flex;align-items:flex-end;gap:2px;height:34px;min-width:118px;padding:2px 0;" title="Last 14 days (Blue = Auto, Green = Manual)">
          ${arr.map((d) => {
            const tot = d.total_sent || 0;
            const h = tot > 0 ? Math.max(4, Math.round((tot / maxVal) * 30)) : 2;
            const isAuto = (d.auto_sent || 0) >= (d.manual_sent || 0) && (d.auto_sent || 0) > 0;
            const bg = tot === 0 ? "var(--border)" : (isAuto ? "#3b82f6" : "#22c55e");
            return `<div title="${esc(d.date)}: Total ${tot} (Auto ${d.auto_sent || 0}, Manual ${d.manual_sent || 0})" style="flex:1;height:${h}px;background:${bg};border-radius:2px 2px 0 0;min-width:5px;opacity:${tot ? 0.92 : 0.4};"></div>`;
          }).join("")}
        </div>
      `;
    };

    body.innerHTML = `
      <div>
        <!-- Unified Progress Tracker Card -->
        <div class="ow-panel">
          <div class="ow-toolbar">
            <div>
              <div class="ow-panel-title">All Accounts Warmup Progress Tracker (Auto + Manual)</div>
              <div style="font-size:11.8px;color:var(--text-muted);margin-top:2px;">Daily ramp progress, sent today &amp; all-time, inboxed domains, and 14-day send curves across every Office 365 account.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <div class="ow-acc-nav-filters">
                <button type="button" class="ow-filter-pill active trk-mode-btn" data-m="all">All (${allItems.length})</button>
                <button type="button" class="ow-filter-pill trk-mode-btn" data-m="auto">Auto</button>
                <button type="button" class="ow-filter-pill trk-mode-btn" data-m="manual">Manual</button>
              </div>
              <select id="trk-status-filter" style="width:165px;padding:6px 10px;font-size:12px;">
                <option value="all">All Statuses</option>
                <option value="finished_warmup">Finished Warmup 🏁</option>
                <option value="in_warmup">In Warmup</option>
                <option value="warmed_up">Warmed Up ✓</option>
                <option value="running">Auto Running Now</option>
                <option value="aborted_spam">Aborted (Spam)</option>
              </select>
              <input type="search" id="trk-search" class="ow-acc-search" placeholder="Search ${allItems.length} tracked accounts...">
              <button type="button" class="btn btn-ghost btn-sm" id="trk-refresh-btn">↻ Refresh</button>
            </div>
          </div>

          <div id="trk-table-wrap"></div>
        </div>
      </div>
    `;

    const renderTrackerRows = () => {
      const wrap = document.getElementById("trk-table-wrap");
      const filtered = allItems.filter((it) => {
        if (modeFilter === "auto" && it.mode !== "auto" && it.mode !== "both") return false;
        if (modeFilter === "manual" && it.mode !== "manual" && it.mode !== "both") return false;
        if (statusFilter === "finished_warmup" && it.label !== "finished_warmup") return false;
        if (statusFilter === "in_warmup" && it.label !== "in_warmup") return false;
        if (statusFilter === "warmed_up" && it.label !== "warmed_up") return false;
        if (statusFilter === "running" && it.auto_status !== "running") return false;
        if (statusFilter === "aborted_spam" && it.auto_status !== "aborted_spam") return false;
        if (searchQuery) {
          const hay = `${it.account_name} ${it.primary_domain} ${it.winning_domain}`.toLowerCase();
          if (!hay.includes(searchQuery)) return false;
        }
        return true;
      });

      if (!filtered.length) {
        wrap.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-muted);">No matching accounts found. Label accounts as <b>In Warmup</b> in Tab 1 or configure an <b>Auto Warmup</b> plan in Tab 3 to track progress here.</div>`;
        return;
      }

      wrap.innerHTML = `
        <div class="table-wrap ow-desktop-table" style="max-height:640px;overflow-y:auto;"><table style="font-size:12.5px;">
          <thead>
            <tr>
              <th>Office Account</th>
              <th>Mode &amp; Status</th>
              <th style="min-width:220px;">Warmup Progress &amp; Ramp</th>
              <th>Sent Today / Total</th>
              <th>Users &amp; Inboxed</th>
              <th>14-Day Activity</th>
              <th>Quick Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((it) => {
              const modeBadge = it.mode === "both"
                ? `<span class="badge badge-blue">Auto + Manual</span>`
                : (it.mode === "auto"
                  ? `<span class="badge" style="background:rgba(139,92,246,0.18);color:#a78bfa;border:1px solid rgba(139,92,246,0.4);">Auto Warmup</span>`
                  : `<span class="badge badge-gray">Manual</span>`);

              let stBadge = `<span class="badge badge-blue">In Warmup</span>`;
              if (it.auto_status === "running") stBadge = `<span class="badge badge-amber">● Running Now</span>`;
              else if (it.auto_status === "aborted_spam") stBadge = `<span class="badge badge-red">Aborted (Spam)</span>`;
              else if (it.label === "warmed_up") stBadge = `<span class="badge badge-green">Warmed Up ✓</span>`;
              else if (it.label === "finished_warmup") stBadge = `<span class="badge badge-amber">🏁 Finished Warmup</span>`;
              else if (it.auto_enabled && it.auto_status !== "completed") stBadge = `<span class="badge badge-green">Auto Active</span>`;

              const barColor = it.label === "warmed_up"
                ? "#22c55e"
                : (it.label === "finished_warmup"
                  ? "#f59e0b"
                  : (it.auto_status === "aborted_spam" ? "#ef4444" : (it.mode === "manual" ? "#10b981" : "#3b82f6")));
              const dayText = it.mode === "manual"
                ? `${it.current_day} active day${it.current_day === 1 ? "" : "s"}`
                : `Day ${it.current_day} / ${it.target_days || "∞"}`;
              const subRamp = it.label === "finished_warmup"
                ? `Warmup schedule finished — mark Warmed Up or continue with new config`
                : (it.mode === "manual"
                  ? "Manual Warmup Drops"
                  : `${it.ramp_label} · Next: ${fmtNum(it.next_volume)} (max ${it.max_emails_per_user}/u)`);

              const delivHtml = it.delivery_pct != null
                ? `<span style="color:${it.delivery_pct >= 90 ? "#22c55e" : (it.delivery_pct >= 75 ? "var(--warning)" : "var(--danger)")};font-weight:700;">${it.delivery_pct}% deliv</span>`
                : `<span style="color:var(--text-muted);">—</span>`;

              return `
                <tr style="${it.label === "finished_warmup" ? "border-left:3px solid #f59e0b;background:rgba(245,158,11,0.04);" : ""}">
                  <td>
                    <div style="font-weight:800;font-size:13px;">${esc(it.account_name)}</div>
                    <div class="mono" style="font-size:11px;color:var(--text-muted);">${esc(it.primary_domain || "—")}</div>
                    ${it.winning_domain ? `<div style="font-size:11px;color:#22c55e;margin-top:2px;">✓ Last Inbox: <span class="mono">${esc(it.winning_domain)}</span></div>` : ""}
                  </td>
                  <td>
                    <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                      ${modeBadge}
                      ${stBadge}
                      ${it.burned_domains_count ? `<span style="font-size:10.5px;color:var(--danger);">${it.burned_domains_count} burned spam domain(s)</span>` : ""}
                      ${it.burned_bodies_count ? `<span style="font-size:10.5px;color:var(--danger);">${it.burned_bodies_count} burned spam body(ies)</span>` : ""}
                    </div>
                  </td>
                  <td>
                    <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:4px;">
                      <b>${esc(dayText)}</b>
                      <span style="color:var(--text-muted);font-weight:700;">${it.progress_pct}%</span>
                    </div>
                    <div style="height:8px;border-radius:999px;background:var(--bg-input);border:1px solid var(--border);overflow:hidden;margin-bottom:5px;">
                      <div style="height:100%;width:${Math.max(4, it.progress_pct)}%;background:${barColor};border-radius:999px;transition:width .3s;"></div>
                    </div>
                    <div style="font-size:11px;color:var(--text-muted);">${esc(subRamp)}</div>
                  </td>
                  <td>
                    <div style="font-size:13px;"><b>${fmtNum(it.sent_today)}</b> <span style="font-size:11px;color:var(--text-muted);">today</span></div>
                    <div style="font-size:12px;color:var(--text-muted);">Total: <b style="color:var(--text-primary);">${fmtNum(it.total_sent)}</b> · ${delivHtml}</div>
                    ${(it.auto_sent_total > 0 && it.manual_sent_total > 0) ? `<div style="font-size:10.5px;color:var(--text-muted);">Auto: ${fmtNum(it.auto_sent_total)} · Manual: ${fmtNum(it.manual_sent_total)}</div>` : ""}
                  </td>
                  <td>
                    <div style="font-size:12px;"><b>${it.active_warmup_users}</b> warmup user(s)</div>
                    ${it.inboxed_domains_count ? `<span class="badge badge-green" style="font-size:10.5px;margin-top:3px;">✓ ${it.inboxed_domains_count} Inboxed Domain${it.inboxed_domains_count > 1 ? "s" : ""}</span>` : `<span style="font-size:11px;color:var(--text-muted);">—</span>`}
                  </td>
                  <td>
                    ${renderSparkline(it.daily_series)}
                    <div style="font-size:10px;color:var(--text-muted);">${it.last_activity_at ? `Last: ${fmtDate(it.last_activity_at)}` : "No sends yet"}</div>
                  </td>
                  <td style="white-space:nowrap;">
                    <div style="display:flex;gap:4px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-ghost btn-sm trk-detail-btn" data-aid="${it.account_id}">Details</button>
                      <button type="button" class="btn btn-ghost btn-sm trk-go-manual" data-aid="${it.account_id}">Manual</button>
                      <button type="button" class="btn btn-ghost btn-sm trk-go-auto" data-aid="${it.account_id}">Auto</button>
                      ${it.label === "finished_warmup" || it.label === "warmed_up"
                        ? `<button type="button" class="btn btn-primary btn-sm trk-continue-btn" data-aid="${it.account_id}">🔄 Continue</button>`
                        : ""}
                      <button type="button" class="btn ${it.label === "warmed_up" ? "btn-ghost" : "btn-success"} btn-sm trk-toggle-label" data-aid="${it.account_id}" data-next="${it.label === "warmed_up" ? "in_warmup" : "warmed_up"}">
                        ${it.label === "warmed_up" ? "Back to Warmup" : "Mark Warmed Up ✓"}
                      </button>
                    </div>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table></div>
        <div class="ow-mobile-cards">
          ${filtered.map((it) => {
            const barColor = it.label === "warmed_up" ? "#22c55e" : (it.label === "finished_warmup" ? "#f59e0b" : "#3b82f6");
            const dayText = it.mode === "manual" ? `${it.current_day} active day(s)` : `Day ${it.current_day}/${it.target_days || "∞"}`;
            return `
              <div class="ow-mcard" style="${it.label === "finished_warmup" ? "border-color:rgba(245,158,11,0.55);" : ""}">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                  <div>
                    <div style="font-weight:800;font-size:14px;">${esc(it.account_name)}</div>
                    <div class="mono" style="font-size:11px;color:var(--text-muted);">${esc(it.primary_domain || "—")}</div>
                  </div>
                  <span class="badge ${it.label === "warmed_up" ? "badge-green" : (it.label === "finished_warmup" ? "badge-amber" : "badge-blue")}">${it.label === "finished_warmup" ? "🏁 Finished" : (it.label === "warmed_up" ? "Warmed ✓" : "In Warmup")}</span>
                </div>
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:4px;"><b>${esc(dayText)}</b><span>${it.progress_pct}%</span></div>
                  <div class="progress-bar" style="height:7px;"><div style="height:100%;width:${Math.max(4, it.progress_pct)}%;background:${barColor};border-radius:999px;"></div></div>
                </div>
                <div class="ow-rail-stats">
                  <div class="ow-rail-stat"><div class="ow-rail-stat-k">Today</div><div class="ow-rail-stat-v" style="font-size:13px;">${fmtNum(it.sent_today)}</div></div>
                  <div class="ow-rail-stat"><div class="ow-rail-stat-k">Total</div><div class="ow-rail-stat-v" style="font-size:13px;">${fmtNum(it.total_sent)}</div></div>
                  <div class="ow-rail-stat"><div class="ow-rail-stat-k">Users</div><div class="ow-rail-stat-v" style="font-size:13px;">${it.active_warmup_users}</div></div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-ghost btn-sm trk-detail-btn" style="flex:1;" data-aid="${it.account_id}">Details</button>
                  <button type="button" class="btn btn-ghost btn-sm trk-go-auto" style="flex:1;" data-aid="${it.account_id}">Auto</button>
                  ${it.label === "finished_warmup" || it.label === "warmed_up" ? `<button type="button" class="btn btn-primary btn-sm trk-continue-btn" style="flex:1;" data-aid="${it.account_id}">↻ Continue</button>` : ""}
                  <button type="button" class="btn ${it.label === "warmed_up" ? "btn-ghost" : "btn-success"} btn-sm trk-toggle-label" style="width:100%;" data-aid="${it.account_id}" data-next="${it.label === "warmed_up" ? "in_warmup" : "warmed_up"}">${it.label === "warmed_up" ? "Back to Warmup" : "Mark Warmed Up ✓"}</button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;

      wrap.querySelectorAll(".trk-continue-btn").forEach((b) => {
        b.onclick = () => this.openContinueWarmupModal(Number(b.dataset.aid));
      });

      wrap.querySelectorAll(".trk-go-manual").forEach((b) => {
        b.onclick = () => {
          this.selectedAccountId = Number(b.dataset.aid);
          this.subTab = "send";
          this.render(document.getElementById("page-content"));
        };
      });
      wrap.querySelectorAll(".trk-go-auto").forEach((b) => {
        b.onclick = () => {
          this.autoAccountId = Number(b.dataset.aid);
          this.subTab = "auto";
          this.render(document.getElementById("page-content"));
        };
      });
      wrap.querySelectorAll(".trk-toggle-label").forEach((b) => {
        b.onclick = async () => {
          const aid = Number(b.dataset.aid);
          const next = b.dataset.next;
          try {
            await API.post(`/api/office/accounts/${aid}/warmup-label`, { label: next });
            toast(next === "warmed_up" ? "Account marked as Warmed Up ✓" : "Account moved back to In Warmup");
            this.render(document.getElementById("page-content"));
          } catch (err) {
            toast(err.message, "err");
          }
        };
      });
      wrap.querySelectorAll(".trk-detail-btn").forEach((b) => {
        b.onclick = () => {
          const it = allItems.find((x) => x.account_id === Number(b.dataset.aid));
          if (!it) return;
          const logs = it.recent_logs || [];
          openDrawer(`Warmup Progress — ${it.account_name}`, `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;font-size:12.5px;">
              <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;"><b>Mode:</b> ${esc(it.mode.toUpperCase())}<br><b>Ramp:</b> ${esc(it.ramp_label)}</div>
              <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;"><b>Today:</b> ${fmtNum(it.sent_today)} sent<br><b>All-Time:</b> ${fmtNum(it.total_sent)} (${it.delivery_pct != null ? it.delivery_pct + "% deliv" : "—"})</div>
            </div>
            ${it.last_auto_stage ? `<div class="alert alert-info" style="font-size:12px;margin-bottom:10px;"><b>Latest Auto Warmup Stage:</b> ${esc(it.last_auto_stage)}</div>` : ""}
            <div style="font-weight:700;margin-bottom:6px;">Last 14 Days Volume</div>
            <div class="table-wrap" style="margin-bottom:14px;"><table style="font-size:12px;">
              <thead><tr><th>Date</th><th>Auto Sent</th><th>Manual Sent</th><th>Total</th><th>Delivered</th><th>Bounced</th></tr></thead>
              <tbody>
                ${(it.daily_series || []).slice().reverse().filter((d) => d.total_sent > 0).map((d) => `
                  <tr>
                    <td class="mono">${esc(d.date)}</td>
                    <td style="color:#3b82f6;font-weight:600;">${fmtNum(d.auto_sent)}</td>
                    <td style="color:#22c55e;font-weight:600;">${fmtNum(d.manual_sent)}</td>
                    <td><b>${fmtNum(d.total_sent)}</b></td>
                    <td>${fmtNum(d.delivered)}</td>
                    <td style="color:${d.bounced ? "var(--danger)" : "var(--text-muted)"};">${fmtNum(d.bounced)}</td>
                  </tr>
                `).join("") || `<tr><td colspan="6" style="color:var(--text-muted);">No warmup sends in the last 14 days.</td></tr>`}
              </tbody>
            </table></div>
            <div style="font-weight:700;margin-bottom:6px;">Recent Warmup Drops / Cycles</div>
            <div class="table-wrap"><table style="font-size:11.5px;">
              <thead><tr><th>Day</th><th>Date</th><th>Sent</th><th>Delivered</th><th>Bounced</th><th>Status</th><th>Notes</th></tr></thead>
              <tbody>
                ${logs.map((l) => `
                  <tr>
                    <td>#${l.warmup_day}</td>
                    <td style="white-space:nowrap;">${fmtDate(l.created_at)}</td>
                    <td><b>${fmtNum(l.sent_count)}</b></td>
                    <td style="color:#22c55e;">${fmtNum(l.delivered_count)}</td>
                    <td style="color:${l.bounced_count ? "var(--danger)" : "var(--text-muted)"};">${fmtNum(l.bounced_count)}</td>
                    <td>${statusBadge(l.status)}</td>
                    <td style="color:var(--text-muted);">${esc((l.notes || "").slice(0, 80))}</td>
                  </tr>
                `).join("") || `<tr><td colspan="7" style="color:var(--text-muted);">No drops logged yet.</td></tr>`}
              </tbody>
            </table></div>
          `);
        };
      });
    };

    document.querySelectorAll(".trk-mode-btn").forEach((b) => {
      b.onclick = () => {
        modeFilter = b.dataset.m;
        document.querySelectorAll(".trk-mode-btn").forEach((x) => {
          x.classList.toggle("active", x.dataset.m === modeFilter);
        });
        renderTrackerRows();
      };
    });
    document.getElementById("trk-status-filter").onchange = (e) => {
      statusFilter = e.target.value;
      renderTrackerRows();
    };
    const kpiFin = document.getElementById("trk-kpi-finished");
    if (kpiFin) {
      kpiFin.onclick = () => {
        statusFilter = statusFilter === "finished_warmup" ? "all" : "finished_warmup";
        const sel = document.getElementById("trk-status-filter");
        if (sel) sel.value = statusFilter;
        renderTrackerRows();
      };
    }
    document.getElementById("trk-search").oninput = (e) => {
      searchQuery = (e.target.value || "").trim().toLowerCase();
      renderTrackerRows();
    };
    document.getElementById("trk-refresh-btn").onclick = () => this.render(document.getElementById("page-content"));

    renderTrackerRows();
  },

  /* =========================================================================
     MODAL: CONTINUE WARMUP WITH NEW CONFIGURATION
     ========================================================================= */
  openContinueWarmupModal(accountId) {
    const d = this._lastData || {};
    const accounts = d.accounts || [];
    const servers = d.servers || [];
    const warmupLists = d.warmupLists || [];
    const savedMailboxes = d.savedMailboxes || [];
    const autoConfigs = d.autoConfigs || [];

    const acc = accounts.find((a) => Number(a.id) === Number(accountId));
    if (!acc) {
      toast("Account not found — refreshing page", "err");
      return;
    }
    const cfg = autoConfigs.find((c) => Number(c.account_id) === Number(accountId)) || {
      account_id: acc.id,
      warmup_list_id: (warmupLists[0] && warmupLists[0].id) || null,
      test_mailbox_ids: savedMailboxes.slice(0, 1).map((m) => m.id),
      server_ids: servers.slice(0, 1).map((s) => s.id),
      max_emails_per_user: 5,
      start_volume: 20,
      ramp_mode: "double",
      ramp_step: 20,
      ramp_multiplier: 2.0,
      max_daily_volume: 1000,
      target_days: 6,
      current_day: (acc.warmup_bookmark && acc.warmup_bookmark.current_day) || 0,
      run_hour_utc: 9,
      delay_seconds: 0.5,
      burned_domains: [],
    };

    const curDay = Number(cfg.current_day || 0);
    const defaultTargetDays = curDay > 0 ? curDay + 6 : 7;
    const selSrvSet = new Set((cfg.server_ids || []).map(Number));
    const selMbSet = new Set((cfg.test_mailbox_ids || []).map(Number));
    const burnedCount = (cfg.burned_domains || []).length;

    const existingModal = document.getElementById("aw-continue-modal");
    if (existingModal) existingModal.remove();

    const modal = document.createElement("div");
    modal.id = "aw-continue-modal";
    modal.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;";
    modal.innerHTML = `
      <div style="width:100%;max-width:760px;max-height:92vh;overflow-y:auto;background:var(--bg-card);border:1px solid var(--border);border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,0.5);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border);">
          <div>
            <div style="font-weight:800;font-size:16px;">🔄 Continue Warmup — ${esc(acc.name)}</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
              Completed <b>Day ${curDay}${cfg.target_days ? `/${cfg.target_days}` : ""}</b> · Set your new warmup schedule &amp; volume limits below.
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="awc-close-x">✕</button>
        </div>

        <div style="padding:18px 20px;">
          <!-- Continue Mode Switch -->
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;">
            <label id="awc-mode-extend-card" style="display:flex;align-items:flex-start;gap:10px;padding:11px 13px;border-radius:10px;border:1.5px solid var(--primary);background:rgba(59,130,246,0.08);cursor:pointer;">
              <input type="radio" name="awc-mode" value="extend" checked style="margin-top:3px;">
              <div>
                <div style="font-weight:700;font-size:13px;">Extend from Day ${curDay + 1}</div>
                <div style="font-size:11.5px;color:var(--text-muted);">Keep completed Day ${curDay} and continue ramping to your new Target Days.</div>
              </div>
            </label>
            <label id="awc-mode-restart-card" style="display:flex;align-items:flex-start;gap:10px;padding:11px 13px;border-radius:10px;border:1.5px solid var(--border);background:var(--bg-input);cursor:pointer;">
              <input type="radio" name="awc-mode" value="restart" style="margin-top:3px;">
              <div>
                <div style="font-weight:700;font-size:13px;">Restart from Day 1</div>
                <div style="font-size:11.5px;color:var(--text-muted);">Reset day counter to 0 and begin a brand new ramp from Start Volume.</div>
              </div>
            </label>
          </div>

          <!-- Volume & Schedule Settings -->
          <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:12px;">
            <div class="form-group" style="margin-bottom:0;">
              <label>New Target Days <span style="color:var(--text-muted);font-weight:400;">(0 = ∞)</span></label>
              <input type="number" id="awc-target-days" value="${defaultTargetDays}" min="0" max="365">
              <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:5px;">
                <button type="button" class="btn btn-ghost btn-sm awc-add-days" data-add="4" style="padding:2px 6px;font-size:11px;">+4d</button>
                <button type="button" class="btn btn-ghost btn-sm awc-add-days" data-add="6" style="padding:2px 6px;font-size:11px;">+6d</button>
                <button type="button" class="btn btn-ghost btn-sm awc-add-days" data-add="10" style="padding:2px 6px;font-size:11px;">+10d</button>
                <button type="button" class="btn btn-ghost btn-sm awc-add-days" data-add="0" style="padding:2px 6px;font-size:11px;">∞</button>
              </div>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Start Volume (Day 1)</label>
              <input type="number" id="awc-start-vol" value="${cfg.start_volume || 20}" min="1" max="50000">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Max Daily Volume Cap</label>
              <input type="number" id="awc-max-vol" value="${cfg.max_daily_volume || 1000}" min="1" max="100000">
              <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:5px;">
                <button type="button" class="btn btn-ghost btn-sm awc-set-cap" data-cap="640" style="padding:2px 6px;font-size:11px;">640</button>
                <button type="button" class="btn btn-ghost btn-sm awc-set-cap" data-cap="1280" style="padding:2px 6px;font-size:11px;">1280</button>
                <button type="button" class="btn btn-ghost btn-sm awc-set-cap" data-cap="2500" style="padding:2px 6px;font-size:11px;">2500</button>
                <button type="button" class="btn btn-ghost btn-sm awc-set-cap" data-cap="5000" style="padding:2px 6px;font-size:11px;">5000</button>
              </div>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label>Ramp Mode</label>
              <select id="awc-ramp-mode">
                <option value="double" ${cfg.ramp_mode === "double" ? "selected" : ""}>Double (×2 / day)</option>
                <option value="add" ${cfg.ramp_mode === "add" ? "selected" : ""}>Linear (+Step / day)</option>
                <option value="multiply" ${cfg.ramp_mode === "multiply" ? "selected" : ""}>Multiply (×Factor / day)</option>
                <option value="flat" ${cfg.ramp_mode === "flat" ? "selected" : ""}>Flat (Same daily volume)</option>
              </select>
            </div>
            <div class="form-group" id="awc-step-wrap" style="margin-bottom:0;">
              <label>Ramp Step (+emails/day)</label>
              <input type="number" id="awc-ramp-step" value="${cfg.ramp_step != null ? cfg.ramp_step : 20}" min="0" max="50000">
            </div>
            <div class="form-group" id="awc-mult-wrap" style="margin-bottom:0;">
              <label>Ramp Multiplier</label>
              <input type="number" id="awc-ramp-mult" value="${cfg.ramp_multiplier || 2.0}" min="1.05" max="10" step="0.1">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Max Emails / User</label>
              <input type="number" id="awc-max-per-user" value="${cfg.max_emails_per_user || 5}" min="1" max="5000">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Daily Run Hour (UTC 0–23)</label>
              <input type="number" id="awc-run-hour" value="${cfg.run_hour_utc != null ? cfg.run_hour_utc : 9}" min="0" max="23">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label>Warmup Email List</label>
              <select id="awc-list">
                <option value="">-- Select List --</option>
                ${warmupLists.map((wl) => `<option value="${wl.id}" ${Number(cfg.warmup_list_id) === Number(wl.id) ? "selected" : ""}>${esc(wl.name)} (${fmtNum(wl.email_count)})</option>`).join("")}
              </select>
            </div>
          </div>

          <!-- Servers & Test Mailboxes -->
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
            <div style="padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input);">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">PowerMTA Servers</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;max-height:90px;overflow-y:auto;">
                ${servers.map((s) => `
                  <label class="checkbox-row" style="font-size:12px;">
                    <input type="checkbox" class="awc-srv" value="${s.id}" ${selSrvSet.has(Number(s.id)) ? "checked" : ""}> ${esc(s.name)}
                  </label>
                `).join("") || `<span style="font-size:11.5px;color:var(--text-muted);">No servers</span>`}
              </div>
            </div>
            <div style="padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input);">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">Inbox Gate Test Mailboxes</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;max-height:90px;overflow-y:auto;">
                ${savedMailboxes.map((m) => `
                  <label class="checkbox-row" style="font-size:12px;">
                    <input type="checkbox" class="awc-mb" value="${m.id}" ${selMbSet.has(Number(m.id)) ? "checked" : ""}> ${esc(m.label || m.email)}
                  </label>
                `).join("") || `<span style="font-size:11.5px;color:var(--text-muted);">No test mailboxes</span>`}
              </div>
            </div>
          </div>

          <!-- Live Upcoming Schedule Preview -->
          <div id="awc-preview" style="padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input);font-size:12px;margin-bottom:14px;"></div>

          <!-- Extra Checkboxes -->
          <div style="display:flex;gap:18px;flex-wrap:wrap;padding:8px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input);">
            ${burnedCount ? `
              <label class="checkbox-row" style="font-size:12.5px;">
                <input type="checkbox" id="awc-reset-burned"> Reset burned spam domains (${burnedCount} burned)
              </label>
            ` : ""}
            <label class="checkbox-row" style="font-size:12.5px;font-weight:600;color:#22c55e;">
              <input type="checkbox" id="awc-run-now"> Run next cycle immediately after saving
            </label>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:14px 20px;border-top:1px solid var(--border);">
          <button type="button" class="btn btn-ghost" id="awc-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" id="awc-submit">🚀 Save &amp; Continue Warmup</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    const closeModal = () => modal.remove();
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
    modal.querySelector("#awc-close-x").onclick = closeModal;
    modal.querySelector("#awc-cancel").onclick = closeModal;

    const getMode = () => (modal.querySelector('input[name="awc-mode"]:checked') || {}).value || "extend";

    const updateModeCardsAndPreview = () => {
      const mode = getMode();
      const extCard = modal.querySelector("#awc-mode-extend-card");
      const rstCard = modal.querySelector("#awc-mode-restart-card");
      extCard.style.borderColor = mode === "extend" ? "var(--primary)" : "var(--border)";
      extCard.style.background = mode === "extend" ? "rgba(59,130,246,0.08)" : "var(--bg-input)";
      rstCard.style.borderColor = mode === "restart" ? "var(--primary)" : "var(--border)";
      rstCard.style.background = mode === "restart" ? "rgba(59,130,246,0.08)" : "var(--bg-input)";

      const rMode = modal.querySelector("#awc-ramp-mode").value;
      modal.querySelector("#awc-step-wrap").style.display = rMode === "add" ? "block" : "none";
      modal.querySelector("#awc-mult-wrap").style.display = rMode === "multiply" ? "block" : "none";

      const startDay = mode === "restart" ? 1 : curDay + 1;
      const tgt = Math.max(0, Number(modal.querySelector("#awc-target-days").value || 0));
      const startVol = Math.max(1, Number(modal.querySelector("#awc-start-vol").value || 20));
      const step = Math.max(0, Number(modal.querySelector("#awc-ramp-step").value || 0));
      const mult = Math.max(1.05, Number(modal.querySelector("#awc-ramp-mult").value || 2));
      const cap = Math.max(startVol, Number(modal.querySelector("#awc-max-vol").value || 5000));
      const maxU = Math.max(1, Number(modal.querySelector("#awc-max-per-user").value || 5));

      const calcVol = (dayNum) => {
        const idx = Math.max(0, dayNum - 1);
        let v = startVol;
        if (rMode === "flat") v = startVol;
        else if (rMode === "double") v = startVol * Math.pow(2, idx);
        else if (rMode === "multiply") v = Math.round(startVol * Math.pow(mult, idx));
        else v = startVol + step * idx;
        return Math.max(1, Math.min(Math.round(v), cap));
      };

      const prevEl = modal.querySelector("#awc-preview");
      if (mode === "extend" && tgt > 0 && tgt <= curDay) {
        prevEl.innerHTML = `<span style="color:var(--danger);font-weight:700;">⚠️ Target Days (${tgt}) must be greater than completed Day ${curDay} (or 0 for continuous), or choose "Restart from Day 1".</span>`;
        return;
      }

      const endDay = tgt > 0 ? Math.min(tgt, startDay + 6) : startDay + 6;
      const chips = [];
      for (let day = startDay; day <= endDay; day++) {
        const v = calcVol(day);
        const u = Math.max(1, Math.ceil(v / maxU));
        chips.push(`<span class="badge badge-blue" style="font-weight:600;">Day ${day}: ${fmtNum(v)} (${u}u)</span>`);
      }
      if (tgt === 0) chips.push(`<span style="color:var(--text-muted);font-size:11.5px;">… continuous daily</span>`);
      else if (tgt > endDay) chips.push(`<span style="color:var(--text-muted);font-size:11.5px;">… through Day ${tgt}</span>`);

      prevEl.innerHTML = `
        <div style="font-weight:700;margin-bottom:6px;color:var(--text-primary);">Upcoming Schedule Preview:</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${chips.join("")}</div>
      `;
    };

    modal.querySelectorAll('input[name="awc-mode"]').forEach((r) => {
      r.onchange = () => {
        const tInp = modal.querySelector("#awc-target-days");
        if (getMode() === "restart" && Number(tInp.value) === defaultTargetDays) {
          tInp.value = 7;
        } else if (getMode() === "extend" && Number(tInp.value) <= curDay && Number(tInp.value) !== 0) {
          tInp.value = defaultTargetDays;
        }
        updateModeCardsAndPreview();
      };
    });
    modal.querySelectorAll(".awc-add-days").forEach((b) => {
      b.onclick = () => {
        const add = Number(b.dataset.add || 0);
        const base = getMode() === "restart" ? 0 : curDay;
        modal.querySelector("#awc-target-days").value = add === 0 ? 0 : base + add;
        updateModeCardsAndPreview();
      };
    });
    modal.querySelectorAll(".awc-set-cap").forEach((b) => {
      b.onclick = () => {
        modal.querySelector("#awc-max-vol").value = Number(b.dataset.cap || 1000);
        updateModeCardsAndPreview();
      };
    });
    ["#awc-target-days", "#awc-start-vol", "#awc-max-vol", "#awc-ramp-mode", "#awc-ramp-step", "#awc-ramp-mult", "#awc-max-per-user"].forEach((sel) => {
      const el = modal.querySelector(sel);
      if (el) {
        el.oninput = updateModeCardsAndPreview;
        el.onchange = updateModeCardsAndPreview;
      }
    });

    updateModeCardsAndPreview();

    modal.querySelector("#awc-submit").onclick = async () => {
      const btn = modal.querySelector("#awc-submit");
      const mode = getMode();
      const targetDays = Math.max(0, Number(modal.querySelector("#awc-target-days").value || 0));
      const serverIds = Array.from(modal.querySelectorAll(".awc-srv:checked")).map((x) => Number(x.value));
      const mbIds = Array.from(modal.querySelectorAll(".awc-mb:checked")).map((x) => Number(x.value));
      const listId = Number(modal.querySelector("#awc-list").value || 0) || null;
      const runNow = Boolean(modal.querySelector("#awc-run-now").checked);

      if (mode === "extend" && targetDays > 0 && targetDays <= curDay) {
        toast(`Target Days must be > ${curDay} (or 0 for continuous), or pick Restart from Day 1.`, "err");
        return;
      }
      if (!listId) {
        toast("Please select a Warmup Email List.", "err");
        return;
      }
      if (!serverIds.length) {
        toast("Please select at least one PowerMTA Server.", "err");
        return;
      }

      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        const payload = {
          continue_mode: mode,
          target_days: targetDays,
          start_volume: Number(modal.querySelector("#awc-start-vol").value || 20),
          max_daily_volume: Number(modal.querySelector("#awc-max-vol").value || 5000),
          ramp_mode: modal.querySelector("#awc-ramp-mode").value,
          ramp_step: Number(modal.querySelector("#awc-ramp-step").value || 0),
          ramp_multiplier: Number(modal.querySelector("#awc-ramp-mult").value || 2.0),
          max_emails_per_user: Number(modal.querySelector("#awc-max-per-user").value || 5),
          run_hour_utc: Number(modal.querySelector("#awc-run-hour").value || 9),
          warmup_list_id: listId,
          server_ids: serverIds,
          test_mailbox_ids: mbIds,
          reset_burned_domains: Boolean(modal.querySelector("#awc-reset-burned") && modal.querySelector("#awc-reset-burned").checked),
          run_now: runNow,
        };
        const res = await API.post(`/api/office/auto-warmup/configs/${acc.id}/continue`, payload);
        closeModal();
        toast(
          res.run_triggered
            ? `${acc.name}: Warmup continued & cycle started now!`
            : `${acc.name}: Warmup continued with new configuration!`
        );
        if (runNow) {
          this.autoAccountId = acc.id;
          this.subTab = "auto";
        }
        this.render(document.getElementById("page-content"));
      } catch (err) {
        toast(err.message, "err");
        btn.disabled = false;
        btn.textContent = "🚀 Save & Continue Warmup";
      }
    };
  },
};
window.PagesOffice = PagesOffice;
