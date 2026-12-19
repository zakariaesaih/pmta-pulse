/* PMTA Pulse — Office 365 Warmup Command Center (Unified Board + Focused 4-Tab Tenant Console) */
(function () {
  "use strict";
  if (typeof window.PagesOffice === "undefined") return;

  const PO = window.PagesOffice;
  const origRender = PO.render.bind(PO);
  const origRenderAuto = PO._renderAutoWarmupTab.bind(PO);
  const origStopPoll = PO._stopAutoPoll ? PO._stopAutoPoll.bind(PO) : () => {};

  // Command Center persistent UI state
  PO.ccView = PO.ccView || "board";          // "board" | "detail"
  PO.ccFilter = PO.ccFilter || "all";        // "all" | "running" | "in_warmup" | "attention" | "warmed_up" | "paused"
  PO.ccSearch = PO.ccSearch || "";
  PO.ccSort = PO.ccSort || "priority";       // "priority" | "sent_today" | "total_sent" | "name"
  PO.ccDetailTab = PO.ccDetailTab || "live"; // "live" | "schedule" | "gate" | "message"
  PO.ccRailSearch = PO.ccRailSearch || "";
  if (typeof PO.ccShowWarmedUp !== "boolean") PO.ccShowWarmedUp = false;
  PO.ccTrackerFilter = PO.ccTrackerFilter || "all";
  PO.ccTrackerSearch = PO.ccTrackerSearch || "";
  PO._ccOpenMenuId = null;
  PO._ccBoardPollTimer = null;

  const FULL_PRESETS = [
    { key: "safe6",  label: "Safe 6-Day (1k → 8k)",    start: 1000, mode: "double",   mult: 2.0, step: 0,    cap: 8000,  days: 6, maxU: 800 },
    { key: "gentle", label: "Gentle 8-Day (500 → 5k)", start: 500,  mode: "multiply", mult: 1.5, step: 0,    cap: 5000,  days: 8, maxU: 500 },
    { key: "fast4",  label: "Fast 4-Day (2k → 10k)",   start: 2000, mode: "double",   mult: 2.0, step: 0,    cap: 10000, days: 4, maxU: 800 },
    { key: "scale",  label: "Scale 6-Day (2k → 12k)",  start: 2000, mode: "add",      mult: 1.5, step: 2000, cap: 12000, days: 6, maxU: 1000 },
  ];

  function ensureCCStyles() {
    if (document.getElementById("ow-cc-styles")) return;
    const st = document.createElement("style");
    st.id = "ow-cc-styles";
    st.textContent = `
/* ── Office Warmup Command Center ── */
.ow-cc-shell{max-width:1440px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
.ow-cc-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px}
.ow-cc-kpi{
  text-align:left;background:var(--bg-card);border:1px solid var(--border);border-radius:12px;
  padding:11px 13px;display:flex;flex-direction:column;gap:3px;cursor:pointer;
  transition:border-color .14s,transform .12s,box-shadow .14s;font-family:inherit;color:var(--text);min-width:0;
}
.ow-cc-kpi:hover{border-color:var(--accent);transform:translateY(-1px)}
.ow-cc-kpi.active{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.ow-cc-kpi-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;font-weight:600;color:var(--text-muted)}
.ow-cc-kpi-val{font-size:20px;font-weight:800;line-height:1.15;font-variant-numeric:tabular-nums}
.ow-cc-kpi-sub{font-size:11px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

@keyframes owCcPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(1.25)}}
.ow-cc-live-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--accent);animation:owCcPulse 1.4s ease-in-out infinite;flex-shrink:0}
.ow-cc-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex-shrink:0}

.ow-cc-tabs-bar{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  border-bottom:1px solid var(--border);padding-bottom:9px;flex-wrap:wrap;
}
.ow-cc-view-sw{display:inline-flex;align-items:center;gap:4px;background:var(--bg-input);border:1px solid var(--border);border-radius:9px;padding:3px}
.ow-cc-view-btn{
  border:none;background:transparent;color:var(--text-muted);font-size:12px;font-weight:600;
  padding:5px 10px;border-radius:6px;cursor:pointer;font-family:inherit;transition:all .14s;white-space:nowrap;
}
.ow-cc-view-btn:hover{color:var(--text)}
.ow-cc-view-btn.active{background:var(--accent);color:#fff}

/* Pills */
.ow-cc-pill{
  display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;
  font-size:11px;font-weight:700;line-height:1.3;white-space:nowrap;border:1px solid transparent;
}
.ow-cc-pill.live{background:rgba(59,130,246,0.14);color:var(--accent);border-color:rgba(59,130,246,0.34)}
.ow-cc-pill.ok{background:rgba(34,197,94,0.14);color:var(--success);border-color:rgba(34,197,94,0.32)}
.ow-cc-pill.warn{background:rgba(245,158,11,0.15);color:var(--warning);border-color:rgba(245,158,11,0.38)}
.ow-cc-pill.err{background:rgba(239,68,68,0.14);color:var(--danger);border-color:rgba(239,68,68,0.35)}
.ow-cc-pill.muted{background:rgba(148,163,184,0.12);color:var(--text-muted);border-color:var(--border)}
.ow-cc-burn-btn{cursor:pointer;font-family:inherit;transition:filter .12s}
.ow-cc-burn-btn:hover{filter:brightness(1.1)}

/* Board Card & Grid */
.ow-cc-card{background:var(--bg-card);border:1px solid var(--border);border-radius:14px;overflow:visible}
.ow-cc-toolbar{
  padding:12px 14px;border-bottom:1px solid var(--border);
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
}
.ow-cc-filters{display:flex;align-items:center;gap:6px;overflow-x:auto;max-width:100%;padding-bottom:2px}
.ow-cc-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ow-cc-thead{
  display:grid;grid-template-columns:minmax(220px,3fr) minmax(260px,4fr) minmax(210px,3fr) minmax(175px,2fr);
  gap:12px;padding:9px 14px;background:var(--bg-input);border-bottom:1px solid var(--border);
  font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--text-muted);
}
.ow-cc-row{
  display:grid;grid-template-columns:minmax(220px,3fr) minmax(260px,4fr) minmax(210px,3fr) minmax(175px,2fr);
  gap:12px;padding:13px 14px;border-bottom:1px solid var(--border);align-items:center;transition:background .12s;
}
.ow-cc-row:last-child{border-bottom:none}
.ow-cc-row:hover{background:rgba(59,130,246,0.035)}
.ow-cc-row.is-paused{opacity:.78;background:rgba(239,68,68,0.025)}
.ow-cc-acc-btn{
  border:none;background:none;padding:0;margin:0;color:var(--text);font-size:14px;font-weight:800;
  cursor:pointer;font-family:inherit;text-align:left;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.ow-cc-acc-btn:hover{color:var(--accent);text-decoration:underline}
.ow-cc-submeta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--text-muted);margin-top:3px}

/* Mini Live Stage Stepper */
.ow-cc-stepper{display:flex;flex-direction:column;gap:5px;min-width:0}
.ow-cc-steps{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.ow-cc-step{
  display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:6px;
  font-size:10.5px;font-weight:700;border:1px solid var(--border);background:var(--bg-input);color:var(--text-muted);
}
.ow-cc-step.done{background:rgba(34,197,94,0.13);color:var(--success);border-color:rgba(34,197,94,0.3)}
.ow-cc-step.cur{background:rgba(59,130,246,0.15);color:var(--accent);border-color:rgba(59,130,246,0.38)}
.ow-cc-pbar{height:6px;border-radius:999px;background:var(--bg-input);border:1px solid var(--border);overflow:hidden;flex:1}
.ow-cc-pfill{height:100%;border-radius:999px;background:var(--accent);transition:width .3s ease}
.ow-cc-pfill.ok{background:var(--success)}
.ow-cc-pfill.warn{background:var(--warning)}

/* Sparkline */
.ow-cc-spark{display:flex;align-items:flex-end;gap:3px;height:28px;flex-shrink:0}
.ow-cc-sbar{width:8px;border-radius:3px 3px 0 0;background:var(--accent);transition:opacity .12s;min-height:3px}
.ow-cc-sbar.zero{background:var(--border);opacity:.55}

/* Row Actions & Safe Overflow Menu */
.ow-cc-acts{display:flex;align-items:center;justify-content:flex-end;gap:6px;position:relative;flex-wrap:wrap}
.ow-cc-menu{
  position:absolute;right:0;top:calc(100% + 5px);z-index:1200;min-width:195px;
  background:var(--bg-card);border:1px solid var(--border);border-radius:11px;
  box-shadow:0 12px 30px rgba(0,0,0,0.28);padding:5px;display:flex;flex-direction:column;gap:2px;
}
.ow-cc-menu button{
  width:100%;text-align:left;border:none;background:transparent;color:var(--text);
  padding:7px 10px;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;
  display:flex;align-items:center;gap:7px;
}
.ow-cc-menu button:hover{background:var(--bg-input)}
.ow-cc-menu button.ok{color:var(--success)}
.ow-cc-menu button.warn{color:var(--warning)}
.ow-cc-menu button.err{color:var(--danger)}
.ow-cc-menu-sep{height:1px;background:var(--border);margin:3px 4px}

/* ── Focused Split-Pane Tenant Console ── */
.ow-cc-split{display:grid;grid-template-columns:255px minmax(0,1fr);gap:14px;align-items:start}
.ow-cc-rail{
  background:var(--bg-card);border:1px solid var(--border);border-radius:14px;overflow:hidden;
  position:sticky;top:14px;
}
.ow-cc-rail-hd{padding:10px;border-bottom:1px solid var(--border)}
.ow-cc-rail-list{padding:6px;max-height:620px;overflow-y:auto;display:flex;flex-direction:column;gap:3px}
.ow-cc-rail-item{
  width:100%;text-align:left;padding:8px 10px;border-radius:9px;border:1px solid transparent;
  background:transparent;color:var(--text);cursor:pointer;font-family:inherit;
  display:flex;align-items:center;justify-content:space-between;gap:8px;transition:all .12s;
}
.ow-cc-rail-item:hover{background:var(--bg-input)}
.ow-cc-rail-item.active{background:var(--accent-soft);border-color:rgba(59,130,246,0.42)}
.ow-cc-console{background:var(--bg-card);border:1px solid var(--border);border-radius:14px;overflow:hidden;min-width:0}
.ow-cc-chead{
  padding:14px 16px;border-bottom:1px solid var(--border);
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
}
.ow-cc-cacts{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ow-cc-itabs{
  display:flex;align-items:center;gap:4px;padding:0 14px;background:var(--bg-input);
  border-bottom:1px solid var(--border);overflow-x:auto;white-space:nowrap;
}
.ow-cc-itab{
  border:none;border-bottom:2px solid transparent;background:transparent;color:var(--text-muted);
  padding:10px 12px;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit;transition:all .14s;
}
.ow-cc-itab:hover{color:var(--text)}
.ow-cc-itab.active{color:var(--accent);border-bottom-color:var(--accent)}
.ow-cc-ibody{padding:14px 16px}
.ow-cc-pane{display:none;flex-direction:column;gap:14px}
.ow-cc-pane.active{display:flex}
.ow-cc-presets-bar{
  display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:10px 12px;
  border-radius:11px;background:var(--bg-input);border:1px solid var(--border);
}
.ow-cc-live-card{
  padding:13px 14px;border-radius:12px;background:var(--bg-input);border:1px solid var(--border);
  display:flex;flex-direction:column;gap:10px;
}
.ow-cc-save-foot{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:11px 16px;border-top:1px solid var(--border);background:var(--bg-input);
}
.ow-cc-mobile-sw{display:none}
.ow-cc-modal-bg{
  position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,0.55);
  display:flex;align-items:center;justify-content:center;padding:16px;
}
.ow-cc-modal{
  width:100%;max-width:560px;background:var(--bg-card);border:1px solid var(--border);
  border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,0.38);overflow:hidden;
}

@media (max-width: 1120px){
  .ow-cc-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}
  .ow-cc-thead{display:none}
  .ow-cc-row{grid-template-columns:1fr;gap:10px}
  .ow-cc-acts{justify-content:flex-start}
  .ow-cc-split{grid-template-columns:1fr}
  .ow-cc-rail{display:none}
  .ow-cc-mobile-sw{display:flex;align-items:center;gap:8px}
}
@media (max-width: 640px){
  .ow-cc-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ow-cc-chead,.ow-cc-ibody{padding:12px}
}
`;
    document.head.appendChild(st);
  }

  function _stopAllPolls() {
    origStopPoll();
    if (PO._ccBoardPollTimer) {
      clearTimeout(PO._ccBoardPollTimer);
      PO._ccBoardPollTimer = null;
    }
  }
  PO._stopAutoPoll = _stopAllPolls;

  function _nextUtcCountdown(hourUtc) {
    if (hourUtc == null || Number.isNaN(Number(hourUtc))) return "Not scheduled";
    const h = Math.max(0, Math.min(23, Number(hourUtc)));
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, 0, 0));
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const diffMin = Math.max(1, Math.round((next.getTime() - now.getTime()) / 60000));
    const dh = Math.floor(diffMin / 60);
    const dm = diffMin % 60;
    const isToday = next.getUTCDate() === now.getUTCDate();
    const hh = String(h).padStart(2, "0") + ":00 UTC";
    return `${isToday ? "Today" : "Tomorrow"} ${hh} (in ${dh > 0 ? `${dh}h ` : ""}${dm}m)`;
  }

  function _deriveStageIndex(stageText, pct) {
    const s = String(stageText || "").toLowerCase();
    const p = Number(pct || 0);
    if (p >= 100 || s.includes("complet")) return 3;
    if (s.includes("sending") || s.includes("batch") || p >= 60) return 2;
    if (s.includes("inbox") || s.includes("imap") || s.includes("pre-test") || s.includes("attempt") || s.includes("probe") || p >= 12) return 1;
    return 0;
  }

  function _renderMiniStepperHtml(stageText, pct) {
    const idx = _deriveStageIndex(stageText, pct);
    const p = Math.max(4, Math.min(100, Number(pct || 0)));
    const steps = ["Domain", "IMAP Gate", "Sending", "Done"];
    return `
      <div class="ow-cc-stepper">
        <div class="ow-cc-steps">
          ${steps.map((lbl, i) => {
            const cls = i < idx ? "done" : (i === idx ? "cur" : "");
            const ico = i < idx ? "✓" : (i === idx ? "●" : "○");
            return `<span class="ow-cc-step ${cls}">${ico} ${lbl}</span>${i < 3 ? `<span style="color:var(--text-muted);font-size:11px;">›</span>` : ""}`;
          }).join("")}
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <div class="ow-cc-pbar"><div class="ow-cc-pfill" style="width:${p}%;"></div></div>
          <span class="mono" style="font-size:11.5px;font-weight:800;color:var(--accent);">${p}%</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(stageText || "Running...")}">${esc(stageText || "Running live cycle...")}</div>
      </div>
    `;
  }

  function _renderSpark7(series) {
    const last7 = (Array.isArray(series) ? series : []).slice(-7);
    const padded = last7.length === 7 ? last7 : Array.from({ length: 7 }, (_, i) => last7[i] || { label: "", total_sent: 0 });
    const maxV = Math.max(1, ...padded.map((x) => Number(x.total_sent || 0)));
    return `
      <div class="ow-cc-spark" title="Last 7 days volume">
        ${padded.map((pt, i) => {
          const v = Number(pt.total_sent || 0);
          const h = v > 0 ? Math.max(18, Math.round((v / maxV) * 100)) : 12;
          return `<div class="ow-cc-sbar ${v > 0 ? "" : "zero"}" style="height:${h}%;opacity:${v > 0 ? (i === 6 ? 1 : 0.7) : 0.55};" title="${esc(pt.date || pt.label || "")}: ${fmtNum(v)} sent"></div>`;
        }).join("")}
      </div>
    `;
  }

  // Unified merged model for every Office account (single source of truth!)
  function _buildMergedRows(accounts, autoConfigs, autoRuns, trackerData) {
    const cfgByAcc = new Map((autoConfigs || []).map((c) => [Number(c.account_id), c]));
    const trkByAcc = new Map(((trackerData && trackerData.accounts) || []).map((t) => [Number(t.account_id), t]));
    const latestRunByAcc = new Map();
    (autoRuns || []).forEach((r) => {
      const aid = Number(r.account_id);
      if (!latestRunByAcc.has(aid)) latestRunByAcc.set(aid, r);
    });

    return (accounts || []).map((acc) => {
      const aid = Number(acc.id);
      const cfg = cfgByAcc.get(aid) || null;
      const trk = trkByAcc.get(aid) || null;
      const lrun = latestRunByAcc.get(aid) || null;
      const isPaused = Boolean(acc.is_paused || (trk && trk.is_paused));
      const liveRun = (trk && trk.live_run) || (lrun && String(lrun.status || "").toLowerCase() === "running" ? lrun : null);
      const isRunning = !isPaused && Boolean(liveRun || (cfg && (cfg.is_running || cfg.status === "running")));
      const rawState = PO._getAccountWarmupState(acc, cfg); // "in_warmup" | "finished_warmup" | "warmed_up" | "none"

      let unifiedState = "idle";
      if (isPaused) unifiedState = "paused";
      else if (isRunning) unifiedState = "running";
      else if (rawState === "finished_warmup") unifiedState = "finished_warmup";
      else if (rawState === "warmed_up") unifiedState = "warmed_up";
      else if (rawState === "in_warmup" || (cfg && cfg.enabled)) unifiedState = "in_warmup";

      const curDay = cfg ? Number(cfg.current_day || 0) : Number((trk && trk.current_day) || 0);
      const tgtDays = cfg ? Number(cfg.target_days || 0) : Number((trk && trk.target_days) || 0);
      const pctDay = (unifiedState === "warmed_up" || unifiedState === "finished_warmup")
        ? 100
        : (tgtDays > 0 ? Math.min(100, Math.round((curDay / tgtDays) * 100)) : (curDay > 0 ? Math.min(100, curDay * 10) : 0));

      const ws = acc.warmup_stats || {};
      const sentToday = trk ? Number(trk.sent_today || 0) : Number(ws.sent_today || 0);
      const totalSent = trk ? Number(trk.total_sent || 0) : Number(ws.total_sent || 0);
      const delivPct = trk ? trk.delivery_pct : null;
      const burnedDomains = (cfg && cfg.burned_domains) || (trk && trk.burned_domains) || [];
      const burnedBodies = (cfg && cfg.burned_bodies) || (trk && trk.burned_bodies) || [];
      const lastStatus = String((lrun && lrun.status) || (trk && trk.last_auto_status) || (cfg && cfg.status) || "").toLowerCase();
      const lastSent = Number((lrun && lrun.sent_count) || (trk && trk.last_run_sent) || 0);
      const lastTarget = Number((lrun && lrun.target_volume) || (trk && trk.last_run_target) || 0);
      const lastDay = Number((lrun && lrun.warmup_day) || (trk && trk.last_run_day) || curDay || 0);
      const isPartial = lastStatus === "partial" || (lastStatus === "completed" && lastTarget > 0 && lastSent < Math.ceil(lastTarget * 0.95));
      const isAborted = ["aborted_spam", "failed", "error"].includes(lastStatus);
      const needsAttention = !isPaused && (burnedDomains.length > 0 || isPartial || isAborted || unifiedState === "finished_warmup");

      const h = acc.latest_health || acc.health || null;
      const domH = Number((h && h.domains_healthy) || acc.verified_domains_count || 0);
      const domT = Number((h && h.domains_total) || acc.db_domains_count || 0);
      const licFree = h
        ? Number(h.licenses_available || 0)
        : Math.max(0, Number(acc.licenses_total || 0) - Number(acc.licenses_used || 0));

      return {
        id: aid,
        acc,
        cfg,
        trk,
        lrun,
        liveRun,
        name: acc.name || `Account #${aid}`,
        primaryDomain: acc.primary_domain || "",
        isPaused,
        isRunning,
        rawState,
        unifiedState,
        autoEnabled: Boolean(cfg && cfg.enabled && !isPaused && unifiedState !== "warmed_up" && unifiedState !== "finished_warmup"),
        curDay,
        tgtDays,
        pctDay,
        sentToday,
        totalSent,
        delivPct,
        burnedDomains,
        burnedBodies,
        lastStatus,
        lastSent,
        lastTarget,
        lastDay,
        isPartial,
        isAborted,
        needsAttention,
        domH,
        domT,
        licFree,
        winningDomain: String((liveRun && liveRun.winning_domain) || (lrun && lrun.winning_domain) || (trk && trk.winning_domain) || ""),
        dailySeries: (trk && trk.daily_series) || [],
        runHourUtc: cfg ? cfg.run_hour_utc : null,
      };
    });
  }

  function _statusPillHtml(r) {
    if (r.isPaused) return `<span class="ow-cc-pill err">⏸ Paused</span>`;
    if (r.isRunning) return `<span class="ow-cc-pill live"><span class="ow-cc-live-dot"></span>Running Now</span>`;
    if (r.unifiedState === "finished_warmup") return `<span class="ow-cc-pill warn">🏁 Finished</span>`;
    if (r.unifiedState === "warmed_up") return `<span class="ow-cc-pill ok">✓ Warmed Up</span>`;
    if (r.unifiedState === "in_warmup") return `<span class="ow-cc-pill live">In Warmup</span>`;
    return `<span class="ow-cc-pill muted">Not Started</span>`;
  }

  function _dotStyle(r) {
    if (r.isPaused) return "background:var(--danger);";
    if (r.isRunning) return "background:var(--accent);animation:owCcPulse 1.4s ease-in-out infinite;";
    if (r.unifiedState === "finished_warmup") return "background:var(--warning);";
    if (r.unifiedState === "warmed_up") return "background:var(--success);";
    if (r.unifiedState === "in_warmup") return "background:var(--accent);";
    return "background:var(--text-muted);opacity:0.45;";
  }

  // ── Modal: Burned Spam Domains Inspector with 1-click Individual Unburn ──
  function openBurnedDomainsModal(row) {
    const existing = document.getElementById("ow-cc-modal-root");
    if (existing) existing.remove();
    const wrap = document.createElement("div");
    wrap.id = "ow-cc-modal-root";
    const doms = [...(row.burnedDomains || [])];
    const cid = row.cfg && row.cfg.id;

    const paint = () => {
      wrap.innerHTML = `
        <div class="ow-cc-modal-bg" id="ow-cc-mb-bg">
          <div class="ow-cc-modal">
            <div style="padding:13px 16px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div>
                <div style="font-size:14.5px;font-weight:800;">🔥 Burned Spam Domains — ${esc(row.name)} (${doms.length})</div>
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Domains auto-skipped after landing in Spam/Junk during pre-warmup IMAP checks.</div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-mb-x">✕</button>
            </div>
            <div style="padding:12px 16px;max-height:360px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;">
              ${doms.length ? doms.map((d) => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 11px;border-radius:9px;background:var(--bg-input);border:1px solid var(--border);">
                  <span class="mono" style="font-size:12.5px;font-weight:700;color:var(--danger);word-break:break-all;">${esc(d)}</span>
                  ${cid ? `<button type="button" class="btn btn-ghost btn-sm ow-cc-unburn-one" data-dom="${esc(d)}">Unburn</button>` : ""}
                </div>
              `).join("") : `<div style="text-align:center;padding:20px;font-size:12.5px;color:var(--success);font-weight:600;">✓ 0 burned domains — all verified domains are eligible!</div>`}
            </div>
            <div style="padding:11px 16px;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              ${doms.length && cid ? `<button type="button" class="btn btn-ghost btn-sm" id="ow-cc-unburn-all" style="color:var(--danger);">Reset All (${doms.length})</button>` : `<span></span>`}
              <button type="button" class="btn btn-primary btn-sm" id="ow-cc-mb-done">Done</button>
            </div>
          </div>
        </div>
      `;
      const close = () => { wrap.remove(); };
      wrap.querySelector("#ow-cc-mb-x").onclick = close;
      wrap.querySelector("#ow-cc-mb-done").onclick = close;
      wrap.querySelector("#ow-cc-mb-bg").onclick = (e) => { if (e.target.id === "ow-cc-mb-bg") close(); };
      wrap.querySelectorAll(".ow-cc-unburn-one").forEach((btn) => {
        btn.onclick = async () => {
          const dom = btn.dataset.dom;
          btn.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/configs/${cid}/unburn-domain`, { domain: dom });
            const idx = doms.indexOf(dom);
            if (idx >= 0) doms.splice(idx, 1);
            toast(`Restored ${dom} back into eligible warmup pool`);
            paint();
            PO.render(document.getElementById("page-content"));
          } catch (err) {
            toast(err.message, "err");
            btn.disabled = false;
          }
        };
      });
      const resetAll = wrap.querySelector("#ow-cc-unburn-all");
      if (resetAll) {
        resetAll.onclick = async () => {
          resetAll.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/configs/${cid}/reset-burned`, {});
            toast(`Reset all burned spam domains on ${row.name}`);
            close();
            PO.render(document.getElementById("page-content"));
          } catch (err) {
            toast(err.message, "err");
            resetAll.disabled = false;
          }
        };
      }
    };
    paint();
    document.body.appendChild(wrap);
  }

  // ── Modal: Confirmation Guard before Marking Warmed Up ──
  function openConfirmWarmedModal(row) {
    const existing = document.getElementById("ow-cc-modal-root");
    if (existing) existing.remove();
    const wrap = document.createElement("div");
    wrap.id = "ow-cc-modal-root";
    const early = row.tgtDays > 0 && row.curDay < row.tgtDays;
    wrap.innerHTML = `
      <div class="ow-cc-modal-bg" id="ow-cc-cw-bg">
        <div class="ow-cc-modal" style="max-width:460px;">
          <div style="padding:13px 16px;border-bottom:1px solid var(--border);font-size:14.5px;font-weight:800;">Mark "${esc(row.name)}" as Warmed Up?</div>
          <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;color:var(--text-muted);">
            ${early ? `<div class="alert alert-warning" style="margin:0;font-size:12px;">⚠ This tenant is currently on <b>Day ${row.curDay} / ${row.tgtDays}</b> (${fmtNum(row.totalSent)} total sent).</div>` : ""}
            <div>Marking as <b>Warmed Up ✓</b> will stop daily auto-warmup cycles and flag this account as production-ready. You can still click <b>Continue Warmup</b> later at any time.</div>
          </div>
          <div style="padding:11px 16px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-cw-cancel">Cancel</button>
            <button type="button" class="btn btn-success btn-sm" id="ow-cc-cw-ok">Confirm Warmed Up ✓</button>
          </div>
        </div>
      </div>
    `;
    const close = () => wrap.remove();
    wrap.querySelector("#ow-cc-cw-cancel").onclick = close;
    wrap.querySelector("#ow-cc-cw-bg").onclick = (e) => { if (e.target.id === "ow-cc-cw-bg") close(); };
    wrap.querySelector("#ow-cc-cw-ok").onclick = async () => {
      close();
      await PO.setLabel(row.id, "warmed_up");
    };
    document.body.appendChild(wrap);
  }

  // Preserve navigation helpers from other pages
  PO.goToAuto = function (accountId) {
    this.autoAccountId = accountId;
    this.subTab = "center";
    this.ccView = "detail";
    this.ccDetailTab = "live";
    this.render(document.getElementById("page-content"));
  };
  PO.goToSend = function (accountId) {
    this.selectedAccountId = accountId;
    this.subTab = "send";
    this.render(document.getElementById("page-content"));
  };

  // ── Main Upgraded Render Shell ──
  PO.render = async function (container) {
    ensureCCStyles();
    if (typeof PagesCore !== "undefined" && PagesCore.stopTimers) PagesCore.stopTimers();
    _stopAllPolls();

    // Normalize legacy tab identifiers seamlessly
    if (!this.subTab || this.subTab === "auto") {
      this.subTab = "center";
      if (!this._ccInitialized) {
        this._ccInitialized = true;
        this.ccView = "board";
      }
    } else if (this.subTab === "accounts") {
      this.subTab = "center";
      this.ccView = "board";
    }

    container.innerHTML = `<div class="loading-box"><div class="spinner"></div> Loading Office Warmup Command Center...</div>`;

    const [accRes, srvRes, wlRes, histRes, mbRes, awCfgRes, awRunRes, trkRes] = await Promise.all([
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
    const autoConfigs = awCfgRes.configs || [];
    const autoRuns = awRunRes.runs || [];
    const trackerData = trkRes || { summary: {}, accounts: [] };

    this._lastData = { accounts, servers, warmupLists, historyLogs, savedMailboxes, autoConfigs, autoRuns, trackerData };

    const rows = _buildMergedRows(accounts, autoConfigs, autoRuns, trackerData);
    const inWarmupAccounts = accounts.filter((a) => !a.is_paused && a.warmup_bookmark && a.warmup_bookmark.status !== "warmed_up");

    // Single-truth KPI metrics (zero contradictions!)
    const runningCnt = rows.filter((r) => r.isRunning).length;
    const inWarmupCnt = rows.filter((r) => !r.isPaused && (r.unifiedState === "in_warmup" || r.unifiedState === "running" || r.unifiedState === "finished_warmup")).length;
    const warmedCnt = rows.filter((r) => !r.isPaused && r.unifiedState === "warmed_up").length;
    const pausedCnt = rows.filter((r) => r.isPaused).length;
    const sentTodayTotal = rows.reduce((s, r) => s + r.sentToday, 0);
    const sentAllTotal = rows.reduce((s, r) => s + r.totalSent, 0);
    const healthyDomains = rows.reduce((s, r) => s + r.domH, 0);
    const totalDomains = rows.reduce((s, r) => s + r.domT, 0);
    const totalBurned = rows.reduce((s, r) => s + r.burnedDomains.length, 0);

    const kpis = [
      { k: "running",   lbl: "Running Now",     val: fmtNum(runningCnt),  sub: runningCnt ? "Live IMAP / Sending" : "All idle", col: runningCnt ? "var(--accent)" : "inherit", live: runningCnt > 0 },
      { k: "in_warmup", lbl: "In Warmup",       val: fmtNum(inWarmupCnt), sub: "Active ramps", col: "inherit" },
      { k: "warmed_up", lbl: "Warmed Up",       val: fmtNum(warmedCnt),   sub: "Production ready", col: "var(--success)" },
      { k: "paused",    lbl: "Paused",          val: fmtNum(pausedCnt),   sub: "Locked in Office Health", col: pausedCnt ? "var(--danger)" : "inherit" },
      { k: "all",       lbl: "Sent Today",      val: fmtNum(sentTodayTotal), sub: `All-time ${fmtNum(sentAllTotal)}`, col: "inherit" },
      { k: "attention", lbl: "Healthy Domains", val: `${fmtNum(healthyDomains)}/${fmtNum(totalDomains)}`, sub: totalBurned ? `${fmtNum(totalBurned)} burned spam` : "All clean", col: totalBurned ? "var(--warning)" : "var(--success)" },
    ];

    container.innerHTML = `
      <div class="ow-cc-shell">
        <!-- Hero Bar -->
        <div class="ow-hero">
          <div>
            <div class="ow-hero-title">
              <h2>Office 365 Warmup &amp; Health</h2>
              <span class="ow-cc-pill live">Command Center</span>
            </div>
            <div class="ow-hero-sub">Live inbox-gated tracking, burned-domain controls, ramp presets, and 1-click tenant configuration.</div>
          </div>
          <div class="ow-hero-actions">
            <button class="btn btn-ghost btn-sm" id="ow-top-check-all">↻ Check All Health</button>
            <button class="btn btn-primary btn-sm" onclick="App.go('office')">Office SMTP Tool</button>
          </div>
        </div>

        <!-- Single-Truth Clickable 6-KPI Ribbon -->
        <div class="ow-cc-kpis">
          ${kpis.map((k) => {
            const isAct = this.subTab === "center" && this.ccView === "board" && this.ccFilter === k.k;
            return `
              <button type="button" class="ow-cc-kpi ${isAct ? "active" : ""}" data-cc-kpi="${k.k}">
                <div class="ow-cc-kpi-hd">
                  <span>${k.lbl}</span>
                  ${k.live ? `<span class="ow-cc-live-dot"></span>` : ""}
                </div>
                <div class="ow-cc-kpi-val" style="color:${k.col};">${k.val}</div>
                <div class="ow-cc-kpi-sub">${k.sub}</div>
              </button>
            `;
          }).join("")}
        </div>

        <!-- Clean 4-Tab Bar + Board/Console Switcher -->
        <div class="ow-cc-tabs-bar">
          <div class="ow-tabs-scroll" id="o365-tabs">
            <button type="button" class="ow-tab-pill ${this.subTab === "center" ? "active" : ""}" data-tab="center">
              <span>⚡</span><span>Warmup Command Center</span>
              <span class="ow-tab-cnt">${this.ccShowWarmedUp ? rows.length : Math.max(0, rows.length - warmedCnt)}</span>
            </button>
            <button type="button" class="ow-tab-pill ${this.subTab === "tracker" ? "active" : ""}" data-tab="tracker">
              <span>📊</span><span>Progress Tracker</span>
              <span class="ow-tab-cnt">${rows.length}</span>
            </button>
            <button type="button" class="ow-tab-pill ${this.subTab === "send" ? "active" : ""}" data-tab="send">
              <span>🚀</span><span>Manual Send</span>
              <span class="ow-tab-cnt">${inWarmupAccounts.length}</span>
            </button>
            <button type="button" class="ow-tab-pill ${this.subTab === "lists" ? "active" : ""}" data-tab="lists">
              <span>📋</span><span>Warmup Lists</span>
              <span class="ow-tab-cnt">${warmupLists.length}</span>
            </button>
          </div>
          ${this.subTab === "center" ? `
            <div class="ow-cc-view-sw">
              <button type="button" class="ow-cc-view-btn ${this.ccView === "board" ? "active" : ""}" data-cc-view="board">All Accounts Board</button>
              <button type="button" class="ow-cc-view-btn ${this.ccView === "detail" ? "active" : ""}" data-cc-view="detail">Focused Tenant Console</button>
            </div>
          ` : ""}
        </div>

        <div id="o365-body"></div>
      </div>
    `;

    // Wire KPI filters
    container.querySelectorAll("[data-cc-kpi]").forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.ccKpi;
        if (k === "warmed_up") {
          this.subTab = "tracker";
          this.ccTrackerFilter = "warmed_up";
        } else {
          this.subTab = "center";
          this.ccView = "board";
          this.ccFilter = k;
        }
        this._ccOpenMenuId = null;
        this.render(container);
      };
    });

    // Wire top tabs & Board/Console toggle
    container.querySelectorAll("#o365-tabs .ow-tab-pill").forEach((b) => {
      b.onclick = () => {
        this.subTab = b.dataset.tab;
        this._ccOpenMenuId = null;
        this.render(container);
      };
    });
    container.querySelectorAll("[data-cc-view]").forEach((b) => {
      b.onclick = () => {
        this.ccView = b.dataset.ccView;
        this._ccOpenMenuId = null;
        this.render(container);
      };
    });

    // Wire Check All Health
    document.getElementById("ow-top-check-all").onclick = async () => {
      const btn = document.getElementById("ow-top-check-all");
      btn.disabled = true;
      toast("Auditing all active Office accounts...");
      try {
        await API.post("/api/office/health-check-all", {});
        toast("All Office accounts checked!");
        this.render(container);
      } catch (err) { toast(err.message, "err"); }
      finally { btn.disabled = false; }
    };

    const body = document.getElementById("o365-body");
    if (this.subTab === "tracker") {
      this._renderCCTracker(body, rows, container);
    } else if (this.subTab === "send") {
      this._renderWarmupSendTab(body, inWarmupAccounts, servers, warmupLists, historyLogs, savedMailboxes);
    } else if (this.subTab === "lists") {
      this._renderListsTab(body, warmupLists);
    } else if (this.ccView === "detail") {
      this._renderCCConsole(body, rows, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns);
    } else {
      this._renderCCBoard(body, rows, container);
    }
  };

  // ── PROGRESS TRACKER TAB (Always shows ALL accounts including Warmed Up) ──
  PO._renderCCTracker = function (body, rows, container) {
    const cnt = {
      all: rows.length,
      warmed_up: rows.filter((r) => !r.isPaused && r.unifiedState === "warmed_up").length,
      in_warmup: rows.filter((r) => !r.isPaused && (r.unifiedState === "in_warmup" || r.unifiedState === "running" || r.unifiedState === "finished_warmup")).length,
      running: rows.filter((r) => r.isRunning).length,
      paused: rows.filter((r) => r.isPaused).length,
    };
    const pills = [
      ["all", `All Accounts (${cnt.all})`],
      ["warmed_up", `✓ Warmed Up (${cnt.warmed_up})`],
      ["in_warmup", `🔥 In Warmup (${cnt.in_warmup})`],
      ["running", `● Live (${cnt.running})`],
      ["paused", `⏸ Paused (${cnt.paused})`],
    ];

    const renderTrackerRows = () => {
      const q = (this.ccTrackerSearch || "").trim().toLowerCase();
      const filtered = rows.filter((r) => {
        if (this.ccTrackerFilter === "warmed_up" && !(!r.isPaused && r.unifiedState === "warmed_up")) return false;
        if (this.ccTrackerFilter === "in_warmup" && !(!r.isPaused && (r.unifiedState === "in_warmup" || r.unifiedState === "running" || r.unifiedState === "finished_warmup"))) return false;
        if (this.ccTrackerFilter === "running" && !r.isRunning) return false;
        if (this.ccTrackerFilter === "paused" && !r.isPaused) return false;
        if (q && !`${r.name} ${r.primaryDomain} ${r.winningDomain}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const tbody = document.getElementById("ow-cc-trk-tbody");
      if (!tbody) return;
      if (!filtered.length) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-muted);">No accounts match this tracker filter.</td></tr>`;
        return;
      }
      tbody.innerHTML = filtered.map((r) => {
        const pct = r.unifiedState === "warmed_up"
          ? 100
          : (r.tgtDays > 0 ? Math.min(100, Math.round((r.curDay / r.tgtDays) * 100)) : (r.totalSent > 0 ? 15 : 0));
        const barCol = r.unifiedState === "warmed_up" ? "var(--success)" : (r.isPaused ? "var(--danger)" : "var(--accent)");
        return `
          <tr>
            <td>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <span class="ow-cc-dot" style="${_dotStyle(r)}"></span>
                <button type="button" class="ow-cc-acc-btn ow-cc-trk-open" data-aid="${r.id}">${esc(r.name)}</button>
              </div>
              <div class="mono" style="font-size:11px;color:var(--text-muted);margin-top:2px;">${esc(r.primaryDomain || "—")}</div>
            </td>
            <td>${_statusPillHtml(r)}</td>
            <td style="min-width:155px;">
              <div style="display:flex;justify-content:space-between;font-size:11.5px;font-family:monospace;margin-bottom:3px;">
                <span>Day ${r.curDay}/${r.tgtDays || "∞"}</span>
                <b>${pct}%</b>
              </div>
              <div style="height:6px;border-radius:999px;background:var(--border);overflow:hidden;">
                <div style="height:100%;width:${pct}%;background:${barCol};border-radius:999px;"></div>
              </div>
            </td>
            <td class="mono" style="font-size:12px;">
              <b>${fmtNum(r.sentToday)}</b> <span style="color:var(--text-muted);">today</span>
              <div style="font-size:11px;color:var(--text-muted);">${fmtNum(r.totalSent)} total${r.delivPct != null ? ` · <b style="color:var(--success);">${r.delivPct}%</b>` : ""}</div>
            </td>
            <td>${_renderSpark7(r.dailySeries)}</td>
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="btn btn-ghost btn-sm ow-cc-trk-open" data-aid="${r.id}">Manage →</button>
            </td>
          </tr>
        `;
      }).join("");
      tbody.querySelectorAll(".ow-cc-trk-open").forEach((btn) => {
        btn.onclick = () => {
          this.autoAccountId = Number(btn.dataset.aid);
          this.subTab = "center";
          this.ccView = "detail";
          this.ccDetailTab = "live";
          this.render(container);
        };
      });
    };

    body.innerHTML = `
      <div class="ow-cc-card">
        <div style="padding:10px 14px;border-bottom:1px solid var(--border);background:rgba(34,197,94,0.07);font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span>📊 <b>Progress Tracker</b> displays all Office accounts — including all <b>${cnt.warmed_up} Warmed Up</b> accounts that are hidden from the main Warmup Command Center.</span>
        </div>
        <div class="ow-cc-toolbar">
          <div class="ow-cc-filters" id="ow-cc-trk-fbar">
            ${pills.map(([k, lbl]) => `
              <button type="button" class="ow-filter-pill ${this.ccTrackerFilter === k ? "active" : ""}" data-trkf="${k}">${lbl}</button>
            `).join("")}
          </div>
          <div class="ow-cc-tools">
            <input type="search" id="ow-cc-trk-search" class="ow-acc-search" value="${esc(this.ccTrackerSearch)}" placeholder="Search tenant or domain..." style="width:210px;">
            <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-trk-refresh">↻ Refresh</button>
          </div>
        </div>
        <div style="overflow-x:auto;">
          <table class="data-table" style="width:100%;">
            <thead>
              <tr>
                <th>Office Account</th>
                <th>Status</th>
                <th>Ramp Progress</th>
                <th>Volume &amp; Delivery</th>
                <th>7-Day Activity</th>
                <th style="text-align:right;">Action</th>
              </tr>
            </thead>
            <tbody id="ow-cc-trk-tbody"></tbody>
          </table>
        </div>
      </div>
    `;
    body.querySelectorAll("#ow-cc-trk-fbar .ow-filter-pill").forEach((b) => {
      b.onclick = () => {
        this.ccTrackerFilter = b.dataset.trkf;
        body.querySelectorAll("#ow-cc-trk-fbar .ow-filter-pill").forEach((x) => x.classList.toggle("active", x.dataset.trkf === this.ccTrackerFilter));
        renderTrackerRows();
      };
    });
    const ts = document.getElementById("ow-cc-trk-search");
    if (ts) ts.oninput = (e) => { this.ccTrackerSearch = e.target.value; renderTrackerRows(); };
    const tr = document.getElementById("ow-cc-trk-refresh");
    if (tr) tr.onclick = () => this.render(container);
    renderTrackerRows();
  };

  // ── VIEW 1: Unified Live Warmup Board (Warmed Up hidden by default unless toggled) ──
  PO._renderCCBoard = function (body, rows, container) {
    const warmedRows = rows.filter((r) => !r.isPaused && r.unifiedState === "warmed_up");
    const visibleBase = this.ccShowWarmedUp ? rows : rows.filter((r) => !(!r.isPaused && r.unifiedState === "warmed_up"));
    if (!this.ccShowWarmedUp && this.ccFilter === "warmed_up") {
      this.ccFilter = "all";
    }
    const cnt = {
      all: visibleBase.length,
      running: visibleBase.filter((r) => r.isRunning).length,
      in_warmup: visibleBase.filter((r) => !r.isPaused && (r.unifiedState === "in_warmup" || r.unifiedState === "running" || r.unifiedState === "finished_warmup")).length,
      attention: visibleBase.filter((r) => r.needsAttention).length,
      warmed_up: warmedRows.length,
      paused: visibleBase.filter((r) => r.isPaused).length,
    };

    const filterBtns = [
      ["all", this.ccShowWarmedUp ? `All (${cnt.all})` : `Active Queue (${cnt.all})`],
      ["running", `● Live (${cnt.running})`],
      ["in_warmup", `In Warmup (${cnt.in_warmup})`],
      ["attention", `⚠ Attention (${cnt.attention})`],
      ...(this.ccShowWarmedUp ? [["warmed_up", `Warmed Up (${cnt.warmed_up})`]] : []),
      ["paused", `⏸ Paused (${cnt.paused})`],
    ];

    const renderList = () => {
      const q = (this.ccSearch || "").trim().toLowerCase();
      let list = visibleBase.filter((r) => {
        if (this.ccFilter === "running" && !r.isRunning) return false;
        if (this.ccFilter === "in_warmup" && !(!r.isPaused && (r.unifiedState === "in_warmup" || r.unifiedState === "running" || r.unifiedState === "finished_warmup"))) return false;
        if (this.ccFilter === "attention" && !r.needsAttention) return false;
        if (this.ccFilter === "warmed_up" && !(!r.isPaused && r.unifiedState === "warmed_up")) return false;
        if (this.ccFilter === "paused" && !r.isPaused) return false;
        if (q && !`${r.name} ${r.primaryDomain} ${r.winningDomain}`.toLowerCase().includes(q)) return false;
        return true;
      });

      const priOf = (r) => r.isPaused ? 6 : (r.isRunning ? 0 : (r.isAborted ? 1 : (r.unifiedState === "finished_warmup" ? 2 : (r.unifiedState === "in_warmup" ? 3 : (r.unifiedState === "warmed_up" ? 4 : 5)))));
      list = [...list].sort((a, b) => {
        if (this.ccSort === "sent_today") return (b.sentToday - a.sentToday) || (b.totalSent - a.totalSent);
        if (this.ccSort === "total_sent") return (b.totalSent - a.totalSent) || a.name.localeCompare(b.name);
        if (this.ccSort === "name") return a.name.localeCompare(b.name);
        return (priOf(a) - priOf(b)) || (b.sentToday - a.sentToday) || (b.totalSent - a.totalSent) || a.name.localeCompare(b.name);
      });

      const rowsBox = document.getElementById("ow-cc-rows-box");
      if (!rowsBox) return;
      if (!list.length) {
        rowsBox.innerHTML = `<div style="padding:28px;text-align:center;font-size:13px;color:var(--text-muted);">No Office accounts match the current filter.</div>`;
        return;
      }

      rowsBox.innerHTML = list.map((r) => {
        const menuOpen = this._ccOpenMenuId === r.id;
        let pipelineHtml = "";
        if (r.isRunning && r.liveRun) {
          pipelineHtml = _renderMiniStepperHtml(r.liveRun.stage || "Running...", r.liveRun.percent || 10);
        } else if (r.isPaused) {
          pipelineHtml = `<div style="padding:7px 10px;border-radius:8px;background:rgba(239,68,68,0.09);border:1px solid rgba(239,68,68,0.28);font-size:11.5px;color:var(--danger);font-weight:600;">Paused in Main App Office Health — Auto-Warmup &amp; PMTA sending locked.</div>`;
        } else {
          let outcomeHtml = `<span style="color:var(--text-muted);">• No warmup runs yet</span>`;
          if (r.isAborted) {
            outcomeHtml = `<span style="color:var(--danger);font-weight:700;">✕ Day #${r.lastDay} aborted (Spam / Gate failed)</span>`;
          } else if (r.isPartial) {
            const pRatio = r.lastTarget > 0 ? Math.round((r.lastSent / r.lastTarget) * 100) : 0;
            outcomeHtml = `<span style="color:var(--warning);font-weight:700;">⚠ Day #${r.lastDay} partial · ${fmtNum(r.lastSent)} / ${fmtNum(r.lastTarget)} (${pRatio}%)</span>`;
          } else if (r.lastStatus === "completed" && r.lastDay > 0) {
            outcomeHtml = `<span style="color:var(--success);font-weight:700;">✓ Day #${r.lastDay} completed · ${fmtNum(r.lastSent)} / ${fmtNum(r.lastTarget || r.lastSent)}</span>`;
          } else if (r.totalSent > 0) {
            outcomeHtml = `<span style="color:var(--success);font-weight:700;">✓ ${fmtNum(r.totalSent)} warmup emails sent</span>`;
          }

          const schedText = r.unifiedState === "warmed_up"
            ? "Auto stopped (Warmed Up)"
            : (r.unifiedState === "finished_warmup"
              ? "Target days reached — awaiting review"
              : (r.autoEnabled ? `🕒 ${_nextUtcCountdown(r.runHourUtc)}` : "Not auto-scheduled"));

          pipelineHtml = `
            <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
              <div style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${outcomeHtml}</div>
              <div style="font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span>${esc(schedText)}</span>
                <span>·</span>
                <span>Auto: <b style="color:${r.autoEnabled ? "var(--success)" : "var(--text-muted)"};">${r.autoEnabled ? "ON" : "OFF"}</b></span>
                ${r.winningDomain ? `<span>·</span><span class="mono" style="font-size:11px;">${esc(r.winningDomain)}</span>` : ""}
              </div>
            </div>
          `;
        }

        let primaryAct = "";
        if (r.isPaused) {
          primaryAct = `<span class="ow-cc-pill muted" style="padding:5px 10px;">Locked</span>`;
        } else if (r.isRunning && r.liveRun) {
          primaryAct = `<button type="button" class="btn btn-sm ow-cc-stop-btn" data-runid="${r.liveRun.id}" data-name="${esc(r.name)}" style="background:rgba(239,68,68,0.14);color:var(--danger);border:1px solid rgba(239,68,68,0.35);">■ Stop</button>`;
        } else if (r.unifiedState === "warmed_up" || r.unifiedState === "finished_warmup") {
          primaryAct = `<button type="button" class="btn btn-sm ow-cc-cont-btn" data-aid="${r.id}" style="background:rgba(34,197,94,0.14);color:var(--success);border:1px solid rgba(34,197,94,0.35);">Continue</button>`;
        } else if (r.cfg && r.cfg.id) {
          primaryAct = `<button type="button" class="btn btn-primary btn-sm ow-cc-run-btn" data-cid="${r.cfg.id}" data-aid="${r.id}" data-name="${esc(r.name)}">▶ Run</button>`;
        } else {
          primaryAct = `<button type="button" class="btn btn-primary btn-sm ow-cc-setup-btn" data-aid="${r.id}">Setup</button>`;
        }

        return `
          <div class="ow-cc-row ${r.isPaused ? "is-paused" : ""}">
            <!-- Col 1: Tenant & Health -->
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <button type="button" class="ow-cc-acc-btn ow-cc-open" data-aid="${r.id}">${esc(r.name)}</button>
                ${_statusPillHtml(r)}
              </div>
              <div class="ow-cc-submeta">
                ${r.primaryDomain ? `<span class="mono" style="max-width:165px;overflow:hidden;text-overflow:ellipsis;">${esc(r.primaryDomain)}</span><span>·</span>` : ""}
                <span>${r.domH}/${r.domT} dom</span>
                <span>·</span>
                <span>${fmtNum(r.licFree)} lic</span>
              </div>
              ${r.burnedDomains.length ? `
                <div style="margin-top:5px;">
                  <button type="button" class="ow-cc-pill err ow-cc-burn-btn" data-aid="${r.id}">🔥 ${r.burnedDomains.length} burned domain${r.burnedDomains.length > 1 ? "s" : ""} ▾</button>
                </div>
              ` : ""}
            </div>

            <!-- Col 2: Live Pipeline / Schedule -->
            <div style="min-width:0;">${pipelineHtml}</div>

            <!-- Col 3: Day Progress + Volume + 7d Sparkline -->
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;">
              <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;">
                  <b>Day ${r.curDay} / ${r.tgtDays || "∞"}</b>
                  <span class="mono" style="color:var(--text-muted);font-size:11.5px;">${r.pctDay}%</span>
                </div>
                <div class="ow-cc-pbar"><div class="ow-cc-pfill ${r.unifiedState === "warmed_up" ? "ok" : (r.unifiedState === "finished_warmup" ? "warn" : "")}" style="width:${r.pctDay}%;"></div></div>
                <div style="font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-variant-numeric:tabular-nums;">
                  <span>Today: <b style="color:var(--text);">${fmtNum(r.sentToday)}</b></span>
                  <span>·</span>
                  <span>Total: <b style="color:var(--text);">${fmtNum(r.totalSent)}</b></span>
                  ${r.delivPct != null ? `<span>· <b style="color:var(--success);">${r.delivPct}%</b></span>` : ""}
                </div>
              </div>
              ${_renderSpark7(r.dailySeries)}
            </div>

            <!-- Col 4: Safe Actions -->
            <div class="ow-cc-acts">
              <button type="button" class="btn btn-ghost btn-sm ow-cc-open" data-aid="${r.id}">Manage →</button>
              ${primaryAct}
              <div style="position:relative;">
                <button type="button" class="btn btn-ghost btn-sm ow-cc-more" data-aid="${r.id}" title="More actions" style="padding:4px 8px;">⋯</button>
                ${menuOpen ? `
                  <div class="ow-cc-menu">
                    <button type="button" class="ow-cc-mitem" data-act="live" data-aid="${r.id}">📡 Live Logs &amp; History</button>
                    <button type="button" class="ow-cc-mitem" data-act="schedule" data-aid="${r.id}">📈 Schedule &amp; Ramp</button>
                    <button type="button" class="ow-cc-mitem" data-act="gate" data-aid="${r.id}">🛡 Pool &amp; Inbox Gate</button>
                    ${!r.isPaused ? `<button type="button" class="ow-cc-mitem" data-act="manual" data-aid="${r.id}">🚀 Manual Warmup Send</button>` : ""}
                    <button type="button" class="ow-cc-mitem" data-act="health" data-aid="${r.id}">🩺 Run Health Check</button>
                    ${r.burnedDomains.length ? `<button type="button" class="ow-cc-mitem err" data-act="burned" data-aid="${r.id}">🔥 Burned Domains (${r.burnedDomains.length})</button>` : ""}
                    ${!r.isPaused ? `
                      <div class="ow-cc-menu-sep"></div>
                      ${r.unifiedState !== "warmed_up" ? `<button type="button" class="ow-cc-mitem ok" data-act="mark_warmed" data-aid="${r.id}">✓ Mark Warmed Up…</button>` : `<button type="button" class="ow-cc-mitem warn" data-act="back_warmup" data-aid="${r.id}">↩ Back to In Warmup</button>`}
                      ${r.rawState !== "none" ? `<button type="button" class="ow-cc-mitem" data-act="clear_label" data-aid="${r.id}">✕ Remove Warmup Label</button>` : ""}
                    ` : ""}
                  </div>
                ` : ""}
              </div>
            </div>
          </div>
        `;
      }).join("");

      const byId = new Map(rows.map((r) => [r.id, r]));
      rowsBox.querySelectorAll(".ow-cc-open").forEach((b) => {
        b.onclick = () => {
          this.autoAccountId = Number(b.dataset.aid);
          this.ccView = "detail";
          this.ccDetailTab = "live";
          this._ccOpenMenuId = null;
          this.render(container);
        };
      });
      rowsBox.querySelectorAll(".ow-cc-setup-btn").forEach((b) => {
        b.onclick = () => {
          this.autoAccountId = Number(b.dataset.aid);
          this.ccView = "detail";
          this.ccDetailTab = "schedule";
          this._ccOpenMenuId = null;
          this.render(container);
        };
      });
      rowsBox.querySelectorAll(".ow-cc-burn-btn").forEach((b) => {
        b.onclick = () => {
          const r = byId.get(Number(b.dataset.aid));
          if (r) openBurnedDomainsModal(r);
        };
      });
      rowsBox.querySelectorAll(".ow-cc-cont-btn").forEach((b) => {
        b.onclick = () => this.openContinueWarmupModal(Number(b.dataset.aid));
      });
      rowsBox.querySelectorAll(".ow-cc-stop-btn").forEach((b) => {
        b.onclick = async () => {
          const rid = Number(b.dataset.runid);
          b.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/runs/${rid}/stop`, {});
            toast(`Stop requested for ${b.dataset.name}`);
            this.render(container);
          } catch (err) { toast(err.message, "err"); b.disabled = false; }
        };
      });
      rowsBox.querySelectorAll(".ow-cc-run-btn").forEach((b) => {
        b.onclick = async () => {
          const cid = Number(b.dataset.cid);
          const aid = Number(b.dataset.aid);
          b.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/configs/${cid}/run-now`, {});
            toast(`Started Auto Warmup cycle for ${b.dataset.name}!`);
            this.autoAccountId = aid;
            this.render(container);
          } catch (err) { toast(err.message, "err"); b.disabled = false; }
        };
      });
      rowsBox.querySelectorAll(".ow-cc-more").forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const aid = Number(b.dataset.aid);
          this._ccOpenMenuId = this._ccOpenMenuId === aid ? null : aid;
          renderList();
        };
      });
      rowsBox.querySelectorAll(".ow-cc-mitem").forEach((b) => {
        b.onclick = async (e) => {
          e.stopPropagation();
          const aid = Number(b.dataset.aid);
          const act = b.dataset.act;
          const r = byId.get(aid);
          this._ccOpenMenuId = null;
          if (!r) return;
          if (act === "live" || act === "schedule" || act === "gate") {
            this.autoAccountId = aid; this.ccView = "detail"; this.ccDetailTab = act; this.render(container);
          } else if (act === "manual") {
            this.goToSend(aid);
          } else if (act === "burned") {
            renderList(); openBurnedDomainsModal(r);
          } else if (act === "health") {
            renderList();
            toast(`Checking health for ${r.name}...`);
            try {
              await API.post(`/api/office/accounts/${aid}/health-check`, {});
              toast(`${r.name} health updated!`);
              this.render(container);
            } catch (err) { toast(err.message, "err"); }
          } else if (act === "mark_warmed") {
            renderList(); openConfirmWarmedModal(r);
          } else if (act === "back_warmup") {
            await this.setLabel(aid, "in_warmup");
          } else if (act === "clear_label") {
            await this.setLabel(aid, "none");
          }
        };
      });
    };

    body.innerHTML = `
      <div class="ow-cc-card">
        <div class="ow-cc-toolbar">
          <div class="ow-cc-filters" id="ow-cc-fbar">
            ${filterBtns.map(([k, lbl]) => `
              <button type="button" class="ow-filter-pill ${this.ccFilter === k ? "active" : ""}" data-ccf="${k}">${lbl}</button>
            `).join("")}
          </div>
          <div class="ow-cc-tools">
            <input type="search" id="ow-cc-search" class="ow-acc-search" value="${esc(this.ccSearch)}" placeholder="Search tenant or domain..." style="width:210px;">
            <select id="ow-cc-sort" style="width:auto;padding:6px 10px;font-size:12px;">
              <option value="priority" ${this.ccSort === "priority" ? "selected" : ""}>Sort: Smart Priority</option>
              <option value="sent_today" ${this.ccSort === "sent_today" ? "selected" : ""}>Sort: Sent Today</option>
              <option value="total_sent" ${this.ccSort === "total_sent" ? "selected" : ""}>Sort: Total Sent</option>
              <option value="name" ${this.ccSort === "name" ? "selected" : ""}>Sort: A–Z</option>
            </select>
            ${cnt.warmed_up > 0 ? `
              <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-toggle-warmed"
                style="border:1px solid ${this.ccShowWarmedUp ? "var(--success)" : "var(--border)"};background:${this.ccShowWarmedUp ? "rgba(34,197,94,0.12)" : "transparent"};color:${this.ccShowWarmedUp ? "var(--success)" : "var(--text-muted)"};font-weight:700;">
                ${this.ccShowWarmedUp ? `👁 Showing Warmed Up (${cnt.warmed_up})` : `🙈 Warmed Up Hidden (${cnt.warmed_up})`}
              </button>
            ` : ""}
            <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-refresh">↻ Refresh</button>
          </div>
        </div>
        <div class="ow-cc-thead">
          <div>Tenant &amp; Health</div>
          <div>Live Pipeline / Next Cycle</div>
          <div>Ramp Progress &amp; 7-Day Activity</div>
          <div style="text-align:right;">Actions</div>
        </div>
        <div id="ow-cc-rows-box"></div>
        ${!this.ccShowWarmedUp && cnt.warmed_up > 0 ? `
          <div style="padding:9px 14px;border-top:1px dashed var(--border);font-size:12px;color:var(--text-muted);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <span>✓ <b>${cnt.warmed_up} Warmed Up account${cnt.warmed_up === 1 ? "" : "s"}</b> (${warmedRows.map((x) => esc(x.name)).join(", ")}) hidden from this board.</span>
            <div style="display:flex;gap:10px;align-items:center;">
              <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-foot-show-warmed">👁 Show Warmed Up</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-foot-open-tracker" style="color:var(--accent);font-weight:700;">📊 Open Progress Tracker →</button>
            </div>
          </div>
        ` : ""}
      </div>
    `;

    body.querySelectorAll("#ow-cc-fbar .ow-filter-pill").forEach((b) => {
      b.onclick = () => {
        this.ccFilter = b.dataset.ccf;
        body.querySelectorAll("#ow-cc-fbar .ow-filter-pill").forEach((x) => x.classList.toggle("active", x.dataset.ccf === this.ccFilter));
        renderList();
      };
    });
    const sInp = document.getElementById("ow-cc-search");
    if (sInp) sInp.oninput = (e) => { this.ccSearch = e.target.value; renderList(); };
    const sortSel = document.getElementById("ow-cc-sort");
    if (sortSel) sortSel.onchange = (e) => { this.ccSort = e.target.value; renderList(); };
    const refBtn = document.getElementById("ow-cc-refresh");
    if (refBtn) refBtn.onclick = () => this.render(container);
    const togWarmed = document.getElementById("ow-cc-toggle-warmed");
    if (togWarmed) togWarmed.onclick = () => { this.ccShowWarmedUp = !this.ccShowWarmedUp; this.render(container); };
    const footShowW = document.getElementById("ow-cc-foot-show-warmed");
    if (footShowW) footShowW.onclick = () => { this.ccShowWarmedUp = true; this.render(container); };
    const footOpenT = document.getElementById("ow-cc-foot-open-tracker");
    if (footOpenT) footOpenT.onclick = () => { this.subTab = "tracker"; this.render(container); };

    // Close overflow menu when clicking outside
    if (!this._ccDocClickBound) {
      this._ccDocClickBound = true;
      document.addEventListener("click", () => {
        if (PO._ccOpenMenuId !== null) {
          PO._ccOpenMenuId = null;
          const rb = document.getElementById("ow-cc-rows-box");
          if (rb) rb.querySelectorAll(".ow-cc-menu").forEach((m) => m.remove());
        }
      });
    }

    renderList();

    // Auto-refresh board every 8s while any tenant has an active live run
    if (cnt.running > 0) {
      this._ccBoardPollTimer = setTimeout(() => {
        if (this.subTab === "center" && this.ccView === "board" && document.getElementById("ow-cc-rows-box")) {
          this.render(container);
        }
      }, 8000);
    }
  };

  // ── VIEW 2: Focused Split-Pane Tenant Console (Zero 2,500px Scroll, 100% Native Form Preservation) ──
  PO._renderCCConsole = function (body, rows, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns) {
    if (!accounts.length) {
      body.innerHTML = `<div class="card"><div class="card-body">No Office 365 accounts found.</div></div>`;
      return;
    }
    if (!this.autoAccountId || !accounts.some((a) => Number(a.id) === Number(this.autoAccountId))) {
      const firstRunning = rows.find((r) => r.isRunning);
      const firstActive = rows.find((r) => !r.isPaused && r.unifiedState === "in_warmup");
      const firstNonWarmed = rows.find((r) => !r.isPaused && r.unifiedState !== "warmed_up");
      this.autoAccountId = (firstRunning || firstActive || firstNonWarmed || rows[0]).id;
    }

    // 1. Render original Auto Warmup tab into a temporary detached staging container so ALL 40+ native event handlers wire up identically!
    const stage = document.createElement("div");
    body.innerHTML = "";
    body.appendChild(stage);
    origRenderAuto(stage, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns);

    const selRow = rows.find((r) => r.id === Number(this.autoAccountId)) || rows[0];
    const studioGrid = stage.querySelector(".ow-studio-grid");
    const leftCol = studioGrid ? studioGrid.children[0] : null;
    const rightRail = studioGrid ? studioGrid.querySelector(".ow-studio-rail") : null;
    const historyDetails = [...stage.children].find((el) => el.tagName === "DETAILS");

    // Extract the 4 native configuration panels intact (with all event listeners preserved!)
    const cards = leftCol ? [...leftCol.children] : [];
    const card1Schedule = cards[0] || null;
    const card2Pool = cards[1] || null;
    const card3Gate = cards[2] || null;
    const card4Message = cards[3] || null;
    if (card4Message && card4Message.tagName === "DETAILS") card4Message.open = true;
    if (historyDetails) historyDetails.open = true;

    // Extract native controls from right rail & navigator (keeping their exact event handlers!)
    const nativeAccSel = stage.querySelector("#aw-acc");
    const nativeAutoWrap = rightRail ? rightRail.querySelector("#aw-enabled")?.closest("label") : null;
    const nativeRunBtn = rightRail ? rightRail.querySelector("#aw-run-now-btn") : null;
    const nativeSaveBtn = rightRail ? rightRail.querySelector("#aw-save-btn") : null;
    const nativeTgBtn = rightRail ? rightRail.querySelector("#aw-tg-btn") : null;
    const nativeLiveBox = rightRail ? rightRail.querySelector("#aw-live-box") : null;
    const nativeRailStats = rightRail ? rightRail.querySelector(".ow-rail-stats") : null;
    const nativeRailMeta = rightRail ? rightRail.querySelector("#aw-rail-meta") : null;
    const nativeToggleFailed = rightRail ? rightRail.querySelector("#aw-toggle-failed") : null;

    // Build clean Split-Pane Shell
    const shell = document.createElement("div");
    shell.style.display = "flex";
    shell.style.flexDirection = "column";
    shell.style.gap = "12px";

    shell.innerHTML = `
      <!-- Top Breadcrumb + Mobile Tenant Switcher -->
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-back-board">← Back to All Accounts Board</button>
        <div class="ow-cc-mobile-sw" id="ow-cc-mobile-sw-slot">
          <span style="font-size:12px;color:var(--text-muted);font-weight:600;">Tenant:</span>
        </div>
      </div>

      <div class="ow-cc-split">
        <!-- Left Slim Tenant Rail -->
        <aside class="ow-cc-rail">
          <div class="ow-cc-rail-hd" style="display:flex;flex-direction:column;gap:6px;">
            <input type="search" id="ow-cc-rail-search" value="${esc(this.ccRailSearch)}" placeholder="Switch tenant..." style="width:100%;padding:6px 9px;font-size:12px;">
            ${rows.some((r) => !r.isPaused && r.unifiedState === "warmed_up") ? `
              <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-muted);cursor:pointer;margin:0;user-select:none;">
                <input type="checkbox" id="ow-cc-rail-show-warmed" ${this.ccShowWarmedUp ? "checked" : ""} />
                Show Warmed Up (${rows.filter((r) => !r.isPaused && r.unifiedState === "warmed_up").length})
              </label>
            ` : ""}
          </div>
          <div class="ow-cc-rail-list" id="ow-cc-rail-list"></div>
        </aside>

        <!-- Right Focused Tenant Console -->
        <section class="ow-cc-console">
          <div class="ow-cc-chead">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-size:17px;font-weight:800;">${esc(selRow.name)}</span>
                ${_statusPillHtml(selRow)}
                ${selRow.primaryDomain ? `<span class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc(selRow.primaryDomain)}</span>` : ""}
              </div>
              <div class="ow-cc-submeta">
                <span>Day <b>${selRow.curDay}/${selRow.tgtDays || "∞"}</b></span>
                <span>·</span>
                <span>Healthy Domains: <b>${selRow.domH}/${selRow.domT}</b></span>
                <span>·</span>
                <span>Free Licenses: <b>${fmtNum(selRow.licFree)}</b></span>
                <span>·</span>
                <span>Today: <b>${fmtNum(selRow.sentToday)}</b></span>
              </div>
            </div>
            <div class="ow-cc-cacts" id="ow-cc-cacts-slot"></div>
          </div>

          <!-- Single Coherent State Banner (Zero Contradictions!) -->
          ${selRow.isPaused ? `
            <div style="padding:9px 16px;background:rgba(239,68,68,0.1);border-bottom:1px solid var(--border);color:var(--danger);font-size:12px;font-weight:600;">
              ⏸ ${esc(selRow.name)} is PAUSED in Main App Office Health — Auto-Warmup &amp; sending are locked until resumed.
            </div>
          ` : selRow.unifiedState === "finished_warmup" ? `
            <div style="padding:10px 16px;background:rgba(245,158,11,0.12);border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12.5px;">
              <span>🏁 <b>${esc(selRow.name)}</b> completed its scheduled warmup days (Day ${selRow.curDay}/${selRow.tgtDays}).</span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-success btn-sm" id="ow-cc-bn-warmed">✓ Mark Warmed Up…</button>
                <button type="button" class="btn btn-primary btn-sm" id="ow-cc-bn-cont">↻ Continue Warmup</button>
              </div>
            </div>
          ` : selRow.unifiedState === "warmed_up" ? `
            <div style="padding:10px 16px;background:rgba(34,197,94,0.09);border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12.5px;">
              <span><b style="color:var(--success);">✓ ${esc(selRow.name)} is Warmed Up</b> — Daily auto-warmup is stopped.${selRow.isPartial ? ` <span style="color:var(--warning);font-weight:600;">(Last Day #${selRow.lastDay} partial: ${fmtNum(selRow.lastSent)}/${fmtNum(selRow.lastTarget)})</span>` : ""}</span>
              <button type="button" class="btn btn-primary btn-sm" id="ow-cc-bn-cont">↻ Scale Further (Continue Warmup)</button>
            </div>
          ` : ""}

          <!-- 4 Clean Inner Tabs -->
          <div class="ow-cc-itabs" id="ow-cc-itabs">
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "live" ? "active" : ""}" data-dtab="live">📡 Live &amp; History</button>
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "schedule" ? "active" : ""}" data-dtab="schedule">📈 Schedule &amp; Ramp</button>
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "gate" ? "active" : ""}" data-dtab="gate">🛡 Pool &amp; Inbox Gate</button>
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "message" ? "active" : ""}" data-dtab="message">✉ Message &amp; Tools</button>
          </div>

          <div class="ow-cc-ibody">
            <div class="ow-cc-pane ${this.ccDetailTab === "live" ? "active" : ""}" data-dpane="live" id="ow-cc-pane-live"></div>
            <div class="ow-cc-pane ${this.ccDetailTab === "schedule" ? "active" : ""}" data-dpane="schedule" id="ow-cc-pane-schedule"></div>
            <div class="ow-cc-pane ${this.ccDetailTab === "gate" ? "active" : ""}" data-dpane="gate" id="ow-cc-pane-gate"></div>
            <div class="ow-cc-pane ${this.ccDetailTab === "message" ? "active" : ""}" data-dpane="message" id="ow-cc-pane-message"></div>
          </div>

          <div class="ow-cc-save-foot" id="ow-cc-save-foot" style="display:${this.ccDetailTab === "live" ? "none" : "flex"};">
            <span style="font-size:12px;color:var(--text-muted);">Changes across Schedule, Pool &amp; Gate, and Message tabs are saved together cleanly.</span>
            <button type="button" class="btn btn-primary btn-sm" id="ow-cc-foot-save">💾 Save Plan for ${esc(selRow.name)}</button>
          </div>
        </section>
      </div>
    `;

    // Mount native <select id="aw-acc"> inside mobile switcher (always stays in DOM so collectAutoPayload works!)
    const mobSlot = shell.querySelector("#ow-cc-mobile-sw-slot");
    if (nativeAccSel && mobSlot) {
      nativeAccSel.style.maxWidth = "230px";
      mobSlot.appendChild(nativeAccSel);
    }

    // Mount coherent controls into Console Header
    const actsSlot = shell.querySelector("#ow-cc-cacts-slot");
    if (nativeAutoWrap) {
      const cb = nativeAutoWrap.querySelector("#aw-enabled");
      if (cb) {
        if (selRow.isPaused) {
          cb.checked = false;
          cb.disabled = true;
          nativeAutoWrap.style.opacity = "0.5";
        } else {
          cb.addEventListener("change", async () => {
            if (!selRow.cfg || !selRow.cfg.id) {
              toast("Click Save Plan to activate Auto Warmup");
              return;
            }
            const want = cb.checked;
            cb.disabled = true;
            try {
              await API.post(`/api/office/auto-warmup/configs/${selRow.cfg.id}/toggle`, { enabled: want });
              toast(`${selRow.name}: Auto Warmup ${want ? "enabled" : "paused"}!`);
              this.render(document.getElementById("page-content"));
            } catch (err) {
              cb.checked = !want;
              toast(err.message, "err");
              cb.disabled = false;
            }
          });
        }
      }
      actsSlot.appendChild(nativeAutoWrap);
    }
    if (nativeTgBtn) actsSlot.appendChild(nativeTgBtn);
    if (nativeSaveBtn) {
      nativeSaveBtn.style.flex = "none";
      nativeSaveBtn.textContent = "💾 Save Plan";
      actsSlot.appendChild(nativeSaveBtn);
    }
    if (nativeRunBtn) {
      nativeRunBtn.style.width = "auto";
      if (selRow.isPaused || selRow.unifiedState === "warmed_up" || selRow.unifiedState === "finished_warmup") {
        // Keep in DOM (hidden) so native listeners never NPE, and show coherent action instead!
        nativeRunBtn.style.display = "none";
        actsSlot.appendChild(nativeRunBtn);
        if (selRow.unifiedState === "warmed_up" || selRow.unifiedState === "finished_warmup") {
          const contB = document.createElement("button");
          contB.type = "button";
          contB.className = "btn btn-primary btn-sm";
          contB.textContent = `↻ Continue Warmup (Day ${selRow.curDay + 1}+)`;
          contB.onclick = () => this.openContinueWarmupModal(selRow.id);
          actsSlot.appendChild(contB);
        }
      } else if (selRow.isRunning && selRow.liveRun) {
        nativeRunBtn.style.display = "none";
        actsSlot.appendChild(nativeRunBtn);
        const stopB = document.createElement("button");
        stopB.type = "button";
        stopB.className = "btn btn-sm";
        stopB.style.cssText = "background:rgba(239,68,68,0.14);color:var(--danger);border:1px solid rgba(239,68,68,0.35);font-weight:700;";
        stopB.textContent = "■ Stop Live Run";
        stopB.onclick = async () => {
          stopB.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/runs/${selRow.liveRun.id}/stop`, {});
            toast(`Stop requested for ${selRow.name}`);
            this.render(document.getElementById("page-content"));
          } catch (err) { toast(err.message, "err"); stopB.disabled = false; }
        };
        actsSlot.appendChild(stopB);
      } else {
        nativeRunBtn.classList.add("btn-sm");
        nativeRunBtn.addEventListener("click", () => {
          this.ccDetailTab = "live";
          shell.querySelectorAll("#ow-cc-itabs .ow-cc-itab").forEach((x) => x.classList.toggle("active", x.dataset.dtab === "live"));
          shell.querySelectorAll(".ow-cc-pane").forEach((p) => p.classList.toggle("active", p.dataset.dpane === "live"));
          const foot = shell.querySelector("#ow-cc-save-foot");
          if (foot) foot.style.display = "none";
        });
        actsSlot.appendChild(nativeRunBtn);
      }
    }

    // ── Populate Inner Tab 1: Live & History ──
    const paneLive = shell.querySelector("#ow-cc-pane-live");
    const liveCard = document.createElement("div");
    liveCard.className = "ow-cc-live-card";
    liveCard.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--text-muted);">
          Live Pipeline &amp; Next Cycle · Active Domain: <span class="mono" style="color:var(--text);">${esc(selRow.winningDomain || selRow.primaryDomain || "Auto-pick")}</span>
        </div>
        <span style="font-size:11.5px;color:var(--text-muted);">
          ${selRow.isRunning ? "Live polling active" : (selRow.autoEnabled ? `🕒 ${_nextUtcCountdown(selRow.runHourUtc)}` : "Manual / Stopped")}
        </span>
      </div>
      ${selRow.isRunning && selRow.liveRun
        ? _renderMiniStepperHtml(selRow.liveRun.stage, selRow.liveRun.percent)
        : `<div style="font-size:12.5px;color:var(--text-muted);">${esc((selRow.cfg && selRow.cfg.last_status_summary) || "No active run right now. Click ▶ Run Cycle Now or switch to Schedule & Ramp to configure.")}</div>`}
    `;
    if (nativeRailStats) liveCard.appendChild(nativeRailStats);
    if (nativeRailMeta) liveCard.appendChild(nativeRailMeta);
    if (nativeLiveBox) liveCard.appendChild(nativeLiveBox);
    paneLive.appendChild(liveCard);

    // Burned Domains & Burned Bodies quick card inside Live & History
    const burnedCard = document.createElement("div");
    burnedCard.className = "ow-cc-live-card";
    burnedCard.style.flexDirection = "row";
    burnedCard.style.alignItems = "center";
    burnedCard.style.justifyContent = "space-between";
    burnedCard.style.flexWrap = "wrap";
    burnedCard.innerHTML = `
      <div style="font-size:12.5px;min-width:0;flex:1;">
        <b>Burned Spam Domains (${selRow.burnedDomains.length}):</b>
        ${selRow.burnedDomains.length
          ? selRow.burnedDomains.slice(0, 6).map((d) => `<span class="ow-cc-pill err mono" style="margin:2px 3px;">${esc(d)}</span>`).join("") + (selRow.burnedDomains.length > 6 ? `<span style="font-size:11.5px;color:var(--text-muted);margin-left:4px;">+${selRow.burnedDomains.length - 6} more</span>` : "")
          : `<span style="color:var(--success);font-weight:600;margin-left:5px;">0 burned — all domains clean ✓</span>`}
        ${selRow.burnedBodies.length ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;">Burned Spam Bodies: <b>${selRow.burnedBodies.length}</b> (subjects preserved)</div>` : ""}
      </div>
      ${selRow.burnedDomains.length ? `<button type="button" class="btn btn-ghost btn-sm" id="ow-cc-live-unburn">Inspect / Unburn</button>` : ""}
    `;
    paneLive.appendChild(burnedCard);
    burnedCard.querySelector("#ow-cc-live-unburn")?.addEventListener("click", () => openBurnedDomainsModal(selRow));

    if (historyDetails) {
      if (nativeToggleFailed) {
        const sum = historyDetails.querySelector("summary");
        if (sum) sum.appendChild(nativeToggleFailed);
      }
      paneLive.appendChild(historyDetails);
    } else {
      const emptyH = document.createElement("div");
      emptyH.style.cssText = "padding:18px;text-align:center;border:1px dashed var(--border);border-radius:11px;font-size:12.5px;color:var(--text-muted);";
      emptyH.textContent = `No cycle history recorded yet for ${selRow.name}.`;
      paneLive.appendChild(emptyH);
    }

    // ── Populate Inner Tab 2: Schedule & Ramp (+ 1-Click Full Presets!) ──
    const paneSched = shell.querySelector("#ow-cc-pane-schedule");
    const presetBar = document.createElement("div");
    presetBar.className = "ow-cc-presets-bar";
    presetBar.innerHTML = `
      <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">1-Click Ramp Plans:</span>
      ${FULL_PRESETS.map((p) => `<button type="button" class="btn btn-ghost btn-sm ow-cc-full-preset" data-pk="${p.key}">${esc(p.label)}</button>`).join("")}
    `;
    paneSched.appendChild(presetBar);
    if (card1Schedule) paneSched.appendChild(card1Schedule);

    presetBar.querySelectorAll(".ow-cc-full-preset").forEach((b) => {
      b.onclick = () => {
        const p = FULL_PRESETS.find((x) => x.key === b.dataset.pk);
        if (!p) return;
        const setInput = (id, val) => {
          const el = paneSched.querySelector(`#${id}`);
          if (el) { el.value = String(val); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
        };
        setInput("aw-start-vol", p.start);
        setInput("aw-ramp-mode", p.mode);
        setInput("aw-ramp-mult", p.mult);
        setInput("aw-ramp-step", p.step);
        setInput("aw-max-vol", p.cap);
        setInput("aw-target-days", p.days);
        setInput("aw-max-per-user", p.maxU);
        toast(`Applied "${p.label}" — click Save Plan to confirm`);
      };
    });

    // ── Populate Inner Tab 3: Pool & Inbox Gate ──
    const paneGate = shell.querySelector("#ow-cc-pane-gate");
    if (card2Pool) paneGate.appendChild(card2Pool);
    if (card3Gate) paneGate.appendChild(card3Gate);

    // ── Populate Inner Tab 4: Message & Tools ──
    const paneMsg = shell.querySelector("#ow-cc-pane-message");
    if (card4Message) paneMsg.appendChild(card4Message);

    // Replace staging content with our sleek Split-Pane Console
    body.innerHTML = "";
    body.appendChild(shell);

    // Render Left Slim Tenant Rail
    const renderRail = () => {
      const q = (this.ccRailSearch || "").trim().toLowerCase();
      const matched = rows.filter((r) => {
        if (!this.ccShowWarmedUp && !r.isPaused && r.unifiedState === "warmed_up" && r.id !== selRow.id) return false;
        return !q || `${r.name} ${r.primaryDomain}`.toLowerCase().includes(q);
      });
      const listEl = shell.querySelector("#ow-cc-rail-list");
      listEl.innerHTML = matched.map((r) => `
        <button type="button" class="ow-cc-rail-item ${r.id === selRow.id ? "active" : ""}" data-raid="${r.id}">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="ow-cc-dot" style="${_dotStyle(r)}"></span>
              <span style="font-size:12.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.name)}</span>
            </div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${r.isPaused ? "Paused" : `Day ${r.curDay}/${r.tgtDays || "∞"} · ${fmtNum(r.sentToday)} today`}
            </div>
          </div>
          ${r.burnedDomains.length ? `<span class="ow-cc-pill err" style="padding:1px 6px;font-size:10px;">🔥${r.burnedDomains.length}</span>` : ""}
        </button>
      `).join("") || `<div style="padding:12px;text-align:center;font-size:11.5px;color:var(--text-muted);">No matching tenants</div>`;

      listEl.querySelectorAll("[data-raid]").forEach((b) => {
        b.onclick = () => {
          this.autoAccountId = Number(b.dataset.raid);
          this.render(document.getElementById("page-content"));
        };
      });
    };
    renderRail();

    shell.querySelector("#ow-cc-rail-search")?.addEventListener("input", (e) => {
      this.ccRailSearch = e.target.value;
      renderRail();
    });
    shell.querySelector("#ow-cc-rail-show-warmed")?.addEventListener("change", (e) => {
      this.ccShowWarmedUp = !!e.target.checked;
      renderRail();
    });
    shell.querySelector("#ow-cc-back-board")?.addEventListener("click", () => {
      this.ccView = "board";
      this.render(document.getElementById("page-content"));
    });
    shell.querySelector("#ow-cc-bn-warmed")?.addEventListener("click", () => openConfirmWarmedModal(selRow));
    shell.querySelector("#ow-cc-bn-cont")?.addEventListener("click", () => this.openContinueWarmupModal(selRow.id));
    shell.querySelector("#ow-cc-foot-save")?.addEventListener("click", () => {
      const sb = document.getElementById("aw-save-btn");
      if (sb) sb.click();
    });

    // Wire 4 Inner Tabs (instant, zero re-fetch, keeps all form edits live!)
    shell.querySelectorAll("#ow-cc-itabs .ow-cc-itab").forEach((b) => {
      b.onclick = () => {
        this.ccDetailTab = b.dataset.dtab;
        shell.querySelectorAll("#ow-cc-itabs .ow-cc-itab").forEach((x) => x.classList.toggle("active", x.dataset.dtab === this.ccDetailTab));
        shell.querySelectorAll(".ow-cc-pane").forEach((p) => p.classList.toggle("active", p.dataset.dpane === this.ccDetailTab));
        const foot = shell.querySelector("#ow-cc-save-foot");
        if (foot) foot.style.display = this.ccDetailTab === "live" ? "none" : "flex";
      };
    });
  };
})();
