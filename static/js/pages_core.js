/* Core Pages: PMTA Test Auto (Simple & Complete), Dashboard, Servers & IP Performance */

const DEFAULT_FULL_HEADER = `Date: [mail_date]
From: Support <info@[domain]>
To: <[email]>
Subject: [subject]
Message-ID: <[ua_12]@[domain]>
MIME-Version: 1.0
Content-Type: text/html; charset=UTF-8`;

const DEFAULT_SMTP_HEADER = `Date: [mail_date]
From: [al_9_19] <[custom_domain]>
To: <[email]>
Subject: [subject]
MIME-Version: 1.0
Content-Type: text/html; charset=UTF-8`;

const QUICK_HEADER_TAGS = [
  "[custom_domain]", "[domain]", "[mail_date]", "[email]", "[subject]",
  "[al_9_19]", "[al_19_40]", "[anl_32]", "[un_6]", "[n_9]", "[boundary]",
];
const QUICK_BODY_TAGS = [
  "[url]", "[unsub]", "[open]", "[optout]", "[redirect]",
  "[hl_50]", "[al_19_40]", "[un_6]", "[email]", "[custom_domain]", "[domain]", "[mail_date]",
];

const PagesCore = {
  dashFilters: {},
  runnerPollTimer: null,
  activeRunId: null,
  _resumeRunnerPollFn: null,
  _switchRunnerModeFn: null,
  _loadActiveRunFn: null,
  _runnerRenderGen: 0,

  stopTimers() {
    if (this.runnerPollTimer) {
      clearInterval(this.runnerPollTimer);
      this.runnerPollTimer = null;
    }
  },

  resumeRunnerPolling() {
    if (typeof this._resumeRunnerPollFn === "function") {
      this._resumeRunnerPollFn();
    }
  },

  switchRunnerMode(mode) {
    if (typeof this._switchRunnerModeFn === "function") {
      this._switchRunnerModeFn(mode);
    }
  },

  /* =========================================================================
     1. PMTA TEST AUTO — SIMPLE, FAMILIAR, ALL-IN-ONE TEST PAGE
     ========================================================================= */
  async renderRunner(container, prefill = {}) {
    const renderGen = ++this._runnerRenderGen;
    this.stopTimers();
    const forceRefresh = Boolean(prefill && prefill.forceRefresh);
    const boot = await API.get(forceRefresh ? "/api/runner/bootstrap?refresh=1" : "/api/runner/bootstrap");
    if (renderGen !== this._runnerRenderGen) return;

    const servers = boot.servers || [];
    const mailboxes = (boot.mailboxes || []).filter((m) => m.active);
    const templates = boot.templates || [];
    const sourceHeaders = boot.source_headers || [];
    const settings = boot.settings || {};
    const officeAccounts = boot.office_accounts || [];
    const recentRuns = boot.recent_runs || [];
    let affNetworks = boot.networks || [];
    let affOffers = [];
    let offersLoading = true;
    let storageAccounts = boot.storage_accounts || [];
    const bootstrapOfficeDomains = boot.office_domains || [];
    const bootstrapOfficeUsers = boot.office_users || [];
    let selectedOffer = null;
    let offerAssetsState = { offerId: null, creatives: [], subjects: [], fromNames: [], source: "" };
    let offerAssetsReqSeq = 0;
    let preConvertBodyHtml = null;
    let storageHtmlFiles = [];
    let selectedStorageFile = null;
    const PT_LINK_TYPES = [
      { value: "routing", label: "Routing" },
      { value: "encrypted_routing", label: "Encrypted Routing (Base64)" },
      { value: "hex_routing", label: "Hex Encrypted (Lower)" },
      { value: "hex_upper_routing", label: "Hex Encrypted (Upper)" },
      { value: "base32_routing", label: "Base32 Slug" },
      { value: "base36_routing", label: "Base36 Alphanumeric" },
      { value: "segmented_slug", label: "Hyphenated UUID Slug" },
      { value: "compact_routing", label: "Compact Encrypted (Short)" },
      { value: "attr_based", label: "Attr Based (Base64 Query)" },
      { value: "attr_hex", label: "Attr Based (Hex Query)" },
      { value: "gcs", label: "Google Storage (file links)", storage: true },
      { value: "s3", label: "Amazon S3 (file links)", storage: true },
      { value: "azure", label: "Azure Storage (file links)", storage: true },
      { value: "r2", label: "Cloudflare R2 (file links)", storage: true },
      { value: "digitalocean", label: "DigitalOcean Spaces (file links)", storage: true },
      { value: "hubspot", label: "HubSpot (file links)", storage: true },
      { value: "bitly_shortlink", label: "Bitly ShortLink Routing", comingSoon: true },
      { value: "tinyurl_shortlink", label: "TinyURL ShortLink Routing", comingSoon: true },
    ];
    const PT_ATTR_LT_SET = new Set(["attr_based", "attr_hex"]);
    const PT_COMBO_LINK_TYPES = [
      { value: "routing", label: "Routing" },
      { value: "encrypted_routing", label: "Base64 Enc" },
      { value: "hex_routing", label: "Hex Lower" },
      { value: "hex_upper_routing", label: "Hex Upper" },
      { value: "base32_routing", label: "Base32 Slug" },
      { value: "base36_routing", label: "Base36 Alnum" },
      { value: "segmented_slug", label: "UUID Slug" },
      { value: "compact_routing", label: "Compact Short" },
      { value: "attr_based", label: "Attr Base64" },
      { value: "attr_hex", label: "Attr Hex" },
    ];
    const PT_LT_LABEL_MAP = Object.fromEntries(PT_LINK_TYPES.map((t) => [t.value, t.label]));
    const renderLinkTypeOptionsHtml = (selectedVal = "routing") => PT_LINK_TYPES.map((t) => {
      const hasAcc = !t.storage || storageAccounts.some((a) => String(a.provider || "").toLowerCase() === t.value);
      const disabled = Boolean(t.comingSoon) || (Boolean(t.storage) && !hasAcc);
      const text = disabled ? `${t.label} (Coming Soon)` : t.label;
      return `<option value="${esc(t.value)}" ${disabled ? "disabled" : ""} ${selectedVal === t.value && !disabled ? "selected" : ""}>${esc(text)}</option>`;
    }).join("");

    if (recentRuns.length) {
      this.activeRunId = recentRuns[0].id;
    } else {
      this.activeRunId = null;
    }

    let testMode = prefill.mode || (prefill.scope_type === "office_graph" ? "office_graph" : (prefill.scope_type === "office" ? "office" : "pmta"));
    const _rawPrefillScope = prefill.scope_type && prefill.scope_type !== "office" && prefill.scope_type !== "office_graph" ? prefill.scope_type : "default_route";
    let pmtaSubScope = _rawPrefillScope === "vmta" ? "full" : _rawPrefillScope;
    let ipVersion = "ipv4";
    let bodyMode = "html";
    let sendTab = "custom";
    let uploadedEmails = [];
    let userEditedHeader = false;
    let abMode = false;
    let loadedSpecificVmtas = [];
    let allPmtaVmtas = [];
    let pausedRoutesInfo = { count: 0, accounts: [] };
    let pmtaVmtasLoaded = false;
    let pvSelectedIds = new Set();
    let pvServerFilter = prefill.server_id ? Number(prefill.server_id) : 0;
    let pvOfficeFilter = "all";
    let pvRouteModeFilter = "all";
    let officeOutboundRadarMap = {};
    let officeOutboundRadarLoaded = false;
    API.get("/api/office-outbound-radar").then((r) => {
      if (r && Array.isArray(r.accounts)) {
        const m = {};
        r.accounts.forEach((a) => { m[String(a.account_name || "").toLowerCase()] = a; });
        officeOutboundRadarMap = m;
        officeOutboundRadarLoaded = true;
        if (typeof renderPmtaVmtaPicker === "function") {
          try { renderPmtaVmtaPicker(); } catch (_) {}
        }
      }
    }).catch(() => {});
    const getRouteModeTag = (v) => (v && (v.route_ssl === true || String(v.route_mode || "").toLowerCase() === "ssl" || String(v.vmta_name || "").toLowerCase().includes("_route_ssl_"))) ? "ssl" : "ip";
    let pvSearchQuery = "";
    let pvHealthyOnly = false;
    let officeHealthyMap = {};
    let officeHealthySet = new Set();
    let officeDomainAccountMap = {};
    let officeHealthyPerAcct = {};
    let officeHealthyLoaded = false;
    let officeHealthyOnly = false;

    const isOfficeAny = (m) => m === "office" || m === "office_graph";
    const firstHeader = isOfficeAny(testMode) ? DEFAULT_SMTP_HEADER : DEFAULT_FULL_HEADER;
    const runnerLayout = settings.runner_layout === "send_style" ? "send_style" : "classic";
    const isSendLayout = runnerLayout === "send_style";
    try { localStorage.setItem("pmta_runner_layout", runnerLayout); } catch {}
    const spSelectedServerIds = new Set(
      prefill.server_id
        ? [Number(prefill.server_id)]
        : servers.map((s) => Number(s.id)).filter(Boolean)
    );
    const spAvailHl = new Set();
    const spSelHl = new Set();

    container.innerHTML = isSendLayout ? `
      <div class="sp-runner-shell" id="sp-runner-shell">
        <!-- TOP BAR: MODE SWITCHER + SCALE + LAYOUT LINK + REFRESH -->
        <div class="sp-runner-topbar">
          <div class="sp-runner-topbar-row">
            <div class="sp-runner-title-wrap">
              <span class="sp-runner-title">PMTA PULSE &middot; SEND PAGE LAYOUT</span>
              <div class="mode-switch" role="tablist">
                <button type="button" class="mode-pill ${testMode === "pmta" ? "active" : ""}" id="mode-pmta">PowerMTA Servers / IPs</button>
                <button type="button" class="mode-pill ${testMode === "office" ? "active" : ""}" id="mode-office">Office 365 Account SMTP</button>
                <button type="button" class="mode-pill ${testMode === "office_graph" ? "active" : ""}" id="mode-office-graph">Office 365 Graph API</button>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <div class="sp-scale-ctrl" title="Zoom Send-Page layout density">
                <button type="button" class="sp-scale-btn" id="sp-scale-down">A&minus;</button>
                <span class="sp-scale-lbl" id="sp-scale-lbl">100%</span>
                <button type="button" class="sp-scale-btn" id="sp-scale-up">A+</button>
              </div>
              <button type="button" class="btn btn-ghost btn-sm pt-open-layout-settings" title="Switch back to Classic PMTA Pulse layout in Settings" style="white-space:nowrap;">&#127912; Layout: Send Page</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-refresh-page-btn" title="Refresh the test page (reloads servers, offers, mailboxes & resets fields)." style="white-space:nowrap;font-weight:600;">&#8635; Refresh Page</button>
            </div>
          </div>
          <div class="mode-hint" id="mode-hint" style="margin:0;">
            ${testMode === "office_graph"
              ? "Sends directly via Microsoft Graph API (Mail.Send MIME) with auto IMAP Inbox/Spam + SCL detection and 1-click push to Main App."
              : (testMode === "office"
                ? "Uses the exact mailflow-jm Office 365 SMTP pattern ([custom_domain] From rewriting, Return-Path control, and auto IMAP Inbox/Spam + SCL detection)."
                : "Main App Send Page layout: pick Servers & VMTAs, Offer & Creative, Headers & Body, then view Live Test Results in the footer.")}
          </div>
        </div>

        <!-- ROW 1: TOP GRID — SERVERS / VMTAS (OR OFFICE DECK) + OFFER / CAMPAIGN TRACKING -->
        <div class="sp-card">
          <div id="sp-row1-wrap" class="sp-row1-wrap ${testMode === "pmta" ? "is-pmta" : "is-office"}">

            <!-- MODE A: MAIN APP SEND PAGE 5-TRACK PMTA SERVERS & VMTA PICKER -->
            <div id="pt-targets-pmta" class="sp-targets-pmta ${testMode === "pmta" ? "" : "hidden"}">
              <div class="sp-pmta-5track">
                <!-- Track 1: Servers -->
                <div class="sp-listbox">
                  <div class="sp-listbox-hd">
                    <div class="sp-listbox-hd-row">
                      <span class="sp-listbox-title">Servers (<span id="sp-srv-count">${servers.length}</span>)</span>
                      <div class="sp-listbox-tools">
                        <button type="button" class="sp-tool-btn" id="sp-srv-all" title="Select all servers">All</button>
                        <button type="button" class="sp-tool-btn" id="sp-srv-clear" title="Deselect all servers">0</button>
                      </div>
                    </div>
                  </div>
                  <div id="sp-srv-list" class="sp-msel-list">
                    <div style="color:var(--text-muted);font-size:11.5px;padding:8px;">Loading servers...</div>
                  </div>
                </div>

                <!-- Track 2: Available VMTAs -->
                <div class="sp-listbox">
                  <div class="sp-listbox-hd">
                    <div class="sp-listbox-hd-row">
                      <span class="sp-listbox-title">Available VMTAs (<span id="sp-avail-count">0</span>)</span>
                      <button type="button" class="sp-tool-btn active" id="sp-move-add-top" title="Add highlighted VMTAs to Selected">&#9654;</button>
                    </div>
                    <div class="sp-listbox-tools">
                      <button type="button" class="sp-tool-btn pt-ipver ${ipVersion === "ipv4" ? "active" : ""}" data-ipv="ipv4">IPv4</button>
                      <button type="button" class="sp-tool-btn pt-ipver ${ipVersion === "ipv6" ? "active" : ""}" data-ipv="ipv6">IPv6</button>
                      <button type="button" class="sp-tool-btn pt-ipver ${ipVersion === "both" ? "active" : ""}" data-ipv="both">Both</button>
                      <button type="button" class="sp-tool-btn" id="sp-avail-hl-all" title="Highlight all available">All</button>
                      <button type="button" class="sp-tool-btn" id="sp-avail-hl-none" title="Clear highlight">None</button>
                    </div>
                  </div>
                  <div id="pv-office-route-bar" style="display:none;flex-wrap:wrap;gap:4px;padding:5px 7px;border-bottom:1px solid var(--border);background:var(--bg-input);max-height:74px;overflow-y:auto;align-items:center;"></div>
                  <div id="sp-avail-list" class="sp-msel-list">
                    <div style="color:var(--text-muted);font-size:11.5px;padding:8px;">Loading VMTAs...</div>
                  </div>
                </div>

                <!-- Track 3: Transfer Arrows -->
                <div class="sp-xfer-col" aria-label="Move VMTAs">
                  <button type="button" class="sp-xfer-btn" id="sp-move-add" title="Add highlighted Available VMTAs to Selected">&#9654;</button>
                  <button type="button" class="sp-xfer-btn" id="sp-move-rem" title="Remove highlighted Selected VMTAs">&#9664;</button>
                </div>

                <!-- Track 4: Selected VMTAs -->
                <div class="sp-listbox">
                  <div class="sp-listbox-hd">
                    <div class="sp-listbox-hd-row">
                      <span class="sp-listbox-title">Selected VMTAs (<span id="sp-sel-count">0</span>)</span>
                      <button type="button" class="sp-tool-btn" id="sp-move-rem-top" title="Remove highlighted from Selected">&#9664;</button>
                    </div>
                    <div class="sp-listbox-tools">
                      <button type="button" class="sp-tool-btn healthy" id="pv-select-healthy" title="Select Microsoft-Healthy Office Route domains">Healthy</button>
                      <button type="button" class="sp-tool-btn" id="pv-select-all" title="Select all visible VMTAs">All</button>
                      <button type="button" class="sp-tool-btn" id="pv-select-none" title="Clear all selected VMTAs">Clear</button>
                      <button type="button" class="sp-tool-btn" id="sp-copy-doms" title="Copy selected domains">Dom</button>
                      <button type="button" class="sp-tool-btn" id="sp-copy-ips" title="Copy selected IPs">IP</button>
                      <button type="button" class="sp-tool-btn" id="pv-reload-vmtas" title="Reload VMTAs">&#8635;</button>
                    </div>
                  </div>
                  <div id="sp-sel-list" class="sp-msel-list">
                    <div style="color:var(--text-muted);font-size:11.5px;padding:8px;">Loading VMTAs...</div>
                  </div>
                  <div class="sp-msel-foot">
                    <select id="sp-vmta-scope-sel" style="flex:1;padding:4px 6px;font-size:11.5px;" title="VMTA scope">
                      <option value="default_route" ${pmtaSubScope === "default_route" ? "selected" : ""}>Default VMTAs</option>
                      <option value="route" ${pmtaSubScope === "route" ? "selected" : ""}>Domain Routes</option>
                      <option value="full" ${pmtaSubScope === "full" ? "selected" : ""}>Default + Routes</option>
                    </select>
                    <div id="pv-healthy-bar" class="${pmtaSubScope === "default_route" ? "hidden" : ""}" style="display:inline-flex;align-items:center;gap:4px;">
                      <button type="button" id="pv-healthy-toggle" class="pv-toggle-btn" role="switch" aria-checked="false" title="Show ONLY Microsoft-Healthy Office Route domains" style="padding:3px 7px;font-size:10.5px;">
                        <span class="pv-toggle-track"><span class="pv-toggle-knob"></span></span>
                        <span>Healthy</span>
                        <span id="pv-healthy-stat" class="pv-toggle-stat">&hellip;</span>
                      </button>
                      <button type="button" class="sp-tool-btn" id="pv-healthy-refresh" title="Refresh live M365 health">&#8635;</button>
                    </div>
                  </div>
                </div>

                <!-- Track 5: Filter Select -->
                <div class="sp-listbox sp-filter-col">
                  <div class="sp-listbox-hd">
                    <div class="sp-listbox-hd-row">
                      <span class="sp-listbox-title">Filter Select</span>
                      <button type="button" class="sp-tool-btn" id="sp-filter-clear" title="Clear filter text">&times;</button>
                    </div>
                  </div>
                  <div class="sp-filter-body">
                    <textarea id="sp-filter-query" class="mono" placeholder="Paste IP, server, or domain (one per line)..." spellcheck="false"></textarea>
                    <div class="sp-filter-foot">
                      <select id="sp-filter-type" style="flex:1;padding:4px 6px;font-size:11px;">
                        <option value="contains">Contains</option>
                        <option value="exact">Exact</option>
                        <option value="exclude">Exclude</option>
                      </select>
                      <button type="button" class="btn btn-primary btn-sm" id="sp-filter-apply" style="padding:4px 9px;font-size:11px;">Apply</button>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Compact PMTA selection & health summary strip -->
              <div id="pt-health-summary"></div>
              <div class="sp-pmta-summary-row">
                <div id="pv-summary-text" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="color:var(--text-muted);">Loading selection...</span>
                </div>
                <input type="text" id="pv-search" placeholder="Quick search VMTAs..." style="width:210px;padding:4px 8px;font-size:11.5px;" />
              </div>
              <div id="pv-server-chips" class="hidden"></div>
              <div id="pv-groups" class="hidden"></div>
            </div>

            <!-- MODE B & C: OFFICE 365 MULTI-ACCOUNT TARGETS (Compact Send-Page Card) -->
            <div id="pt-targets-office" class="sp-targets-office ${isOfficeAny(testMode) ? "" : "hidden"}" style="min-width:0;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="font-size:13px;font-weight:700;" id="pt-o365-step-title">${testMode === "office_graph" ? "Office 365 Graph API — Multi-Account Targets" : "Office 365 SMTP — Multi-Account Targets"}</span>
                  <span id="pt-o365-mode-badge" class="badge ${testMode === "office_graph" ? "badge-green" : "badge-blue"}" style="font-size:10.5px;">${testMode === "office_graph" ? "via PMTA Graph Proxy" : "via PMTA Office SMTP"}</span>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-success btn-sm" id="pt-o365-open-create">+ Create Users</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-open-delete" style="color:var(--danger);border-color:rgba(239,68,68,0.4);">Delete / Clean Up</button>
                </div>
              </div>
              <div id="pt-o365-step-sub" class="hidden"></div>

              <div class="o365-deck-wrap">
                <div class="o365-deck">
                  <div class="o365-deck-left">
                    <div class="o365-sec">
                      <div class="o365-sec-head">
                        <div class="o365-sec-title">
                          <span class="o365-sec-label">1. Office Accounts</span>
                          <span class="o365-sec-stat" id="pt-o365-acc-stat">Loading...</span>
                        </div>
                        <div class="o365-links">
                          <button type="button" class="o365-link-btn" id="pt-o365-acc-ready">With Users</button>
                          <span>&middot;</span>
                          <button type="button" class="o365-link-btn" id="pt-o365-acc-all">All</button>
                          <span>&middot;</span>
                          <button type="button" class="o365-link-btn muted" id="pt-o365-acc-clear">Clear</button>
                        </div>
                      </div>
                      <div class="o365-pills" id="pt-o365-acc-pills">
                        <span style="font-size:12px;color:var(--text-muted);">Loading Office accounts...</span>
                      </div>
                    </div>

                    <div class="o365-sec" id="pt-o365-srv-wrap">
                      <div class="o365-sec-head">
                        <div class="o365-sec-title">
                          <span class="o365-sec-label">2. PowerMTA Servers</span>
                          <span id="pt-o365-srv-stat" style="font-size:11.5px;color:var(--text-muted);"></span>
                        </div>
                        <div class="o365-links">
                          <button type="button" class="o365-link-btn" id="pt-o365-srv-ready">With Users</button>
                          <span>&middot;</span>
                          <button type="button" class="o365-link-btn" id="pt-o365-srv-all">All</button>
                          <span>&middot;</span>
                          <button type="button" class="o365-link-btn muted" id="pt-o365-srv-clear">Clear</button>
                        </div>
                      </div>
                      <div class="o365-pills" id="pt-o365-srv-pills"></div>
                    </div>

                    <div class="o365-sec">
                      <div class="o365-sec-head">
                        <div class="o365-sec-title">
                          <span class="o365-sec-label">3. Paste Domains</span>
                          <span id="pt-o365-dom-count" style="font-size:11.5px;color:var(--text-muted);">Auto-detects owning account(s)</span>
                        </div>
                        <div class="o365-links">
                          <button type="button" class="o365-link-btn muted" id="pt-o365-check-dns">Check DNS</button>
                        </div>
                      </div>
                      <div class="o365-paste-row">
                        <textarea id="pt-o365-dom-paste" class="mono" rows="2" style="flex:1;min-width:0;min-height:48px;font-size:11.5px;" placeholder="Paste domains from ANY account — Match auto-enables owning account(s), server(s) &amp; users..."></textarea>
                        <div class="o365-paste-btns">
                          <button type="button" class="btn btn-primary btn-sm" id="pt-o365-dom-apply-paste">Match</button>
                          <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-dom-clear-paste">Clear</button>
                        </div>
                      </div>
                      <div id="pt-o365-paste-status" style="font-size:11.5px;color:var(--info);"></div>
                    </div>
                  </div>

                  <div class="o365-deck-right">
                    <div class="o365-sec-head">
                      <div class="o365-sec-title">
                        <span class="o365-sec-label">Selected Users</span>
                        <span id="pt-o365-users-count" class="badge badge-green" style="font-size:11px;padding:1px 8px;">0 / 0</span>
                      </div>
                      <div class="o365-links">
                        <button type="button" class="o365-link-btn" id="pt-o365-u-healthy" style="color:var(--success);font-weight:700;">Healthy</button>
                        <span>&middot;</span>
                        <button type="button" class="o365-link-btn" id="pt-o365-u-1pd">1 / Domain</button>
                        <span>&middot;</span>
                        <button type="button" class="o365-link-btn" id="pt-o365-u-all">All</button>
                        <span>&middot;</span>
                        <button type="button" class="o365-link-btn muted" id="pt-o365-u-none">None</button>
                      </div>
                    </div>
                    <div class="o365-healthy-bar">
                      <button type="button" id="pt-o365-healthy-toggle" class="pv-toggle-btn" role="switch" aria-checked="false" style="padding:4px 9px;font-size:11.5px;">
                        <span class="pv-toggle-track"><span class="pv-toggle-knob"></span></span>
                        <span>Healthy Only</span>
                        <span id="pt-o365-healthy-stat" class="pv-toggle-stat">&hellip;</span>
                      </button>
                      <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-healthy-refresh" style="padding:4px 7px;font-size:11.5px;">&#8635;</button>
                      <input type="text" id="pt-o365-u-search" placeholder="Search user, domain, server..." style="padding:5px 8px;font-size:11.5px;" />
                    </div>
                    <div class="o365-u-list" id="pt-o365-users-box">
                      <div style="color:var(--text-muted);font-size:12px;padding:10px;">Loading Office users...</div>
                    </div>
                  </div>
                </div>
                <div class="o365-launch-strip" id="pt-o365-launch-strip">
                  <span style="color:var(--text-muted);">Loading multi-account summary...</span>
                </div>
              </div>
            </div>

            <!-- TRACK 6 (RIGHT): AFFILIATE NETWORK, OFFER, CREATIVE, LINK TYPE & COMBO -->
            <div class="sp-campaign-panel">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <span style="font-size:12px;font-weight:700;">Offer &amp; Link Tracking</span>
                <button type="button" class="sp-tool-btn" id="pt-refresh-offers" title="Refresh Affiliate Networks & Offers from main app">&#8635; Sync Offers</button>
              </div>

              <div class="sp-camp-grid">
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-aff-net" style="font-size:11.5px;">Affiliate Network</label>
                  <select id="pt-aff-net">
                    <option value="">All Networks (${affNetworks.length})</option>
                    ${affNetworks.map((n) => `<option value="${n.id}">${esc(n.name)}${n.offer_count ? ` (${n.offer_count})` : ""}</option>`).join("")}
                  </select>
                </div>

                <div class="form-group" style="margin-bottom:0;">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:4px;">
                    <label for="pt-link-type" style="font-size:11.5px;margin:0;">Link Type</label>
                    <div style="display:inline-flex;align-items:center;gap:3px;">
                      <button type="button" class="hsm-trigger-pill" id="pt-lt-combo-toggle" style="font-size:10px;padding:1px 7px;">&#9889; Combo</button>
                      <button type="button" class="hsm-trigger-pill hidden" id="pt-lt-combo-clear-quick" style="font-size:10px;padding:1px 5px;color:var(--danger);border-color:rgba(239,68,68,0.45);">&times;</button>
                    </div>
                  </div>
                  <select id="pt-link-type">
                    ${renderLinkTypeOptionsHtml("routing")}
                  </select>
                </div>

                <div class="form-group sp-camp-full" style="margin-bottom:0;position:relative;" id="pt-offer-combo">
                  <label style="font-size:11.5px;">Offer <span id="pt-offer-cnt" style="font-weight:400;color:var(--text-muted);">${offersLoading ? "(loading&hellip;)" : `(${affOffers.length})`}</span></label>
                  <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" id="pt-offer-trigger" aria-expanded="false" style="flex:1;display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:34px;padding:5px 9px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);color:var(--text);font-size:12.5px;text-align:left;cursor:pointer;overflow:hidden;">
                      <span id="pt-offer-display" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-muted);">-- Optional: Select Offer --</span>
                      <span style="flex-shrink:0;opacity:0.65;font-size:11px;">&#9662;</span>
                    </button>
                    <button type="button" id="pt-offer-clear" class="btn btn-ghost btn-sm hidden" title="Clear selected offer" style="padding:4px 8px;height:34px;">&times;</button>
                  </div>
                  <div id="pt-offer-panel" class="hidden" style="position:absolute;left:0;right:0;top:100%;margin-top:4px;z-index:80;background:var(--bg-card);border:1px solid var(--border);border-radius:10px;box-shadow:0 12px 28px rgba(0,0,0,0.22);padding:8px;">
                    <input type="search" id="pt-offer-search" placeholder="Type offer ID or name..." autocomplete="off" style="width:100%;margin-bottom:6px;padding:6px 9px;font-size:12px;">
                    <div id="pt-offer-list" style="max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;"></div>
                  </div>
                </div>

                <div class="form-group sp-camp-full" style="margin-bottom:0;">
                  <label for="pt-offer-creative" style="font-size:11.5px;">Offer Creative</label>
                  <select id="pt-offer-creative" disabled>
                    <option value="">Select an Offer Creative ...</option>
                  </select>
                </div>
              </div>

              <div id="pt-offer-assets-row" class="pt-oa-box hidden" style="margin:0;padding:8px 10px;">
                <div class="pt-oa-head" style="margin:0;">
                  <div class="pt-oa-title" style="font-size:11.5px;">
                    <span id="pt-offer-assets-badge" class="badge badge-gray" style="font-size:10px;">Select an offer</span>
                    <span id="pt-creative-detect-pill" class="pt-detect-pill hidden"></span>
                  </div>
                  <div class="pt-oa-actions">
                    <button type="button" class="pt-conv-pill" id="pt-oa-convert-btn" style="font-size:11px;padding:3px 8px;">&#9889; Convert Links &amp; Images</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-offer-assets-refresh" style="padding:2px 6px;font-size:11px;">&#8635;</button>
                  </div>
                </div>
              </div>

              <div id="pt-lt-combo-panel" class="hidden" style="padding:8px 10px;border:1px solid rgba(99,102,241,0.42);border-radius:8px;background:rgba(99,102,241,0.06);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                  <span style="font-size:11.5px;font-weight:700;">&#9889; Link Combo <span id="pt-lt-combo-badge" class="badge badge-gray" style="font-size:10px;">Single</span></span>
                  <div style="display:flex;gap:4px;">
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-lt-sel-enc" style="padding:1px 6px;font-size:10.5px;">Enc (9)</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-lt-sel-all" style="padding:1px 6px;font-size:10.5px;">All 10</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-lt-sel-clear" style="padding:1px 6px;font-size:10.5px;">Clear</button>
                  </div>
                </div>
                <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
                  ${PT_COMBO_LINK_TYPES.map((lt) => `
                    <label class="badge badge-gray pt-lt-chip" style="cursor:pointer;gap:4px;padding:3px 7px;font-size:10.5px;">
                      <input type="checkbox" class="pt-lt-cb" value="${esc(lt.value)}" style="width:auto;margin:0;"> ${esc(lt.label)}
                    </label>
                  `).join("")}
                </div>
                <label class="checkbox-row" style="font-size:11px;font-weight:600;">
                  <input type="checkbox" id="pt-lt-combo" checked> Combination matrix
                </label>
              </div>

              <div id="pt-storage-file-wrap" class="hidden" style="padding:7px 9px;border:1px solid var(--border);border-radius:8px;background:var(--bg-card);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
                  <label for="pt-storage-file" style="font-size:11.5px;font-weight:600;margin:0;">Storage HTML <span id="pt-storage-status" style="font-weight:400;color:var(--text-muted);font-size:11px;"></span></label>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-storage-reload" style="padding:2px 6px;font-size:10.5px;">&#8635;</button>
                </div>
                <select id="pt-storage-file"></select>
              </div>
            </div>

          </div>
        </div>

        <!-- ROW 2: FROM NAME & SUBJECT META BAR (Mirrors Main App Send Page Row 2) -->
        <div class="sp-card">
          <div class="sp-row2-meta">
            <div class="sp-meta-col">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                <label for="sp-from-name-input" style="font-size:12px;font-weight:700;margin:0;">From Name <span style="font-weight:400;color:var(--text-muted);">(synced with Header From:)</span></label>
                <button type="button" class="etm-trigger-pill" id="pt-from-email-tools" title="Edit From display name with Email Tools">&#10024; FromName</button>
              </div>
              <div class="sp-meta-inputs">
                <input type="text" id="sp-from-name-input" placeholder="e.g. Support or [al_9_19]" value="" />
                <select id="pt-offer-from-name" disabled title="Quick-pick Offer From Name">
                  <option value="">Offer From Name ...</option>
                </select>
              </div>
            </div>

            <div class="sp-meta-col">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                <div style="display:inline-flex;align-items:center;gap:6px;">
                  <label for="pt-subject" style="font-size:12px;font-weight:700;margin:0;">Subject</label>
                  <button type="button" class="etm-trigger-pill" id="pt-subj-email-tools" title="Open Email Tools for Subject">&#10024; Studio</button>
                </div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11.5px;">
                  <label class="checkbox-row"><input type="checkbox" id="pt-add-srv"> +Server</label>
                  <label class="checkbox-row"><input type="checkbox" id="pt-add-action"> +ActionId</label>
                  <label class="checkbox-row"><input type="checkbox" id="pt-add-ip"> +IP</label>
                </div>
              </div>
              <div class="sp-meta-inputs">
                <input type="text" id="pt-subject" value="[al_19_40]" placeholder="e.g. [al_19_40] or custom subject">
                <select id="pt-offer-subject" disabled title="Quick-pick Offer Subject">
                  <option value="">Offer Subject ...</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        <!-- ROW 3: HEADERS (LEFT) | EMAIL BODY + FULL BODY STUDIO (RIGHT) -->
        <div class="sp-card">
          <div class="sp-row3-hdr-body">
            <!-- Left: Headers -->
            <div class="sp-col-panel sp-col-panel-left">
              <div class="sp-hdr-mini-grid">
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-header-select" style="font-size:11px;">Header Preset</label>
                  <select id="pt-header-select">
                    <option value="default">Default Clean Header</option>
                    ${templates.map((t) => `<option value="tpl:${t.id}">${esc(t.name)}</option>`).join("")}
                    ${sourceHeaders.map((h) => `<option value="src:${h.id}">[mailflow] ${esc(h.name)}</option>`).join("")}
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-transfer-enc" style="font-size:11px;">Transf Enc</label>
                  <select id="pt-transfer-enc">
                    <option value="7bit" selected>7bit</option>
                    <option value="8bit">8bit</option>
                    <option value="quoted-printable">QP</option>
                    <option value="base64">Base64</option>
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-return-path" style="font-size:11px;">Return Path</label>
                  <input type="text" id="pt-return-path" placeholder="Blank = null <>">
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-received" style="font-size:11px;">Received</label>
                  <input type="text" id="pt-received" placeholder="Optional">
                </div>
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                <div style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span style="font-size:12px;font-weight:700;">Header Format</span>
                  <button type="button" class="hsm-trigger-pill" id="pt-hdr-studio-btn">&#10024; Studio</button>
                  <button type="button" class="hsm-split-pill" id="pt-split-hdr-body-btn">&#9986; Split</button>
                </div>
                <div style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-save-header">Save</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-preview-header">Preview</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-ab-toggle">A/B Split</button>
                </div>
              </div>

              <div class="tag-bar" style="margin:0;">
                <span class="tag-bar-label">Tags:</span>
                ${QUICK_HEADER_TAGS.map((t) => `<button type="button" class="tag-chip pt-hdr-tag" data-tag="${esc(t)}">${esc(t)}</button>`).join("")}
              </div>

              <textarea id="pt-header-format" class="mono" rows="11" style="line-height:1.48;min-height:225px;flex:1;">${esc(firstHeader)}</textarea>
              <div id="pt-header-lint"></div>

              <div id="pt-ab-panel" class="hidden" style="border:1px solid var(--accent);border-radius:10px;padding:10px 12px;background:rgba(59,130,246,0.06);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                  <div>
                    <b style="font-size:12px;">Header A/B/C Split Test</b>
                    <span id="pt-ab-count" class="badge badge-purple" style="margin-left:6px;">0 selected</span>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-ab-close">Disable A/B</button>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;" id="pt-ab-choices">
                  <label class="badge badge-blue" style="cursor:pointer;gap:5px;padding:4px 8px;">
                    <input type="checkbox" class="pt-ab-cb" value="__current__" checked style="width:auto;"> Current Editor Header
                  </label>
                  <label class="badge badge-green" style="cursor:pointer;gap:5px;padding:4px 8px;">
                    <input type="checkbox" class="pt-ab-cb" value="__clean_noxmailer__" checked style="width:auto;"> Clean (No X-Mailer)
                  </label>
                  ${templates.map((t) => `
                    <label class="badge badge-gray" style="cursor:pointer;gap:5px;padding:4px 8px;">
                      <input type="checkbox" class="pt-ab-cb" value="tpl:${t.id}" style="width:auto;"> ${esc(t.name)}
                    </label>
                  `).join("")}
                  ${sourceHeaders.map((h) => `
                    <label class="badge badge-gray" style="cursor:pointer;gap:5px;padding:4px 8px;">
                      <input type="checkbox" class="pt-ab-cb" value="src:${h.id}" style="width:auto;"> [mailflow] ${esc(h.name)}
                    </label>
                  `).join("")}
                </div>
              </div>
            </div>

            <!-- Right: Email Body + Full Body Studio -->
            <div class="sp-col-panel">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="font-size:12px;font-weight:700;">Email Body &amp; Body Studio</span>
                <div class="seg-group">
                  <button type="button" class="btn btn-ghost btn-sm pt-bmode" data-mode="text">Text</button>
                  <button type="button" class="btn btn-primary btn-sm pt-bmode" data-mode="html">Html</button>
                  <button type="button" class="btn btn-ghost btn-sm pt-bmode" data-mode="multipart">Multipart</button>
                </div>
              </div>

              <div class="pt-bs-toolbar pt-bs2-bar-wrap" style="margin:0;">
                <div class="pt-bs2-bar">
                  <button type="button" class="pt-bs2-btn primary" id="pt-body-open-studio" title="Open Unified Body Studio v2 (Inliner, Hex, Img Strip, AI Vision, Translate, Presets &amp; Find/Replace)">&#10024; Body Studio</button>
                  <div class="pt-bs2-dd">
                    <button type="button" class="pt-bs2-btn" id="pt-body-preset-btn" title="1-Click Saved Pipeline Presets">&#128640; Presets &#9662;</button>
                    <div class="pt-bs2-menu" id="pt-body-preset-menu"></div>
                  </div>
                  <button type="button" class="pt-bs2-btn" id="pt-body-preview" title="Preview body in browser (Desktop / Mobile)">&#128065; Preview</button>
                  <button type="button" class="etm-trigger-pill" id="pt-body-email-tools" title="Open Email Tools (Subject Converter, Tag Injector, Homoglyph Mixer &amp; AI Rephrase)">&#10024; Email Tools</button>
                  <button type="button" class="pt-conv-pill" id="pt-convert-creative-btn" title="1-click: replace affiliate click &amp; unsub links with https://[redirect]/[url] &amp; https://[redirect]/[unsub], and upload &amp; sync all creative images to your server">&#9889; Convert Links &amp; Images</button>
                  <button type="button" class="pt-conv-undo hidden" id="pt-convert-creative-undo" title="Restore body HTML before last conversion">&#8617; Undo</button>
                  <button type="button" class="pt-bs2-btn ai-btn" id="pt-body-ai-audit" title="AI Agent Copilot — Audit &amp; optimize Subject, From, Headers &amp; Body">&#129302; AI Audit</button>
                  <div class="pt-bs2-dd">
                    <button type="button" class="pt-bs2-btn" id="pt-body-more-btn" title="All Body Tools (Template, Source, Links, HTML→Img &amp; direct studio tabs)">&#8943; Tools &#9662;</button>
                    <div class="pt-bs2-menu pt-bs2-menu-right" id="pt-body-more-menu">
                      <div class="pt-bs2-menu-hdr">Creative &amp; Links</div>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-tracking-tpl">&#127912; Load Tracking Template</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-source">&#128196; View HTML Source</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-links">&#128279; Generate Tracking Links</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-html2img">&#128248; HTML &rarr; Hosted Image</button>
                      <div class="pt-bs2-menu-hdr">Direct Studio Tabs</div>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-css-inliner">&#129513; CSS Inliner</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-hex-encoder">&#128272; Hex Encoder</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-img-remover">&#128683; Image Remover</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-img2html">&#128444; AI Image &rarr; HTML</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-translate">&#127760; AI Translate</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-pipeline">&#128640; Full Pipeline + Linter</button>
                    </div>
                  </div>
                  <button type="button" class="pt-bs2-lint" id="pt-body-lint-pill" title="Click to open Body Studio Linter &amp; 1-click auto-fixer">Ready</button>
                </div>
              </div>

              <div class="tag-bar" style="margin:0;">
                <span class="tag-bar-label">Tags:</span>
                ${QUICK_BODY_TAGS.map((t) => `<button type="button" class="tag-chip pt-body-tag" data-tag="${esc(t)}">${esc(t)}</button>`).join("")}
              </div>
              <div id="pt-convert-summary" class="pt-conv-banner hidden"></div>
              <textarea id="pt-body" class="mono" rows="12" style="min-height:245px;line-height:1.48;flex:1;">&lt;a href="https://cloudflare.com"&gt; [hl_50] &lt;/a&gt;</textarea>
            </div>
          </div>
        </div>

        <!-- ROW 4: TEST RECIPIENTS & IMAP SEEDS (LEFT) | REDIRECT DOMAINS (RIGHT) -->
        <div class="sp-card">
          <div class="sp-row4-seeds-redir">
            <!-- Left: IMAP Seed Mailboxes & Recipients -->
            <div class="sp-col-panel sp-col-panel-left">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="font-size:12px;font-weight:700;">Test Recipients &amp; IMAP Seeds</span>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <div class="seg-group">
                    <button type="button" class="btn btn-primary btn-sm" id="pt-send-tab-custom">Custom</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-send-tab-upload">Upload</button>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-manage-imap">+ Manage Seeds</button>
                  <label class="checkbox-row" style="font-size:11.5px;"><input type="checkbox" id="pt-send-all" checked> Send all at once</label>
                </div>
              </div>

              ${mailboxes.length ? `
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-seeds-all" style="padding:2px 7px;font-size:11px;">All</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-seeds-none" style="padding:2px 7px;font-size:11px;">None</button>
                  ${mailboxes.map((m) => `
                    <label class="seed-chip">
                      <input type="checkbox" class="pt-saved-mb" value="${m.id}"> <span>${esc(m.email)}</span>${m.protocol !== "none" ? `<button type="button" class="pt-seed-open-mb" onclick="event.preventDefault();event.stopPropagation();openPulseMailboxViewer(${m.id})" title="Open live IMAP mailbox for ${esc(m.email)}">📬</button><button type="button" class="pt-seed-open-mb pt-seed-open-split" data-mb-id="${m.id}" data-mb-email="${esc(m.email)}" onclick="event.preventDefault();event.stopPropagation();openPulseSplitMonitor(Number(this.dataset.mbId),{email:this.dataset.mbEmail})" title="Open Split View: PowerMTA Monitor + ${esc(m.email)}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" style="vertical-align:-1px;"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/></svg></button>` : ""}
                    </label>
                  `).join("")}
                </div>` : `<div class="alert alert-info" style="margin:0;font-size:12px;">Add IMAP seed mailboxes in <b>Mailboxes &amp; Settings</b> for auto Inbox/Spam + SCL checks.</div>`}

              <div id="pt-send-custom-wrap">
                <textarea id="pt-send-to" rows="2" placeholder="Optional extra seed emails (one per line, or separated by ; or ,)"></textarea>
              </div>
              <div id="pt-send-upload-wrap" class="hidden">
                <input type="file" id="pt-send-file" accept=".txt,.csv">
                <div id="pt-send-file-info" class="field-hint">Upload a .txt or .csv file containing owned test mailboxes.</div>
              </div>
            </div>

            <!-- Middle: Placeholders [placeholder1], [placeholder2], ... -->
            <div class="sp-col-panel sp-col-panel-mid" id="pt-ph-panel">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                <label for="pt-ph-textarea" style="font-size:12px;font-weight:700;margin:0;">
                  Placeholders <code id="pt-ph-active-tag" style="font-weight:600;">[placeholder1]</code>
                  <span id="pt-ph-badge" style="font-weight:400;color:var(--info);margin-left:4px;font-size:11.5px;">0 lines</span>
                </label>
                <div style="display:flex;align-items:center;gap:4px;">
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-ph-add" style="padding:2px 7px;font-size:11px;" title="Add another placeholder tab ([placeholder2], [placeholder3]...)">+ Add</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-ph-remove" style="padding:2px 7px;font-size:11px;" title="Remove active placeholder tab" disabled>&minus;</button>
                </div>
              </div>
              <div class="pt-ph-tabs" id="pt-ph-tabs"></div>
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:11.5px;">
                <label style="display:inline-flex;align-items:center;gap:5px;margin:0;color:var(--text-muted);font-weight:600;" title="How many emails use each line before rotating to the next line (when Combination is OFF)">
                  Rotation <input type="number" id="pt-ph-rot" min="1" value="1" style="width:54px;padding:2px 5px;font-size:11.5px;">
                </label>
                <label class="checkbox-row" style="font-size:11.5px;font-weight:600;" title="ON = test EVERY placeholder line against every sender &amp; seed (matrix). OFF = rotate line-by-line using Rotation.">
                  <input type="checkbox" id="pt-ph-combo"> Combination
                </label>
              </div>
              <textarea id="pt-ph-textarea" class="mono" rows="4" style="min-height:84px;line-height:1.45;flex:1;" placeholder="Paste values (one per line) for [placeholder1]&#10;value1&#10;value2"></textarea>
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                <button type="button" class="tag-chip" id="pt-ph-insert-btn">+ Insert [placeholder1]</button>
                <span style="font-size:10.5px;color:var(--text-muted);">Works in Subject, Headers &amp; Body</span>
              </div>
            </div>

            <!-- Right: Redirect Domains [redirect] -->
            <div class="sp-col-panel">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                <label for="pt-redir-domains" style="font-size:12px;font-weight:700;margin:0;">
                  Redirect Domains <code style="font-weight:600;">[redirect]</code>
                  <span id="pt-redir-badge" style="font-weight:400;color:var(--info);margin-left:5px;font-size:11.5px;">0 redirect domain(s)</span>
                </label>
                <label class="checkbox-row" style="font-size:11.5px;font-weight:600;">
                  <input type="checkbox" id="pt-redir-combo" checked> Combination (test all)
                </label>
              </div>
              <textarea id="pt-redir-domains" class="mono" rows="4" style="min-height:92px;line-height:1.45;flex:1;" placeholder="Paste 1 or multiple redirect domains (one per line) to test via [redirect]&#10;redir1.com&#10;redir2.com"></textarea>
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
                  <button type="button" class="tag-chip pt-snippet-btn" data-snip="click">+ Click Link</button>
                  <button type="button" class="tag-chip pt-snippet-btn" data-snip="unsub">+ Unsub Link</button>
                  <button type="button" class="tag-chip pt-snippet-btn" data-snip="open">+ Open Pixel</button>
                </div>
                <span id="pt-link-preview" class="mono" style="font-size:11px;color:var(--text-muted);"></span>
              </div>
            </div>

          </div>
        </div>

        <!-- ROW 5: LAUNCH & PACING BAR -->
        <div class="launch-bar" style="margin:0;">
          <div class="launch-params">
            <div class="launch-field">
              <label for="pt-delay">Delay (ms)</label>
              <input type="number" id="pt-delay" value="${settings.default_delay_ms || 200}" min="0">
            </div>
            <div class="launch-field">
              <label for="pt-conc">Concurrency</label>
              <input type="number" id="pt-conc" value="${settings.max_concurrent_tests || 6}" min="1" max="16">
            </div>
            <div class="launch-field" style="width:130px;">
              <label for="pt-wait">Status Wait (s)</label>
              <input type="number" id="pt-wait" value="${settings.default_verify_wait_sec || 15}" min="5" max="120">
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:16px;">
              <button type="button" class="btn btn-ghost btn-sm" id="pt-check-ip-health" title="Scan selected IPs against DNSBLs + rDNS/FCrDNS">Check IP Health</button>
              <label class="checkbox-row" style="font-size:11.5px;margin:0;">
                <input type="checkbox" id="pt-skip-unhealthy"> Skip Blacklisted
              </label>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-success" id="pt-send-main-btn" style="font-weight:700;padding:10px 16px;white-space:nowrap;">
              &#128640; Send Config to Main App
            </button>
            <button type="button" class="btn btn-primary btn-launch" id="pt-submit-btn">
              ${testMode === "office_graph" ? "Run Office 365 Graph API Test" : (testMode === "office" ? "Run Office 365 Test (Existing Users)" : "Run PowerMTA Test")}
            </button>
          </div>
        </div>

        <!-- ROW 6 (FOOTER): PMTA PULSE LIVE TEST RESULTS (Replaces Main App Send Page Data Footer) -->
        <div class="sp-results-footer">
          <div class="card-header" style="margin-bottom:12px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <div class="card-title" style="text-transform:uppercase;letter-spacing:0.03em;">Live Test Results</div>
              <span class="sp-results-footer-tag">PMTA Pulse Footer</span>
              <select id="pt-run-picker" style="width:320px;max-width:100%;">
                ${recentRuns.length
                  ? recentRuns.map((r) => `<option value="${r.id}" ${String(r.id) === String(this.activeRunId) ? "selected" : ""}>${esc(r.run_uid)} — ${esc(r.name)} (${r.status})</option>`).join("")
                  : `<option value="">No test runs yet</option>`}
              </select>
              <span id="pt-run-badge"></span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="pt-export-filter" style="width:140px;">
                <option value="all">Export: All</option>
                <option value="failed">Export: Failed Only</option>
                <option value="bounces">Export: Bounces</option>
                <option value="successful">Export: Delivered</option>
                <option value="smtp_errors">Export: SMTP Errors</option>
              </select>
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;padding:3px 7px;border:1px solid var(--border);border-radius:6px;" title="Automatically drop non-inboxed Redirect &amp; Return-Path [placeholder] domains when sending to Main App">
                <input type="checkbox" id="pt-send-main-inb-redirs" checked /> Inboxed Redirects &amp; Return-Paths Only
              </label>
              <button type="button" class="btn btn-primary btn-sm" id="pt-run-send-main-btn" style="font-weight:700;">&#128640; Send to Main App</button>
              <button type="button" class="btn btn-success btn-sm" id="pt-export-excel">Export Excel</button>
              <button type="button" class="btn btn-danger btn-sm" id="pt-delete-mb-emails">&#128465; Delete from Mailbox</button>
              <span id="pt-run-controls" style="display:inline-flex;gap:5px;"></span>
            </div>
          </div>
          <div id="pt-run-summary" style="margin-bottom:12px;"></div>
          <div id="pt-results-table"><div style="color:var(--text-muted);padding:14px;">Run a test above to view live delivery, Inbox/Spam placement, SCL scores, and Deep Header Analysis.</div></div>
        </div>

        <!-- PUSH INBOXED DOMAINS TO MAIN APP (Office SMTP & Graph Modes) -->
        <div id="pt-push-main-card" class="step-card ${isOfficeAny(testMode) ? "" : "hidden"}" style="margin-top:4px;margin-bottom:0;border-left:4px solid var(--success);">
          <div class="step-head" style="margin-bottom:12px;">
            <div class="step-head-left">
              <span class="step-num" style="background:var(--success);color:#fff;">&#8599;</span>
              <div>
                <div class="step-title">Push Inboxed Domains to Main App (Auto-Grouped by Account)</div>
                <div class="step-sub">Tick inboxed domains from 1 or multiple Office accounts (or paste domains) — PMTA Pulse automatically routes each domain to its owning tenant and pushes users &amp; VMTAs into your Main App.</div>
              </div>
            </div>
            <span id="pt-push-total-badge" class="badge badge-green">0 domain(s) selected</span>
          </div>

          <div class="sub-panel" style="margin-bottom:12px;">
            <div class="sub-panel-head">
              <div class="sub-panel-title">1. Choose Inboxed Domain(s) <span id="pt-push-dom-cnt" style="color:var(--success);font-weight:600;"></span></div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-dom-all">Select All Inboxed</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-dom-none">Clear</button>
              </div>
            </div>
            <div id="pt-push-acct-chips" class="o365-pills" style="margin-bottom:8px;"></div>
            <div id="pt-push-inboxed-box" class="scroll-box" style="max-height:190px;margin-bottom:8px;">
              <div style="color:var(--text-muted);padding:8px;font-size:12.5px;">Inboxed domains from your active test run will appear here automatically. You can also paste domains below.</div>
            </div>
            <textarea id="pt-push-extra-doms" class="mono" rows="2" style="min-height:46px;font-size:12px;" placeholder="Optional: paste/add extra domain(s) from any Office account (one per line — owning account auto-detected)..."></textarea>
          </div>

          <div class="grid grid-3" style="gap:10px;margin-bottom:12px;">
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-per-dom" style="font-size:12px;">Users to Create per Domain</label>
              <input type="number" id="pt-push-per-dom" value="10" min="1" max="5000">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-vmta-kind" style="font-size:12px;">Main App VMTA Type</label>
              <select id="pt-push-vmta-kind">
                <option value="smtp" ${testMode === "office_graph" ? "" : "selected"}>Office SMTP VMTAs (smtp.office365.com)</option>
                <option value="oauth2-graph" ${testMode === "office_graph" ? "selected" : ""}>OATH2 Graph VMTAs (Microsoft Graph API)</option>
              </select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-sku" style="font-size:12px;">License <span id="pt-push-sku-hint" style="font-weight:400;color:var(--text-muted);"></span></label>
              <select id="pt-push-sku"><option value="">Auto (first available license per account)</option></select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-country" style="font-size:12px;">Name Country</label>
              <select id="pt-push-country">
                <option value="US" selected>United States (US)</option>
                <option value="DE">Germany (DE)</option>
                <option value="GB">United Kingdom (GB)</option>
                <option value="FR">France (FR)</option>
                <option value="CA">Canada (CA)</option>
                <option value="AU">Australia (AU)</option>
                <option value="ES">Spain (ES)</option>
                <option value="IT">Italy (IT)</option>
                <option value="NL">Netherlands (NL)</option>
              </select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-pwd" style="font-size:12px;">User Password</label>
              <input type="text" id="pt-push-pwd" value="Welcome2027">
            </div>
            <div class="form-group" style="margin-bottom:0;display:flex;align-items:flex-end;">
              <label class="checkbox-row" style="font-size:12.5px;font-weight:600;padding-bottom:7px;">
                <input type="checkbox" id="pt-push-split"> Split users evenly across selected servers
              </label>
            </div>
            <div class="form-group" style="margin-bottom:0;grid-column:1 / -1;">
              <label for="pt-push-display-name" style="font-size:12px;">Display Name / From Name <span style="font-weight:400;color:var(--text-muted);">(optional — leave blank for random person names, or enter 1 name / multiple lines to rotate across pushed users)</span></label>
              <textarea id="pt-push-display-name" rows="2" style="min-height:46px;font-size:12.5px;" placeholder="Optional: e.g. McAfee Associate (one per line to rotate across created Graph/SMTP users)"></textarea>
            </div>
          </div>

          <div class="sub-panel" style="margin-bottom:12px;">
            <div class="sub-panel-head">
              <div class="sub-panel-title">2. Target PowerMTA Server(s) in Main App</div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-srv-all">All</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-srv-none">None</button>
              </div>
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap;padding:6px 2px;">
              ${servers.map((s) => `<label class="checkbox-row"><input type="checkbox" class="pt-push-srv-cb" value="${s.id}"> <b>${esc(s.name)}</b> <span class="mono" style="color:var(--text-muted);">${esc(s.main_ip)}</span></label>`).join("")}
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div id="pt-push-preview" style="font-size:12.5px;color:var(--text-muted);">Select at least 1 domain and 1 server to push to Main App.</div>
            <button type="button" class="btn btn-success" id="pt-push-submit" style="font-weight:700;padding:10px 20px;">Push Inboxed Domains to Main App</button>
          </div>
          <div id="pt-push-status" style="margin-top:10px;"></div>
        </div>
      </div>
    ` : `
      <div class="runner-shell">
        <!-- TOP MODE SWITCHER + EXPLICIT REFRESH -->
        <div class="mode-bar">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;flex-wrap:wrap;">
            <div class="mode-switch" role="tablist">
              <button type="button" class="mode-pill ${testMode === "pmta" ? "active" : ""}" id="mode-pmta">PowerMTA Servers / IPs</button>
              <button type="button" class="mode-pill ${testMode === "office" ? "active" : ""}" id="mode-office">Office 365 Account SMTP</button>
              <button type="button" class="mode-pill ${testMode === "office_graph" ? "active" : ""}" id="mode-office-graph">Office 365 Graph API</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><button type="button" class="btn btn-ghost btn-sm pt-open-layout-settings" title="Switch Test Page layout in Settings (Classic vs Main App Send Page Style)" style="white-space:nowrap;">&#127912; Layout: Classic</button><button type="button" class="btn btn-ghost btn-sm" id="pt-refresh-page-btn" title="Refresh the test page (reloads servers, offers, mailboxes & resets fields). Switching sections preserves your page automatically." style="white-space:nowrap;font-weight:600;">&#8635; Refresh Page</button></div>
          </div>
          <div class="mode-hint" id="mode-hint">
            ${testMode === "office_graph"
              ? "Sends directly via Microsoft Graph API (Mail.Send MIME — exact mailflow-jm OATH2 Graph pattern) with auto IMAP Inbox/Spam + SCL detection and 1-click push to Main App."
              : (testMode === "office"
                ? "Uses the exact mailflow-jm Office 365 SMTP pattern ([custom_domain] From rewriting, Return-Path control, and auto IMAP Inbox/Spam + SCL detection)."
                : "Test PowerMTA servers, default IPs, and domain routes directly with full custom RFC822 headers and auto IMAP placement.")}
          </div>
        </div>

        <!-- STEP 1: HEADER & ENVELOPE -->
        <div class="step-card">
          <div class="step-head">
            <div class="step-head-left">
              <span class="step-num">1</span>
              <div>
                <div class="step-title">Header &amp; Envelope</div>
                <div class="step-sub">Write or paste your full header directly (exact mailflow-jm tag &amp; envelope rules)</div>
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="pt-header-select" style="width:215px;">
                <option value="default">Default Clean Header</option>
                ${templates.map((t) => `<option value="tpl:${t.id}">${esc(t.name)}</option>`).join("")}
                ${sourceHeaders.map((h) => `<option value="src:${h.id}">[mailflow] ${esc(h.name)}</option>`).join("")}
              </select>
              <select id="pt-transfer-enc" title="Content-Transfer-Encoding (matches mailflow-jm 7bit default)" style="width:122px;">
                <option value="7bit" selected>Enc: 7bit</option>
                <option value="8bit">Enc: 8bit</option>
                <option value="quoted-printable">Enc: QP</option>
                <option value="base64">Enc: Base64</option>
              </select>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-save-header" title="Save current Header Format as a reusable preset">Save Preset</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-preview-header" title="Preview exact rendered RFC822 headers & SMTP envelope">Preview</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-ab-toggle" title="Test 2–6 header variants in a single run">A/B Split</button>
              <button type="button" class="etm-trigger-pill" id="pt-from-email-tools" title="Edit From display name in Header Format with Email Tools (Subject Converter, Tag Injector &amp; Homoglyph Mixer)">&#10024; FromName</button>
            </div>
          </div>

          <div class="grid grid-2" style="gap:12px 16px;margin-bottom:13px;">
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-return-path">Return Path <span style="font-weight:400;color:var(--text-muted);">(SMTP MAIL FROM — optional)</span></label>
              <input type="text" id="pt-return-path" placeholder="Blank = null sender <> (same as mailflow-jm) · or e.g. [custom_domain] / [smtp_user]">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-received">Received <span style="font-weight:400;color:var(--text-muted);">(optional top Received header)</span></label>
              <input type="text" id="pt-received" placeholder="Optional Received header value">
            </div>
          </div>

          <div class="form-group" style="margin-bottom:0;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
              <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <label for="pt-header-format" style="margin:0;">Header Format</label>
                <button type="button" class="hsm-trigger-pill" id="pt-hdr-studio-btn" title="Open Header Studio — Side-by-Side editor, ISP/Thunderbird cleanup, dynamic app tags &amp; SPF/DKIM/DMARC inspector">&#10024; Studio</button>
                <button type="button" class="hsm-split-pill" id="pt-split-hdr-body-btn" title="Split a complete raw email source into the Header Format and Email Body textboxes">&#9986; Split Header from Body</button>
              </div>
              <div class="tag-bar" style="margin:0;">
                <span class="tag-bar-label">Quick Insert:</span>
                ${QUICK_HEADER_TAGS.map((t) => `<button type="button" class="tag-chip pt-hdr-tag" data-tag="${esc(t)}">${esc(t)}</button>`).join("")}
              </div>
            </div>
            <textarea id="pt-header-format" class="mono" rows="9" style="line-height:1.5;min-height:175px;">${esc(firstHeader)}</textarea>
            <div id="pt-header-lint" style="margin-top:8px;"></div>
          </div>

          <!-- HEADER A/B/C SPLIT TEST PANEL (Collapsible) -->
          <div id="pt-ab-panel" class="hidden" style="border:1px solid var(--accent);border-radius:10px;padding:12px 14px;margin-top:12px;background:rgba(59,130,246,0.06);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <div>
                <b>Header A/B/C Split Test</b>
                <span id="pt-ab-count" class="badge badge-purple" style="margin-left:6px;">0 selected</span>
                <div class="field-hint">Check 2 to 6 header variants below — PMTA Pulse tests all of them in one run and compares Inbox vs Spam side-by-side.</div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-ab-close">Disable A/B</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;" id="pt-ab-choices">
              <label class="badge badge-blue" style="cursor:pointer;gap:6px;padding:5px 10px;">
                <input type="checkbox" class="pt-ab-cb" value="__current__" checked style="width:auto;"> Current Editor Header
              </label>
              <label class="badge badge-green" style="cursor:pointer;gap:6px;padding:5px 10px;">
                <input type="checkbox" class="pt-ab-cb" value="__clean_noxmailer__" checked style="width:auto;"> Clean (No X-Mailer)
              </label>
              ${templates.map((t) => `
                <label class="badge badge-gray" style="cursor:pointer;gap:6px;padding:5px 10px;">
                  <input type="checkbox" class="pt-ab-cb" value="tpl:${t.id}" style="width:auto;"> ${esc(t.name)}
                </label>
              `).join("")}
              ${sourceHeaders.map((h) => `
                <label class="badge badge-gray" style="cursor:pointer;gap:6px;padding:5px 10px;">
                  <input type="checkbox" class="pt-ab-cb" value="src:${h.id}" style="width:auto;"> [mailflow] ${esc(h.name)}
                </label>
              `).join("")}
            </div>
          </div>
        </div>

        <!-- STEP 2: RECIPIENTS (SEED MAILBOXES) -->
        <div class="step-card">
          <div class="step-head">
            <div class="step-head-left">
              <span class="step-num">2</span>
              <div>
                <div class="step-title">Test Recipients &amp; IMAP Seeds</div>
                <div class="step-sub">Checked IMAP seeds auto-detect Inbox vs Spam, SCL score, and capture full raw headers</div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="seg-group">
                <button type="button" class="btn btn-primary btn-sm" id="pt-send-tab-custom">Custom</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-send-tab-upload">Upload</button>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-manage-imap">+ Manage IMAP Seeds</button>
              <label class="checkbox-row" style="margin-left:4px;"><input type="checkbox" id="pt-send-all" checked> Send to all at once</label>
            </div>
          </div>

          ${mailboxes.length ? `
            <div style="display:flex;gap:7px;flex-wrap:wrap;margin-bottom:10px;align-items:center;">
              <span style="font-size:12px;color:var(--text-muted);font-weight:600;">IMAP Seeds:</span>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-seeds-all" style="padding:2px 7px;font-size:11px;">All</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-seeds-none" style="padding:2px 7px;font-size:11px;">None</button>
              ${mailboxes.map((m) => `
                <label class="seed-chip">
                  <input type="checkbox" class="pt-saved-mb" value="${m.id}"> <span>${esc(m.email)}</span>${m.protocol !== "none" ? `<button type="button" class="pt-seed-open-mb" onclick="event.preventDefault();event.stopPropagation();openPulseMailboxViewer(${m.id})" title="Open live IMAP mailbox for ${esc(m.email)}">📬</button><button type="button" class="pt-seed-open-mb pt-seed-open-split" data-mb-id="${m.id}" data-mb-email="${esc(m.email)}" onclick="event.preventDefault();event.stopPropagation();openPulseSplitMonitor(Number(this.dataset.mbId),{email:this.dataset.mbEmail})" title="Open Split View: PowerMTA Monitor + ${esc(m.email)}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" style="vertical-align:-1px;"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/></svg></button>` : ""}
                </label>
              `).join("")}
            </div>` : `<div class="alert alert-info" style="margin-bottom:10px;font-size:12.5px;">Add IMAP seed mailboxes in <b>Mailboxes &amp; Settings</b> to automatically detect Inbox vs Spam, extract SCL scores, and run Deep Header Analysis.</div>`}

          <div id="pt-send-custom-wrap">
            <textarea id="pt-send-to" rows="2" placeholder="Optional extra seed emails (one per line, or separated by ; or ,)"></textarea>
          </div>
          <div id="pt-send-upload-wrap" class="hidden">
            <input type="file" id="pt-send-file" accept=".txt,.csv">
            <div id="pt-send-file-info" class="field-hint">Upload a .txt or .csv file containing owned test mailboxes.</div>
          </div>
        </div>

        <!-- STEP 3: SUBJECT & MESSAGE BODY -->
        <div class="step-card">
          <div class="step-head">
            <div class="step-head-left">
              <span class="step-num">3</span>
              <div>
                <div class="step-title">Subject &amp; Message Body</div>
                <div class="step-sub">Html / Text / Multipart automatically stays in sync with your Content-Type header</div>
              </div>
            </div>
            <div class="seg-group">
              <button type="button" class="btn btn-ghost btn-sm pt-bmode" data-mode="text">Text</button>
              <button type="button" class="btn btn-primary btn-sm pt-bmode" data-mode="html">Html</button>
              <button type="button" class="btn btn-ghost btn-sm pt-bmode" data-mode="multipart">Multipart</button>
            </div>
          </div>

          <!-- Offer Tracking (Affiliate Network + Offer from Main App) & Redirect Domain Placeholder + Combination -->
          <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--bg-subtle);margin-bottom:14px;">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
              <div>
                <span style="font-size:12.5px;font-weight:700;">Offer Tracking Links &amp; Redirect Domain Placeholder</span>
                <span style="font-size:11.5px;color:var(--text-muted);margin-left:6px;">Synced live from your main app (<code>[url]</code>, <code>[unsub]</code>, <code>[open]</code>, <code>[redirect]</code>)</span>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-refresh-offers" title="Refresh Affiliate Networks & Offers from main app">↻ Refresh Offers</button>
            </div>

            <div class="grid grid-3" style="gap:10px;margin-bottom:10px;">
              <div class="form-group" style="margin-bottom:0;">
                <label for="pt-aff-net" style="font-size:12px;">Affiliate Network</label>
                <select id="pt-aff-net">
                  <option value="">All Networks (${affNetworks.length})</option>
                  ${affNetworks.map((n) => `<option value="${n.id}">${esc(n.name)}${n.offer_count ? ` (${n.offer_count})` : ""}</option>`).join("")}
                </select>
              </div>
              <div class="form-group" style="margin-bottom:0;position:relative;" id="pt-offer-combo">
                <label style="font-size:12px;">Offer <span id="pt-offer-cnt" style="font-weight:400;color:var(--text-muted);">${offersLoading ? "(loading…)" : `(${affOffers.length})`}</span></label>
                <div style="display:flex;align-items:center;gap:4px;">
                  <button type="button" id="pt-offer-trigger" aria-expanded="false" style="flex:1;display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);color:var(--text);font-size:13px;text-align:left;cursor:pointer;overflow:hidden;">
                    <span id="pt-offer-display" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-muted);">-- Optional: Select Offer for [url] / [unsub] / [open] --</span>
                    <span style="flex-shrink:0;opacity:0.65;font-size:11px;">▾</span>
                  </button>
                  <button type="button" id="pt-offer-clear" class="btn btn-ghost btn-sm hidden" title="Clear selected offer" style="padding:4px 8px;height:36px;">×</button>
                </div>
                <div id="pt-offer-panel" class="hidden" style="position:absolute;left:0;right:0;top:100%;margin-top:4px;z-index:80;background:var(--bg-card);border:1px solid var(--border);border-radius:10px;box-shadow:0 12px 28px rgba(0,0,0,0.22);padding:8px;">
                  <input type="search" id="pt-offer-search" placeholder="Type offer ID or name to search..." autocomplete="off" style="width:100%;margin-bottom:6px;padding:6px 10px;font-size:12.5px;">
                  <div id="pt-offer-list" style="max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;"></div>
                </div>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
                  <label for="pt-link-type" style="font-size:12px;margin:0;">Link Type</label>
                  <div style="display:inline-flex;align-items:center;gap:4px;">
                    <button type="button" class="hsm-trigger-pill" id="pt-lt-combo-toggle" title="Test multiple link encodings at once (Combination) or rotate across test emails" style="font-size:10.5px;padding:1px 8px;">&#9889; Combo</button>
                    <button type="button" class="hsm-trigger-pill hidden" id="pt-lt-combo-clear-quick" title="Turn off Link Type Combo and use the single dropdown below" style="font-size:10.5px;padding:1px 6px;color:var(--danger);border-color:rgba(239,68,68,0.45);">&times;</button>
                  </div>
                </div>
                <select id="pt-link-type">
                  ${renderLinkTypeOptionsHtml("routing")}
                </select>
              </div>
            </div>

            <div id="pt-offer-assets-row" class="pt-oa-box hidden">
              <div class="pt-oa-head">
                <div class="pt-oa-title">
                  <span>&#127912; Offer Creatives &amp; Assets</span>
                  <span id="pt-offer-assets-badge" class="badge badge-gray" style="font-size:10.5px;">Select an offer</span>
                  <span id="pt-creative-detect-pill" class="pt-detect-pill hidden"></span>
                </div>
                <div class="pt-oa-actions">
                  <button type="button" class="pt-conv-pill" id="pt-oa-convert-btn" title="Convert all affiliate click/unsub links to https://[redirect]/[url] &amp; https://[redirect]/[unsub] and upload/sync creative images to your server">&#9889; Convert Links &amp; Upload Images</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-offer-assets-refresh" title="Reload creatives, subjects &amp; from names from Main App" style="padding:3px 8px;font-size:11px;">&#8635; Reload</button>
                </div>
              </div>
              <div class="grid grid-3" style="gap:10px;">
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-offer-creative" style="font-size:11.5px;">Offer Creative</label>
                  <select id="pt-offer-creative" disabled>
                    <option value="">Select an Offer Creative ...</option>
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-offer-subject" style="font-size:11.5px;">Offer Subject <span style="font-weight:400;color:var(--text-muted);">(optional quick-pick)</span></label>
                  <select id="pt-offer-subject" disabled>
                    <option value="">Select an Offer Subject ...</option>
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="pt-offer-from-name" style="font-size:11.5px;">Offer From Name <span style="font-weight:400;color:var(--text-muted);">(optional quick-pick)</span></label>
                  <select id="pt-offer-from-name" disabled>
                    <option value="">Select an Offer From Name ...</option>
                  </select>
                </div>
              </div>
            </div>

            <div id="pt-lt-combo-panel" class="hidden" style="margin-bottom:10px;padding:10px 12px;border:1px solid rgba(99,102,241,0.42);border-radius:10px;background:rgba(99,102,241,0.06);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:7px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="font-size:12px;font-weight:700;">&#9889; Link Type Combination / Rotation</span>
                  <span id="pt-lt-combo-badge" class="badge badge-gray" style="font-size:10.5px;">Single mode</span>
                </div>
                <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-lt-sel-enc" style="padding:2px 8px;font-size:11px;">All Encoded (9)</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-lt-sel-all" style="padding:2px 8px;font-size:11px;">All 10</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-lt-sel-clear" style="padding:2px 8px;font-size:11px;">Clear</button>
                </div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                ${PT_COMBO_LINK_TYPES.map((lt) => `
                  <label class="badge badge-gray pt-lt-chip" style="cursor:pointer;gap:5px;padding:4px 9px;font-size:11px;">
                    <input type="checkbox" class="pt-lt-cb" value="${esc(lt.value)}" style="width:auto;margin:0;"> ${esc(lt.label)}
                  </label>
                `).join("")}
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <label class="checkbox-row" style="font-size:11.5px;font-weight:600;" title="ON = test EVERY checked link encoding against every sender &amp; seed (matrix). OFF = rotate 1 link encoding per test email.">
                  <input type="checkbox" id="pt-lt-combo" checked> Combination (test every checked link type &amp; compare Inbox vs Spam)
                </label>
                <span style="font-size:11px;color:var(--text-muted);">Auto-adapts <code>/[url]</code> &harr; <code>/?c=[url]</code> across encodings</span>
              </div>
            </div>

            <div id="pt-storage-file-wrap" class="hidden" style="margin-bottom:10px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-card);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:5px;">
                <label for="pt-storage-file" style="font-size:12px;font-weight:600;margin:0;">Storage HTML File <span id="pt-storage-status" style="font-weight:400;color:var(--text-muted);font-size:11.5px;"></span></label>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-storage-reload" style="padding:2px 8px;font-size:11px;">↻ Reload Files</button>
              </div>
              <select id="pt-storage-file"></select>
            </div>

            <div style="border-top:1px solid var(--border);padding-top:10px;">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
                <label for="pt-redir-domains" style="font-size:12px;font-weight:700;margin:0;">
                  Redirect Domain Placeholder <code style="font-weight:600;">[redirect]</code>
                  <span id="pt-redir-badge" style="font-weight:400;color:var(--info);margin-left:6px;font-size:11.5px;">0 redirect domain(s)</span>
                </label>
                <label class="checkbox-row" style="font-size:12px;font-weight:600;" title="ON = test EVERY redirect domain against every sender & seed (matrix). OFF = rotate 1 redirect domain per test email.">
                  <input type="checkbox" id="pt-redir-combo" checked> Combination (test every redirect domain)
                </label>
              </div>
              <textarea id="pt-redir-domains" class="mono" rows="3" style="min-height:66px;line-height:1.45;" placeholder="Optional: paste 1 or multiple redirect domains (one per line) to test via [redirect]&#10;redir1.com&#10;redir2.com&#10;redir3.com"></textarea>
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:6px;">
                <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                  <span style="font-size:11px;color:var(--text-muted);font-weight:600;">Insert Tracking Snippet:</span>
                  <button type="button" class="tag-chip pt-snippet-btn" data-snip="click">+ Click Link</button>
                  <button type="button" class="tag-chip pt-snippet-btn" data-snip="unsub">+ Unsub Link</button>
                  <button type="button" class="tag-chip pt-snippet-btn" data-snip="open">+ Open Pixel</button>
                </div>
                <span id="pt-link-preview" class="mono" style="font-size:11px;color:var(--text-muted);"></span>
              </div>
            </div>
          </div>

          <div class="form-group">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:5px;">
              <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <label for="pt-subject" style="margin:0;">Subject <span style="font-weight:400;color:var(--text-muted);">(used when Header Format contains <code>[subject]</code>)</span></label>
                <button type="button" class="etm-trigger-pill" id="pt-subj-email-tools" title="Open Email Tools (Subject Converter, Tag Injector &amp; Homoglyph Mixer)">&#10024; Studio</button>
              </div>
              <div style="display:flex;gap:14px;flex-wrap:wrap;">
                <label class="checkbox-row"><input type="checkbox" id="pt-add-srv"> Add server</label>
                <label class="checkbox-row"><input type="checkbox" id="pt-add-action"> Add ActionId</label>
                <label class="checkbox-row"><input type="checkbox" id="pt-add-ip"> Add IP</label>
              </div>
            </div>
            <input type="text" id="pt-subject" value="[al_19_40]" placeholder="e.g. [al_19_40] or leave blank if typed directly in Header Format">
          </div>

          <div class="form-group" style="margin-bottom:0;">
            <div class="pt-bs-toolbar pt-bs2-bar-wrap" style="margin:0;">
                <div class="pt-bs2-bar">
                  <button type="button" class="pt-bs2-btn primary" id="pt-body-open-studio" title="Open Unified Body Studio v2 (Inliner, Hex, Img Strip, AI Vision, Translate, Presets &amp; Find/Replace)">&#10024; Body Studio</button>
                  <div class="pt-bs2-dd">
                    <button type="button" class="pt-bs2-btn" id="pt-body-preset-btn" title="1-Click Saved Pipeline Presets">&#128640; Presets &#9662;</button>
                    <div class="pt-bs2-menu" id="pt-body-preset-menu"></div>
                  </div>
                  <button type="button" class="pt-bs2-btn" id="pt-body-preview" title="Preview body in browser (Desktop / Mobile)">&#128065; Preview</button>
                  <button type="button" class="etm-trigger-pill" id="pt-body-email-tools" title="Open Email Tools (Subject Converter, Tag Injector, Homoglyph Mixer &amp; AI Rephrase)">&#10024; Email Tools</button>
                  <button type="button" class="pt-conv-pill" id="pt-convert-creative-btn" title="1-click: replace affiliate click &amp; unsub links with https://[redirect]/[url] &amp; https://[redirect]/[unsub], and upload &amp; sync all creative images to your server">&#9889; Convert Links &amp; Images</button>
                  <button type="button" class="pt-conv-undo hidden" id="pt-convert-creative-undo" title="Restore body HTML before last conversion">&#8617; Undo</button>
                  <button type="button" class="pt-bs2-btn ai-btn" id="pt-body-ai-audit" title="AI Agent Copilot — Audit &amp; optimize Subject, From, Headers &amp; Body">&#129302; AI Audit</button>
                  <div class="pt-bs2-dd">
                    <button type="button" class="pt-bs2-btn" id="pt-body-more-btn" title="All Body Tools (Template, Source, Links, HTML→Img &amp; direct studio tabs)">&#8943; Tools &#9662;</button>
                    <div class="pt-bs2-menu pt-bs2-menu-right" id="pt-body-more-menu">
                      <div class="pt-bs2-menu-hdr">Creative &amp; Links</div>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-tracking-tpl">&#127912; Load Tracking Template</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-source">&#128196; View HTML Source</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-links">&#128279; Generate Tracking Links</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-html2img">&#128248; HTML &rarr; Hosted Image</button>
                      <div class="pt-bs2-menu-hdr">Direct Studio Tabs</div>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-css-inliner">&#129513; CSS Inliner</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-hex-encoder">&#128272; Hex Encoder</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-img-remover">&#128683; Image Remover</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-img2html">&#128444; AI Image &rarr; HTML</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-translate">&#127760; AI Translate</button>
                      <button type="button" class="pt-bs2-mitem" id="pt-body-pipeline">&#128640; Full Pipeline + Linter</button>
                    </div>
                  </div>
                  <button type="button" class="pt-bs2-lint" id="pt-body-lint-pill" title="Click to open Body Studio Linter &amp; 1-click auto-fixer">Ready</button>
                </div>
              </div>
            <div class="tag-bar">
              <span class="tag-bar-label">Body Tags:</span>
              ${QUICK_BODY_TAGS.map((t) => `<button type="button" class="tag-chip pt-body-tag" data-tag="${esc(t)}">${esc(t)}</button>`).join("")}
            </div>
            <div id="pt-convert-summary" class="pt-conv-banner hidden"></div>
            <textarea id="pt-body" class="mono" rows="12" style="min-height:250px;line-height:1.5;">&lt;a href="https://cloudflare.com"&gt; [hl_50] &lt;/a&gt;</textarea>
          </div>
        </div>

        <!-- STEP 4: TARGETS (MODE A: Redesigned PowerMTA Servers, Default VMTAs & Domain Routes Picker) -->
        <div id="pt-targets-pmta" class="step-card ${testMode === "pmta" ? "" : "hidden"}">
          <div class="step-head">
            <div class="step-head-left">
              <span class="step-num">4</span>
              <div>
                <div class="step-title">PowerMTA Servers, Default VMTAs &amp; Domain Routes</div>
                <div class="step-sub">Pick exact servers, Default IPs, or Domain Routes inline — with 1-click filtering for Microsoft-Healthy Office Routes</div>
              </div>
            </div>
            <div class="seg-group">
              <button type="button" class="btn btn-sm ${pmtaSubScope === "default_route" ? "btn-primary" : "btn-ghost"} pt-pscope" data-ps="default_route">Default VMTAs</button>
              <button type="button" class="btn btn-sm ${pmtaSubScope === "route" ? "btn-primary" : "btn-ghost"} pt-pscope" data-ps="route">Domain Routes</button>
              <button type="button" class="btn btn-sm ${pmtaSubScope === "full" ? "btn-primary" : "btn-ghost"} pt-pscope" data-ps="full">Default + Routes</button>
            </div>
          </div>

          <div class="pv-toolbar">
            <div class="pv-toolbar-row">
              <div class="pv-search-wrap">
                <input type="text" id="pv-search" placeholder="Search domain, IP, VMTA name, server, or Office tenant..." />
                <div class="seg-group">
                  <button type="button" class="btn btn-sm ${ipVersion === "ipv4" ? "btn-primary" : "btn-ghost"} pt-ipver" data-ipv="ipv4">IPv4</button>
                  <button type="button" class="btn btn-sm ${ipVersion === "ipv6" ? "btn-primary" : "btn-ghost"} pt-ipver" data-ipv="ipv6">IPv6</button>
                  <button type="button" class="btn btn-sm ${ipVersion === "both" ? "btn-primary" : "btn-ghost"} pt-ipver" data-ipv="both">Both</button>
                </div>
              </div>

              <div class="pv-actions-wrap">
                <div id="pv-healthy-bar" class="${pmtaSubScope === "default_route" ? "hidden" : ""}" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <button type="button" id="pv-healthy-toggle" class="pv-toggle-btn" role="switch" aria-checked="false" title="Show &amp; test ONLY Microsoft-Healthy Office Route domains">
                    <span class="pv-toggle-track"><span class="pv-toggle-knob"></span></span>
                    <span>Healthy Office Domains Only</span>
                    <span id="pv-healthy-stat" class="pv-toggle-stat">…</span>
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pv-healthy-refresh" title="Refresh live Microsoft 365 domain health from Main App" style="padding:5px 8px;">&#8635;</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pv-select-healthy" style="color:var(--success);border-color:rgba(34,197,94,0.45);font-weight:700;">&#10003; Select Healthy</button>
                </div>
                <button type="button" class="btn btn-ghost btn-sm" id="pv-select-all">All Visible</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pv-select-none">Clear</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pv-reload-vmtas" title="Reload VMTAs from servers">&#8635; VMTAs</button>
              </div>
            </div>

            <div class="pv-srv-chips" id="pv-server-chips">
              <span style="font-size:12px;color:var(--text-muted);">Loading servers &amp; VMTAs...</span>
            </div>
            <div id="pv-office-route-bar" style="display:none;flex-wrap:wrap;gap:5px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);align-items:center;"></div>
          </div>

          <div id="pt-health-summary" style="margin-bottom:10px;"></div>
          <div id="pv-groups" class="pv-grid">
            <div style="color:var(--text-muted);padding:14px;font-size:12.5px;">Loading PowerMTA VMTAs &amp; Domain Routes...</div>
          </div>

          <div class="pv-summary-bar">
            <div id="pv-summary-text" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="color:var(--text-muted);">Loading selection...</span>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <button type="button" class="btn btn-ghost btn-sm" id="pt-check-ip-health" title="Scan selected IPs against DNSBLs + rDNS/FCrDNS">Check IP Blacklists &amp; rDNS</button>
              <label class="checkbox-row" style="font-size:12px;margin:0;" title="Automatically skip blacklisted IPs or domains with broken SPF">
                <input type="checkbox" id="pt-skip-unhealthy"> Skip Blacklisted / Broken DNS
              </label>
            </div>
          </div>
        </div>

        <!-- STEP 4: TARGETS (MODE B & C: Office 365 Multi-Account Command Deck V2) -->
        <div id="pt-targets-office" class="step-card ${isOfficeAny(testMode) ? "" : "hidden"}">
          <div class="step-head">
            <div class="step-head-left">
              <span class="step-num">4</span>
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <div class="step-title" id="pt-o365-step-title">${testMode === "office_graph" ? "Office 365 Graph API — Multi-Account Targets" : "Office 365 SMTP — Multi-Account Targets"}</div>
                  <span id="pt-o365-mode-badge" class="badge ${testMode === "office_graph" ? "badge-green" : "badge-blue"}" style="font-size:11px;">${testMode === "office_graph" ? "via PMTA Graph Proxy" : "via PMTA Office SMTP"}</span>
                </div>
                <div class="step-sub" id="pt-o365-step-sub">${testMode === "office_graph" ? "Select 1 or multiple Office accounts &amp; PowerMTA servers — all checked users run together in 1 unified Graph API test." : "Select 1 or multiple Office accounts &amp; PowerMTA servers — all checked users run together in 1 unified SMTP test."}</div>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button type="button" class="btn btn-success btn-sm" id="pt-o365-open-create" title="Open popup to create new Office 365 users for any account">+ Create Users</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-open-delete" style="color:var(--danger);border-color:rgba(239,68,68,0.4);" title="Open popup to delete specific users or clean up test VMTAs">Delete / Clean Up</button>
            </div>
          </div>

          <div class="o365-deck-wrap">
            <div class="o365-deck">
              <!-- LEFT COLUMN (7 cols): Accounts + Servers + Smart Cross-Account Paste -->
              <div class="o365-deck-left">
                <!-- 1. Office Accounts (Compact Toggle Pills) -->
                <div class="o365-sec">
                  <div class="o365-sec-head">
                    <div class="o365-sec-title">
                      <span class="o365-sec-label">1. Office Accounts</span>
                      <span class="o365-sec-stat" id="pt-o365-acc-stat">Loading...</span>
                    </div>
                    <div class="o365-links">
                      <button type="button" class="o365-link-btn" id="pt-o365-acc-ready">With Users</button>
                      <span>·</span>
                      <button type="button" class="o365-link-btn" id="pt-o365-acc-all">All</button>
                      <span>·</span>
                      <button type="button" class="o365-link-btn muted" id="pt-o365-acc-clear">Clear</button>
                    </div>
                  </div>
                  <div class="o365-pills" id="pt-o365-acc-pills">
                    <span style="font-size:12px;color:var(--text-muted);">Loading Office accounts...</span>
                  </div>
                </div>

                <!-- 2. PowerMTA Servers (Compact Toggle Pills with live combined counts) -->
                <div class="o365-sec" id="pt-o365-srv-wrap">
                  <div class="o365-sec-head">
                    <div class="o365-sec-title">
                      <span class="o365-sec-label">2. PowerMTA Servers</span>
                      <span id="pt-o365-srv-stat" style="font-size:11.5px;color:var(--text-muted);"></span>
                    </div>
                    <div class="o365-links">
                      <button type="button" class="o365-link-btn" id="pt-o365-srv-ready">With Users</button>
                      <span>·</span>
                      <button type="button" class="o365-link-btn" id="pt-o365-srv-all">All</button>
                      <span>·</span>
                      <button type="button" class="o365-link-btn muted" id="pt-o365-srv-clear">Clear</button>
                    </div>
                  </div>
                  <div class="o365-pills" id="pt-o365-srv-pills"></div>
                </div>

                <!-- 3. Smart Cross-Account Domain Paste -->
                <div class="o365-sec">
                  <div class="o365-sec-head">
                    <div class="o365-sec-title">
                      <span class="o365-sec-label">3. Paste Domains</span>
                      <span id="pt-o365-dom-count" style="font-size:11.5px;color:var(--text-muted);">Auto-detects owning account(s)</span>
                    </div>
                    <div class="o365-links">
                      <button type="button" class="o365-link-btn muted" id="pt-o365-check-dns">Check DNS</button>
                    </div>
                  </div>
                  <div class="o365-paste-row">
                    <textarea id="pt-o365-dom-paste" class="mono" rows="2" style="flex:1;min-width:0;min-height:56px;font-size:12px;" placeholder="Paste domains from ANY account (even unchecked ones) — Match auto-enables their owning account(s), server(s) &amp; users..."></textarea>
                    <div class="o365-paste-btns">
                      <button type="button" class="btn btn-primary btn-sm" id="pt-o365-dom-apply-paste">Match</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-dom-clear-paste">Clear</button>
                    </div>
                  </div>
                  <div id="pt-o365-paste-status" style="font-size:11.5px;color:var(--info);"></div>
                </div>
              </div>

              <!-- RIGHT COLUMN (5 cols): Collapsible Grouped User Selection -->
              <div class="o365-deck-right">
                <div class="o365-sec-head">
                  <div class="o365-sec-title">
                    <span class="o365-sec-label">Selected Users</span>
                    <span id="pt-o365-users-count" class="badge badge-green" style="font-size:11px;padding:1px 8px;">0 / 0</span>
                  </div>
                  <div class="o365-links">
                    <button type="button" class="o365-link-btn" id="pt-o365-u-healthy" style="color:var(--success);font-weight:700;" title="Select only users on Microsoft-Healthy domains">Healthy</button>
                    <span>·</span>
                    <button type="button" class="o365-link-btn" id="pt-o365-u-1pd" title="Keep 1 user per domain across all checked accounts">1 / Domain</button>
                    <span>·</span>
                    <button type="button" class="o365-link-btn" id="pt-o365-u-all">All</button>
                    <span>·</span>
                    <button type="button" class="o365-link-btn muted" id="pt-o365-u-none">None</button>
                  </div>
                </div>
                <div class="o365-healthy-bar">
                  <button type="button" id="pt-o365-healthy-toggle" class="pv-toggle-btn" role="switch" aria-checked="false" title="Filter test users to ONLY Microsoft-Healthy Office domains" style="padding:4px 9px;font-size:11.5px;">
                    <span class="pv-toggle-track"><span class="pv-toggle-knob"></span></span>
                    <span>Healthy Domains Only</span>
                    <span id="pt-o365-healthy-stat" class="pv-toggle-stat">…</span>
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-healthy-refresh" title="Refresh live Microsoft 365 domain health" style="padding:4px 7px;font-size:11.5px;">&#8635;</button>
                  <input type="text" id="pt-o365-u-search" placeholder="Search user, domain, server, or account..." style="padding:6px 10px;font-size:12px;" />
                </div>
                <div class="o365-u-list" id="pt-o365-users-box">
                  <div style="color:var(--text-muted);font-size:12px;padding:10px;">Loading Office users...</div>
                </div>
              </div>
            </div>

            <!-- Compact Multi-Account Launch Summary Strip -->
            <div class="o365-launch-strip" id="pt-o365-launch-strip">
              <span style="color:var(--text-muted);">Loading multi-account summary...</span>
            </div>
          </div>
        </div>

        <!-- STEP 5: LAUNCH BAR -->
        <div class="launch-bar">
          <div class="launch-params">
            <div class="launch-field">
              <label for="pt-delay">Delay (ms)</label>
              <input type="number" id="pt-delay" value="${settings.default_delay_ms || 200}" min="0">
            </div>
            <div class="launch-field">
              <label for="pt-conc">Concurrency</label>
              <input type="number" id="pt-conc" value="${settings.max_concurrent_tests || 6}" min="1" max="16">
            </div>
            <div class="launch-field" style="width:140px;">
              <label for="pt-wait">Status Wait (sec)</label>
              <input type="number" id="pt-wait" value="${settings.default_verify_wait_sec || 15}" min="5" max="120">
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-success" id="pt-send-main-btn" style="font-weight:700;padding:10px 16px;white-space:nowrap;" title="Transfer your current Header, Body, Subject, Encodings, Offer, Link Type, Redirect Domains &amp; Servers directly to Main App Send Page">
              &#128640; Send Config to Main App
            </button>
            <button type="button" class="btn btn-primary btn-launch" id="pt-submit-btn">
              ${testMode === "office_graph" ? "Run Office 365 Graph API Test" : (testMode === "office" ? "Run Office 365 Test (Existing Users)" : "Run PowerMTA Test")}
            </button>
          </div>
        </div>

        <!-- LIVE RESULTS & EXCEL EXPORT -->
        <div class="card" style="margin-bottom:0;">
          <div class="card-header" style="margin-bottom:12px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <div class="card-title">Live Test Results</div>
              <select id="pt-run-picker" style="width:340px;">
                ${recentRuns.length
                  ? recentRuns.map((r) => `<option value="${r.id}" ${String(r.id) === String(this.activeRunId) ? "selected" : ""}>${esc(r.run_uid)} — ${esc(r.name)} (${r.status})</option>`).join("")
                  : `<option value="">No test runs yet</option>`}
              </select>
              <span id="pt-run-badge"></span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="pt-export-filter" style="width:145px;">
                <option value="all">Export: All</option>
                <option value="failed">Export: Failed Only</option>
                <option value="bounces">Export: Bounces</option>
                <option value="successful">Export: Delivered</option>
                <option value="smtp_errors">Export: SMTP Errors</option>
              </select>
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;padding:3px 7px;border:1px solid var(--border);border-radius:6px;" title="Automatically drop non-inboxed Redirect &amp; Return-Path [placeholder] domains when sending to Main App">
                <input type="checkbox" id="pt-send-main-inb-redirs" checked /> Inboxed Redirects &amp; Return-Paths Only
              </label>
              <button type="button" class="btn btn-primary btn-sm" id="pt-run-send-main-btn" style="font-weight:700;" title="Send this test run's exact tested Header, Body, Subject, Offer, Inboxed Redirect Domains &amp; Inboxed Sending Domains straight to Main App Send Page">&#128640; Send to Main App</button>
              <button type="button" class="btn btn-success btn-sm" id="pt-export-excel">Export Excel</button>
              <button type="button" class="btn btn-danger btn-sm" id="pt-delete-mb-emails" title="Delete test emails from test mailbox Inbox, Junk/Spam, and Trash folders via IMAP">&#128465; Delete from Mailbox</button>
              <span id="pt-run-controls" style="display:inline-flex;gap:5px;"></span>
            </div>
          </div>
          <div id="pt-run-summary" style="margin-bottom:12px;"></div>
          <div id="pt-results-table"><div style="color:var(--text-muted);padding:14px;">Run a test above to view live delivery, Inbox/Spam placement, SCL scores, and Deep Header Analysis.</div></div>
        </div>

        <!-- PUSH INBOXED DOMAINS TO MAIN APP (OFFICE SMTP & GRAPH API BOTTOM PANEL — MULTI-ACCOUNT) -->
        <div id="pt-push-main-card" class="step-card ${isOfficeAny(testMode) ? "" : "hidden"}" style="margin-top:16px;margin-bottom:0;border-left:4px solid var(--success);">
          <div class="step-head" style="margin-bottom:12px;">
            <div class="step-head-left">
              <span class="step-num" style="background:var(--success);color:#fff;">&#8599;</span>
              <div>
                <div class="step-title">Push Inboxed Domains to Main App (Auto-Grouped by Account)</div>
                <div class="step-sub">Tick inboxed domains from 1 or multiple Office accounts (or paste domains) — PMTA Pulse automatically routes each domain to its owning tenant and pushes users &amp; VMTAs into your Main App.</div>
              </div>
            </div>
            <span id="pt-push-total-badge" class="badge badge-green">0 domain(s) selected</span>
          </div>

          <div class="sub-panel" style="margin-bottom:12px;">
            <div class="sub-panel-head">
              <div class="sub-panel-title">1. Choose Inboxed Domain(s) <span id="pt-push-dom-cnt" style="color:var(--success);font-weight:600;"></span></div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-dom-all">Select All Inboxed</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-dom-none">Clear</button>
              </div>
            </div>
            <div id="pt-push-acct-chips" class="o365-pills" style="margin-bottom:8px;"></div>
            <div id="pt-push-inboxed-box" class="scroll-box" style="max-height:190px;margin-bottom:8px;">
              <div style="color:var(--text-muted);padding:8px;font-size:12.5px;">Inboxed domains from your active test run will appear here automatically. You can also paste domains below.</div>
            </div>
            <textarea id="pt-push-extra-doms" class="mono" rows="2" style="min-height:46px;font-size:12px;" placeholder="Optional: paste/add extra domain(s) from any Office account (one per line — owning account auto-detected)..."></textarea>
          </div>

          <div class="grid grid-3" style="gap:10px;margin-bottom:12px;">
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-per-dom" style="font-size:12px;">Users to Create per Domain</label>
              <input type="number" id="pt-push-per-dom" value="10" min="1" max="5000">
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-vmta-kind" style="font-size:12px;">Main App VMTA Type</label>
              <select id="pt-push-vmta-kind">
                <option value="smtp" ${testMode === "office_graph" ? "" : "selected"}>Office SMTP VMTAs (smtp.office365.com)</option>
                <option value="oauth2-graph" ${testMode === "office_graph" ? "selected" : ""}>OATH2 Graph VMTAs (Microsoft Graph API)</option>
              </select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-sku" style="font-size:12px;">License <span id="pt-push-sku-hint" style="font-weight:400;color:var(--text-muted);"></span></label>
              <select id="pt-push-sku"><option value="">Auto (first available license per account)</option></select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-country" style="font-size:12px;">Name Country</label>
              <select id="pt-push-country">
                <option value="US" selected>United States (US)</option>
                <option value="DE">Germany (DE)</option>
                <option value="GB">United Kingdom (GB)</option>
                <option value="FR">France (FR)</option>
                <option value="CA">Canada (CA)</option>
                <option value="AU">Australia (AU)</option>
                <option value="ES">Spain (ES)</option>
                <option value="IT">Italy (IT)</option>
                <option value="NL">Netherlands (NL)</option>
              </select>
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label for="pt-push-pwd" style="font-size:12px;">User Password</label>
              <input type="text" id="pt-push-pwd" value="Welcome2027">
            </div>
            <div class="form-group" style="margin-bottom:0;display:flex;align-items:flex-end;">
              <label class="checkbox-row" style="font-size:12.5px;font-weight:600;padding-bottom:7px;">
                <input type="checkbox" id="pt-push-split"> Split users evenly across selected servers
              </label>
            </div>
            <div class="form-group" style="margin-bottom:0;grid-column:1 / -1;">
              <label for="pt-push-display-name" style="font-size:12px;">Display Name / From Name <span style="font-weight:400;color:var(--text-muted);">(optional — leave blank for random person names, or enter 1 name / multiple lines to rotate across pushed users)</span></label>
              <textarea id="pt-push-display-name" rows="2" style="min-height:46px;font-size:12.5px;" placeholder="Optional: e.g. McAfee Associate (one per line to rotate across created Graph/SMTP users)"></textarea>
            </div>
          </div>

          <div class="sub-panel" style="margin-bottom:12px;">
            <div class="sub-panel-head">
              <div class="sub-panel-title">2. Target PowerMTA Server(s) in Main App</div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-srv-all">All</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-push-srv-none">None</button>
              </div>
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap;padding:6px 2px;">
              ${servers.map((s) => `<label class="checkbox-row"><input type="checkbox" class="pt-push-srv-cb" value="${s.id}"> <b>${esc(s.name)}</b> <span class="mono" style="color:var(--text-muted);">${esc(s.main_ip)}</span></label>`).join("")}
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div id="pt-push-preview" style="font-size:12.5px;color:var(--text-muted);">Select at least 1 domain and 1 server to push to Main App.</div>
            <button type="button" class="btn btn-success" id="pt-push-submit" style="font-weight:700;padding:10px 20px;">Push Inboxed Domains to Main App</button>
          </div>
          <div id="pt-push-status" style="margin-top:10px;"></div>
        </div>
      </div>
    `;

    // --- Mode Switch, Quick Tag Insert, Live Header Linter, Preview & A/B Split Test ---
    const hdrEl = document.getElementById("pt-header-format");
    const bodyEl = document.getElementById("pt-body");
    let lintTimer = null;

    const insertAtCursor = (el, text) => {
      if (!el) return;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      el.value = el.value.slice(0, start) + text + el.value.slice(end);
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
      el.dispatchEvent(new Event("input"));
    };
    document.querySelectorAll(".pt-hdr-tag").forEach((b) => {
      b.onclick = () => insertAtCursor(hdrEl, b.dataset.tag || "");
    });
    document.querySelectorAll(".pt-body-tag").forEach((b) => {
      b.onclick = () => insertAtCursor(bodyEl, b.dataset.tag || "");
    });

    // Email Studio Popup bindings (FromName in Header, Subject, Body)
    const extractHeaderFromName = (hdr) => {
      const m = String(hdr || "").match(/^From:\s*(.+?)\s*<[^>]+>/im);
      if (!m) return "";
      return m[1].trim().replace(/^["']|["']$/g, "");
    };
    const applyHeaderFromName = (hdr, newName) => {
      const clean = String(newName || "").trim();
      const lines = String(hdr || "").split("\n");
      let updated = false;
      const out = lines.map((line) => {
        if (!updated && /^From:\s*/i.test(line)) {
          const addrMatch = line.match(/<[^>]+>/);
          if (addrMatch) {
            updated = true;
            return clean ? `From: ${clean} ${addrMatch[0]}` : `From: ${addrMatch[0]}`;
          }
        }
        return line;
      });
      return out.join("\n");
    };
    // Open Settings directly to switch Test Page layout
    document.querySelectorAll(".pt-open-layout-settings").forEach((b) => {
      b.addEventListener("click", () => {
        if (window.PagesOps) window.PagesOps.settingsTab = "settings";
        if (window.App) window.App.go("mailboxes");
      });
    });

    // Send-Style density zoom (A- / A+) & 2-way FromName header sync
    if (isSendLayout) {
      const shellEl = document.getElementById("sp-runner-shell");
      const scaleLbl = document.getElementById("sp-scale-lbl");
      let spScale = parseFloat(localStorage.getItem("pmta_sp_scale") || "1") || 1;
      spScale = Math.min(1.25, Math.max(0.8, spScale));
      const applySpScale = () => {
        if (shellEl) shellEl.style.setProperty("--sp-scale", String(spScale));
        if (scaleLbl) scaleLbl.textContent = `${Math.round(spScale * 100)}%`;
        try { localStorage.setItem("pmta_sp_scale", String(spScale)); } catch {}
      };
      applySpScale();
      document.getElementById("sp-scale-down")?.addEventListener("click", () => {
        spScale = Math.max(0.8, Math.round((spScale - 0.05) * 100) / 100);
        applySpScale();
      });
      document.getElementById("sp-scale-up")?.addEventListener("click", () => {
        spScale = Math.min(1.25, Math.round((spScale + 0.05) * 100) / 100);
        applySpScale();
      });

      const fromNameInp = document.getElementById("sp-from-name-input");
      if (fromNameInp && hdrEl) {
        let syncingFromName = false;
        const pullFromHeader = () => {
          if (syncingFromName) return;
          fromNameInp.value = extractHeaderFromName(hdrEl.value);
        };
        pullFromHeader();
        hdrEl.addEventListener("input", pullFromHeader);
        fromNameInp.addEventListener("input", () => {
          syncingFromName = true;
          hdrEl.value = applyHeaderFromName(hdrEl.value, fromNameInp.value);
          userEditedHeader = true;
          scheduleHeaderLint();
          syncingFromName = false;
        });
      }
    }

    const getPtStudioCtx = () => ({
      fromName: extractHeaderFromName(hdrEl?.value || ""),
      subject: document.getElementById("pt-subject")?.value || "",
      body: bodyEl?.value || "",
    });

    const applyPtStudioResult = (applyTarget, val) => {
      if (applyTarget === "body") {
        if (bodyEl) bodyEl.value = val;
        if (bodyMode === "text" && /<[a-zA-Z!/]|&#/.test(String(val || ""))) {
          document.querySelector('.pt-bmode[data-mode="html"]')?.click();
          toast("Applied changes to Test Body (switched Body Mode to Html)");
        } else {
          toast("Applied changes to Test Body");
        }
      } else if (applyTarget === "from_name") {
        if (hdrEl) {
          hdrEl.value = applyHeaderFromName(hdrEl.value, val);
          hdrEl.dispatchEvent(new Event("input"));
        }
        toast("Updated FromName in Header Format");
      } else {
        const el = document.getElementById("pt-subject");
        if (el) el.value = val;
        toast("Applied Subject");
      }
    };

    const openPtStudio = (target, label, undoKey) => {
      if (!window.EmailToolsModal) return toast("Email Tools unavailable — refresh page (Ctrl+F5)", "err");
      const ctx = getPtStudioCtx();
      const initialValue = target === "body" ? ctx.body : (target === "from_name" ? ctx.fromName : ctx.subject);
      window.EmailToolsModal.open({
        target,
        label,
        initialValue,
        context: ctx,
        undoKey,
        onApply: (val, meta) => applyPtStudioResult(meta?.applyTarget || target, val),
      });
    };

    document.getElementById("pt-body-email-tools")?.addEventListener("click", () => openPtStudio("body", "Test Body", "pt-body"));
    const getBodyStudioCtx = () => ({
      getBodyEl: () => document.getElementById("pt-body"),
      setBody: (val, { ensureHtml = false, saveUndo = true } = {}) => {
        const bEl = document.getElementById("pt-body");
        if (!bEl) return;
        if (saveUndo && bEl.value && bEl.value !== val) {
          preConvertBodyHtml = bEl.value;
          document.getElementById("pt-convert-creative-undo")?.classList.remove("hidden");
        }
        bEl.value = String(val ?? "");
        if (ensureHtml && bodyMode === "text" && /<[a-zA-Z!/]|&#/.test(bEl.value)) {
          document.querySelector('.pt-bmode[data-mode="html"]')?.click();
        }
        updateCreativeDetectPill();
      },
      getLinkType: () => document.getElementById("pt-link-type")?.value || "routing",
      getRedirectDomains: () => parseRedirDomains(),
      getSelectedOffer: () => getSelectedOfferObj(),
      getOfferAssets: () => offerAssetsState || {},
      getSelectedStorageFile: () => selectedStorageFile || null,
      getMetaLabel: () => {
        const off = getSelectedOfferObj();
        const crSel = document.getElementById("pt-offer-creative");
        const crLbl = crSel && crSel.value ? (crSel.options[crSel.selectedIndex]?.textContent || "") : "";
        return [off ? `#${off.external_offer_id || off.id} ${off.name}` : "", crLbl].filter(Boolean).join(" · ");
      },
    });
    document.getElementById("pt-body-tracking-tpl")?.addEventListener("click", () => window.PulseBodyStudio?.loadTrackingTemplate(getBodyStudioCtx()));
    document.getElementById("pt-body-preview")?.addEventListener("click", () => window.PulseBodyStudio?.openBodyPreview(getBodyStudioCtx()));
    document.getElementById("pt-body-source")?.addEventListener("click", () => window.PulseBodyStudio?.openBodySource(getBodyStudioCtx()));
    document.getElementById("pt-body-links")?.addEventListener("click", () => window.PulseBodyStudio?.openGeneratedLinks(getBodyStudioCtx()));
    document.getElementById("pt-body-html2img")?.addEventListener("click", () => window.PulseBodyStudio?.openHtmlToImage(getBodyStudioCtx()));
    const openPtBodyTransform = (tab) => { /* BTS_PULSE_HANDLERS */
      if (!window.BodyTransformStudio) return toast("Body HTML Studio unavailable — refresh page (Ctrl+F5)", "err");
      window.BodyTransformStudio.open({
        tab,
        undoKey: "pt-body-transform",
        tools: {
          emailTools: () => document.getElementById("pt-body-email-tools")?.click(),
          template: () => document.getElementById("pt-body-tracking-tpl")?.click(),
          links: () => document.getElementById("pt-body-links")?.click(),
          html2img: () => document.getElementById("pt-body-html2img")?.click(),
        },
        getHtml: () => document.getElementById("pt-body")?.value || "",
        onApply: (val) => {
          const el = document.getElementById("pt-body");
          if (el) {
            el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
        },
      });
    };
    document.getElementById("pt-body-css-inliner")?.addEventListener("click", () => openPtBodyTransform("inliner"));
    document.getElementById("pt-body-hex-encoder")?.addEventListener("click", () => openPtBodyTransform("hex"));
    document.getElementById("pt-body-img-remover")?.addEventListener("click", () => openPtBodyTransform("images"));
    document.getElementById("pt-body-img2html")?.addEventListener("click", () => openPtBodyTransform("img2html"));
    document.getElementById("pt-body-translate")?.addEventListener("click", () => openPtBodyTransform("translate"));
    document.getElementById("pt-body-open-studio")?.addEventListener("click", () => openPtBodyTransform("inliner"));
    document.getElementById("pt-body-lint-pill")?.addEventListener("click", () => openPtBodyTransform("inliner"));
    (() => {
      const pBtn = document.getElementById("pt-body-preset-btn");
      const pMenu = document.getElementById("pt-body-preset-menu");
      const mBtn = document.getElementById("pt-body-more-btn");
      const mMenu = document.getElementById("pt-body-more-menu");
      const closeMenus = () => { pMenu?.classList.remove("open"); mMenu?.classList.remove("open"); };
      const renderPresets = () => {
        if (!pMenu) return;
        const list = window.BodyTransformStudio?.getSavedPresets ? window.BodyTransformStudio.getSavedPresets() : [];
        pMenu.innerHTML = '<div class="pt-bs2-menu-hdr">1-Click Pipeline Presets</div>' + list.map((pr) =>
          `<button type="button" class="pt-bs2-mitem" data-pt-preset="${esc(pr.key)}">⭐ ${esc(pr.name)}</button>`
        ).join("") + '<div class="pt-bs2-menu-hdr">Customize</div><button type="button" class="pt-bs2-mitem" data-pt-preset="__open__">✨ Open Body Studio…</button>';
        pMenu.querySelectorAll("[data-pt-preset]").forEach((b) => {
          b.addEventListener("click", () => {
            closeMenus();
            const k = b.dataset.ptPreset;
            if (k === "__open__") { openPtBodyTransform("inliner"); return; }
            window.BodyTransformStudio?.runPreset(k, {
              undoKey: "pt-body-transform",
              getHtml: () => document.getElementById("pt-body")?.value || "",
              onApply: (val) => {
                const ta = document.getElementById("pt-body");
                if (ta) { ta.value = val; ta.dispatchEvent(new Event("input", { bubbles: true })); }
              },
            });
          });
        });
      };
      pBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        mMenu?.classList.remove("open");
        renderPresets();
        pMenu?.classList.toggle("open");
      });
      mBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        pMenu?.classList.remove("open");
        mMenu?.classList.toggle("open");
      });
      mMenu?.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => closeMenus()));
      if (!window._ptBs2DocBound) {
        window._ptBs2DocBound = true;
        document.addEventListener("click", () => {
          document.querySelectorAll(".pt-bs2-menu.open").forEach((x) => x.classList.remove("open"));
        });
      }
      const refreshOuterLint = () => {
        const pill = document.getElementById("pt-body-lint-pill");
        const ta = document.getElementById("pt-body");
        if (!pill || !ta || !window.BodyTransformStudio?.lintSummary) return;
        const s = window.BodyTransformStudio.lintSummary(ta.value || "");
        if (s.empty) { pill.textContent = "Empty"; pill.className = "pt-bs2-lint"; return; }
        if (s.issues === 0) { pill.textContent = `✓ Clean (${s.kb.toFixed(1)} KB)`; pill.className = "pt-bs2-lint ok"; }
        else { pill.textContent = `⚠ ${s.issues} tip${s.issues > 1 ? "s" : ""}`; pill.className = "pt-bs2-lint warn"; }
      };
      document.getElementById("pt-body")?.addEventListener("input", refreshOuterLint);
      setTimeout(refreshOuterLint, 200);
    })();
    document.getElementById("pt-body-pipeline")?.addEventListener("click", () => {
      if (!window.BodyTransformStudio) return toast("Body Studio is loading — refresh the page.", "err");
      window.BodyTransformStudio.open({
        tab: "hex",
        autoRunPipeline: true,
        getHtml: () => document.getElementById("pt-body")?.value || "",
        setHtml: (h) => {
          const ta = document.getElementById("pt-body");
          if (ta) { ta.value = h; ta.dispatchEvent(new Event("input", { bubbles: true })); }
          toast("Applied Full Pipeline (Strip Img → Inline CSS → Hex) to Body!");
        },
      });
    });
    document.getElementById("pt-seeds-all")?.addEventListener("click", () => {
      document.querySelectorAll(".pt-saved-mb").forEach((c) => { c.checked = true; });
    });
    document.getElementById("pt-seeds-none")?.addEventListener("click", () => {
      document.querySelectorAll(".pt-saved-mb").forEach((c) => { c.checked = false; });
    });
    document.getElementById("pt-body-ai-audit")?.addEventListener("click", () => {
      if (window.AIAgentDrawer?.auditSendPage) window.AIAgentDrawer.auditSendPage();
      else toast("AI Agent Copilot unavailable — refresh page (Ctrl+F5)", "err");
    });
    document.getElementById("pt-subj-email-tools")?.addEventListener("click", () => openPtStudio("subject", "Test Subject", "pt-subject"));
    document.getElementById("pt-from-email-tools")?.addEventListener("click", () => openPtStudio("from_name", "Header FromName", "pt-from-name"));

    // --- Affiliate Networks, Searchable Offer Combobox, Link Types (incl. R2) & Redirect Domain Placeholder ---
    const STORAGE_LT_SET = new Set(["gcs", "s3", "azure", "r2", "digitalocean", "hubspot"]);
    let offerSearchTimer = null;

    const parseRedirDomains = () => {
      const raw = (document.getElementById("pt-redir-domains")?.value || "");
      const seen = new Set();
      const out = [];
      raw.split(/[\r\n,;]+/).forEach((ln) => {
        const d = ln.trim().replace(/^https?:\/\//i, "").split("/")[0].trim().replace(/\.+$/, "");
        if (d && !seen.has(d.toLowerCase())) {
          seen.add(d.toLowerCase());
          out.push(d);
        }
      });
      return out;
    };

    // --- Multi-Tab Placeholders ([placeholder1], [placeholder2], ...) ---
    const PT_PH_STORE_KEY = "pmta_pulse_placeholders_v1";
    let ptPhPanels = [{ rotation: 1, combination: false, text: "" }];
    let ptPhActive = 0;
    try {
      const savedPh = JSON.parse(localStorage.getItem(PT_PH_STORE_KEY) || "null");
      if (Array.isArray(savedPh) && savedPh.length) {
        ptPhPanels = savedPh.slice(0, 10).map((p) => ({
          rotation: Math.max(1, Number(p?.rotation) || 1),
          combination: Boolean(p?.combination),
          text: String(p?.text || ""),
        }));
      }
    } catch (_) {}

    const savePtPhState = () => {
      const cur = ptPhPanels[ptPhActive];
      if (!cur) return;
      const ta = document.getElementById("pt-ph-textarea");
      const rotEl = document.getElementById("pt-ph-rot");
      const comboEl = document.getElementById("pt-ph-combo");
      if (ta) cur.text = ta.value;
      if (rotEl) cur.rotation = Math.max(1, Number(rotEl.value) || 1);
      if (comboEl) cur.combination = Boolean(comboEl.checked);
      try { localStorage.setItem(PT_PH_STORE_KEY, JSON.stringify(ptPhPanels)); } catch (_) {}
    };

    const countPhLines = (txt) => String(txt || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).length;

    const renderPtPhPanel = () => {
      const tabsEl = document.getElementById("pt-ph-tabs");
      const ta = document.getElementById("pt-ph-textarea");
      const rotEl = document.getElementById("pt-ph-rot");
      const comboEl = document.getElementById("pt-ph-combo");
      const tagEl = document.getElementById("pt-ph-active-tag");
      const badgeEl = document.getElementById("pt-ph-badge");
      const insBtn = document.getElementById("pt-ph-insert-btn");
      const remBtn = document.getElementById("pt-ph-remove");
      const addBtn = document.getElementById("pt-ph-add");
      if (!tabsEl || !ta) return;

      if (ptPhActive >= ptPhPanels.length) ptPhActive = Math.max(0, ptPhPanels.length - 1);
      const cur = ptPhPanels[ptPhActive] || { rotation: 1, combination: false, text: "" };
      const slotNum = ptPhActive + 1;
      const tagStr = `[placeholder${slotNum}]`;

      tabsEl.innerHTML = ptPhPanels.map((p, i) => {
        const cnt = countPhLines(p.text);
        return `<button type="button" class="pt-ph-tab ${i === ptPhActive ? "active" : ""}" data-pt-ph-idx="${i}">Placeholder ${i + 1}${cnt ? ` <span class="pt-ph-cnt">${cnt}</span>` : ""}</button>`;
      }).join("");

      tabsEl.querySelectorAll("[data-pt-ph-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextIdx = Number(btn.dataset.ptPhIdx);
          if (Number.isNaN(nextIdx) || nextIdx === ptPhActive) return;
          savePtPhState();
          ptPhActive = nextIdx;
          renderPtPhPanel();
        });
      });

      ta.value = cur.text || "";
      ta.placeholder = `Paste values (one per line) for ${tagStr}\nvalue1\nvalue2`;
      if (rotEl) {
        rotEl.value = String(cur.rotation || 1);
        rotEl.disabled = Boolean(cur.combination);
      }
      if (comboEl) comboEl.checked = Boolean(cur.combination);
      if (tagEl) tagEl.textContent = tagStr;
      if (insBtn) insBtn.textContent = `+ Insert ${tagStr}`;
      if (remBtn) remBtn.disabled = ptPhPanels.length <= 1;
      if (addBtn) addBtn.disabled = ptPhPanels.length >= 10;
      const curLines = countPhLines(cur.text);
      const totalLines = ptPhPanels.reduce((s, p) => s + countPhLines(p.text), 0);
      if (badgeEl) {
        badgeEl.textContent = ptPhPanels.length > 1
          ? `${curLines} line(s) · ${totalLines} total`
          : `${curLines} line(s)`;
      }
    };

    const collectPlaceholderGroups = () => {
      savePtPhState();
      const groups = ptPhPanels.map((p, idx) => ({
        index: idx + 1,
        rotation: Math.max(1, Number(p.rotation) || 1),
        combination: Boolean(p.combination),
        values: String(p.text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      }));
      return groups.some((g) => g.values.length > 0) ? groups : [];
    };

    document.getElementById("pt-ph-textarea")?.addEventListener("input", () => {
      savePtPhState();
      const badgeEl = document.getElementById("pt-ph-badge");
      const curLines = countPhLines(ptPhPanels[ptPhActive]?.text);
      const totalLines = ptPhPanels.reduce((s, p) => s + countPhLines(p.text), 0);
      if (badgeEl) {
        badgeEl.textContent = ptPhPanels.length > 1 ? `${curLines} line(s) · ${totalLines} total` : `${curLines} line(s)`;
      }
      const activeTab = document.querySelector(`#pt-ph-tabs [data-pt-ph-idx="${ptPhActive}"]`);
      if (activeTab) {
        activeTab.innerHTML = `Placeholder ${ptPhActive + 1}${curLines ? ` <span class="pt-ph-cnt">${curLines}</span>` : ""}`;
      }
    });
    document.getElementById("pt-ph-rot")?.addEventListener("input", () => savePtPhState());
    document.getElementById("pt-ph-combo")?.addEventListener("change", () => {
      savePtPhState();
      const rotEl = document.getElementById("pt-ph-rot");
      if (rotEl) rotEl.disabled = Boolean(document.getElementById("pt-ph-combo")?.checked);
    });
    document.getElementById("pt-ph-add")?.addEventListener("click", () => {
      if (ptPhPanels.length >= 10) return;
      savePtPhState();
      ptPhPanels.push({ rotation: 1, combination: false, text: "" });
      ptPhActive = ptPhPanels.length - 1;
      renderPtPhPanel();
      document.getElementById("pt-ph-textarea")?.focus();
    });
    document.getElementById("pt-ph-remove")?.addEventListener("click", () => {
      if (ptPhPanels.length <= 1) return;
      savePtPhState();
      ptPhPanels.splice(ptPhActive, 1);
      ptPhActive = Math.min(ptPhActive, ptPhPanels.length - 1);
      renderPtPhPanel();
    });
    document.getElementById("pt-ph-insert-btn")?.addEventListener("click", () => {
      const tagStr = `[placeholder${ptPhActive + 1}]`;
      const bodyEl = document.getElementById("pt-body");
      if (!bodyEl) return;
      const start = bodyEl.selectionStart ?? bodyEl.value.length;
      const end = bodyEl.selectionEnd ?? bodyEl.value.length;
      bodyEl.value = bodyEl.value.slice(0, start) + tagStr + bodyEl.value.slice(end);
      bodyEl.focus();
      try { bodyEl.setSelectionRange(start + tagStr.length, start + tagStr.length); } catch (_) {}
      bodyEl.dispatchEvent(new Event("input", { bubbles: true }));
      toast(`Inserted ${tagStr} into Body`);
    });
    renderPtPhPanel();

    const getSelectedOfferObj = () => selectedOffer;

    const syncOfferDisplay = () => {
      const disp = document.getElementById("pt-offer-display");
      const clr = document.getElementById("pt-offer-clear");
      if (!disp) return;
      if (selectedOffer) {
        const oid = selectedOffer.external_offer_id || selectedOffer.id;
        disp.textContent = `#${oid} — ${selectedOffer.name}`;
        disp.style.color = "var(--text)";
        disp.style.fontWeight = "600";
        clr?.classList.remove("hidden");
      } else {
        disp.textContent = "-- Optional: Select Offer for [url] / [unsub] / [open] --";
        disp.style.color = "var(--text-muted)";
        disp.style.fontWeight = "400";
        clr?.classList.add("hidden");
      }
    };

    const stripCreativeGeoQuery = (html) => {
      const src = String(html || "");
      if (!src || (!src.includes("?") && !src.includes("&"))) return src;
      return src.replace(
        /(\[(?:open|url|unsub|optout|tracking_link)\])([?&])(?:GEO|CC|COUNTRY|[A-Z]{2})(?=[\s"'<>&#)]|$)/gi,
        "$1"
      );
    };

    const analyzeBodyLinksAndImages = (html) => {
      const src = String(html || "");
      let extLinks = 0;
      let extImgs = 0;
      let legacyImgs = 0;
      let appLinks = 0;
      const hrefRe = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
      let m;
      while ((m = hrefRe.exec(src)) !== null) {
        const v = String(m[1] != null ? m[1] : (m[2] || "")).trim();
        const low = v.toLowerCase();
        if (!v || low.startsWith("#") || low.startsWith("mailto:") || low.startsWith("tel:") || low.startsWith("javascript:")) continue;
        if (low.includes("[url]") || low.includes("[unsub]") || low.includes("[optout]") || low.includes("[tracking_link]")) {
          appLinks += 1;
        } else if (low.startsWith("http://") || low.startsWith("https://") || low.startsWith("//") || /^\{\{[^}]+\}\}$/.test(v)) {
          extLinks += 1;
        }
      }
      const imgRe = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
      while ((m = imgRe.exec(src)) !== null) {
        const v = String(m[1] != null ? m[1] : (m[2] || "")).trim();
        const low = v.toLowerCase();
        if (!v || low.includes("[open]")) continue;
        if (/^https:\/\/\[redirect\]\/(?:(?:offer|unsub|optout)_)?[a-f0-9]{16,32}\.(?:png|jpe?g|gif|webp)$/i.test(v)) continue;
        if (low.includes("[an_") || low.includes("[domain]/") || low.includes("/uploads/images/") || low.includes("[placeholder1]")) {
          legacyImgs += 1;
        } else if (low.startsWith("http://") || low.startsWith("https://") || low.startsWith("//") || low.startsWith("data:image/")) {
          extImgs += 1;
        }
      }
      return { extLinks, extImgs, legacyImgs, appLinks };
    };

    const updateCreativeDetectPill = () => {
      const pill = document.getElementById("pt-creative-detect-pill");
      const raw = document.getElementById("pt-body")?.value || "";
      const info = analyzeBodyLinksAndImages(raw);
      const totalImgTodo = info.extImgs + info.legacyImgs;
      if (pill) {
        if (!selectedOffer && !info.extLinks && !totalImgTodo) {
          pill.classList.add("hidden");
        } else if (info.extLinks > 0 || totalImgTodo > 0) {
          const parts = [];
          if (info.extLinks > 0) parts.push(`${info.extLinks} affiliate link${info.extLinks === 1 ? "" : "s"}`);
          if (info.extImgs > 0) parts.push(`${info.extImgs} external img${info.extImgs === 1 ? "" : "s"}`);
          if (info.legacyImgs > 0) parts.push(`${info.legacyImgs} legacy img${info.legacyImgs === 1 ? "" : "s"}`);
          pill.textContent = `Detected: ${parts.join(" · ")}`;
          pill.className = "pt-detect-pill warn";
        } else if (info.appLinks > 0) {
          pill.textContent = `✓ App links ready (${info.appLinks})`;
          pill.className = "pt-detect-pill ok";
        } else {
          pill.classList.add("hidden");
        }
      }
    };

    const resetOfferAssetsUi = () => {
      offerAssetsReqSeq += 1;
      offerAssetsState = { offerId: null, creatives: [], subjects: [], fromNames: [], source: "" };
      const row = document.getElementById("pt-offer-assets-row");
      const badge = document.getElementById("pt-offer-assets-badge");
      const crSel = document.getElementById("pt-offer-creative");
      const subSel = document.getElementById("pt-offer-subject");
      const fnSel = document.getElementById("pt-offer-from-name");
      row?.classList.add("hidden");
      if (badge) { badge.textContent = "Select an offer"; badge.className = "badge badge-gray"; }
      if (crSel) { crSel.innerHTML = `<option value="">Select an Offer Creative ...</option>`; crSel.disabled = true; }
      if (subSel) { subSel.innerHTML = `<option value="">Select an Offer Subject ...</option>`; subSel.disabled = true; }
      if (fnSel) { fnSel.innerHTML = `<option value="">Select an Offer From Name ...</option>`; fnSel.disabled = true; }
      updateCreativeDetectPill();
    };

    const fillPulseAssetSelect = (elId, items, placeholder) => {
      const el = document.getElementById(elId);
      if (!el) return;
      const list = Array.isArray(items) ? items : [];
      if (!list.length) {
        el.innerHTML = `<option value="">${esc(placeholder)}</option>`;
        el.disabled = true;
        return;
      }
      el.innerHTML = `<option value="">${esc(placeholder)} (${list.length})</option>` + list.map((it, idx) => {
        const val = typeof it === "string" ? it : String(it.id != null ? it.id : (it.text || it.name || idx));
        const label = typeof it === "string" ? it : String(it.name || it.text || `Item ${idx + 1}`);
        return `<option value="${esc(val)}">${esc(label)}</option>`;
      }).join("");
      el.disabled = false;
    };

    const applySelectedOfferCreative = ({ silent = false } = {}) => {
      const crSel = document.getElementById("pt-offer-creative");
      const bodyInput = document.getElementById("pt-body");
      if (!crSel?.value || !bodyInput) return;
      const pick = (offerAssetsState.creatives || []).find((c) => String(c.id) === String(crSel.value));
      if (!pick) return;
      if (pick.html) {
        const cleaned = stripCreativeGeoQuery(pick.html);
        if (bodyInput.value && bodyInput.value !== cleaned) {
          preConvertBodyHtml = bodyInput.value;
          document.getElementById("pt-convert-creative-undo")?.classList.remove("hidden");
        }
        bodyInput.value = cleaned;
        if (bodyMode === "text" && /<[a-zA-Z!/]|&#/.test(cleaned)) {
          document.querySelector('.pt-bmode[data-mode="html"]')?.click();
        }
        const sumEl = document.getElementById("pt-convert-summary");
        sumEl?.classList.add("hidden");
        updateCreativeDetectPill();
        if (!silent) toast(`Loaded creative "${pick.name || pick.id}" into Test Body`);
      } else if (!silent) {
        toast("Selected creative has no HTML content", "err");
      }
      if (pick.from_name) {
        const txt = String(pick.from_name).trim();
        const fnSel = document.getElementById("pt-offer-from-name");
        if (fnSel && txt && !Array.from(fnSel.options).some((o) => o.textContent.trim().toLowerCase() === txt.toLowerCase())) {
          const opt = document.createElement("option");
          opt.value = txt;
          opt.textContent = txt;
          fnSel.insertBefore(opt, fnSel.options[1] || null);
          fnSel.disabled = false;
        }
      }
      if (pick.subject) {
        const txt = String(pick.subject).trim();
        const subSel = document.getElementById("pt-offer-subject");
        if (subSel && txt && !Array.from(subSel.options).some((o) => o.textContent.trim().toLowerCase() === txt.toLowerCase())) {
          const opt = document.createElement("option");
          opt.value = txt;
          opt.textContent = txt;
          subSel.insertBefore(opt, subSel.options[1] || null);
          subSel.disabled = false;
        }
      }
    };

    const loadOfferSendAssets = async (offerObj, { refresh = false, preserveBody = false } = {}) => {
      if (!offerObj || !offerObj.id) {
        resetOfferAssetsUi();
        return;
      }
      const seq = ++offerAssetsReqSeq;
      const row = document.getElementById("pt-offer-assets-row");
      const badge = document.getElementById("pt-offer-assets-badge");
      const crSel = document.getElementById("pt-offer-creative");
      const refBtn = document.getElementById("pt-offer-assets-refresh");
      row?.classList.remove("hidden");
      if (badge) { badge.textContent = "Loading creatives…"; badge.className = "badge badge-blue"; }
      if (crSel) { crSel.innerHTML = `<option value="">Loading creatives…</option>`; crSel.disabled = true; }
      if (refBtn) refBtn.disabled = true;

      try {
        const qs = refresh ? "?refresh=1" : "";
        const data = await API.get(`/api/source/offers/${encodeURIComponent(offerObj.id)}/send-assets${qs}`);
        if (seq !== offerAssetsReqSeq) return; // stale response from previous selection
        const crs = Array.isArray(data.creatives) ? data.creatives : [];
        const subs = Array.isArray(data.subjects) ? data.subjects : [];
        const fns = Array.isArray(data.fromNames) ? data.fromNames : [];
        offerAssetsState = {
          offerId: offerObj.id,
          creatives: crs,
          subjects: subs,
          fromNames: fns,
          source: data.source || "",
          destinationUrl: data.destinationUrl || "",
          unsubUrl: data.unsubUrl || data.optoutUrl || "",
        };
        fillPulseAssetSelect("pt-offer-creative", crs, "Select an Offer Creative ...");
        fillPulseAssetSelect("pt-offer-subject", subs, "Select an Offer Subject ...");
        fillPulseAssetSelect("pt-offer-from-name", fns, "Select an Offer From Name ...");

        if (badge) {
          const bits = [
            `${crs.length} creative${crs.length === 1 ? "" : "s"}`,
            subs.length ? `${subs.length} subject${subs.length === 1 ? "" : "s"}` : "",
            fns.length ? `${fns.length} from${fns.length === 1 ? "" : "s"}` : "",
          ].filter(Boolean);
          badge.textContent = bits.join(" · ") || "No creatives";
          badge.className = crs.length ? "badge badge-green" : "badge badge-gray";
        }

        if (!crs.length) {
          const warnMsg = data.cakeError || data.everflowError || data.hitpathError || data.hint || "No creatives found for this offer";
          toast(warnMsg, "err");
        } else {
          const pick = crs.find((c) => c && c.html) || crs[0];
          if (pick && crSel) {
            crSel.value = String(pick.id);
            if (!preserveBody) applySelectedOfferCreative({ silent: false });
          }
        }
        if ((data.cakeError || data.everflowError || data.hitpathError) && crs.length) {
          toast(`Creatives warning: ${data.cakeError || data.everflowError || data.hitpathError}`, "err");
        }
      } catch (err) {
        if (seq !== offerAssetsReqSeq) return;
        if (badge) { badge.textContent = "Load failed"; badge.className = "badge badge-red"; }
        fillPulseAssetSelect("pt-offer-creative", [], "Failed to load creatives");
        toast(`Offer creatives: ${err.message || "load failed"}`, "err");
      } finally {
        if (seq === offerAssetsReqSeq && refBtn) refBtn.disabled = false;
        updateCreativeDetectPill();
      }
    };

    const runConvertCreative = async () => {
      const bodyInput = document.getElementById("pt-body");
      const rawHtml = String(bodyInput?.value || "");
      if (!rawHtml.trim()) {
        toast("Test Body is empty — select an offer creative or paste HTML first", "err");
        return;
      }
      const btnMain = document.getElementById("pt-convert-creative-btn");
      const btnTop = document.getElementById("pt-oa-convert-btn");
      const sumEl = document.getElementById("pt-convert-summary");
      const origMain = btnMain ? btnMain.innerHTML : "";
      const origTop = btnTop ? btnTop.innerHTML : "";
      if (btnMain) { btnMain.disabled = true; btnMain.innerHTML = "&#9203; Converting &amp; Uploading Images…"; }
      if (btnTop) { btnTop.disabled = true; btnTop.innerHTML = "&#9203; Converting &amp; Uploading…"; }

      try {
        const res = await API.post("/api/creative/convert", {
          html: rawHtml,
          offer_id: selectedOffer ? Number(selectedOffer.id) : null,
          click_template: "https://[redirect]/[url]",
          unsub_template: "https://[redirect]/[unsub]",
          open_template: "https://[redirect]/[open]",
          image_template: "https://[redirect]/{stored_name}",
          convert_links: true,
          convert_unsub: true,
          mirror_images: true,
        });
        if (!res || !res.ok) {
          throw new Error((res && res.error) || "Conversion failed");
        }
        const st = res.stats || {};
        const totalChanges =
          (st.click_links_converted || 0) +
          (st.unsub_links_converted || 0) +
          (st.open_pixels_converted || 0) +
          (st.images_replaced_total || 0);

        if (res.html && res.html !== rawHtml) {
          preConvertBodyHtml = rawHtml;
          bodyInput.value = res.html;
          document.getElementById("pt-convert-creative-undo")?.classList.remove("hidden");
          if (bodyMode === "text" && /<[a-zA-Z!/]|&#/.test(res.html)) {
            document.querySelector('.pt-bmode[data-mode="html"]')?.click();
          }
        }
        updateCreativeDetectPill();

        const parts = [];
        if (st.click_links_converted) parts.push(`<strong>${st.click_links_converted}</strong> click &rarr; <code>https://[redirect]/[url]</code>`);
        if (st.unsub_links_converted) parts.push(`<strong>${st.unsub_links_converted}</strong> unsub &rarr; <code>https://[redirect]/[unsub]</code>`);
        if (st.open_pixels_converted) parts.push(`<strong>${st.open_pixels_converted}</strong> open pixel &rarr; <code>https://[redirect]/[open]</code>`);
        if (st.images_replaced_total) {
          const syncNote = st.worker_servers_synced
            ? ` · synced to ${st.worker_servers_synced} server${st.worker_servers_synced === 1 ? "" : "s"}`
            : "";
          parts.push(`<strong>${st.images_replaced_total}</strong> image${st.images_replaced_total === 1 ? "" : "s"} hosted on server${syncNote}`);
        }
        const warns = Array.isArray(res.warnings) ? res.warnings : [];
        const imgs = Array.isArray(res.images) ? res.images : [];

        if (sumEl) {
          const headMsg = totalChanges > 0
            ? `&#10003; Converted: ${parts.join(" &nbsp;|&nbsp; ")}`
            : `&#10003; Already using app links &amp; server images — nothing left to convert.`;
          const detailItems = [
            ...imgs.map((im) => {
              if (im.status === "failed") return `<li style="color:#d97706;">&#9888; Image failed (${esc(im.error || "error")}): <code>${esc(im.original_url)}</code></li>`;
              return `<li>&#128444; <code>${esc(im.original_url)}</code> &rarr; <code>${esc(im.new_url)}</code> <span style="opacity:0.75;">(${esc(im.status)}${im.size_bytes ? `, ${(im.size_bytes / 1024).toFixed(1)} KB` : ""})</span></li>`;
            }),
            ...warns.map((w) => `<li style="color:#d97706;">&#9888; ${esc(w)}</li>`),
          ];
          const detailsHtml = detailItems.length
            ? `<details class="pt-conv-details"><summary>View image &amp; conversion details (${detailItems.length})</summary><ul>${detailItems.join("")}</ul></details>`
            : "";
          sumEl.className = `pt-conv-banner${warns.length ? " has-warn" : ""}`;
          sumEl.innerHTML = `
            <div class="pt-conv-banner-top">
              <div>${headMsg}</div>
              <button type="button" id="pt-conv-banner-close" style="border:none;background:transparent;color:var(--text-muted);cursor:pointer;font-size:15px;line-height:1;padding:0 4px;" title="Dismiss">&times;</button>
            </div>
            ${detailsHtml}
          `;
          document.getElementById("pt-conv-banner-close")?.addEventListener("click", () => sumEl.classList.add("hidden"));
        }

        if (totalChanges > 0) {
          toast(`Converted ${st.click_links_converted || 0} click, ${st.unsub_links_converted || 0} unsub, ${st.images_replaced_total || 0} image(s)`);
        } else {
          toast("Creative already uses app links & hosted images");
        }
      } catch (err) {
        toast(`Convert failed: ${err.message || err}`, "err");
      } finally {
        if (btnMain) { btnMain.disabled = false; btnMain.innerHTML = origMain; }
        if (btnTop) { btnTop.disabled = false; btnTop.innerHTML = origTop; }
      }
    };

    const updateRedirAndPreview = () => {
      const rdoms = parseRedirDomains();
      const isCombo = Boolean(document.getElementById("pt-redir-combo")?.checked);
      const badgeEl = document.getElementById("pt-redir-badge");
      if (badgeEl) {
        if (!rdoms.length) badgeEl.textContent = "0 redirect domain(s)";
        else badgeEl.textContent = `${rdoms.length} redirect domain(s) · ${isCombo ? `Combination ON (×${rdoms.length})` : "Rotate"}`;
      }
      const prevEl = document.getElementById("pt-link-preview");
      if (prevEl) {
        const off = getSelectedOfferObj();
        const lt = document.getElementById("pt-link-type")?.value || "routing";
        const host = rdoms[0] || "[domain]";
        const oid = off ? (off.external_offer_id || off.id) : "0";
        if (STORAGE_LT_SET.has(lt)) {
          if (selectedStorageFile && selectedStorageFile.url) {
            const sample = selectedStorageFile.mode === "router"
              ? `${selectedStorageFile.url}#u=http%3A%2F%2F${host}%2Fcl%2F0_mt%2F${oid}%2F...`
              : `${selectedStorageFile.url}#<encrypted_offer_${oid}>__`;
            prevEl.textContent = `Preview: ${sample}`;
          } else {
            prevEl.textContent = "Select a Storage HTML file above to build file links.";
          }
        } else if (off || rdoms.length) {
          const sampleMap = {
            attr_based: `http://${host}/?c=<base64_offer_${oid}>`,
            attr_hex: `http://${host}/?c=h1<hex_offer_${oid}>`,
            encrypted_routing: `http://${host}/<base64_offer_${oid}>__`,
            hex_routing: `http://${host}/h1<hex_lower_offer_${oid}>_`,
            hex_upper_routing: `http://${host}/H2<HEX_UPPER_OFFER_${oid}>_`,
            base32_routing: `http://${host}/b3<base32_offer_${oid}>_`,
            base36_routing: `http://${host}/z4<base36_offer_${oid}>_`,
            segmented_slug: `http://${host}/s5-8f3a9c12-4e7b-a10d-<offer_${oid}>_`,
            compact_routing: `http://${host}/k6<short_offer_${oid}>_`,
          };
          const sample = sampleMap[lt] || `http://${host}/cl/0_mt/${oid}/0/0/0/<srv>`;
          prevEl.textContent = `Preview: ${sample}`;
        } else {
          prevEl.textContent = "";
        }
      }
    };

    const loadStorageHtmlForType = async (forceReload = false) => {
      const lt = document.getElementById("pt-link-type")?.value || "routing";
      const wrap = document.getElementById("pt-storage-file-wrap");
      const sel = document.getElementById("pt-storage-file");
      const st = document.getElementById("pt-storage-status");
      if (!wrap || !sel) return;
      const isStor = STORAGE_LT_SET.has(lt);
      wrap.classList.toggle("hidden", !isStor);
      if (!isStor) {
        selectedStorageFile = null;
        updateRedirAndPreview();
        return;
      }
      if (!forceReload && storageHtmlFiles.length && storageHtmlFiles[0]._provider === lt) {
        updateRedirAndPreview();
        return;
      }
      if (st) st.textContent = "Loading HTML files…";
      sel.innerHTML = `<option value="">Loading…</option>`;
      try {
        const res = await API.get(`/api/source/storage-html?provider=${encodeURIComponent(lt)}`);
        storageHtmlFiles = (res.files || []).map((f) => ({ ...f, _provider: lt }));
        if (st) st.textContent = `(${storageHtmlFiles.length} HTML file${storageHtmlFiles.length === 1 ? "" : "s"})`;
        if (!storageHtmlFiles.length) {
          sel.innerHTML = `<option value="">No .html redirect files found in ${lt.toUpperCase()} bucket</option>`;
          selectedStorageFile = null;
        } else {
          sel.innerHTML = storageHtmlFiles.map((f, idx) =>
            `<option value="${idx}">${esc(f.account_name ? `[${f.account_name}] ` : "")}${esc(f.bucket)} / ${esc(f.path)} (${esc(f.mode)})</option>`
          ).join("");
          selectedStorageFile = storageHtmlFiles[0];
          sel.value = "0";
        }
      } catch (err) {
        if (st) st.textContent = err.message || "Failed loading storage files";
        sel.innerHTML = `<option value="">Error loading files</option>`;
        selectedStorageFile = null;
      }
      updateRedirAndPreview();
    };

    const closeOfferPanel = () => {
      const panel = document.getElementById("pt-offer-panel");
      const trig = document.getElementById("pt-offer-trigger");
      panel?.classList.add("hidden");
      trig?.setAttribute("aria-expanded", "false");
    };

    const renderOfferList = (loadingMsg = "") => {
      const listEl = document.getElementById("pt-offer-list");
      const cntEl = document.getElementById("pt-offer-cnt");
      const netSel = document.getElementById("pt-aff-net");
      const qEl = document.getElementById("pt-offer-search");
      if (!listEl) return;
      if (loadingMsg) {
        listEl.innerHTML = `<div style="padding:10px;color:var(--text-muted);font-size:12px;">${esc(loadingMsg)}</div>`;
        return;
      }
      if (offersLoading && !affOffers.length) {
        if (cntEl) cntEl.textContent = "(loading…)";
        listEl.innerHTML = `<div style="padding:10px;color:var(--text-muted);font-size:12px;">Loading offers…</div>`;
        return;
      }
      const nid = netSel ? netSel.value : "";
      const rawQ = (qEl ? qEl.value : "").trim().toLowerCase();
      const idQ = rawQ.replace(/^#+/, "");
      const filtered = affOffers.filter((o) => {
        if (nid && String(o.network_id) !== String(nid)) return false;
        if (rawQ) {
          const ext = String(o.external_offer_id || "").toLowerCase();
          const iid = String(o.id || "").toLowerCase();
          const nm = String(o.name || "").toLowerCase();
          const net = String(o.network_name || "").toLowerCase();
          if (!nm.includes(rawQ) && !ext.includes(idQ) && !iid.includes(idQ) && !net.includes(rawQ)) {
            return false;
          }
        }
        return true;
      });
      if (cntEl) cntEl.textContent = `(${filtered.length})`;
      if (!filtered.length) {
        listEl.innerHTML = `<div style="padding:10px;color:var(--text-muted);font-size:12px;">No matching offers found.</div>`;
        return;
      }
      const curId = selectedOffer ? String(selectedOffer.id) : "";
      listEl.innerHTML = filtered.slice(0, 300).map((o) => {
        const oid = o.external_offer_id || o.id;
        const inactive = String(o.status || "active").toLowerCase() !== "active" ? " [inactive]" : "";
        const netTag = (!nid && o.network_name) ? `<span style="color:var(--info);font-weight:600;margin-right:4px;">[${esc(o.network_name)}]</span>` : "";
        const activeStyle = String(o.id) === curId ? "background:rgba(59,130,246,0.14);font-weight:600;" : "background:transparent;";
        return `
          <button type="button" class="pt-offer-opt" data-oid="${o.id}" style="display:block;width:100%;text-align:left;padding:6px 9px;border:none;border-radius:6px;color:var(--text);font-size:12.5px;cursor:pointer;line-height:1.35;${activeStyle}">
            ${netTag}<span class="mono" style="font-weight:600;color:var(--primary);">#${esc(oid)}</span> — ${esc(o.name)}${inactive ? `<span style="color:var(--text-muted);">${inactive}</span>` : ""}
          </button>
        `;
      }).join("") + (filtered.length > 300 ? `<div style="padding:6px 9px;font-size:11px;color:var(--text-muted);">Showing first 300 of ${filtered.length} — type ID or name above to narrow down.</div>` : "");
      listEl.querySelectorAll(".pt-offer-opt").forEach((btn) => {
        btn.onmouseenter = () => { if (btn.dataset.oid !== curId) btn.style.background = "var(--bg-subtle)"; };
        btn.onmouseleave = () => { if (btn.dataset.oid !== curId) btn.style.background = "transparent"; };
        btn.onclick = () => {
          const picked = affOffers.find((x) => String(x.id) === String(btn.dataset.oid)) || null;
          selectedOffer = picked;
          syncOfferDisplay();
          closeOfferPanel();
          updateRedirAndPreview();
          loadOfferSendAssets(picked, { refresh: false, preserveBody: false });
        };
      });
    };

    const fetchOffersFromApi = async ({ networkId = "", search = "" } = {}) => {
      const qs = new URLSearchParams();
      if (networkId) qs.set("network_id", networkId);
      if (search) qs.set("search", search);
      qs.set("limit", networkId ? "5000" : (search ? "300" : "1000"));
      renderOfferList("Loading offers…");
      try {
        const res = await API.get(`/api/source/offers?${qs.toString()}`);
        affOffers = res.offers || [];
        renderOfferList();
      } catch (err) {
        renderOfferList(err.message || "Failed loading offers");
      }
    };

    syncOfferDisplay();
    renderOfferList();
    updateRedirAndPreview();

    // Lazy-load offers asynchronously right after first paint so runner renders instantly
    API.get(forceRefresh ? "/api/source/offers?limit=1000&refresh=1" : "/api/source/offers?limit=1000")
      .then((res) => {
        affOffers = res.offers || [];
        offersLoading = false;
        renderOfferList();
      })
      .catch(() => {
        offersLoading = false;
        renderOfferList();
      });

    const offerCombo = document.getElementById("pt-offer-combo");
    document.getElementById("pt-offer-trigger")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const panel = document.getElementById("pt-offer-panel");
      const trig = document.getElementById("pt-offer-trigger");
      if (!panel) return;
      const willOpen = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !willOpen);
      trig?.setAttribute("aria-expanded", willOpen ? "true" : "false");
      if (willOpen) {
        renderOfferList();
        setTimeout(() => document.getElementById("pt-offer-search")?.focus(), 10);
      }
    });
    document.getElementById("pt-offer-clear")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectedOffer = null;
      syncOfferDisplay();
      resetOfferAssetsUi();
      updateRedirAndPreview();
    });

    document.getElementById("pt-offer-creative")?.addEventListener("change", () => {
      applySelectedOfferCreative({ silent: false });
    });
    document.getElementById("pt-offer-subject")?.addEventListener("change", (e) => {
      const sel = e.target;
      if (!sel || !sel.value) return;
      const optText = sel.options[sel.selectedIndex]?.textContent || sel.value;
      const subEl = document.getElementById("pt-subject");
      if (subEl) {
        subEl.value = optText.trim();
        toast("Applied Offer Subject");
      }
    });
    document.getElementById("pt-offer-from-name")?.addEventListener("change", (e) => {
      const sel = e.target;
      if (!sel || !sel.value) return;
      const optText = (sel.options[sel.selectedIndex]?.textContent || sel.value).trim();
      if (hdrEl && optText) {
        hdrEl.value = applyHeaderFromName(hdrEl.value, optText);
        hdrEl.dispatchEvent(new Event("input"));
        toast("Applied Offer From Name to Header Format");
      }
    });
    document.getElementById("pt-offer-assets-refresh")?.addEventListener("click", () => {
      if (selectedOffer) loadOfferSendAssets(selectedOffer, { refresh: true, preserveBody: false });
    });
    document.getElementById("pt-convert-creative-btn")?.addEventListener("click", runConvertCreative);
    document.getElementById("pt-oa-convert-btn")?.addEventListener("click", runConvertCreative);
    document.getElementById("pt-convert-creative-undo")?.addEventListener("click", () => {
      const bodyInput = document.getElementById("pt-body");
      if (preConvertBodyHtml != null && bodyInput) {
        const prev = bodyInput.value;
        bodyInput.value = preConvertBodyHtml;
        preConvertBodyHtml = prev;
        document.getElementById("pt-convert-summary")?.classList.add("hidden");
        updateCreativeDetectPill();
        toast("Restored previous Test Body HTML");
      }
    });
    let ptDetectTimer = null;
    document.getElementById("pt-body")?.addEventListener("input", () => {
      if (ptDetectTimer) clearTimeout(ptDetectTimer);
      ptDetectTimer = setTimeout(updateCreativeDetectPill, 240);
    });
    document.getElementById("pt-offer-search")?.addEventListener("input", () => {
      const nid = document.getElementById("pt-aff-net")?.value || "";
      const q = (document.getElementById("pt-offer-search")?.value || "").trim();
      renderOfferList();
      // When searching across All Networks (7k+ offers), also query backend live so any offer ID/name matches!
      if (!nid) {
        if (offerSearchTimer) clearTimeout(offerSearchTimer);
        offerSearchTimer = setTimeout(() => {
          fetchOffersFromApi({ networkId: "", search: q });
        }, 220);
      }
    });
    document.getElementById("pt-offer-search")?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeOfferPanel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const firstBtn = document.querySelector("#pt-offer-list .pt-offer-opt");
        if (firstBtn) firstBtn.click();
      }
    });
    document.addEventListener("click", (e) => {
      if (offerCombo && !offerCombo.contains(e.target)) closeOfferPanel();
    });

    document.getElementById("pt-aff-net")?.addEventListener("change", async () => {
      const nid = document.getElementById("pt-aff-net")?.value || "";
      selectedOffer = null;
      syncOfferDisplay();
      resetOfferAssetsUi();
      const sEl = document.getElementById("pt-offer-search");
      if (sEl) sEl.value = "";
      await fetchOffersFromApi({ networkId: nid, search: "" });
      updateRedirAndPreview();
    });

    const getSelectedComboLinkTypes = () =>
      Array.from(document.querySelectorAll(".pt-lt-cb:checked")).map((c) => c.value).filter(Boolean);

    const syncPtLinkTypeComboUi = () => {
      const picked = getSelectedComboLinkTypes();
      const isCombo = Boolean(document.getElementById("pt-lt-combo")?.checked);
      const toggleBtn = document.getElementById("pt-lt-combo-toggle");
      const quickClearBtn = document.getElementById("pt-lt-combo-clear-quick");
      const badge = document.getElementById("pt-lt-combo-badge");
      const singleSel = document.getElementById("pt-link-type");
      document.querySelectorAll(".pt-lt-cb").forEach((cb) => {
        const chip = cb.closest(".pt-lt-chip");
        if (chip) {
          chip.classList.toggle("badge-purple", cb.checked);
          chip.classList.toggle("badge-gray", !cb.checked);
        }
      });
      if (picked.length >= 2) {
        if (toggleBtn) toggleBtn.innerHTML = isCombo ? `&#9889; Combo (${picked.length})` : `&#8635; Rotate (${picked.length})`;
        if (quickClearBtn) quickClearBtn.classList.remove("hidden");
        if (badge) {
          badge.className = "badge badge-purple";
          badge.textContent = isCombo
            ? `${picked.length} encodings · Combo (×${picked.length})`
            : `${picked.length} encodings · Rotate`;
        }
        if (singleSel) {
          singleSel.style.opacity = "0.55";
          singleSel.title = "Combo mode is active — pick any option here or click × to switch back to a single Link Type";
        }
      } else {
        if (toggleBtn) toggleBtn.innerHTML = "&#9889; Combo";
        if (quickClearBtn) quickClearBtn.classList.add("hidden");
        if (badge) {
          badge.className = "badge badge-gray";
          badge.textContent = picked.length === 1 ? "Check 1 more encoding" : "Single mode";
        }
        if (singleSel) {
          singleSel.style.opacity = "";
          singleSel.title = "";
        }
      }
      updateRedirAndPreview();
    };

    const clearPtLinkTypeCombo = (hidePanel = false) => {
      document.querySelectorAll(".pt-lt-cb").forEach((cb) => { cb.checked = false; });
      if (hidePanel) document.getElementById("pt-lt-combo-panel")?.classList.add("hidden");
      syncPtLinkTypeComboUi();
    };

    document.getElementById("pt-lt-combo-toggle")?.addEventListener("click", () => {
      document.getElementById("pt-lt-combo-panel")?.classList.toggle("hidden");
    });
    document.getElementById("pt-lt-combo-clear-quick")?.addEventListener("click", () => {
      clearPtLinkTypeCombo(true);
      const sel = document.getElementById("pt-link-type");
      const lbl = sel?.selectedOptions?.[0]?.textContent?.trim() || sel?.value || "selected link type";
      toast(`Combo turned off — using single Link Type: ${lbl}`);
    });
    document.querySelectorAll(".pt-lt-cb").forEach((cb) => cb.addEventListener("change", syncPtLinkTypeComboUi));
    document.getElementById("pt-lt-combo")?.addEventListener("change", syncPtLinkTypeComboUi);
    document.getElementById("pt-lt-sel-enc")?.addEventListener("click", () => {
      document.querySelectorAll(".pt-lt-cb").forEach((cb) => { cb.checked = cb.value !== "routing"; });
      syncPtLinkTypeComboUi();
    });
    document.getElementById("pt-lt-sel-all")?.addEventListener("click", () => {
      document.querySelectorAll(".pt-lt-cb").forEach((cb) => { cb.checked = true; });
      syncPtLinkTypeComboUi();
    });
    document.getElementById("pt-lt-sel-clear")?.addEventListener("click", () => {
      clearPtLinkTypeCombo(false);
    });

    const fmtSplitBytes = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

    document.getElementById("pt-split-hdr-body-btn")?.addEventListener("click", () => {
      const api = window.HeaderStudioModal;
      if (!api?.splitEmailHeaderBody) {
        toast("Header Splitter not loaded — please refresh (Ctrl+F5)", "err");
        return;
      }
      const hdrRaw = hdrEl?.value || "";
      const bodyRaw = bodyEl?.value || "";
      const fromHdr = api.splitEmailHeaderBody(hdrRaw);
      const fromBody = !fromHdr.ok ? api.splitEmailHeaderBody(bodyRaw) : null;

      let picked = null;
      let sourceBox = "";
      if (fromHdr.ok) {
        picked = fromHdr;
        sourceBox = "header";
      } else if (fromBody && fromBody.ok) {
        picked = fromBody;
        sourceBox = "body";
      }

      if (!picked) {
        if (fromHdr.code === "NO_BODY" && bodyRaw.trim().length > 0 && fromBody?.code === "NO_HEADERS") {
          toast("Header Format and Email Body are already separated — existing content left untouched.");
          return;
        }
        const errMsg = (hdrRaw.trim() ? fromHdr.error : "") || fromBody?.error || "Paste a complete raw email (headers + blank line + body) into Header Format or Email Body first.";
        toast(`Split Header from Body failed: ${errMsg}`, "err");
        return;
      }

      if (sourceBox === "header" && bodyRaw.trim() && bodyRaw.trim() !== picked.body.trim()) {
        const okOverwrite = window.confirm(
          `Email Body already contains content (${fmtSplitBytes(bodyRaw.length)}).\n\n` +
          `Overwrite Email Body with the extracted body (${fmtSplitBytes(picked.bodyLength)}) from Header Format?`
        );
        if (!okOverwrite) {
          toast("Split cancelled — existing Header Format and Email Body were left untouched.");
          return;
        }
      } else if (sourceBox === "body" && hdrRaw.trim() && hdrRaw.trim() !== picked.headers.trim()) {
        const okOverwrite = window.confirm(
          `Header Format already contains headers.\n\n` +
          `Overwrite Header Format with the ${picked.headerCount} extracted header(s) from Email Body?`
        );
        if (!okOverwrite) {
          toast("Split cancelled — existing Header Format and Email Body were left untouched.");
          return;
        }
      }

      hdrEl.value = picked.headers;
      bodyEl.value = picked.body;
      userEditedHeader = true;
      detectBodyModeFromHeader();
      scheduleHeaderLint();

      const kindBits = [];
      if (picked.isMultipart) kindBits.push("multipart MIME");
      if (picked.hasHtml) kindBits.push("HTML");
      if (picked.hasPlainText) kindBits.push("plain-text");
      const summary = [
        `${picked.headerCount} header${picked.headerCount === 1 ? "" : "s"}`,
        `${fmtSplitBytes(picked.bodyLength)}${kindBits.length ? " " + kindBits.join("+") : ""} body`,
        picked.lineEnding,
        picked.method === "auto-detect" ? "auto-detected boundary" : "",
      ].filter(Boolean).join(" · ");
      toast(`Split complete (${summary})`);
    });

    document.getElementById("pt-hdr-studio-btn")?.addEventListener("click", () => {
      if (!window.HeaderStudioModal) {
        toast("Header Studio not loaded — please refresh (Ctrl+F5)", "err");
        return;
      }
      window.HeaderStudioModal.open({
        initialValue: hdrEl.value || "",
        bodyValue: bodyEl?.value || "",
        appName: "PMTA Pulse",
        undoKey: "pt-header-format",
        onApply: (val, meta) => {
          hdrEl.value = val;
          userEditedHeader = true;
          detectBodyModeFromHeader();
          scheduleHeaderLint();
          const parts = [];
          if (typeof meta?.keptCount === "number") parts.push(`${meta.keptCount} kept`);
          if (meta?.removedCount) parts.push(`${meta.removedCount} removed`);
          if (meta?.replacedCount) parts.push(`${meta.replacedCount} replaced`);
          if (meta?.tagCount) parts.push(`${meta.tagCount} tags`);
          toast(`Header Studio applied (${parts.join(" · ") || "updated"})`);
        },
        onSplitBody: (extractedBody) => {
          if (!bodyEl || !extractedBody) return false;
          const existing = bodyEl.value || "";
          if (existing.trim() && existing.trim() !== extractedBody.trim()) {
            const ok = window.confirm(
              `Email Body already contains content (${fmtSplitBytes(existing.length)}). Overwrite it with the body extracted inside Header Studio?`
            );
            if (!ok) return false;
          }
          bodyEl.value = extractedBody;
          detectBodyModeFromHeader();
          scheduleHeaderLint();
          return true;
        },
      });
    });

    document.getElementById("pt-link-type")?.addEventListener("change", () => {
      if (getSelectedComboLinkTypes().length > 0) {
        clearPtLinkTypeCombo(true);
        const sel = document.getElementById("pt-link-type");
        const lbl = sel?.selectedOptions?.[0]?.textContent?.trim() || sel?.value || "";
        toast(`Switched to single Link Type: ${lbl} (Combo cleared)`);
      }
      loadStorageHtmlForType(false);
    });
    document.getElementById("pt-storage-file")?.addEventListener("change", (e) => {
      const idx = Number(e.target.value);
      selectedStorageFile = Number.isInteger(idx) && storageHtmlFiles[idx] ? storageHtmlFiles[idx] : null;
      updateRedirAndPreview();
    });
    document.getElementById("pt-storage-reload")?.addEventListener("click", () => loadStorageHtmlForType(true));
    document.getElementById("pt-redir-domains")?.addEventListener("input", updateRedirAndPreview);
    document.getElementById("pt-redir-combo")?.addEventListener("change", updateRedirAndPreview);

    document.getElementById("pt-refresh-offers")?.addEventListener("click", async () => {
      const btn = document.getElementById("pt-refresh-offers");
      if (btn) { btn.disabled = true; btn.textContent = "Refreshing…"; }
      try {
        const curNet = document.getElementById("pt-aff-net")?.value || "";
        const curLt = document.getElementById("pt-link-type")?.value || "routing";
        const [nRes, oRes, sRes] = await Promise.all([
          API.get("/api/source/networks?refresh=1"),
          API.get(`/api/source/offers?${curNet ? `network_id=${encodeURIComponent(curNet)}&limit=5000&refresh=1` : "limit=1000&refresh=1"}`),
          API.get("/api/source/storage-accounts?refresh=1").catch(() => ({ accounts: [] })),
        ]);
        offersLoading = false;
        affNetworks = nRes.networks || [];
        affOffers = oRes.offers || [];
        storageAccounts = sRes.accounts || [];
        const netSel = document.getElementById("pt-aff-net");
        if (netSel) {
          netSel.innerHTML = `<option value="">All Networks (${affNetworks.length})</option>` +
            affNetworks.map((n) => `<option value="${n.id}" ${String(n.id) === String(curNet) ? "selected" : ""}>${esc(n.name)}${n.offer_count ? ` (${n.offer_count})` : ""}</option>`).join("");
        }
        const ltSel = document.getElementById("pt-link-type");
        if (ltSel) ltSel.innerHTML = renderLinkTypeOptionsHtml(curLt);
        if (STORAGE_LT_SET.has(curLt)) await loadStorageHtmlForType(true);
        renderOfferList();
        updateRedirAndPreview();
        toast(`Synced ${affNetworks.length} active network(s) & ${affOffers.length} offer(s) from main app!`);
      } catch (err) {
        toast(err.message || "Failed refreshing offers", "err");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "↻ Refresh Offers"; }
      }
    });

    document.querySelectorAll(".pt-snippet-btn").forEach((b) => {
      b.onclick = () => {
        const kind = b.dataset.snip;
        const lt = document.getElementById("pt-link-type")?.value || "routing";
        const useHost = parseRedirDomains().length ? "[redirect]" : "[domain]";
        const isStor = STORAGE_LT_SET.has(lt);
        const isAttr = PT_ATTR_LT_SET.has(lt);
        let snip = "";
        if (kind === "click") {
          const href = isStor ? "[url]" : (isAttr ? `http://${useHost}/?c=[url]` : `http://${useHost}/[url]`);
          snip = bodyMode === "text" ? href : `<a href="${href}">Click Here</a>`;
        } else if (kind === "unsub") {
          const href = isStor ? "[unsub]" : (isAttr ? `http://${useHost}/?u=[unsub]` : `http://${useHost}/[unsub]`);
          snip = bodyMode === "text" ? href : `<a href="${href}">Unsubscribe</a>`;
        } else if (kind === "open") {
          const href = isAttr ? `http://${useHost}/?o=[open]` : `http://${useHost}/[open]`;
          snip = `<img src="${href}" width="1" height="1" alt="" />`;
        }
        insertAtCursor(bodyEl, snip);
      };
    });

    const getCurrentHeaderConfig = () => {
      const off = getSelectedOfferObj();
      const rdoms = parseRedirDomains();
      return {
        return_path: document.getElementById("pt-return-path").value.trim(),
        received: document.getElementById("pt-received").value.trim(),
        transfer_encoding: document.getElementById("pt-transfer-enc")?.value || "7bit",
        header_format: document.getElementById("pt-header-format").value,
        subject: document.getElementById("pt-subject").value.trim(),
        add_server_to_subject: document.getElementById("pt-add-srv").checked,
        offer_id: off ? Number(off.id) : null,
        offer_tracking_id: off ? String(off.external_offer_id || off.id) : "",
        link_type: document.getElementById("pt-link-type")?.value || "routing",
        link_types: getSelectedComboLinkTypes().length >= 2 ? getSelectedComboLinkTypes() : [],
        link_type_combination: Boolean(document.getElementById("pt-lt-combo")?.checked),
        storage_account_id: selectedStorageFile && selectedStorageFile.account_id ? Number(selectedStorageFile.account_id) : null,
        storage_bucket: selectedStorageFile ? String(selectedStorageFile.bucket || "") : "",
        storage_object: selectedStorageFile ? String(selectedStorageFile.path || "") : "",
        storage_file_url: selectedStorageFile ? String(selectedStorageFile.url || "") : "",
        storage_file_mode: selectedStorageFile ? String(selectedStorageFile.mode || "domain") : "domain",
        redirect_domains: rdoms,
        redirect_domain: rdoms[0] || "",
        add_action_id_to_subject: document.getElementById("pt-add-action").checked,
        add_ip_to_subject: document.getElementById("pt-add-ip").checked,
        body_mode: bodyMode,
        body_raw: document.getElementById("pt-body").value,
        body_text: document.getElementById("pt-body").value,
        body_html: document.getElementById("pt-body").value,
      };
    };

    const applyLintQuickFix = (action) => {
      if (action === "strip_xmailer") {
        hdrEl.value = hdrEl.value.split("\n").filter((ln) => !/^x-mailer\s*:/i.test(ln.trim())).join("\n");
        userEditedHeader = true;
        toast("Removed X-Mailer header.");
        scheduleHeaderLint();
      } else if (action === "strip_msgid") {
        hdrEl.value = hdrEl.value.split("\n").filter((ln) => !/^message-id\s*:/i.test(ln.trim())).join("\n");
        userEditedHeader = true;
        toast("Removed Message-ID so Exchange Online generates its native ID.");
        scheduleHeaderLint();
      }
    };

    const runHeaderLint = async () => {
      const box = document.getElementById("pt-header-lint");
      if (!box) return;
      try {
        const res = await API.post("/api/headers/lint", {
          config: getCurrentHeaderConfig(),
          test_mode: isOfficeAny(testMode) ? "office" : testMode,
        });
        const l = res.lint || {};
        const score = l.score ?? 100;
        const grade = l.grade || "A";
        const scoreCls = score >= 90 ? "badge-green" : (score >= 70 ? "badge-amber" : "badge-red");
        const issues = l.issues || [];
        box.innerHTML = `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);font-size:12px;">
            <span class="badge ${scoreCls}">Header Score: ${score}/100 (${esc(grade)})</span>
            ${!issues.length
              ? `<span style="color:var(--success);font-weight:500;">Clean RFC headers — no spam triggers or alignment issues detected.</span>`
              : issues.map((iss) => {
                  const icls = iss.severity === "error" ? "badge-red" : (iss.severity === "warn" ? "badge-amber" : "badge-blue");
                  const fixBtn = iss.fix_action === "strip_xmailer"
                    ? `<button type="button" class="btn btn-ghost btn-sm pt-lint-fix" data-fix="strip_xmailer" style="padding:1px 7px;font-size:11px;margin-left:4px;">Fix: Strip X-Mailer</button>`
                    : (iss.fix_action === "strip_msgid"
                      ? `<button type="button" class="btn btn-ghost btn-sm pt-lint-fix" data-fix="strip_msgid" style="padding:1px 7px;font-size:11px;margin-left:4px;">Fix: Omit Message-ID</button>`
                      : "");
                  return `<span style="display:inline-flex;align-items:center;gap:4px;" title="${esc(iss.detail)}"><span class="badge ${icls}">${esc(iss.title)}</span>${fixBtn}</span>`;
                }).join("")}
          </div>
        `;
        box.querySelectorAll(".pt-lint-fix").forEach((b) => {
          b.onclick = () => applyLintQuickFix(b.dataset.fix);
        });
      } catch {
        // silent
      }
    };

    const scheduleHeaderLint = () => {
      if (lintTimer) clearTimeout(lintTimer);
      lintTimer = setTimeout(runHeaderLint, 300);
    };

    const detectBodyModeFromHeader = () => {
      const m = (hdrEl.value || "").match(/^content-type\s*:\s*([^\r\n]+)/im);
      if (!m) return;
      const val = m[1].toLowerCase();
      let detected = null;
      if (val.includes("multipart/")) detected = "multipart";
      else if (val.includes("text/html")) detected = "html";
      else if (val.includes("text/plain")) detected = "text";
      if (detected && detected !== bodyMode) {
        bodyMode = detected;
        document.querySelectorAll(".pt-bmode").forEach((b) => {
          b.className = `btn btn-sm pt-bmode ${b.dataset.mode === bodyMode ? "btn-primary" : "btn-ghost"}`;
        });
      }
    };

    hdrEl.addEventListener("input", () => {
      userEditedHeader = true;
      detectBodyModeFromHeader();
      scheduleHeaderLint();
    });
    ["pt-return-path", "pt-received", "pt-subject", "pt-body"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", scheduleHeaderLint);
    });
    document.getElementById("pt-transfer-enc")?.addEventListener("change", scheduleHeaderLint);

    // Live Rendered Header Preview Drawer
    document.getElementById("pt-preview-header").onclick = async () => {
      try {
        const sids = getSelectedPmtaServerIds();
        const typedFirst = (document.getElementById("pt-send-to").value || "").split(/[\r\n,;\s]+/).find((x) => x.includes("@"));
        const mbFirst = mailboxes.length ? mailboxes[0].email : "";
        const res = await API.post("/api/headers/preview", {
          config: getCurrentHeaderConfig(),
          test_mode: isOfficeAny(testMode) ? "office" : testMode,
          server_ids: sids,
          destination_email: typedFirst || mbFirst || "seed@gmail.com",
        });
        const p = res.preview || {};
        const l = p.lint || {};
        const scoreCls = (l.score ?? 100) >= 90 ? "badge-green" : ((l.score ?? 100) >= 70 ? "badge-amber" : "badge-red");
        openDrawer("Rendered Header Preview", `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            <span class="badge ${scoreCls}">Header Score: ${l.score ?? 100}/100 (${esc(l.grade || "A")})</span>
            <span class="badge badge-gray">Sample: ${esc(p.sample_target?.server_name || "")} · ${esc(p.sample_target?.sending_ip || "")}</span>
          </div>
          <div class="kv-grid">
            <div class="kv-item"><div class="kv-k">SMTP MAIL FROM</div><div class="kv-v mono">${esc(p.mail_from)}</div></div>
            <div class="kv-item"><div class="kv-k">SMTP RCPT TO</div><div class="kv-v mono">${esc(p.rcpt_to)}</div></div>
            <div class="kv-item"><div class="kv-k">HELO / EHLO</div><div class="kv-v mono">${esc(p.helo)}</div></div>
            <div class="kv-item"><div class="kv-k">Message-ID</div><div class="kv-v mono">${esc(p.message_id)}</div></div>
          </div>
          <div class="form-group">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
              <label style="margin:0;">Exact Rendered RFC822 Headers</label>
              <button class="btn btn-ghost btn-sm" id="prev-copy-hdrs">Copy Headers</button>
            </div>
            <div class="log-pre" style="max-height:300px;">${esc(p.raw_headers || "")}</div>
          </div>
          <div class="form-group">
            <label>Rendered Message Body</label>
            <div class="log-pre" style="max-height:200px;">${esc(p.raw_body || "")}</div>
          </div>
        `);
        document.getElementById("prev-copy-hdrs")?.addEventListener("click", () => copyTextToClipboard(p.raw_headers || "", "Rendered headers copied."));
      } catch (err) {
        toast(err.message, "err");
      }
    };

    // Header A/B/C Split Test Toggle & Collector
    const updateAbCount = () => {
      const cnt = document.querySelectorAll(".pt-ab-cb:checked").length;
      const badge = document.getElementById("pt-ab-count");
      if (badge) badge.textContent = `${cnt} selected`;
      const tbtn = document.getElementById("pt-ab-toggle");
      if (tbtn) {
        tbtn.className = `btn btn-sm ${abMode ? "btn-primary" : "btn-ghost"}`;
        tbtn.textContent = abMode ? `A/B Split (${cnt})` : "A/B Split Test";
      }
    };

    const setAbMode = (on) => {
      abMode = !!on;
      document.getElementById("pt-ab-panel").classList.toggle("hidden", !abMode);
      updateAbCount();
    };
    document.getElementById("pt-ab-toggle").onclick = () => setAbMode(!abMode);
    document.getElementById("pt-ab-close").onclick = () => setAbMode(false);
    document.querySelectorAll(".pt-ab-cb").forEach((c) => { c.onchange = updateAbCount; });

    const collectAbVariants = () => {
      if (!abMode) return [];
      const out = [];
      const curHdr = document.getElementById("pt-header-format").value;
      document.querySelectorAll(".pt-ab-cb:checked").forEach((c) => {
        const val = c.value;
        if (val === "__current__") {
          out.push({ label: "Current Editor", header_format: curHdr });
        } else if (val === "__clean_noxmailer__") {
          const stripped = curHdr.split("\n").filter((ln) => !/^x-mailer\s*:/i.test(ln.trim())).join("\n");
          out.push({ label: "Clean (No X-Mailer)", header_format: stripped, x_mailer: "" });
        } else if (val.startsWith("tpl:")) {
          const t = templates.find((x) => `tpl:${x.id}` === val);
          if (t) {
            out.push({
              label: t.name,
              header_format: t.header_format || DEFAULT_FULL_HEADER,
              x_mailer: t.x_mailer || "",
              from_name: t.from_name || "",
              from_email: t.from_email || "",
            });
          }
        } else if (val.startsWith("src:")) {
          const h = sourceHeaders.find((x) => `src:${x.id}` === val);
          if (h) out.push({ label: `[mailflow] ${h.name}`, header_format: h.content || DEFAULT_FULL_HEADER });
        }
      });
      return out;
    };

    document.getElementById("pt-manage-imap")?.addEventListener("click", () => {
      PagesOps.settingsTab = "mailboxes";
      App.go("mailboxes");
    });

    const setMode = (m) => {
      testMode = m;
      const officeAny = isOfficeAny(m);
      const isGraph = m === "office_graph";
      document.getElementById("mode-pmta").className = `mode-pill ${m === "pmta" ? "active" : ""}`;
      document.getElementById("mode-office").className = `mode-pill ${m === "office" ? "active" : ""}`;
      const graphPill = document.getElementById("mode-office-graph");
      if (graphPill) graphPill.className = `mode-pill ${isGraph ? "active" : ""}`;
      document.getElementById("pt-targets-pmta").classList.toggle("hidden", m !== "pmta");
      document.getElementById("pt-targets-office").classList.toggle("hidden", !officeAny);
      const spRow1 = document.getElementById("sp-row1-wrap");
      if (spRow1) {
        spRow1.classList.toggle("is-pmta", m === "pmta");
        spRow1.classList.toggle("is-office", officeAny);
      }
      document.getElementById("pt-o365-srv-wrap")?.classList.remove("hidden");
      document.getElementById("pt-push-main-card")?.classList.toggle("hidden", !officeAny);
      const titleEl = document.getElementById("pt-o365-step-title");
      const subEl = document.getElementById("pt-o365-step-sub");
      const modeBadgeEl = document.getElementById("pt-o365-mode-badge");
      if (titleEl) titleEl.textContent = isGraph ? "Office 365 Graph API — Multi-Account Targets" : "Office 365 SMTP — Multi-Account Targets";
      if (subEl) subEl.textContent = isGraph
        ? "Select 1 or multiple Office accounts & PowerMTA servers — all checked users run together in 1 unified Graph API test."
        : "Select 1 or multiple Office accounts & PowerMTA servers — all checked users run together in 1 unified SMTP test.";
      if (modeBadgeEl) {
        modeBadgeEl.className = `badge ${isGraph ? "badge-green" : "badge-blue"}`;
        modeBadgeEl.textContent = isGraph ? "via PMTA Graph Proxy" : "via PMTA Office SMTP";
      }
      document.getElementById("mode-hint").textContent = isGraph
        ? "Sends via Microsoft Graph API routed through isolated VMTAs on your checked PowerMTA server(s) (exits from each PowerMTA server IP) with auto IMAP Inbox/Spam + SCL detection."
        : (m === "office"
          ? "Uses the exact mailflow-jm Office 365 SMTP pattern ([custom_domain] From rewriting, Return-Path control, and auto IMAP Inbox/Spam + SCL detection)."
          : "Test PowerMTA servers, default IPs, and domain routes directly with full custom RFC822 headers and auto IMAP placement.");
      document.getElementById("pt-submit-btn").textContent = isGraph
        ? "Run Office 365 Graph API Test"
        : (m === "office" ? "Run Office 365 Test (Existing Users)" : "Run PowerMTA Test");
      // Auto-select matching Main App VMTA Type when switching between Office SMTP and Office Graph API
      const pushKindSel = document.getElementById("pt-push-vmta-kind");
      if (pushKindSel && officeAny) {
        pushKindSel.value = isGraph ? "oauth2-graph" : "smtp";
        if (typeof updatePushPreview === "function") updatePushPreview();
      }
      if (officeAny && typeof onOfficeModeChanged === "function") {
        onOfficeModeChanged();
      }
      // Auto-apply the right default header for Office vs Default VMTA unless the user manually edited it
      if (!userEditedHeader || hdrEl.value.trim() === DEFAULT_FULL_HEADER.trim() || hdrEl.value.trim() === DEFAULT_SMTP_HEADER.trim()) {
        hdrEl.value = officeAny ? DEFAULT_SMTP_HEADER : DEFAULT_FULL_HEADER;
        userEditedHeader = false;
        const _spFn = document.getElementById("sp-from-name-input");
        if (_spFn) _spFn.value = extractHeaderFromName(hdrEl.value);
        detectBodyModeFromHeader();
      }
      scheduleHeaderLint();
    };
    document.getElementById("mode-pmta").onclick = () => setMode("pmta");
    document.getElementById("mode-office").onclick = () => setMode("office");
    document.getElementById("mode-office-graph").onclick = () => setMode("office_graph");
    runHeaderLint();

    // --- Header Preset Selector & Saver ---
    document.getElementById("pt-header-select").onchange = (e) => {
      const val = e.target.value;
      if (val === "default") {
        hdrEl.value = isOfficeAny(testMode) ? DEFAULT_SMTP_HEADER : DEFAULT_FULL_HEADER;
        userEditedHeader = false;
      } else if (val.startsWith("tpl:")) {
        const t = templates.find((x) => `tpl:${x.id}` === val);
        if (t) {
          document.getElementById("pt-header-format").value = t.header_format || DEFAULT_FULL_HEADER;
          if (t.return_path !== undefined) document.getElementById("pt-return-path").value = t.return_path || "";
          if (t.subject_template) document.getElementById("pt-subject").value = t.subject_template;
          if (t.body_text) document.getElementById("pt-body").value = t.body_text;
        }
      } else if (val.startsWith("src:")) {
        const h = sourceHeaders.find((x) => `src:${x.id}` === val);
        if (h) document.getElementById("pt-header-format").value = h.content || DEFAULT_FULL_HEADER;
      }
      detectBodyModeFromHeader();
      scheduleHeaderLint();
    };

    document.getElementById("pt-save-header").onclick = async () => {
      const name = prompt("Save this Header Format preset as:");
      if (!name) return;
      try {
        await API.post("/api/templates", {
          name,
          return_path: document.getElementById("pt-return-path").value.trim(),
          header_format: document.getElementById("pt-header-format").value,
          subject_template: document.getElementById("pt-subject").value.trim(),
          body_mode: bodyMode,
          body_text: document.getElementById("pt-body").value,
        });
        toast(`Saved header preset "${name}".`);
      } catch (err) {
        toast(err.message, "err");
      }
    };

    // --- Send To Tabs & File Upload ---
    document.getElementById("pt-send-tab-custom").onclick = () => {
      sendTab = "custom";
      document.getElementById("pt-send-tab-custom").className = "btn btn-primary btn-sm";
      document.getElementById("pt-send-tab-upload").className = "btn btn-ghost btn-sm";
      document.getElementById("pt-send-custom-wrap").classList.remove("hidden");
      document.getElementById("pt-send-upload-wrap").classList.add("hidden");
    };
    document.getElementById("pt-send-tab-upload").onclick = () => {
      sendTab = "upload";
      document.getElementById("pt-send-tab-upload").className = "btn btn-primary btn-sm";
      document.getElementById("pt-send-tab-custom").className = "btn btn-ghost btn-sm";
      document.getElementById("pt-send-upload-wrap").classList.remove("hidden");
      document.getElementById("pt-send-custom-wrap").classList.add("hidden");
    };
    document.getElementById("pt-send-file").onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const txt = await f.text();
      uploadedEmails = txt.split(/[\r\n,;\s]+/).map((x) => x.trim()).filter((x) => x.includes("@"));
      document.getElementById("pt-send-file-info").textContent = `Loaded ${uploadedEmails.length} email address(es) from ${f.name}`;
    };

    // --- Body Mode Tabs (auto-syncs Content-Type in Header Format for Text / Html / Multipart!) ---
    const syncHeaderContentType = (mode) => {
      const targetCt = mode === "html"
        ? 'Content-Type: text/html; charset="UTF-8"'
        : (mode === "multipart"
          ? 'Content-Type: multipart/alternative; boundary="[boundary]"'
          : 'Content-Type: text/plain; charset="UTF-8"');
      const lines = hdrEl.value.replace(/\r\n/g, "\n").split("\n");
      let replaced = false;
      const updated = lines.map((ln) => {
        if (!replaced && /^content-type\s*:/i.test(ln.trim())) {
          replaced = true;
          return targetCt;
        }
        return ln;
      });
      if (replaced) {
        hdrEl.value = updated.join("\n");
        scheduleHeaderLint();
      }
    };

    document.querySelectorAll(".pt-bmode").forEach((btn) => {
      btn.onclick = () => {
        bodyMode = btn.dataset.mode;
        document.querySelectorAll(".pt-bmode").forEach((b) => {
          b.className = `btn btn-sm pt-bmode ${b.dataset.mode === bodyMode ? "btn-primary" : "btn-ghost"}`;
        });
        syncHeaderContentType(bodyMode);
      };
    });

    // --- Live Microsoft 365 Healthy Domains Loader (Shared by Route Picker + Office SMTP/Graph + Create Users Modal) ---
    const m365HealthBadgeHtml = (domain) => {
      const dom = String(domain || "").trim().toLowerCase();
      if (!dom || !officeHealthyLoaded) return "";
      const st = officeHealthyMap[dom];
      if (!st) return "";
      if (st === "healthy") return `<span class="pv-hb pv-hb-ok" title="Microsoft 365 Domain Health: Healthy"><span class="pv-hb-dot"></span>Healthy</span>`;
      if (st === "pending") return `<span class="pv-hb pv-hb-err" title="Microsoft 365 Domain Health: Pending verification"><span class="pv-hb-dot"></span>Pending</span>`;
      return `<span class="pv-hb pv-hb-warn" title="Microsoft 365 Domain Health: ${esc(st)}"><span class="pv-hb-dot"></span>Incomplete</span>`;
    };

    const isDomainM365Healthy = (domain) => {
      const dom = String(domain || "").trim().toLowerCase();
      return Boolean(dom && officeHealthySet.has(dom));
    };

    let _m365HealthPromise = null;
    const loadOfficeHealthyDomains = async (force = false) => {
      if (_m365HealthPromise && !force) return _m365HealthPromise;
      const run = async () => {
        try {
          const res = await API.get(`/api/office/healthy-domains${force ? "?refresh=1" : ""}`);
          if (res && res.ok) {
            officeHealthyMap = res.domain_status || {};
            officeHealthySet = new Set((res.healthy_domains || []).map((d) => String(d || "").trim().toLowerCase()).filter(Boolean));
            officeDomainAccountMap = res.domain_account || {};
            officeHealthyPerAcct = res.per_account || {};
            officeHealthyLoaded = true;
            if (typeof renderPmtaVmtaPicker === "function") renderPmtaVmtaPicker();
            if (typeof renderOfficeAccountPills === "function") renderOfficeAccountPills();
            if (typeof renderOfficeUsersList === "function") renderOfficeUsersList();
            if (force) toast(`Synced Microsoft 365 health: ${officeHealthySet.size} Healthy domain(s).`);
          }
        } catch (err) {
          if (force) toast(err.message || "Could not refresh Microsoft 365 health", "err");
        } finally {
          _m365HealthPromise = null;
        }
      };
      _m365HealthPromise = run();
      return _m365HealthPromise;
    };

    // --- Redesigned PowerMTA Servers, Default VMTAs & Domain Routes Picker ---
    const isVmtaKindInScope = (v, scope = pmtaSubScope) => {
      const vt = String(v.vmta_type || "").toLowerCase();
      if (vt === "smtp" || vt === "oauth2" || vt === "oath2" || vt === "oauth2-gmail" || vt === "relay") return false;
      if (scope === "default_route") return vt === "default" || vt === "" || vt === "ip";
      if (scope === "route") return vt === "route";
      return vt === "default" || vt === "route" || vt === "" || vt === "ip";
    };

    const vmtaMatchesIpVersion = (v) => {
      const ipStr = String(v.ip || "");
      if (ipVersion === "ipv4" && ipStr.includes(":")) return false;
      if (ipVersion === "ipv6" && !ipStr.includes(":")) return false;
      return true;
    };

    const getRouteOfficeName = (v) => {
      const direct = String((v && v.office_account_name) || "").trim();
      if (direct) return direct;
      const dom = String((v && v.domain) || "").trim().toLowerCase();
      const mapped = dom ? officeDomainAccountMap[dom] : null;
      if (mapped) {
        return typeof mapped === "string" ? mapped.trim() : String(mapped.account_name || "").trim();
      }
      return "";
    };

    const getRouteOfficeKey = (v) => getRouteOfficeName(v) || "__other__";

    const getPvVisibleVmtas = (ignoreHealthy = false, ignoreOfficeFilter = false) => {
      const q = (pvSearchQuery || "").trim().toLowerCase();
      return allPmtaVmtas.filter((v) => {
        if (!isVmtaKindInScope(v, pmtaSubScope)) return false;
        if (!vmtaMatchesIpVersion(v)) return false;
        if (isSendLayout) {
          if (spSelectedServerIds.size === 0 || !spSelectedServerIds.has(Number(v.server_id))) return false;
        } else if (pvServerFilter && Number(v.server_id) !== pvServerFilter) {
          return false;
        }
        const dom = String(v.domain || "").trim().toLowerCase();
        const isRoute = String(v.vmta_type || "").toLowerCase() === "route";
        const isKnownOfficeDom = Boolean(dom && (officeHealthyMap[dom] || officeDomainAccountMap[dom]));
        if (!ignoreHealthy && pvHealthyOnly && isRoute && officeHealthyLoaded) {
          if (!isDomainM365Healthy(dom)) return false;
        }
        if (!ignoreOfficeFilter && pmtaSubScope !== "default_route" && pvOfficeFilter !== "all") {
          if (!isRoute) return false;
          if (getRouteOfficeKey(v) !== pvOfficeFilter) return false;
        }
        if (!ignoreOfficeFilter && pmtaSubScope !== "default_route" && pvRouteModeFilter !== "all") {
          if (!isRoute) return false;
          if (getRouteModeTag(v) !== pvRouteModeFilter) return false;
        }
        if (q) {
          const tenant = getRouteOfficeName(v) || "Other Routes";
          const rmode = isRoute ? getRouteModeTag(v) : "";
          const hay = `${v.vmta_name || ""} ${v.domain || ""} ${v.ip || ""} ${v.rdns || ""} ${v.server_name || ""} ${tenant} ${rmode} ${v.route_cert_domain || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    };

    const getSelectedPmtaVmtas = () =>
      allPmtaVmtas.filter((v) => {
        if (!pvSelectedIds.has(Number(v.id))) return false;
        if (!isVmtaKindInScope(v, pmtaSubScope)) return false;
        if (!vmtaMatchesIpVersion(v)) return false;
        if (isSendLayout && (spSelectedServerIds.size === 0 || !spSelectedServerIds.has(Number(v.server_id)))) return false;
        if (pvHealthyOnly && officeHealthyLoaded && String(v.vmta_type || "").toLowerCase() === "route" && !isDomainM365Healthy(v.domain)) {
          return false;
        }
        return true;
      });

    const getSelectedPmtaVmtaIds = () => getSelectedPmtaVmtas().map((v) => Number(v.id));

    const getSelectedPmtaServerIds = () => {
      const chosen = getSelectedPmtaVmtas();
      if (chosen.length) return Array.from(new Set(chosen.map((v) => Number(v.server_id)).filter(Boolean)));
      if (isSendLayout) return Array.from(spSelectedServerIds).filter(Boolean);
      if (pvServerFilter) return [pvServerFilter];
      return servers.map((s) => Number(s.id)).filter(Boolean);
    };

    window._ptGetSelectedSplitServers = () => {
      const ids = getSelectedPmtaServerIds();
      const byId = new Map(servers.map((s) => [Number(s.id), s]));
      const out = [];
      ids.forEach((id) => {
        const ref = byId.get(Number(id));
        if (ref) {
          out.push({ id: Number(ref.id), name: String(ref.name || ("#" + ref.id)), ip: String(ref.main_ip || ref.host || "") });
        } else {
          const v = allPmtaVmtas.find((x) => Number(x.server_id) === Number(id));
          if (v) out.push({ id: Number(id), name: String(v.server_name || ("#" + id)), ip: String(v.server_ip || v.ip || "") });
        }
      });
      if (!out.length) {
        servers.forEach((s) => out.push({ id: Number(s.id), name: String(s.name || ("#" + s.id)), ip: String(s.main_ip || s.host || "") }));
      }
      return out;
    };

    const repaintRunnerHealthBadges = () => {
      document.querySelectorAll(".pt-ip-hbadge").forEach((el) => {
        el.innerHTML = healthBadgeHtml("ip", el.dataset.ip || "");
      });
      document.querySelectorAll(".pt-dom-hbadge").forEach((el) => {
        el.innerHTML = healthBadgeHtml("domain", el.dataset.domain || "");
      });
    };

    const renderPmtaVmtaPicker = () => {
      const chipsEl = document.getElementById("pv-server-chips");
      const groupsEl = document.getElementById("pv-groups");
      const sumEl = document.getElementById("pv-summary-text");
      const hBar = document.getElementById("pv-healthy-bar");
      const hBtn = document.getElementById("pv-healthy-toggle");
      const hStat = document.getElementById("pv-healthy-stat");
      if (!groupsEl) return;

      const showHealthyBar = pmtaSubScope !== "default_route";
      if (hBar) hBar.classList.toggle("hidden", !showHealthyBar);
      if (hBtn) {
        hBtn.classList.toggle("is-on", pvHealthyOnly);
        hBtn.setAttribute("aria-checked", String(pvHealthyOnly));
      }

      const scopeNoHealth = getPvVisibleVmtas(true);
      const officeRoutesInScope = scopeNoHealth.filter((v) => {
        if (String(v.vmta_type || "").toLowerCase() !== "route") return false;
        const dom = String(v.domain || "").trim().toLowerCase();
        return Boolean(dom && (officeHealthyMap[dom] || officeDomainAccountMap[dom]));
      });
      const healthyRoutesInScope = officeRoutesInScope.filter((v) => isDomainM365Healthy(v.domain));
      if (hStat) {
        hStat.textContent = officeHealthyLoaded
          ? `${healthyRoutesInScope.length}/${officeRoutesInScope.length}`
          : "…";
      }

      // Render Office Account Route VMTAs Filter & Quick-Select Bar (both layouts)
      const officeBar = document.getElementById("pv-office-route-bar");
      if (officeBar) {
        const allInScope = getPvVisibleVmtas(false, true);
        const routePool = allInScope.filter((v) => String(v.vmta_type || "").toLowerCase() === "route");
        if (pmtaSubScope === "default_route" || !routePool.length) {
          officeBar.style.display = "none";
          officeBar.innerHTML = "";
          pvOfficeFilter = "all";
        } else {
          const groups = new Map();
          for (const rv of routePool) {
            const k = getRouteOfficeKey(rv);
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(rv);
          }
          const keys = [...groups.keys()].sort((a, b) => {
            if (a === "__other__") return 1;
            if (b === "__other__") return -1;
            return a.localeCompare(b);
          });
          if (pvOfficeFilter !== "all" && !groups.has(pvOfficeFilter)) pvOfficeFilter = "all";
          officeBar.style.display = "flex";
          const allAct = pvOfficeFilter === "all";
          const sslPoolCnt = routePool.filter((rv) => getRouteModeTag(rv) === "ssl").length;
          const ipPoolCnt = routePool.length - sslPoolCnt;
          const rmodePill = (val, lbl, cnt, col) => {
            const on = pvRouteModeFilter === val;
            return `<button type="button" data-pvm-f="${val}" style="font-size:10.5px;padding:2px 8px;border-radius:999px;border:1px solid ${on ? col : "var(--border)"};background:${on ? col : "var(--bg-card)"};color:${on ? "#fff" : "var(--text)"};font-weight:700;cursor:pointer;">${lbl} (${cnt})</button>`;
          };
          let html = `<span style="display:inline-flex;align-items:center;gap:4px;padding-right:6px;margin-right:4px;border-right:1px solid var(--border);">`
            + rmodePill("all", "All Types", routePool.length, "#475569")
            + rmodePill("ssl", "🔒 SSL", sslPoolCnt, "#059669")
            + rmodePill("ip", "🌐 IP", ipPoolCnt, "#2563eb")
            + `</span>`;
          html += `<span style="font-size:10.5px;font-weight:700;color:var(--text-muted);margin-right:2px;">Route Office:</span>`;
          html += `<button type="button" data-pvo-f="all" style="font-size:10.5px;padding:2px 8px;border-radius:999px;border:1px solid ${allAct ? "var(--accent)" : "var(--border)"};background:${allAct ? "var(--accent)" : "var(--bg-card)"};color:${allAct ? "#fff" : "var(--text)"};font-weight:700;cursor:pointer;">All (${routePool.length})</button>`;
          for (const k of keys) {
            const list = groups.get(k);
            const selN = list.filter((rv) => pvSelectedIds.has(Number(rv.id))).length;
            const allSel = selN === list.length && list.length > 0;
            const isAct = pvOfficeFilter === k;
            const lbl = k === "__other__" ? "🧭 Other Routes" : "🏢 " + k;
            html += `<span style="display:inline-flex;align-items:center;border-radius:999px;overflow:hidden;border:1px solid ${isAct ? "var(--accent)" : "var(--border)"};background:${isAct ? "rgba(59,130,246,0.14)" : "var(--bg-card)"};">`
              + `<button type="button" data-pvo-f="${esc(k)}" title="Filter route VMTAs by ${esc(k === "__other__" ? "Other Routes" : k)}" style="font-size:10.5px;padding:2px 7px;border:0;background:transparent;color:var(--text);font-weight:600;cursor:pointer;">${esc(lbl)} <span style="opacity:.72;font-family:monospace;">${selN}/${list.length}</span></button>`
              + `<button type="button" data-pvo-q="${esc(k)}" title="${allSel ? "Deselect all route VMTAs in " + esc(k === "__other__" ? "Other Routes" : k) : "Select all route VMTAs in " + esc(k === "__other__" ? "Other Routes" : k)}" style="font-size:10.5px;padding:2px 6px;border:0;border-left:1px solid var(--border);background:${allSel ? "var(--accent)" : "transparent"};color:${allSel ? "#fff" : "var(--accent)"};font-weight:800;cursor:pointer;">${allSel ? "✓" : "+"}</button>`
              + `</span>`;
          }
          if (officeOutboundRadarLoaded) {
            const deadNames = [];
            const shAllNames = [];
            for (const k of keys) {
              if (k === "__other__") continue;
              const info = officeOutboundRadarMap[String(k).toLowerCase()];
              if (!info) continue;
              if (info.live_outbound_mode === "smarthost_dead") deadNames.push(info.account_name);
              else if (info.live_outbound_mode === "smarthost_all") {
                const h0 = (((info.live_outbound_smarthosts || [])[0] || {}).smarthosts || [])[0] || "";
                shAllNames.push(`${info.account_name} → ${h0}`);
              }
            }
            if (deadNames.length) {
              html += `<span style="width:100%;display:block;margin-top:4px;padding:5px 9px;border-radius:7px;border:1.5px solid #dc2626;background:rgba(220,38,38,0.10);color:#b91c1c;font-size:11px;font-weight:700;">🚨 WARNING: ${esc(deadNames.join(", "))} has a BROKEN Outbound SmartHost — tests will NOT land in seeds until removed in Exchange!</span>`;
            } else if (shAllNames.length) {
              html += `<span style="width:100%;display:block;margin-top:4px;padding:4px 9px;border-radius:7px;border:1px solid rgba(139,92,246,0.4);background:rgba(139,92,246,0.08);color:#6d28d9;font-size:10.5px;font-weight:600;">🟣 Active SmartHost (*): ${esc(shAllNames.join(" · "))}</span>`;
            }
          }
          officeBar.innerHTML = html;
          officeBar.querySelectorAll("[data-pvm-f]").forEach((btn) => {
            btn.onclick = () => {
              pvRouteModeFilter = btn.dataset.pvmF || "all";
              renderPmtaVmtaPicker();
            };
          });
          officeBar.querySelectorAll("[data-pvo-f]").forEach((btn) => {
            btn.onclick = () => {
              pvOfficeFilter = btn.dataset.pvoF || "all";
              renderPmtaVmtaPicker();
            };
          });
          officeBar.querySelectorAll("[data-pvo-q]").forEach((btn) => {
            btn.onclick = () => {
              const k = btn.dataset.pvoQ;
              const list = groups.get(k) || [];
              const allSel = list.every((rv) => pvSelectedIds.has(Number(rv.id)));
              list.forEach((rv) => {
                if (allSel) pvSelectedIds.delete(Number(rv.id));
                else pvSelectedIds.add(Number(rv.id));
              });
              renderPmtaVmtaPicker();
            };
          });
        }
      }

      const visible = getPvVisibleVmtas(false);
      loadedSpecificVmtas = visible;

      if (isSendLayout) {
        const srvListEl = document.getElementById("sp-srv-list");
        const availListEl = document.getElementById("sp-avail-list");
        const selListEl = document.getElementById("sp-sel-list");
        const srvCntEl = document.getElementById("sp-srv-count");
        const availCntEl = document.getElementById("sp-avail-count");
        const selCntEl = document.getElementById("sp-sel-count");

        // Track 1: Servers listbox
        if (srvListEl) {
          if (srvCntEl) srvCntEl.textContent = `${spSelectedServerIds.size}/${servers.length}`;
          const srvAllBtn = document.getElementById("sp-srv-all");
          const srvClrBtn = document.getElementById("sp-srv-clear");
          if (srvAllBtn) srvAllBtn.classList.toggle("active", servers.length > 0 && spSelectedServerIds.size === servers.length);
          if (srvClrBtn) srvClrBtn.classList.toggle("active", spSelectedServerIds.size === 0);
          srvListEl.innerHTML = servers.length ? servers.map((s) => {
            const sid = Number(s.id);
            const isSel = spSelectedServerIds.has(sid);
            const sRows = allPmtaVmtas.filter((v) =>
              Number(v.server_id) === sid
              && isVmtaKindInScope(v, pmtaSubScope)
              && vmtaMatchesIpVersion(v)
              && (!pvHealthyOnly || String(v.vmta_type || "").toLowerCase() !== "route" || !officeHealthyLoaded || isDomainM365Healthy(v.domain))
            );
            const sSel = isSel ? sRows.filter((v) => pvSelectedIds.has(Number(v.id))).length : 0;
            return `
              <div class="sp-msel-item ${isSel ? "is-selected" : ""}" data-sid="${sid}" title="${esc(s.name)} (${esc(s.main_ip)})">
                <div class="sp-msel-txt">
                  <span class="sp-msel-main">${esc(s.name)}</span>
                  <span class="sp-msel-sub">${esc(s.main_ip || "")} &middot; ${sSel}/${sRows.length}</span>
                </div>
              </div>
            `;
          }).join("") : `<div style="color:var(--text-muted);font-size:11.5px;padding:8px;">No servers found</div>`;
          srvListEl.querySelectorAll(".sp-msel-item").forEach((el) => {
            el.onclick = () => {
              const sid = Number(el.dataset.sid);
              if (spSelectedServerIds.has(sid)) {
                spSelectedServerIds.delete(sid);
              } else {
                spSelectedServerIds.add(sid);
              }
              renderPmtaVmtaPicker();
            };
          });
        }

        const renderVmtaItem = (v, isHl) => {
          const vid = Number(v.id);
          const isRoute = String(v.vmta_type || "").toLowerCase() === "route";
          const dom = String(v.domain || "").trim().toLowerCase();
          const mainLbl = isRoute ? (dom || v.vmta_name || v.ip) : (v.ip || v.vmta_name);
          const routeAcctLbl = isRoute ? (getRouteOfficeName(v) || "Other Routes") : "";
          const subLbl = isRoute
            ? `${routeAcctLbl} · ${v.server_name || ""}`.replace(/^ · | · $/g, "")
            : `${v.server_name || ""} ${dom || v.vmta_name || ""}`.trim();
          const healthDot = (isRoute && officeHealthyLoaded) ? (isDomainM365Healthy(dom) ? "&#10003;" : "!") : "";
          const rmode = isRoute ? getRouteModeTag(v) : "";
          const rmodeBadge = isRoute
            ? (rmode === "ssl"
              ? `<span style="font-size:9.5px;font-weight:700;padding:1px 5px;border-radius:999px;background:rgba(16,185,129,0.16);color:#059669;border:1px solid rgba(16,185,129,0.42);flex-shrink:0;" title="SSL Cert Route${v.route_cert_domain ? ' · ' + esc(v.route_cert_domain) + '.pem' : ''}">🔒 SSL</span>`
              : `<span style="font-size:9.5px;font-weight:700;padding:1px 5px;border-radius:999px;background:rgba(37,99,235,0.13);color:#2563eb;border:1px solid rgba(37,99,235,0.38);flex-shrink:0;" title="IP Relay Route (No SSL Cert)">🌐 IP</span>`)
            : "";
          const tipMode = isRoute ? (rmode === "ssl" ? " · SSL Cert" + (v.route_cert_domain ? " (" + v.route_cert_domain + ".pem)" : "") : " · IP Relay (No SSL)") : "";
          return `
            <div class="sp-msel-item ${isHl ? "is-selected" : ""}" data-vid="${vid}" title="${esc(mainLbl)} — ${esc(v.ip || "")}${esc(tipMode)}">
              <div class="sp-msel-txt">
                <span class="sp-msel-main" style="display:inline-flex;align-items:center;gap:5px;">${rmodeBadge}<span>${esc(mainLbl)}</span></span>
                <span class="sp-msel-sub">${esc(subLbl)}</span>
              </div>
              ${healthDot ? `<span style="font-size:10.5px;font-weight:700;flex-shrink:0;">${healthDot}</span>` : ""}
            </div>
          `;
        };

        if (!pmtaVmtasLoaded) {
          if (availListEl) availListEl.innerHTML = `<div style="color:var(--text-muted);font-size:11.5px;padding:8px;">Loading VMTAs...</div>`;
          if (selListEl) selListEl.innerHTML = `<div style="color:var(--text-muted);font-size:11.5px;padding:8px;">Loading VMTAs...</div>`;
          return;
        }

        const availRows = visible.filter((v) => !pvSelectedIds.has(Number(v.id)));
        const selRows = getSelectedPmtaVmtas();

        if (availCntEl) availCntEl.textContent = String(availRows.length);
        if (selCntEl) selCntEl.textContent = String(selRows.length);

        const noRoutesPausedHint = (pmtaSubScope === "route" && pausedRoutesInfo.count > 0)
          ? `0 active routes (${pausedRoutesInfo.count} hidden — paused Office: ${esc((pausedRoutesInfo.accounts || []).join(", "))})`
          : "";
        const otherIpVer = ipVersion === "ipv4" ? "ipv6" : (ipVersion === "ipv6" ? "ipv4" : "");
        const otherIpCnt = (visible.length === 0 && otherIpVer && spSelectedServerIds.size > 0)
          ? allPmtaVmtas.filter((v) => {
              if (!isVmtaKindInScope(v, pmtaSubScope)) return false;
              if (!spSelectedServerIds.has(Number(v.server_id))) return false;
              const isV6 = String(v.ip || "").includes(":");
              return otherIpVer === "ipv6" ? isV6 : !isV6;
            }).length
          : 0;
        const otherIpHint = otherIpCnt > 0
          ? `No matching ${pmtaSubScope === "route" ? "Domain Routes" : "VMTAs"} (${ipVersion.toUpperCase()}) — <strong>${otherIpCnt} ${otherIpVer.toUpperCase()}</strong> available <button type="button" class="btn btn-xs" data-sp-switch-ip="${otherIpVer}" style="margin-left:4px;padding:1px 7px;font-size:10.5px;">Switch to ${otherIpVer.toUpperCase()}</button> <button type="button" class="btn btn-xs" data-sp-switch-ip="both" style="margin-left:2px;padding:1px 7px;font-size:10.5px;">Both</button>`
          : "";
        const availEmptyMsg = spSelectedServerIds.size === 0
          ? "Select one or more servers on the left"
          : (visible.length === 0
            ? (noRoutesPausedHint || otherIpHint || `No matching ${pmtaSubScope === "route" ? "Domain Routes" : "VMTAs"} (${ipVersion.toUpperCase()})`)
            : `All ${visible.length} matching VMTA${visible.length === 1 ? "" : "s"} are in Selected`);
        const selEmptyMsg = spSelectedServerIds.size === 0
          ? "No servers selected"
          : (noRoutesPausedHint && selRows.length === 0 ? noRoutesPausedHint : "No VMTAs selected");

        if (availListEl) {
          availListEl.innerHTML = availRows.length
            ? availRows.map((v) => renderVmtaItem(v, spAvailHl.has(Number(v.id)))).join("")
            : `<div style="color:var(--text-muted);font-size:11.5px;padding:8px;">${availEmptyMsg}</div>`;
          availListEl.querySelectorAll("[data-sp-switch-ip]").forEach((btn) => {
            btn.onclick = () => {
              const targetVer = btn.dataset.spSwitchIp || "both";
              const targetBtn = document.querySelector(`[data-sp-ipver="${targetVer}"], [data-ip-version="${targetVer}"]`);
              if (targetBtn) {
                targetBtn.click();
              } else {
                ipVersion = targetVer;
                renderPmtaVmtaPicker();
              }
            };
          });
          availListEl.querySelectorAll(".sp-msel-item").forEach((el) => {
            const vid = Number(el.dataset.vid);
            el.onclick = () => {
              if (spAvailHl.has(vid)) spAvailHl.delete(vid);
              else spAvailHl.add(vid);
              el.classList.toggle("is-selected", spAvailHl.has(vid));
            };
            el.ondblclick = () => {
              spAvailHl.delete(vid);
              pvSelectedIds.add(vid);
              renderPmtaVmtaPicker();
            };
          });
        }

        const syncSelAllBtn = () => {
          const allBtn = document.getElementById("pv-select-all");
          if (allBtn) {
            const allHl = selRows.length > 0 && selRows.every((v) => spSelHl.has(Number(v.id)));
            allBtn.classList.toggle("active", allHl);
          }
        };
        if (selListEl) {
          // Prune stale highlights not in current selRows
          const selIdSet = new Set(selRows.map((v) => Number(v.id)));
          Array.from(spSelHl).forEach((id) => { if (!selIdSet.has(id)) spSelHl.delete(id); });
          selListEl.innerHTML = selRows.length
            ? selRows.map((v) => renderVmtaItem(v, spSelHl.has(Number(v.id)))).join("")
            : `<div style="color:var(--text-muted);font-size:11.5px;padding:8px;">${selEmptyMsg}</div>`;
          syncSelAllBtn();
          selListEl.querySelectorAll(".sp-msel-item").forEach((el) => {
            const vid = Number(el.dataset.vid);
            el.onclick = () => {
              if (spSelHl.has(vid)) spSelHl.delete(vid);
              else spSelHl.add(vid);
              el.classList.toggle("is-selected", spSelHl.has(vid));
              syncSelAllBtn();
            };
            el.ondblclick = () => {
              spSelHl.delete(vid);
              pvSelectedIds.delete(vid);
              renderPmtaVmtaPicker();
            };
          });
        }

        if (sumEl) {
          const chosen = getSelectedPmtaVmtas();
          const chosenSrvs = new Set(chosen.map((v) => Number(v.server_id))).size;
          const chosenHealthyRoutes = chosen.filter((v) => String(v.vmta_type || "").toLowerCase() === "route" && isDomainM365Healthy(v.domain)).length;
          sumEl.innerHTML = `
            <span><b>${chosen.length}</b> VMTA${chosen.length === 1 ? "" : "s"} selected across <b>${chosenSrvs}</b> server${chosenSrvs === 1 ? "" : "s"}</span>
            ${showHealthyBar && officeHealthyLoaded ? `<span class="pv-hb pv-hb-ok"><span class="pv-hb-dot"></span>${chosenHealthyRoutes} Healthy Route${chosenHealthyRoutes === 1 ? "" : "s"}</span>` : ""}
          `;
        }
        return;
      }

      // Server Filter Chips
      if (chipsEl) {
        const chosenAll = getSelectedPmtaVmtas();
        const chips = [
          `<button type="button" class="pv-srv-chip ${pvServerFilter === 0 ? "active" : ""}" data-sid="0">
            <span>All Servers</span>
            <span class="pv-chip-cnt">${chosenAll.length}/${visible.length}</span>
          </button>`,
          ...servers.map((s) => {
            const sid = Number(s.id);
            const sRows = allPmtaVmtas.filter((v) =>
              Number(v.server_id) === sid
              && isVmtaKindInScope(v, pmtaSubScope)
              && vmtaMatchesIpVersion(v)
              && (!pvHealthyOnly || String(v.vmta_type || "").toLowerCase() !== "route" || !officeHealthyLoaded || isDomainM365Healthy(v.domain))
            );
            const sSel = sRows.filter((v) => pvSelectedIds.has(Number(v.id))).length;
            return `<button type="button" class="pv-srv-chip ${pvServerFilter === sid ? "active" : ""}" data-sid="${sid}">
              <span>${esc(s.name)}</span>
              <span class="pv-chip-cnt">${sSel}/${sRows.length}</span>
            </button>`;
          }),
        ];
        chipsEl.innerHTML = chips.join("");
        chipsEl.querySelectorAll(".pv-srv-chip").forEach((b) => {
          b.onclick = () => {
            pvServerFilter = Number(b.dataset.sid || 0);
            renderPmtaVmtaPicker();
          };
        });
      }

      if (!pmtaVmtasLoaded) {
        groupsEl.innerHTML = `<div style="color:var(--text-muted);padding:14px;font-size:12.5px;">Loading PowerMTA VMTAs &amp; Domain Routes...</div>`;
        return;
      }

      const targetServers = pvServerFilter ? servers.filter((s) => Number(s.id) === pvServerFilter) : servers;
      groupsEl.innerHTML = targetServers.map((s) => {
        const sid = Number(s.id);
        const rows = visible.filter((v) => Number(v.server_id) === sid);
        const selCnt = rows.filter((v) => pvSelectedIds.has(Number(v.id))).length;
        const bodyHtml = rows.length
          ? rows.map((v) => {
              const vid = Number(v.id);
              const checked = pvSelectedIds.has(vid);
              const isRoute = String(v.vmta_type || "").toLowerCase() === "route";
              const dom = String(v.domain || "").trim().toLowerCase();
              const mainLbl = isRoute ? (dom || v.vmta_name || v.ip) : (v.ip || v.vmta_name);
              const subLbl = isRoute ? `${v.vmta_name || ""} · ${v.ip || ""}` : `${v.vmta_name || ""}${dom ? ` · ${dom}` : ""}`;
              const acctInfo = dom ? officeDomainAccountMap[dom] : null;
              const tenantChip = acctInfo ? `<span class="pv-tenant-tag">${esc(acctInfo.account_name)}</span>` : "";
              const ipvLabel = String(v.ip || "").includes(":") ? "IPv6" : "IPv4";
              const kindBadge = isRoute
                ? `<span class="badge badge-blue" style="font-size:10px;padding:1px 6px;">Route</span>`
                : `<span class="badge badge-gray" style="font-size:10px;padding:1px 6px;">${ipvLabel}</span>`;
              const m365Badge = isRoute ? m365HealthBadgeHtml(dom) : "";
              return `
                <label class="pv-row ${checked ? "is-checked" : ""}">
                  <span class="pv-row-left">
                    <input type="checkbox" class="pt-vmta-cb" value="${vid}" ${checked ? "checked" : ""}>
                    <span class="pv-row-txt">
                      <span class="pv-row-main" title="${esc(mainLbl)}">${esc(mainLbl)}</span>
                      <span class="pv-row-sub" title="${esc(subLbl)}">${esc(subLbl)}</span>
                    </span>
                  </span>
                  <span class="pv-row-meta">
                    ${tenantChip}
                    ${kindBadge}
                    ${m365Badge}
                    <span class="pt-ip-hbadge" data-ip="${esc(v.ip)}">${healthBadgeHtml("ip", v.ip)}</span>
                  </span>
                </label>
              `;
            }).join("")
          : `<div style="color:var(--text-muted);padding:12px;text-align:center;font-size:12px;">${(pmtaSubScope === "route" && pausedRoutesInfo.count > 0) ? `No active Domain Routes on ${esc(s.name)} (${pausedRoutesInfo.count} route${pausedRoutesInfo.count === 1 ? "" : "s"} hidden — paused Office: ${esc((pausedRoutesInfo.accounts || []).join(", "))}).` : `No matching ${pmtaSubScope === "route" ? "Domain Routes" : "VMTAs"} on ${esc(s.name)}.`}</div>`;

        return `
          <div class="pv-srv-card">
            <div class="pv-srv-head">
              <div class="pv-srv-head-left">
                <b style="font-size:13px;">${esc(s.name)}</b>
                <span class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc(s.main_ip)}</span>
                <span class="badge ${selCnt > 0 ? "badge-blue" : "badge-gray"}" style="font-size:10.5px;padding:1px 7px;">${selCnt}/${rows.length}</span>
                <span class="pt-ip-hbadge" data-ip="${esc(s.main_ip)}">${healthBadgeHtml("ip", s.main_ip)}</span>
              </div>
              <div class="o365-links">
                <button type="button" class="o365-link-btn pv-srv-act" data-sid="${sid}" data-act="all">All</button>
                ${showHealthyBar ? `<span>·</span><button type="button" class="o365-link-btn pv-srv-act" data-sid="${sid}" data-act="healthy" style="color:var(--success);font-weight:700;">Healthy</button>` : ""}
                <span>·</span>
                <button type="button" class="o365-link-btn muted pv-srv-act" data-sid="${sid}" data-act="none">None</button>
              </div>
            </div>
            <div class="pv-srv-body">${bodyHtml}</div>
          </div>
        `;
      }).join("");

      groupsEl.querySelectorAll(".pt-vmta-cb").forEach((cb) => {
        cb.onchange = () => {
          const id = Number(cb.value);
          if (cb.checked) pvSelectedIds.add(id);
          else pvSelectedIds.delete(id);
          renderPmtaVmtaPicker();
        };
      });

      groupsEl.querySelectorAll(".pv-srv-act").forEach((btn) => {
        btn.onclick = () => {
          const sid = Number(btn.dataset.sid);
          const act = btn.dataset.act;
          const rows = visible.filter((v) => Number(v.server_id) === sid);
          if (act === "healthy" && !officeHealthyLoaded) {
            loadOfficeHealthyDomains(false).then(() => {
              getPvVisibleVmtas(true).filter((v) => Number(v.server_id) === sid).forEach((v) => {
                if (isDomainM365Healthy(v.domain)) pvSelectedIds.add(Number(v.id));
                else if (String(v.vmta_type || "").toLowerCase() === "route") pvSelectedIds.delete(Number(v.id));
              });
              renderPmtaVmtaPicker();
            });
            return;
          }
          rows.forEach((v) => {
            const vid = Number(v.id);
            if (act === "all") pvSelectedIds.add(vid);
            else if (act === "none") pvSelectedIds.delete(vid);
            else if (act === "healthy") {
              if (isDomainM365Healthy(v.domain)) pvSelectedIds.add(vid);
              else if (String(v.vmta_type || "").toLowerCase() === "route") pvSelectedIds.delete(vid);
            }
          });
          renderPmtaVmtaPicker();
        };
      });

      if (sumEl) {
        const chosen = getSelectedPmtaVmtas();
        const chosenSrvs = new Set(chosen.map((v) => Number(v.server_id))).size;
        const chosenHealthyRoutes = chosen.filter((v) => String(v.vmta_type || "").toLowerCase() === "route" && isDomainM365Healthy(v.domain)).length;
        sumEl.innerHTML = `
          <span><b>${chosen.length}</b> VMTA${chosen.length === 1 ? "" : "s"} selected across <b>${chosenSrvs}</b> server${chosenSrvs === 1 ? "" : "s"}</span>
          ${showHealthyBar && officeHealthyLoaded ? `<span class="pv-hb pv-hb-ok"><span class="pv-hb-dot"></span>${chosenHealthyRoutes} Healthy Office Route${chosenHealthyRoutes === 1 ? "" : "s"}</span>` : ""}
        `;
      }
    };

    const loadPmtaVmtas = async (resetSelection = false) => {
      try {
        const res = await API.get("/api/infrastructure/vmtas?vmta_type=default,route&limit=10000");
        pausedRoutesInfo = (res && res.paused_routes) || { count: 0, accounts: [] };
        allPmtaVmtas = (res.vmtas || []).filter((v) => {
          const vt = String(v.vmta_type || "").toLowerCase();
          return vt !== "smtp" && vt !== "oauth2" && vt !== "oath2" && vt !== "oauth2-gmail" && vt !== "relay";
        });
        pmtaVmtasLoaded = true;
        if (resetSelection || !pvSelectedIds.size) {
          pvSelectedIds.clear();
          if (prefill.vmta_id) {
            const targetId = Number(prefill.vmta_id);
            const targetRow = allPmtaVmtas.find((v) => Number(v.id) === targetId);
            if (targetRow) {
              if (targetRow.server_id) spSelectedServerIds.add(Number(targetRow.server_id));
              if (String(targetRow.ip || "").includes(":") && ipVersion === "ipv4") {
                ipVersion = "ipv6";
                document.querySelectorAll(".pt-ipver").forEach((b) => {
                  b.className = isSendLayout
                    ? `sp-tool-btn pt-ipver ${b.dataset.ipv === ipVersion ? "active" : ""}`
                    : `btn btn-sm pt-ipver ${b.dataset.ipv === ipVersion ? "btn-primary" : "btn-ghost"}`;
                });
              }
              if (String(targetRow.vmta_type || "").toLowerCase() === "route" && pmtaSubScope === "default_route") {
                pmtaSubScope = "route";
                const selEl = document.getElementById("sp-vmta-scope-sel");
                if (selEl) selEl.value = pmtaSubScope;
                document.querySelectorAll(".pt-pscope").forEach((b) => {
                  b.className = `btn btn-sm pt-pscope ${b.dataset.ps === pmtaSubScope ? "btn-primary" : "btn-ghost"}`;
                });
              }
            }
            pvSelectedIds.add(targetId);
          } else {
            getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
          }
        }
        renderPmtaVmtaPicker();
      } catch (err) {
        const g = document.getElementById("pv-groups");
        if (g) g.innerHTML = `<div class="alert alert-danger" style="margin:0;">Failed to load VMTAs: ${esc(err.message)}</div>`;
      }
    };

    document.querySelectorAll(".pt-pscope").forEach((btn) => {
      btn.onclick = () => {
        pmtaSubScope = btn.dataset.ps;
        document.querySelectorAll(".pt-pscope").forEach((b) => {
          b.className = `btn btn-sm pt-pscope ${b.dataset.ps === pmtaSubScope ? "btn-primary" : "btn-ghost"}`;
        });
        // Auto-select all visible VMTAs of the newly chosen scope if none are selected in that scope yet
        if (getSelectedPmtaVmtas().length === 0) {
          getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
        }
        renderPmtaVmtaPicker();
      };
    });

    document.querySelectorAll(".pt-ipver").forEach((btn) => {
      btn.onclick = () => {
        ipVersion = btn.dataset.ipv;
        document.querySelectorAll(".pt-ipver").forEach((b) => {
          if (isSendLayout) {
            b.className = `sp-tool-btn pt-ipver ${b.dataset.ipv === ipVersion ? "active" : ""}`;
          } else {
            b.className = `btn btn-sm pt-ipver ${b.dataset.ipv === ipVersion ? "btn-primary" : "btn-ghost"}`;
          }
        });
        if (getSelectedPmtaVmtas().length === 0) {
          getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
        }
        renderPmtaVmtaPicker();
      };
    });

    if (isSendLayout) {
      document.getElementById("sp-srv-all")?.addEventListener("click", () => {
        servers.forEach((s) => {
          const sid = Number(s.id);
          if (sid) spSelectedServerIds.add(sid);
        });
        if (getSelectedPmtaVmtas().length === 0) {
          getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
        }
        renderPmtaVmtaPicker();
      });
      document.getElementById("sp-srv-clear")?.addEventListener("click", () => {
        spSelectedServerIds.clear();
        spAvailHl.clear();
        spSelHl.clear();
        renderPmtaVmtaPicker();
      });
      document.getElementById("sp-avail-hl-all")?.addEventListener("click", () => {
        getPvVisibleVmtas(false).forEach((v) => {
          const vid = Number(v.id);
          if (!pvSelectedIds.has(vid)) spAvailHl.add(vid);
        });
        renderPmtaVmtaPicker();
      });
      document.getElementById("sp-avail-hl-none")?.addEventListener("click", () => {
        spAvailHl.clear();
        renderPmtaVmtaPicker();
      });
      const doSpAdd = () => {
        if (!spAvailHl.size) {
          toast("Click one or more Available VMTAs first (or double-click a row).", "err");
          return;
        }
        spSelHl.clear();
        spAvailHl.forEach((vid) => {
          pvSelectedIds.add(vid);
          spSelHl.add(vid);
        });
        spAvailHl.clear();
        renderPmtaVmtaPicker();
      };
      const doSpRem = () => {
        if (!spSelHl.size) {
          toast("Click one or more Selected VMTAs first (or double-click a row).", "err");
          return;
        }
        spSelHl.forEach((vid) => pvSelectedIds.delete(vid));
        spSelHl.clear();
        renderPmtaVmtaPicker();
      };
      document.getElementById("sp-move-add")?.addEventListener("click", doSpAdd);
      document.getElementById("sp-move-add-top")?.addEventListener("click", doSpAdd);
      document.getElementById("sp-move-rem")?.addEventListener("click", doSpRem);
      document.getElementById("sp-move-rem-top")?.addEventListener("click", doSpRem);

      document.getElementById("sp-vmta-scope-sel")?.addEventListener("change", (e) => {
        pmtaSubScope = e.target.value || "default_route";
        if (getSelectedPmtaVmtas().length === 0) {
          getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
        }
        renderPmtaVmtaPicker();
      });

      document.getElementById("sp-copy-doms")?.addEventListener("click", () => {
        const allSel = getSelectedPmtaVmtas();
        const src = spSelHl.size ? allSel.filter((v) => spSelHl.has(Number(v.id))) : allSel;
        const doms = Array.from(new Set((src.length ? src : allSel).map((v) => String(v.domain || "").trim()).filter(Boolean)));
        if (!doms.length) return toast("No domains in selected VMTAs.", "err");
        navigator.clipboard?.writeText(doms.join("\n")).then(() => toast(`Copied ${doms.length} domain(s).`));
      });
      document.getElementById("sp-copy-ips")?.addEventListener("click", () => {
        const allSel = getSelectedPmtaVmtas();
        const src = spSelHl.size ? allSel.filter((v) => spSelHl.has(Number(v.id))) : allSel;
        const ips = Array.from(new Set((src.length ? src : allSel).map((v) => String(v.ip || "").trim()).filter(Boolean)));
        if (!ips.length) return toast("No IPs in selected VMTAs.", "err");
        navigator.clipboard?.writeText(ips.join("\n")).then(() => toast(`Copied ${ips.length} IP(s).`));
      });

      const applySpFilterSelect = () => {
        const raw = (document.getElementById("sp-filter-query")?.value || "").trim();
        const ftype = document.getElementById("sp-filter-type")?.value || "contains";
        const terms = raw.split(/[\r\n,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
        if (!terms.length) return toast("Paste at least one IP, server, or domain in Filter Select.", "err");
        const pool = getPvVisibleVmtas(false);
        const matches = (v) => {
          const vals = [v.vmta_name, v.domain, v.ip, v.server_name, v.rdns].map((x) => String(x || "").trim().toLowerCase()).filter(Boolean);
          if (ftype === "exact") return terms.some((t) => vals.includes(t));
          return terms.some((t) => vals.some((s) => s.includes(t)));
        };
        let count = 0;
        if (ftype === "exclude") {
          pool.forEach((v) => {
            if (matches(v) && pvSelectedIds.delete(Number(v.id))) count++;
          });
          toast(`Excluded ${count} matching VMTA(s) from Selected.`);
        } else {
          pvSelectedIds.clear();
          pool.forEach((v) => {
            if (matches(v)) {
              pvSelectedIds.add(Number(v.id));
              count++;
            }
          });
          toast(`Selected ${count} matching VMTA(s).`);
        }
        spAvailHl.clear();
        spSelHl.clear();
        renderPmtaVmtaPicker();
      };
      document.getElementById("sp-filter-apply")?.addEventListener("click", applySpFilterSelect);
      document.getElementById("sp-filter-clear")?.addEventListener("click", () => {
        const el = document.getElementById("sp-filter-query");
        if (el) el.value = "";
      });
      document.getElementById("sp-filter-query")?.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          applySpFilterSelect();
        }
      });
    }

    document.getElementById("pv-search")?.addEventListener("input", (e) => {
      pvSearchQuery = e.target.value || "";
      renderPmtaVmtaPicker();
    });

    document.getElementById("pv-healthy-toggle")?.addEventListener("click", async () => {
      pvHealthyOnly = !pvHealthyOnly;
      if (pvHealthyOnly && !officeHealthyLoaded) {
        await loadOfficeHealthyDomains(false);
      }
      if (pvHealthyOnly) {
        // Keep only healthy routes checked when toggling Healthy Only ON
        allPmtaVmtas.forEach((v) => {
          if (String(v.vmta_type || "").toLowerCase() === "route" && !isDomainM365Healthy(v.domain)) {
            pvSelectedIds.delete(Number(v.id));
          }
        });
        // If nothing checked in scope, auto-select all visible healthy routes
        if (!getSelectedPmtaVmtas().length) {
          getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
        }
      }
      renderPmtaVmtaPicker();
    });

    document.getElementById("pv-healthy-refresh")?.addEventListener("click", () => loadOfficeHealthyDomains(true));
    document.getElementById("pv-reload-vmtas")?.addEventListener("click", () => loadPmtaVmtas(false));

    document.getElementById("pv-select-healthy")?.addEventListener("click", async () => {
      if (!officeHealthyLoaded) await loadOfficeHealthyDomains(false);
      let cnt = 0;
      if (isSendLayout) spSelHl.clear();
      getPvVisibleVmtas(true).forEach((v) => {
        const vid = Number(v.id);
        if (String(v.vmta_type || "").toLowerCase() === "route") {
          if (isDomainM365Healthy(v.domain)) {
            pvSelectedIds.add(vid);
            if (isSendLayout) spSelHl.add(vid);
            cnt += 1;
          } else {
            pvSelectedIds.delete(vid);
          }
        }
      });
      renderPmtaVmtaPicker();
      toast(`Selected ${cnt} Microsoft-Healthy Office Route(s).`);
    });

    document.getElementById("pv-select-all")?.addEventListener("click", () => {
      getPvVisibleVmtas(false).forEach((v) => pvSelectedIds.add(Number(v.id)));
      spAvailHl.clear();
      if (isSendLayout) {
        getSelectedPmtaVmtas().forEach((v) => spSelHl.add(Number(v.id)));
      }
      renderPmtaVmtaPicker();
    });

    document.getElementById("pv-select-none")?.addEventListener("click", () => {
      getPvVisibleVmtas(true).forEach((v) => pvSelectedIds.delete(Number(v.id)));
      getSelectedPmtaVmtas().forEach((v) => pvSelectedIds.delete(Number(v.id)));
      spSelHl.clear();
      renderPmtaVmtaPicker();
    });

    document.getElementById("pt-check-ip-health").onclick = async () => {
      const btn = document.getElementById("pt-check-ip-health");
      const ipSet = new Set();
      const domSet = new Set();
      const chosen = getSelectedPmtaVmtas();
      (chosen.length ? chosen : allPmtaVmtas).slice(0, 60).forEach((v) => {
        if (v.ip) ipSet.add(v.ip);
        if (v.domain && v.domain.includes(".")) domSet.add(v.domain);
      });
      servers.forEach((s) => { if (s.main_ip) ipSet.add(s.main_ip); });
      if (!ipSet.size && !domSet.size) return toast("No IPs selected to scan.", "err");
      btn.disabled = true;
      btn.textContent = "Scanning RBLs & DNS...";
      try {
        const res = await API.post("/api/intel/health-check", {
          ips: Array.from(ipSet),
          domains: Array.from(domSet),
          force: false,
        });
        Object.assign(window._healthCache.ips, res.ips || {});
        Object.assign(window._healthCache.domains, res.domains || {});
        repaintRunnerHealthBadges();
        const s = res.ip_summary || {};
        const ds = res.domain_summary || {};
        document.getElementById("pt-health-summary").innerHTML = `
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:12px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-card);">
            <b>Pre-Send Health:</b>
            <span class="badge badge-green">Clean IPs: ${s.clean || 0}</span>
            ${s.warn ? `<span class="badge badge-amber">rDNS Warn: ${s.warn}</span>` : ""}
            ${s.listed ? `<span class="badge badge-red">Blacklisted IPs: ${s.listed}</span>` : ""}
            ${ds.total ? `<span class="badge badge-blue">Domains Checked: ${ds.total} (${ds.healthy || 0} OK · ${ds.broken || 0} Broken)</span>` : ""}
            <span style="color:var(--text-muted);">Click any pill for full RBL / DNS report.</span>
          </div>
        `;
        toast(`Scanned ${s.total || 0} IP(s)${ds.total ? ` & ${ds.total} domain(s)` : ""}.`);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Check IP Blacklists & rDNS";
      }
    };

    // Kick off non-blocking initial loads for PMTA VMTAs & live Microsoft 365 Healthy domains
    loadPmtaVmtas(true);
    loadOfficeHealthyDomains(false);

    // --- Office 365 Multi-Account Command Deck (V2) + Separate Create/Delete Popup Modal ---
    const O365_ACCT_COLORS = ["#3b82f6", "#22c55e", "#a855f7", "#f97316", "#06b6d4", "#ec4899", "#eab308", "#14b8a6"];
    const officeAccountMap = new Map(
      officeAccounts.map((a, idx) => [Number(a.id), { ...a, _color: O365_ACCT_COLORS[idx % O365_ACCT_COLORS.length], _order: idx }])
    );
    const getOfficeAcctColor = (aid) => {
      const rec = officeAccountMap.get(Number(aid));
      if (rec) return rec._color;
      return O365_ACCT_COLORS[Math.abs(Number(aid || 0)) % O365_ACCT_COLORS.length];
    };
    const getOfficeAcctName = (aid, fallback = "") => {
      const rec = officeAccountMap.get(Number(aid));
      return (rec && rec.name) || fallback || (aid ? `Account #${aid}` : "");
    };
    const isOfficeAcctWarmedUp = (a) => {
      if (!a || a.is_paused) return false;
      if (typeof a.is_warmed_up === "boolean") return a.is_warmed_up;
      const lbl = String(a.account_label || "").trim().toLowerCase();
      if (lbl === "warmed_up") return true;
      if (lbl) return false;
      return String(a.warmup_bookmark?.status || "").trim().toLowerCase() === "warmed_up";
    };
    const getWarmedOfficeAccounts = () => officeAccounts.filter(isOfficeAcctWarmedUp);
    const getWarmedAccountIdSet = () => new Set(getWarmedOfficeAccounts().map((a) => Number(a.id)));

    let allOfficeDomains = [];
    let allOfficeUsers = [];
    const officeSkusByAccount = {};
    const domainToAccountMap = new Map();
    const selectedOfficeAccountIds = new Set();
    const selectedOfficeServerIds = new Set();
    let selectedOfficeDomains = new Set();
    let selectedOfficeUserIds = new Set();
    const expandedOfficeAccountIds = new Set();
    let officeUserSearch = "";
    let officeDataLoaded = false;

    const isGraphDep = (d) =>
      String(d?.transport || "").toLowerCase() === "graph" || String(d?.vmta_name || "").includes("-g-");

    // Bidirectional Graph <-> SMTP: any active user deployed on a server (SMTP or Graph) is testable in BOTH modes!
    const getUserModeDeps = (u, mode = testMode) => {
      const wantGraph = mode === "office_graph";
      const depAll = (u.deployed_servers || []).filter((d) => d && d.active !== false && d.vmta_name);
      const bySrv = new Map();
      depAll.forEach((d) => {
        const sid = Number(d.server_id || 0);
        if (!sid) return;
        const exact = wantGraph ? isGraphDep(d) : !isGraphDep(d);
        const prev = bySrv.get(sid);
        if (!prev || (exact && !prev._exact)) {
          bySrv.set(sid, { ...d, _exact: exact });
        }
      });
      return Array.from(bySrv.values());
    };

    const getOfficeAccountUserCounts = (mode = testMode) => {
      const warmedAccts = getWarmedOfficeAccounts();
      const warmedSet = getWarmedAccountIdSet();
      const counts = {};
      warmedAccts.forEach((a) => { counts[Number(a.id)] = 0; });
      allOfficeUsers.forEach((u) => {
        const aid = Number(u.account_id || 0);
        if (!aid || !warmedSet.has(aid)) return;
        if (getUserModeDeps(u, mode).length > 0) {
          counts[aid] = (counts[aid] || 0) + 1;
        }
      });
      return counts;
    };

    const getOfficeServerUserCounts = (mode = testMode, accountIdsSet = selectedOfficeAccountIds) => {
      const warmedSet = getWarmedAccountIdSet();
      const sets = {};
      const byAcct = {};
      servers.forEach((s) => {
        sets[Number(s.id)] = new Set();
        byAcct[Number(s.id)] = {};
      });
      allOfficeUsers.forEach((u) => {
        const aid = Number(u.account_id || 0);
        if (!warmedSet.has(aid)) return;
        if (accountIdsSet && !accountIdsSet.has(aid)) return;
        const uid = Number(u.id);
        getUserModeDeps(u, mode).forEach((d) => {
          const sid = Number(d.server_id || 0);
          if (!sid) return;
          if (!sets[sid]) { sets[sid] = new Set(); byAcct[sid] = {}; }
          sets[sid].add(uid);
          if (!byAcct[sid][aid]) byAcct[sid][aid] = new Set();
          byAcct[sid][aid].add(uid);
        });
      });
      const counts = {};
      const breakdown = {};
      Object.keys(sets).forEach((k) => {
        const sid = Number(k);
        counts[sid] = sets[sid].size;
        breakdown[sid] = {};
        Object.keys(byAcct[sid] || {}).forEach((ak) => {
          breakdown[sid][Number(ak)] = byAcct[sid][ak].size;
        });
      });
      return { counts, breakdown };
    };

    const getVisibleOfficeUsers = (mode = testMode, ignoreHealthyFilter = false) => {
      if (!selectedOfficeAccountIds.size || !selectedOfficeServerIds.size) return [];
      const warmedSet = getWarmedAccountIdSet();
      return allOfficeUsers.filter((u) => {
        const aid = Number(u.account_id || 0);
        if (!warmedSet.has(aid) || !selectedOfficeAccountIds.has(aid)) return false;
        if (!ignoreHealthyFilter && officeHealthyOnly && officeHealthyLoaded) {
          if (!isDomainM365Healthy(u.domain)) return false;
        }
        const deps = getUserModeDeps(u, mode);
        return deps.some((d) => selectedOfficeServerIds.has(Number(d.server_id || 0)));
      });
    };

    const getPrimarySelectedOfficeAccountId = () => {
      const warmedAccts = getWarmedOfficeAccounts();
      for (const a of warmedAccts) {
        if (selectedOfficeAccountIds.has(Number(a.id))) return Number(a.id);
      }
      if (warmedAccts.length) return Number(warmedAccts[0].id);
      return officeAccounts.length ? Number(officeAccounts[0].id) : 0;
    };

    const ensureOfficeAccountSkus = async (aid) => {
      const idNum = Number(aid || 0);
      if (!idNum) return [];
      if (Array.isArray(officeSkusByAccount[idNum])) return officeSkusByAccount[idNum];
      try {
        const res = await API.get(`/api/office/accounts/${idNum}/skus`);
        officeSkusByAccount[idNum] = res.skus || [];
      } catch {
        officeSkusByAccount[idNum] = [];
      }
      return officeSkusByAccount[idNum];
    };

    const updateOfficeLaunchSummary = () => {
      const strip = document.getElementById("pt-o365-launch-strip");
      const visibleUsers = getVisibleOfficeUsers();
      const visSet = new Set(visibleUsers.map((u) => Number(u.id)));
      const checkedUsers = visibleUsers.filter((u) => selectedOfficeUserIds.has(Number(u.id)));

      const byAcct = new Map();
      checkedUsers.forEach((u) => {
        const aid = Number(u.account_id || 0);
        if (!byAcct.has(aid)) byAcct.set(aid, { aid, name: getOfficeAcctName(aid, u.account_name), count: 0 });
        byAcct.get(aid).count += 1;
      });
      const acctChips = Array.from(byAcct.values()).sort((a, b) => {
        const oa = officeAccountMap.get(a.aid)?._order ?? 999;
        const ob = officeAccountMap.get(b.aid)?._order ?? 999;
        return oa - ob;
      });
      const srvNames = servers.filter((s) => selectedOfficeServerIds.has(Number(s.id))).map((s) => s.name);

      if (strip) {
        if (!officeAccounts.length) {
          strip.innerHTML = `<span style="color:var(--warning);">No Office 365 accounts configured yet.</span>`;
        } else if (!checkedUsers.length) {
          const hint = !selectedOfficeAccountIds.size
            ? "Select at least 1 Office account above to begin."
            : (!selectedOfficeServerIds.size
              ? "Select at least 1 PowerMTA server above to list deployed users."
              : "No users checked yet — click All or '+ Create Users' to deploy test users.");
          strip.innerHTML = `<span style="color:var(--text-muted);">${esc(hint)}</span>`;
        } else {
          const chipsHtml = acctChips.map((c) => `
            <span class="o365-acct-chip">
              <span class="o365-dot" style="background:${getOfficeAcctColor(c.aid)};"></span>
              <span>${esc(c.name)}</span>
              <span style="color:var(--text-muted);font-weight:700;">(${c.count})</span>
            </span>
          `).join(`<span style="color:var(--text-muted);font-weight:700;">+</span>`);
          strip.innerHTML = `
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">Ready:</span>
              ${chipsHtml}
              <span style="color:var(--text-muted);">&#8594;</span>
              <span style="font-weight:600;">${esc(srvNames.join(", "))}</span>
            </div>
            <span class="badge ${testMode === "office_graph" ? "badge-green" : "badge-blue"}" style="font-size:11px;">
              ${checkedUsers.length} user${checkedUsers.length === 1 ? "" : "s"} · ${acctChips.length} account${acctChips.length === 1 ? "" : "s"} · ${selectedOfficeServerIds.size} server${selectedOfficeServerIds.size === 1 ? "" : "s"}
            </span>
          `;
        }
      }

      // Dynamically reflect multi-account target count on the main Launch button
      const submitBtn = document.getElementById("pt-submit-btn");
      if (submitBtn && !submitBtn.disabled && isOfficeAny(testMode)) {
        const isGraph = testMode === "office_graph";
        if (checkedUsers.length > 0 && acctChips.length >= 2) {
          submitBtn.textContent = isGraph
            ? `Run Multi-Account Graph Test (${checkedUsers.length} users · ${acctChips.length} accounts)`
            : `Run Multi-Account Office Test (${checkedUsers.length} users · ${acctChips.length} accounts)`;
        } else if (checkedUsers.length > 0) {
          submitBtn.textContent = isGraph
            ? `Run Office 365 Graph API Test (${checkedUsers.length} user${checkedUsers.length === 1 ? "" : "s"})`
            : `Run Office 365 Test (${checkedUsers.length} user${checkedUsers.length === 1 ? "" : "s"})`;
        } else {
          submitBtn.textContent = isGraph ? "Run Office 365 Graph API Test" : "Run Office 365 Test (Existing Users)";
        }
      }
      // Keep visSet referenced cleanly
      void visSet;
    };

    const renderOfficeDomainList = () => {
      const cntEl = document.getElementById("pt-o365-dom-count");
      if (!cntEl) return;
      const warmedSet = getWarmedAccountIdSet();
      const warmedDoms = allOfficeDomains.filter((d) => warmedSet.has(Number(d.account_id)));
      const acctDomCount = warmedDoms.filter((d) => selectedOfficeAccountIds.has(Number(d.account_id))).length;
      cntEl.textContent = selectedOfficeAccountIds.size
        ? `${acctDomCount} verified across ${selectedOfficeAccountIds.size} warmed acct${selectedOfficeAccountIds.size === 1 ? "" : "s"} · Auto-detects Warmed Up accounts`
        : `${warmedDoms.length} verified across Warmed Up accounts`;
    };

    const renderOfficeAccountPills = () => {
      const wrap = document.getElementById("pt-o365-acc-pills");
      const stat = document.getElementById("pt-o365-acc-stat");
      if (!wrap) return;
      const isGraph = testMode === "office_graph";
      const warmedAccts = getWarmedOfficeAccounts();
      const warmedSet = getWarmedAccountIdSet();
      const hiddenNonWarmed = Math.max(0, officeAccounts.length - warmedAccts.length);

      // Strictly purge any non-warmed account IDs from active test selection
      Array.from(selectedOfficeAccountIds).forEach((id) => {
        if (!warmedSet.has(Number(id))) selectedOfficeAccountIds.delete(id);
      });

      const acctCounts = getOfficeAccountUserCounts(testMode);
      const sorted = [...warmedAccts].sort((a, b) => {
        const ca = acctCounts[Number(a.id)] || 0;
        const cb = acctCounts[Number(b.id)] || 0;
        if ((cb > 0) !== (ca > 0)) return cb > 0 ? 1 : -1;
        return (officeAccountMap.get(Number(a.id))?._order ?? 0) - (officeAccountMap.get(Number(b.id))?._order ?? 0);
      });
      const totalSelectedUsers = sorted.reduce((sum, a) => sum + (selectedOfficeAccountIds.has(Number(a.id)) ? (acctCounts[Number(a.id)] || 0) : 0), 0);
      if (stat) {
        const hiddenNote = hiddenNonWarmed ? ` · ${hiddenNonWarmed} warming hidden` : "";
        stat.textContent = `${selectedOfficeAccountIds.size} of ${warmedAccts.length} warmed selected · ${totalSelectedUsers} ${isGraph ? "Graph/SMTP" : "SMTP/Graph"} user${totalSelectedUsers === 1 ? "" : "s"}${hiddenNote}`;
      }
      if (!sorted.length) {
        wrap.innerHTML = `<span style="font-size:12px;color:var(--warning);">No Warmed Up Office 365 accounts available for testing/sending (${hiddenNonWarmed} still warming up). Mark an account as <b>Warmed Up</b> in <b>Office Warmup &amp; Health</b> first.</span>`;
        return;
      }
      wrap.innerHTML = sorted.map((a) => {
        const aid = Number(a.id);
        const active = selectedOfficeAccountIds.has(aid);
        const cnt = acctCounts[aid] || 0;
        const color = getOfficeAcctColor(aid);
        const cls = [
          "o365-pill",
          active ? (isGraph ? "active-green" : "active") : "",
          cnt === 0 ? "empty" : "",
          a.is_paused ? "paused" : "",
        ].filter(Boolean).join(" ");
        const title = `${a.name} [Warmed Up] — ${a.org_name || a.primary_domain || ""} (${a.verified_domains_count || 0} domains · ${cnt} unified SMTP+Graph users)${a.is_paused ? " [PAUSED]" : ""}`;
        return `
          <button type="button" class="${cls}" data-aid="${aid}" title="${esc(title)}">
            <span class="o365-dot" style="background:${color};"></span>
            <span>${esc(a.name)}</span>
            ${a.is_paused ? `<span class="badge badge-red" style="font-size:9.5px;padding:0 5px;">Paused</span>` : ""}
            <span class="o365-pill-cnt">${cnt}</span>
          </button>
        `;
      }).join("");

      wrap.querySelectorAll(".o365-pill").forEach((btn) => {
        btn.onclick = () => {
          const aid = Number(btn.dataset.aid);
          const turningOn = !selectedOfficeAccountIds.has(aid);
          if (turningOn) {
            selectedOfficeAccountIds.add(aid);
            // Auto-enable servers where this account has deployed users in current mode
            const hasPastedFilter = Boolean((document.getElementById("pt-o365-dom-paste")?.value || "").trim());
            allOfficeUsers.forEach((u) => {
              if (Number(u.account_id) !== aid) return;
              const deps = getUserModeDeps(u, testMode);
              if (!deps.length) return;
              deps.forEach((d) => selectedOfficeServerIds.add(Number(d.server_id)));
              const dom = String(u.domain || "").toLowerCase();
              if (!hasPastedFilter || selectedOfficeDomains.has(dom)) {
                selectedOfficeUserIds.add(Number(u.id));
              }
            });
            if (selectedOfficeAccountIds.size <= 3) expandedOfficeAccountIds.add(aid);
          } else {
            selectedOfficeAccountIds.delete(aid);
            allOfficeUsers.forEach((u) => {
              if (Number(u.account_id) === aid) selectedOfficeUserIds.delete(Number(u.id));
            });
          }
          renderOfficeAccountPills();
          renderOfficeServerPills();
          renderOfficeDomainList();
          renderOfficeUsersList();
          syncPushSkuOptions();
        };
      });
    };

    const renderOfficeServerPills = (autoSelectDeployed = false) => {
      const wrap = document.getElementById("pt-o365-srv-pills");
      const stat = document.getElementById("pt-o365-srv-stat");
      if (!wrap) return;
      const isGraph = testMode === "office_graph";
      const { counts, breakdown } = getOfficeServerUserCounts(testMode, selectedOfficeAccountIds);
      if (autoSelectDeployed) {
        selectedOfficeServerIds.clear();
        servers.forEach((s) => {
          if ((counts[Number(s.id)] || 0) > 0) selectedOfficeServerIds.add(Number(s.id));
        });
      }
      if (stat) {
        stat.textContent = `${selectedOfficeServerIds.size} of ${servers.length} selected`;
      }
      wrap.innerHTML = servers.map((s) => {
        const sid = Number(s.id);
        const cnt = counts[sid] || 0;
        const active = selectedOfficeServerIds.has(sid);
        const cls = [
          "o365-pill",
          active ? (isGraph ? "active-green" : "active") : "",
          cnt === 0 ? "empty" : "",
        ].filter(Boolean).join(" ");
        const bdParts = Object.entries(breakdown[sid] || {})
          .map(([ak, c]) => `${getOfficeAcctName(Number(ak))}: ${c}`)
          .join(", ");
        const tip = `${s.name} (${s.main_ip}) — ${cnt} ${isGraph ? "Graph" : "SMTP"} user(s)${bdParts ? ` [${bdParts}]` : ""}`;
        return `
          <button type="button" class="${cls}" data-sid="${sid}" title="${esc(tip)}">
            <span>${esc(s.name)}</span>
            <span class="o365-pill-ip">${esc(s.main_ip)}</span>
            <span class="o365-pill-cnt">${cnt}</span>
          </button>
        `;
      }).join("");

      wrap.querySelectorAll(".o365-pill").forEach((btn) => {
        btn.onclick = () => {
          const sid = Number(btn.dataset.sid);
          const turningOn = !selectedOfficeServerIds.has(sid);
          if (turningOn) selectedOfficeServerIds.add(sid);
          else selectedOfficeServerIds.delete(sid);
          renderOfficeServerPills(false);
          syncUsersToCheckedServers(false, turningOn ? sid : 0);
        };
      });
    };

    const syncUsersToCheckedServers = (selectVisible = false, addedServerId = 0) => {
      const visible = getVisibleOfficeUsers();
      const visIds = new Set(visible.map((u) => Number(u.id)));
      Array.from(selectedOfficeUserIds).forEach((id) => {
        if (!visIds.has(id)) selectedOfficeUserIds.delete(id);
      });
      const hasPastedFilter = Boolean((document.getElementById("pt-o365-dom-paste")?.value || "").trim());
      if (selectVisible) {
        visible.forEach((u) => {
          const dom = String(u.domain || "").toLowerCase();
          if (!hasPastedFilter || selectedOfficeDomains.has(dom)) {
            selectedOfficeUserIds.add(Number(u.id));
          }
        });
      } else if (addedServerId) {
        visible.forEach((u) => {
          const deps = getUserModeDeps(u, testMode);
          const onAdded = deps.some((d) => Number(d.server_id || 0) === Number(addedServerId));
          const dom = String(u.domain || "").toLowerCase();
          if (onAdded && (!hasPastedFilter || selectedOfficeDomains.has(dom))) {
            selectedOfficeUserIds.add(Number(u.id));
          }
        });
      }
      if (!hasPastedFilter) {
        selectedOfficeDomains.clear();
        visible.forEach((u) => {
          if (selectedOfficeUserIds.has(Number(u.id)) && u.domain) {
            selectedOfficeDomains.add(String(u.domain).toLowerCase());
          }
        });
        renderOfficeDomainList();
      }
      renderOfficeUsersList();
    };

    const syncUsersToSelectedDomains = () => {
      selectedOfficeUserIds.clear();
      getVisibleOfficeUsers().forEach((u) => {
        if (selectedOfficeDomains.has(String(u.domain || "").toLowerCase())) {
          selectedOfficeUserIds.add(Number(u.id));
        }
      });
      renderOfficeUsersList();
    };

    const renderOfficeUsersList = () => {
      const box = document.getElementById("pt-o365-users-box");
      const cntEl = document.getElementById("pt-o365-users-count");
      if (!box) return;
      const wantGraph = testMode === "office_graph";
      const visibleUsers = getVisibleOfficeUsers();
      const visibleIdSet = new Set(visibleUsers.map((u) => Number(u.id)));
      Array.from(selectedOfficeUserIds).forEach((id) => {
        if (!visibleIdSet.has(id)) selectedOfficeUserIds.delete(id);
      });

      if (cntEl) {
        cntEl.textContent = `${selectedOfficeUserIds.size} / ${visibleUsers.length}`;
        cntEl.className = `badge ${selectedOfficeUserIds.size > 0 ? "badge-green" : "badge-gray"}`;
      }
      const oHBtn = document.getElementById("pt-o365-healthy-toggle");
      const oHStat = document.getElementById("pt-o365-healthy-stat");
      if (oHBtn) {
        oHBtn.classList.toggle("is-on", officeHealthyOnly);
        oHBtn.setAttribute("aria-checked", String(officeHealthyOnly));
      }
      if (oHStat) {
        const allVisNoHealth = getVisibleOfficeUsers(testMode, true);
        const hVisCnt = allVisNoHealth.filter((u) => isDomainM365Healthy(u.domain)).length;
        oHStat.textContent = officeHealthyLoaded ? `${hVisCnt}/${allVisNoHealth.length}` : "…";
      }

      if (!selectedOfficeAccountIds.size) {
        box.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:12px;text-align:center;">Toggle at least one <b>Office Account</b> pill on the left.</div>`;
        updateOfficeLaunchSummary();
        return;
      }
      if (!selectedOfficeServerIds.size) {
        box.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:12px;text-align:center;">Toggle at least one <b>PowerMTA Server</b> pill on the left to display its deployed users.</div>`;
        updateOfficeLaunchSummary();
        return;
      }
      if (!visibleUsers.length) {
        const kindTxt = wantGraph ? "Graph API" : "SMTP";
        box.innerHTML = `
          <div style="display:flex;flex-direction:column;align-items:center;gap:8px;padding:14px;text-align:center;">
            <span style="color:var(--text-muted);font-size:12px;">No ${kindTxt} users deployed on the selected account(s) &amp; server(s).</span>
            <button type="button" class="btn btn-success btn-sm" id="pt-o365-empty-create">+ Create Office Users</button>
          </div>`;
        box.querySelector("#pt-o365-empty-create")?.addEventListener("click", () => openOfficeUserManagerModal("create"));
        updateOfficeLaunchSummary();
        return;
      }

      const q = (officeUserSearch || "").trim().toLowerCase();
      const hasPastedFilter = Boolean((document.getElementById("pt-o365-dom-paste")?.value || "").trim());

      // Group visible users by account_id
      const groupsMap = new Map();
      visibleUsers.forEach((u) => {
        const aid = Number(u.account_id || 0);
        const acctName = getOfficeAcctName(aid, u.account_name);
        const deps = getUserModeDeps(u, testMode).filter((d) => selectedOfficeServerIds.has(Number(d.server_id || 0)));
        const srvNames = Array.from(new Set(deps.map((d) => d.server_name || `#${d.server_id}`)));
        if (q) {
          const hay = `${u.user_principal_name || ""} ${u.domain || ""} ${acctName} ${srvNames.join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return;
        }
        if (!groupsMap.has(aid)) groupsMap.set(aid, { aid, name: acctName, users: [] });
        groupsMap.get(aid).users.push({ u, srvNames });
      });

      const groups = Array.from(groupsMap.values()).sort((a, b) => {
        const oa = officeAccountMap.get(a.aid)?._order ?? 999;
        const ob = officeAccountMap.get(b.aid)?._order ?? 999;
        return oa - ob;
      });

      if (!groups.length) {
        box.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:12px;text-align:center;">No users match "${esc(officeUserSearch)}".</div>`;
        updateOfficeLaunchSummary();
        return;
      }

      box.innerHTML = groups.map((g) => {
        const color = getOfficeAcctColor(g.aid);
        const totalInGrp = g.users.length;
        const checkedInGrp = g.users.filter((x) => selectedOfficeUserIds.has(Number(x.u.id))).length;
        const allChecked = checkedInGrp === totalInGrp && totalInGrp > 0;
        const isOpen = Boolean(q) || expandedOfficeAccountIds.has(g.aid);
        const rowsHtml = isOpen ? `
          <div class="o365-ugrp-rows">
            ${g.users.map(({ u, srvNames }) => {
              const uid = Number(u.id);
              const dom = String(u.domain || "").toLowerCase();
              const checked = selectedOfficeUserIds.has(uid);
              const stBadge = u.latest_status ? statusBadge(u.latest_status) : `<span class="badge badge-gray" style="font-size:10px;padding:1px 6px;">Ready</span>`;
              const srvTags = srvNames.slice(0, 2).map((sn) => `<span class="o365-srv-tag">${esc(sn)}</span>`).join("") +
                (srvNames.length > 2 ? `<span class="o365-srv-tag">+${srvNames.length - 2}</span>` : "");
              return `
                <label class="o365-urow ${hasPastedFilter && selectedOfficeDomains.has(dom) ? "matched" : ""}">
                  <span class="o365-urow-left">
                    <input type="checkbox" class="pt-o365-user-cb" value="${uid}" data-aid="${g.aid}" data-domain="${esc(dom)}" ${checked ? "checked" : ""}>
                    <span class="o365-urow-upn" title="${esc(u.user_principal_name)}">${esc(u.user_principal_name)}</span>
                  </span>
                  <span class="o365-urow-meta">
                    ${m365HealthBadgeHtml(dom)}
                    ${srvTags}
                    ${stBadge}
                  </span>
                </label>
              `;
            }).join("")}
          </div>
        ` : "";

        return `
          <div class="o365-ugrp" data-aid="${g.aid}">
            <div class="o365-ugrp-head ${isOpen ? "open" : ""}">
              <label class="o365-ugrp-lbl">
                <input type="checkbox" class="pt-o365-grp-cb" data-aid="${g.aid}" data-checked="${checkedInGrp}" data-total="${totalInGrp}" ${allChecked ? "checked" : ""}>
                <span class="o365-dot" style="background:${color};"></span>
                <span>${esc(g.name)}</span>
                <span class="o365-pill-cnt">${checkedInGrp}/${totalInGrp}</span>
              </label>
              <button type="button" class="o365-ugrp-toggle" data-aid="${g.aid}">${isOpen ? "Hide &#9652;" : "Show &#9662;"}</button>
            </div>
            ${rowsHtml}
          </div>
        `;
      }).join("");

      // Set indeterminate visual state on partially checked account group headers
      box.querySelectorAll(".pt-o365-grp-cb").forEach((cb) => {
        const ch = Number(cb.dataset.checked || 0);
        const tot = Number(cb.dataset.total || 0);
        if (ch > 0 && ch < tot) cb.indeterminate = true;
        cb.onchange = () => {
          const aid = Number(cb.dataset.aid);
          const grp = groups.find((x) => x.aid === aid);
          if (!grp) return;
          grp.users.forEach(({ u }) => {
            if (cb.checked) selectedOfficeUserIds.add(Number(u.id));
            else selectedOfficeUserIds.delete(Number(u.id));
          });
          renderOfficeUsersList();
        };
      });

      box.querySelectorAll(".o365-ugrp-toggle").forEach((btn) => {
        btn.onclick = () => {
          const aid = Number(btn.dataset.aid);
          if (expandedOfficeAccountIds.has(aid)) expandedOfficeAccountIds.delete(aid);
          else expandedOfficeAccountIds.add(aid);
          renderOfficeUsersList();
        };
      });

      box.querySelectorAll(".pt-o365-user-cb").forEach((cb) => {
        cb.onchange = () => {
          const id = Number(cb.value);
          if (cb.checked) selectedOfficeUserIds.add(id);
          else selectedOfficeUserIds.delete(id);
          renderOfficeUsersList();
        };
      });

      updateOfficeLaunchSummary();
    };

    const onOfficeModeChanged = () => {
      if (!officeDataLoaded) return;
      const warmedAccts = getWarmedOfficeAccounts();
      const warmedSet = getWarmedAccountIdSet();
      Array.from(selectedOfficeAccountIds).forEach((aid) => {
        if (!warmedSet.has(Number(aid))) selectedOfficeAccountIds.delete(aid);
      });
      const acctCounts = getOfficeAccountUserCounts(testMode);
      const anyCheckedHasUsers = Array.from(selectedOfficeAccountIds).some((aid) => (acctCounts[aid] || 0) > 0);
      if (!anyCheckedHasUsers) {
        selectedOfficeAccountIds.clear();
        warmedAccts.forEach((a) => {
          if ((acctCounts[Number(a.id)] || 0) > 0) selectedOfficeAccountIds.add(Number(a.id));
        });
        if (!selectedOfficeAccountIds.size && warmedAccts.length) {
          selectedOfficeAccountIds.add(Number(warmedAccts[0].id));
        }
      }
      renderOfficeAccountPills();
      renderOfficeServerPills(true);
      syncUsersToCheckedServers(true);
      renderOfficeDomainList();
    };

    // Quick link buttons for Accounts, Servers, and Users (STRICTLY Warmed Up accounts only)
    document.getElementById("pt-o365-acc-ready").onclick = () => {
      const warmedAccts = getWarmedOfficeAccounts();
      const acctCounts = getOfficeAccountUserCounts(testMode);
      selectedOfficeAccountIds.clear();
      warmedAccts.forEach((a) => {
        if ((acctCounts[Number(a.id)] || 0) > 0) selectedOfficeAccountIds.add(Number(a.id));
      });
      if (!selectedOfficeAccountIds.size && warmedAccts.length) {
        toast("No Warmed Up accounts have deployed users yet. Click '+ Create Users' first.", "err");
      }
      expandedOfficeAccountIds.clear();
      Array.from(selectedOfficeAccountIds).slice(0, 3).forEach((id) => expandedOfficeAccountIds.add(id));
      renderOfficeAccountPills();
      renderOfficeServerPills(true);
      syncUsersToCheckedServers(true);
      renderOfficeDomainList();
    };
    document.getElementById("pt-o365-acc-all").onclick = () => {
      const warmedAccts = getWarmedOfficeAccounts();
      selectedOfficeAccountIds.clear();
      warmedAccts.forEach((a) => selectedOfficeAccountIds.add(Number(a.id)));
      renderOfficeAccountPills();
      renderOfficeServerPills(true);
      syncUsersToCheckedServers(true);
      renderOfficeDomainList();
    };
    document.getElementById("pt-o365-acc-clear").onclick = () => {
      selectedOfficeAccountIds.clear();
      selectedOfficeUserIds.clear();
      renderOfficeAccountPills();
      renderOfficeServerPills(false);
      renderOfficeDomainList();
      renderOfficeUsersList();
    };
    document.getElementById("pt-o365-srv-ready").onclick = () => {
      renderOfficeServerPills(true);
      syncUsersToCheckedServers(true);
    };
    document.getElementById("pt-o365-srv-all").onclick = () => {
      servers.forEach((s) => selectedOfficeServerIds.add(Number(s.id)));
      renderOfficeServerPills(false);
      syncUsersToCheckedServers(true);
    };
    document.getElementById("pt-o365-srv-clear").onclick = () => {
      selectedOfficeServerIds.clear();
      selectedOfficeUserIds.clear();
      renderOfficeServerPills(false);
      renderOfficeUsersList();
    };
    document.getElementById("pt-o365-healthy-toggle")?.addEventListener("click", async () => {
      officeHealthyOnly = !officeHealthyOnly;
      if (officeHealthyOnly && !officeHealthyLoaded) {
        await loadOfficeHealthyDomains(false);
      }
      if (officeHealthyOnly) {
        const healthyVis = getVisibleOfficeUsers();
        const hIds = new Set(healthyVis.map((u) => Number(u.id)));
        Array.from(selectedOfficeUserIds).forEach((id) => {
          if (!hIds.has(id)) selectedOfficeUserIds.delete(id);
        });
        if (!selectedOfficeUserIds.size) {
          healthyVis.forEach((u) => selectedOfficeUserIds.add(Number(u.id)));
        }
      }
      renderOfficeUsersList();
    });
    document.getElementById("pt-o365-healthy-refresh")?.addEventListener("click", () => loadOfficeHealthyDomains(true));
    document.getElementById("pt-o365-u-healthy")?.addEventListener("click", async () => {
      if (!officeHealthyLoaded) await loadOfficeHealthyDomains(false);
      const vis = getVisibleOfficeUsers(testMode, true);
      selectedOfficeUserIds.clear();
      vis.forEach((u) => {
        if (isDomainM365Healthy(u.domain)) selectedOfficeUserIds.add(Number(u.id));
      });
      renderOfficeUsersList();
      toast(`Selected ${selectedOfficeUserIds.size} user(s) on Microsoft-Healthy domains.`);
    });
    document.getElementById("pt-o365-u-1pd").onclick = () => {
      const visible = getVisibleOfficeUsers();
      const keptByDom = new Map();
      // Prefer currently checked users first so we keep user's choices when thinning to 1/domain
      const ordered = [
        ...visible.filter((u) => selectedOfficeUserIds.has(Number(u.id))),
        ...visible.filter((u) => !selectedOfficeUserIds.has(Number(u.id))),
      ];
      ordered.forEach((u) => {
        const dom = String(u.domain || u.user_principal_name || "").toLowerCase();
        if (!keptByDom.has(dom)) keptByDom.set(dom, Number(u.id));
      });
      selectedOfficeUserIds = new Set(keptByDom.values());
      renderOfficeUsersList();
      toast(`Selected 1 user per domain (${selectedOfficeUserIds.size} user${selectedOfficeUserIds.size === 1 ? "" : "s"}).`);
    };
    document.getElementById("pt-o365-u-all").onclick = () => {
      getVisibleOfficeUsers().forEach((u) => selectedOfficeUserIds.add(Number(u.id)));
      renderOfficeUsersList();
    };
    document.getElementById("pt-o365-u-none").onclick = () => {
      selectedOfficeUserIds.clear();
      renderOfficeUsersList();
    };
    let _o365SearchTimer = null;
    document.getElementById("pt-o365-u-search").oninput = (e) => {
      officeUserSearch = e.target.value || "";
      clearTimeout(_o365SearchTimer);
      _o365SearchTimer = setTimeout(() => renderOfficeUsersList(), 120);
    };

    // --- Push Inboxed Domains to Main App (Bottom Panel State & Helpers — Multi-Account) ---
    let pushInboxedDomains = [];
    let pushCheckedDomains = new Set();

    const resolveDomainAccount = (dom) => {
      const k = String(dom || "").trim().toLowerCase();
      if (!k) return null;
      const inRun = pushInboxedDomains.find((d) => d.domain === k && d.account_id);
      if (inRun) return { account_id: Number(inRun.account_id), account_name: getOfficeAcctName(inRun.account_id, inRun.account_name) };
      const mapped = domainToAccountMap.get(k);
      if (mapped && mapped.account_id) return mapped;
      const box = document.getElementById("pt-push-inboxed-box");
      if (box) {
        const cb = Array.from(box.querySelectorAll(".pt-push-dom-cb")).find(
          (el) => String(el.value || "").trim().toLowerCase() === k && Number(el.dataset.accountId || 0) > 0
        );
        if (cb) {
          const aid = Number(cb.dataset.accountId);
          return { account_id: aid, account_name: getOfficeAcctName(aid, cb.dataset.accountName || "") };
        }
      }
      return null;
    };

    const getPushTargetDomains = () => {
      const out = [];
      const seen = new Set();
      const box = document.getElementById("pt-push-inboxed-box");
      const domCbs = box ? Array.from(box.querySelectorAll(".pt-push-dom-cb")) : [];
      if (domCbs.length) {
        // Always trust live ticked checkboxes in the DOM and keep pushCheckedDomains synced
        const liveChecked = new Set();
        domCbs.forEach((cb) => {
          const k = String(cb.value || "").trim().toLowerCase();
          if (cb.checked && k) {
            liveChecked.add(k);
            if (!seen.has(k)) { seen.add(k); out.push(k); }
          }
        });
        pushCheckedDomains.clear();
        liveChecked.forEach((k) => pushCheckedDomains.add(k));
      } else {
        pushCheckedDomains.forEach((d) => {
          const k = String(d || "").trim().toLowerCase();
          if (k && !seen.has(k)) { seen.add(k); out.push(k); }
        });
      }
      String(document.getElementById("pt-push-extra-doms")?.value || "")
        .split(/[\r\n,;\s]+/)
        .map((x) => x.trim().toLowerCase().replace(/^.*@/, "").replace(/\.+$/, ""))
        .filter((x) => x && x.includes("."))
        .forEach((k) => { if (!seen.has(k)) { seen.add(k); out.push(k); } });
      return out;
    };

    const partitionPushDomainsByAccount = (doms) => {
      const fallbackAid = getPrimarySelectedOfficeAccountId();
      const groups = new Map();
      const unmapped = [];
      doms.forEach((dom) => {
        const info = resolveDomainAccount(dom);
        const aid = info ? Number(info.account_id) : fallbackAid;
        const aname = info ? info.account_name : getOfficeAcctName(fallbackAid);
        if (!aid) {
          unmapped.push(dom);
          return;
        }
        if (!groups.has(aid)) groups.set(aid, { account_id: aid, account_name: aname, domains: [] });
        groups.get(aid).domains.push(dom);
      });
      const list = Array.from(groups.values()).sort((a, b) => {
        const oa = officeAccountMap.get(a.account_id)?._order ?? 999;
        const ob = officeAccountMap.get(b.account_id)?._order ?? 999;
        return oa - ob;
      });
      return { groups: list, unmapped };
    };

    const updatePushPreview = () => {
      const doms = getPushTargetDomains();
      const { groups } = partitionPushDomainsByAccount(doms);
      const per = Math.max(1, Math.min(5000, Number(document.getElementById("pt-push-per-dom")?.value || 10)));
      const srvs = Array.from(document.querySelectorAll(".pt-push-srv-cb:checked"));
      const srvNames = srvs.map((c) => {
        const s = servers.find((x) => String(x.id) === String(c.value));
        return s ? s.name : `#${c.value}`;
      });
      const kind = document.getElementById("pt-push-vmta-kind")?.value || "smtp";
      const kindLabel = kind === "oauth2-graph" ? "OATH2 Graph VMTAs" : "Office SMTP VMTAs";
      const split = Boolean(document.getElementById("pt-push-split")?.checked) && srvs.length > 1;
      const totalUsers = doms.length * per;
      const badge = document.getElementById("pt-push-total-badge");
      if (badge) {
        badge.textContent = groups.length > 1
          ? `${doms.length} domain(s) · ${groups.length} accounts · ${totalUsers} user(s)`
          : `${doms.length} domain(s) · ${totalUsers} user(s)`;
      }
      const skuHint = document.getElementById("pt-push-sku-hint");
      if (skuHint) {
        skuHint.textContent = groups.length > 1 ? "(Auto-selected per account)" : "";
      }
      const cntEl = document.getElementById("pt-push-dom-cnt");
      if (cntEl) cntEl.textContent = pushInboxedDomains.length ? `(${pushCheckedDomains.size} of ${pushInboxedDomains.length} inboxed ticked)` : "";
      const prev = document.getElementById("pt-push-preview");
      if (prev) {
        if (!doms.length) {
          prev.textContent = "Tick 1 or more inboxed domains above (or paste domains) to push to Main App.";
        } else if (!srvs.length) {
          prev.textContent = `${doms.length} domain(s) × ${per} = ${totalUsers} user(s) — tick at least 1 target server above.`;
        } else {
          const dnLines = String(document.getElementById("pt-push-display-name")?.value || "")
            .split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
          const dnNote = dnLines.length
            ? ` · Display Name: <b>${esc(dnLines.length === 1 ? dnLines[0] : `${dnLines.length} rotated names`)}</b>`
            : "";
          const acctNote = groups.length > 1
            ? ` across <b>${groups.length} accounts</b> (${groups.map((g) => `${esc(g.account_name)}: ${g.domains.length}`).join(" · ")})`
            : (groups.length === 1 ? ` on <b>${esc(groups[0].account_name)}</b>` : "");
          prev.innerHTML = `Will create <b>${totalUsers}</b> user(s) (${doms.length} domain${doms.length === 1 ? "" : "s"} × ${per}/domain)${acctNote} and push as <b>${esc(kindLabel)}</b> ${split ? "split evenly across" : "to"} <b>${esc(srvNames.join(", "))}</b> in Main App.${dnNote}`;
        }
      }
      const btn = document.getElementById("pt-push-submit");
      if (btn && !btn.dataset.busy) {
        btn.textContent = totalUsers
          ? (groups.length > 1
            ? `Push ${doms.length} Domain(s) (${groups.length} Accounts) → ${totalUsers} Users in Main App`
            : `Push ${doms.length} Domain(s) → Create ${totalUsers} Users in Main App`)
          : "Push Inboxed Domains to Main App";
      }
    };

    const renderPushAccountChips = () => {
      const chipsWrap = document.getElementById("pt-push-acct-chips");
      if (!chipsWrap) return;
      const byAcct = new Map();
      pushInboxedDomains.forEach((d) => {
        const info = d.account_id
          ? { account_id: Number(d.account_id), account_name: getOfficeAcctName(d.account_id, d.account_name) }
          : resolveDomainAccount(d.domain);
        const key = info ? String(info.account_id) : "unknown";
        if (!byAcct.has(key)) {
          byAcct.set(key, {
            key,
            account_id: info ? info.account_id : 0,
            account_name: info ? info.account_name : "Unassigned",
            domains: [],
          });
        }
        byAcct.get(key).domains.push(d.domain);
      });
      const groups = Array.from(byAcct.values());
      if (groups.length <= 1 && (!groups.length || groups[0].key === "unknown")) {
        chipsWrap.innerHTML = "";
        return;
      }
      chipsWrap.innerHTML = groups.map((g) => {
        const ticked = g.domains.filter((dm) => pushCheckedDomains.has(dm)).length;
        const active = ticked > 0;
        const color = g.account_id ? getOfficeAcctColor(g.account_id) : "#94a3b8";
        return `
          <button type="button" class="o365-pill ${active ? "active-green" : "empty"}" data-pacc="${esc(g.key)}" title="Click to toggle all ${g.domains.length} inboxed domain(s) for ${esc(g.account_name)}">
            <span>${active ? "&#10003;" : ""}</span>
            <span class="o365-dot" style="background:${color};"></span>
            <span>${esc(g.account_name)}</span>
            <span class="o365-pill-cnt">${ticked}/${g.domains.length}</span>
          </button>
        `;
      }).join("");
      chipsWrap.querySelectorAll(".o365-pill").forEach((btn) => {
        btn.onclick = () => {
          const g = groups.find((x) => x.key === btn.dataset.pacc);
          if (!g) return;
          const allTicked = g.domains.every((dm) => pushCheckedDomains.has(dm));
          g.domains.forEach((dm) => {
            if (allTicked) pushCheckedDomains.delete(dm);
            else pushCheckedDomains.add(dm);
          });
          renderPushInboxedList(pushInboxedDomains, false);
        };
      });
    };

    const renderPushInboxedList = (inboxedList, autoSelectNew = false) => {
      const box = document.getElementById("pt-push-inboxed-box");
      if (!box) return;
      const prevSet = new Set(pushInboxedDomains.map((d) => d.domain));
      pushInboxedDomains = (inboxedList || []).map((d) => {
        const dom = String(d.domain || "").toLowerCase();
        const fallback = (!d.account_id) ? domainToAccountMap.get(dom) : null;
        return {
          ...d,
          domain: dom,
          account_id: d.account_id || (fallback ? fallback.account_id : null),
          account_name: d.account_name || (fallback ? fallback.account_name : ""),
        };
      });
      if (autoSelectNew) {
        pushInboxedDomains.forEach((d) => {
          if (!prevSet.has(d.domain)) pushCheckedDomains.add(d.domain);
        });
      }
      const validSet = new Set(pushInboxedDomains.map((d) => d.domain));
      Array.from(pushCheckedDomains).forEach((d) => { if (!validSet.has(d)) pushCheckedDomains.delete(d); });

      renderPushAccountChips();

      if (!pushInboxedDomains.length) {
        box.innerHTML = `<div style="color:var(--text-muted);padding:8px;font-size:12.5px;">No inboxed domains in the active test run yet — run a test above or paste domains below.</div>`;
        updatePushPreview();
        return;
      }
      box.innerHTML = pushInboxedDomains.map((d) => {
        const scls = Array.from(new Set(d.scls || [])).sort((a, b) => a - b);
        const sclBadge = scls.length ? `<span class="badge badge-blue" style="font-size:10.5px;">SCL ${scls.join("/")}</span>` : "";
        const vades = Array.from(new Map((d.vades || []).map((v) => [v.groupKey, v])).values());
        const vadeBadges = vades.slice(0, 2).map((v) => {
          const vc = v.level === "clean" ? "badge-green" : (v.level === "warn" ? "badge-amber" : "badge-red");
          return `<span class="badge ${vc}" style="font-size:10.5px;">${esc(v.groupLabel)}</span>`;
        }).join("");
        const acctTag = d.account_name
          ? `<span class="o365-acct-chip" style="padding:1px 7px;font-size:10.5px;"><span class="o365-dot" style="background:${getOfficeAcctColor(d.account_id)};"></span>${esc(d.account_name)}</span>`
          : "";
        return `
          <label class="select-row" style="${pushCheckedDomains.has(d.domain) ? "background:rgba(34,197,94,0.07);" : ""}">
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <input type="checkbox" class="pt-push-dom-cb" value="${esc(d.domain)}" data-account-id="${esc(d.account_id || "")}" data-account-name="${esc(d.account_name || "")}" ${pushCheckedDomains.has(d.domain) ? "checked" : ""}>
              <b class="mono">${esc(d.domain)}</b>
              ${acctTag}
            </span>
            <span style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;">
              <span class="badge badge-green" style="font-size:10.5px;">Inbox (${d.inbox || 1})</span>
              ${sclBadge}
              ${vadeBadges}
            </span>
          </label>
        `;
      }).join("");
      box.querySelectorAll(".pt-push-dom-cb").forEach((cb) => {
        cb.onchange = () => {
          if (cb.checked) pushCheckedDomains.add(cb.value);
          else pushCheckedDomains.delete(cb.value);
          renderPushAccountChips();
          updatePushPreview();
        };
      });
      updatePushPreview();
    };

    const syncPushSkuOptions = async () => {
      const sel = document.getElementById("pt-push-sku");
      if (!sel) return;
      const aid = getPrimarySelectedOfficeAccountId();
      const skus = aid ? await ensureOfficeAccountSkus(aid) : [];
      const cur = sel.value;
      const opts = (skus || []).map((s) => {
        const avail = Number(s.available ?? 0);
        const label = s.display_name || s.sku_part || s.sku_part_number || s.sku_id;
        return `<option value="${esc(s.sku_id)}">${esc(label)} (${avail} free)</option>`;
      });
      sel.innerHTML = `<option value="">Auto (first available license per account)</option>` + opts.join("");
      if (cur && skus.some((s) => s.sku_id === cur)) {
        sel.value = cur;
      } else {
        const firstFree = skus.find((s) => Number(s.available ?? 0) > 0);
        if (firstFree && selectedOfficeAccountIds.size <= 1) sel.value = firstFree.sku_id;
      }
      sel.dataset.skuAid = String(aid || "");
    };

    document.getElementById("pt-push-dom-all")?.addEventListener("click", () => {
      pushInboxedDomains.forEach((d) => pushCheckedDomains.add(d.domain));
      renderPushInboxedList(pushInboxedDomains, false);
    });
    document.getElementById("pt-push-dom-none")?.addEventListener("click", () => {
      pushCheckedDomains.clear();
      const extra = document.getElementById("pt-push-extra-doms");
      if (extra) extra.value = "";
      renderPushInboxedList(pushInboxedDomains, false);
    });
    document.getElementById("pt-push-srv-all")?.addEventListener("click", () => {
      document.querySelectorAll(".pt-push-srv-cb").forEach((c) => { c.checked = true; });
      updatePushPreview();
    });
    document.getElementById("pt-push-srv-none")?.addEventListener("click", () => {
      document.querySelectorAll(".pt-push-srv-cb").forEach((c) => { c.checked = false; });
      updatePushPreview();
    });
    document.querySelectorAll(".pt-push-srv-cb").forEach((c) => { c.onchange = updatePushPreview; });
    ["pt-push-per-dom", "pt-push-extra-doms", "pt-push-display-name"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", updatePushPreview);
    });
    ["pt-push-vmta-kind", "pt-push-split"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", updatePushPreview);
    });

    document.getElementById("pt-push-submit")?.addEventListener("click", async () => {
      const doms = getPushTargetDomains();
      const { groups, unmapped } = partitionPushDomainsByAccount(doms);
      const per = Math.max(1, Math.min(5000, Number(document.getElementById("pt-push-per-dom")?.value || 10)));
      const serverIds = Array.from(document.querySelectorAll(".pt-push-srv-cb:checked")).map((c) => Number(c.value)).filter(Boolean);
      const vmtaKind = document.getElementById("pt-push-vmta-kind")?.value || "smtp";
      const skuSel = document.getElementById("pt-push-sku");
      const rawSkuId = skuSel?.value || "";
      const skuAid = Number(skuSel?.dataset?.skuAid || 0);
      const country = document.getElementById("pt-push-country")?.value || "US";
      const password = (document.getElementById("pt-push-pwd")?.value || "Welcome2027").trim() || "Welcome2027";
      const displayName = document.getElementById("pt-push-display-name")?.value || "";
      const split = Boolean(document.getElementById("pt-push-split")?.checked) && serverIds.length > 1;
      const stBox = document.getElementById("pt-push-status");
      const btn = document.getElementById("pt-push-submit");

      if (!doms.length) return toast("Tick at least 1 inboxed domain (or paste domains).", "err");
      if (!groups.length) return toast("Could not determine an Office 365 account for these domains. Select an account above first.", "err");
      const notWarmed = groups.filter((g) => !isOfficeAcctWarmedUp(officeAccountMap.get(Number(g.account_id))));
      if (notWarmed.length) {
        return toast(`Cannot create users in non-warmed account(s): ${notWarmed.map((g) => g.account_name).join(", ")}. Mark as Warmed Up first.`, "err");
      }
      if (!serverIds.length) return toast("Tick at least 1 target PowerMTA server.", "err");

      if (btn) { btn.disabled = true; btn.dataset.busy = "1"; btn.textContent = "Starting Main App Push…"; }
      if (stBox) {
        stBox.innerHTML = `<div class="alert alert-info" style="margin:0;">Queuing ${doms.length * per} user(s) across ${doms.length} domain(s) (${groups.length} account${groups.length === 1 ? "" : "s"}) in Main App…</div>`;
      }

      try {
        let totalCreatedAll = 0;
        let totalExpectedAll = 0;
        let anyErr = unmapped.length > 0;
        const perAccountSummaries = [];
        const pushedDomainsAll = [];

        const progressByAcct = new Map();
        const renderCombinedProgress = () => {
          if (!stBox) return;
          const lines = Array.from(progressByAcct.values());
          stBox.innerHTML = `<div class="alert alert-info" style="margin:0;">${lines.map((l) => `<div>${esc(l)}</div>`).join("")}</div>`;
        };
        groups.forEach((grp) => {
          totalExpectedAll += grp.domains.length * per;
        });

        const runOneGroup = async (grp, gi) => {
          const prefix = groups.length > 1 ? `[${grp.account_name}] ` : "";
          const effectiveSku = (groups.length === 1 && rawSkuId && skuAid === grp.account_id) ? rawSkuId : "";
          const grpTotal = grp.domains.length * per;
          progressByAcct.set(grp.account_id, `${prefix}Starting Main App push for ${grp.domains.length} domain(s) (${grpTotal} user(s))…`);
          renderCombinedProgress();

          const startRes = await API.post("/api/office/push-to-main-app", {
            account_id: grp.account_id,
            domains: grp.domains,
            users_per_domain: per,
            server_ids: serverIds,
            vmta_kind: vmtaKind,
            sku_id: effectiveSku,
            country,
            password,
            display_name: displayName,
            split,
          });
          if (!startRes.job_id) throw new Error(`${prefix}${startRes.error || "Push failed to start."}`);
          const t0 = Date.now();
          let pollErrs = 0;
          while (Date.now() - t0 < 3600000) {
            let snap;
            try {
              snap = await API.get(`/api/office/push-to-main-app/${encodeURIComponent(startRes.job_id)}`);
              pollErrs = 0;
            } catch (pe) {
              pollErrs += 1;
              if (pollErrs >= 5) throw pe;
              await new Promise((res) => setTimeout(res, 1200));
              continue;
            }
            const total = Number(snap.total || grpTotal);
            const done = Number(snap.done || 0);
            const phaseTxt = snap.phase === "graph_assign"
              ? `${prefix}Acquiring Graph tokens & pushing VMTAs to servers in parallel…`
              : (snap.phase === "assign"
                ? `${prefix}Pushing Office SMTP VMTAs to servers in parallel…`
                : `${prefix}Creating & licensing users in Microsoft 365 (${done}/${total})…`);
            progressByAcct.set(grp.account_id, phaseTxt);
            renderCombinedProgress();
            if (!snap.running) {
              const assign = snap.assign || {};
              const srvSummary = (assign.servers || []).map((s) => {
                const sObj = servers.find((x) => Number(x.id) === Number(s.server_id));
                const nm = sObj ? sObj.name : `Server #${s.server_id}`;
                return `${nm}: ${s.created || 0} VMTA(s)${s.ok ? "" : ` (${s.message || "err"})`}`;
              }).join(" · ");
              const firstUserErr = (snap.results || []).find((x) => x && x.error)?.error || "";
              const firstTokErr = (assign.token_errors || []).find((x) => x && x.error)?.error || "";
              const grpHasErr = Boolean(snap.error || snap.assign_error || (assign && assign.ok === false) || Number(assign.token_failed || 0) > 0 || Number(snap.created || 0) < total);
              if (grpHasErr) anyErr = true;
              totalCreatedAll += Number(snap.created || 0);
              pushedDomainsAll.push(...grp.domains);
              const summaryLine = `${grp.account_name}: ${snap.created || 0}/${total} user(s)` +
                (srvSummary ? ` (${srvSummary})` : (assign.message ? ` (${assign.message})` : "")) +
                (assign.token_failed ? ` · Graph token errs: ${assign.token_failed}${firstTokErr ? ` (${firstTokErr})` : ""}` : "") +
                (firstUserErr ? ` · ${firstUserErr}` : "") +
                (snap.assign_error ? ` · ${snap.assign_error}` : "") +
                (snap.error ? ` · ${snap.error}` : "");
              perAccountSummaries[gi] = summaryLine;
              progressByAcct.set(grp.account_id, `✓ ${summaryLine}`);
              renderCombinedProgress();
              break;
            }
            await new Promise((res) => setTimeout(res, 650));
          }
        };

        // Run up to 4 Office tenants concurrently for much faster multi-account pushes
        const maxParallel = Math.min(4, groups.length);
        let nextIdx = 0;
        const workers = Array.from({ length: maxParallel }, async () => {
          while (nextIdx < groups.length) {
            const idx = nextIdx++;
            await runOneGroup(groups[idx], idx);
          }
        });
        await Promise.all(workers);

        const msg = `Created ${totalCreatedAll}/${totalExpectedAll} user(s) across ${pushedDomainsAll.length} domain(s) (${groups.length} account${groups.length === 1 ? "" : "s"}). ` +
          perAccountSummaries.join(" | ") +
          (unmapped.length ? ` | Skipped unmapped: ${unmapped.join(", ")}` : "");
        if (stBox) {
          stBox.innerHTML = `<div class="alert ${anyErr ? "alert-danger" : "alert-success"}" style="margin:0;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div><b>${anyErr ? "Completed with warnings:" : "&#10003; Ready to Send in Main App!"}</b> ${esc(msg)}</div>
            <button type="button" class="btn btn-primary btn-sm" id="pt-push-open-send" style="font-weight:700;white-space:nowrap;">&#128640; Open Main App Send Page with Tested Config</button>
          </div>`;
          const openSendBtn = stBox.querySelector("#pt-push-open-send");
          if (openSendBtn) {
            openSendBtn.onclick = () => {
              try {
                const cfgPayload = buildEditorMainAppPayload({
                  server_ids: serverIds,
                  vmta_kind: vmtaKind,
                  filter_domains: pushedDomainsAll,
                  label: `Pushed ${pushedDomainsAll.length} Inboxed Domain(s) (${groups.length} acct${groups.length === 1 ? "" : "s"} · ${vmtaKind === "oauth2-graph" ? "Graph" : "SMTP"})`,
                });
                window.sendPulseConfigToMainApp(cfgPayload, openSendBtn);
              } catch (err) {
                toast(err?.message || "Failed to prepare Main App config", "err");
              }
            };
          }
        }
        toast(anyErr ? "Main App push finished with warnings." : `Inboxed domains pushed across ${groups.length} account(s) and ready to send!`, anyErr ? "err" : "ok");
      } catch (err) {
        if (stBox) stBox.innerHTML = `<div class="alert alert-danger" style="margin:0;">${esc(err.message || "Push failed")}</div>`;
        toast(err.message || "Push failed", "err");
      } finally {
        if (btn) { btn.disabled = false; delete btn.dataset.busy; }
        updatePushPreview();
      }
    });

    const applyPastedDomainSelection = (rawText) => {
      const wanted = Array.from(new Set(
        String(rawText || "")
          .split(/[\r\n,;\s]+/)
          .map((x) => x.trim().toLowerCase().replace(/^.*@/, "").replace(/\.+$/, ""))
          .filter((x) => x && x.includes("."))
      ));
      const statusEl = document.getElementById("pt-o365-paste-status");
      if (!wanted.length) {
        if (statusEl) statusEl.textContent = "Enter at least one domain (e.g. example.com).";
        return;
      }

      // Cross-account smart domain lookup STRICTLY restricted to Warmed Up accounts
      const warmedSet = getWarmedAccountIdSet();
      const matched = [];
      const blockedWarming = [];
      const blockedAcctNames = new Set();
      const missing = [];
      const owningAccts = new Set();
      wanted.forEach((dom) => {
        const info = domainToAccountMap.get(dom);
        if (info && info.account_id) {
          const aid = Number(info.account_id);
          if (!warmedSet.has(aid)) {
            blockedWarming.push(dom);
            blockedAcctNames.add(info.account_name || getOfficeAcctName(aid));
            return;
          }
          matched.push(dom);
          owningAccts.add(aid);
        } else {
          missing.push(dom);
        }
      });

      if (!matched.length) {
        if (statusEl) {
          if (blockedWarming.length) {
            statusEl.innerHTML = `<span style="color:var(--danger);font-weight:600;">Blocked: ${blockedWarming.length} pasted domain(s) belong to non-warmed account(s) (${esc(Array.from(blockedAcctNames).join(", "))}). Only Warmed Up accounts can be tested/sent.</span>`;
          } else {
            statusEl.innerHTML = `<span style="color:var(--danger);">None of the ${wanted.length} pasted domain(s) match any Warmed Up Office 365 account.</span>`;
          }
        }
        return;
      }

      const matchedSet = new Set(matched);
      const autoEnabledNames = [];
      owningAccts.forEach((aid) => {
        if (!selectedOfficeAccountIds.has(aid)) {
          selectedOfficeAccountIds.add(aid);
          autoEnabledNames.push(getOfficeAcctName(aid));
        }
        expandedOfficeAccountIds.add(aid);
      });

      // Find all users matching these domains on Warmed Up accounts (SMTP or Graph unified)
      const matchedUsers = [];
      allOfficeUsers.forEach((u) => {
        const aid = Number(u.account_id || 0);
        if (!warmedSet.has(aid)) return;
        const dom = String(u.domain || "").toLowerCase();
        if (!matchedSet.has(dom)) return;
        const deps = getUserModeDeps(u, testMode);
        if (!deps.length) return;
        deps.forEach((d) => selectedOfficeServerIds.add(Number(d.server_id)));
        matchedUsers.push(u);
      });

      selectedOfficeDomains = matchedSet;
      selectedOfficeUserIds = new Set(matchedUsers.map((u) => Number(u.id)));

      renderOfficeAccountPills();
      renderOfficeServerPills(false);
      renderOfficeDomainList();
      renderOfficeUsersList();

      if (statusEl) {
        const autoNote = autoEnabledNames.length
          ? ` · Auto-enabled: <b>${esc(autoEnabledNames.join(", "))}</b>`
          : "";
        const blockedNote = blockedWarming.length
          ? ` <span style="color:var(--danger);">· Skipped ${blockedWarming.length} warming-up domain(s) (${esc(Array.from(blockedAcctNames).join(", "))})</span>`
          : "";
        const missNote = missing.length
          ? ` <span style="color:var(--warning);">· Unknown: ${esc(missing.slice(0, 4).join(", "))}${missing.length > 4 ? ` +${missing.length - 4}` : ""}</span>`
          : "";
        const noUserWarn = !matchedUsers.length
          ? ` <span style="color:var(--warning);">· 0 deployed users on these domain(s) yet.</span>`
          : "";
        statusEl.innerHTML = `<span style="color:var(--success);font-weight:600;">&#10003; Matched ${matched.length} domain(s) · ${matchedUsers.length} user(s) selected${autoNote}</span>${blockedNote}${noUserWarn}${missNote}`;
      }
      toast(`Matched ${matched.length} domain(s) (${matchedUsers.length} user(s) across ${owningAccts.size} Warmed Up account${owningAccts.size === 1 ? "" : "s"}).`);
    };

    window._selectOfficeDomainsForNextTest = (domainList) => {
      const txt = (domainList || []).join("\n");
      setMode(testMode === "office_graph" ? "office_graph" : "office");
      const ta = document.getElementById("pt-o365-dom-paste");
      if (ta) ta.value = txt;
      applyPastedDomainSelection(txt);
      document.getElementById("pt-targets-office")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    window._selectPmtaTargetsForNextTest = async (targets, opts = {}) => {
      const list = Array.isArray(targets) ? targets : [];
      if (!list.length) {
        toast("No PowerMTA targets to select.", "err");
        return;
      }
      setMode("pmta");
      if (!pmtaVmtasLoaded || !allPmtaVmtas.length) {
        await loadPmtaVmtas(false);
      }

      const preferScope = String(opts.preferScope || "").toLowerCase();
      const byId = new Map();
      allPmtaVmtas.forEach((v) => byId.set(Number(v.id), v));

      const matchedVmtas = [];
      const seenVid = new Set();
      const addVmta = (v) => {
        if (!v) return;
        const vid = Number(v.id || 0);
        if (!vid || seenVid.has(vid)) return;
        seenVid.add(vid);
        matchedVmtas.push(v);
      };

      const scopeOk = (v) => {
        if (!preferScope || preferScope === "full") return true;
        const vt = String(v.vmta_type || "").toLowerCase();
        if (preferScope === "route") return vt === "route";
        return vt === "default" || vt === "" || vt === "ip";
      };

      list.forEach((raw) => {
        const t = typeof raw === "string"
          ? { sending_ip: raw.trim(), domain: raw.trim().toLowerCase() }
          : (raw || {});

        // 1. Direct VMTA ID match (exact)
        const idCandidates = [];
        if (Array.isArray(t.vmta_ids)) t.vmta_ids.forEach((x) => { const n = Number(x); if (n) idCandidates.push(n); });
        if (t.vmta_id && Number(t.vmta_id)) idCandidates.push(Number(t.vmta_id));
        let found = false;
        idCandidates.forEach((vid) => {
          const hit = byId.get(vid);
          if (hit) { addVmta(hit); found = true; }
        });
        if (found) return;

        const sid = Number(t.server_id || 0);
        const sname = String(t.server_name || "").trim().toLowerCase();
        const vname = String(t.vmta_name || "").trim().toLowerCase();
        const ip = String(t.sending_ip || t.ip || "").trim().toLowerCase();
        const dom = String(t.domain || "").trim().toLowerCase();

        const srvMatch = (v) => (sid && Number(v.server_id) === sid)
          || (sname && String(v.server_name || "").trim().toLowerCase() === sname);

        // 2. Same server + (vmta_name or IP or domain)
        if (sid || sname) {
          const hits = allPmtaVmtas.filter((v) => {
            if (!srvMatch(v) || !scopeOk(v)) return false;
            if (vname && String(v.vmta_name || "").trim().toLowerCase() === vname) return true;
            if (ip && String(v.ip || "").trim().toLowerCase() === ip) return true;
            if (dom && dom !== "pmta-test.local" && String(v.domain || "").trim().toLowerCase() === dom) return true;
            return false;
          });
          if (hits.length) {
            hits.forEach(addVmta);
            return;
          }
        }

        // 3. Match by IP across all VMTAs (preferred for default server IPs)
        if (ip && preferScope !== "route") {
          const hits = allPmtaVmtas.filter((v) => scopeOk(v) && String(v.ip || "").trim().toLowerCase() === ip);
          if (hits.length) {
            hits.forEach(addVmta);
            return;
          }
        }

        // 4. Match by domain across all VMTAs
        if (dom && dom !== "pmta-test.local") {
          const hits = allPmtaVmtas.filter((v) => scopeOk(v) && String(v.domain || "").trim().toLowerCase() === dom);
          if (hits.length) {
            hits.forEach(addVmta);
            return;
          }
        }

        // 5. Fallback: any VMTA on that server in preferred scope
        if (sid || sname) {
          const hits = allPmtaVmtas.filter((v) => srvMatch(v) && scopeOk(v));
          hits.forEach(addVmta);
        }
      });

      if (!matchedVmtas.length) {
        toast("Could not match those inboxed servers/IPs to active PowerMTA VMTAs (try reloading VMTAs).", "err");
        return;
      }

      // Auto-align PMTA scope (Default VMTAs vs Domain Routes vs Full) to match the selected targets
      const hasRoute = matchedVmtas.some((v) => String(v.vmta_type || "").toLowerCase() === "route");
      const hasDefault = matchedVmtas.some((v) => String(v.vmta_type || "").toLowerCase() !== "route");
      pmtaSubScope = (hasRoute && hasDefault) ? "full" : (hasRoute ? "route" : "default_route");
      const scopeSelEl = document.getElementById("sp-vmta-scope-sel");
      if (scopeSelEl) scopeSelEl.value = pmtaSubScope;
      document.querySelectorAll(".pt-pscope").forEach((b) => {
        b.className = `btn btn-sm pt-pscope ${b.dataset.ps === pmtaSubScope ? "btn-primary" : "btn-ghost"}`;
      });

      // Auto-align IP version (IPv4 / IPv6 / All) to match the selected targets
      const hasV6 = matchedVmtas.some((v) => String(v.ip || "").includes(":"));
      const hasV4 = matchedVmtas.some((v) => !String(v.ip || "").includes(":"));
      ipVersion = (hasV4 && hasV6) ? "all" : (hasV6 ? "ipv6" : "ipv4");
      document.querySelectorAll(".pt-ipver").forEach((b) => {
        b.className = isSendLayout
          ? `sp-tool-btn pt-ipver ${b.dataset.ipv === ipVersion ? "active" : ""}`
          : `btn btn-sm pt-ipver ${b.dataset.ipv === ipVersion ? "btn-primary" : "btn-ghost"}`;
      });

      // Clear filters that could hide the newly selected targets
      pvSearchQuery = "";
      const pvSearchEl = document.getElementById("pv-search");
      if (pvSearchEl) pvSearchEl.value = "";
      pvOfficeFilter = "all";
      if (pvHealthyOnly && officeHealthyLoaded && hasRoute) {
        const anyHiddenByHealthy = matchedVmtas.some(
          (v) => String(v.vmta_type || "").toLowerCase() === "route" && !isDomainM365Healthy(v.domain)
        );
        if (anyHiddenByHealthy) pvHealthyOnly = false;
      }

      // Select ONLY the matched servers and ONLY the matched VMTAs
      const matchedServerIds = new Set(matchedVmtas.map((v) => Number(v.server_id)).filter(Boolean));
      const matchedServerNames = Array.from(new Set(matchedVmtas.map((v) => String(v.server_name || "").trim()).filter(Boolean)));
      if (isSendLayout) {
        spSelectedServerIds.clear();
        matchedServerIds.forEach((sid) => spSelectedServerIds.add(sid));
        spAvailHl.clear();
        spSelHl.clear();
      } else {
        pvServerFilter = matchedServerIds.size === 1 ? Array.from(matchedServerIds)[0] : 0;
      }
      pvSelectedIds.clear();
      matchedVmtas.forEach((v) => pvSelectedIds.add(Number(v.id)));

      renderPmtaVmtaPicker();
      document.getElementById("pt-targets-pmta")?.scrollIntoView({ behavior: "smooth", block: "start" });

      const srvPreview = matchedServerNames.length
        ? ` (${matchedServerNames.slice(0, 5).join(", ")}${matchedServerNames.length > 5 ? ` +${matchedServerNames.length - 5}` : ""})`
        : "";
      const kindLabel = pmtaSubScope === "route" ? "route VMTA" : "server/IP VMTA";
      toast(`Selected ${matchedVmtas.length} ${kindLabel}${matchedVmtas.length === 1 ? "" : "s"} across ${matchedServerIds.size} server${matchedServerIds.size === 1 ? "" : "s"}${srvPreview} for next PowerMTA test.`);
    };

    document.getElementById("pt-o365-dom-apply-paste").onclick = () => {
      applyPastedDomainSelection(document.getElementById("pt-o365-dom-paste").value);
    };
    document.getElementById("pt-o365-dom-clear-paste").onclick = () => {
      document.getElementById("pt-o365-dom-paste").value = "";
      document.getElementById("pt-o365-paste-status").textContent = "";
      syncUsersToCheckedServers(true);
    };

    document.getElementById("pt-o365-check-dns").onclick = async () => {
      const btn = document.getElementById("pt-o365-check-dns");
      let doms = Array.from(selectedOfficeDomains);
      if (!doms.length) {
        doms = allOfficeDomains
          .filter((d) => !selectedOfficeAccountIds.size || selectedOfficeAccountIds.has(Number(d.account_id)))
          .slice(0, 30)
          .map((d) => d.domain);
      }
      if (!doms.length) return toast("No Office domains loaded.", "err");
      btn.disabled = true;
      btn.textContent = "Checking DNS...";
      try {
        const res = await API.post("/api/intel/health-check", { domains: doms.slice(0, 40), force: false });
        Object.assign(window._healthCache.domains, res.domains || {});
        repaintRunnerHealthBadges();
        const ds = res.domain_summary || {};
        toast(`DNS checked ${ds.total || 0} domain(s): ${ds.healthy || 0} healthy, ${ds.warn || 0} warn, ${ds.broken || 0} broken.`);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Check DNS";
      }
    };

    const loadAllOfficeData = async (opts = {}) => {
      if (!officeAccounts.length) {
        renderOfficeAccountPills();
        renderOfficeServerPills(false);
        renderOfficeUsersList();
        return;
      }
      const box = document.getElementById("pt-o365-users-box");
      if (box && !officeDataLoaded) {
        box.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:10px;">Loading all Office accounts &amp; users...</div>`;
      }
      const prevUserIds = new Set(allOfficeUsers.map((u) => Number(u.id)));
      let rawDomains = null;
      let rawUsers = null;
      if (Array.isArray(opts.prefetchedDomains) && Array.isArray(opts.prefetchedUsers)) {
        rawDomains = opts.prefetchedDomains;
        rawUsers = opts.prefetchedUsers;
      } else {
        const [dRes, uRes] = await Promise.all([
          API.get("/api/office/domains-all?verified_only=true").catch(() => ({ domains: [] })),
          API.get("/api/office/test-users").catch(() => ({ users: [] })),
        ]);
        rawDomains = dRes.domains || [];
        rawUsers = uRes.users || [];
      }
      allOfficeDomains = rawDomains.filter((d) => !String(d.domain || "").endsWith(".onmicrosoft.com"));
      allOfficeUsers = rawUsers;
      officeDataLoaded = true;

      domainToAccountMap.clear();
      allOfficeDomains.forEach((d) => {
        const dm = String(d.domain || "").toLowerCase();
        if (dm) domainToAccountMap.set(dm, { account_id: Number(d.account_id), account_name: getOfficeAcctName(d.account_id, d.account_name) });
      });
      allOfficeUsers.forEach((u) => {
        const dm = String(u.domain || "").toLowerCase();
        if (dm && !domainToAccountMap.has(dm)) {
          domainToAccountMap.set(dm, { account_id: Number(u.account_id), account_name: getOfficeAcctName(u.account_id, u.account_name) });
        }
      });

      const warmedAccts = getWarmedOfficeAccounts();
      const warmedSet = getWarmedAccountIdSet();
      if (!opts.preserveSelection) {
        selectedOfficeAccountIds.clear();
        const acctCounts = getOfficeAccountUserCounts(testMode);
        warmedAccts.forEach((a) => {
          if ((acctCounts[Number(a.id)] || 0) > 0) selectedOfficeAccountIds.add(Number(a.id));
        });
        if (!selectedOfficeAccountIds.size && warmedAccts.length) {
          selectedOfficeAccountIds.add(Number(warmedAccts[0].id));
        }
        expandedOfficeAccountIds.clear();
        const checkedArr = Array.from(selectedOfficeAccountIds);
        checkedArr.slice(0, checkedArr.length <= 3 ? checkedArr.length : 2).forEach((id) => expandedOfficeAccountIds.add(id));
        renderOfficeAccountPills();
        renderOfficeServerPills(true);
        syncUsersToCheckedServers(true);
      } else {
        if (opts.ensureAccountId && warmedSet.has(Number(opts.ensureAccountId))) {
          selectedOfficeAccountIds.add(Number(opts.ensureAccountId));
          expandedOfficeAccountIds.add(Number(opts.ensureAccountId));
        }
        if (Array.isArray(opts.ensureAccountIds)) {
          opts.ensureAccountIds.forEach((eid) => {
            const n = Number(eid || 0);
            if (n && warmedSet.has(n)) {
              selectedOfficeAccountIds.add(n);
              expandedOfficeAccountIds.add(n);
            }
          });
        }
        if (opts.autoSelectNewUsers) {
          allOfficeUsers.forEach((u) => {
            const uid = Number(u.id);
            const aid = Number(u.account_id || 0);
            if (!prevUserIds.has(uid) && warmedSet.has(aid)) {
              const deps = getUserModeDeps(u, testMode);
              deps.forEach((d) => selectedOfficeServerIds.add(Number(d.server_id)));
              if (deps.length && selectedOfficeAccountIds.has(aid)) {
                selectedOfficeUserIds.add(uid);
              }
            }
          });
        }
        renderOfficeAccountPills();
        renderOfficeServerPills(false);
        renderOfficeUsersList();
      }
      renderOfficeDomainList();
      syncPushSkuOptions();
      if (pushInboxedDomains.length) renderPushInboxedList(pushInboxedDomains, false);
    };

    // --- DEDICATED OFFICE USER MANAGER POPUP (Multi-Account Create [Warmed Up Only] | Delete & Clean Up [All]) ---
    const openOfficeUserManagerModal = async (initialTab = "create") => {
      if (!officeAccounts.length) return toast("No Office 365 accounts configured.", "err");

      // Refresh account warmed-up labels live so recent Warmed Up toggles appear immediately
      try {
        const freshAccRes = await API.get("/api/office/accounts");
        if (freshAccRes && Array.isArray(freshAccRes.accounts)) {
          const activeOnly = freshAccRes.accounts.filter((a) => !a.is_paused);
          officeAccounts.length = 0;
          officeAccountMap.clear();
          activeOnly.forEach((a, idx) => {
            officeAccounts.push(a);
            officeAccountMap.set(Number(a.id), { ...a, _color: O365_ACCT_COLORS[idx % O365_ACCT_COLORS.length], _order: idx });
          });
        }
      } catch (_) {
        // fallback to cached officeAccounts
      }

      const warmedAccounts = officeAccounts.filter(isOfficeAcctWarmedUp);
      const hiddenNonWarmedCount = Math.max(0, officeAccounts.length - warmedAccounts.length);

      document.getElementById("pt-o365-mgr-modal")?.remove();
      const wrap = document.createElement("div");
      wrap.id = "pt-o365-mgr-modal";
      wrap.className = "modal-backdrop";

      let activeTab = initialTab === "delete" ? "delete" : "create";

      // Create Tab state (MULTI-ACCOUNT, Warmed Up ONLY)
      const modalCreateAcctIds = new Set();
      warmedAccounts.forEach((a) => {
        if (selectedOfficeAccountIds.has(Number(a.id))) modalCreateAcctIds.add(Number(a.id));
      });
      if (!modalCreateAcctIds.size) {
        warmedAccounts.forEach((a) => modalCreateAcctIds.add(Number(a.id)));
      }
      let modalCreateDomains = []; // [{ account_id, account_name, domain }]
      let modalCreateUsers = [];
      const modalCreateSkuByAid = {};
      const modalCreateDomKeys = new Set(); // key = `${account_id}|${domain}`
      const checkedMainSrvIds = new Set(selectedOfficeServerIds);

      // Delete Tab state (MULTI-ACCOUNT, ALL accounts allowed so cleanup works for both Warmed & Warming accounts)
      const modalDelAcctIds = new Set();
      let modalDelAllUsers = [];
      let modalDelUsers = [];
      const modalDeleteUids = new Set();

      const isGraphModal = testMode === "office_graph";
      const modalTransportLabel = "SMTP + Graph API";

      const domKey = (aid, dom) => `${Number(aid)}|${String(dom || "").toLowerCase()}`;
      const parseDomKey = (k) => {
        const idx = String(k).indexOf("|");
        if (idx < 0) return { aid: 0, domain: "" };
        return { aid: Number(k.slice(0, idx)), domain: k.slice(idx + 1) };
      };

      const getDelAcctsLabel = () => {
        const names = officeAccounts
          .filter((a) => modalDelAcctIds.has(Number(a.id)))
          .map((a) => a.name);
        if (!names.length) return "no accounts";
        if (names.length <= 3) return names.join(", ");
        return `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
      };

      const getCreateUserCntByKey = () => {
        const m = {};
        modalCreateUsers.forEach((u) => {
          const k = domKey(u.account_id, u.domain);
          m[k] = (m[k] || 0) + 1;
        });
        return m;
      };

      const getModalSrvCounts = () => {
        const sets = {};
        servers.forEach((s) => { sets[Number(s.id)] = new Set(); });
        modalCreateUsers.forEach((u) => {
          if (!modalCreateAcctIds.has(Number(u.account_id))) return;
          getUserModeDeps(u, testMode).forEach((d) => {
            const sid = Number(d.server_id || 0);
            if (!sid) return;
            if (!sets[sid]) sets[sid] = new Set();
            sets[sid].add(Number(u.id));
          });
        });
        const out = {};
        Object.keys(sets).forEach((k) => { out[Number(k)] = sets[k].size; });
        return out;
      };

      wrap.innerHTML = `
        <div class="modal-card modal-card-lg" role="dialog" aria-modal="true">
          <div class="modal-head">
            <div style="flex:1;min-width:0;">
              <div style="font-size:16px;font-weight:700;">Office 365 User Manager</div>
              <div id="om-sub-lbl" style="font-size:12px;color:var(--text-muted);margin-top:2px;">Create users across 1 or multiple Warmed Up accounts at once, or clean up any account.</div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="om-close">Close</button>
          </div>
          <div style="padding:10px 20px 0;border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;">
            <div style="display:flex;gap:6px;">
              <button type="button" class="tab-btn ${activeTab === "create" ? "active" : ""}" id="om-tab-create">+ Create Users &amp; VMTAs</button>
              <button type="button" class="tab-btn ${activeTab === "delete" ? "active" : ""}" id="om-tab-delete">Delete Users &amp; Clean Up (0)</button>
            </div>
            <span id="om-status-pill" style="font-size:12px;color:var(--text-muted);padding-bottom:8px;"></span>
          </div>
          <div class="modal-body">
            <!-- TAB 1: CREATE USERS (MULTI-ACCOUNT, WARMED UP ONLY) -->
            <div id="om-pane-create" class="${activeTab === "create" ? "" : "hidden"}" style="display:flex;flex-direction:column;gap:12px;">
              <div class="sub-panel" style="margin-bottom:0;">
                <div class="sub-panel-head" style="margin-bottom:7px;">
                  <div class="sub-panel-title">
                    Target Warmed Up Office Account(s)
                    <span id="om-acc-cnt" style="color:var(--success);font-weight:600;margin-left:4px;"></span>
                  </div>
                  <div class="o365-links">
                    <button type="button" class="o365-link-btn" id="om-acc-all">All Warmed (${warmedAccounts.length})</button>
                    <span>·</span>
                    <button type="button" class="o365-link-btn muted" id="om-acc-clear">Clear</button>
                  </div>
                </div>
                ${warmedAccounts.length ? `
                  <div id="om-acc-pills" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:8px;"></div>
                  ${hiddenNonWarmedCount ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">Only accounts marked as <b>Warmed Up</b> are shown here (${hiddenNonWarmedCount} non-warmed account${hiddenNonWarmedCount === 1 ? "" : "s"} hidden).</div>` : ""}
                ` : `
                  <div class="alert alert-danger" style="margin:0;font-size:12.5px;">
                    <b>No Warmed Up Office 365 accounts available.</b> Mark at least one account as <b>Warmed Up</b> in <b>Office Warmup &amp; Health</b> (or Main App &rarr; Office Accounts) before creating test users.
                  </div>
                `}
              </div>

              <div class="grid grid-2" style="gap:10px;">
                <div class="form-group" style="margin-bottom:0;">
                  <label for="om-per-dom">Users per Domain</label>
                  <input type="number" id="om-per-dom" value="1" min="1" max="10">
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="om-dist">Server Distribution</label>
                  <select id="om-dist">
                    <option value="replicate">Deploy to ALL checked servers</option>
                    <option value="split">Split domains across servers</option>
                  </select>
                </div>
              </div>

              <div class="form-group" style="margin-bottom:0;">
                <label for="om-display-name" style="font-size:12px;">Display Name / From Name <span style="font-weight:400;color:var(--text-muted);">(optional — leave blank for random person names, or enter 1 name / multiple lines to rotate)</span></label>
                <textarea id="om-display-name" rows="2" style="min-height:46px;font-size:12.5px;" placeholder="Optional: e.g. McAfee Associate (sets the Microsoft 365 Display Name / Graph sender From Name)"></textarea>
              </div>

              <div class="sub-panel" style="margin-bottom:0;">
                <div class="sub-panel-head" style="margin-bottom:6px;">
                  <div class="sub-panel-title">Deploy Unified SMTP + Graph API VMTAs to PowerMTA Server(s)</div>
                  <span class="badge badge-green" style="font-size:11px;">Ready for BOTH SMTP &amp; Graph API tests</span>
                </div>
                <div id="om-srv-list" style="display:flex;gap:14px;flex-wrap:wrap;">
                  ${servers.map((s) => `
                    <label class="checkbox-row">
                      <input type="checkbox" class="om-srv-cb" value="${s.id}" ${checkedMainSrvIds.has(Number(s.id)) ? "checked" : ""}>
                      <b>${esc(s.name)}</b> <span class="mono" style="color:var(--text-muted);">${esc(s.main_ip)}</span>
                      <span class="om-srv-cnt badge badge-gray" data-sid="${s.id}" style="font-size:10.5px;padding:1px 6px;">0 users</span>
                    </label>
                  `).join("")}
                </div>
                ${isGraphModal ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">All Microsoft Graph <code>/sendMail</code> &amp; OAuth2 requests will exit directly from the checked PowerMTA server IP(s) — never from the main app server.</div>` : ""}
              </div>

              <div class="sub-panel" style="margin-bottom:0;">
                <div class="sub-panel-head">
                  <div class="sub-panel-title">Domains to Create Users On <span id="om-c-cnt" style="color:var(--info);font-weight:600;"></span></div>
                  <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                    <button type="button" id="om-c-healthy-toggle" class="pv-toggle-btn" role="switch" aria-checked="false" style="padding:3px 8px;font-size:11.5px;" title="Show ONLY Microsoft-Healthy domains">
                      <span class="pv-toggle-track"><span class="pv-toggle-knob"></span></span>
                      <span>Healthy Only</span>
                      <span id="om-c-healthy-stat" class="pv-toggle-stat">…</span>
                    </button>
                    <input type="text" id="om-c-filter" placeholder="Filter domain or account..." style="width:155px;padding:4px 8px;">
                    <button type="button" class="btn btn-ghost btn-sm" id="om-c-healthy-sel" style="color:var(--success);border-color:rgba(34,197,94,0.45);font-weight:700;">Healthy</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="om-c-missing">Without Users</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="om-c-all">All</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="om-c-first5" title="Select first 5 domains from each checked account">First 5 / Acct</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="om-c-none">None</button>
                  </div>
                </div>
                <div style="display:flex;gap:6px;margin-bottom:8px;">
                  <input type="text" id="om-c-paste" class="mono" placeholder="Paste domains from ANY Warmed Up account then click Select Only...">
                  <button type="button" class="btn btn-ghost btn-sm" id="om-c-apply-paste" style="white-space:nowrap;">Select Only</button>
                </div>
                <div class="scroll-box" id="om-c-dom-box" style="max-height:215px;"><div style="color:var(--text-muted);padding:10px;">Loading Warmed Up account domains...</div></div>
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:4px;">
                <div style="font-size:12px;color:var(--text-muted);">Creates clean <code>first.last@domain</code> accounts + BOTH isolated <code>pmtatest-o365-*</code> (SMTP) &amp; <code>pmtatest-o365-g-*</code> (Graph API) VMTAs.</div>
                <button type="button" class="btn btn-success" id="om-create-submit" style="padding:9px 22px;" ${warmedAccounts.length ? "" : "disabled"}>+ Create Users &amp; Deploy ${modalTransportLabel} VMTAs</button>
              </div>
            </div>

            <!-- TAB 2: DELETE & CLEAN UP (MULTI-ACCOUNT, ALL ACCOUNTS) -->
            <div id="om-pane-delete" class="${activeTab === "delete" ? "" : "hidden"}" style="display:flex;flex-direction:column;gap:12px;">
              <div class="sub-panel" style="margin-bottom:0;">
                <div class="sub-panel-head" style="margin-bottom:7px;">
                  <div class="sub-panel-title">
                    Target Office Account(s) to Delete / Clean Up
                    <span id="om-del-acc-cnt" style="color:var(--danger);font-weight:600;margin-left:4px;"></span>
                  </div>
                  <div class="o365-links">
                    <button type="button" class="o365-link-btn" id="om-del-acc-with-users">With Users</button>
                    <span>·</span>
                    <button type="button" class="o365-link-btn" id="om-del-acc-all">All (${officeAccounts.length})</button>
                    <span>·</span>
                    <button type="button" class="o365-link-btn muted" id="om-del-acc-clear">Clear</button>
                  </div>
                </div>
                <div id="om-del-acc-pills" class="o365-pills" style="display:flex;flex-wrap:wrap;gap:7px;"></div>
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">Select 1 or multiple accounts to delete users or clean up test VMTAs across all of them at once.</div>
              </div>

              <div class="sub-panel" style="margin-bottom:0;">
                <div class="sub-panel-head">
                  <div class="sub-panel-title">Delete Specific Users <span id="om-d-cnt" style="color:var(--danger);font-weight:600;"></span></div>
                  <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                    <input type="text" id="om-d-filter" placeholder="Search user, domain, or account..." style="width:190px;padding:4px 8px;">
                    <button type="button" class="btn btn-ghost btn-sm" id="om-d-spam">Spam / Failed</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="om-d-all">All</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="om-d-none">None</button>
                  </div>
                </div>
                <div class="scroll-box" id="om-d-user-box" style="max-height:230px;"><div style="color:var(--text-muted);padding:10px;">Loading account users...</div></div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;flex-wrap:wrap;">
                  <span style="font-size:12px;color:var(--text-muted);">Deletes checked users across all selected accounts from Microsoft 365, PowerMTA (SMTP + Graph VMTAs), and this app in parallel.</span>
                  <button type="button" class="btn btn-danger btn-sm" id="om-delete-selected" style="padding:8px 16px;">Delete Selected Users</button>
                </div>
              </div>

              <div class="danger-zone">
                <div>
                  <div style="font-size:13px;font-weight:700;color:var(--danger);">Clean Up All Test VMTAs &amp; Delete All Users</div>
                  <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">Removes ALL isolated <code>pmtatest-o365-*.conf</code> files on servers AND deletes every test user created for the selected account(s) from Microsoft 365 &amp; DB. Never touches <code>mailflow-jm</code>.</div>
                </div>
                <button type="button" class="btn btn-danger btn-sm" id="om-cleanup-all" style="white-space:nowrap;">Clean Up All VMTAs &amp; Users</button>
              </div>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(wrap);

      const closeModal = () => {
        wrap.remove();
        document.removeEventListener("keydown", onEsc);
      };
      const onEsc = (ev) => { if (ev.key === "Escape") closeModal(); };
      document.addEventListener("keydown", onEsc);
      wrap.addEventListener("click", (ev) => { if (ev.target === wrap) closeModal(); });
      wrap.querySelector("#om-close").onclick = closeModal;

      const setTab = (t) => {
        activeTab = t;
        wrap.querySelector("#om-tab-create").classList.toggle("active", t === "create");
        wrap.querySelector("#om-tab-delete").classList.toggle("active", t === "delete");
        wrap.querySelector("#om-pane-create").classList.toggle("hidden", t !== "create");
        wrap.querySelector("#om-pane-delete").classList.toggle("hidden", t !== "delete");
      };
      wrap.querySelector("#om-tab-create").onclick = () => setTab("create");
      wrap.querySelector("#om-tab-delete").onclick = () => setTab("delete");

      const getCheckedCreateDomains = () =>
        modalCreateDomains.filter((d) => modalCreateAcctIds.has(Number(d.account_id)));

      const updateCreateBtn = () => {
        const per = Math.max(1, Number(wrap.querySelector("#om-per-dom").value || 1));
        const visibleDoms = getCheckedCreateDomains();
        const validKeySet = new Set(visibleDoms.map((d) => domKey(d.account_id, d.domain)));
        Array.from(modalCreateDomKeys).forEach((k) => {
          if (!validKeySet.has(k)) modalCreateDomKeys.delete(k);
        });
        const selectedAccts = new Set(Array.from(modalCreateDomKeys).map((k) => parseDomKey(k).aid).filter(Boolean));
        const total = modalCreateDomKeys.size * per;
        wrap.querySelector("#om-c-cnt").textContent = `(${modalCreateDomKeys.size} of ${visibleDoms.length} selected)`;
        const accCntEl = wrap.querySelector("#om-acc-cnt");
        if (accCntEl) accCntEl.textContent = `(${modalCreateAcctIds.size} of ${warmedAccounts.length} selected)`;
        const btn = wrap.querySelector("#om-create-submit");
        if (btn && !btn.dataset.busy) {
          btn.disabled = !warmedAccounts.length || !modalCreateAcctIds.size;
          if (total && selectedAccts.size >= 2) {
            btn.textContent = `+ Create ${total} Users (${selectedAccts.size} Accounts) & Deploy ${modalTransportLabel} VMTAs`;
          } else if (total) {
            btn.textContent = `+ Create ${total} User${total === 1 ? "" : "s"} & Deploy ${modalTransportLabel} VMTAs`;
          } else {
            btn.textContent = `+ Create Users & Deploy ${modalTransportLabel} VMTAs`;
          }
        }
      };

      const refreshModalSrvCounts = () => {
        const mc = getModalSrvCounts();
        wrap.querySelectorAll(".om-srv-cnt").forEach((el) => {
          const sid = Number(el.dataset.sid || 0);
          const c = Number(mc[sid] || 0);
          el.textContent = `${c} ${c === 1 ? "user" : "users"}`;
          el.className = `om-srv-cnt badge ${c > 0 ? (isGraphModal ? "badge-green" : "badge-blue") : "badge-gray"}`;
          el.style.fontSize = "10.5px";
          el.style.padding = "1px 6px";
        });
      };

      const syncModalCreateSku = async () => {
        const aids = warmedAccounts.map((a) => Number(a.id));
        await Promise.all(aids.map((id) => ensureOfficeAccountSkus(id)));
        renderModalCreateAcctPills();
      };

      const renderModalCreateAcctPills = () => {
        const box = wrap.querySelector("#om-acc-pills");
        if (!box) return;
        const domCounts = {};
        modalCreateDomains.forEach((d) => {
          const aid = Number(d.account_id);
          domCounts[aid] = (domCounts[aid] || 0) + 1;
        });
        box.innerHTML = warmedAccounts.map((a) => {
          const aid = Number(a.id);
          const active = modalCreateAcctIds.has(aid);
          const color = getOfficeAcctColor(aid);
          const dcnt = domCounts[aid] ?? (a.verified_domains_count || 0);
          const skus = Array.isArray(officeSkusByAccount[aid]) ? officeSkusByAccount[aid] : null;
          const selSku = modalCreateSkuByAid[aid] || "";
          const skuOptsHtml = skus === null
            ? `<option value="">Loading licenses...</option>`
            : `<option value="">Auto-select Exchange SKU</option>` + skus.map((k) => {
                const sid = String(k.sku_id || "");
                const lbl = `${k.sku_part || k.display_name || sid} (${fmtNum(k.available)} avail)`;
                return `<option value="${esc(sid)}" ${selSku === sid ? "selected" : ""}>${esc(lbl)}</option>`;
              }).join("");
          const borderCol = active ? (isGraphModal ? "var(--success)" : "var(--accent)") : "var(--border)";
          const bgCol = active ? (isGraphModal ? "rgba(34,197,94,0.06)" : "var(--accent-soft)") : "var(--bg-card)";
          return `
            <div style="border:1px solid ${borderCol};border-radius:10px;padding:8px 10px;background:${bgCol};display:flex;flex-direction:column;gap:7px;transition:border-color 0.14s,opacity 0.14s;${active ? "" : "opacity:0.65;"}">
              <button type="button" class="o365-pill ${active ? (isGraphModal ? "active-green" : "active") : ""}" data-omaid="${aid}" style="width:100%;justify-content:space-between;" title="${esc(a.name)} — ${esc(a.org_name || a.primary_domain || "")} (${dcnt} verified domains)">
                <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;">
                  <span>${active ? "&#10003;" : ""}</span>
                  <span class="o365-dot" style="background:${color};"></span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name)}</span>
                </span>
                <span class="o365-pill-cnt">${dcnt} doms</span>
              </button>
              <div style="display:flex;flex-direction:column;gap:3px;">
                <label style="font-size:10.5px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.03em;margin:0;">${esc(a.name)} License</label>
                <select class="om-acct-sku" data-aid="${aid}" style="padding:5px 8px;font-size:11.5px;" ${active ? "" : "disabled"}>
                  ${skuOptsHtml}
                </select>
              </div>
            </div>
          `;
        }).join("");

        box.querySelectorAll(".o365-pill").forEach((pill) => {
          pill.onclick = () => {
            const aid = Number(pill.dataset.omaid);
            const turningOn = !modalCreateAcctIds.has(aid);
            if (turningOn) {
              modalCreateAcctIds.add(aid);
              // Auto-select domains without users for newly enabled warmed account
              const ucntMap = getCreateUserCntByKey();
              modalCreateDomains.forEach((d) => {
                if (Number(d.account_id) === aid) {
                  const k = domKey(aid, d.domain);
                  if (!ucntMap[k]) modalCreateDomKeys.add(k);
                }
              });
            } else {
              modalCreateAcctIds.delete(aid);
            }
            renderModalCreateAcctPills();
            refreshModalSrvCounts();
            renderModalCreateDomains();
          };
        });

        box.querySelectorAll(".om-acct-sku").forEach((sel) => {
          sel.onchange = () => {
            const aid = Number(sel.dataset.aid);
            modalCreateSkuByAid[aid] = sel.value || "";
          };
        });
      };

      let modalHealthyOnly = false;
      const renderModalCreateDomains = () => {
        const q = (wrap.querySelector("#om-c-filter").value || "").trim().toLowerCase();
        const ucntMap = getCreateUserCntByKey();
        const pool = getCheckedCreateDomains();
        const hCnt = pool.filter((d) => isDomainM365Healthy(d.domain)).length;
        const mHBtn = wrap.querySelector("#om-c-healthy-toggle");
        const mHStat = wrap.querySelector("#om-c-healthy-stat");
        if (mHBtn) {
          mHBtn.classList.toggle("is-on", modalHealthyOnly);
          mHBtn.setAttribute("aria-checked", String(modalHealthyOnly));
        }
        if (mHStat) mHStat.textContent = officeHealthyLoaded ? `${hCnt}/${pool.length}` : "…";
        const filtered = pool.filter((d) => {
          if (modalHealthyOnly && officeHealthyLoaded && !isDomainM365Healthy(d.domain)) return false;
          if (!q) return true;
          return String(d.domain || "").toLowerCase().includes(q) || String(d.account_name || "").toLowerCase().includes(q);
        });
        const showAcctBadge = modalCreateAcctIds.size > 1 || warmedAccounts.length > 1;
        wrap.querySelector("#om-c-dom-box").innerHTML = !modalCreateAcctIds.size
          ? `<div style="color:var(--text-muted);padding:10px;">Select at least one Warmed Up Office account above.</div>`
          : (filtered.length ? filtered.map((d) => {
              const aid = Number(d.account_id);
              const dm = String(d.domain || "").toLowerCase();
              const k = domKey(aid, dm);
              const ucnt = ucntMap[k] || 0;
              const acctTag = showAcctBadge
                ? `<span class="o365-acct-chip" style="padding:1px 6px;font-size:10.5px;"><span class="o365-dot" style="background:${getOfficeAcctColor(aid)};"></span>${esc(d.account_name || getOfficeAcctName(aid))}</span>`
                : "";
              return `
                <label class="select-row">
                  <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <input type="checkbox" class="om-c-dom-cb" value="${esc(k)}" ${modalCreateDomKeys.has(k) ? "checked" : ""}>
                    <span class="mono">${esc(dm)}</span>
                    ${acctTag}
                  </span>
                  <span style="display:inline-flex;align-items:center;gap:5px;">
                    ${m365HealthBadgeHtml(dm)}
                    <span class="badge ${ucnt ? "badge-blue" : "badge-amber"}">${ucnt ? `${ucnt} existing` : "0 users"}</span>
                  </span>
                </label>
              `;
            }).join("") : `<div style="color:var(--text-muted);padding:8px;">No matching domains.</div>`);
        wrap.querySelectorAll(".om-c-dom-cb").forEach((cb) => {
          cb.onchange = () => {
            if (cb.checked) modalCreateDomKeys.add(cb.value);
            else modalCreateDomKeys.delete(cb.value);
            updateCreateBtn();
          };
        });
        updateCreateBtn();
      };

      const updateDeleteButtons = () => {
        const selAcctSet = new Set();
        modalDelUsers.forEach((u) => {
          if (modalDeleteUids.has(Number(u.id))) selAcctSet.add(Number(u.account_id));
        });
        wrap.querySelector("#om-tab-delete").textContent = `Delete Users & Clean Up (${modalDelAllUsers.length})`;
        const delAccCntEl = wrap.querySelector("#om-del-acc-cnt");
        if (delAccCntEl) delAccCntEl.textContent = `(${modalDelAcctIds.size} of ${officeAccounts.length} selected)`;
        wrap.querySelector("#om-d-cnt").textContent = `(${modalDeleteUids.size} of ${modalDelUsers.length} selected)`;
        const delBtn = wrap.querySelector("#om-delete-selected");
        if (delBtn && !delBtn.dataset.busy) {
          delBtn.disabled = !modalDeleteUids.size;
          if (modalDeleteUids.size && selAcctSet.size >= 2) {
            delBtn.textContent = `Delete Selected (${modalDeleteUids.size}) Users (${selAcctSet.size} Accounts)`;
          } else if (modalDeleteUids.size) {
            delBtn.textContent = `Delete Selected (${modalDeleteUids.size}) User${modalDeleteUids.size === 1 ? "" : "s"}`;
          } else {
            delBtn.textContent = "Delete Selected Users";
          }
        }
        const cleanBtn = wrap.querySelector("#om-cleanup-all");
        if (cleanBtn && !cleanBtn.dataset.busy) {
          cleanBtn.disabled = !modalDelAcctIds.size;
          cleanBtn.textContent = modalDelAcctIds.size > 1
            ? `Clean Up All VMTAs & Users (${modalDelAcctIds.size} Accounts)`
            : "Clean Up All VMTAs & Users";
        }
      };

      const renderModalDeleteAcctPills = () => {
        const box = wrap.querySelector("#om-del-acc-pills");
        if (!box) return;
        const cntByAid = {};
        modalDelAllUsers.forEach((u) => {
          const aid = Number(u.account_id || 0);
          cntByAid[aid] = (cntByAid[aid] || 0) + 1;
        });
        const sorted = officeAccounts.filter((a) => !a.is_paused).sort((a, b) => {
          const ca = cntByAid[Number(a.id)] || 0;
          const cb = cntByAid[Number(b.id)] || 0;
          if ((cb > 0) !== (ca > 0)) return cb > 0 ? 1 : -1;
          return (officeAccountMap.get(Number(a.id))?._order ?? 0) - (officeAccountMap.get(Number(b.id))?._order ?? 0);
        });
        box.innerHTML = sorted.map((a) => {
          const aid = Number(a.id);
          const active = modalDelAcctIds.has(aid);
          const cnt = cntByAid[aid] || 0;
          const warmed = isOfficeAcctWarmedUp(a);
          const color = getOfficeAcctColor(aid);
          const cls = [
            "o365-pill",
            active ? "active" : "",
            cnt === 0 ? "empty" : "",
          ].filter(Boolean).join(" ");
          const warmTag = warmed
            ? `<span class="badge badge-green" style="font-size:9px;padding:0 5px;">Warmed</span>`
            : `<span class="badge badge-amber" style="font-size:9px;padding:0 5px;">Warming</span>`;
          return `
            <button type="button" class="${cls}" data-delaid="${aid}" title="${esc(a.name)} — ${esc(a.org_name || a.primary_domain || "")} (${cnt} test users · ${warmed ? "Warmed Up" : "Warming Up"})">
              <span>${active ? "&#10003;" : ""}</span>
              <span class="o365-dot" style="background:${color};"></span>
              <span>${esc(a.name)}</span>
              ${warmTag}
              <span class="o365-pill-cnt">${cnt}</span>
            </button>
          `;
        }).join("");

        box.querySelectorAll(".o365-pill").forEach((pill) => {
          pill.onclick = () => {
            const aid = Number(pill.dataset.delaid);
            if (modalDelAcctIds.has(aid)) modalDelAcctIds.delete(aid);
            else modalDelAcctIds.add(aid);
            syncModalDeletePool();
          };
        });
      };

      const syncModalDeletePool = () => {
        modalDelUsers = modalDelAllUsers.filter((u) => modalDelAcctIds.has(Number(u.account_id)));
        const validSet = new Set(modalDelUsers.map((u) => Number(u.id)));
        Array.from(modalDeleteUids).forEach((id) => {
          if (!validSet.has(id)) modalDeleteUids.delete(id);
        });
        renderModalDeleteAcctPills();
        renderModalDeleteUsers();
      };

      const renderModalDeleteUsers = () => {
        const q = (wrap.querySelector("#om-d-filter").value || "").trim().toLowerCase();
        const showAcctChip = modalDelAcctIds.size > 1 || officeAccounts.length > 1;
        const filtered = modalDelUsers.filter((u) => {
          if (!q) return true;
          const aname = getOfficeAcctName(u.account_id, u.account_name).toLowerCase();
          return (
            String(u.user_principal_name || "").toLowerCase().includes(q) ||
            String(u.domain || "").toLowerCase().includes(q) ||
            aname.includes(q)
          );
        });
        wrap.querySelector("#om-d-user-box").innerHTML = !modalDelAcctIds.size
          ? `<div style="color:var(--text-muted);padding:10px;">Select at least one Office account above.</div>`
          : (filtered.length ? filtered.map((u) => {
              const uid = Number(u.id);
              const aid = Number(u.account_id || 0);
              const srvs = Array.from(new Set((u.deployed_servers || []).map((d) => d.server_name || `#${d.server_id}`))).join(", ");
              const stBadge = u.latest_status ? statusBadge(u.latest_status) : `<span class="badge badge-gray">Ready</span>`;
              const acctChip = showAcctChip
                ? `<span class="o365-acct-chip" style="padding:1px 6px;font-size:10.5px;"><span class="o365-dot" style="background:${getOfficeAcctColor(aid)};"></span>${esc(getOfficeAcctName(aid, u.account_name))}</span>`
                : "";
              return `
                <label class="select-row">
                  <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <input type="checkbox" class="om-d-user-cb" value="${uid}" ${modalDeleteUids.has(uid) ? "checked" : ""}>
                    <b class="mono">${esc(u.user_principal_name)}</b>
                    ${acctChip}
                    <span style="color:var(--text-muted);font-size:11.5px;">· ${esc(srvs || "No VMTA")}</span>
                  </span>
                  ${stBadge}
                </label>
              `;
            }).join("") : `<div style="color:var(--text-muted);padding:10px;">No active Office test users for the selected account(s).</div>`);
        wrap.querySelectorAll(".om-d-user-cb").forEach((cb) => {
          cb.onchange = () => {
            const id = Number(cb.value);
            if (cb.checked) modalDeleteUids.add(id);
            else modalDeleteUids.delete(id);
            updateDeleteButtons();
          };
        });
        updateDeleteButtons();
      };

      const loadModalCreateData = async (autoSelectMissing = true, forceFetch = false) => {
        const warmedIds = warmedAccounts.map((a) => Number(a.id));
        if (!warmedIds.length) {
          modalCreateDomains = [];
          modalCreateUsers = [];
          wrap.querySelector("#om-status-pill").textContent = "0 Warmed Up accounts";
          renderModalCreateDomains();
          return;
        }
        const warmedSet = new Set(warmedIds);
        let rawDoms = null;
        let rawUsrs = null;
        if (!forceFetch && officeDataLoaded) {
          rawDoms = allOfficeDomains;
          rawUsrs = allOfficeUsers;
        } else {
          wrap.querySelector("#om-status-pill").textContent = "Loading...";
          const [dRes, uRes] = await Promise.all([
            API.get(`/api/office/domains-all?verified_only=true&account_ids=${warmedIds.join(",")}`).catch(() => ({ domains: [] })),
            API.get("/api/office/test-users").catch(() => ({ users: [] })),
          ]);
          rawDoms = dRes.domains || [];
          rawUsrs = uRes.users || [];
        }
        const _seenCreateDom = new Set();
        modalCreateDomains = rawDoms
          .filter((d) => {
            const aid = Number(d.account_id);
            const dm = String(d.domain || "").trim().toLowerCase();
            if (!warmedSet.has(aid) || !dm || dm.endsWith(".onmicrosoft.com")) return false;
            const dk = domKey(aid, dm);
            if (_seenCreateDom.has(dk)) return false;
            _seenCreateDom.add(dk);
            return true;
          })
          .map((d) => ({ ...d, domain: String(d.domain || "").trim().toLowerCase() }))
          .sort((a, b) => {
            const oa = officeAccountMap.get(Number(a.account_id))?._order ?? 999;
            const ob = officeAccountMap.get(Number(b.account_id))?._order ?? 999;
            return oa !== ob ? oa - ob : String(a.domain || "").localeCompare(String(b.domain || ""));
          });
        modalCreateUsers = rawUsrs.filter((u) => warmedSet.has(Number(u.account_id)));

        if (autoSelectMissing) {
          modalCreateDomKeys.clear();
          const ucntMap = getCreateUserCntByKey();
          getCheckedCreateDomains().forEach((d) => {
            const k = domKey(d.account_id, d.domain);
            if (!ucntMap[k]) modalCreateDomKeys.add(k);
          });
        }
        wrap.querySelector("#om-status-pill").textContent = `${warmedAccounts.length} Warmed Up · ${modalCreateDomains.length} domains`;
        renderModalCreateAcctPills();
        refreshModalSrvCounts();
        renderModalCreateDomains();
        await syncModalCreateSku();
      };

      const loadModalDeleteData = async (autoPickWithUsers = false, forceFetch = false) => {
        if (!forceFetch && officeDataLoaded) {
          modalDelAllUsers = [...allOfficeUsers];
        } else {
          const uRes = await API.get("/api/office/test-users").catch(() => ({ users: [] }));
          modalDelAllUsers = uRes.users || [];
        }
        if (autoPickWithUsers || !modalDelAcctIds.size) {
          modalDelAcctIds.clear();
          const hasUsersAids = new Set(modalDelAllUsers.map((u) => Number(u.account_id)).filter(Boolean));
          officeAccounts.forEach((a) => {
            if (hasUsersAids.has(Number(a.id))) modalDelAcctIds.add(Number(a.id));
          });
          if (!modalDelAcctIds.size && officeAccounts.length) {
            modalDelAcctIds.add(Number(officeAccounts[0].id));
          }
        }
        syncModalDeletePool();
      };

      wrap.querySelector("#om-acc-all")?.addEventListener("click", async () => {
        warmedAccounts.forEach((a) => modalCreateAcctIds.add(Number(a.id)));
        renderModalCreateAcctPills();
        refreshModalSrvCounts();
        renderModalCreateDomains();
        await syncModalCreateSku();
      });
      wrap.querySelector("#om-acc-clear")?.addEventListener("click", async () => {
        modalCreateAcctIds.clear();
        modalCreateDomKeys.clear();
        renderModalCreateAcctPills();
        refreshModalSrvCounts();
        renderModalCreateDomains();
        await syncModalCreateSku();
      });
      wrap.querySelector("#om-del-acc-with-users")?.addEventListener("click", () => {
        modalDelAcctIds.clear();
        const hasU = new Set(modalDelAllUsers.map((u) => Number(u.account_id)).filter(Boolean));
        officeAccounts.forEach((a) => { if (hasU.has(Number(a.id))) modalDelAcctIds.add(Number(a.id)); });
        syncModalDeletePool();
      });
      wrap.querySelector("#om-del-acc-all")?.addEventListener("click", () => {
        officeAccounts.forEach((a) => modalDelAcctIds.add(Number(a.id)));
        syncModalDeletePool();
      });
      wrap.querySelector("#om-del-acc-clear")?.addEventListener("click", () => {
        modalDelAcctIds.clear();
        modalDeleteUids.clear();
        syncModalDeletePool();
      });
      wrap.querySelector("#om-per-dom").oninput = updateCreateBtn;
      let _omCreateFilterTimer = null;
      wrap.querySelector("#om-c-filter").oninput = () => {
        clearTimeout(_omCreateFilterTimer);
        _omCreateFilterTimer = setTimeout(renderModalCreateDomains, 120);
      };
      wrap.querySelector("#om-c-healthy-toggle").onclick = async () => {
        modalHealthyOnly = !modalHealthyOnly;
        if (modalHealthyOnly && !officeHealthyLoaded) await loadOfficeHealthyDomains(false);
        if (modalHealthyOnly) {
          Array.from(modalCreateDomKeys).forEach((k) => {
            const parts = parseDomKey(k);
            if (!isDomainM365Healthy(parts.domain)) modalCreateDomKeys.delete(k);
          });
        }
        renderModalCreateDomains();
      };
      wrap.querySelector("#om-c-healthy-sel").onclick = async () => {
        if (!officeHealthyLoaded) await loadOfficeHealthyDomains(false);
        modalCreateDomKeys.clear();
        getCheckedCreateDomains().forEach((d) => {
          if (isDomainM365Healthy(d.domain)) modalCreateDomKeys.add(domKey(d.account_id, d.domain));
        });
        renderModalCreateDomains();
      };
      wrap.querySelector("#om-c-missing").onclick = () => {
        const ucntMap = getCreateUserCntByKey();
        modalCreateDomKeys.clear();
        getCheckedCreateDomains().forEach((d) => {
          const k = domKey(d.account_id, d.domain);
          if (!ucntMap[k]) modalCreateDomKeys.add(k);
        });
        renderModalCreateDomains();
      };
      wrap.querySelector("#om-c-all").onclick = () => {
        getCheckedCreateDomains().forEach((d) => modalCreateDomKeys.add(domKey(d.account_id, d.domain)));
        renderModalCreateDomains();
      };
      wrap.querySelector("#om-c-first5").onclick = () => {
        modalCreateDomKeys.clear();
        const perAcct = {};
        getCheckedCreateDomains().forEach((d) => {
          const aid = Number(d.account_id);
          perAcct[aid] = (perAcct[aid] || 0) + 1;
          if (perAcct[aid] <= 5) modalCreateDomKeys.add(domKey(aid, d.domain));
        });
        renderModalCreateDomains();
      };
      wrap.querySelector("#om-c-none").onclick = () => {
        modalCreateDomKeys.clear();
        renderModalCreateDomains();
      };
      wrap.querySelector("#om-c-apply-paste").onclick = async () => {
        const wanted = new Set(
          String(wrap.querySelector("#om-c-paste").value || "")
            .split(/[\r\n,;\s]+/)
            .map((x) => x.trim().toLowerCase().replace(/^.*@/, "").replace(/\.+$/, ""))
            .filter((x) => x && x.includes("."))
        );
        if (!wanted.size) return toast("Paste at least one domain.", "err");
        modalCreateDomKeys.clear();
        const autoEnabled = new Set();
        modalCreateDomains.forEach((d) => {
          const dm = String(d.domain || "").toLowerCase();
          if (wanted.has(dm)) {
            const aid = Number(d.account_id);
            if (!modalCreateAcctIds.has(aid)) {
              modalCreateAcctIds.add(aid);
              autoEnabled.add(getOfficeAcctName(aid));
            }
            modalCreateDomKeys.add(domKey(aid, dm));
          }
        });
        renderModalCreateAcctPills();
        refreshModalSrvCounts();
        renderModalCreateDomains();
        await syncModalCreateSku();
        const nonWarmedSkipped = Array.from(wanted).filter((dm) => {
          const info = domainToAccountMap.get(dm);
          return info && !warmedAccounts.some((a) => Number(a.id) === Number(info.account_id));
        });
        const warnTxt = nonWarmedSkipped.length ? ` (${nonWarmedSkipped.length} skipped: account not Warmed Up)` : "";
        const autoTxt = autoEnabled.size ? ` · Auto-enabled: ${Array.from(autoEnabled).join(", ")}` : "";
        toast(`Selected ${modalCreateDomKeys.size} domain(s) across Warmed Up account(s)${autoTxt}${warnTxt}.`, modalCreateDomKeys.size ? "ok" : "err");
      };

      wrap.querySelector("#om-create-submit").onclick = async () => {
        const btn = wrap.querySelector("#om-create-submit");
        const byAcct = new Map();
        Array.from(modalCreateDomKeys).forEach((k) => {
          const { aid, domain } = parseDomKey(k);
          if (!aid || !domain || !modalCreateAcctIds.has(aid)) return;
          if (!byAcct.has(aid)) byAcct.set(aid, []);
          byAcct.get(aid).push(domain);
        });
        const serverIds = Array.from(wrap.querySelectorAll(".om-srv-cb:checked")).map((c) => Number(c.value));
        if (!byAcct.size) return toast("Check at least one domain on a Warmed Up account.", "err");
        if (!serverIds.length) return toast("Check at least one PowerMTA server to push the users to.", "err");

        const accountsPlan = Array.from(byAcct.entries()).map(([aid, doms]) => ({
          account_id: aid,
          domains: doms,
          sku_id: modalCreateSkuByAid[aid] || "",
        }));
        const totalDomCnt = accountsPlan.reduce((s, a) => s + a.domains.length, 0);

        btn.disabled = true;
        btn.dataset.busy = "1";
        btn.textContent = accountsPlan.length > 1
          ? `Creating Users across ${accountsPlan.length} Accounts & Deploying ${modalTransportLabel} VMTAs...`
          : (isGraphModal ? "Creating Users & Deploying Graph VMTAs..." : "Creating Users & Deploying SMTP VMTAs...");
        try {
          const res = await API.post("/api/office/multi/create-users", {
            accounts: accountsPlan,
            server_ids: serverIds,
            users_per_domain: Number(wrap.querySelector("#om-per-dom").value || 1),
            distribute_mode: wrap.querySelector("#om-dist").value,
            deploy_vmtas: true,
            transport: isGraphModal ? "graph" : "smtp",
            display_name: wrap.querySelector("#om-display-name")?.value || "",
          });

          const perAcct = res.per_account || [];
          const failedAccts = perAcct.filter((a) => !a.ok);
          const failedSrvs = (res.deploy_results || []).filter((d) => !d.ok);
          const okSrvs = (res.deploy_results || []).filter((d) => d.ok);
          const allCreateErrs = perAcct.flatMap((a) =>
            (a.creation_errors || []).map((ce) => ({
              account_name: a.account_name || `#${a.account_id}`,
              domain: ce.domain || ce.user_principal_name || "unknown",
              error: ce.error || "Create failed",
            }))
          );
          const srvNames = serverIds.map((sid) => {
            const s = servers.find((x) => Number(x.id) === Number(sid));
            return s ? s.name : `#${sid}`;
          });
          const hasWarn = failedAccts.length > 0 || failedSrvs.length > 0 || allCreateErrs.length > 0;
          if (hasWarn) {
            toast(`Created ${res.users_created || 0} user(s) across ${perAcct.length} account(s) with warnings.`, "err");
          } else {
            toast(`Created ${res.users_created || 0} Office user(s) across ${perAcct.length} account(s) & deployed ${modalTransportLabel} VMTAs!`);
          }

          const createdAids = perAcct.filter((a) => a.ok).map((a) => Number(a.account_id));
          createdAids.forEach((cid) => { delete officeSkusByAccount[cid]; });
          await loadAllOfficeData({ preserveSelection: true, ensureAccountIds: createdAids, autoSelectNewUsers: true });
          await Promise.all([
            loadModalCreateData(true, false),
            loadModalDeleteData(false, false),
          ]);

          // Dedicated multi-account completion popup
          document.getElementById("pt-o365-create-done-modal")?.remove();
          const donePop = document.createElement("div");
          donePop.id = "pt-o365-create-done-modal";
          donePop.className = "modal-backdrop";
          donePop.style.zIndex = "1100";
          const okNames = okSrvs.length
            ? Array.from(new Set(okSrvs.map((d) => d.server_name || `#${d.server_id}`))).join(", ")
            : srvNames.join(", ");
          const acctBreakdownHtml = perAcct.map((a) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:7px;border:1px solid var(--border);background:var(--bg-card);margin-top:5px;font-size:12px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span class="o365-dot" style="background:${getOfficeAcctColor(a.account_id)};"></span>
                <b>${esc(a.account_name)}</b>
              </span>
              ${a.ok
                ? `<span class="badge ${(a.creation_errors || []).length ? "badge-amber" : "badge-green"}">${Number(a.users_created || 0)} user(s) · ${a.domains_targeted} domain(s)${(a.creation_errors || []).length ? ` · ${a.creation_errors.length} failed` : ""}</span>`
                : `<span class="badge badge-red">${esc(a.error || "Failed")}</span>`}
            </div>
          `).join("");

          donePop.innerHTML = `
            <div class="modal-card" style="max-width:520px;width:92vw;padding:20px 22px;">
              <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
                <span style="width:38px;height:38px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;flex-shrink:0;${hasWarn ? "background:rgba(245,158,11,0.16);color:#d97706;" : "background:rgba(34,197,94,0.16);color:#16a34a;"}">${hasWarn ? "!" : "&#10003;"}</span>
                <div>
                  <h3 style="margin:0;font-size:16px;">${hasWarn ? "Test Users Created (With Warnings)" : "Test Users Created Successfully"}</h3>
                  <div style="font-size:12px;color:var(--text-muted);">${perAcct.length} Warmed Up account${perAcct.length === 1 ? "" : "s"} · ${totalDomCnt} domain(s)</div>
                </div>
              </div>
              <div style="padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);font-size:13px;line-height:1.55;margin-bottom:14px;">
                <div><b>Total Users Created:</b> ${Number(res.users_created || 0)} user(s) across ${totalDomCnt} domain(s)</div>
                <div><b>Transport:</b> ${esc(modalTransportLabel)} VMTAs</div>
                <div><b>Target Server(s):</b> ${esc(okNames || "—")}</div>
                <div style="margin-top:6px;">${acctBreakdownHtml}</div>
                ${allCreateErrs.length ? `<div style="margin-top:8px;color:var(--danger);font-size:12px;max-height:110px;overflow:auto;"><b>Missed Domains (${allCreateErrs.length}):</b> ${esc(allCreateErrs.slice(0, 12).map((e) => `${e.domain} (${e.account_name}): ${String(e.error).slice(0, 110)}`).join(" · "))}${allCreateErrs.length > 12 ? ` · +${allCreateErrs.length - 12} more` : ""}</div>` : ""}
                ${failedSrvs.length ? `<div style="margin-top:8px;color:var(--danger);font-size:12px;"><b>Deploy Errors:</b> ${esc(failedSrvs.map((f) => `${f.account_name || ""} ${f.server_name}: ${f.message}`).join(" · "))}</div>` : ""}
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost" id="om-done-stay">Create More</button>
                <button type="button" class="btn btn-primary" id="om-done-close-all">Close Create Test Users Popup</button>
              </div>
            </div>
          `;
          document.body.appendChild(donePop);
          donePop.querySelector("#om-done-stay").onclick = () => donePop.remove();
          donePop.querySelector("#om-done-close-all").onclick = () => {
            donePop.remove();
            closeModal();
          };
          donePop.onclick = (ev) => { if (ev.target === donePop) donePop.remove(); };
        } catch (err) {
          toast(err.message, "err");
        } finally {
          btn.disabled = false;
          delete btn.dataset.busy;
          updateCreateBtn();
        }
      };

      let _omDelFilterTimer = null;
      wrap.querySelector("#om-d-filter").oninput = () => {
        clearTimeout(_omDelFilterTimer);
        _omDelFilterTimer = setTimeout(renderModalDeleteUsers, 120);
      };
      wrap.querySelector("#om-d-all").onclick = () => {
        modalDelUsers.forEach((u) => modalDeleteUids.add(Number(u.id)));
        renderModalDeleteUsers();
      };
      wrap.querySelector("#om-d-none").onclick = () => {
        modalDeleteUids.clear();
        renderModalDeleteUsers();
      };
      wrap.querySelector("#om-d-spam").onclick = () => {
        modalDeleteUids.clear();
        modalDelUsers.forEach((u) => {
          const st = String(u.latest_status || "").toLowerCase();
          if (st && st !== "delivered_inbox") modalDeleteUids.add(Number(u.id));
        });
        renderModalDeleteUsers();
      };

      const showDeleteDonePopup = ({ title, subtitle, res, acctCounts = [] }) => {
        document.getElementById("pt-o365-delete-done-modal")?.remove();
        const delDb = Number(res?.deleted_db || 0);
        const delO365 = Number(res?.deleted_office || 0);
        const remVmtas = Number(
          res?.removed_vmtas != null
            ? res.removed_vmtas
            : (res?.pmta_results || []).reduce((s, r) => s + Number(r.removed || 0), 0)
        );
        const officeErrs = Array.isArray(res?.office_errors) ? res.office_errors.filter(Boolean) : [];
        const pmtaErrs = Array.isArray(res?.pmta_errors) ? res.pmta_errors.filter(Boolean) : [];
        const hasWarn = officeErrs.length > 0 || pmtaErrs.length > 0 || res?.ok === false;

        const acctChipsHtml = acctCounts.length ? `
          <div style="margin-top:8px;">
            ${acctCounts.map((a) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:7px;border:1px solid var(--border);background:var(--bg-card);margin-top:5px;font-size:12px;">
                <span style="display:inline-flex;align-items:center;gap:6px;">
                  <span class="o365-dot" style="background:${getOfficeAcctColor(a.aid)};"></span>
                  <b>${esc(a.name)}</b>
                </span>
                ${a.count != null ? `<span class="badge badge-green">${a.count} user(s) targeted</span>` : `<span class="badge badge-green">Cleaned</span>`}
              </div>
            `).join("")}
          </div>` : "";

        const warnHtml = [
          officeErrs.length ? `<div style="margin-top:8px;color:var(--warning);font-size:12px;"><b>Office 365 Warnings (${officeErrs.length}):</b> ${esc(officeErrs.slice(0, 3).join(" · "))}</div>` : "",
          pmtaErrs.length ? `<div style="margin-top:6px;color:var(--danger);font-size:12px;"><b>PowerMTA Errors (${pmtaErrs.length}):</b> ${esc(pmtaErrs.slice(0, 3).join(" · "))}</div>` : "",
        ].join("");

        const pop = document.createElement("div");
        pop.id = "pt-o365-delete-done-modal";
        pop.className = "modal-backdrop";
        pop.style.zIndex = "1100";
        pop.innerHTML = `
          <div class="modal-card" style="max-width:500px;width:92vw;padding:20px 22px;">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
              <span style="width:38px;height:38px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;flex-shrink:0;${hasWarn ? "background:rgba(245,158,11,0.16);color:#d97706;" : "background:rgba(34,197,94,0.16);color:#16a34a;"}">${hasWarn ? "!" : "&#10003;"}</span>
              <div>
                <h3 style="margin:0;font-size:16px;">${esc(hasWarn ? `${title} (With Warnings)` : title)}</h3>
                <div style="font-size:12px;color:var(--text-muted);">${esc(subtitle)}</div>
              </div>
            </div>
            <div style="padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);font-size:13px;line-height:1.6;margin-bottom:14px;">
              <div><b>Users Deleted (App DB):</b> ${delDb} user(s)</div>
              <div><b>Deleted from Microsoft 365:</b> ${delO365} user(s)</div>
              <div><b>PowerMTA Test VMTAs Removed:</b> ${remVmtas} VMTA(s)</div>
              ${acctChipsHtml}
              ${warnHtml}
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-ghost" id="om-del-done-stay">OK (Stay Here)</button>
              <button type="button" class="btn btn-primary" id="om-del-done-close">Close User Manager</button>
            </div>
          </div>
        `;
        document.body.appendChild(pop);
        const onKey = (ev) => {
          if (ev.key === "Escape") { pop.remove(); document.removeEventListener("keydown", onKey); }
        };
        document.addEventListener("keydown", onKey);
        const dismiss = () => { pop.remove(); document.removeEventListener("keydown", onKey); };
        pop.querySelector("#om-del-done-stay").onclick = dismiss;
        pop.querySelector("#om-del-done-close").onclick = () => { dismiss(); closeModal(); };
        pop.onclick = (ev) => { if (ev.target === pop) dismiss(); };
      };

      wrap.querySelector("#om-delete-selected").onclick = async () => {
        const uids = Array.from(modalDeleteUids);
        if (!uids.length) return toast("Select at least one user to delete.", "err");
        const selectedRows = modalDelUsers.filter((u) => modalDeleteUids.has(Number(u.id)));
        const affectedAids = Array.from(new Set(selectedRows.map((u) => Number(u.account_id)).filter(Boolean)));
        const acctCountsMap = new Map();
        selectedRows.forEach((u) => {
          const aid = Number(u.account_id || 0);
          acctCountsMap.set(aid, (acctCountsMap.get(aid) || 0) + 1);
        });
        const acctCounts = Array.from(acctCountsMap.entries()).map(([aid, cnt]) => ({
          aid,
          name: getOfficeAcctName(aid),
          count: cnt,
        }));
        if (!confirm(`Delete ${uids.length} selected Office user(s) across ${affectedAids.length} account(s) from Microsoft 365, PowerMTA, and this app?`)) return;
        const btn = wrap.querySelector("#om-delete-selected");
        btn.disabled = true;
        btn.dataset.busy = "1";
        btn.textContent = `Deleting ${uids.length} across ${affectedAids.length} account(s)...`;
        try {
          const res = await API.post("/api/office/warmup/users/delete", {
            user_ids: uids,
            delete_from_office: true,
          });
          toast(`Deleted ${res.deleted_db || 0} user(s) across ${affectedAids.length} account(s) (${res.deleted_office || 0} from Office 365 + PMTA cleaned).`);
          affectedAids.forEach((aid) => { delete officeSkusByAccount[aid]; });
          modalDeleteUids.clear();
          await loadAllOfficeData({ preserveSelection: true });
          await Promise.all([
            loadModalDeleteData(false, false),
            loadModalCreateData(false, false),
          ]);
          showDeleteDonePopup({
            title: "Users Deleted Successfully",
            subtitle: `${affectedAids.length} Office account${affectedAids.length === 1 ? "" : "s"} · ${uids.length} selected user(s) processed`,
            res,
            acctCounts,
          });
        } catch (err) {
          toast(err.message, "err");
        } finally {
          btn.disabled = false;
          delete btn.dataset.busy;
          renderModalDeleteUsers();
        }
      };

      wrap.querySelector("#om-cleanup-all").onclick = async () => {
        const targetAids = Array.from(modalDelAcctIds);
        if (!targetAids.length) return toast("Select at least one Office account to clean up.", "err");
        const acctCounts = targetAids.map((aid) => ({
          aid,
          name: getOfficeAcctName(aid),
          count: null,
        }));
        if (!confirm(`Remove ALL isolated pmtatest-o365-*.conf test VMTAs AND delete all test users created by this app across ${targetAids.length} account(s) (${getDelAcctsLabel()})? (Your main app VMTAs are never touched.)`)) return;
        const btn = wrap.querySelector("#om-cleanup-all");
        btn.disabled = true;
        btn.dataset.busy = "1";
        btn.textContent = targetAids.length > 1 ? `Cleaning ${targetAids.length} Accounts...` : "Cleaning VMTAs & Users...";
        try {
          const res = await API.post("/api/office/cleanup-vmtas", {
            account_ids: targetAids,
            delete_users: true,
          });
          toast(`Cleaned up PMTA VMTAs & deleted ${res.deleted_db || 0} user(s) across ${targetAids.length} account(s) (${res.deleted_office || 0} from Office 365).`);
          targetAids.forEach((aid) => { delete officeSkusByAccount[aid]; });
          modalDeleteUids.clear();
          await loadAllOfficeData({ preserveSelection: true });
          await Promise.all([
            loadModalDeleteData(false, false),
            loadModalCreateData(false, false),
          ]);
          showDeleteDonePopup({
            title: "Users & Test VMTAs Deleted",
            subtitle: `Clean up finished across ${targetAids.length} Office account${targetAids.length === 1 ? "" : "s"}`,
            res,
            acctCounts,
          });
        } catch (err) {
          toast(err.message, "err");
        } finally {
          btn.disabled = false;
          delete btn.dataset.busy;
          updateDeleteButtons();
        }
      };

      await Promise.all([
        loadModalCreateData(true, false),
        loadModalDeleteData(true, false),
      ]);
    };

    document.getElementById("pt-o365-open-create").onclick = () => openOfficeUserManagerModal("create");
    document.getElementById("pt-o365-open-delete").onclick = () => openOfficeUserManagerModal("delete");

    // --- Inline Results Table Loader (with V2 Account Scorecards & Account Column) ---
    let lastLoadedRun = null;
    let lastLoadedItems = [];
    let activeResultAccountFilter = "all";

    const resolveItemAcct = (it) => {
      let aid = it.office_account_id ? Number(it.office_account_id) : 0;
      let aname = String(it.office_account_name || "").trim();
      if (!aid || !aname) {
        const dom = String(it.sending_domain || (it.smtp_user && it.smtp_user.includes("@") ? it.smtp_user.split("@")[1] : "") || "").trim().toLowerCase();
        const mapped = dom ? domainToAccountMap.get(dom) : null;
        if (mapped) {
          if (!aid && mapped.account_id) aid = Number(mapped.account_id);
          if (!aname && mapped.account_name) aname = mapped.account_name;
        }
      }
      if (aid && !aname) aname = getOfficeAcctName(aid);
      const key = aid ? String(aid) : (aname ? `name:${aname}` : "");
      return { aid, aname, key };
    };

    const renderActiveRunResults = (r, items, syncPush = false) => {
      if (!r) return;
      const pct = r.total_items ? Math.round((r.completed_items / r.total_items) * 100) : 0;

      document.getElementById("pt-run-badge").innerHTML = statusBadge(r.status);
      document.getElementById("pt-run-controls").innerHTML = `
        ${r.status === "running" || r.status === "queued" ? `<button class="btn btn-warning btn-sm" onclick="PagesCore.controlRun(${r.id},'pause')">Pause</button>` : ""}
        ${r.status === "paused" ? `<button class="btn btn-success btn-sm" onclick="PagesCore.controlRun(${r.id},'resume')">Resume</button>` : ""}
        ${["queued", "running", "paused"].includes(r.status) ? `<button class="btn btn-danger btn-sm" onclick="PagesCore.controlRun(${r.id},'cancel')">Cancel</button>` : ""}
        <button class="btn btn-ghost btn-sm" onclick="PagesCore.verifyRun(${r.id})">Refresh DSN/IMAP</button>
      `;

      // Per-Account Inbox Rate Scorecards (for Office 365 single or multi-account runs)
      const acctStatsMap = new Map();
      items.forEach((it) => {
        const { aid, aname, key } = resolveItemAcct(it);
        if (!key || !aname) return;
        if (!acctStatsMap.has(key)) {
          acctStatsMap.set(key, { key, aid, name: aname, color: getOfficeAcctColor(aid), total: 0, inbox: 0, spam: 0, verified: 0 });
        }
        const rec = acctStatsMap.get(key);
        rec.total += 1;
        if (it.mailbox_verified) rec.verified += 1;
        if (it.status === "delivered_inbox") rec.inbox += 1;
        else if (it.status === "delivered_spam") rec.spam += 1;
      });
      const acctStatsList = Array.from(acctStatsMap.values()).sort((a, b) => {
        const ra = a.total ? a.inbox / a.total : 0;
        const rb = b.total ? b.inbox / b.total : 0;
        if (rb !== ra) return rb - ra;
        return a.name.localeCompare(b.name);
      });
      const hasOfficeAccounts = acctStatsList.length > 0;
      if (activeResultAccountFilter !== "all" && !acctStatsMap.has(activeResultAccountFilter)) {
        activeResultAccountFilter = "all";
      }
      const activeAcctObj = activeResultAccountFilter !== "all" ? acctStatsMap.get(activeResultAccountFilter) : null;
      const scopedItems = activeAcctObj
        ? items.filter((it) => resolveItemAcct(it).key === activeResultAccountFilter)
        : items;

      const mkScoreCardHtml = (key, titleHtml, inboxCnt, spamCnt, totalCnt, active, clickable = true) => {
        const rate = totalCnt ? Math.round((inboxCnt / totalCnt) * 100) : 0;
        const barColor = rate >= 70 ? "var(--success)" : (rate >= 40 ? "var(--warning)" : (totalCnt ? "var(--danger)" : "var(--text-muted)"));
        return `
          <button type="button" class="o365-score-card ${active ? "active" : ""} ${clickable ? "pt-o365-score-card" : ""}" data-acct-key="${esc(key)}" ${clickable ? "" : "style=\"cursor:default;\""}>
            <div class="o365-score-top">
              <span class="o365-score-name">${titleHtml}</span>
              <span class="o365-score-pct" style="color:${barColor};">${rate}%</span>
            </div>
            <div class="o365-score-bar"><div class="o365-score-fill" style="width:${rate}%;background:${barColor};"></div></div>
            <div class="o365-score-foot">
              <span><b style="color:var(--success);">${inboxCnt}</b>/${totalCnt} Inbox</span>
              <span>${spamCnt ? `<b style="color:var(--danger);">${spamCnt}</b> Spam` : "0 Spam"}</span>
            </div>
          </button>
        `;
      };

      let accountScorecardsHtml = "";
      if (acctStatsList.length >= 2) {
        const totAll = items.length;
        const inbAll = items.filter((x) => x.status === "delivered_inbox").length;
        const spmAll = items.filter((x) => x.status === "delivered_spam").length;
        accountScorecardsHtml = `
          <div class="o365-score-grid">
            ${mkScoreCardHtml("all", `All Accounts (${acctStatsList.length})`, inbAll, spmAll, totAll, activeResultAccountFilter === "all", true)}
            ${acctStatsList.map((a) =>
              mkScoreCardHtml(
                a.key,
                `<span class="o365-dot" style="background:${a.color};"></span>${esc(a.name)}`,
                a.inbox,
                a.spam,
                a.total,
                activeResultAccountFilter === a.key,
                true
              )
            ).join("")}
          </div>
        `;
      } else if (acctStatsList.length === 1) {
        const a = acctStatsList[0];
        accountScorecardsHtml = `
          <div class="o365-score-grid" style="grid-template-columns:minmax(220px, 280px);">
            ${mkScoreCardHtml(
              a.key,
              `<span class="o365-dot" style="background:${a.color};"></span>${esc(a.name)}`,
              a.inbox,
              a.spam,
              a.total,
              false,
              false
            )}
          </div>
        `;
      }

      const errs = (r.rejected_count || 0) + (r.conn_failed_count || 0) + (r.auth_failed_count || 0) + (r.timeout_count || 0) + (r.dns_failed_count || 0) + (r.error_count || 0);
      const deferredCnt = items.filter((x) => x.status === "deferred").length;
      const skippedUnhealthy = (r.config && Array.isArray(r.config.skipped_unhealthy)) ? r.config.skipped_unhealthy : [];

      // Placement & Auth breakdown across IMAP-verified items (respects clicked Account Scorecard)
      const verifiedItems = scopedItems.filter((x) => x.mailbox_verified);
      const primaryCnt = verifiedItems.filter((x) => x.status === "delivered_inbox" && (!x.mailbox_evidence?.gmail_tab || x.mailbox_evidence.gmail_tab === "Primary")).length;
      const promoCnt = verifiedItems.filter((x) => x.status === "delivered_inbox" && x.mailbox_evidence?.gmail_tab && x.mailbox_evidence.gmail_tab !== "Primary").length;
      const scopedSpamCnt = verifiedItems.filter((x) => x.status === "delivered_spam").length;
      const spfPass = verifiedItems.filter((x) => String(x.mailbox_evidence?.spf || "").toLowerCase() === "pass").length;
      const dkimPass = verifiedItems.filter((x) => String(x.mailbox_evidence?.dkim || "").toLowerCase() === "pass").length;
      const dmarcPass = verifiedItems.filter((x) => String(x.mailbox_evidence?.dmarc || "").toLowerCase() === "pass").length;

      // Header A/B/C comparison breakdown when 2+ distinct header variants exist
      const variantGroups = {};
      scopedItems.forEach((x) => {
        const hv = String(x.header_variant || "").trim();
        if (!hv) return;
        if (!variantGroups[hv]) variantGroups[hv] = { label: hv, total: 0, inbox: 0, promo: 0, spam: 0, bounced: 0, accepted: 0 };
        const g = variantGroups[hv];
        g.total++;
        if (x.status === "delivered_inbox") {
          g.inbox++;
          if (x.mailbox_evidence?.gmail_tab && x.mailbox_evidence.gmail_tab !== "Primary") g.promo++;
        } else if (x.status === "delivered_spam") g.spam++;
        else if (x.status === "smtp_accepted") g.accepted++;
        else if (["bounced", "smtp_rejected", "auth_failed", "dns_failure", "connection_failed", "timeout", "unknown_error"].includes(x.status)) g.bounced++;
      });
      const variantList = Object.values(variantGroups);
      const hasAb = variantList.length >= 2;
      if (hasAb) {
        variantList.sort((a, b) => (b.inbox / Math.max(1, b.total)) - (a.inbox / Math.max(1, a.total)) || a.spam - b.spam);
      }

      const placementStrip = verifiedItems.length ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;padding:7px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);font-size:12px;">
          <b>IMAP Placement (${verifiedItems.length} verified${activeAcctObj ? ` · ${esc(activeAcctObj.name)}` : ""}):</b>
          <span class="badge badge-green">Primary Inbox: ${primaryCnt}</span>
          ${promoCnt ? `<span class="badge badge-amber">Promotions/Tab: ${promoCnt}</span>` : ""}
          <span class="badge ${scopedSpamCnt ? "badge-red" : "badge-gray"}">Spam: ${scopedSpamCnt}</span>
          <span style="color:var(--text-muted);">|</span>
          <span class="badge ${spfPass === verifiedItems.length ? "badge-green" : "badge-amber"}">SPF Pass: ${spfPass}/${verifiedItems.length}</span>
          <span class="badge ${dkimPass === verifiedItems.length ? "badge-green" : "badge-amber"}">DKIM Pass: ${dkimPass}/${verifiedItems.length}</span>
          <span class="badge ${dmarcPass === verifiedItems.length ? "badge-green" : "badge-amber"}">DMARC Pass: ${dmarcPass}/${verifiedItems.length}</span>
        </div>
      ` : "";

      const abMatrixHtml = hasAb ? `
        <div style="margin-top:10px;border:1px solid var(--accent);border-radius:9px;padding:10px 12px;background:rgba(59,130,246,0.05);">
          <div style="font-size:12.5px;font-weight:700;margin-bottom:6px;">Header A/B Split Comparison</div>
          <div class="table-wrap"><table>
            <thead><tr><th>Header Variant</th><th>Sent</th><th>Inbox</th><th>Promo Tab</th><th>Spam</th><th>SMTP Acc</th><th>Bounced/Err</th><th>Inbox Rate</th></tr></thead>
            <tbody>
              ${variantList.map((g, idx) => {
                const rate = g.total ? ((g.inbox / g.total) * 100).toFixed(1) : "0.0";
                const winner = idx === 0 && g.inbox > 0 ? ` <span class="badge badge-green" style="font-size:10px;">Top Inbox</span>` : "";
                return `<tr>
                  <td><b>${esc(g.label)}</b>${winner}</td>
                  <td>${g.total}</td>
                  <td style="color:var(--success);font-weight:700;">${g.inbox}</td>
                  <td style="color:var(--warning);">${g.promo}</td>
                  <td style="color:var(--danger);font-weight:700;">${g.spam}</td>
                  <td style="color:var(--info);">${g.accepted}</td>
                  <td style="color:var(--danger);">${g.bounced}</td>
                  <td><b>${rate}%</b></td>
                </tr>`;
              }).join("")}
            </tbody>
          </table></div>
        </div>
      ` : "";

      const skippedBanner = skippedUnhealthy.length ? `
        <div class="alert alert-info" style="margin-top:8px;margin-bottom:0;font-size:12px;">
          <b>Pre-Send Health Guard skipped ${skippedUnhealthy.length} unhealthy target(s):</b>
          ${skippedUnhealthy.slice(0, 4).map((x) => `${esc(x.sending_ip || x.vmta_name)} (${esc(x.reason)})`).join(" · ")}${skippedUnhealthy.length > 4 ? ` + ${skippedUnhealthy.length - 4} more` : ""}
        </div>
      ` : "";

      const runScopeType = String(r.scope_type || "").toLowerCase();
      const isOfficeRun = runScopeType === "office" || runScopeType === "office_graph";
      const isPmtaRun = !isOfficeRun;
      const runScopeFilter = (r.scope_filter && typeof r.scope_filter === "object") ? r.scope_filter : {};
      const runVmtaTypes = Array.isArray(runScopeFilter.vmta_types)
        ? runScopeFilter.vmta_types.map((x) => String(x || "").toLowerCase()).filter(Boolean)
        : [];
      const isPmtaRouteRun = isPmtaRun && (
        runScopeType === "route"
        || (runVmtaTypes.length === 1 && runVmtaTypes[0] === "route")
      );
      const isPmtaDefaultRun = isPmtaRun && !isPmtaRouteRun;
      const unitSing = isPmtaDefaultRun ? "IP" : (isPmtaRouteRun ? "route" : "domain");
      const unitPlur = isPmtaDefaultRun ? "IPs" : (isPmtaRouteRun ? "routes" : "domains");
      const unitCapPlur = isPmtaDefaultRun ? "Servers / IPs" : (isPmtaRouteRun ? "Routes" : "Domains");

      // Helper to build placement list:
      // - Office runs group by sending domain (carrying account_id & account_name)
      // - PowerMTA runs preserve server_id / vmta_id / sending_ip so default servers & IPs work cleanly even without a domain or with multiple IPs per domain
      const buildDomPlacementList = (srcItems) => {
        const entryMap = {};
        srcItems.filter((x) => x.mailbox_verified).forEach((x) => {
          const rawDom = String(x.sending_domain || (x.smtp_user && x.smtp_user.includes("@") ? x.smtp_user.split("@")[1] : "") || "").trim().toLowerCase();
          const cleanDom = (rawDom && rawDom !== "pmta-test.local") ? rawDom : "";
          const vid = Number(x.vmta_id || 0);
          const sid = Number(x.server_id || 0);
          const sname = String(x.server_name || "").trim();
          const vname = String(x.vmta_name || "").trim();
          const sip = String(x.sending_ip || "").trim();

          let mapKey = "";
          if (isOfficeRun) {
            if (!cleanDom) return;
            mapKey = cleanDom;
          } else if (vid > 0) {
            mapKey = `v:${vid}`;
          } else if (isPmtaDefaultRun) {
            if (!sip && !cleanDom && !vname) return;
            mapKey = `ip:${sid}|${sip || cleanDom || vname}`;
          } else {
            if (!cleanDom && !vname && !sip) return;
            mapKey = `rt:${sid}|${cleanDom || vname || sip}`;
          }

          const acctInfo = resolveItemAcct(x);
          if (!entryMap[mapKey]) {
            const copyVal = isPmtaDefaultRun
              ? (sip || cleanDom || vname || sname)
              : (cleanDom || sip || vname || sname);
            const sortKey = isPmtaDefaultRun
              ? `${sname.toLowerCase()}|${sip}|${cleanDom}`
              : `${cleanDom || sip}|${sname.toLowerCase()}`;
            entryMap[mapKey] = {
              key: mapKey,
              domain: cleanDom || sip || vname,
              clean_domain: cleanDom,
              copy_val: copyVal,
              sort_key: sortKey,
              vmta_id: vid || null,
              vmta_ids: vid ? [vid] : [],
              vmta_name: vname,
              server_id: sid || null,
              server_name: sname,
              sending_ip: sip,
              account_id: acctInfo.aid || null,
              account_name: acctInfo.aname || "",
              inbox: 0,
              spam: 0,
              scls: [],
              scores: [],
              vades: [],
            };
          }
          const d = entryMap[mapKey];
          if (vid && !d.vmta_ids.includes(vid)) d.vmta_ids.push(vid);
          if (!d.vmta_id && vid) d.vmta_id = vid;
          if (!d.server_id && sid) d.server_id = sid;
          if (!d.server_name && sname) d.server_name = sname;
          if (!d.sending_ip && sip) d.sending_ip = sip;
          if (!d.clean_domain && cleanDom) d.clean_domain = cleanDom;
          if (!d.account_id && acctInfo.aid) d.account_id = acctInfo.aid;
          if (!d.account_name && acctInfo.aname) d.account_name = acctInfo.aname;
          if (x.status === "delivered_inbox") d.inbox++;
          else if (x.status === "delivered_spam") d.spam++;
          const ev = x.mailbox_evidence || {};
          if (ev.scl !== null && ev.scl !== undefined && ev.scl !== "" && !Number.isNaN(Number(ev.scl))) {
            d.scls.push(Number(ev.scl));
          }
          if (ev.spam_score) d.scores.push(String(ev.spam_score));
          const vade = extractVadeSignals(ev);
          if (vade) d.vades.push(vade);
        });
        return Object.values(entryMap).sort((a, b) => (a.sort_key || a.domain).localeCompare(b.sort_key || b.domain));
      };

      const allRunDomList = buildDomPlacementList(items);
      const allRunInboxedDomList = allRunDomList.filter((d) => d.inbox > 0);
      const allDomList = activeAcctObj ? buildDomPlacementList(scopedItems) : allRunDomList;
      const inboxedDomList = allDomList.filter((d) => d.inbox > 0);
      const spamOnlyDomList = allDomList.filter((d) => d.inbox === 0 && d.spam > 0);
      const hasAnyVade = allDomList.some((d) => (d.vades || []).length > 0);

        const groupByScl = (list) => {
          const map = {};
          list.forEach((d) => {
            const uniq = Array.from(new Set(d.scls)).sort((a, b) => a - b);
            const keys = uniq.length ? uniq.map((s) => String(s)) : ["none"];
            keys.forEach((k) => {
              if (!map[k]) map[k] = [];
              map[k].push(d);
            });
          });
          return Object.entries(map)
            .sort((a, b) => {
              if (a[0] === "none") return 1;
              if (b[0] === "none") return -1;
              return Number(a[0]) - Number(b[0]);
            })
            .map(([key, itemsList]) => ({
              key,
              label: key === "none" ? "No SCL" : `SCL ${key}`,
              items: itemsList.sort((x, y) => (x.sort_key || x.domain).localeCompare(y.sort_key || y.domain)),
            }));
        };

        const groupByVade = (list) => {
          const map = {};
          list.forEach((d) => {
            const uniqMap = new Map();
            (d.vades || []).forEach((v) => {
              if (!uniqMap.has(v.groupKey)) uniqMap.set(v.groupKey, v);
            });
            if (!uniqMap.size) return;
            uniqMap.forEach((v, k) => {
              if (!map[k]) map[k] = { key: k, label: v.groupLabel, level: v.level, score: v.score, items: [] };
              map[k].items.push(d);
            });
          });
          const lvlRank = { clean: 0, warn: 1, spam: 2, threat: 3 };
          return Object.values(map)
            .sort((a, b) => {
              const dr = (lvlRank[a.level] ?? 9) - (lvlRank[b.level] ?? 9);
              if (dr !== 0) return dr;
              const sa = a.score !== null ? a.score : 9999;
              const sb = b.score !== null ? b.score : 9999;
              if (sa !== sb) return sa - sb;
              return a.label.localeCompare(b.label);
            })
            .map((g) => ({
              ...g,
              items: g.items.sort((x, y) => (x.sort_key || x.domain).localeCompare(y.sort_key || y.domain)),
            }));
        };

        const inboxSclGroups = groupByScl(inboxedDomList);
        const spamSclGroups = groupByScl(spamOnlyDomList);
        const allSclGroups = groupByScl(allDomList);
        const allVadeGroups = hasAnyVade ? groupByVade(allDomList) : [];

        const sclColorCls = (key, fallbackCls) => {
          if (key === "none") return fallbackCls;
          const n = Number(key);
          if (n <= 1) return fallbackCls === "scl-pill-red" ? "scl-pill-red" : (fallbackCls === "scl-pill-blue" ? "scl-pill-blue" : "scl-pill-green");
          if (n <= 5) return "scl-pill-amber";
          return "scl-pill-red";
        };
        const vadeColorCls = (level) => {
          if (level === "clean") return "scl-pill-green";
          if (level === "warn") return "scl-pill-amber";
          return "scl-pill-red";
        };

        // Store modal payloads by key so clicking any pill opens the copyable popup cleanly
        const domainGroupPayloads = {};
        const regGroup = (id, title, subtitle, list) => {
          domainGroupPayloads[id] = { title, subtitle, list };
          return id;
        };
        const mkPill = (id, label, count, cls) => `
          <button type="button" class="scl-pill ${cls} pt-scl-group-btn" data-gid="${esc(id)}" title="Click to view & copy ${count} ${esc(count === 1 ? unitSing : unitPlur)}">
            <span>${esc(label)}</span>
            <span class="scl-pill-cnt">${count} ${esc(count === 1 ? unitSing : unitPlur)}</span>
          </button>
        `;

        const inboxPillsHtml = inboxedDomList.length
          ? [
              mkPill(
                regGroup("inbox_all", `Inbox ${unitCapPlur} (${inboxedDomList.length})`, `All ${unitPlur} that landed in Inbox`, inboxedDomList),
                "All Inbox",
                inboxedDomList.length,
                "scl-pill-green"
              ),
              ...inboxSclGroups.map((g) =>
                mkPill(
                  regGroup(`inbox_scl_${g.key}`, `Inbox · ${g.label} (${g.items.length})`, `${unitCapPlur} landing in Inbox with ${g.label}`, g.items),
                  g.label,
                  g.items.length,
                  sclColorCls(g.key, "scl-pill-green")
                )
              ),
            ].join("")
          : "";

        const spamPillsHtml = spamOnlyDomList.length
          ? [
              mkPill(
                regGroup("spam_all", `Spam ${unitCapPlur} (${spamOnlyDomList.length})`, `All ${unitPlur} that landed in Spam / Junk`, spamOnlyDomList),
                "All Spam",
                spamOnlyDomList.length,
                "scl-pill-red"
              ),
              ...spamSclGroups.map((g) =>
                mkPill(
                  regGroup(`spam_scl_${g.key}`, `Spam · ${g.label} (${g.items.length})`, `${unitCapPlur} landing in Spam with ${g.label}`, g.items),
                  g.label,
                  g.items.length,
                  sclColorCls(g.key, "scl-pill-red")
                )
              ),
            ].join("")
          : "";

        const allSclPillsHtml = allSclGroups.length
          ? allSclGroups.map((g) =>
              mkPill(
                regGroup(`all_scl_${g.key}`, `${g.label} — All ${unitCapPlur} (${g.items.length})`, `Combined Inbox & Spam ${unitPlur} with ${g.label}`, g.items),
                g.label,
                g.items.length,
                sclColorCls(g.key, "scl-pill-blue")
              )
            ).join("")
          : "";

        const allVadePillsHtml = allVadeGroups.length
          ? allVadeGroups.map((g, idx) =>
              mkPill(
                regGroup(`all_vade_${idx}`, `${g.label} — ${unitCapPlur} (${g.items.length})`, `${unitCapPlur} classified by Vade Secure as ${g.label}`, g.items),
                g.label,
                g.items.length,
                vadeColorCls(g.level)
              )
            ).join("")
          : "";

        const cardTitlePrefix = isPmtaDefaultRun ? "Server / IP Placement" : (isPmtaRouteRun ? "Route Placement" : "Domain Placement");
        const copyBtnLabel = isPmtaDefaultRun ? "Copy Inboxed IPs" : "Copy Inboxed Domains";
        const useNextBtnLabel = isPmtaDefaultRun
          ? "Use Inboxed Servers / IPs for Next Test"
          : (isPmtaRouteRun ? "Use Inboxed Routes for Next Test" : "Use Inboxed Domains for Next Test");
        const pushMainBtnLabel = isPmtaRun ? "Send Inboxed to Main App &#8599;" : "Push to Main App &#8595;";

        // Smart per-account inboxed domain picker (ranks cleanest pure-inbox, best Vade, lowest SCL first)
        const _acctKeyOf = (d) => {
          if (d.account_id) return "aid:" + String(d.account_id);
          if (d.account_name) return "anm:" + String(d.account_name).trim().toLowerCase();
          if (d.server_name) return "srv:" + String(d.server_name).trim().toLowerCase();
          return "other";
        };
        const _acctLabelOf = (d) => d.account_name || (d.account_id ? ("Account #" + d.account_id) : (d.server_name || "Account"));
        const _vadeRankOf = (d) => {
          const vs = d.vades || [];
          if (!vs.length) return 1;
          const rMap = { clean: 0, warn: 2, spam: 3, threat: 4 };
          return Math.min(...vs.map((v) => rMap[v.level] ?? 1));
        };
        const _avgSclOf = (d) => {
          const s = d.scls || [];
          if (!s.length) return 50;
          return s.reduce((a, b) => a + b, 0) / s.length;
        };
        const _rankInboxed = (a, b) => {
          const pureA = a.spam === 0 ? 0 : 1;
          const pureB = b.spam === 0 ? 0 : 1;
          if (pureA !== pureB) return pureA - pureB;
          if ((b.inbox || 0) !== (a.inbox || 0)) return (b.inbox || 0) - (a.inbox || 0);
          const vr = _vadeRankOf(a) - _vadeRankOf(b);
          if (vr !== 0) return vr;
          const sr = _avgSclOf(a) - _avgSclOf(b);
          if (sr !== 0) return sr;
          return (a.domain || "").localeCompare(b.domain || "");
        };
        const pickPerAccount = (list, perAcct) => {
          const n = Math.max(1, Number(perAcct) || 1);
          const groups = new Map();
          (list || []).forEach((d) => {
            const k = _acctKeyOf(d);
            if (!groups.has(k)) groups.set(k, { label: _acctLabelOf(d), items: [] });
            groups.get(k).items.push(d);
          });
          const picked = [];
          const seen = new Set();
          const summary = [];
          groups.forEach((g) => {
            const sorted = g.items.slice().sort(_rankInboxed);
            let taken = 0;
            for (const item of sorted) {
              if (taken >= n) break;
              const dedupKey = isPmtaDefaultRun ? (item.copy_val || item.sending_ip || item.domain) : (item.domain || item.key);
              if (seen.has(dedupKey)) continue;
              seen.add(dedupKey);
              picked.push(item);
              taken += 1;
            }
            if (taken > 0) summary.push(`${g.label}: ${taken}`);
          });
          return { picked, accountCount: groups.size, summary };
        };

        const inboxedAcctCount = new Set(inboxedDomList.map(_acctKeyOf)).size;
        const showPerAcctPicker = !isPmtaDefaultRun && inboxedDomList.length >= 2 && inboxedAcctCount >= 2;
        const p1Preview = showPerAcctPicker ? pickPerAccount(inboxedDomList, 1) : null;
        const p2Preview = showPerAcctPicker ? pickPerAccount(inboxedDomList, 2) : null;
        const p3Preview = showPerAcctPicker ? pickPerAccount(inboxedDomList, 3) : null;
        const p5Preview = showPerAcctPicker ? pickPerAccount(inboxedDomList, 5) : null;

        const perAcctButtonsHtml = showPerAcctPicker ? `
          <div style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border:1px solid var(--border);border-radius:8px;background:var(--surface, var(--card));" title="Pick top N cleanest inboxed domains per account (${inboxedAcctCount} accounts)">
            <span style="font-size:11px;font-weight:700;color:var(--text-muted);padding-right:2px;">Per Acct:</span>
            <button type="button" class="btn btn-primary btn-sm pt-use-per-acct" data-per-acct="1" style="padding:3px 8px;font-size:11.5px;" title="Select 1 cleanest inboxed domain from each account (${esc(p1Preview.summary.join(', '))})">1/acct (${p1Preview.picked.length})</button>
            <button type="button" class="btn btn-primary btn-sm pt-use-per-acct" data-per-acct="2" style="padding:3px 8px;font-size:11.5px;" title="Select 2 cleanest inboxed domains from each account (${esc(p2Preview.summary.join(', '))})">2/acct (${p2Preview.picked.length})</button>
            <select id="pt-per-acct-more" style="height:26px;padding:0 6px;font-size:11.5px;border-radius:6px;border:1px solid var(--border);background:var(--bg);color:var(--text);cursor:pointer;" title="Choose custom number of inboxed domains per account">
              <option value="">N/acct ▾</option>
              <option value="3">3/acct (${p3Preview.picked.length})</option>
              <option value="5">5/acct (${p5Preview.picked.length})</option>
              <option value="custom">Custom N/acct…</option>
            </select>
          </div>
        ` : "";

        const inboxedDomainsCard = (inboxedDomList.length || spamOnlyDomList.length) ? `
          <div style="margin-top:8px;padding:12px 14px;border:1px solid var(--border);border-radius:10px;background:var(--bg-subtle);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
              <div>
                <b style="font-size:13px;">${cardTitlePrefix} &amp; ${hasAnyVade ? "SCL / VadeSecure" : "SCL"} Summary</b>
                <span style="font-size:12px;color:var(--text-muted);margin-left:6px;">${inboxedDomList.length} Inboxed · ${spamOnlyDomList.length} Spam — click any pill to view &amp; copy ${esc(unitPlur)}</span>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="ai-trigger-btn ai-trigger-btn--inline" id="pt-ai-diagnose-run" title="Ask OmniRoute AI Agent to diagnose this test run">&#10024; AI Diagnose Run</button>
                ${inboxedDomList.length ? `
                  <button type="button" class="btn btn-ghost btn-sm" id="pt-copy-inboxed-doms">${copyBtnLabel}</button>
                  ${perAcctButtonsHtml}
                  <button type="button" class="btn btn-primary btn-sm" id="pt-use-inboxed-doms">${useNextBtnLabel}</button>
                  <button type="button" class="btn btn-success btn-sm" id="pt-jump-push-main">${pushMainBtnLabel}</button>
                ` : ""}
              </div>
            </div>
            ${inboxedDomList.length ? `
              <div class="scl-summary-row">
                <span class="scl-row-label" style="color:var(--success);">Inbox</span>
                ${inboxPillsHtml}
              </div>` : ""}
            ${spamOnlyDomList.length ? `
              <div class="scl-summary-row">
                <span class="scl-row-label" style="color:var(--danger);">Spam</span>
                ${spamPillsHtml}
              </div>` : ""}
            ${allVadeGroups.length ? `
              <div class="scl-summary-row">
                <span class="scl-row-label" style="color:var(--accent, #8b5cf6);">By Vade</span>
                ${allVadePillsHtml}
              </div>` : ""}
            ${allSclGroups.length ? `
              <div class="scl-summary-row">
                <span class="scl-row-label" style="color:var(--info);">All by SCL</span>
                ${allSclPillsHtml}
              </div>` : ""}
          </div>
        ` : "";

        const openDomainGroupModal = (group) => {
          if (!group) return;
          document.getElementById("pt-domain-group-modal")?.remove();
          const extractCopyLine = (d) => (isPmtaDefaultRun ? (d.copy_val || d.sending_ip || d.domain) : d.domain);
          const allCopyLines = Array.from(new Set(group.list.map(extractCopyLine).filter(Boolean)));
          const filterPh = isPmtaDefaultRun
            ? "Filter server, IP, or domain..."
            : (isPmtaRouteRun ? "Filter route domain or server..." : "Filter domains...");
          const listLabel = isPmtaDefaultRun
            ? "Copyable IP List (one per line)"
            : "Copyable Domain List (one per line)";
          const useBtnTxt = isPmtaDefaultRun
            ? "Use Servers / IPs for Next Test"
            : (isPmtaRouteRun ? "Use Routes for Next Test" : "Use for Next Test");
          const wrap = document.createElement("div");
          wrap.id = "pt-domain-group-modal";
          wrap.className = "modal-backdrop";
          wrap.innerHTML = `
            <div class="modal-card" role="dialog" aria-modal="true">
              <div class="modal-head">
                <div>
                  <div style="font-size:15.5px;font-weight:700;">${esc(group.title)}</div>
                  <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${esc(group.subtitle || "")}</div>
                </div>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-dm-close">Close</button>
              </div>
              <div class="modal-body">
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
                  <input type="text" id="pt-dm-filter" placeholder="${esc(filterPh)}" style="flex:1;min-width:170px;">
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-primary btn-sm" id="pt-dm-copy">Copy All (${allCopyLines.length})</button>
                    <button type="button" class="btn btn-success btn-sm" id="pt-dm-use">${esc(useBtnTxt)}</button>
                  </div>
                </div>
                <div>
                  <label style="display:block;font-size:11.5px;font-weight:600;color:var(--text-muted);margin-bottom:5px;">${esc(listLabel)}</label>
                  <textarea id="pt-dm-textarea" class="mono" rows="10" readonly style="min-height:200px;line-height:1.5;">${esc(allCopyLines.join("\n"))}</textarea>
                </div>
                <div class="scroll-box" id="pt-dm-list" style="max-height:180px;"></div>
              </div>
            </div>
          `;
          document.body.appendChild(wrap);

          const closeModal = () => {
            wrap.remove();
            document.removeEventListener("keydown", onEsc);
          };
          const onEsc = (ev) => { if (ev.key === "Escape") closeModal(); };
          document.addEventListener("keydown", onEsc);
          wrap.addEventListener("click", (ev) => { if (ev.target === wrap) closeModal(); });
          wrap.querySelector("#pt-dm-close").onclick = closeModal;

          let lastMatchedItems = group.list.slice();
          const renderFiltered = () => {
            const q = (wrap.querySelector("#pt-dm-filter").value || "").trim().toLowerCase();
            const matched = group.list.filter((d) => {
              if (!q) return true;
              const hay = `${d.domain || ""} ${d.clean_domain || ""} ${d.sending_ip || ""} ${d.server_name || ""} ${d.vmta_name || ""}`.toLowerCase();
              return hay.includes(q);
            });
            lastMatchedItems = matched;
            const copyLines = Array.from(new Set(matched.map(extractCopyLine).filter(Boolean)));
            wrap.querySelector("#pt-dm-textarea").value = copyLines.join("\n");
            wrap.querySelector("#pt-dm-copy").textContent = `Copy ${q ? "Filtered" : "All"} (${copyLines.length})`;
            wrap.querySelector("#pt-dm-list").innerHTML = matched.length ? matched.map((d) => {
              const scls = Array.from(new Set(d.scls)).sort((a, b) => a - b);
              const sclTag = scls.length ? `<span class="badge badge-blue" style="font-size:10.5px;">SCL ${scls.join("/")}</span>` : "";
              const vades = Array.from(new Map((d.vades || []).map((v) => [v.groupKey, v])).values());
              const vadeTags = vades.slice(0, 2).map((v) => {
                const vc = v.level === "clean" ? "badge-green" : (v.level === "warn" ? "badge-amber" : "badge-red");
                return `<span class="badge ${vc}" style="font-size:10.5px;">${esc(v.groupLabel)}</span>`;
              }).join("");
              const plTag = d.inbox > 0
                ? `<span class="badge badge-green" style="font-size:10.5px;">Inbox (${d.inbox})</span>`
                : `<span class="badge badge-red" style="font-size:10.5px;">Spam (${d.spam})</span>`;
              const leftHtml = isPmtaDefaultRun
                ? `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;">
                    ${d.server_name ? `<b>${esc(d.server_name)}</b>` : ""}
                    <span class="mono">${esc(d.sending_ip || d.domain)}</span>
                    ${d.clean_domain && d.clean_domain !== d.sending_ip ? `<span class="mono" style="font-size:11px;color:var(--text-muted);">${esc(d.clean_domain)}</span>` : ""}
                  </span>`
                : (isPmtaRouteRun
                  ? `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;">
                      <span class="mono">${esc(d.domain)}</span>
                      ${d.server_name ? `<span style="font-size:11px;color:var(--text-muted);">· ${esc(d.server_name)}</span>` : ""}
                    </span>`
                  : `<span class="mono" style="font-size:12px;">${esc(d.domain)}</span>`);
              return `
                <div class="select-row" style="cursor:default;">
                  ${leftHtml}
                  <span style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;">${plTag}${sclTag}${vadeTags}</span>
                </div>
              `;
            }).join("") : `<div style="color:var(--text-muted);padding:8px;">No matching ${esc(unitPlur)}.</div>`;
          };

          renderFiltered();
          wrap.querySelector("#pt-dm-filter").oninput = renderFiltered;
          wrap.querySelector("#pt-dm-copy").onclick = () => {
            const txt = wrap.querySelector("#pt-dm-textarea").value;
            const cnt = txt ? txt.split("\n").filter(Boolean).length : 0;
            copyTextToClipboard(txt, `Copied ${cnt} ${cnt === 1 ? unitSing : unitPlur} to clipboard.`);
          };
          wrap.querySelector("#pt-dm-use").onclick = () => {
            const chosenItems = lastMatchedItems.slice();
            const names = wrap.querySelector("#pt-dm-textarea").value.split("\n").map((s) => s.trim()).filter(Boolean);
            closeModal();
            if (isPmtaRun) {
              if (chosenItems.length) {
                window._selectPmtaTargetsForNextTest(chosenItems, {
                  preferScope: isPmtaRouteRun ? "route" : (runVmtaTypes.length > 1 ? "full" : "default_route"),
                });
              }
            } else if (names.length) {
              window._selectOfficeDomainsForNextTest(names);
            }
          };
        };

        document.getElementById("pt-run-summary").innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
            <div class="stat-strip" style="margin-bottom:0;">
              <span class="stat-chip">Progress: <b>${r.completed_items}/${r.total_items}</b> (${pct}%)</span>
              <span class="stat-chip" style="color:var(--success);">Inbox: <b>${r.inbox_count}</b></span>
              <span class="stat-chip" style="color:var(--warning);">Spam: <b>${r.spam_count}</b></span>
              <span class="stat-chip" style="color:var(--info);">SMTP Acc: <b>${r.smtp_accepted_count}</b></span>
              <span class="stat-chip" style="color:var(--warning);">Deferred: <b>${deferredCnt}</b></span>
              <span class="stat-chip" style="color:var(--danger);">Bounced: <b>${r.bounced_count}</b></span>
              <span class="stat-chip" style="color:var(--danger);">Errors: <b>${errs}</b></span>
            </div>
            <div style="color:var(--text-muted);font-size:12px;">${fmtDate(r.created_at)}</div>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
          ${accountScorecardsHtml}
          ${placementStrip}
          ${inboxedDomainsCard}
          ${skippedBanner}
          ${abMatrixHtml}
        `;

        document.querySelectorAll(".pt-o365-score-card").forEach((btn) => {
          btn.onclick = () => {
            activeResultAccountFilter = btn.dataset.acctKey || "all";
            renderActiveRunResults(r, items, false);
          };
        });

        if (inboxedDomList.length) {
          const copyValues = Array.from(new Set(
            inboxedDomList.map((d) => (isPmtaDefaultRun ? (d.copy_val || d.sending_ip || d.domain) : d.domain)).filter(Boolean)
          ));
          document.getElementById("pt-copy-inboxed-doms")?.addEventListener("click", () =>
            copyTextToClipboard(copyValues.join("\n"), `Copied ${copyValues.length} inboxed ${copyValues.length === 1 ? unitSing : unitPlur}.`)
          );
          const applyPerAccountSelection = (nPerAcct) => {
            const res = pickPerAccount(inboxedDomList, nPerAcct);
            if (!res.picked.length) {
              toast("No inboxed domains available to select.", "err");
              return;
            }
            if (isPmtaRun) {
              window._selectPmtaTargetsForNextTest(res.picked, {
                preferScope: isPmtaRouteRun ? "route" : (runVmtaTypes.length > 1 ? "full" : "default_route"),
              });
            } else {
              const doms = Array.from(new Set(res.picked.map((d) => d.domain).filter(Boolean)));
              window._selectOfficeDomainsForNextTest(doms);
            }
            toast(`Selected ${res.picked.length} inboxed ${res.picked.length === 1 ? unitSing : unitPlur} (${nPerAcct}/account · ${res.summary.join(", ")}) for next test!`, "success");
          };
          document.querySelectorAll(".pt-use-per-acct").forEach((btn) => {
            btn.addEventListener("click", () => applyPerAccountSelection(Number(btn.dataset.perAcct) || 1));
          });
          document.getElementById("pt-per-acct-more")?.addEventListener("change", (ev) => {
            const val = ev.target.value;
            ev.target.value = "";
            if (!val) return;
            if (val === "custom") {
              const raw = prompt(`How many inboxed ${unitPlur} per account do you want to select? (${inboxedAcctCount} accounts available)`, "2");
              const num = parseInt(String(raw || "").trim(), 10);
              if (num > 0) applyPerAccountSelection(num);
              return;
            }
            const num = parseInt(val, 10);
            if (num > 0) applyPerAccountSelection(num);
          });
          document.getElementById("pt-use-inboxed-doms")?.addEventListener("click", () => {
            if (isPmtaRun) {
              window._selectPmtaTargetsForNextTest(inboxedDomList, {
                preferScope: isPmtaRouteRun ? "route" : (runVmtaTypes.length > 1 ? "full" : "default_route"),
              });
            } else {
              window._selectOfficeDomainsForNextTest(copyValues);
            }
          });
        }
        document.querySelectorAll(".pt-scl-group-btn").forEach((btn) => {
          btn.onclick = () => openDomainGroupModal(domainGroupPayloads[btn.dataset.gid]);
        });
        if (syncPush && isOfficeRun) {
          renderPushInboxedList(allRunInboxedDomList, true);
        }
        const aiDiagBtn = document.getElementById("pt-ai-diagnose-run");
        if (aiDiagBtn) {
          aiDiagBtn.onclick = () => {
            if (window.AIAgentDrawer && typeof window.AIAgentDrawer.diagnoseRun === "function") {
              window.AIAgentDrawer.diagnoseRun(r.id);
            }
          };
        }
        const jumpPushBtn = document.getElementById("pt-jump-push-main");
        if (jumpPushBtn) {
          jumpPushBtn.onclick = () => {
            if (isPmtaRun) {
              const onlyInbRedirs = document.getElementById("pt-send-main-inb-redirs")?.checked !== false;
              const inbSrvIds = Array.from(new Set(inboxedDomList.map((d) => Number(d.server_id)).filter(Boolean)));
              const inbFilterVals = Array.from(new Set(
                inboxedDomList.map((d) => (isPmtaDefaultRun ? (d.sending_ip || d.clean_domain || d.domain) : (d.clean_domain || d.domain))).filter(Boolean)
              ));
              window.sendPulseConfigToMainApp({
                run_id: Number(r.id),
                use_inboxed_filter: true,
                only_inboxed_redirects: onlyInbRedirs,
                server_ids: inbSrvIds,
                filter_domains: inbFilterVals,
                vmta_kind: isPmtaRouteRun ? "route" : "",
              }, jumpPushBtn);
              return;
            }
            const targetMode = (testMode === "office_graph" || r.scope_type === "office_graph") ? "office_graph" : "office";
            setMode(targetMode);
            if (activeAcctObj) {
              pushCheckedDomains.clear();
              inboxedDomList.forEach((d) => pushCheckedDomains.add(String(d.domain || "").toLowerCase()));
            } else {
              allRunInboxedDomList.forEach((d) => pushCheckedDomains.add(String(d.domain || "").toLowerCase()));
            }
            renderPushInboxedList(allRunInboxedDomList, false);
            document.getElementById("pt-push-main-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
          };
        }

        const hasRedir = scopedItems.some((it) => Boolean(it.redirect_domain));
        const distinctLts = new Set(scopedItems.map((it) => String(it.link_type || "").trim()).filter(Boolean));
        const hasLinkTypes = distinctLts.size >= 2;
        let redirSummaryHtml = "";
        if (activeAcctObj) {
          redirSummaryHtml += `
            <div style="margin-bottom:9px;padding:7px 11px;border:1px solid var(--accent);border-radius:9px;background:var(--accent-soft);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;">
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span class="o365-dot" style="background:${activeAcctObj.color};"></span>
                <span>Showing <b>${scopedItems.length}</b> item(s) for account <b>${esc(activeAcctObj.name)}</b></span>
              </span>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-o365-clear-acct-filter" style="padding:2px 9px;font-size:11px;">Show All Accounts (${items.length})</button>
            </div>
          `;
        }
        let inboxedRedirList = [];
        let pureInboxedRedirList = [];
        let testedRedirCount = 0;
        if (hasRedir) {
          const rdMap = new Map();
          scopedItems.forEach((it) => {
            const rd = String(it.redirect_domain || "").trim();
            if (!rd) return;
            if (!rdMap.has(rd)) rdMap.set(rd, { rd, inbox: 0, spam: 0, total: 0 });
            const rec = rdMap.get(rd);
            rec.total += 1;
            if (it.status === "delivered_inbox") rec.inbox += 1;
            else if (it.status === "delivered_spam") rec.spam += 1;
          });
          const rdArr = Array.from(rdMap.values()).sort((a, b) => (b.inbox - a.inbox) || (a.spam - b.spam) || a.rd.localeCompare(b.rd));
          testedRedirCount = rdArr.length;
          inboxedRedirList = rdArr.filter((r) => r.inbox > 0).map((r) => r.rd);
          pureInboxedRedirList = rdArr.filter((r) => r.inbox > 0 && r.spam === 0).map((r) => r.rd);
          const hasMixedRedirs = pureInboxedRedirList.length > 0 && pureInboxedRedirList.length < inboxedRedirList.length;
          redirSummaryHtml += `
            <div style="margin-bottom:10px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-subtle);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:7px;">
                <div style="font-size:12px;font-weight:700;">
                  Redirect Domain Placement Summary (${rdArr.length} tested)
                  <span style="font-weight:400;color:var(--text-muted);margin-left:6px;">${inboxedRedirList.length} Inboxed · ${rdArr.length - inboxedRedirList.length} Non-Inboxed</span>
                </div>
                ${inboxedRedirList.length ? `
                  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-copy-inboxed-redirs" title="Copy inboxed redirect domains to clipboard">Copy Inboxed Redirects</button>
                    <button type="button" class="btn btn-primary btn-sm" id="pt-keep-inboxed-redirs" title="Replace the Redirect Domains textbox with only the inboxed redirect domains">Keep Only Inboxed Redirects (${inboxedRedirList.length})</button>
                    ${hasMixedRedirs ? `<button type="button" class="btn btn-success btn-sm" id="pt-keep-pure-inboxed-redirs" title="Keep only redirect domains with Inbox &gt; 0 and Spam = 0">100% Inbox Only (${pureInboxedRedirList.length})</button>` : ""}
                  </div>
                ` : ""}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${rdArr.map((r) => {
                  const cls = r.inbox > 0 && r.spam === 0 ? "badge-green" : (r.spam > 0 && r.inbox === 0 ? "badge-red" : (r.inbox > 0 ? "badge-amber" : "badge-gray"));
                  return `<span class="badge ${cls}" style="font-size:11.5px;padding:4px 9px;"><span class="mono">${esc(r.rd)}</span> · Inbox ${r.inbox} / Spam ${r.spam} (${r.total})</span>`;
                }).join("")}
              </div>
            </div>
          `;
        }
        // Detect Return-Path [placeholderN] domains tested in this run (e.g. return@[placeholder1])
        const detectRpSlot = () => {
          for (const it of scopedItems) {
            if (it.return_path_slot) return Number(it.return_path_slot);
          }
          const cfg = (r && r.config && typeof r.config === "object") ? r.config : {};
          const cands = [];
          if (cfg.return_path) cands.push(String(cfg.return_path));
          if (cfg.header_format) {
            String(cfg.header_format).split(/\r?\n/).forEach((ln) => {
              if (ln.toLowerCase().startsWith("return-path:")) cands.push(ln);
            });
          }
          for (const txt of cands) {
            const m = txt.match(/\[placeholder_?(\d*)\]/i);
            if (m) return m[1] ? Math.max(1, Number(m[1])) : 1;
          }
          return 0;
        };
        const rpSlot = detectRpSlot();
        const iphCfgMap = (r && r.config && r.config._item_placeholders && typeof r.config._item_placeholders === "object")
          ? r.config._item_placeholders
          : {};
        const getItemRpVal = (it) => {
          if (it && it.return_path_value) return String(it.return_path_value).trim();
          if (rpSlot > 0 && it) {
            const pv = (it.placeholder_values && typeof it.placeholder_values === "object")
              ? it.placeholder_values
              : iphCfgMap[String(it.test_uid || "")];
            if (pv && pv[String(rpSlot)]) return String(pv[String(rpSlot)]).trim();
          }
          return "";
        };
        let inboxedRpList = [];
        let pureInboxedRpList = [];
        let testedRpCount = 0;
        const rpMap = new Map();
        if (rpSlot > 0) {
          scopedItems.forEach((it) => {
            const rv = getItemRpVal(it);
            if (!rv) return;
            if (!rpMap.has(rv)) rpMap.set(rv, { val: rv, inbox: 0, spam: 0, bounced: 0, total: 0 });
            const rec = rpMap.get(rv);
            rec.total += 1;
            if (it.status === "delivered_inbox") rec.inbox += 1;
            else if (it.status === "delivered_spam") rec.spam += 1;
            else if (["bounced", "smtp_rejected", "auth_failed", "dns_failure", "connection_failed", "timeout", "unknown_error"].includes(it.status)) rec.bounced += 1;
          });
        }
        const hasRpDomains = rpMap.size > 0;
        if (hasRpDomains) {
          const rpArr = Array.from(rpMap.values()).sort((a, b) => (b.inbox - a.inbox) || (a.spam - b.spam) || a.val.localeCompare(b.val));
          testedRpCount = rpArr.length;
          inboxedRpList = rpArr.filter((x) => x.inbox > 0).map((x) => x.val);
          pureInboxedRpList = rpArr.filter((x) => x.inbox > 0 && x.spam === 0).map((x) => x.val);
          const hasMixedRps = pureInboxedRpList.length > 0 && pureInboxedRpList.length < inboxedRpList.length;
          redirSummaryHtml += `
            <div style="margin-bottom:10px;padding:10px 12px;border:1px solid rgba(16,185,129,0.35);border-radius:10px;background:rgba(16,185,129,0.05);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:7px;">
                <div style="font-size:12px;font-weight:700;">
                  Return-Path Domain Placement Summary (${rpArr.length} tested · <code>[placeholder${rpSlot}]</code>)
                  <span style="font-weight:400;color:var(--text-muted);margin-left:6px;">${inboxedRpList.length} Inboxed · ${rpArr.length - inboxedRpList.length} Non-Inboxed</span>
                </div>
                ${inboxedRpList.length ? `
                  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <button type="button" class="btn btn-ghost btn-sm" id="pt-copy-inboxed-rps" title="Copy inboxed return-path domains to clipboard">Copy Inboxed Return-Paths</button>
                    <button type="button" class="btn btn-primary btn-sm" id="pt-keep-inboxed-rps" title="Replace [placeholder${rpSlot}] with ONLY the inboxed return-path domains">Keep Only Inboxed Return-Paths (${inboxedRpList.length})</button>
                    ${hasMixedRps ? `<button type="button" class="btn btn-success btn-sm" id="pt-keep-pure-inboxed-rps" title="Keep only return-path domains with Inbox &gt; 0 and Spam = 0">100% Inbox Only (${pureInboxedRpList.length})</button>` : ""}
                  </div>
                ` : ""}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${rpArr.map((x) => {
                  const cls = x.inbox > 0 && x.spam === 0 ? "badge-green" : (x.spam > 0 && x.inbox === 0 ? "badge-red" : (x.inbox > 0 ? "badge-amber" : "badge-gray"));
                  const bndTxt = x.bounced ? ` / Bnd ${x.bounced}` : "";
                  return `<span class="badge ${cls}" style="font-size:11.5px;padding:4px 9px;"><span class="mono">${esc(x.val)}</span> · Inbox ${x.inbox} / Spam ${x.spam}${bndTxt} (${x.total})</span>`;
                }).join("")}
              </div>
            </div>
          `;
        }
        if (hasLinkTypes) {
          const ltMap = new Map();
          scopedItems.forEach((it) => {
            const lt = String(it.link_type || "").trim();
            if (!lt) return;
            if (!ltMap.has(lt)) ltMap.set(lt, { lt, label: PT_LT_LABEL_MAP[lt] || lt, inbox: 0, spam: 0, total: 0 });
            const rec = ltMap.get(lt);
            rec.total += 1;
            if (it.status === "delivered_inbox") rec.inbox += 1;
            else if (it.status === "delivered_spam") rec.spam += 1;
          });
          const ltArr = Array.from(ltMap.values()).sort((a, b) => (b.inbox - a.inbox) || a.label.localeCompare(b.label));
          redirSummaryHtml += `
            <div style="margin-bottom:10px;padding:10px 12px;border:1px solid rgba(99,102,241,0.35);border-radius:10px;background:rgba(99,102,241,0.06);">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">&#9889; Link Type Placement Summary (${ltArr.length} encodings tested)</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${ltArr.map((r) => {
                  const cls = r.inbox > 0 && r.spam === 0 ? "badge-green" : (r.spam > 0 && r.inbox === 0 ? "badge-red" : (r.inbox > 0 ? "badge-amber" : "badge-gray"));
                  return `<span class="badge ${cls}" style="font-size:11.5px;padding:4px 9px;"><b>${esc(r.label)}</b> · Inbox ${r.inbox} / Spam ${r.spam} (${r.total})</span>`;
                }).join("")}
              </div>
            </div>
          `;
        }

        document.getElementById("pt-results-table").innerHTML = scopedItems.length ? `
          ${redirSummaryHtml}
          <div class="table-wrap" style="max-height:520px;overflow-y:auto;"><table>
            <thead>
              <tr>
                ${hasOfficeAccounts ? `<th>Account</th>` : ""}
                <th>Server</th>
                ${hasAb ? `<th>Header</th>` : ""}
                ${hasRedir ? `<th>Redirect Domain</th>` : ""}
                ${hasRpDomains ? `<th>Return-Path ([placeholder${rpSlot}])</th>` : ""}
                ${hasLinkTypes ? `<th>Link Type</th>` : ""}
                <th>VMTA / SMTP User</th>
                <th>Domain / IP</th>
                <th>Mailbox</th>
                <th>Rcv</th>
                <th>Dlv</th>
                <th>Bnd</th>
                <th>Dfr</th>
                <th>Progress / Status</th>
                <th>Placement / SCL / Vade / Auth</th>
                <th>DSN / Error Code</th>
              </tr>
            </thead>
            <tbody>
              ${scopedItems.map((it) => {
                const rcv = (it.smtp_stage_status === "injected_to_pmta" || it.smtp_stage_status === "graph_accepted") ? 1 : 0;
                const dlv = (it.pmta_record_type === "d" || ["delivered_inbox", "delivered_spam", "delivered_unknown"].includes(it.status)) ? 1 : 0;
                const dfr = (it.status === "deferred" || (it.pmta_record_type === "t" && !dlv)) ? 1 : 0;
                const bnd = (!dlv && !dfr && ["bounced", "smtp_rejected", "auth_failed", "dns_failure", "connection_failed", "timeout", "unknown_error"].includes(it.status)) ? 1 : 0;
                const ev = it.mailbox_evidence || {};
                const acctInfo = hasOfficeAccounts ? resolveItemAcct(it) : null;
                const acctCell = hasOfficeAccounts
                  ? `<td>${acctInfo && acctInfo.aname
                    ? `<span class="o365-acct-chip"><span class="o365-dot" style="background:${getOfficeAcctColor(acctInfo.aid)};"></span>${esc(acctInfo.aname)}</span>`
                    : `<span style="color:var(--text-muted);">—</span>`}</td>`
                  : "";
                const authHtml = it.mailbox_verified ? `
                  <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
                    <span class="mono" style="font-size:11.5px;font-weight:600;">${esc(it.mailbox_folder || "Verified")}</span>
                    ${sclBadgeHtml(ev)}
                    ${vadeBadgeHtml(ev)}
                    ${authPill("SPF", ev.spf)}
                    ${authPill("DKIM", ev.dkim)}
                    ${authPill("DMARC", ev.dmarc)}
                    ${(ev.raw_headers || ev.has_raw_headers) ? `<button type="button" class="btn btn-primary btn-sm" style="padding:1px 7px;font-size:10.5px;" onclick="event.stopPropagation();openDeepHeaderAnalysis(${it.id})">Deep Analyze</button>` : ""}
                    ${(ev.raw_headers || ev.has_raw_headers) ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;" onclick="event.stopPropagation();openTestItemDetail(${it.id}, true)">Raw</button>` : ""}
                    <button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;" onclick="event.stopPropagation();openPulseEmailInspect(${it.id}, 'header')" title="View complete raw email headers">View Header</button>
                    <button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;" onclick="event.stopPropagation();openPulseEmailInspect(${it.id}, 'body')" title="View decoded HTML &amp; plain-text body">View Body</button>
                    <button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;" onclick="event.stopPropagation();openPulseEmailInspect(${it.id}, 'source')" title="View complete original raw RFC822 MIME source">View Full Source</button>
                    ${(it.destination_mailbox_id || it.destination_email) ? `<button type="button" class="btn btn-primary btn-sm" style="padding:1px 6px;font-size:10.5px;" data-mb-id="${Number(it.destination_mailbox_id || 0)}" data-mb-email="${esc(it.destination_email || "")}" data-mb-folder="${esc(it.mailbox_folder || "")}" onclick="event.stopPropagation();openPulseMailboxViewer(Number(this.dataset.mbId||0),{email:this.dataset.mbEmail||'',folder:this.dataset.mbFolder||''})" title="Open live IMAP mailbox for ${esc(it.destination_email || "")}">📬 Mailbox</button>` : ""}${(it.destination_mailbox_id || it.destination_email) ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;color:#4338ca;border-color:#c7d2fe;background:#eef2ff;" data-mb-id="${Number(it.destination_mailbox_id || 0)}" data-mb-email="${esc(it.destination_email || "")}" data-mb-folder="${esc(it.mailbox_folder || "")}" data-srv-id="${Number(it.server_id || 0)}" data-srv-name="${esc(it.server_name || "")}" onclick="event.stopPropagation();openPulseSplitMonitor(Number(this.dataset.mbId||0),{email:this.dataset.mbEmail||'',folder:this.dataset.mbFolder||'',serverId:Number(this.dataset.srvId||0),serverName:this.dataset.srvName||''})" title="Open Split View: PowerMTA (${esc(it.server_name || "")}) + ${esc(it.destination_email || "")}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" style="vertical-align:-1px;"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/></svg> Split</button>` : ""}
                  </div>` : `<div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;"><span class="mono">${esc(it.bounce_category || "—")}</span>${(it.destination_mailbox_id || it.destination_email) ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;" data-mb-id="${Number(it.destination_mailbox_id || 0)}" data-mb-email="${esc(it.destination_email || "")}" onclick="event.stopPropagation();openPulseMailboxViewer(Number(this.dataset.mbId||0),{email:this.dataset.mbEmail||''})" title="Open live IMAP mailbox for ${esc(it.destination_email || "")}">📬 Mailbox</button>` : ""}${(it.destination_mailbox_id || it.destination_email) ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:10.5px;color:#4338ca;border-color:#c7d2fe;background:#eef2ff;" data-mb-id="${Number(it.destination_mailbox_id || 0)}" data-mb-email="${esc(it.destination_email || "")}" data-srv-id="${Number(it.server_id || 0)}" data-srv-name="${esc(it.server_name || "")}" onclick="event.stopPropagation();openPulseSplitMonitor(Number(this.dataset.mbId||0),{email:this.dataset.mbEmail||'',serverId:Number(this.dataset.srvId||0),serverName:this.dataset.srvName||''})" title="Open Split View: PowerMTA (${esc(it.server_name || "")}) + ${esc(it.destination_email || "")}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" style="vertical-align:-1px;"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/></svg> Split</button>` : ""}</div>`;
                return `
                  <tr class="clickable-row" onclick="openTestItemDetail(${it.id})">
                    ${acctCell}
                    <td><b>${esc(it.server_name)}</b></td>
                    ${hasAb ? `<td><span class="badge badge-purple" style="font-size:10.5px;">${esc(it.header_variant || "—")}</span></td>` : ""}
                    ${hasRedir ? `<td><span class="badge ${it.status === "delivered_inbox" ? "badge-green" : (it.status === "delivered_spam" ? "badge-red" : "badge-blue")} mono" style="font-size:10.5px;">${esc(it.redirect_domain || "—")}</span></td>` : ""}
                    ${hasRpDomains ? (() => { const rv = getItemRpVal(it); return `<td><span class="badge ${it.status === "delivered_inbox" ? "badge-green" : (it.status === "delivered_spam" ? "badge-red" : "badge-blue")} mono" style="font-size:10.5px;">${esc(rv || "—")}</span></td>`; })() : ""}
                    ${hasLinkTypes ? `<td><span class="badge ${it.status === "delivered_inbox" ? "badge-green" : (it.status === "delivered_spam" ? "badge-red" : "badge-purple")}" style="font-size:10.5px;">${esc(PT_LT_LABEL_MAP[it.link_type] || it.link_type || "—")}</span></td>` : ""}
                    <td class="mono truncate" style="max-width:200px;" title="${esc(it.smtp_user || it.vmta_name)}">${esc(it.smtp_user || it.vmta_name)}</td>
                    <td class="mono" style="font-size:11.5px;">${it.sending_domain && it.sending_domain !== "pmta-test.local" ? `<div><b>${esc(it.sending_domain)}</b></div>` : ""}<div style="color:var(--text-muted);">${esc(it.sending_ip)}</div></td>
                    <td class="mono">${esc(it.destination_email)}</td>
                    <td>${rcv}</td>
                    <td style="color:${dlv ? "var(--success)" : "var(--text-muted)"};font-weight:700;">${dlv}</td>
                    <td style="color:${bnd ? "var(--danger)" : "var(--text-muted)"};font-weight:700;">${bnd}</td>
                    <td style="color:${dfr ? "var(--warning)" : "var(--text-muted)"};font-weight:700;">${dfr}</td>
                    <td>${statusBadge(it.status)}</td>
                    <td>${authHtml}</td>
                    <td class="mono" style="min-width:200px;max-width:300px;font-size:11.5px;color:var(--text-muted);white-space:normal;word-break:break-word;">${esc(it.dsn_raw || it.remote_server_response || it.error_log || (it.smtp_code ? `SMTP ${it.smtp_code}` : "—"))}</td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table></div>` : `<div style="color:var(--text-muted);padding:12px;">No test items in this view.</div>`;

        document.getElementById("pt-o365-clear-acct-filter")?.addEventListener("click", () => {
          activeResultAccountFilter = "all";
          renderActiveRunResults(r, items, false);
        });

        const applyInboxedRedirectsToBox = (domList, label) => {
          const ta = document.getElementById("pt-redir-domains");
          if (!ta) return toast("Redirect Domains textbox not found.", "err");
          ta.value = domList.join("\n");
          try { updateRedirAndPreview(); } catch (_) {}
          try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) {}
          const removed = Math.max(0, testedRedirCount - domList.length);
          toast(`Kept ${domList.length} ${label} redirect domain(s) in Redirect Domains box${removed ? ` (removed ${removed})` : ""}.`);
          try {
            ta.scrollIntoView({ behavior: "smooth", block: "center" });
            ta.style.transition = "box-shadow 0.25s ease";
            ta.style.boxShadow = "0 0 0 3px rgba(16, 185, 129, 0.55)";
            setTimeout(() => { ta.style.boxShadow = ""; }, 1600);
          } catch (_) {}
        };

        document.getElementById("pt-keep-inboxed-redirs")?.addEventListener("click", () => {
          if (!inboxedRedirList.length) return toast("No inboxed redirect domains in this run.", "err");
          applyInboxedRedirectsToBox(inboxedRedirList, "inboxed");
        });
        document.getElementById("pt-keep-pure-inboxed-redirs")?.addEventListener("click", () => {
          if (!pureInboxedRedirList.length) return toast("No 100% inboxed redirect domains in this run.", "err");
          applyInboxedRedirectsToBox(pureInboxedRedirList, "100% inboxed");
        });
        document.getElementById("pt-copy-inboxed-redirs")?.addEventListener("click", async () => {
          if (!inboxedRedirList.length) return toast("No inboxed redirect domains to copy.", "err");
          try {
            await navigator.clipboard.writeText(inboxedRedirList.join("\n"));
            toast(`Copied ${inboxedRedirList.length} inboxed redirect domain(s).`);
          } catch (_) {
            toast("Clipboard copy failed — try Keep Only Inboxed Redirects.", "err");
          }
        });

        const applyInboxedReturnPathsToBox = (valList, label) => {
          const targetIdx = Math.max(0, (rpSlot || 1) - 1);
          while (ptPhPanels.length <= targetIdx) {
            ptPhPanels.push({ rotation: 1, combination: false, text: "" });
          }
          savePtPhState();
          ptPhPanels[targetIdx].text = valList.join("\n");
          ptPhActive = targetIdx;
          try { localStorage.setItem(PT_PH_STORE_KEY, JSON.stringify(ptPhPanels)); } catch (_) {}
          renderPtPhPanel();
          const ta = document.getElementById("pt-ph-textarea");
          if (ta) {
            try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) {}
            try {
              ta.scrollIntoView({ behavior: "smooth", block: "center" });
              ta.style.transition = "box-shadow 0.25s ease";
              ta.style.boxShadow = "0 0 0 3px rgba(16, 185, 129, 0.55)";
              setTimeout(() => { ta.style.boxShadow = ""; }, 1600);
            } catch (_) {}
          }
          const removed = Math.max(0, testedRpCount - valList.length);
          toast(`Kept ${valList.length} ${label} return-path domain(s) in [placeholder${targetIdx + 1}]${removed ? ` (removed ${removed})` : ""}.`);
        };

        document.getElementById("pt-keep-inboxed-rps")?.addEventListener("click", () => {
          if (!inboxedRpList.length) return toast("No inboxed return-path domains in this run.", "err");
          applyInboxedReturnPathsToBox(inboxedRpList, "inboxed");
        });
        document.getElementById("pt-keep-pure-inboxed-rps")?.addEventListener("click", () => {
          if (!pureInboxedRpList.length) return toast("No 100% inboxed return-path domains in this run.", "err");
          applyInboxedReturnPathsToBox(pureInboxedRpList, "100% inboxed");
        });
        document.getElementById("pt-copy-inboxed-rps")?.addEventListener("click", async () => {
          if (!inboxedRpList.length) return toast("No inboxed return-path domains to copy.", "err");
          try {
            await navigator.clipboard.writeText(inboxedRpList.join("\n"));
            toast(`Copied ${inboxedRpList.length} inboxed return-path domain(s).`);
          } catch (_) {
            toast("Clipboard copy failed — try Keep Only Inboxed Return-Paths.", "err");
          }
        });
    };

    let lastRunRenderFp = "";
    const computeRunFingerprint = (r, items) => {
      if (!r) return "";
      const head = `${r.id}|${r.status}|${r.completed_items}|${r.inbox_count}|${r.spam_count}|${r.bounced_count}|${r.smtp_accepted_count}|${r.pending_count}|${items.length}`;
      const tail = items.map((it) => `${it.id}:${it.status}:${it.mailbox_verified ? 1 : 0}:${it.mailbox_folder || ""}:${it.pmta_record_type || ""}:${it.smtp_stage_status || ""}:${it.smtp_code || ""}:${(it.dsn_raw || "").length}`).join(",");
      return `${head}#${tail}`;
    };

    const loadActiveRunTable = async (forceRender = false) => {
      if (renderGen !== this._runnerRenderGen) return;
      const rid = this.activeRunId;
      if (!rid) return;
      try {
        const data = await API.get(`/api/tests/runs/${rid}`);
        if (renderGen !== this._runnerRenderGen) return;
        const r = data.run;
        const items = data.items || [];
        const fp = computeRunFingerprint(r, items);
        lastLoadedRun = r;
        lastLoadedItems = items;
        if (forceRender || fp !== lastRunRenderFp) {
          lastRunRenderFp = fp;
          renderActiveRunResults(r, items, true);
        }
        // Smart polling: automatically pause 3.5s interval once run is terminal/paused & settled
        if (!isRunActiveForPolling(r, items)) {
          this.stopTimers();
        }
      } catch (err) {
        // ignore transient poll error
      }
    };

    const isRunActiveForPolling = (r, items) => {
      if (!r) return false;
      if (["queued", "running"].includes(r.status)) return true;
      if (r.status === "paused") return false;
      if (["completed", "cancelled", "failed"].includes(r.status)) {
        const hasPendingVerify = (items || []).some((it) => ["queued", "running", "smtp_accepted"].includes(it.status));
        if (!hasPendingVerify) return false;
        const doneAt = Date.parse(r.completed_at || r.finished_at || r.updated_at || "");
        if (!Number.isNaN(doneAt) && (Date.now() - doneAt) > 180000) return false;
        return true;
      }
      return false;
    };

    const refreshRunPicker = async (selectId = null) => {
      const res = await API.get("/api/tests/runs?limit=20&slim=1");
      const runs = res.runs || [];
      if (selectId) this.activeRunId = selectId;
      const picker = document.getElementById("pt-run-picker");
      if (!picker) return;
      picker.innerHTML = runs.length
        ? runs.map((r) => `<option value="${r.id}" ${String(r.id) === String(this.activeRunId) ? "selected" : ""}>${esc(r.run_uid)} — ${esc(r.name)} (${r.status})</option>`).join("")
        : `<option value="">No test runs yet</option>`;
    };

    document.getElementById("pt-run-picker").onchange = async (e) => {
      this.activeRunId = e.target.value ? Number(e.target.value) : null;
      lastLoadedRun = null;
      lastLoadedItems = [];
      lastRunRenderFp = "";
      activeResultAccountFilter = "all";
      await loadActiveRunTable(true);
      startRunnerPolling();
    };

    document.getElementById("pt-export-excel").onclick = () => {
      if (!this.activeRunId) return toast("Run a test first to export its results.", "err");
      const ftype = document.getElementById("pt-export-filter").value;
      const qs = new URLSearchParams({ report_type: ftype, run_id: String(this.activeRunId) });
      window.open(`/api/reports/excel?${qs.toString()}`, "_blank");
    };

    const buildEditorMainAppPayload = (overrides = {}) => {
      const selOffer = getSelectedOfferObj();
      const redirDomains = parseRedirDomains();
      const abVariants = collectAbVariants();
      let srvIds = Array.isArray(overrides.server_ids) ? overrides.server_ids : [];
      if (!srvIds.length) {
        if (isOfficeAny(testMode)) {
          srvIds = Array.from(selectedOfficeServerIds).filter(Boolean);
        } else {
          srvIds = getSelectedPmtaServerIds();
        }
      }
      let fdoms = Array.isArray(overrides.filter_domains) ? overrides.filter_domains : [];
      if (!fdoms.length) {
        if (isOfficeAny(testMode)) {
          fdoms = getPushTargetDomains();
        } else if (pmtaSubScope === "route") {
          fdoms = Array.from(new Set(getSelectedPmtaVmtas().map((v) => String(v.domain || "").trim().toLowerCase()).filter(Boolean)));
        }
      }
      return {
        label: overrides.label || (this.activeRunId && lastLoadedRun ? `${lastLoadedRun.run_uid || `#${this.activeRunId}`} — ${lastLoadedRun.name || "PMTA Pulse"}` : "PMTA Pulse Editor Config"),
        scope_type: overrides.scope_type || testMode,
        vmta_kind: overrides.vmta_kind || (!isOfficeAny(testMode) && pmtaSubScope === "route" ? "route" : ""),
        server_ids: srvIds,
        filter_domains: fdoms,
        config: {
          return_path: document.getElementById("pt-return-path")?.value?.trim() || "",
          received: document.getElementById("pt-received")?.value?.trim() || "",
          transfer_encoding: document.getElementById("pt-transfer-enc")?.value || "7bit",
          header_format: document.getElementById("pt-header-format")?.value || "",
          header_variants: abVariants,
          subject: document.getElementById("pt-subject")?.value?.trim() || "",
          body_mode: bodyMode,
          body_raw: document.getElementById("pt-body")?.value || "",
          body_text: document.getElementById("pt-body")?.value || "",
          body_html: document.getElementById("pt-body")?.value || "",
          affiliate_network_id: document.getElementById("pt-aff-net")?.value ? Number(document.getElementById("pt-aff-net").value) : null,
          offer_id: selOffer ? Number(selOffer.id) : null,
          link_type: document.getElementById("pt-link-type")?.value || "routing",
          link_types: getSelectedComboLinkTypes().length >= 2 ? getSelectedComboLinkTypes() : [],
          link_type_combination: Boolean(document.getElementById("pt-lt-combo")?.checked),
          storage_account_id: selectedStorageFile && selectedStorageFile.account_id ? Number(selectedStorageFile.account_id) : null,
          storage_bucket: selectedStorageFile ? String(selectedStorageFile.bucket || "") : "",
          storage_object: selectedStorageFile ? String(selectedStorageFile.path || "") : "",
          storage_file_url: selectedStorageFile ? String(selectedStorageFile.url || "") : "",
          redirect_domains: redirDomains,
          redirect_combination: Boolean(document.getElementById("pt-redir-combo")?.checked),
          placeholder_groups: collectPlaceholderGroups(),
        },
      };
    };

    document.getElementById("pt-send-main-btn")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      try {
        const payload = buildEditorMainAppPayload();
        window.sendPulseConfigToMainApp(payload, btn);
      } catch (err) {
        toast(err?.message || "Failed to prepare Main App config", "err");
      }
    });

    document.getElementById("pt-run-send-main-btn")?.addEventListener("click", (e) => {
      if (!this.activeRunId) return toast("Run or select a test run first.", "err");
      const onlyInbRedirs = document.getElementById("pt-send-main-inb-redirs")?.checked !== false;
      window.sendPulseConfigToMainApp({ run_id: Number(this.activeRunId), use_inboxed_filter: true, only_inboxed_redirects: onlyInbRedirs }, e.currentTarget);
    });

    // Hydrate cloned creative from Competitor Spy (?spy_draft=<id>)
    (async () => {
      try {
        const sp = new URLSearchParams(window.location.search || "");
        const spyDraftId = (sp.get("spy_draft") || "").trim();
        if (!spyDraftId) return;
        sp.delete("spy_draft");
        const cleanQs = sp.toString();
        history.replaceState(null, "", `${location.pathname}${cleanQs ? "?" + cleanQs : ""}${location.hash || ""}`);
        const res = await API.get(`/api/spy-draft/${encodeURIComponent(spyDraftId)}`);
        const pl = (res && res.payload) || res || {};
        const subjEl = document.getElementById("pt-subject");
        const bodyEl = document.getElementById("pt-body");
        if (pl.subject && subjEl) subjEl.value = pl.subject;
        if (pl.body_html && bodyEl) bodyEl.value = pl.body_html;
        toast(`🕵️ Loaded cloned Competitor Spy creative${res?.label ? " (" + res.label + ")" : ""} into PMTA Pulse!`);
      } catch (err) {
        toast("Could not load Competitor Spy draft: " + (err?.message || err), "err");
      }
    })();

    const openDeleteMailboxEmailsModal = () => {
      if (!this.activeRunId) return toast("Run or select a test run first.", "err");
      const runObj = lastLoadedRun || { id: this.activeRunId, run_uid: `#${this.activeRunId}`, name: "" };
      const items = lastLoadedItems || [];

      // Identify active IMAP mailboxes involved in this run
      const mbById = new Map((mailboxes || []).map((m) => [Number(m.id), m]));
      const mbByEmail = new Map((mailboxes || []).map((m) => [String(m.email || "").trim().toLowerCase(), m]));
      const runMbCounts = new Map();
      items.forEach((it) => {
        const m = (it.destination_mailbox_id && mbById.get(Number(it.destination_mailbox_id)))
          || mbByEmail.get(String(it.destination_email || "").trim().toLowerCase());
        if (m && String(m.protocol || "imap").toLowerCase() !== "none") {
          const mid = Number(m.id);
          const cur = runMbCounts.get(mid) || { mb: m, count: 0 };
          cur.count += 1;
          runMbCounts.set(mid, cur);
        }
      });
      const runMailboxes = Array.from(runMbCounts.values());

      if (!runMailboxes.length) {
        return toast("No active IMAP test mailboxes found in this run (custom non-IMAP addresses cannot be deleted via IMAP).", "err");
      }

      const prev = document.getElementById("pt-del-mb-modal");
      if (prev) prev.remove();

      const modal = document.createElement("div");
      modal.id = "pt-del-mb-modal";
      modal.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;";
      modal.innerHTML = `
        <div style="width:100%;max-width:600px;max-height:90vh;overflow-y:auto;background:var(--bg-card);border:1px solid var(--border);border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,0.5);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 18px;border-bottom:1px solid var(--border);">
            <div>
              <div style="font-weight:800;font-size:15.5px;">&#128465; Delete Test Emails from Mailbox</div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                Run <b>${esc(runObj.run_uid || `#${runObj.id}`)}</b>${runObj.name ? ` — ${esc(runObj.name)}` : ""}
              </div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="pt-dmb-x">&times;</button>
          </div>

          <div style="padding:16px 18px;">
            <div style="margin-bottom:14px;">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">Target IMAP Mailbox(es)</div>
              <div style="display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);">
                ${runMailboxes.map(({ mb, count }) => `
                  <label class="checkbox-row" style="justify-content:space-between;font-size:12.5px;">
                    <span><input type="checkbox" class="pt-dmb-mb" value="${mb.id}" checked> <b>${esc(mb.label || mb.email)}</b> <span class="mono" style="font-size:11.5px;color:var(--text-muted);">&lt;${esc(mb.email)}&gt;</span></span>
                    <span class="badge badge-blue">${count} email${count === 1 ? "" : "s"} in run</span>
                  </label>
                `).join("")}
              </div>
            </div>

            <div style="margin-bottom:14px;">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">Folders to Clean (Permanent IMAP Expunge)</div>
              <div style="display:flex;gap:16px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);">
                <label class="checkbox-row" style="font-size:12.5px;font-weight:600;"><input type="checkbox" class="pt-dmb-folder" value="inbox" checked> Inbox</label>
                <label class="checkbox-row" style="font-size:12.5px;font-weight:600;"><input type="checkbox" class="pt-dmb-folder" value="junk" checked> Junk / Spam</label>
                <label class="checkbox-row" style="font-size:12.5px;font-weight:600;"><input type="checkbox" class="pt-dmb-folder" value="trash" checked> Trash / Deleted</label>
              </div>
            </div>

            <div style="margin-bottom:14px;">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">Which Test Emails to Delete</div>
              <div style="display:flex;flex-direction:column;gap:8px;">
                <label style="display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input);cursor:pointer;">
                  <input type="radio" name="pt-dmb-scope" value="run" checked style="margin-top:3px;">
                  <div>
                    <div style="font-weight:700;font-size:12.5px;">This Test Run Only (${esc(runObj.run_uid || `#${runObj.id}`)})</div>
                    <div style="font-size:11.5px;color:var(--text-muted);">Matches only emails from this run (by Message-ID, Test ID, or Subject + Sender) — never touches unrelated mail.</div>
                  </div>
                </label>
                <label style="display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input);cursor:pointer;">
                  <input type="radio" name="pt-dmb-scope" value="all_runs" style="margin-top:3px;">
                  <div>
                    <div style="font-weight:700;font-size:12.5px;">All PMTA Pulse Test Runs (last 30 days)</div>
                    <div style="font-size:11.5px;color:var(--text-muted);">Deletes all PMTA Pulse test emails sent to the checked mailbox(es) across recent runs (safe — ignores non-test personal mail).</div>
                  </div>
                </label>
              </div>
            </div>

            <div id="pt-dmb-result" style="display:none;margin-top:12px;"></div>
          </div>

          <div style="display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:13px 18px;border-top:1px solid var(--border);">
            <button type="button" class="btn btn-ghost" id="pt-dmb-cancel">Close</button>
            <button type="button" class="btn btn-danger" id="pt-dmb-go">&#128465; Delete Test Emails Now</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      const closeM = () => modal.remove();
      modal.addEventListener("click", (e) => { if (e.target === modal) closeM(); });
      modal.querySelector("#pt-dmb-x").onclick = closeM;
      modal.querySelector("#pt-dmb-cancel").onclick = closeM;

      modal.querySelector("#pt-dmb-go").onclick = async () => {
        const btn = modal.querySelector("#pt-dmb-go");
        const resBox = modal.querySelector("#pt-dmb-result");
        const mbIds = Array.from(modal.querySelectorAll(".pt-dmb-mb:checked")).map((c) => Number(c.value));
        const folders = Array.from(modal.querySelectorAll(".pt-dmb-folder:checked")).map((c) => c.value);
        const scope = (modal.querySelector('input[name="pt-dmb-scope"]:checked') || {}).value || "run";

        if (!mbIds.length) return toast("Select at least one mailbox.", "err");
        if (!folders.length) return toast("Select at least one folder (Inbox, Junk/Spam, or Trash).", "err");

        btn.disabled = true;
        btn.textContent = "Deleting from IMAP folders...";
        resBox.style.display = "block";
        resBox.innerHTML = `<div class="alert alert-info" style="margin:0;font-size:12px;">Connecting via IMAP and cleaning ${esc(folders.join(", "))}...</div>`;

        try {
          const resp = await API.post(`/api/tests/runs/${this.activeRunId}/delete-mailbox-emails`, {
            scope,
            folders,
            mailbox_ids: mbIds,
          });
          const mbRows = (resp.mailboxes || []).map((m) => {
            const c = m.by_category || {};
            const fTxt = (m.folder_details || [])
              .map((fd) => `${fd.folder}: ${fd.deleted}/${fd.scanned}`)
              .join(" · ");
            return `
              <div style="padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);margin-top:6px;font-size:12px;">
                <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <b>${esc(m.label || m.email)} <span class="mono" style="font-weight:400;color:var(--text-muted);">&lt;${esc(m.email)}&gt;</span></b>
                  ${m.ok
                    ? `<span class="badge badge-green">${fmtNum(m.deleted_total || 0)} deleted</span>`
                    : `<span class="badge badge-red">Error</span>`}
                </div>
                ${m.ok
                  ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:3px;">Inbox: <b>${c.inbox || 0}</b> · Junk/Spam: <b>${c.junk || 0}</b> · Trash: <b>${c.trash || 0}</b>${fTxt ? ` &nbsp;(${esc(fTxt)})` : ""}</div>`
                  : `<div style="font-size:11.5px;color:var(--danger);margin-top:3px;">${esc(m.error || "IMAP error")}</div>`}
              </div>
            `;
          }).join("");

          const tot = Number(resp.deleted_total || 0);
          resBox.innerHTML = `
            <div class="alert ${resp.ok ? "alert-success" : "alert-danger"}" style="margin:0;font-size:12.5px;">
              <b>${resp.ok ? `Done — deleted ${fmtNum(tot)} test email${tot === 1 ? "" : "s"} from mailbox!` : "Cleanup finished with errors."}</b>
              ${mbRows}
            </div>
          `;
          toast(
            tot > 0
              ? `Deleted ${tot} test email${tot === 1 ? "" : "s"} from mailbox (Inbox: ${resp.by_category?.inbox || 0}, Junk: ${resp.by_category?.junk || 0}, Trash: ${resp.by_category?.trash || 0})`
              : "No matching test emails left in Inbox, Junk/Spam, or Trash."
          );

          // Dedicated success / completion prompt with 1-click Close button for the Delete Emails modal
          document.getElementById("pt-dmb-done-modal")?.remove();
          const donePop = document.createElement("div");
          donePop.id = "pt-dmb-done-modal";
          donePop.className = "modal-backdrop";
          donePop.style.zIndex = "10050";
          const hasErr = !resp.ok;
          const byCat = resp.by_category || {};
          const headline = hasErr
            ? "Mailbox Cleanup Completed (With Warnings)"
            : (tot > 0 ? "Test Emails Deleted Successfully" : "Mailbox Already Clean");
          donePop.innerHTML = `
            <div class="modal-card" style="max-width:500px;width:92vw;padding:20px 22px;">
              <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
                <span style="width:40px;height:40px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:19px;font-weight:700;flex-shrink:0;${hasErr ? "background:rgba(245,158,11,0.16);color:#d97706;" : "background:rgba(34,197,94,0.16);color:#16a34a;"}">${hasErr ? "!" : "&#10003;"}</span>
                <div>
                  <h3 style="margin:0;font-size:16px;">${headline}</h3>
                  <div style="font-size:12px;color:var(--text-muted);">${esc(runObj.run_uid || `#${runObj.id}`)} · ${scope === "all_runs" ? "All recent runs" : "This test run"}</div>
                </div>
              </div>
              <div style="padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--bg-input);font-size:13px;line-height:1.55;margin-bottom:14px;">
                <div><b>Permanently Deleted:</b> ${fmtNum(tot)} test email${tot === 1 ? "" : "s"}</div>
                <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">Inbox: <b>${fmtNum(byCat.inbox || 0)}</b> · Junk/Spam: <b>${fmtNum(byCat.junk || 0)}</b> · Trash: <b>${fmtNum(byCat.trash || 0)}</b></div>
                <div style="margin-top:8px;">${mbRows}</div>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost" id="pt-dmb-done-stay">Back to Delete Options</button>
                <button type="button" class="btn btn-primary" id="pt-dmb-done-close-all">Close Delete Emails Popup</button>
              </div>
            </div>
          `;
          document.body.appendChild(donePop);
          const closeDoneOnly = () => donePop.remove();
          donePop.querySelector("#pt-dmb-done-stay").onclick = closeDoneOnly;
          donePop.querySelector("#pt-dmb-done-close-all").onclick = () => {
            donePop.remove();
            closeM();
          };
          donePop.onclick = (ev) => { if (ev.target === donePop) closeDoneOnly(); };
        } catch (err) {
          resBox.innerHTML = `<div class="alert alert-danger" style="margin:0;font-size:12px;">${esc(err.message)}</div>`;
          toast(err.message, "err");
        } finally {
          btn.disabled = false;
          btn.innerHTML = "&#128465; Delete Test Emails Now";
        }
      };
    };

    document.getElementById("pt-delete-mb-emails").onclick = openDeleteMailboxEmailsModal;
    document.getElementById("pt-refresh-page-btn")?.addEventListener("click", () => App.refreshRunner());

    // --- SUBMIT BUTTON & QUICK ACTIONS RUNNER (all vs email=1st VMTA only) ---
    const runPulseTest = async (testScope = "all") => {
      const isSingleEmailTest = testScope === "email";
      const btn = document.getElementById("pt-submit-btn");
      const savedMbIds = Array.from(document.querySelectorAll(".pt-saved-mb:checked")).map((c) => Number(c.value));
      const typedEmails = (document.getElementById("pt-send-to").value || "")
        .split(/[\r\n,;\s]+/).map((x) => x.trim()).filter((x) => x.includes("@"));
      const customEmails = sendTab === "upload" ? uploadedEmails : typedEmails;

      if (!savedMbIds.length && !customEmails.length) {
        return toast("Enter at least one destination email in 'Send to' (or check a saved IMAP mailbox).", "err");
      }

      const abVariants = collectAbVariants();
      if (abMode && abVariants.length < 2) {
        return toast("A/B Split Test is enabled — check at least 2 header variants (or click Disable A/B).", "err");
      }

      const selOffer = getSelectedOfferObj();
      const redirDomains = parseRedirDomains();
      const commonConfig = {
        send_to_all_mailboxes: document.getElementById("pt-send-all").checked,
        return_path: document.getElementById("pt-return-path").value.trim(),
        received: document.getElementById("pt-received").value.trim(),
        transfer_encoding: document.getElementById("pt-transfer-enc")?.value || "7bit",
        header_format: document.getElementById("pt-header-format").value,
        header_variants: abVariants,
        subject: document.getElementById("pt-subject").value.trim(),
        add_server_to_subject: document.getElementById("pt-add-srv").checked,
        add_action_id_to_subject: document.getElementById("pt-add-action").checked,
        add_ip_to_subject: document.getElementById("pt-add-ip").checked,
        body_mode: bodyMode,
        body_raw: document.getElementById("pt-body").value,
        body_text: document.getElementById("pt-body").value,
        body_html: document.getElementById("pt-body").value,
        affiliate_network_id: document.getElementById("pt-aff-net")?.value ? Number(document.getElementById("pt-aff-net").value) : null,
        offer_id: selOffer ? Number(selOffer.id) : null,
        offer_tracking_id: selOffer ? String(selOffer.external_offer_id || selOffer.id) : "",
        offer_name: selOffer ? String(selOffer.name || "") : "",
        link_type: document.getElementById("pt-link-type")?.value || "routing",
        link_types: getSelectedComboLinkTypes().length >= 2 ? getSelectedComboLinkTypes() : [],
        link_type_combination: Boolean(document.getElementById("pt-lt-combo")?.checked),
        storage_account_id: selectedStorageFile && selectedStorageFile.account_id ? Number(selectedStorageFile.account_id) : null,
        storage_bucket: selectedStorageFile ? String(selectedStorageFile.bucket || "") : "",
        storage_object: selectedStorageFile ? String(selectedStorageFile.path || "") : "",
        storage_file_url: selectedStorageFile ? String(selectedStorageFile.url || "") : "",
        storage_file_mode: selectedStorageFile ? String(selectedStorageFile.mode || "domain") : "domain",
        redirect_domains: redirDomains,
        redirect_combination: Boolean(document.getElementById("pt-redir-combo")?.checked),
        placeholder_groups: collectPlaceholderGroups(),
        delay_ms: Number(document.getElementById("pt-delay").value || 200),
        concurrency: Number(document.getElementById("pt-conc").value || 6),
        verify_wait_sec: Number(document.getElementById("pt-wait").value || 15),
      };

      btn.disabled = true;
      // Immediately clear previous test results so only the new test is shown & exported
      this.activeRunId = null;
      document.getElementById("pt-run-badge").innerHTML = `<span class="badge badge-purple">Starting...</span>`;
      document.getElementById("pt-run-controls").innerHTML = "";
      document.getElementById("pt-run-summary").innerHTML = `<div class="alert alert-info" style="margin-bottom:0;">${testMode === "office_graph" ? "Queuing Office 365 Graph API test (Mail.Send MIME + auto IMAP Inbox/Spam &amp; SCL check)..." : (testMode === "office" ? "Queuing Office 365 SMTP test using selected existing user(s) &amp; VMTAs (with auto IMAP Inbox/Spam &amp; SCL check)..." : "Queuing new PowerMTA test run...")}</div>`;
      document.getElementById("pt-results-table").innerHTML = `<div style="color:var(--text-muted);padding:14px;">Preparing fresh test results...</div>`;
      document.getElementById("pt-results-table")?.scrollIntoView({ behavior: "smooth", block: "nearest" });

      try {
        if (testMode === "office_graph") {
          const serverIds = Array.from(selectedOfficeServerIds).filter(Boolean);
          if (!selectedOfficeAccountIds.size) throw new Error("Select at least one Office 365 account.");
          if (!serverIds.length) throw new Error("Select at least one PowerMTA server.");
          const visibleUsers = getVisibleOfficeUsers();
          const allSelectedUsers = visibleUsers.filter((u) => selectedOfficeUserIds.has(Number(u.id)));
          const selectedUsers = isSingleEmailTest ? allSelectedUsers.slice(0, 1) : allSelectedUsers;
          const userIds = selectedUsers.map((u) => Number(u.id));
          const activeAccountIds = Array.from(new Set(selectedUsers.map((u) => Number(u.account_id)).filter(Boolean)));
          const effServerIds = isSingleEmailTest
            ? (Array.from(new Set(selectedUsers.map((u) => Number(u.server_id)).filter(Boolean))).length
              ? Array.from(new Set(selectedUsers.map((u) => Number(u.server_id)).filter(Boolean)))
              : serverIds.slice(0, 1))
            : serverIds;
          const warmedSet = getWarmedAccountIdSet();
          const nonWarmedIds = activeAccountIds.filter((aid) => !warmedSet.has(aid));
          if (nonWarmedIds.length) throw new Error(`Only Warmed Up Office accounts can be tested/sent (${nonWarmedIds.map((id) => getOfficeAcctName(id)).join(", ")}).`);
          const domains = Array.from(new Set(selectedUsers.map((u) => String(u.domain || "").toLowerCase()).filter(Boolean)));
          if (!userIds.length) throw new Error("No Office Graph users selected on the checked PowerMTA server(s). Toggle a Warmed Up account/server with users or click '+ Create Users' first.");

          const res = await API.post("/api/office/multi/test-graph", {
            account_ids: activeAccountIds.length ? activeAccountIds : Array.from(selectedOfficeAccountIds),
            server_ids: effServerIds,
            domains,
            user_ids: userIds,
            mailbox_ids: savedMbIds,
            custom_emails: customEmails,
            test_config: commonConfig,
          });
          if (!res.test_run) throw new Error("Graph API test run failed to queue.");
          activeResultAccountFilter = "all";
          const acCnt = res.accounts_used || activeAccountIds.length || 1;
          toast(`${isSingleEmailTest ? "Test Emails (1st user): " : ""}Started Office Graph API test ${res.test_run.run_uid} (${res.users_tested} user(s) · ${acCnt} account${acCnt === 1 ? "" : "s"} · ${res.servers_used || effServerIds.length} server(s))!`);
          await refreshRunPicker(res.test_run.id);
          await loadActiveRunTable();
          startRunnerPolling();
        } else if (testMode === "office") {
          const serverIds = Array.from(selectedOfficeServerIds).filter(Boolean);
          if (!selectedOfficeAccountIds.size) throw new Error("Select at least one Office 365 account.");
          if (!serverIds.length) throw new Error("Select at least one PowerMTA server.");
          const visibleUsers = getVisibleOfficeUsers();
          const allSelectedUsers = visibleUsers.filter((u) => selectedOfficeUserIds.has(Number(u.id)));
          const selectedUsers = isSingleEmailTest ? allSelectedUsers.slice(0, 1) : allSelectedUsers;
          const userIds = selectedUsers.map((u) => Number(u.id));
          const activeAccountIds = Array.from(new Set(selectedUsers.map((u) => Number(u.account_id)).filter(Boolean)));
          const effServerIds = isSingleEmailTest
            ? (Array.from(new Set(selectedUsers.map((u) => Number(u.server_id)).filter(Boolean))).length
              ? Array.from(new Set(selectedUsers.map((u) => Number(u.server_id)).filter(Boolean)))
              : serverIds.slice(0, 1))
            : serverIds;
          const warmedSet = getWarmedAccountIdSet();
          const nonWarmedIds = activeAccountIds.filter((aid) => !warmedSet.has(aid));
          if (nonWarmedIds.length) throw new Error(`Only Warmed Up Office accounts can be tested/sent (${nonWarmedIds.map((id) => getOfficeAcctName(id)).join(", ")}).`);
          const domains = Array.from(new Set(selectedUsers.map((u) => String(u.domain || "").toLowerCase()).filter(Boolean)));
          if (!userIds.length) throw new Error("No Office SMTP users selected on the checked PowerMTA server(s). Toggle a Warmed Up account/server with users or click '+ Create Users' first.");

          const res = await API.post("/api/office/multi/test-existing", {
            account_ids: activeAccountIds.length ? activeAccountIds : Array.from(selectedOfficeAccountIds),
            server_ids: effServerIds,
            domains,
            user_ids: userIds,
            mailbox_ids: savedMbIds,
            custom_emails: customEmails,
            test_config: commonConfig,
          });
          if (!res.test_run) throw new Error("Test run failed to queue.");
          activeResultAccountFilter = "all";
          const acCnt = res.accounts_used || activeAccountIds.length || 1;
          toast(`${isSingleEmailTest ? "Test Emails (1st user): " : ""}Started Office SMTP test ${res.test_run.run_uid} (${res.users_tested} user(s) · ${acCnt} account${acCnt === 1 ? "" : "s"} · ${res.servers_used || effServerIds.length} server(s))!`);
          await refreshRunPicker(res.test_run.id);
          await loadActiveRunTable();
          startRunnerPolling();
        } else {
          const selVmtas = getSelectedPmtaVmtas();
          const effVmtas = isSingleEmailTest ? selVmtas.slice(0, 1) : selVmtas;
          const vmtaIds = effVmtas.map((v) => Number(v.id));
          const serverIds = isSingleEmailTest
            ? Array.from(new Set(effVmtas.map((v) => Number(v.server_id)).filter(Boolean)))
            : getSelectedPmtaServerIds();
          if (!vmtaIds.length) throw new Error("Select at least one VMTA or Domain Route to test.");

          const res = await API.post("/api/tests/runs", {
            name: "",
            scope_type: "vmta",
            scope_filter: {
              server_ids: serverIds,
              vmta_types: pmtaSubScope === "route" ? ["route"] : (pmtaSubScope === "default_route" ? ["default"] : ["default", "route"]),
              vmta_ids: vmtaIds,
              ip_version: ipVersion,
              skip_unhealthy_targets: Boolean(document.getElementById("pt-skip-unhealthy")?.checked),
            },
            mailbox_ids: savedMbIds,
            custom_emails: customEmails,
            config: commonConfig,
          });
          toast(`${isSingleEmailTest ? "Test Emails (1st VMTA): " : ""}Test ${res.run.run_uid} started (${res.run.total_items} tests)!`);
          await refreshRunPicker(res.run.id);
          await loadActiveRunTable();
          startRunnerPolling();
        }
      } catch (err) {
        toast(err.message, "err");
        document.getElementById("pt-run-badge").innerHTML = `<span class="badge badge-red">Error</span>`;
        document.getElementById("pt-run-summary").innerHTML = `<div class="alert alert-danger" style="margin-bottom:0;">${esc(err.message)}</div>`;
        document.getElementById("pt-results-table").innerHTML = "";
      } finally {
        btn.disabled = false;
        if (isOfficeAny(testMode)) updateOfficeLaunchSummary();
      }
    };

    document.getElementById("pt-submit-btn").onclick = () => runPulseTest("all");

    // --- QUICK ACTIONS DROP LIST (Right-Click + Right-Edge FAB + Mobile Sheet) ---
    (() => {
      if (window._ptCtxCleanup) {
        try { window._ptCtxCleanup(); } catch (_) {}
      }
      container.querySelector("#pt-ctx-fab-wrap")?.remove();
      container.querySelector("#pt-ctx-backdrop")?.remove();
      container.querySelector("#pt-ctx-menu")?.remove();

      const fabWrap = document.createElement("div");
      fabWrap.id = "pt-ctx-fab-wrap";
      fabWrap.className = "pt-ctx-fab-wrap";
      fabWrap.innerHTML = `<button type="button" class="pt-ctx-fab" id="pt-ctx-fab-btn" title="Quick Actions (or Right-Click anywhere)" aria-expanded="false">&#9776;</button>`;

      const backdrop = document.createElement("div");
      backdrop.id = "pt-ctx-backdrop";
      backdrop.className = "pt-ctx-backdrop";

      const menu = document.createElement("nav");
      menu.id = "pt-ctx-menu";
      menu.className = "pt-ctx-menu";
      menu.setAttribute("hidden", "");
      menu.innerHTML = `
        <div class="pt-ctx-sheet-handle"></div>
        <button type="button" data-pt-act="send-main">
          <span class="pt-ctx-ico" style="color:#2563eb;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>
          </span>
          <span>Send Drop to Main App</span>
        </button>
        <div class="pt-ctx-divider"></div>
        <button type="button" data-pt-act="test-all">
          <span class="pt-ctx-ico">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          </span>
          <span>Test All</span>
          <span class="pt-ctx-meta" id="pt-ctx-all-cnt"></span>
        </button>
        <button type="button" data-pt-act="test-emails">
          <span class="pt-ctx-ico">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/></svg>
          </span>
          <span>Test Emails</span>
          <span class="pt-ctx-meta" id="pt-ctx-one-lbl">1st VMTA</span>
        </button>
        <div class="pt-ctx-divider"></div>
        <button type="button" data-pt-act="show-mailbox">
          <span class="pt-ctx-ico" style="color:#0284c7;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
          </span>
          <span>Show Mailbox</span>
        </button>
        <button type="button" data-pt-act="show-split">
          <span class="pt-ctx-ico" style="color:#4f46e5;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/></svg>
          </span>
          <span>Show Mailbox &amp; PMTA Monitor</span>
        </button>
        <button type="button" data-pt-act="pmta-mgmt">
          <span class="pt-ctx-ico" style="color:#475569;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </span>
          <span>Pmta Management</span>
        </button>
        <button type="button" data-pt-act="cf-domains">
          <span class="pt-ctx-ico" style="color:#f97316;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>
          </span>
          <span>Domains List (Cloudflare)</span>
        </button>
      `;

      container.appendChild(fabWrap);
      container.appendChild(backdrop);
      container.appendChild(menu);

      const fabBtn = fabWrap.querySelector("#pt-ctx-fab-btn");

      const resolveActiveSeedMailbox = () => {
        const checkedIds = Array.from(container.querySelectorAll(".pt-saved-mb:checked")).map((c) => Number(c.value));
        const imapSeeds = (mailboxes || []).filter((m) => String(m.protocol || "imap").toLowerCase() !== "none");
        for (const cid of checkedIds) {
          const hit = imapSeeds.find((m) => Number(m.id) === cid);
          if (hit) return hit;
        }
        return imapSeeds[0] || null;
      };

      const refreshMenuBadges = () => {
        const allBadge = menu.querySelector("#pt-ctx-all-cnt");
        const oneBadge = menu.querySelector("#pt-ctx-one-lbl");
        if (isOfficeAny(testMode)) {
          const vis = getVisibleOfficeUsers().filter((u) => selectedOfficeUserIds.has(Number(u.id)));
          if (allBadge) allBadge.textContent = `${vis.length} user${vis.length === 1 ? "" : "s"}`;
          if (oneBadge) oneBadge.textContent = "1st user";
        } else {
          const cnt = getSelectedPmtaVmtaIds().length;
          if (allBadge) allBadge.textContent = `${cnt} VMTA${cnt === 1 ? "" : "s"}`;
          if (oneBadge) oneBadge.textContent = "1st VMTA";
        }
      };

      const closeMenu = () => {
        menu.setAttribute("hidden", "");
        backdrop.classList.remove("open");
        fabBtn?.setAttribute("aria-expanded", "false");
      };

      const openMenuAt = (clientX, clientY) => {
        refreshMenuBadges();
        menu.removeAttribute("hidden");
        backdrop.classList.add("open");
        fabBtn?.setAttribute("aria-expanded", "true");
        if (window.innerWidth <= 640) return;
        const mw = menu.offsetWidth || 280;
        const mh = menu.offsetHeight || 250;
        const left = Math.max(8, Math.min(clientX, window.innerWidth - mw - 10));
        const top = Math.max(8, Math.min(clientY, window.innerHeight - mh - 10));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
      };

      const openMenuAtFab = () => {
        if (window.innerWidth <= 640) {
          openMenuAt(0, 0);
          return;
        }
        const rect = fabBtn.getBoundingClientRect();
        const mw = menu.offsetWidth || 285;
        const mh = menu.offsetHeight || 250;
        openMenuAt(rect.left - mw - 10, Math.round(rect.top + rect.height / 2 - mh / 2));
      };

      fabBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (menu.hasAttribute("hidden")) openMenuAtFab();
        else closeMenu();
      });

      backdrop.addEventListener("click", closeMenu);

      const onCtxMenu = (e) => {
        if (e.shiftKey) return;
        if (e.target.closest("#pt-ctx-menu")) return;
        // Let native copy/paste menu work if user right-clicks selected text inside an editable input/textarea
        const editable = e.target.closest("input, textarea, [contenteditable='true']");
        if (editable) {
          const hasSel = (typeof editable.selectionStart === "number" && editable.selectionEnd > editable.selectionStart)
            || Boolean(window.getSelection && String(window.getSelection()).trim());
          if (hasSel) return;
        }
        e.preventDefault();
        e.stopPropagation();
        openMenuAt(e.clientX, e.clientY);
      };
      container.addEventListener("contextmenu", onCtxMenu);

      const onDocClick = (e) => {
        if (menu.hasAttribute("hidden")) return;
        if (e.target.closest("#pt-ctx-menu") || e.target.closest("#pt-ctx-fab-btn")) return;
        closeMenu();
      };
      const onDocKey = (e) => {
        if (e.key === "Escape" && !menu.hasAttribute("hidden")) closeMenu();
      };
      document.addEventListener("click", onDocClick);
      document.addEventListener("keydown", onDocKey);

      window._ptCtxCleanup = () => {
        container.removeEventListener("contextmenu", onCtxMenu);
        document.removeEventListener("click", onDocClick);
        document.removeEventListener("keydown", onDocKey);
      };

      menu.querySelectorAll("button[data-pt-act]").forEach((item) => {
        item.addEventListener("click", () => {
          const act = item.dataset.ptAct;
          closeMenu();
          if (act === "send-main") {
            try {
              const payload = buildEditorMainAppPayload();
              window.sendPulseConfigToMainApp(payload, fabBtn);
            } catch (err) {
              toast(err?.message || "Failed to prepare Main App config", "err");
            }
          } else if (act === "test-all") {
            runPulseTest("all");
          } else if (act === "test-emails") {
            runPulseTest("email");
          } else if (act === "show-mailbox") {
            const mb = resolveActiveSeedMailbox();
            if (!mb) return toast("No active IMAP seed mailbox configured in Mailboxes & Settings.", "err");
            if (typeof window.openPulseMailboxViewer === "function") {
              window.openPulseMailboxViewer(Number(mb.id), { email: mb.email });
            } else {
              toast("Mailbox viewer not loaded.", "err");
            }
          } else if (act === "show-split") {
            const mb = resolveActiveSeedMailbox();
            if (!mb) return toast("No active IMAP seed mailbox configured in Mailboxes & Settings.", "err");
            if (typeof window.openPulseSplitMonitor === "function") {
              window.openPulseSplitMonitor(Number(mb.id), { email: mb.email });
            } else if (typeof window.openPulseMailboxViewer === "function") {
              window.openPulseMailboxViewer(Number(mb.id), { email: mb.email });
            }
          } else if (act === "pmta-mgmt") {
            const selSrvIds = isOfficeAny(testMode)
              ? Array.from(selectedOfficeServerIds).map((x) => Number(x)).filter(Boolean)
              : getSelectedPmtaServerIds();
            const allSrvs = (servers || []).map((s) => ({
              id: Number(s.id),
              name: String(s.name || ("#" + s.id)),
              ip: String(s.main_ip || s.host || ""),
            }));
            if (typeof window.openPulsePmtaManagementModal === "function") {
              window.openPulsePmtaManagementModal({ selectedServerIds: selSrvIds, allServers: allSrvs });
            } else {
              toast("PowerMTA Management modal not loaded.", "err");
            }
          } else if (act === "cf-domains") {
            const selSrvIds = isOfficeAny(testMode)
              ? Array.from(selectedOfficeServerIds).map((x) => Number(x)).filter(Boolean)
              : getSelectedPmtaServerIds();
            let preferredIp = "";
            if (selSrvIds.length) {
              const ref = (servers || []).find((s) => Number(s.id) === selSrvIds[0]);
              if (ref) preferredIp = String(ref.main_ip || ref.host || "").trim();
            }
            const mergeLines = (ta, names) => {
              if (!ta) return;
              const cur = String(ta.value || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
              const seen = new Set(cur.map((x) => x.toLowerCase()));
              const out = [...cur];
              (names || []).forEach((d) => {
                const c = String(d || "").trim().toLowerCase();
                if (c && !seen.has(c)) { seen.add(c); out.push(c); }
              });
              ta.value = out.join("\n");
              ta.dispatchEvent(new Event("input", { bubbles: true }));
            };
            const replaceLines = (ta, names) => {
              if (!ta) return;
              const seen = new Set();
              const out = [];
              (names || []).forEach((d) => {
                const c = String(d || "").trim().toLowerCase();
                if (c && !seen.has(c)) { seen.add(c); out.push(c); }
              });
              ta.value = out.join("\n");
              ta.dispatchEvent(new Event("input", { bubbles: true }));
            };
            if (typeof window.openCloudflareDomainsModal === "function") {
              window.openCloudflareDomainsModal({
                preferredServerIp: preferredIp,
                onInjectRedirect: (names, injectOpts) => {
                  const ta = document.getElementById("pt-redir-domains");
                  if (injectOpts && injectOpts.replace) {
                    replaceLines(ta, names);
                    if (typeof toast === "function") toast(`Replaced [redirect] with ${names.length} domain(s)`, "ok");
                  } else {
                    mergeLines(ta, names);
                    if (typeof toast === "function") toast(`Added ${names.length} domain(s) to [redirect]`, "ok");
                  }
                },
                onInjectPlaceholder: (names) => {
                  const ta = document.getElementById("pt-ph-textarea");
                  mergeLines(ta, names);
                  if (typeof toast === "function") toast(`Added ${names.length} domain(s) to Placeholder`, "ok");
                },
              });
            } else {
              toast("Cloudflare Domains popup not loaded. Please refresh (Ctrl+F5).", "err");
            }
          }
        });
      });
    })();

    const startRunnerPolling = () => {
      if (renderGen !== this._runnerRenderGen) return;
      this.stopTimers();
      if (!this.activeRunId) return;
      if (lastLoadedRun && String(lastLoadedRun.id) === String(this.activeRunId) && !isRunActiveForPolling(lastLoadedRun, lastLoadedItems)) {
        return;
      }
      this.runnerPollTimer = setInterval(() => {
        if (renderGen !== this._runnerRenderGen) {
          this.stopTimers();
          return;
        }
        if (App.currentPage === "runner" && this.activeRunId && !document.hidden) {
          loadActiveRunTable();
        }
      }, 3500);
    };
    this._loadActiveRunFn = loadActiveRunTable;
    this._resumeRunnerPollFn = async () => {
      if (renderGen !== this._runnerRenderGen) return;
      if (this.activeRunId) {
        await loadActiveRunTable();
        startRunnerPolling();
      }
    };
    this._switchRunnerModeFn = (m) => {
      if (renderGen !== this._runnerRenderGen) return;
      if (m && typeof setMode === "function") setMode(m);
    };
    if (!this._visListenerBound) {
      this._visListenerBound = true;
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden && App.currentPage === "runner" && this.activeRunId && this.runnerPollTimer) {
          if (typeof this._loadActiveRunFn === "function") this._loadActiveRunFn();
        }
      });
    }
    await loadAllOfficeData({
      prefetchedDomains: bootstrapOfficeDomains,
      prefetchedUsers: bootstrapOfficeUsers,
    });
    if (renderGen !== this._runnerRenderGen) return;
    await loadActiveRunTable(true);
    if (renderGen !== this._runnerRenderGen) return;
    startRunnerPolling();
  },

  async controlRun(runId, action) {
    try {
      await API.post(`/api/tests/runs/${runId}/${action}`, {});
      toast(`Run #${runId} ${action}d.`);
      if (typeof this._resumeRunnerPollFn === "function") this._resumeRunnerPollFn();
    } catch (err) {
      toast(err.message, "err");
    }
  },

  async verifyRun(runId) {
    try {
      toast("Checking PowerMTA accounting logs & IMAP mailboxes...");
      const res = await API.post(`/api/tests/runs/${runId}/verify`, {});
      toast(`Updated ${res.accounting_updates} DSN(s), verified ${res.mailbox_verified} mailbox receipt(s).`);
      if (typeof this._resumeRunnerPollFn === "function") this._resumeRunnerPollFn();
    } catch (err) {
      toast(err.message, "err");
    }
  },

  /* =========================================================================
     2. DASHBOARD & CHARTS
     ========================================================================= */
  async renderDashboard(container) {
    this.stopTimers();
    const serversRes = await API.get("/api/infrastructure/servers");
    const servers = serversRes.servers || [];
    const f = this.dashFilters;

    container.innerHTML = `
      <div class="card">
        <div class="filter-bar" style="margin-bottom:0;">
          <div class="field"><label>Date From</label><input type="date" id="df-from" value="${esc(f.date_from || "")}"></div>
          <div class="field"><label>Date To</label><input type="date" id="df-to" value="${esc(f.date_to || "")}"></div>
          <div class="field"><label>Server</label>
            <select id="df-server">
              <option value="">All Servers</option>
              ${servers.map((s) => `<option value="${s.id}" ${String(f.server_id || "") === String(s.id) ? "selected" : ""}>${esc(s.name)} (${esc(s.main_ip)})</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>IP / VMTA</label><input type="text" id="df-ip" placeholder="Filter IP..." value="${esc(f.ip || "")}"></div>
          <div class="field"><label>Status</label>
            <select id="df-status">
              <option value="">All Statuses</option>
              ${Object.entries(STATUS_META).slice(0, 11).map(([k, v]) => `<option value="${k}" ${f.status === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}
            </select>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-primary" id="df-apply">Apply</button>
            <button class="btn btn-ghost" id="df-reset">Reset</button>
            <button class="btn btn-success" id="df-export">Export Excel</button>
          </div>
        </div>
      </div>

      <div id="dash-kpis" class="grid grid-6" style="margin-bottom:18px;"></div>

      <div class="grid grid-2">
        <div class="card"><div class="card-header"><div class="card-title">Performance Over Time</div></div><div class="chart-box"><canvas id="chart-over-time"></canvas></div></div>
        <div class="card"><div class="card-header"><div class="card-title">Status &amp; Error Distribution</div></div><div class="chart-box"><canvas id="chart-status-dist"></canvas></div></div>
        <div class="card"><div class="card-header"><div class="card-title">Delivery Success by Server</div></div><div class="chart-box"><canvas id="chart-by-server"></canvas></div></div>
        <div class="card"><div class="card-header"><div class="card-title">Bounce &amp; Error Rate by Server (%)</div></div><div class="chart-box"><canvas id="chart-bounce-server"></canvas></div></div>
        <div class="card"><div class="card-header"><div class="card-title">Delivery by VMTA (Top 15)</div></div><div class="chart-box"><canvas id="chart-by-vmta"></canvas></div></div>
        <div class="card"><div class="card-header"><div class="card-title">Delivery by IP (Top 15)</div></div><div class="chart-box"><canvas id="chart-by-ip"></canvas></div></div>
      </div>
    `;

    const loadData = async () => {
      const qs = new URLSearchParams();
      Object.entries(this.dashFilters).forEach(([k, v]) => { if (v) qs.set(k, v); });
      const data = await API.get(`/api/dashboard?${qs.toString()}`);
      const inf = data.infrastructure || {};
      const k = data.kpi || {};
      const totalErrors = (k.smtp_rejections || 0) + (k.connection_failures || 0) + (k.auth_failures || 0) + (k.timeouts || 0) + (k.dns_failures || 0) + (k.unknown_errors || 0);

      document.getElementById("dash-kpis").innerHTML = `
        <div class="kpi-card"><div class="kpi-label">PowerMTA Servers</div><div class="kpi-value">${fmtNum(inf.total_servers)}</div><div class="kpi-sub">${fmtNum(inf.total_routes)} routes · ${fmtNum(inf.total_office_accounts)} Office</div></div>
        <div class="kpi-card"><div class="kpi-label">Total VMTAs</div><div class="kpi-value">${fmtNum(inf.total_vmtas)}</div><div class="kpi-sub">${fmtNum(inf.default_vmtas)} def · ${fmtNum(inf.route_vmtas)} rte</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Tests</div><div class="kpi-value">${fmtNum(k.total_tests)}</div><div class="kpi-sub">${fmtNum(k.pending_tests)} pending</div></div>
        <div class="kpi-card kpi-green" title="Verified Rate = Verified Deliveries ÷ Total Tests · Inbox Rate = Inbox ÷ Verified Deliveries"><div class="kpi-label">Inbox / Verified</div><div class="kpi-value">${fmtNum(k.inbox_deliveries)} / ${fmtNum(k.successful_deliveries)}</div><div class="kpi-sub">Verified/Total: ${fmtPct(k.success_rate)} · Inbox/Ver: ${fmtPct((k.successful_deliveries || 0) > 0 ? ((k.inbox_deliveries || 0) / k.successful_deliveries) * 100 : 0)}</div></div>
        <div class="kpi-card kpi-blue"><div class="kpi-label">SMTP Accepted</div><div class="kpi-value">${fmtNum(k.smtp_accepted)}</div><div class="kpi-sub">Spam: ${fmtNum(k.spam_placements)}</div></div>
        <div class="kpi-card kpi-red"><div class="kpi-label">Bounces / Errors</div><div class="kpi-value">${fmtNum(k.bounces)} / ${fmtNum(totalErrors)}</div><div class="kpi-sub">Bounce Rate: ${fmtPct(k.bounce_rate)}</div></div>
      `;
      Charts.renderDashboardCharts(data.charts || {});
    };

    document.getElementById("df-apply").onclick = () => {
      this.dashFilters = {
        date_from: document.getElementById("df-from").value,
        date_to: document.getElementById("df-to").value,
        server_id: document.getElementById("df-server").value,
        ip: document.getElementById("df-ip").value,
        status: document.getElementById("df-status").value,
      };
      loadData().catch((e) => toast(e.message, "err"));
    };
    document.getElementById("df-reset").onclick = () => { this.dashFilters = {}; this.renderDashboard(container); };
    document.getElementById("df-export").onclick = () => {
      const qs = new URLSearchParams({ report_type: "all" });
      Object.entries(this.dashFilters).forEach(([k, v]) => { if (v) qs.set(k, v); });
      window.open(`/api/reports/excel?${qs.toString()}`, "_blank");
    };
    await loadData();
  },

  /* =========================================================================
     3. SERVERS & IP PERFORMANCE
     ========================================================================= */
  async renderInfrastructure(container) {
    this.stopTimers();
    const res = await API.get("/api/infrastructure/servers");
    const servers = res.servers || [];

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div><div class="card-title">PowerMTA Servers</div><div class="card-sub">Expand any server to inspect its default IPs, blacklists, and domain routes</div></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" id="infra-scan-rbls">Check Server IP Blacklists</button>
            <button class="btn btn-ghost btn-sm" onclick="PagesCore.renderInfrastructure(document.getElementById('page-content'))">Refresh</button>
          </div>
        </div>
        <div id="srv-tree">
          ${servers.map((s) => {
            const p = s.perf || {};
            return `
              <div class="srv-card" id="srv-card-${s.id}">
                <div class="srv-head" onclick="PagesCore.toggleServer(${s.id})">
                  <div>
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                      <b style="font-size:15px;">${esc(s.name)}</b>
                      <span class="mono" style="color:var(--info);">${esc(s.main_ip)}</span>
                      ${statusBadge(s.status)}
                      <span class="infra-ip-hbadge" data-ip="${esc(s.main_ip)}">${healthBadgeHtml("ip", s.main_ip)}</span>
                    </div>
                    <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">
                      ${s.default_vmta_count} default IPs · ${s.route_vmta_count} routes · ${s.ip_count} unique IPs
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;" onclick="event.stopPropagation()">
                    <div style="text-align:right;font-size:12px;">
                      <div>Tests: <b>${fmtNum(p.total_tests)}</b> · Success: <b style="color:var(--success);">${fmtPct(p.success_pct)}</b></div>
                      <div style="color:var(--text-muted);">Bounces: ${fmtNum(p.bounces)} · Errors: ${fmtNum(p.smtp_errors)}</div>
                    </div>
                    <button class="btn btn-ghost btn-sm" onclick="PagesCore.probeServer(${s.id})">Probe PMTA</button>
                    <button class="btn btn-primary btn-sm" onclick="App.go('runner', {mode:'pmta', scope_type:'full', server_id:${s.id}})">Test Server</button>
                    <button class="btn btn-ghost btn-sm" onclick="PagesCore.toggleServer(${s.id})">Expand</button>
                  </div>
                </div>
                <div class="srv-body hidden" id="srv-body-${s.id}"></div>
              </div>
            `;
          }).join("")}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div><div class="card-title">Tested IP &amp; VMTA Performance</div></div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input type="text" id="ip-perf-q" placeholder="Filter IP..." style="width:170px;">
            <select id="ip-perf-sort" style="width:185px;">
              <option value="total_tests">Most Tested</option>
              <option value="success_pct_asc">Lowest Success % First</option>
              <option value="success_pct_desc">Highest Success % First</option>
              <option value="bounces">Most Bounces</option>
              <option value="errors">Most SMTP Errors</option>
              <option value="last_test">Most Recent Test</option>
            </select>
            <button class="btn btn-primary btn-sm" id="ip-perf-go">Filter</button>
            <button class="btn btn-ghost btn-sm" id="ip-perf-scan-rbls">Scan Listed IPs</button>
            <a class="btn btn-success btn-sm" href="/api/reports/excel?report_type=ip" target="_blank">Export Excel</a>
          </div>
        </div>
        <div id="ip-perf-table"></div>
      </div>
    `;

    let latestPerfRows = [];
    const repaintInfraBadges = () => {
      document.querySelectorAll(".infra-ip-hbadge").forEach((el) => {
        el.innerHTML = healthBadgeHtml("ip", el.dataset.ip || "");
      });
      document.querySelectorAll(".infra-dom-hbadge").forEach((el) => {
        el.innerHTML = healthBadgeHtml("domain", el.dataset.domain || "");
      });
    };

    const scanInfraHealth = async (ips, domains = [], btn = null, origLabel = "") => {
      if (!ips.length && !domains.length) return toast("No IPs/domains to scan.", "err");
      if (btn) { btn.disabled = true; btn.textContent = "Scanning..."; }
      try {
        const res = await API.post("/api/intel/health-check", { ips, domains, force: false });
        Object.assign(window._healthCache.ips, res.ips || {});
        Object.assign(window._healthCache.domains, res.domains || {});
        repaintInfraBadges();
        const s = res.ip_summary || {};
        toast(`Scanned ${s.total || 0} IP(s): ${s.clean || 0} clean, ${s.warn || 0} rDNS warn, ${s.listed || 0} blacklisted.`);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origLabel; }
      }
    };

    document.getElementById("infra-scan-rbls").onclick = () => {
      const ips = servers.map((s) => s.main_ip).filter(Boolean);
      scanInfraHealth(ips, [], document.getElementById("infra-scan-rbls"), "Check Server IP Blacklists");
    };

    document.getElementById("ip-perf-scan-rbls").onclick = () => {
      const ips = Array.from(new Set(latestPerfRows.map((r) => r.sending_ip).filter(Boolean))).slice(0, 50);
      scanInfraHealth(ips, [], document.getElementById("ip-perf-scan-rbls"), "Scan Listed IPs");
    };

    const loadIpPerf = async () => {
      const qs = new URLSearchParams({
        sort: document.getElementById("ip-perf-sort").value,
        ip: document.getElementById("ip-perf-q").value.trim(),
      });
      const data = await API.get(`/api/infrastructure/ip-performance?${qs.toString()}`);
      const rows = data.rows || [];
      latestPerfRows = rows;
      document.getElementById("ip-perf-table").innerHTML = rows.length ? `
        <div class="table-wrap"><table>
          <thead><tr><th>IP Address</th><th>RBL / rDNS</th><th>Server</th><th>VMTA</th><th>Type</th><th>Tests</th><th>Delivered</th><th>Bounces</th><th>Errors</th><th>Success %</th><th>Last Test</th><th>Latest Status &amp; Response</th></tr></thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td class="mono"><b>${esc(r.sending_ip)}</b></td>
                <td><span class="infra-ip-hbadge" data-ip="${esc(r.sending_ip)}">${healthBadgeHtml("ip", r.sending_ip) || `<span style="color:var(--text-muted);font-size:11px;">—</span>`}</span></td>
                <td>${esc(r.server_name)}</td>
                <td class="mono truncate" title="${esc(r.vmta_name)}">${esc(r.vmta_name)}</td>
                <td><span class="badge badge-gray">${esc(r.vmta_type)}</span></td>
                <td>${r.total_tests}</td>
                <td style="color:var(--success);font-weight:600;">${r.delivered}</td>
                <td style="color:var(--danger);font-weight:600;">${r.bounces}</td>
                <td style="color:var(--warning);font-weight:600;">${r.smtp_errors}</td>
                <td><b>${fmtPct(r.success_pct)}</b></td>
                <td>${fmtDate(r.last_test_at)}</td>
                <td>${statusBadge(r.latest_status)} <div class="mono truncate" style="max-width:220px;color:var(--text-muted);font-size:11px;" title="${esc(r.latest_response)}">${esc(r.latest_response || "—")}</div></td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>` : `<div style="color:var(--text-muted);">No tested IPs yet.</div>`;
    };

    document.getElementById("ip-perf-go").onclick = loadIpPerf;
    document.getElementById("ip-perf-sort").onchange = loadIpPerf;
    await loadIpPerf();
  },

  async probeServer(serverId) {
    try {
      toast("Probing PowerMTA server over SSH...");
      const res = await API.get(`/api/infrastructure/servers/${serverId}/probe`);
      const p = res.probe || {};
      openDrawer(`PMTA Probe — ${res.server_name}`, `
        <div style="margin-bottom:12px;">${statusBadge(p.ok ? "healthy" : "critical")} <span style="margin-left:8px;color:var(--text-muted);">Latency: ${p.latency_ms}ms · SMTP 2525: ${p.smtp_listener_up ? "UP" : "DOWN"}</span></div>
        <div class="log-pre">${esc(p.raw || p.error || "No output")}</div>
      `);
    } catch (err) {
      toast(err.message, "err");
    }
  },

  async toggleServer(serverId) {
    const body = document.getElementById(`srv-body-${serverId}`);
    if (!body) return;
    if (!body.classList.contains("hidden")) {
      body.classList.add("hidden");
      return;
    }
    body.classList.remove("hidden");
    await this.loadServerVmtas(serverId, "default", "");
  },

  async loadServerVmtas(serverId, vmtaType = "default", search = "") {
    const body = document.getElementById(`srv-body-${serverId}`);
    body.innerHTML = `<div style="padding-top:12px;color:var(--text-muted);">Loading VMTAs...</div>`;
    try {
      const qs = new URLSearchParams({ vmta_type: vmtaType, search, limit: "1000" });
      const res = await API.get(`/api/infrastructure/servers/${serverId}/vmtas?${qs.toString()}`);
      const vmtas = (res.vmtas || []).filter((v) => {
        const vt = String(v.vmta_type || "").toLowerCase();
        return vmtaType === "smtp" || (vt !== "smtp" && vt !== "oauth2" && vt !== "oath2" && vt !== "oauth2-gmail" && vt !== "relay");
      });
      body.innerHTML = `
        <div style="display:flex;gap:8px;align-items:center;padding:12px 0;flex-wrap:wrap;">
          <select id="sv-type-${serverId}" style="width:150px;" onchange="PagesCore.loadServerVmtas(${serverId}, this.value, document.getElementById('sv-q-${serverId}').value)">
            <option value="default" ${vmtaType === "default" ? "selected" : ""}>Default IPs</option>
            <option value="route" ${vmtaType === "route" ? "selected" : ""}>Domain Routes</option>
            <option value="default,route" ${(vmtaType === "default,route" || vmtaType === "all") ? "selected" : ""}>Default + Routes</option>
          </select>
          <input type="text" id="sv-q-${serverId}" value="${esc(search)}" placeholder="Search IP, VMTA, domain..." style="width:240px;">
          <button class="btn btn-ghost btn-sm" onclick="PagesCore.loadServerVmtas(${serverId}, document.getElementById('sv-type-${serverId}').value, document.getElementById('sv-q-${serverId}').value)">Filter</button>
          <button class="btn btn-primary btn-sm" id="sv-scan-${serverId}">Check IP Blacklists &amp; DNS</button>
        </div>
        <div class="table-wrap" style="max-height:360px;overflow-y:auto;"><table>
          <thead><tr><th>VMTA Name</th><th>Sending IP</th><th>Health</th><th>Type</th><th>Domain</th><th>Tests</th><th>Delivered</th><th>Bounces</th><th>Success %</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${vmtas.map((v) => {
              const p = v.perf || {};
              const domVal = (v.domain || "").includes(".") ? v.domain : "";
              return `
                <tr>
                  <td class="mono truncate" title="${esc(v.vmta_name)}">${esc(v.vmta_name)}</td>
                  <td class="mono">${esc(v.ip)}</td>
                  <td>
                    <span class="infra-ip-hbadge" data-ip="${esc(v.ip)}">${healthBadgeHtml("ip", v.ip)}</span>
                    ${domVal ? `<span class="infra-dom-hbadge" data-domain="${esc(domVal)}">${healthBadgeHtml("domain", domVal)}</span>` : ""}
                  </td>
                  <td><span class="badge badge-gray">${esc(v.vmta_type)}</span></td>
                  <td class="mono truncate">${esc(v.domain || v.rdns)}</td>
                  <td>${p.total_tests || 0}</td>
                  <td style="color:var(--success);">${p.delivered || 0}</td>
                  <td style="color:var(--danger);">${p.bounces || 0}</td>
                  <td><b>${fmtPct(p.success_pct)}</b></td>
                  <td>${statusBadge(p.last_status || "untested")}</td>
                  <td><button class="btn btn-ghost btn-sm" onclick="App.go('runner', {mode:'pmta', scope_type:'vmta', server_id:${serverId}, vmta_id:${v.id}})">Test</button></td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table></div>
      `;
      document.getElementById(`sv-scan-${serverId}`)?.addEventListener("click", async (ev) => {
        const b = ev.currentTarget;
        const ips = Array.from(new Set(vmtas.map((v) => v.ip).filter(Boolean))).slice(0, 50);
        const doms = Array.from(new Set(vmtas.map((v) => v.domain).filter((d) => d && d.includes(".")))).slice(0, 50);
        b.disabled = true;
        b.textContent = "Scanning...";
        try {
          const hres = await API.post("/api/intel/health-check", { ips, domains: doms, force: false });
          Object.assign(window._healthCache.ips, hres.ips || {});
          Object.assign(window._healthCache.domains, hres.domains || {});
          body.querySelectorAll(".infra-ip-hbadge").forEach((el) => { el.innerHTML = healthBadgeHtml("ip", el.dataset.ip || ""); });
          body.querySelectorAll(".infra-dom-hbadge").forEach((el) => { el.innerHTML = healthBadgeHtml("domain", el.dataset.domain || ""); });
          const s = hres.ip_summary || {};
          toast(`Scanned ${s.total || 0} IP(s): ${s.clean || 0} clean, ${s.warn || 0} rDNS warn, ${s.listed || 0} blacklisted.`);
        } catch (err) {
          toast(err.message, "err");
        } finally {
          b.disabled = false;
          b.textContent = "Check IP Blacklists & DNS";
        }
      });
    } catch (err) {
      body.innerHTML = `<div class="alert alert-danger" style="margin-top:12px;">${esc(err.message)}</div>`;
    }
  },
};
