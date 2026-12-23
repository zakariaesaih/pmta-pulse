/* PMTA Pulse — Office 365 Warmup Cockpit (Master-Detail Queue + 4-Tab Tenant Console)
 * Strictly excludes already Warmed-Up accounts from the Warmup Queue;
 * surfaces Finished Ramp accounts with explicit Continue Warmup vs Mark Warmed Up (disappears from Warmup).
 */
(function () {
  "use strict";
  const PO = window.PagesOffice || (typeof PagesOffice !== "undefined" ? PagesOffice : null);
  if (!PO) return;

  const origRenderAuto = PO._renderAutoWarmupTab.bind(PO);
  const origStopPoll = PO._stopAutoPoll ? PO._stopAutoPoll.bind(PO) : () => {};

  // Persistent Cockpit UI state
  PO.ccRailFilter = PO.ccRailFilter || "all";   // "all" | "finished" | "running" | "attention" | "fresh"
  PO.ccRailSearch = PO.ccRailSearch || "";
  PO.ccDetailTab = PO.ccDetailTab || "live";    // "live" | "schedule" | "gate" | "message"
  PO.ccTrackerShowWarmed = Boolean(PO.ccTrackerShowWarmed);
  PO.ccTrackerSearch = PO.ccTrackerSearch || "";
  PO._ccPollTimer = null;

  const FULL_PRESETS = [
    { key: "gentle", label: "Gentle 8-Day (10 → 1,280)",   start: 10,   mode: "double",   mult: 2.0, step: 0, cap: 1280, days: 8, maxU: 10  },
    { key: "mid",    label: "Balanced 8-Day (20 → 2,000)", start: 20,   mode: "double",   mult: 2.0, step: 0, cap: 2000, days: 8, maxU: 25  },
    { key: "safe6",  label: "Safe 6-Day (1k → 8k)",        start: 1000, mode: "double",   mult: 2.0, step: 0, cap: 8000, days: 6, maxU: 100 },
    { key: "fast3",  label: "Fast 3-Day (2k → 8k)",        start: 2000, mode: "double",   mult: 2.0, step: 0, cap: 8000, days: 3, maxU: 100 },
  ];

  function ensureCCStyles() {
    let st = document.getElementById("ow-cc-styles");
    if (!st) {
      st = document.createElement("style");
      st.id = "ow-cc-styles";
      document.head.appendChild(st);
    }
    st.textContent = `
/* ── Office 365 Warmup Cockpit (Master-Detail) ── */
.ow-cc-shell{max-width:1460px;margin:0 auto;display:flex;flex-direction:column;gap:14px}

/* Top Hero */
.ow-cc-hero{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.ow-cc-hero-title{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.ow-cc-hero-title h2{margin:0;font-size:20px;font-weight:800;letter-spacing:-0.02em}
.ow-cc-hero-acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap}

/* 4-Card Slim Fleet KPI Strip */
.ow-cc-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:11px}
.ow-cc-kpi{
  text-align:left;background:var(--bg-card);border:1px solid var(--border);border-radius:12px;
  padding:12px 14px;display:flex;align-items:flex-start;justify-content:space-between;gap:10px;
  cursor:pointer;font-family:inherit;color:var(--text);min-width:0;
  transition:border-color .14s,transform .12s,box-shadow .14s;
}
.ow-cc-kpi:hover{border-color:var(--accent);transform:translateY(-1px)}
.ow-cc-kpi.active{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.ow-cc-kpi.fin-hi{border-color:rgba(34,197,94,0.65);background:rgba(34,197,94,0.08)}
.ow-cc-kpi-lbl{font-size:11.5px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.03em}
.ow-cc-kpi-val{font-size:23px;font-weight:800;line-height:1.15;margin-top:3px;font-variant-numeric:tabular-nums}
.ow-cc-kpi-sub{font-size:11.5px;color:var(--text-muted);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* Status Pills & Pulsing Dot */
@keyframes owCcPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(1.25)}}
.ow-cc-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex-shrink:0}
.ow-cc-dot.run{background:var(--accent);animation:owCcPulse 1.4s ease-in-out infinite}
.ow-cc-dot.fin{background:var(--success)}
.ow-cc-dot.err{background:var(--danger)}
.ow-cc-dot.fresh{background:var(--warning)}
.ow-cc-dot.idle{background:var(--text-muted);opacity:.5}
.ow-cc-pill{
  display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;
  font-size:11px;font-weight:700;line-height:1.35;white-space:nowrap;border:1px solid transparent;
}
.ow-cc-pill.live{background:rgba(59,130,246,0.14);color:var(--accent);border-color:rgba(59,130,246,0.34)}
.ow-cc-pill.ok{background:rgba(34,197,94,0.14);color:var(--success);border-color:rgba(34,197,94,0.34)}
.ow-cc-pill.warn{background:rgba(245,158,11,0.15);color:var(--warning);border-color:rgba(245,158,11,0.38)}
.ow-cc-pill.err{background:rgba(239,68,68,0.14);color:var(--danger);border-color:rgba(239,68,68,0.36)}
.ow-cc-pill.muted{background:rgba(148,163,184,0.12);color:var(--text-muted);border-color:var(--border)}

/* Top Module Tabs */
.ow-cc-modbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.ow-cc-modpills{
  display:inline-flex;gap:4px;background:var(--bg-card);border:1px solid var(--border);
  border-radius:11px;padding:4px;flex-wrap:wrap;
}
.ow-cc-modtab{
  border:none;background:transparent;color:var(--text-muted);font-family:inherit;
  font-size:12.5px;font-weight:700;padding:7px 12px;border-radius:8px;cursor:pointer;
  display:inline-flex;align-items:center;gap:6px;transition:all .14s;white-space:nowrap;
}
.ow-cc-modtab:hover{color:var(--text);background:var(--bg-input)}
.ow-cc-modtab.active{background:var(--accent);color:#fff}
.ow-cc-modcnt{
  font-size:10.5px;padding:1px 6px;border-radius:999px;font-weight:800;
  background:rgba(148,163,184,0.18);
}
.ow-cc-modtab.active .ow-cc-modcnt{background:rgba(255,255,255,0.22);color:#fff}

/* Master-Detail Split Cockpit */
.ow-cc-split{display:grid;grid-template-columns:285px minmax(0,1fr);gap:14px;align-items:start}
.ow-cc-rail{
  background:var(--bg-card);border:1px solid var(--border);border-radius:14px;
  overflow:hidden;position:sticky;top:14px;
}
.ow-cc-rail-hd{padding:11px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:8px}
.ow-cc-rail-search{
  width:100%;padding:7px 10px;border-radius:8px;border:1px solid var(--border);
  background:var(--bg-input);color:var(--text);font-size:12px;font-family:inherit;
}
.ow-cc-rfilters{display:flex;gap:4px;flex-wrap:wrap}
.ow-cc-rf{
  border:1px solid var(--border);background:var(--bg-input);color:var(--text-muted);
  border-radius:7px;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;
  transition:all .12s;
}
.ow-cc-rf:hover{color:var(--text);border-color:var(--accent)}
.ow-cc-rf.active{background:var(--accent);color:#fff;border-color:var(--accent)}
.ow-cc-rail-list{padding:8px;max-height:660px;overflow-y:auto;display:flex;flex-direction:column;gap:6px}
.ow-cc-titem{
  width:100%;text-align:left;padding:10px 11px;border-radius:10px;border:1px solid var(--border);
  background:var(--bg-input);color:var(--text);cursor:pointer;font-family:inherit;
  transition:all .14s;display:flex;flex-direction:column;gap:4px;
}
.ow-cc-titem:hover{border-color:var(--accent)}
.ow-cc-titem.selected{background:var(--accent-soft,rgba(59,130,246,0.11));border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.ow-cc-titem.is-fin{border-color:rgba(34,197,94,0.65)}
.ow-cc-trow1{display:flex;align-items:center;justify-content:space-between;gap:6px}
.ow-cc-tname{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:800;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ow-cc-tdom{font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ow-cc-tprog{display:flex;align-items:center;gap:7px;font-size:11px;margin-top:2px}
.ow-cc-tbar{flex:1;height:5px;border-radius:999px;background:var(--border);overflow:hidden}
.ow-cc-tbar>span{display:block;height:100%;border-radius:999px}

/* Right Tenant Console */
.ow-cc-console{background:var(--bg-card);border:1px solid var(--border);border-radius:14px;overflow:hidden;min-width:0}
.ow-cc-chead{
  padding:14px 16px;border-bottom:1px solid var(--border);
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
}
.ow-cc-csub{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:12px;color:var(--text-muted);margin-top:4px}
.ow-cc-cacts{display:flex;align-items:center;gap:7px;flex-wrap:wrap}

/* 4 Focused Sub-Tabs */
.ow-cc-itabs{
  display:flex;align-items:center;gap:4px;padding:0 14px;background:var(--bg-input);
  border-bottom:1px solid var(--border);overflow-x:auto;white-space:nowrap;
}
.ow-cc-itab{
  border:none;border-bottom:2.5px solid transparent;background:transparent;color:var(--text-muted);
  padding:10px 13px;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit;transition:all .14s;
}
.ow-cc-itab:hover{color:var(--text)}
.ow-cc-itab.active{color:var(--accent);border-bottom-color:var(--accent)}
.ow-cc-ibody{padding:16px}
.ow-cc-pane{display:none;flex-direction:column;gap:14px}
.ow-cc-pane.active{display:flex}

/* Callouts & Finished Banner */
.ow-cc-callout{
  padding:12px 14px;border-radius:11px;border:1px solid var(--border);
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:12.5px;
}
.ow-cc-callout.err{background:rgba(239,68,68,0.09);border-color:rgba(239,68,68,0.42)}
.ow-cc-callout.fin{background:rgba(34,197,94,0.10);border:1.5px solid rgba(34,197,94,0.65)}
.ow-cc-callout.warn{background:rgba(245,158,11,0.10);border-color:rgba(245,158,11,0.45)}

/* 5-Stage Visual Pipeline Stepper */
.ow-cc-pipe{
  padding:14px;border-radius:12px;background:var(--bg-input);border:1px solid var(--border);
  display:flex;flex-direction:column;gap:11px;
}
.ow-cc-stepper5{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
.ow-cc-sbox{
  padding:9px 10px;border-radius:9px;border:1px solid var(--border);background:var(--bg-card);
  display:flex;flex-direction:column;gap:3px;min-width:0;
}
.ow-cc-sbox.done{border-color:rgba(34,197,94,0.55);background:rgba(34,197,94,0.08)}
.ow-cc-sbox.active{border-color:var(--accent);background:rgba(59,130,246,0.10);box-shadow:0 0 0 1px var(--accent)}
.ow-cc-sbox.fail{border-color:rgba(239,68,68,0.6);background:rgba(239,68,68,0.09)}
.ow-cc-snum{display:flex;justify-content:space-between;font-size:10.5px;font-weight:800;color:var(--text-muted);text-transform:uppercase}
.ow-cc-sbox.done .ow-cc-snum{color:var(--success)}
.ow-cc-sbox.active .ow-cc-snum{color:var(--accent)}
.ow-cc-sbox.fail .ow-cc-snum{color:var(--danger)}
.ow-cc-stitle{font-size:12.5px;font-weight:800}
.ow-cc-sdet{font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* Side-by-Side Primary -> Backup Lanes */
.ow-cc-lanes{display:grid;grid-template-columns:1fr 68px 1fr;gap:10px;align-items:stretch}
.ow-cc-lane{
  padding:12px 14px;border-radius:11px;border:1px solid var(--border);background:var(--bg-input);
  display:flex;flex-direction:column;gap:5px;min-width:0;
}
.ow-cc-lane.primary{border-left:3.5px solid var(--accent)}
.ow-cc-lane.backup{border-left:3.5px solid var(--success)}
.ow-cc-lane.backup.missing{border:1.5px dashed rgba(245,158,11,0.65);background:rgba(245,158,11,0.07)}
.ow-cc-larrow{
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  text-align:center;font-size:10.5px;font-weight:700;color:var(--text-muted);line-height:1.2;
}

/* Presets Bar & Save Footer */
.ow-cc-presets-bar{
  display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:10px 12px;
  border-radius:11px;background:var(--bg-input);border:1px solid var(--border);
}
.ow-cc-save-foot{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:11px 16px;border-top:1px solid var(--border);background:var(--bg-input);
}

/* Mobile Tenant Picker & Modal */
.ow-cc-mob-bar{display:none;align-items:center;gap:8px;padding:10px 12px;background:var(--bg-card);border:1px solid var(--border);border-radius:12px}
.ow-cc-modal-bg{
  position:fixed;inset:0;z-index:2100;background:rgba(0,0,0,0.58);
  display:flex;align-items:center;justify-content:center;padding:16px;
}
.ow-cc-modal{
  width:100%;max-width:540px;background:var(--bg-card);border:1px solid var(--border);
  border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,0.4);overflow:hidden;
}

@media (max-width: 1080px){
  .ow-cc-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ow-cc-split{grid-template-columns:1fr}
  .ow-cc-rail{display:none}
  .ow-cc-mob-bar{display:flex}
  .ow-cc-stepper5{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ow-cc-lanes{grid-template-columns:1fr}
  .ow-cc-larrow{flex-direction:row;gap:6px;padding:2px 0}
}
@media (max-width: 600px){
  .ow-cc-kpis{grid-template-columns:1fr}
  .ow-cc-chead,.ow-cc-ibody{padding:12px}
}
`;
  }

  function _stopAllPolls() {
    origStopPoll();
    if (PO._ccPollTimer) {
      clearTimeout(PO._ccPollTimer);
      PO._ccPollTimer = null;
    }
  }
  PO._stopAutoPoll = _stopAllPolls;

  function _calcNextVol(cfg) {
    if (!cfg) return 20;
    const start = Math.max(1, Number(cfg.start_volume || 20));
    const mode = String(cfg.ramp_mode || "add").toLowerCase();
    const step = Number(cfg.ramp_step != null ? cfg.ramp_step : 10);
    const mult = Number(cfg.ramp_multiplier || 1.5);
    const cap = Math.max(1, Number(cfg.max_daily_volume || 5000));
    const d = Math.max(1, Number(cfg.current_day || 0) + 1);
    let vol = start;
    if (mode === "double") vol = Math.round(start * Math.pow(2, d - 1));
    else if (mode === "multiply") vol = Math.round(start * Math.pow(mult, d - 1));
    else if (mode === "add") vol = start + (d - 1) * step;
    return Math.min(cap, Math.max(1, vol));
  }

  function _derive5Stage(stageText, pct, status) {
    const st = String(status || "").toLowerCase();
    const s = String(stageText || "").toLowerCase();
    const p = Number(pct || 0);
    if (st === "completed" || p >= 100) return 5;
    if (s.includes("sending") || s.includes("batch") || s.includes("preparing") || p >= 55) return 5;
    if (s.includes("stage 4") || s.includes("from name") || s.includes("from:")) return 4;
    if (s.includes("stage 3") || s.includes("subject")) return 3;
    if (s.includes("stage 2") || s.includes("body")) return 2;
    if (s.includes("stage 1") || s.includes("domain") || s.includes("probe") || st === "running" || st === "aborted_spam") return 1;
    return 0;
  }

  function _buildUnifiedRows(accounts, autoConfigs, autoRuns, trackerData, savedMailboxes, warmupLists) {
    const cfgByAcc = new Map((autoConfigs || []).map((c) => [Number(c.account_id), c]));
    const trkByAcc = new Map(((trackerData && trackerData.accounts) || []).map((x) => [Number(x.account_id), x]));
    const mbById = new Map((savedMailboxes || []).map((m) => [Number(m.id), m]));
    const listById = new Map((warmupLists || []).map((l) => [Number(l.id), l]));

    const latestRunByAcc = new Map();
    const liveRunByAcc = new Map();
    for (const r of (autoRuns || [])) {
      const aid = Number(r.account_id || 0);
      if (!aid) continue;
      if (!latestRunByAcc.has(aid)) latestRunByAcc.set(aid, r);
      if (String(r.status || "").toLowerCase() === "running" && !liveRunByAcc.has(aid)) liveRunByAcc.set(aid, r);
    }

    return (accounts || []).map((acc) => {
      const aid = Number(acc.id);
      const cfg = cfgByAcc.get(aid) || null;
      const trk = trkByAcc.get(aid) || null;
      const lrun = latestRunByAcc.get(aid) || null;
      const liveRun = liveRunByAcc.get(aid) || null;
      const isPaused = Boolean(acc.is_paused);
      const bm = acc.warmup_bookmark || null;
      const bmSt = String((bm && bm.status) || "").toLowerCase();
      const acSt = String((cfg && cfg.status) || "").toLowerCase();

      // Strictly detect Warmed-Up independent of pause state so warmed accounts NEVER leak into Warmup Queue
      const isWarmedUp = Boolean(acc.is_warmed_up || bmSt === "warmed_up" || (trk && trk.label === "warmed_up"));
      const curDay = cfg ? Number(cfg.current_day || 0) : Number((bm && bm.current_day) || (trk && trk.current_day) || 0);
      const tgtDays = cfg ? Number(cfg.target_days || 0) : Number((bm && bm.target_days) || (trk && trk.target_days) || 0);
      const totalSent = Number((trk && trk.total_sent) || (acc.warmup_stats && acc.warmup_stats.total_sent) || 0);
      const sentToday = Number((trk && trk.sent_today) || 0);
      const delivPct = trk && trk.delivery_pct != null ? trk.delivery_pct : null;

      const isFinished = !isWarmedUp && (
        bmSt === "finished_warmup" ||
        bmSt === "completed" ||
        acSt === "completed" ||
        (tgtDays > 0 && curDay >= tgtDays && Boolean(cfg))
      );
      const isRunning = !isWarmedUp && !isPaused && Boolean(liveRun || (cfg && cfg.is_running) || acSt === "running");
      const isFresh = !isWarmedUp && !isFinished && !isRunning && curDay === 0 && totalSent === 0;

      const lastStatus = String((lrun && lrun.status) || acSt || "").toLowerCase();
      const isAborted = !isWarmedUp && !isFinished && (acSt === "aborted_spam" || acSt === "error" || lastStatus === "aborted_spam" || lastStatus === "failed");

      const primaryMbIds = Array.isArray(cfg && cfg.test_mailbox_ids) ? cfg.test_mailbox_ids.map(Number) : [];
      const backupMbIds = Array.isArray(cfg && cfg.backup_test_mailbox_ids) ? cfg.backup_test_mailbox_ids.map(Number) : [];
      const primaryMbs = primaryMbIds.map((id) => mbById.get(id)).filter(Boolean);
      const backupMbs = backupMbIds.map((id) => mbById.get(id)).filter(Boolean);
      const primaryList = cfg && cfg.warmup_list_id ? listById.get(Number(cfg.warmup_list_id)) : null;
      const backupList = cfg && cfg.backup_warmup_list_id ? listById.get(Number(cfg.backup_warmup_list_id)) : null;
      const hasBackup = backupMbs.length > 0;

      const burnedDomains = Array.isArray(cfg && cfg.burned_domains) ? cfg.burned_domains : [];
      const burnedBodies = Array.isArray(cfg && cfg.burned_bodies) ? cfg.burned_bodies : [];

      const needsHelp = !isWarmedUp && !isPaused && (isAborted || (!hasBackup && Boolean(cfg && cfg.enabled)));

      const h = acc.latest_health || acc.health || null;
      const domH = Number((h && h.domains_healthy) || acc.verified_domains_count || 0);
      const domT = Number((h && h.domains_total) || acc.db_domains_count || 0);
      const licFree = h
        ? Number(h.licenses_available || 0)
        : Math.max(0, Number(acc.licenses_total || 0) - Number(acc.licenses_used || 0));

      const nextVol = isFinished || isWarmedUp ? 0 : _calcNextVol(cfg);
      const maxPerUser = Math.max(1, Number((cfg && cfg.max_emails_per_user) || 25));
      const nextUsers = nextVol > 0 ? Math.max(1, Math.ceil(nextVol / maxPerUser)) : 0;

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
        isWarmedUp,
        isFinished,
        isRunning,
        isFresh,
        isAborted,
        needsHelp,
        hasBackup,
        autoEnabled: Boolean(cfg && cfg.enabled && !isPaused && !isWarmedUp && !isFinished),
        curDay,
        tgtDays,
        nextVol,
        nextUsers,
        maxPerUser,
        sentToday,
        totalSent,
        delivPct,
        primaryMbs,
        backupMbs,
        primaryList,
        backupList,
        burnedDomains,
        burnedBodies,
        domH,
        domT,
        licFree,
        runHourUtc: cfg && cfg.run_hour_utc != null ? Number(cfg.run_hour_utc) : 9,
        winningDomain: String((liveRun && liveRun.winning_domain) || (lrun && lrun.winning_domain) || (trk && trk.winning_domain) || ""),
        dailySeries: (trk && trk.daily_series) || [],
      };
    });
  }

  // ── Modal: Burned Spam Domains Inspector ──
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
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Permanently skipped per mailbox after landing in Spam/Junk during pre-warmup probes.</div>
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
      const close = () => wrap.remove();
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
          } catch (err) { toast(err.message, "err"); btn.disabled = false; }
        };
      });
      const resetAll = wrap.querySelector("#ow-cc-unburn-all");
      if (resetAll) {
        resetAll.onclick = async () => {
          resetAll.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/configs/${cid}/reset-burned`, {});
            toast(`Reset all burned domains on ${row.name}`);
            close();
            PO.render(document.getElementById("page-content"));
          } catch (err) { toast(err.message, "err"); resetAll.disabled = false; }
        };
      }
    };
    paint();
    document.body.appendChild(wrap);
  }

  // ── Modal: Mark as Warmed Up & Remove Completely from Warmup Section ──
  function openMarkWarmedUpModal(row) {
    const existing = document.getElementById("ow-cc-modal-root");
    if (existing) existing.remove();
    const wrap = document.createElement("div");
    wrap.id = "ow-cc-modal-root";
    const early = !row.isFinished && row.tgtDays > 0 && row.curDay < row.tgtDays;
    wrap.innerHTML = `
      <div class="ow-cc-modal-bg" id="ow-cc-mw-bg">
        <div class="ow-cc-modal" style="max-width:470px;">
          <div style="padding:14px 16px;border-bottom:1px solid var(--border);font-size:15px;font-weight:800;">
            ✅ Mark "${esc(row.name)}" as Warmed Up?
          </div>
          <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;color:var(--text-muted);line-height:1.5;">
            ${early ? `<div class="alert alert-warning" style="margin:0;font-size:12px;">⚠ <b>${esc(row.name)}</b> is on <b>Day ${row.curDay}/${row.tgtDays}</b> (${fmtNum(row.totalSent)} total sent).</div>` : ""}
            <div>
              • Stops Auto Warmup immediately and marks <b>${esc(row.name)}</b> as production-ready.<br>
              • <b>Removes it completely from the Warmup Queue</b> so your warmup page stays focused only on fresh &amp; warming-up accounts.<br>
              • You can always find it later in <b>Accounts &amp; Health</b> and click <i>Continue Warmup</i> if you ever want it back.
            </div>
          </div>
          <div style="padding:11px 16px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-mw-cancel">Cancel</button>
            <button type="button" class="btn btn-success btn-sm" id="ow-cc-mw-ok">✅ Mark Warmed Up &amp; Remove from Warmup</button>
          </div>
        </div>
      </div>
    `;
    const close = () => wrap.remove();
    wrap.querySelector("#ow-cc-mw-cancel").onclick = close;
    wrap.querySelector("#ow-cc-mw-bg").onclick = (e) => { if (e.target.id === "ow-cc-mw-bg") close(); };
    wrap.querySelector("#ow-cc-mw-ok").onclick = async () => {
      const okBtn = wrap.querySelector("#ow-cc-mw-ok");
      okBtn.disabled = true;
      okBtn.textContent = "Marking Warmed Up...";
      try {
        await API.post(`/api/office/accounts/${row.id}/mark-warmed-up`, { cleanup_vmtas: false });
        close();
        toast(`✅ ${row.name} marked as Warmed Up and removed from the Warmup Queue!`);
        if (Number(PO.autoAccountId) === Number(row.id)) PO.autoAccountId = null;
        PO.render(document.getElementById("page-content"));
      } catch (err) {
        toast(err.message, "err");
        okBtn.disabled = false;
        okBtn.textContent = "✅ Mark Warmed Up & Remove from Warmup";
      }
    };
    document.body.appendChild(wrap);
  }

  // Keep navigation helpers compatible across Pulse
  PO.goToAuto = function (accountId) {
    this.autoAccountId = accountId;
    this.subTab = "auto";
    this.ccDetailTab = "live";
    this.render(document.getElementById("page-content"));
  };
  PO.goToSend = function (accountId) {
    this.selectedAccountId = accountId;
    this.subTab = "send";
    this.render(document.getElementById("page-content"));
  };

  // ── Main Render Entry ──
  PO.render = async function (container) {
    ensureCCStyles();
    PagesCore.stopTimers();
    this._stopAutoPoll();

    if (!this.subTab || this.subTab === "center") this.subTab = "auto";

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

    const allRows = _buildUnifiedRows(accounts, autoConfigs, autoRuns, trackerData, savedMailboxes, warmupLists);
    // Warmup Queue STRICTLY excludes already Warmed-Up accounts!
    const queueRows = allRows.filter((r) => !r.isWarmedUp);
    const warmedHiddenCount = allRows.length - queueRows.length;
    const inWarmupAccounts = accounts.filter((a) => {
      const r = allRows.find((x) => x.id === Number(a.id));
      return r && !r.isWarmedUp;
    });

    const liveN = queueRows.filter((r) => r.isRunning).length;
    const autoOnN = queueRows.filter((r) => r.autoEnabled).length;
    const finN = queueRows.filter((r) => r.isFinished).length;
    const freshN = queueRows.filter((r) => r.isFresh).length;
    const warmingN = queueRows.filter((r) => !r.isFinished && !r.isFresh).length;
    const helpN = queueRows.filter((r) => r.needsHelp).length;
    const sentTodayTotal = Number((trackerData.summary && trackerData.summary.sent_today) || allRows.reduce((s, r) => s + r.sentToday, 0));
    const sentAllTotal = Number((trackerData.summary && trackerData.summary.sent_all_time) || allRows.reduce((s, r) => s + r.totalSent, 0));
    const delivAllPct = (trackerData.summary && trackerData.summary.delivery_pct != null) ? `${trackerData.summary.delivery_pct}%` : "—";

    container.innerHTML = `
      <div class="ow-cc-shell">
        <!-- Header -->
        <div class="ow-cc-hero">
          <div class="ow-cc-hero-title">
            <h2>⚡ Office 365 Warmup &amp; Health</h2>
            <span class="ow-cc-pill live">${liveN} Running Live · ${autoOnN} Auto ON${warmedHiddenCount ? ` · ${warmedHiddenCount} Warmed Hidden` : ""}</span>
          </div>
          <div class="ow-cc-hero-acts">
            <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-check-health">🛡 Check All Health</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="App.go('office')">Office SMTP Test →</button>
          </div>
        </div>

        <!-- 4-Card Slim Fleet KPI Strip -->
        <div class="ow-cc-kpis">
          <button type="button" class="ow-cc-kpi ${this.subTab === "auto" && this.ccRailFilter === "all" ? "active" : ""}" data-kpi-rf="all">
            <div style="min-width:0;">
              <div class="ow-cc-kpi-lbl">Warmup Queue</div>
              <div class="ow-cc-kpi-val">${queueRows.length}</div>
              <div class="ow-cc-kpi-sub">${warmingN} warming · ${freshN} fresh · ${finN} finished</div>
            </div>
            <span class="ow-cc-pill live">${autoOnN} Auto ON</span>
          </button>

          <button type="button" class="ow-cc-kpi ${finN ? "fin-hi" : ""} ${this.subTab === "auto" && this.ccRailFilter === "finished" ? "active" : ""}" data-kpi-rf="finished">
            <div style="min-width:0;">
              <div class="ow-cc-kpi-lbl">Finished — Decide</div>
              <div class="ow-cc-kpi-val" style="color:${finN ? "var(--success)" : "var(--text-muted)"};">${finN}</div>
              <div class="ow-cc-kpi-sub">${finN ? "Continue Warmup or Mark Warmed Up" : "No pending finishes"}</div>
            </div>
            <span class="ow-cc-pill ${finN ? "ok" : "muted"}">${finN ? "Choose Action" : "All Clear"}</span>
          </button>

          <button type="button" class="ow-cc-kpi ${this.subTab === "auto" && this.ccRailFilter === "attention" ? "active" : ""}" data-kpi-rf="attention">
            <div style="min-width:0;">
              <div class="ow-cc-kpi-lbl">Needs Attention</div>
              <div class="ow-cc-kpi-val" style="color:${helpN ? "var(--danger)" : "var(--success)"};">${helpN}</div>
              <div class="ow-cc-kpi-sub">${helpN ? "Spam abort or missing Backup Lane" : "All active lanes healthy"}</div>
            </div>
            <span class="ow-cc-pill ${helpN ? "err" : "ok"}">${helpN ? "Action Needed" : "Healthy"}</span>
          </button>

          <div class="ow-cc-kpi" style="cursor:default;">
            <div style="min-width:0;">
              <div class="ow-cc-kpi-lbl">Warmup Sent Today</div>
              <div class="ow-cc-kpi-val">${fmtNum(sentTodayTotal)}</div>
              <div class="ow-cc-kpi-sub">${fmtNum(sentAllTotal)} all-time · ${delivAllPct} deliv</div>
            </div>
            <span class="ow-cc-pill ok">${delivAllPct}</span>
          </div>
        </div>

        <!-- Clean Top-Level Module Switcher -->
        <div class="ow-cc-modbar">
          <div class="ow-cc-modpills" id="ow-cc-modtabs">
            <button type="button" class="ow-cc-modtab ${this.subTab === "auto" ? "active" : ""}" data-mtab="auto">
              ⚡ Warmup Queue <span class="ow-cc-modcnt">${queueRows.length}</span>
            </button>
            <button type="button" class="ow-cc-modtab ${this.subTab === "accounts" ? "active" : ""}" data-mtab="accounts">
              🛡 Accounts &amp; Health <span class="ow-cc-modcnt">${accounts.length}</span>
            </button>
            <button type="button" class="ow-cc-modtab ${this.subTab === "send" ? "active" : ""}" data-mtab="send">
              🚀 Manual Send <span class="ow-cc-modcnt">${inWarmupAccounts.length}</span>
            </button>
            <button type="button" class="ow-cc-modtab ${this.subTab === "lists" ? "active" : ""}" data-mtab="lists">
              📋 Warmup Lists <span class="ow-cc-modcnt">${warmupLists.length}</span>
            </button>
            <button type="button" class="ow-cc-modtab ${this.subTab === "tracker" ? "active" : ""}" data-mtab="tracker">
              📈 Progress Tracker <span class="ow-cc-modcnt">${queueRows.length}</span>
            </button>
          </div>
        </div>

        <div id="ow-cc-body"></div>
      </div>
    `;

    // Wire KPI filter clicks
    container.querySelectorAll("[data-kpi-rf]").forEach((btn) => {
      btn.onclick = () => {
        this.subTab = "auto";
        this.ccRailFilter = btn.dataset.kpiRf;
        this.render(container);
      };
    });

    // Wire Top Module Tabs
    container.querySelectorAll("#ow-cc-modtabs .ow-cc-modtab").forEach((btn) => {
      btn.onclick = () => {
        this.subTab = btn.dataset.mtab;
        this.render(container);
      };
    });

    // Wire Check All Health
    const chkBtn = document.getElementById("ow-cc-check-health");
    if (chkBtn) {
      chkBtn.onclick = async () => {
        chkBtn.disabled = true;
        toast("Auditing all active Office accounts...");
        try {
          await API.post("/api/office/health-check-all", {});
          toast("All Office accounts checked!");
          this.render(container);
        } catch (err) { toast(err.message, "err"); }
        finally { chkBtn.disabled = false; }
      };
    }

    const body = document.getElementById("ow-cc-body");
    if (this.subTab === "accounts") {
      this._renderAccountsTab(body, accounts, servers, autoConfigs, trackerData);
    } else if (this.subTab === "send") {
      this._renderWarmupSendTab(body, inWarmupAccounts, servers, warmupLists, historyLogs, savedMailboxes);
    } else if (this.subTab === "lists") {
      this._renderListsTab(body, warmupLists);
    } else if (this.subTab === "tracker") {
      this._renderCCTracker(body, allRows, queueRows, warmedHiddenCount, container);
    } else {
      this._renderCockpit(body, queueRows, allRows, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns, warmedHiddenCount, container);
    }
  };

  // ── MODULE 1: Master-Detail Warmup Queue Cockpit (ZERO Warmed-Up Accounts!) ──
  PO._renderCockpit = function (body, queueRows, allRows, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns, warmedHiddenCount, container) {
    if (!queueRows.length) {
      body.innerHTML = `
        <div class="card" style="padding:36px;text-align:center;">
          <div style="font-size:34px;margin-bottom:8px;">🎉</div>
          <h3 style="margin:0 0 6px;">Warmup Queue Empty</h3>
          <p style="color:var(--text-muted);font-size:13px;max-width:480px;margin:0 auto 14px;">
            All ${warmedHiddenCount} Office account(s) are marked <b>Warmed Up ✓</b> and hidden from the Warmup section.
            When you add a fresh Office account, it will automatically appear here as <b>🆕 Fresh</b>.
          </p>
          <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-empty-health">Open Accounts &amp; Health (${allRows.length}) →</button>
        </div>
      `;
      body.querySelector("#ow-cc-empty-health")?.addEventListener("click", () => {
        this.subTab = "accounts";
        this.render(container);
      });
      return;
    }

    // Ensure selected account is ALWAYS inside queueRows (never a hidden Warmed-Up account!)
    const orderRank = (r) => (r.isFinished ? 0 : (r.isRunning ? 1 : (r.isAborted ? 2 : (r.isFresh ? 3 : 4))));
    const sortedQueue = [...queueRows].sort((a, b) => (orderRank(a) - orderRank(b)) || a.name.localeCompare(b.name));

    const matchesRailFilter = (r) => {
      if (this.ccRailFilter === "finished") return r.isFinished;
      if (this.ccRailFilter === "running") return r.isRunning;
      if (this.ccRailFilter === "attention") return r.needsHelp;
      if (this.ccRailFilter === "fresh") return r.isFresh;
      return true;
    };
    const filteredFirst = sortedQueue.find(matchesRailFilter);
    const curHit = sortedQueue.find((r) => r.id === Number(this.autoAccountId));
    if (!curHit || (this.ccRailFilter !== "all" && !matchesRailFilter(curHit) && filteredFirst)) {
      this.autoAccountId = (filteredFirst || sortedQueue[0]).id;
    }
    const selRow = sortedQueue.find((r) => r.id === Number(this.autoAccountId)) || sortedQueue[0];

    // Render original _renderAutoWarmupTab into a staging container so ALL 40+ native form & studio handlers stay intact!
    const stage = document.createElement("div");
    body.innerHTML = "";
    body.appendChild(stage);
    origRenderAuto(stage, accounts, servers, warmupLists, savedMailboxes, autoConfigs, autoRuns);

    const studioGrid = stage.querySelector(".ow-studio-grid");
    const leftCol = studioGrid ? studioGrid.children[0] : null;
    const rightRail = studioGrid ? studioGrid.querySelector(".ow-studio-rail") : null;
    const historyDetails = [...stage.children].find((el) => el.tagName === "DETAILS");

    const cards = leftCol ? [...leftCol.children] : [];
    const card1Schedule = cards[0] || null;
    const card2Pool = cards[1] || null;
    const card3Gate = cards[2] || null;
    const card4Message = cards[3] || null;
    if (card4Message && card4Message.tagName === "DETAILS") card4Message.open = true;
    if (historyDetails) historyDetails.open = true;

    const nativeAccSel = stage.querySelector("#aw-acc");
    const nativeAutoWrap = rightRail ? rightRail.querySelector("#aw-enabled")?.closest("label") : null;
    const nativeRunBtn = rightRail ? rightRail.querySelector("#aw-run-now-btn") : null;
    const nativeSaveBtn = rightRail ? rightRail.querySelector("#aw-save-btn") : null;
    const nativeTgBtn = rightRail ? rightRail.querySelector("#aw-tg-btn") : null;
    const nativeLiveBox = rightRail ? rightRail.querySelector("#aw-live-box") : null;
    const nativeRailStats = rightRail ? rightRail.querySelector(".ow-rail-stats") : null;
    const nativeRailMeta = rightRail ? rightRail.querySelector("#aw-rail-meta") : null;
    const nativeToggleFailed = rightRail ? rightRail.querySelector("#aw-toggle-failed") : null;

    // Filter counts for Left Rail
    const finN = sortedQueue.filter((r) => r.isFinished).length;
    const liveN = sortedQueue.filter((r) => r.isRunning).length;
    const helpN = sortedQueue.filter((r) => r.needsHelp).length;
    const freshN = sortedQueue.filter((r) => r.isFresh).length;

    const capNormal = Number((selRow.cfg && (selRow.cfg.stage_max_attempts || selRow.cfg.max_inbox_attempts)) || 5);
    const hiThresh = Number((selRow.cfg && selRow.cfg.high_vol_threshold) || 1000);
    const capHi = Number((selRow.cfg && selRow.cfg.high_vol_max_attempts) || 10);
    const activeCap = selRow.nextVol > hiThresh ? capHi : capNormal;
    const imapWait = Number((selRow.cfg && selRow.cfg.inbox_wait_seconds) || 60);

    const activeRun = selRow.liveRun || selRow.lrun || null;
    const liveStageText = (selRow.liveRun && selRow.liveRun.stage) || (selRow.cfg && selRow.cfg.last_status_summary) || (activeRun && activeRun.stage) || "";
    const livePct = selRow.liveRun ? Number(selRow.liveRun.percent || 10) : (selRow.isFinished ? 100 : (activeRun && activeRun.status === "completed" ? 100 : 0));
    const stageIdx = _derive5Stage(liveStageText, livePct, selRow.liveRun ? "running" : (selRow.cfg && selRow.cfg.status));
    const activeLane = String((selRow.liveRun && selRow.liveRun.winning_lane) || (liveStageText.toLowerCase().includes("[backup]") ? "backup" : "primary"));

    const stages5 = [
      { n: 1, title: "Domain Probe", detail: stageIdx === 1 ? `Testing up to ${activeCap} clean domains` : (stageIdx > 1 ? "Inbox verified ✓" : `Cap ${activeCap} · ${selRow.burnedDomains.length} burned`) },
      { n: 2, title: "Body Probe",   detail: stageIdx > 2 ? "Inbox verified ✓" : `Up to ${activeCap} neutral bodies` },
      { n: 3, title: "Subject Probe",detail: stageIdx > 3 ? "Inbox verified ✓" : `Up to ${activeCap} subjects` },
      { n: 4, title: "From Name",    detail: stageIdx > 4 ? "Inbox verified ✓" : `Up to ${activeCap} senders` },
      { n: 5, title: "Warmup Send",  detail: stageIdx === 5 && !selRow.isRunning ? "Delivered ✓" : `${fmtNum(selRow.nextVol)} emails · ${selRow.nextUsers}u` },
    ];

    const shell = document.createElement("div");
    shell.style.cssText = "display:flex;flex-direction:column;gap:12px;";
    shell.innerHTML = `
      <!-- Mobile Tenant Switcher (visible <1080px) -->
      <div class="ow-cc-mob-bar">
        <span style="font-size:12px;font-weight:700;color:var(--text-muted);white-space:nowrap;">Warmup Account:</span>
        <select id="ow-cc-mob-sel" style="flex:1;padding:6px 9px;font-size:12.5px;">
          ${sortedQueue.map((r) => `<option value="${r.id}" ${r.id === selRow.id ? "selected" : ""}>${esc(r.name)} (${r.isFinished ? "🏁 Finished" : (r.isFresh ? "🆕 Fresh" : `D${r.curDay}/${r.tgtDays || "∞"}`)})</option>`).join("")}
        </select>
      </div>

      <div class="ow-cc-split">
        <!-- Left Sticky Tenant Rail (ONLY Warming Up + Fresh + Finished-Pending) -->
        <aside class="ow-cc-rail">
          <div class="ow-cc-rail-hd">
            <input type="search" id="ow-cc-rail-search" class="ow-cc-rail-search" value="${esc(this.ccRailSearch)}" placeholder="Search warming up or fresh..." />
            <div class="ow-cc-rfilters" id="ow-cc-rfilters">
              <button type="button" class="ow-cc-rf ${this.ccRailFilter === "all" ? "active" : ""}" data-rf="all">Queue (${sortedQueue.length})</button>
              <button type="button" class="ow-cc-rf ${this.ccRailFilter === "finished" ? "active" : ""}" data-rf="finished">🏁 Finished (${finN})</button>
              <button type="button" class="ow-cc-rf ${this.ccRailFilter === "running" ? "active" : ""}" data-rf="running">Live (${liveN})</button>
              <button type="button" class="ow-cc-rf ${this.ccRailFilter === "attention" ? "active" : ""}" data-rf="attention">Needs Help (${helpN})</button>
              <button type="button" class="ow-cc-rf ${this.ccRailFilter === "fresh" ? "active" : ""}" data-rf="fresh">🆕 Fresh (${freshN})</button>
            </div>
          </div>
          <div class="ow-cc-rail-list" id="ow-cc-rail-list"></div>
        </aside>

        <!-- Right Focused 4-Tab Tenant Console -->
        <section class="ow-cc-console">
          <div class="ow-cc-chead">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-size:18px;font-weight:800;">${esc(selRow.name)}</span>
                ${selRow.isFinished ? `<span class="ow-cc-pill ok">🏁 Finished Day ${selRow.curDay}/${selRow.tgtDays || selRow.curDay} — Decide</span>` : ""}
                ${selRow.isFresh ? `<span class="ow-cc-pill warn">🆕 Fresh Account (Day 0)</span>` : ""}
                ${selRow.isRunning ? `<span class="ow-cc-pill live"><span class="ow-cc-dot run"></span>Running (${livePct}%)</span>` : ""}
                ${selRow.isPaused ? `<span class="ow-cc-pill err">⏸ Paused in Main App</span>` : ""}
                ${!selRow.hasBackup && !selRow.isPaused ? `<span class="ow-cc-pill err">⚠ No Backup Lane</span>` : (selRow.hasBackup ? `<span class="ow-cc-pill ok">🛡 Backup Ready</span>` : "")}
              </div>
              <div class="ow-cc-csub">
                ${selRow.primaryDomain ? `<span class="mono">${esc(selRow.primaryDomain)}</span><span>·</span>` : ""}
                <span><b>Day ${selRow.curDay}/${selRow.tgtDays || "∞"}</b> ${selRow.isFresh ? "(not started)" : "done"}</span>
                <span>·</span>
                <span>Next: <b>${selRow.isFinished ? "Choose Continue or Mark Warmed Up" : `${fmtNum(selRow.nextVol)} emails (${selRow.nextUsers}u)`}</b></span>
                <span>·</span>
                <span>Daily at <b>${String(selRow.runHourUtc).padStart(2, "0")}:00 UTC</b></span>
              </div>
            </div>
            <div class="ow-cc-cacts" id="ow-cc-cacts-slot"></div>
          </div>

          <!-- 4 Focused Inner Sub-Tabs -->
          <div class="ow-cc-itabs" id="ow-cc-itabs">
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "live" ? "active" : ""}" data-dtab="live">⚡ Live Pipeline &amp; Runs</button>
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "schedule" ? "active" : ""}" data-dtab="schedule">📈 Schedule &amp; Ramp</button>
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "gate" ? "active" : ""}" data-dtab="gate">🛡 Inbox Gate &amp; Backup Failover</button>
            <button type="button" class="ow-cc-itab ${this.ccDetailTab === "message" ? "active" : ""}" data-dtab="message">✉ Message &amp; Users</button>
          </div>

          <div class="ow-cc-ibody">
            <div class="ow-cc-pane ${this.ccDetailTab === "live" ? "active" : ""}" data-dpane="live" id="ow-cc-pane-live"></div>
            <div class="ow-cc-pane ${this.ccDetailTab === "schedule" ? "active" : ""}" data-dpane="schedule" id="ow-cc-pane-schedule"></div>
            <div class="ow-cc-pane ${this.ccDetailTab === "gate" ? "active" : ""}" data-dpane="gate" id="ow-cc-pane-gate"></div>
            <div class="ow-cc-pane ${this.ccDetailTab === "message" ? "active" : ""}" data-dpane="message" id="ow-cc-pane-message"></div>
          </div>

          <div class="ow-cc-save-foot" id="ow-cc-save-foot" style="display:${this.ccDetailTab === "live" ? "none" : "flex"};">
            <span style="font-size:12px;color:var(--text-muted);">All changes across Schedule, Inbox Gate &amp; Backup, and Message save together cleanly.</span>
            <button type="button" class="btn btn-primary btn-sm" id="ow-cc-foot-save">💾 Save Plan for ${esc(selRow.name)}</button>
          </div>
        </section>
      </div>
    `;

    // Keep native <select id="aw-acc"> hidden inside shell so collectAutoPayload() works 100%!
    if (nativeAccSel) {
      nativeAccSel.style.display = "none";
      shell.appendChild(nativeAccSel);
    }

    // Mount Coherent Controls in Console Header
    const actsSlot = shell.querySelector("#ow-cc-cacts-slot");
    if (nativeAutoWrap) {
      const cb = nativeAutoWrap.querySelector("#aw-enabled");
      if (cb) {
        if (selRow.isPaused || selRow.isFinished) {
          cb.checked = false;
          cb.disabled = true;
          nativeAutoWrap.style.opacity = "0.55";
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
              toast(`${selRow.name}: Auto Warmup ${want ? "ON" : "OFF"}`);
              this.render(container);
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

    if (nativeRunBtn) {
      nativeRunBtn.style.width = "auto";
      nativeRunBtn.classList.add("btn-sm");
      if (selRow.isPaused || selRow.isFinished) {
        nativeRunBtn.style.display = "none";
        actsSlot.appendChild(nativeRunBtn);
      } else if (selRow.isRunning && selRow.liveRun) {
        nativeRunBtn.style.display = "none";
        actsSlot.appendChild(nativeRunBtn);
        const stopB = document.createElement("button");
        stopB.type = "button";
        stopB.className = "btn btn-sm";
        stopB.style.cssText = "background:rgba(239,68,68,0.14);color:var(--danger);border:1px solid rgba(239,68,68,0.38);font-weight:700;";
        stopB.textContent = "■ Stop Live Run";
        stopB.onclick = async () => {
          stopB.disabled = true;
          try {
            await API.post(`/api/office/auto-warmup/runs/${selRow.liveRun.id}/stop`, {});
            toast(`Stop requested for ${selRow.name}`);
            this.render(container);
          } catch (err) { toast(err.message, "err"); stopB.disabled = false; }
        };
        actsSlot.appendChild(stopB);
      } else {
        nativeRunBtn.addEventListener("click", () => {
          this.ccDetailTab = "live";
          switchInnerTab("live");
        });
        actsSlot.appendChild(nativeRunBtn);
      }
    }

    // Quick "Mark Warmed Up" button right in header (removes from Warmup cleanly)
    const markBtn = document.createElement("button");
    markBtn.type = "button";
    markBtn.className = selRow.isFinished ? "btn btn-success btn-sm" : "btn btn-ghost btn-sm";
    markBtn.textContent = "✅ Mark Warmed Up";
    markBtn.title = "Mark as Warmed Up and remove completely from the Warmup section";
    markBtn.onclick = () => openMarkWarmedUpModal(selRow);
    actsSlot.appendChild(markBtn);

    if (nativeSaveBtn) {
      nativeSaveBtn.style.flex = "none";
      nativeSaveBtn.classList.add("btn-sm");
      nativeSaveBtn.textContent = "💾 Save Plan";
      actsSlot.appendChild(nativeSaveBtn);
    }

    // ── INNER TAB 1: Live Pipeline & Runs ──
    const paneLive = shell.querySelector("#ow-cc-pane-live");

    // 1A. Finished Warmup Decision Banner (Continue Warmup vs Mark Warmed Up & Disappear!)
    if (selRow.isFinished) {
      const finDiv = document.createElement("div");
      finDiv.className = "ow-cc-callout fin";
      finDiv.innerHTML = `
        <div style="min-width:220px;flex:1;">
          <strong style="font-size:14px;color:var(--success);">🏁 ${esc(selRow.name)} Finished Warmup (Day ${selRow.curDay}/${selRow.tgtDays || selRow.curDay} · ${fmtNum(selRow.totalSent)} total sent)</strong>
          <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">
            Choose whether to extend warmup with more days/volume, or mark <b>${esc(selRow.name)}</b> as Warmed Up so it disappears completely from the Warmup section.
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="ow-cc-fin-continue">🔁 Continue Warmup</button>
          <button type="button" class="btn btn-success btn-sm" id="ow-cc-fin-warmed">✅ Mark as Warmed Up &amp; Remove from Warmup</button>
        </div>
      `;
      finDiv.querySelector("#ow-cc-fin-continue").onclick = () => this.openContinueWarmupModal(selRow.id);
      finDiv.querySelector("#ow-cc-fin-warmed").onclick = () => openMarkWarmedUpModal(selRow);
      paneLive.appendChild(finDiv);
    }

    // 1B. Needs Attention Callout (Spam Abort or Missing Backup Lane)
    if (selRow.isPaused) {
      const pDiv = document.createElement("div");
      pDiv.className = "ow-cc-callout err";
      pDiv.innerHTML = `<div><strong>⏸ ${esc(selRow.name)} is PAUSED in Main App</strong> — Resume it in Main App Office Health to run warmup cycles.</div>`;
      paneLive.appendChild(pDiv);
    } else if (selRow.isAborted) {
      const eDiv = document.createElement("div");
      eDiv.className = "ow-cc-callout err";
      eDiv.innerHTML = `
        <div style="min-width:220px;flex:1;">
          <strong style="color:var(--danger);">🚨 Attention Needed on ${esc(selRow.name)}</strong>
          <div style="margin-top:3px;color:var(--text-muted);">${esc((selRow.cfg && selRow.cfg.last_status_summary) || "Previous cycle aborted after hitting stage spam cap.")}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${!selRow.hasBackup ? `<button type="button" class="btn btn-primary btn-sm" id="ow-cc-jump-backup">⚡ Configure Backup Lane →</button>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" id="ow-cc-err-unburn">🔥 Burned Domains (${selRow.burnedDomains.length})</button>
        </div>
      `;
      eDiv.querySelector("#ow-cc-jump-backup")?.addEventListener("click", () => jumpToBackupGate());
      eDiv.querySelector("#ow-cc-err-unburn")?.addEventListener("click", () => openBurnedDomainsModal(selRow));
      paneLive.appendChild(eDiv);
    }

    // 1C. 5-Stage Visual Inbox-Gated Pipeline
    const pipeDiv = document.createElement("div");
    pipeDiv.className = "ow-cc-pipe";
    pipeDiv.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div>
          <strong style="font-size:13.5px;">5-Stage Inbox-Gated Pipeline</strong>
          <span style="font-size:11.5px;color:var(--text-muted);margin-left:8px;">
            Active Lane: <b>${activeLane === "backup" ? "Backup Failover" : "Primary"}</b> · Cap: <b>${activeCap}/stage</b> · IMAP Wait: <b>${imapWait}s</b>
          </span>
        </div>
        <span class="ow-cc-pill ${selRow.isRunning ? "live" : (selRow.isAborted ? "err" : "ok")}">
          ${selRow.isRunning ? `● Live ${livePct}%` : (selRow.isAborted ? "Stopped Safely" : (selRow.isFinished ? "100% Complete" : "Ready"))}
        </span>
      </div>
      <div class="ow-cc-stepper5">
        ${stages5.map((s) => {
          const cls = stageIdx > s.n || (stageIdx === 5 && s.n === 5 && !selRow.isRunning && !selRow.isAborted)
            ? "done"
            : (stageIdx === s.n ? (selRow.isAborted && !selRow.isRunning ? "fail" : "active") : "");
          const ico = cls === "done" ? "✓" : (cls === "active" ? "●" : (cls === "fail" ? "✕" : "○"));
          return `
            <div class="ow-cc-sbox ${cls}">
              <div class="ow-cc-snum"><span>Stage ${s.n}</span><span>${ico}</span></div>
              <div class="ow-cc-stitle">${s.title}</div>
              <div class="ow-cc-sdet" title="${esc(s.detail)}">${esc(s.detail)}</div>
            </div>`;
        }).join("")}
      </div>
      ${liveStageText && (!nativeLiveBox || nativeLiveBox.style.display === "none") ? `
        <div class="mono" style="padding:8px 11px;border-radius:8px;background:var(--bg-card);border:1px solid var(--border);font-size:11.5px;word-break:break-word;">
          ${esc(liveStageText)}
        </div>
      ` : ""}
    `;
    if (nativeLiveBox) pipeDiv.appendChild(nativeLiveBox);
    if (nativeRailStats) pipeDiv.appendChild(nativeRailStats);
    if (nativeRailMeta) pipeDiv.appendChild(nativeRailMeta);
    paneLive.appendChild(pipeDiv);

    // 1D. Side-by-Side Primary -> Backup Failover Lane Cards
    const lanesDiv = document.createElement("div");
    lanesDiv.className = "ow-cc-lanes";
    lanesDiv.innerHTML = `
      <div class="ow-cc-lane primary">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <strong style="font-size:12.5px;">1. Primary Inbox Gate</strong>
          <span class="ow-cc-pill live">Tried First</span>
        </div>
        <div style="font-size:12px;"><b>Mailbox:</b> <span class="mono">${esc(selRow.primaryMbs.map((m) => m.email).join(", ") || "Not set")}</span></div>
        <div style="font-size:12px;"><b>Seed List:</b> ${esc(selRow.primaryList ? `${selRow.primaryList.name} (${fmtNum(selRow.primaryList.email_count)})` : "Not set")}</div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Burned domains skipped: <b>${selRow.burnedDomains.length}</b></div>
      </div>
      <div class="ow-cc-larrow">
        <span>If ${activeCap}/${activeCap}<br>fails</span>
        <span style="font-size:17px;">➜</span>
        <span>Auto<br>Failover</span>
      </div>
      <div class="ow-cc-lane backup ${selRow.hasBackup ? "" : "missing"}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <strong style="font-size:12.5px;">2. Backup Failover Lane</strong>
          <span class="ow-cc-pill ${selRow.hasBackup ? "ok" : "warn"}">${selRow.hasBackup ? "Ready ✓" : "Not Configured"}</span>
        </div>
        ${selRow.hasBackup ? `
          <div style="font-size:12px;"><b>Backup Mailbox:</b> <span class="mono">${esc(selRow.backupMbs.map((m) => m.email).join(", "))}</span></div>
          <div style="font-size:12px;"><b>Backup Seed List:</b> ${esc(selRow.backupList ? `${selRow.backupList.name} (${fmtNum(selRow.backupList.email_count)})` : "Same as Primary")}</div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">If Backup also fails → Telegram alert &amp; stops safely until tomorrow</div>
        ` : `
          <div style="font-size:12px;color:var(--text-muted);">No backup mailbox/seed set. If Primary domains burn, cycle stops immediately instead of failing over.</div>
          <div><button type="button" class="btn btn-primary btn-sm" id="ow-cc-lane-set-backup" style="margin-top:4px;">+ Configure Backup Mailbox &amp; Seed →</button></div>
        `}
      </div>
    `;
    lanesDiv.querySelector("#ow-cc-lane-set-backup")?.addEventListener("click", () => jumpToBackupGate());
    paneLive.appendChild(lanesDiv);

    // 1E. Burned Domains Memory Card
    const burnDiv = document.createElement("div");
    burnDiv.className = "ow-cc-pipe";
    burnDiv.style.flexDirection = "row";
    burnDiv.style.alignItems = "center";
    burnDiv.style.justifyContent = "space-between";
    burnDiv.style.flexWrap = "wrap";
    burnDiv.innerHTML = `
      <div style="font-size:12.5px;min-width:0;flex:1;">
        <b>🔥 Burned Spam Domains (${selRow.burnedDomains.length}):</b>
        ${selRow.burnedDomains.length
          ? selRow.burnedDomains.slice(0, 6).map((d) => `<span class="ow-cc-pill err mono" style="margin:2px 3px;">${esc(d)}</span>`).join("") + (selRow.burnedDomains.length > 6 ? `<span style="font-size:11.5px;color:var(--text-muted);margin-left:4px;">+${selRow.burnedDomains.length - 6} more</span>` : "")
          : `<span style="color:var(--success);font-weight:700;margin-left:6px;">0 burned — all verified domains clean ✓</span>`}
        ${selRow.burnedBodies.length ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;">Burned Spam Bodies: <b>${selRow.burnedBodies.length}</b> (skipped automatically)</div>` : ""}
      </div>
      ${selRow.burnedDomains.length ? `<button type="button" class="btn btn-ghost btn-sm" id="ow-cc-open-burn">Inspect / Unburn</button>` : ""}
    `;
    burnDiv.querySelector("#ow-cc-open-burn")?.addEventListener("click", () => openBurnedDomainsModal(selRow));
    paneLive.appendChild(burnDiv);

    // 1F. Recent Cycles History Table (preserves native Inspect Gate Log & Show Failed toggle!)
    if (historyDetails) {
      if (nativeToggleFailed) {
        const sum = historyDetails.querySelector("summary");
        if (sum) sum.appendChild(nativeToggleFailed);
      }
      paneLive.appendChild(historyDetails);
    } else {
      const emptyH = document.createElement("div");
      emptyH.style.cssText = "padding:18px;text-align:center;border:1px dashed var(--border);border-radius:11px;font-size:12.5px;color:var(--text-muted);";
      emptyH.textContent = `No warmup cycles recorded yet for ${selRow.name}. Configure your plan and click ▶ Run Cycle Now.`;
      paneLive.appendChild(emptyH);
    }

    // ── INNER TAB 2: Schedule & Ramp (+ 1-Click Presets + Overlap-Free SVG Chart) ──
    const paneSched = shell.querySelector("#ow-cc-pane-schedule");
    const presetBar = document.createElement("div");
    presetBar.className = "ow-cc-presets-bar";
    presetBar.innerHTML = `
      <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">Quick Ramp Presets:</span>
      ${FULL_PRESETS.map((p) => `<button type="button" class="btn btn-ghost btn-sm ow-cc-fp" data-pk="${p.key}">${esc(p.label)}</button>`).join("")}
    `;
    paneSched.appendChild(presetBar);
    if (card1Schedule) paneSched.appendChild(card1Schedule);

    presetBar.querySelectorAll(".ow-cc-fp").forEach((b) => {
      b.onclick = () => {
        const p = FULL_PRESETS.find((x) => x.key === b.dataset.pk);
        if (!p) return;
        const setVal = (id, v) => {
          const el = paneSched.querySelector(`#${id}`);
          if (el) { el.value = String(v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
        };
        setVal("aw-start-vol", p.start);
        setVal("aw-ramp-mode", p.mode);
        setVal("aw-ramp-mult", p.mult);
        setVal("aw-ramp-step", p.step);
        setVal("aw-max-vol", p.cap);
        setVal("aw-target-days", p.days);
        setVal("aw-max-per-user", p.maxU);
        toast(`Applied "${p.label}" — click Save Plan to save`);
      };
    });

    // ── INNER TAB 3: Inbox Gate & Backup Failover (+ Sending Pool) ──
    const paneGate = shell.querySelector("#ow-cc-pane-gate");
    if (card3Gate) paneGate.appendChild(card3Gate);
    if (card2Pool) paneGate.appendChild(card2Pool);

    // ── INNER TAB 4: Message & Users ──
    const paneMsg = shell.querySelector("#ow-cc-pane-message");
    if (card4Message) paneMsg.appendChild(card4Message);

    // Mount Split Cockpit Shell into page body
    body.innerHTML = "";
    body.appendChild(shell);

    const switchInnerTab = (tabName) => {
      this.ccDetailTab = tabName;
      shell.querySelectorAll("#ow-cc-itabs .ow-cc-itab").forEach((x) => x.classList.toggle("active", x.dataset.dtab === tabName));
      shell.querySelectorAll(".ow-cc-pane").forEach((p) => p.classList.toggle("active", p.dataset.dpane === tabName));
      const foot = shell.querySelector("#ow-cc-save-foot");
      if (foot) foot.style.display = tabName === "live" ? "none" : "flex";
    };

    const jumpToBackupGate = () => {
      switchInnerTab("gate");
      const bl = shell.querySelector("#aw-backup-list");
      if (bl) {
        bl.scrollIntoView({ behavior: "smooth", block: "center" });
        bl.focus();
      }
    };

    // Render Left Rail List
    const renderRailList = () => {
      const qStr = (this.ccRailSearch || "").trim().toLowerCase();
      const filtered = sortedQueue.filter((r) => {
        if (this.ccRailFilter === "finished" && !r.isFinished) return false;
        if (this.ccRailFilter === "running" && !r.isRunning) return false;
        if (this.ccRailFilter === "attention" && !r.needsHelp) return false;
        if (this.ccRailFilter === "fresh" && !r.isFresh) return false;
        if (qStr && !`${r.name} ${r.primaryDomain}`.toLowerCase().includes(qStr)) return false;
        return true;
      });
      const listEl = shell.querySelector("#ow-cc-rail-list");
      listEl.innerHTML = filtered.map((r) => {
        const pct = r.isFinished ? 100 : (r.tgtDays > 0 ? Math.min(100, Math.round((r.curDay / r.tgtDays) * 100)) : (r.totalSent > 0 ? 15 : 0));
        const dotCls = r.isFinished ? "fin" : (r.isRunning ? "run" : (r.needsHelp ? "err" : (r.isFresh ? "fresh" : "idle")));
        let pill = `<span class="ow-cc-pill muted">Warming</span>`;
        if (r.isFinished) pill = `<span class="ow-cc-pill ok">🏁 Finished</span>`;
        else if (r.isRunning) pill = `<span class="ow-cc-pill live">Live ${r.liveRun ? Number(r.liveRun.percent || 10) : 10}%</span>`;
        else if (r.isFresh) pill = `<span class="ow-cc-pill warn">🆕 Fresh</span>`;
        else if (r.isPaused) pill = `<span class="ow-cc-pill err">Paused</span>`;
        else if (r.autoEnabled) pill = `<span class="ow-cc-pill ok">Auto ON</span>`;

        const barCol = r.isFinished ? "var(--success)" : (r.needsHelp ? "var(--danger)" : "var(--accent)");
        return `
          <button type="button" class="ow-cc-titem ${r.id === selRow.id ? "selected" : ""} ${r.isFinished ? "is-fin" : ""}" data-raid="${r.id}">
            <div class="ow-cc-trow1">
              <span class="ow-cc-tname"><span class="ow-cc-dot ${dotCls}"></span>${esc(r.name)}</span>
              <span style="display:inline-flex;gap:4px;align-items:center;flex-shrink:0;">
                ${r.needsHelp ? `<span class="ow-cc-pill err" style="padding:1px 6px;" title="Needs attention / No Backup Lane">!</span>` : ""}
                ${pill}
              </span>
            </div>
            <div class="ow-cc-tdom">${esc(r.primaryDomain || "—")} · ${r.domH}/${r.domT} dom</div>
            <div class="ow-cc-tprog">
              <span style="font-weight:700;">${r.isFresh ? "Day 0" : `D${r.curDay}/${r.tgtDays || "∞"}`}</span>
              <div class="ow-cc-tbar"><span style="width:${pct}%;background:${barCol};"></span></div>
              <span style="color:var(--text-muted);">${r.isFinished ? "Decide →" : (r.isFresh ? `Start ${fmtNum(r.nextVol)}` : `Next ${fmtNum(r.nextVol)}`)}</span>
            </div>
          </button>`;
      }).join("") || `<div style="padding:18px;text-align:center;font-size:12px;color:var(--text-muted);">No matching accounts in this filter. Warmed-up accounts stay hidden.</div>`;

      listEl.querySelectorAll("[data-raid]").forEach((b) => {
        b.onclick = () => {
          this.autoAccountId = Number(b.dataset.raid);
          this.render(container);
        };
      });
    };
    renderRailList();

    // Wire Rail Search, Rail Filters, Mobile Select, Inner Tabs & Bottom Save
    shell.querySelector("#ow-cc-rail-search")?.addEventListener("input", (e) => {
      this.ccRailSearch = e.target.value;
      renderRailList();
    });
    shell.querySelectorAll("#ow-cc-rfilters .ow-cc-rf").forEach((b) => {
      b.onclick = () => {
        this.ccRailFilter = b.dataset.rf;
        shell.querySelectorAll("#ow-cc-rfilters .ow-cc-rf").forEach((x) => x.classList.toggle("active", x.dataset.rf === this.ccRailFilter));
        renderRailList();
      };
    });
    shell.querySelector("#ow-cc-mob-sel")?.addEventListener("change", (e) => {
      this.autoAccountId = Number(e.target.value);
      this.render(container);
    });
    shell.querySelectorAll("#ow-cc-itabs .ow-cc-itab").forEach((b) => {
      b.onclick = () => switchInnerTab(b.dataset.dtab);
    });
    shell.querySelector("#ow-cc-foot-save")?.addEventListener("click", () => {
      const sb = document.getElementById("aw-save-btn");
      if (sb) sb.click();
    });
  };

  // ── MODULE 5: Clean Progress Tracker (Warmup Queue by default, optional Warmed Archive toggle) ──
  PO._renderCCTracker = function (body, allRows, queueRows, warmedHiddenCount, container) {
    const renderRows = () => {
      const base = this.ccTrackerShowWarmed ? allRows : queueRows;
      const qStr = (this.ccTrackerSearch || "").trim().toLowerCase();
      const list = base.filter((r) => !qStr || `${r.name} ${r.primaryDomain} ${r.winningDomain}`.toLowerCase().includes(qStr));
      const tb = document.getElementById("ow-cc-trk-tbody");
      if (!tb) return;
      tb.innerHTML = list.map((r) => {
        const pct = r.isWarmedUp || r.isFinished ? 100 : (r.tgtDays > 0 ? Math.min(100, Math.round((r.curDay / r.tgtDays) * 100)) : 0);
        const stPill = r.isWarmedUp ? `<span class="ow-cc-pill ok">✓ Warmed Up</span>`
          : (r.isFinished ? `<span class="ow-cc-pill ok">🏁 Finished — Decide</span>`
          : (r.isRunning ? `<span class="ow-cc-pill live">● Live</span>`
          : (r.isFresh ? `<span class="ow-cc-pill warn">🆕 Fresh</span>`
          : `<span class="ow-cc-pill muted">Warming</span>`)));
        return `
          <tr>
            <td><strong>${esc(r.name)}</strong><div class="mono" style="font-size:11px;color:var(--text-muted);">${esc(r.primaryDomain || "—")}</div></td>
            <td>${stPill}</td>
            <td style="min-width:140px;">
              <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:3px;">
                <span>${r.isFresh ? "Day 0" : `Day ${r.curDay}/${r.tgtDays || "∞"}`}</span><b>${pct}%</b>
              </div>
              <div class="ow-cc-tbar"><span style="width:${pct}%;background:${r.isWarmedUp || r.isFinished ? "var(--success)" : "var(--accent)"};"></span></div>
            </td>
            <td class="mono" style="font-size:12px;"><b>${fmtNum(r.sentToday)}</b> today · ${fmtNum(r.totalSent)} total</td>
            <td>${r.hasBackup ? `<span class="ow-cc-pill ok">✓ ${esc(r.backupMbs[0].email)}</span>` : `<span class="ow-cc-pill warn">Missing Backup</span>`}</td>
            <td style="text-align:right;white-space:nowrap;">
              ${r.isWarmedUp
                ? `<button type="button" class="btn btn-ghost btn-sm ow-cc-trk-cont" data-aid="${r.id}">↩ Re-enter Warmup</button>`
                : `<button type="button" class="btn btn-ghost btn-sm ow-cc-trk-open" data-aid="${r.id}">Open in Queue →</button>`}
            </td>
          </tr>`;
      }).join("") || `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-muted);">No matching warmup accounts.</td></tr>`;

      tb.querySelectorAll(".ow-cc-trk-open").forEach((b) => {
        b.onclick = () => { this.autoAccountId = Number(b.dataset.aid); this.subTab = "auto"; this.render(container); };
      });
      tb.querySelectorAll(".ow-cc-trk-cont").forEach((b) => {
        b.onclick = () => this.openContinueWarmupModal(Number(b.dataset.aid));
      });
    };

    body.innerHTML = `
      <div class="card" style="padding:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <strong style="font-size:14.5px;">📈 Warmup Progress Tracker</strong>
            <div style="font-size:12px;color:var(--text-muted);">Focused on active &amp; fresh warmup accounts by default (${warmedHiddenCount} warmed-up hidden).</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;margin:0;">
              <input type="checkbox" id="ow-cc-trk-show-w" ${this.ccTrackerShowWarmed ? "checked" : ""} /> Show Warmed Up Archive (${warmedHiddenCount})
            </label>
            <input type="search" id="ow-cc-trk-search" value="${esc(this.ccTrackerSearch)}" placeholder="Search tenant..." style="width:190px;padding:6px 9px;font-size:12px;" />
          </div>
        </div>
        <div class="table-wrap">
          <table style="width:100%;">
            <thead><tr><th>Account</th><th>Status</th><th>Progress</th><th>Volume</th><th>Backup Lane</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody id="ow-cc-trk-tbody"></tbody>
          </table>
        </div>
      </div>
    `;
    body.querySelector("#ow-cc-trk-show-w")?.addEventListener("change", (e) => {
      this.ccTrackerShowWarmed = !!e.target.checked;
      renderRows();
    });
    body.querySelector("#ow-cc-trk-search")?.addEventListener("input", (e) => {
      this.ccTrackerSearch = e.target.value;
      renderRows();
    });
    renderRows();
  };
})();
