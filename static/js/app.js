/* Main SPA Router, Theme Switcher & Auth Controller */

const App = {
  currentPage: "runner",
  runnerMounted: false,
  user: null,

  titles: {
    runner: "PMTA Test Auto",
    dashboard: "Deliverability Dashboard",
    isp_heatmap: "ISP Placement History Heatmap",
    infrastructure: "Servers, VMTAs & IP Performance",
    office: "Office 365 Warmup & Health Monitor",
    history: "Test History & Full Logs",
    mailboxes: "Test Mailboxes, Schedules & Settings",
    autopilot: "AI Autopilot — Inbox Fixer & Opponent Analyzer",
  },

  async init() {
    this.initTheme();
    this.bindEvents();
    this.initQuickJump();
    try {
      const me = await API.get("/api/auth/me");
      if (me.authenticated) {
        this.user = me.user;
        this.showShell();
        { const _ih = (window.location.hash || "").replace(/^#/, ""); this.go(this.titles[_ih] ? _ih : "runner"); }
      } else {
        this.showLogin();
      }
    } catch {
      this.showLogin();
    }
  },

  _readSharedThemeCookie() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)aura_theme=(dark|light)(?:;|$)/);
      return m ? m[1] : "";
    } catch (_) { return ""; }
  },

  _writeSharedThemeCookie(theme) {
    try {
      const host = (window.location && window.location.hostname) || "";
      const domPart = (host === "aurasmartmail.site" || host.endsWith(".aurasmartmail.site"))
        ? "; Domain=.aurasmartmail.site"
        : "";
      document.cookie = `aura_theme=${theme}${domPart}; Path=/; Max-Age=31536000; SameSite=Lax`;
    } catch (_) {}
  },

  applyTheme(theme, broadcast = false) {
    const nxt = theme === "light" ? "light" : "dark";
    const prev = document.documentElement.getAttribute("data-theme") || "dark";
    document.documentElement.setAttribute("data-theme", nxt);
    try { localStorage.setItem("pmta_theme", nxt); } catch (_) {}
    const btn = document.getElementById("theme-toggle");
    if (btn) btn.textContent = nxt === "dark" ? "Light Mode" : "Dark Mode";
    if (broadcast) {
      this._writeSharedThemeCookie(nxt);
      try { if (this._themeBc) this._themeBc.postMessage({ theme: nxt }); } catch (_) {}
    }
    if (prev !== nxt && this.currentPage === "dashboard") {
      this.go("dashboard");
    }
  },

  initTheme() {
    const shared = this._readSharedThemeCookie();
    const saved = shared || localStorage.getItem("pmta_theme") || "dark";
    this.applyTheme(saved, false);
    this._writeSharedThemeCookie(saved);

    if (!this._themeSyncBound) {
      this._themeSyncBound = true;
      try {
        this._themeBc = new BroadcastChannel("aura-theme-sync");
        this._themeBc.onmessage = (ev) => {
          const t = ev && ev.data && ev.data.theme;
          if (t === "light" || t === "dark") this.applyTheme(t, false);
        };
      } catch (_) {}
      window.addEventListener("storage", (e) => {
        if (e.key === "pmta_theme" && (e.newValue === "light" || e.newValue === "dark")) {
          this.applyTheme(e.newValue, false);
        }
      });
      const syncFromCookie = () => {
        const ct = this._readSharedThemeCookie();
        const cur = document.documentElement.getAttribute("data-theme") || "dark";
        if (ct && ct !== cur) this.applyTheme(ct, false);
      };
      window.addEventListener("focus", syncFromCookie);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) syncFromCookie(); });
      setInterval(syncFromCookie, 1500);
    }
  },

  toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    const nxt = cur === "dark" ? "light" : "dark";
    this.applyTheme(nxt, true);
  },

  bindEvents() {
    document.getElementById("theme-toggle").onclick = () => this.toggleTheme();
    document.getElementById("drawer-close").onclick = closeDrawer;
    document.getElementById("drawer-backdrop").onclick = closeDrawer;
    document.getElementById("mobile-menu-btn").onclick = () => {
      document.getElementById("sidebar").classList.toggle("open");
    };

    document.querySelectorAll("#sidebar-nav .nav-item").forEach((btn) => {
      btn.onclick = () => {
        document.getElementById("sidebar").classList.remove("open");
        this.go(btn.dataset.page);
      };
    });

    document.getElementById("logout-btn").onclick = async () => {
      await API.post("/api/auth/logout", {}).catch(() => {});
      this.showLogin();
    };

    document.getElementById("login-form").onsubmit = async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("login-error");
      errEl.classList.add("hidden");
      const btn = document.getElementById("login-submit");
      btn.disabled = true;
      try {
        const res = await API.post("/api/auth/login", {
          email: document.getElementById("login-email").value.trim(),
          password: document.getElementById("login-password").value,
        });
        if (res && res.requires_2fa && window.Pulse2FA) {
          window.Pulse2FA.showChallenge(res, (user) => {
            this.user = user;
            this.showShell();
            this.go("runner");
          });
          return;
        }
        if (res && res.requires_2fa_setup && window.Pulse2FA) {
          window.Pulse2FA.showMandatorySetup(res, (user) => {
            this.user = user;
            this.showShell();
            this.go("runner");
          });
          return;
        }
        this.user = res.user;
        this.showShell();
        { const _ih = (window.location.hash || "").replace(/^#/, ""); this.go(this.titles[_ih] ? _ih : "runner"); }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
      }
    };
  },

  showLogin() {
    if (window.Pulse2FA) window.Pulse2FA.clearPanel();
    if (typeof API !== "undefined" && API.setCsrfToken) API.setCsrfToken("");
    PagesCore.stopTimers();
    Charts.destroyAll();
    this.runnerMounted = false;
    const runnerEl = document.getElementById("runner-page-content");
    if (runnerEl) {
      runnerEl.innerHTML = "";
      runnerEl.classList.add("hidden");
    }
    document.getElementById("app-shell").classList.add("hidden");
    document.getElementById("login-view").classList.remove("hidden");
  },

  showShell() {
    document.getElementById("login-view").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    if (this.user) {
      document.getElementById("user-name").textContent = this.user.name || "Admin";
      document.getElementById("user-email").textContent = this.user.email || "";
      document.getElementById("user-avatar").textContent = (this.user.name || "A").slice(0, 1).toUpperCase();
    }
  },


  _lazyLoaded: {},
  _lazyScripts: {
    isp_heatmap: ["/static/js/isp-heatmap-page.js?v=2026121002"],
    history: ["/static/js/pages_ops.js?v=2026121901"],
    mailboxes: ["/static/js/pages_ops.js?v=2026121901"],
    office: ["/static/js/pages_office.js?v=2026122001", "/static/js/office-warmup-cc.js?v=2026121206"],
    autopilot: ["/static/js/ai-autopilot-page.js?v=2026120601"],
  },

  _loadScriptOnce(src) {
    if (this._lazyLoaded[src]) return this._lazyLoaded[src];
    this._lazyLoaded[src] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => { delete this._lazyLoaded[src]; reject(new Error("Failed to load " + src)); };
      document.head.appendChild(s);
    });
    return this._lazyLoaded[src];
  },

  async ensurePageScripts(page) {
    const list = this._lazyScripts[page];
    if (!list || !list.length) return;
    for (const src of list) {
      await this._loadScriptOnce(src);
    }
  },

  initQuickJump() {
    if (this._qjBound) return;
    this._qjBound = true;

    // Shared 3-App Switcher dropdown
    const swBtn = document.getElementById("pulse-switcher-btn");
    const swMenu = document.getElementById("pulse-switcher-menu");
    if (swBtn && swMenu) {
      swBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = swMenu.classList.toggle("open");
        swBtn.setAttribute("aria-expanded", String(open));
      });
      document.addEventListener("click", (e) => {
        if (!swMenu.contains(e.target) && !swBtn.contains(e.target)) {
          swMenu.classList.remove("open");
          swBtn.setAttribute("aria-expanded", "false");
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && swMenu.classList.contains("open")) {
          swMenu.classList.remove("open");
          swBtn.setAttribute("aria-expanded", "false");
        }
      });
    }

    const pages = [
      { kind: "page", id: "runner", icon: "⚡", label: "PMTA Test Runner", sub: "PMTA Pulse · Run live inbox placement tests", kw: "test send runner vmta live", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "dashboard", icon: "📊", label: "Dashboard & Charts", sub: "PMTA Pulse · Inbox rate (Verified/Total) & trends", kw: "stats kpi overview", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "isp_heatmap", icon: "🗺️", label: "ISP Heatmap", sub: "PMTA Pulse · Per-ISP inbox placement matrix", kw: "heatmap inbox spam domain redirect", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "infrastructure", icon: "🖥️", label: "Servers & IPs", sub: "PMTA Pulse · Active servers, VMTAs & SSL routes", kw: "servers vmtas ips routes", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "office", icon: "🏢", label: "Office Warmup & Health", sub: "PMTA Pulse · Office 365 warmup & smart host", kw: "office microsoft warmup graph", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "history", icon: "📜", label: "History & Logs", sub: "PMTA Pulse · Compact logs, headers & DSN inspect", kw: "history logs dsn smtp", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "mailboxes", icon: "📬", label: "Mailboxes & Settings", sub: "PMTA Pulse · Synced mailboxes & test schedules", kw: "mailboxes imap seed settings schedule", badge: "Pulse", color: "#0284c7" },
      { kind: "page", id: "autopilot", icon: "🤖", label: "AI Autopilot", sub: "PMTA Pulse · Inbox fixer & opponent analyzer", kw: "ai autopilot rules", badge: "Pulse", color: "#0284c7" },
      { kind: "url", url: "https://aurasmartmail.site/#send-page", icon: "✉️", label: "Main App — Send Page", sub: "aurasmartmail.site · Launch drops & tests", kw: "main app send drop", badge: "Main App", color: "#2563eb" },
      { kind: "url", url: "https://aurasmartmail.site/#office-sending-history", icon: "📅", label: "Main App — Office Sending History", sub: "aurasmartmail.site · Cap matrix & Message Trace", kw: "main app office history trace", badge: "Main App", color: "#2563eb" },
      { kind: "url", url: "https://aurasmartmail.site/#mta-drops", icon: "📡", label: "Main App — MTA Drops Monitor", sub: "aurasmartmail.site · Campaign drops", kw: "main app drops monitor", badge: "Main App", color: "#2563eb" },
      { kind: "url", url: "https://aurasmartmail.site/#revenue", icon: "💵", label: "Main App — Revenue Report", sub: "aurasmartmail.site · Earnings, clicks & leads", kw: "main app revenue", badge: "Main App", color: "#2563eb" },
      { kind: "url", url: "https://report.aurasmartmail.site/#dashboard", icon: "💎", label: "Global Report — Executive Dashboard", sub: "report.aurasmartmail.site · Revenue, EPC & eCPM", kw: "global report analytics", badge: "Report", color: "#4f46e5" },
      { kind: "url", url: "https://report.aurasmartmail.site/#smart_isp", icon: "📡", label: "Global Report — Smart ISP Report", sub: "report.aurasmartmail.site · ISP breakdown", kw: "global report smart isp", badge: "Report", color: "#4f46e5" },
      { kind: "url", url: "https://report.aurasmartmail.site/#offer_finder", icon: "🎯", label: "Global Report — Offer Finder", sub: "report.aurasmartmail.site · Top offers", kw: "global report offers", badge: "Report", color: "#4f46e5" },
      { kind: "action", act: "theme", icon: "🌓", label: "Toggle Dark / Light Mode", sub: "Synced across Main App, PMTA Pulse & Global Report", kw: "theme dark light mode", badge: "Action", color: "#64748b" },
    ];

    const openPalette = () => {
      const shell = document.getElementById("app-shell");
      if (shell && shell.classList.contains("hidden")) return;
      let bg = document.getElementById("pulse-qj-bg");
      if (bg) { bg.remove(); return; }
      let selIdx = 0;
      let currentHits = pages.slice();
      bg = document.createElement("div");
      bg.id = "pulse-qj-bg";
      bg.className = "pulse-cmd-backdrop";
      bg.innerHTML = `<div class="pulse-cmd-modal">
        <div class="pulse-cmd-head">
          <span>🔍</span>
          <input id="pulse-qj-in" type="text" autocomplete="off" placeholder="Jump to any Pulse, Main App or Global Report page…" />
          <kbd class="pulse-kbd">Esc</kbd>
        </div>
        <div id="pulse-qj-list" class="pulse-cmd-list"></div>
        <div class="pulse-cmd-foot">
          <span>↑ ↓ navigate · ↵ open · Esc close</span>
          <span id="pulse-qj-cnt">${pages.length} matches</span>
        </div>
      </div>`;
      document.body.appendChild(bg);
      const inp = bg.querySelector("#pulse-qj-in");
      const listEl = bg.querySelector("#pulse-qj-list");
      const cntEl = bg.querySelector("#pulse-qj-cnt");
      const close = () => bg.remove();
      bg.onclick = (ev) => { if (ev.target === bg) close(); };

      const runHit = (idx) => {
        const hit = currentHits[idx];
        if (!hit) return;
        close();
        if (hit.kind === "page") this.go(hit.id);
        else if (hit.kind === "url") window.open(hit.url, "_blank", "noopener,noreferrer");
        else if (hit.kind === "action" && hit.act === "theme") {
          const cur = document.documentElement.getAttribute("data-theme") || "dark";
          this.applyTheme(cur === "dark" ? "light" : "dark", true);
        }
      };

      const draw = (scrollSel) => {
        const q = (inp.value || "").trim().toLowerCase();
        const toks = q.split(/\s+/).filter(Boolean);
        currentHits = pages.filter((p) => !toks.length || toks.every((t) => (p.label + " " + p.sub + " " + p.kw + " " + p.badge).toLowerCase().includes(t)));
        selIdx = Math.min(selIdx, Math.max(0, currentHits.length - 1));
        if (cntEl) cntEl.textContent = `${currentHits.length} match${currentHits.length === 1 ? "" : "es"}`;
        if (!currentHits.length) {
          listEl.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px;">No matching pages</div>`;
          return;
        }
        listEl.innerHTML = currentHits.map((p, idx) => `<button type="button" class="pulse-cmd-item${idx === selIdx ? " is-sel" : ""}" data-idx="${idx}">
          <span class="pulse-cmd-ico">${p.icon}</span>
          <span class="pulse-cmd-txt"><strong>${p.label}</strong><small>${p.sub}</small></span>
          <span class="pulse-cmd-badge" style="color:${p.color};border-color:${p.color}33;background:${p.color}16;">${p.badge}</span>
        </button>`).join("");
        listEl.querySelectorAll("button").forEach((b) => {
          b.onclick = () => runHit(Number(b.dataset.idx));
          b.onmouseenter = () => {
            selIdx = Number(b.dataset.idx);
            listEl.querySelectorAll("button").forEach((x, i) => x.classList.toggle("is-sel", i === selIdx));
          };
        });
        if (scrollSel) {
          const el = listEl.querySelector(".is-sel");
          if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
        }
      };

      inp.oninput = () => { selIdx = 0; draw(false); };
      inp.onkeydown = (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); close(); }
        else if (ev.key === "ArrowDown") { ev.preventDefault(); if (currentHits.length) { selIdx = (selIdx + 1) % currentHits.length; draw(true); } }
        else if (ev.key === "ArrowUp") { ev.preventDefault(); if (currentHits.length) { selIdx = (selIdx - 1 + currentHits.length) % currentHits.length; draw(true); } }
        else if (ev.key === "Enter") { ev.preventDefault(); runHit(selIdx); }
      };
      draw(false);
      inp.focus();
    };

    const trig = document.getElementById("pulse-cmd-trigger");
    if (trig) trig.addEventListener("click", openPalette);

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        openPalette();
      }
    });
  },

  async refreshRunner(params = {}) {
    await this.go("runner", { ...params, forceRefresh: true });
    toast("PMTA Test page refreshed!");
  },

  async go(page, params = {}) {
    this.currentPage = page;
    document.getElementById("page-title").textContent = this.titles[page] || "PMTA Pulse";
    document.querySelectorAll("#sidebar-nav .nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.page === page);
    });
    const runnerEl = document.getElementById("runner-page-content");
    const container = document.getElementById("page-content");

    if (page === "runner" && runnerEl) {
      container.classList.add("hidden");
      runnerEl.classList.remove("hidden");

      const needsFreshRender =
        !this.runnerMounted ||
        Boolean(params && params.forceRefresh) ||
        Boolean(params && (params.server_id || params.vmta_id));

      if (!needsFreshRender) {
        if (params && params.mode && typeof PagesCore.switchRunnerMode === "function") {
          PagesCore.switchRunnerMode(params.mode);
        }
        if (typeof PagesCore.resumeRunnerPolling === "function") {
          PagesCore.resumeRunnerPolling();
        }
        return;
      }

      runnerEl.innerHTML = `<div style="padding:32px;text-align:center;color:var(--text-muted);">Loading...</div>`;
      try {
        await PagesCore.renderRunner(runnerEl, params);
        this.runnerMounted = true;
      } catch (err) {
        this.runnerMounted = false;
        runnerEl.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
      }
      return;
    }

    if (runnerEl) runnerEl.classList.add("hidden");
    container.classList.remove("hidden");
    container.innerHTML = `<div style="padding:32px;text-align:center;color:var(--text-muted);">Loading...</div>`;
    try {
      await this.ensurePageScripts(page);
      if (page === "runner") await PagesCore.renderRunner(container, params);
      else if (page === "dashboard") await PagesCore.renderDashboard(container);
      else if (page === "isp_heatmap" && window.PagesIspHeatmap) await window.PagesIspHeatmap.render(container);
      else if (page === "infrastructure") await PagesCore.renderInfrastructure(container);
      else if (page === "office") await PagesOffice.render(container);
      else if (page === "history") await PagesOps.renderHistory(container);
      else if (page === "mailboxes") await PagesOps.renderMailboxesAndSettings(container);
      else if (page === "autopilot") await PagesAutopilot.render(container);
    } catch (err) {
      container.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
    }
  },
};

window.App = App;
document.addEventListener("DOMContentLoaded", () => App.init());
