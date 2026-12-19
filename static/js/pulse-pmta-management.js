/* PMTA Pulse — Multi-Server PowerMTA Management Pop-up Modal
 * - Selected VMTAs' servers ON by default (side-by-side) + all other active servers as toggle pills
 * - Full PowerMTA Commands bar above monitors (Clean/Resume/Pause/Schedule/Restart/Stop/Reload/Reset)
 * - Max 3 servers side-by-side; 4+ wrap cleanly onto rows below in a scrollable popup
 * - Uses PMTA Pulse CSRF-safe API.get / API.post helpers
 */
(function () {
  'use strict';
  if (window.openPulsePmtaManagementModal) return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function injectStyles() {
    if (document.getElementById('pulse-pmta-mgmt-css')) return;
    const st = document.createElement('style');
    st.id = 'pulse-pmta-mgmt-css';
    st.textContent = `
      .pmm-overlay {
        position:fixed; inset:0; z-index:9935; background:rgba(15,23,42,.68);
        backdrop-filter:blur(2px); display:flex; align-items:center; justify-content:center; padding:8px;
      }
      .pmm-modal {
        width:98vw; max-width:1840px; height:95vh; background:#ffffff; color:#0f172a;
        border-radius:12px; border:1px solid #cbd5e1; box-shadow:0 24px 72px rgba(0,0,0,.44);
        display:flex; flex-direction:column; overflow:hidden;
        font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
      }

      .pmm-topbar {
        background:#0f172a; color:#ffffff; min-height:38px; padding:4px 12px; flex-shrink:0;
        display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;
      }
      .pmm-brand { display:flex; align-items:center; gap:7px; font-weight:700; font-size:12.5px; min-width:0; }
      .pmm-badge { font-size:11px; font-weight:700; padding:1px 8px; border-radius:999px; background:rgba(59,130,246,.28); color:#bfdbfe; }
      .pmm-tctrls { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
      .pmm-tbtn {
        border:1px solid rgba(255,255,255,.18); background:rgba(255,255,255,.08); color:#ffffff;
        font-size:11px; font-weight:700; padding:3px 8px; border-radius:6px; cursor:pointer;
      }
      .pmm-tbtn:hover { background:rgba(255,255,255,.18); }
      .pmm-tbtn.active { background:#3b82f6; border-color:#60a5fa; }
      .pmm-zgrp { display:inline-flex; align-items:center; gap:2px; background:rgba(255,255,255,.08); border-radius:6px; padding:2px 4px; }
      .pmm-zbtn { border:0; background:transparent; color:#e2e8f0; font-size:12px; font-weight:800; padding:1px 6px; border-radius:4px; cursor:pointer; }
      .pmm-zbtn:hover { background:rgba(255,255,255,.18); color:#fff; }
      .pmm-close { border:0; background:rgba(239,68,68,.24); color:#fecaca; width:26px; height:26px; border-radius:6px; font-size:16px; font-weight:700; cursor:pointer; }
      .pmm-close:hover { background:#dc2626; color:#fff; }

      .pmm-sbar {
        background:#f1f5f9; border-bottom:1px solid #e2e8f0; padding:6px 10px; flex-shrink:0;
        display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;
      }
      .pmm-pills { display:flex; align-items:center; gap:5px; overflow-x:auto; flex:1; min-width:0; padding:1px 0; }
      .pmm-pill {
        border:1px solid #cbd5e1; background:#ffffff; color:#334155; padding:4px 10px;
        border-radius:7px; font-size:11.5px; font-weight:700; cursor:pointer;
        display:inline-flex; align-items:center; gap:6px; white-space:nowrap; transition:all .12s;
      }
      .pmm-pill:hover { border-color:#94a3b8; background:#f8fafc; }
      .pmm-pill.active { background:#0f172a; border-color:#0f172a; color:#ffffff; box-shadow:0 2px 6px rgba(15,23,42,.22); }
      .pmm-pill .dot-sel { width:6px; height:6px; border-radius:999px; background:#38bdf8; flex-shrink:0; }
      .pmm-pill .qok { font-size:10px; font-weight:800; padding:0 6px; border-radius:999px; background:#dcfce7; color:#15803d; }
      .pmm-pill.active .qok { background:rgba(34,197,94,.26); color:#86efac; }
      .pmm-pill .qerr { font-size:10px; font-weight:800; padding:0 6px; border-radius:999px; background:#fee2e2; color:#b91c1c; }
      .pmm-pill.active .qerr { background:#ef4444; color:#ffffff; }
      .pmm-qbtns { display:flex; align-items:center; gap:4px; flex-shrink:0; }
      .pmm-quick { border:1px solid #cbd5e1; background:#fff; color:#334155; border-radius:6px; padding:3px 8px; font-size:11px; font-weight:700; cursor:pointer; }
      .pmm-quick:hover { background:#e2e8f0; }

      .pmm-cmdpanel {
        background:#ffffff; border-bottom:1px solid #cbd5e1; padding:8px 12px; flex-shrink:0;
      }
      .pmm-cmdpanel.collapsed { display:none; }
      .pmm-cmd-fields {
        display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:8px; margin-bottom:7px;
      }
      .pmm-fld label {
        display:block; font-size:10.5px; font-weight:600; color:#475569; margin-bottom:3px;
        white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
      }
      .pmm-fld input, .pmm-fld select {
        width:100%; height:30px; border:1px solid #cbd5e1; border-radius:7px; padding:0 9px;
        font-size:12px; color:#0f172a; background:#ffffff; outline:none; box-sizing:border-box;
      }
      .pmm-fld input:focus, .pmm-fld select:focus { border-color:#3b82f6; box-shadow:0 0 0 2px rgba(59,130,246,.15); }
      .pmm-act-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .pmm-acts { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .pmm-act {
        height:29px; padding:0 11px; border-radius:6px; font-size:11.5px; font-weight:700;
        background:#ffffff; cursor:pointer; display:inline-flex; align-items:center; gap:5px; transition:all .12s;
      }
      .pmm-act:disabled { opacity:.55; cursor:wait; }
      .pmm-act.clean   { border:1.5px solid #ef4444; color:#dc2626; }
      .pmm-act.clean:hover:not(:disabled) { background:#fef2f2; }
      .pmm-act.resume  { border:1.5px solid #3b82f6; color:#2563eb; }
      .pmm-act.resume:hover:not(:disabled) { background:#eff6ff; }
      .pmm-act.pause   { border:1.5px solid #d97706; color:#b45309; }
      .pmm-act.pause:hover:not(:disabled) { background:#fffbeb; }
      .pmm-act.sched   { border:1.5px solid #cbd5e1; color:#334155; }
      .pmm-act.sched:hover:not(:disabled) { background:#f8fafc; }
      .pmm-act.restart { border:1.5px solid #3b82f6; color:#2563eb; }
      .pmm-act.restart:hover:not(:disabled) { background:#eff6ff; }
      .pmm-act.stop    { border:1.5px solid #ef4444; color:#dc2626; }
      .pmm-act.stop:hover:not(:disabled) { background:#fef2f2; }
      .pmm-act.reload  { border:1.5px solid #cbd5e1; color:#334155; }
      .pmm-act.reload:hover:not(:disabled) { background:#f8fafc; }
      .pmm-act.reset   { border:1.5px solid #cbd5e1; color:#334155; }
      .pmm-act.reset:hover:not(:disabled) { background:#f8fafc; }
      .pmm-scope { font-size:11px; font-weight:600; color:#64748b; }
      .pmm-cmdlog {
        margin-top:6px; background:#0f172a; color:#a7f3d0; border-radius:6px; padding:6px 10px;
        font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px;
        display:flex; align-items:flex-start; justify-content:space-between; gap:8px; max-height:92px; overflow:auto;
      }
      .pmm-cmdlog[hidden] { display:none !important; }
      .pmm-cmdlog pre { margin:0; white-space:pre-wrap; word-break:break-word; flex:1; line-height:1.38; }
      .pmm-cmdlog-x { border:0; background:transparent; color:#94a3b8; font-size:15px; font-weight:700; cursor:pointer; padding:0 4px; }
      .pmm-cmdlog-x:hover { color:#fff; }

      .pmm-scroll { flex:1; min-height:0; overflow-y:auto; background:#e2e8f0; padding:8px; }
      .pmm-grid { display:grid; gap:8px; align-items:start; }
      .pmm-pane {
        background:#ffffff; border:1px solid #cbd5e1; border-radius:8px; overflow:hidden;
        display:flex; flex-direction:column; min-width:0; height:520px;
        box-shadow:0 2px 8px rgba(15,23,42,.08);
      }
      .pmm-grid.cols-1 .pmm-pane { height:calc(95vh - 230px); min-height:520px; }
      .pmm-grid.cols-2 .pmm-pane { height:560px; }
      .pmm-grid.cols-3 .pmm-pane { height:500px; }

      .pmm-pane-hd {
        height:29px; padding:0 8px; background:#1e293b; color:#f8fafc; flex-shrink:0;
        display:flex; align-items:center; justify-content:space-between; gap:6px; font-size:11.5px; font-weight:700;
      }
      .pmm-pane-info { display:flex; align-items:center; gap:6px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .pmm-pane-ip { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:10.5px; color:#cbd5e1; font-weight:500; }
      .pmm-pane-vtag { font-size:9.5px; padding:0 5px; border-radius:4px; background:rgba(56,189,248,.22); color:#bae6fd; font-weight:700; }
      .pmm-pane-btns { display:flex; align-items:center; gap:3px; flex-shrink:0; }
      .pmm-pbtn { border:0; background:rgba(255,255,255,.11); color:#e2e8f0; border-radius:4px; padding:1px 6px; font-size:11px; font-weight:700; cursor:pointer; }
      .pmm-pbtn:hover { background:rgba(255,255,255,.24); color:#fff; }
      .pmm-pbtn.x:hover { background:#dc2626; }

      .pmm-ifwrap { flex:1; min-height:0; overflow:auto; position:relative; background:#ffffff; }
      .pmm-ifwrap iframe { border:0; display:block; background:#ffffff; transform-origin:top left; }

      .pmm-errbar { border-top:2px solid #cbd5e1; background:#ffffff; flex-shrink:0; }
      .pmm-errbar.has-err { border-top-color:#dc2626; }
      .pmm-errempty { padding:4px 9px; font-size:10.5px; font-weight:600; color:#15803d; background:#f0fdf4; display:flex; align-items:center; justify-content:space-between; gap:6px; }
      .pmm-dpills { display:flex; gap:4px; flex-wrap:wrap; padding:3px 7px; background:#fff7ed; border-bottom:1px solid #fed7aa; align-items:center; }
      .pmm-dpill { border:1px solid #fdba74; background:#fff; color:#9a3412; border-radius:999px; padding:1px 6px; font-size:10px; font-weight:700; cursor:pointer; font-family:monospace; }
      .pmm-dpill.active { background:#ea580c; border-color:#ea580c; color:#fff; }
      .pmm-errlist { max-height:112px; overflow:auto; padding:4px 6px; background:#fef2f2; display:flex; flex-direction:column; gap:3px; }
      .pmm-errrow {
        background:#ffffff; border:1px solid #fecaca; border-left:3px solid #dc2626; border-radius:5px;
        padding:4px 7px; display:flex; align-items:flex-start; justify-content:space-between; gap:6px;
        font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:10.5px;
      }
      .pmm-errrow.c4 { border-color:#fde68a; border-left-color:#d97706; }
      .pmm-errmain { min-width:0; flex:1; line-height:1.35; }
      .pmm-edom { display:inline-block; background:#0f172a; color:#fff; padding:0 4px; border-radius:3px; font-weight:700; font-size:10px; margin-right:4px; cursor:pointer; }
      .pmm-ecode { display:inline-block; background:#fee2e2; color:#991b1b; padding:0 4px; border-radius:3px; font-weight:800; font-size:10px; margin-right:4px; }
      .pmm-errrow.c4 .pmm-ecode { background:#fef3c7; color:#92400e; }
      .pmm-ecnt { display:inline-block; background:#e2e8f0; color:#334155; padding:0 4px; border-radius:3px; font-weight:700; font-size:9.5px; margin-right:4px; }
      .pmm-etxt { color:#7f1d1d; word-break:break-word; }
      .pmm-errrow.c4 .pmm-etxt { color:#78350f; }
      .pmm-eacts { display:flex; gap:3px; flex-shrink:0; }
      .pmm-eact { border:1px solid #cbd5e1; background:#fff; color:#334155; border-radius:4px; padding:1px 5px; font-size:10px; font-weight:700; cursor:pointer; font-family:Inter,sans-serif; }
      .pmm-eact:hover { background:#f1f5f9; }
      .pmm-eact.r { color:#1d4ed8; border-color:#93c5fd; background:#eff6ff; }
      .pmm-eact.d { color:#b91c1c; border-color:#fca5a5; background:#fef2f2; }

      @media (max-width: 1080px) {
        .pmm-cmd-fields { grid-template-columns:repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 680px) {
        .pmm-cmd-fields { grid-template-columns:1fr; gap:5px; }
        .pmm-pane { height:430px !important; }
      }
    `;
    document.head.appendChild(st);
  }

  function extractDomainFromPmtaLocation(win) {
    try {
      const h = String(win.location.hash || '') + ' ' + String(win.location.pathname || '') + ' ' + String(win.location.search || '');
      let m = h.match(/domainDetail\/([^/?#&]+)/i);
      if (m && m[1]) return decodeURIComponent(m[1]).trim().toLowerCase();
      m = h.match(/queueDetail\/([^/?#&/]+)/i);
      if (m && m[1]) return decodeURIComponent(m[1]).trim().toLowerCase();
      m = h.match(/[?&]domain=([^&#]+)/i);
      if (m && m[1]) return decodeURIComponent(m[1]).trim().toLowerCase();
      m = h.match(/[?&]queue=([^&#/]+)/i);
      if (m && m[1]) return decodeURIComponent(m[1]).trim().toLowerCase();
    } catch (_) {}
    return '';
  }

  async function openPulsePmtaManagementModal(opts) {
    injectStyles();
    document.getElementById('pulse-pmta-mgmt-overlay')?.remove();

    let allServers = Array.isArray(opts && opts.allServers) ? opts.allServers.filter((s) => s && Number(s.id) > 0) : [];
    if (!allServers.length && typeof API !== 'undefined' && API.get) {
      try {
        const res = await API.get('/api/infrastructure/servers');
        const rows = (res && res.servers) || [];
        allServers = rows
          .filter((s) => String(s.status || 'active').toLowerCase() !== 'inactive' && String(s.status || '').toLowerCase() !== 'deleted')
          .map((s) => ({ id: Number(s.id), name: String(s.name || ('#' + s.id)), ip: String(s.main_ip || s.host || '') }));
      } catch (_) {}
    }

    const activeIdSet = new Set(allServers.map((s) => Number(s.id)));
    let rawSel = Array.isArray(opts && opts.selectedServerIds) ? opts.selectedServerIds : [];
    if (!rawSel.length && typeof window._ptGetSelectedSplitServers === 'function') {
      try { rawSel = (window._ptGetSelectedSplitServers() || []).map((s) => Number(s.id)); } catch (_) {}
    }
    const vmtaSelIds = Array.from(new Set(rawSel.map((x) => Number(x)).filter((id) => id > 0 && activeIdSet.has(id))));
    const vmtaSelSet = new Set(vmtaSelIds);

    const openIds = new Set(vmtaSelIds.length ? vmtaSelIds : (allServers.length ? [Number(allServers[0].id)] : []));

    const state = {
      allServers,
      openIds,
      vmtaSelSet,
      soloId: 0,
      zoom: openIds.size >= 3 ? 68 : (openIds.size === 2 ? 76 : 86),
      zoomManual: false,
      queueCounts: {},
      selectedDomBySid: {},
      lastObservedBySid: {},
      errDataBySid: {},
      loadingErrBySid: {},
      panesBySid: new Map(),
      alive: true,
    };

    const overlay = document.createElement('div');
    overlay.id = 'pulse-pmta-mgmt-overlay';
    overlay.className = 'pmm-overlay';
    overlay.innerHTML = `
      <div class="pmm-modal">
        <div class="pmm-topbar">
          <div class="pmm-brand">
            <span>&#9881;</span>
            <span>PowerMTA Management</span>
            <span class="pmm-badge" id="ppmm-open-badge">0 / 0 open</span>
          </div>
          <div class="pmm-tctrls">
            <div class="pmm-zgrp" title="Monitor zoom">
              <button type="button" class="pmm-zbtn" id="ppmm-zout">&minus;</button>
              <span id="ppmm-zlbl" style="font-size:10.5px;font-weight:700;color:#cbd5e1;min-width:30px;text-align:center;">76%</span>
              <button type="button" class="pmm-zbtn" id="ppmm-zin">+</button>
            </div>
            <button type="button" class="pmm-tbtn active" id="ppmm-toggle-cmd" title="Show/hide PowerMTA commands bar">&#9662; Commands</button>
            <button type="button" class="pmm-tbtn" id="ppmm-ref-all" title="Reload all open monitors & queue errors">&#8635; All</button>
            <button type="button" class="pmm-close" id="ppmm-close" title="Close (Esc)">&times;</button>
          </div>
        </div>

        <div class="pmm-sbar">
          <div class="pmm-pills" id="ppmm-pills"></div>
          <div class="pmm-qbtns">
            ${vmtaSelIds.length ? `<button type="button" class="pmm-quick" id="ppmm-btn-sel" title="Reset to servers of selected VMTAs">Selected VMTAs (${vmtaSelIds.length})</button>` : ''}
            <button type="button" class="pmm-quick" id="ppmm-btn-all" title="Show all active PowerMTA servers">All (${allServers.length})</button>
          </div>
        </div>

        <div class="pmm-cmdpanel" id="ppmm-cmdpanel">
          <div class="pmm-cmd-fields">
            <div class="pmm-fld">
              <label for="ppmm-target">Command Target ( Job / All ) Only in clean</label>
              <select id="ppmm-target">
                <option value="all" selected>All</option>
                <option value="my-jobs">Only My Jobs</option>
                <option value="my-drops">Only My Drops</option>
                <option value="my-tests">Only My Tests</option>
              </select>
            </div>
            <div class="pmm-fld">
              <label for="ppmm-queues">Queues Names ( separated by | )</label>
              <input id="ppmm-queues" type="text" placeholder="All Queues" />
            </div>
            <div class="pmm-fld">
              <label for="ppmm-sched-times">How Many Schedules</label>
              <input id="ppmm-sched-times" type="number" value="1" min="1" />
            </div>
            <div class="pmm-fld">
              <label for="ppmm-sched-period">Schedule Time ( in ms )</label>
              <input id="ppmm-sched-period" type="number" value="100" min="0" />
            </div>
          </div>
          <div class="pmm-act-row">
            <div class="pmm-acts">
              <button type="button" class="pmm-act clean" data-ppmm-cmd="clean">&#128465; Clean</button>
              <button type="button" class="pmm-act resume" data-ppmm-cmd="resume">&#9654; Resume</button>
              <button type="button" class="pmm-act pause" data-ppmm-cmd="pause">&#10074;&#10074; Pause</button>
              <button type="button" class="pmm-act sched" data-ppmm-cmd="schedule">&#128339; Schedule</button>
              <button type="button" class="pmm-act restart" data-ppmm-cmd="restart">&#8635; Restart</button>
              <button type="button" class="pmm-act stop" data-ppmm-cmd="stop">&#9211; Stop</button>
              <button type="button" class="pmm-act reload" data-ppmm-cmd="reload">&#9881; Reload</button>
              <button type="button" class="pmm-act reset" data-ppmm-cmd="reset">&#9632; Reset</button>
            </div>
            <span class="pmm-scope" id="ppmm-scope-lbl"></span>
          </div>
          <div class="pmm-cmdlog" id="ppmm-cmdlog" hidden>
            <pre id="ppmm-cmdlog-txt"></pre>
            <button type="button" class="pmm-cmdlog-x" id="ppmm-cmdlog-x" title="Dismiss log">&times;</button>
          </div>
        </div>

        <div class="pmm-scroll" id="ppmm-scroll">
          <div class="pmm-grid" id="ppmm-grid"></div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const pillsEl = overlay.querySelector('#ppmm-pills');
    const gridEl = overlay.querySelector('#ppmm-grid');
    const openBadgeEl = overlay.querySelector('#ppmm-open-badge');
    const scopeLblEl = overlay.querySelector('#ppmm-scope-lbl');
    const cmdPanelEl = overlay.querySelector('#ppmm-cmdpanel');
    const cmdLogEl = overlay.querySelector('#ppmm-cmdlog');
    const cmdLogTxtEl = overlay.querySelector('#ppmm-cmdlog-txt');
    const zlblEl = overlay.querySelector('#ppmm-zlbl');

    let pollTimer = null;
    let hashTimer = null;

    function getVisibleServers() {
      if (state.soloId && state.openIds.has(state.soloId)) {
        return state.allServers.filter((s) => Number(s.id) === Number(state.soloId));
      }
      return state.allServers.filter((s) => state.openIds.has(Number(s.id)));
    }

    function computeCols(count) {
      if (state.soloId || count <= 1) return 1;
      const w = window.innerWidth || 1280;
      if (w <= 680) return 1;
      if (w <= 1080) return Math.min(2, count);
      return Math.min(3, count);
    }

    function applyZoomToPane(pane) {
      if (!pane || !pane.iframe) return;
      const sc = state.zoom / 100;
      pane.iframe.style.transform = `scale(${sc})`;
      pane.iframe.style.width = `${(100 / sc).toFixed(2)}%`;
      pane.iframe.style.height = `${(100 / sc).toFixed(2)}%`;
    }

    function applyZoomAll() {
      zlblEl.textContent = state.zoom + '%';
      state.panesBySid.forEach((pane) => applyZoomToPane(pane));
    }

    function renderPills() {
      openBadgeEl.textContent = `${state.openIds.size} / ${state.allServers.length} open`;
      const vis = getVisibleServers();
      scopeLblEl.innerHTML = vis.length
        ? `Applies to: <b>${esc(vis.map((s) => s.name).join(', '))}</b> (${vis.length})`
        : 'No server open';

      if (!state.allServers.length) {
        pillsEl.innerHTML = `<span style="font-size:11.5px;color:#64748b;font-weight:600;">No active PowerMTA servers found</span>`;
        return;
      }

      pillsEl.innerHTML = state.allServers.map((s) => {
        const sid = Number(s.id);
        const isOn = state.openIds.has(sid);
        const q = state.queueCounts[sid];
        const qBadge = q == null ? '' : (q > 0 ? `<span class="qerr">${q}</span>` : `<span class="qok">0</span>`);
        const dot = state.vmtaSelSet.has(sid) ? `<span class="dot-sel" title="Selected VMTA server"></span>` : '';
        return `<button type="button" class="pmm-pill${isOn ? ' active' : ''}" data-ppmm-sid="${sid}" title="${esc(s.ip || '')}${state.vmtaSelSet.has(sid) ? ' · Selected VMTA server' : ''}">${dot}${esc(s.name)}${qBadge}</button>`;
      }).join('');

      pillsEl.querySelectorAll('[data-ppmm-sid]').forEach((b) => b.addEventListener('click', () => {
        const sid = Number(b.dataset.ppmmSid);
        state.soloId = 0;
        if (state.openIds.has(sid)) {
          if (state.openIds.size > 1) state.openIds.delete(sid);
        } else {
          state.openIds.add(sid);
        }
        syncGrid();
      }));
    }

    function renderPaneErrorStrip(sid) {
      const pane = state.panesBySid.get(sid);
      if (!pane || !pane.errBarEl) return;
      const errBarEl = pane.errBarEl;
      const srv = state.allServers.find((x) => Number(x.id) === sid);
      const sname = srv ? srv.name : ('#' + sid);
      const d = state.errDataBySid[sid];

      if (!d) {
        errBarEl.classList.remove('has-err');
        errBarEl.innerHTML = `<div class="pmm-errempty"><span>Checking queues on ${esc(sname)}…</span></div>`;
        return;
      }

      const doms = Array.isArray(d.domains) ? d.domains : [];
      const errs = Array.isArray(d.errors) ? d.errors : [];
      const reqDom = state.selectedDomBySid[sid] || d.requested_domain || '';

      if (!errs.length && !doms.length) {
        errBarEl.classList.remove('has-err');
        errBarEl.innerHTML = `<div class="pmm-errempty"><span>&#10003; 0 queue errors on ${esc(sname)}</span></div>`;
        return;
      }

      const showErrs = reqDom ? errs.filter((e) => String(e.domain || '').toLowerCase() === reqDom.toLowerCase()) : errs;
      const rows = showErrs.length ? showErrs : errs;

      if (!rows.length) {
        errBarEl.classList.remove('has-err');
        errBarEl.innerHTML = `
          ${doms.length ? `<div class="pmm-dpills">${doms.map((dm) => `<button type="button" class="pmm-dpill${reqDom === dm.name ? ' active' : ''}" data-ppmm-dom="${esc(dm.name)}">${esc(dm.name)} (${dm.rcp})</button>`).join('')}</div>` : ''}
          <div class="pmm-errempty"><span>${reqDom ? `${esc(reqDom)}: no error logged` : `&#10003; 0 queue errors on ${esc(sname)}`}</span></div>`;
        bindPaneErrActions(sid, errBarEl, []);
        return;
      }

      errBarEl.classList.add('has-err');
      const pillsHtml = doms.length > 1
        ? `<div class="pmm-dpills">
             <button type="button" class="pmm-dpill${!reqDom ? ' active' : ''}" data-ppmm-dom="">All (${d.total_rcp || 0})</button>
             ${doms.map((dm) => `<button type="button" class="pmm-dpill${reqDom === dm.name ? ' active' : ''}" data-ppmm-dom="${esc(dm.name)}">${esc(dm.name)} (${dm.rcp})</button>`).join('')}
           </div>`
        : '';

      errBarEl.innerHTML = `
        ${pillsHtml}
        <div class="pmm-errlist">
          ${rows.map((r, idx) => {
            const is4 = String(r.code || '').startsWith('4') || String(r.code || '') === 'QUEUED';
            const rDom = r.domain || reqDom || '';
            return `
              <div class="pmm-errrow${is4 ? ' c4' : ''}">
                <div class="pmm-errmain">
                  <span class="pmm-edom" data-ppmm-fillq="${esc(rDom)}" title="Click to fill Queues filter above">${esc(rDom || 'queue')}</span>
                  <span class="pmm-ecode">${esc(r.code || 'ERR')}</span>
                  <span class="pmm-ecnt">&times;${Number(r.count || 1)}</span>
                  <span class="pmm-etxt">${esc(r.text || '')}</span>
                </div>
                <div class="pmm-eacts">
                  <button type="button" class="pmm-eact" data-ppmm-copy="${idx}" title="Copy error">&#128203;</button>
                  <button type="button" class="pmm-eact r" data-ppmm-qact="retry" data-ppmm-adom="${esc(rDom)}" title="Retry queue now">&#8635;</button>
                  <button type="button" class="pmm-eact d" data-ppmm-qact="delete" data-ppmm-adom="${esc(rDom)}" title="Purge queue">&#128465;</button>
                </div>
              </div>`;
          }).join('')}
        </div>`;
      bindPaneErrActions(sid, errBarEl, rows);
    }

    function bindPaneErrActions(sid, errBarEl, rows) {
      errBarEl.querySelectorAll('[data-ppmm-dom]').forEach((b) => b.addEventListener('click', () => {
        state.selectedDomBySid[sid] = String(b.dataset.ppmmDom || '').trim().toLowerCase();
        fetchQueueErrorsForServer(sid);
      }));
      errBarEl.querySelectorAll('[data-ppmm-fillq]').forEach((el) => el.addEventListener('click', () => {
        const d = String(el.dataset.ppmmFillq || '').trim();
        const inp = overlay.querySelector('#ppmm-queues');
        if (d && inp) {
          inp.value = `${d}/*`;
          inp.focus();
        }
      }));
      errBarEl.querySelectorAll('[data-ppmm-copy]').forEach((b) => b.addEventListener('click', () => {
        const r = (rows || [])[Number(b.dataset.ppmmCopy)];
        if (r && navigator.clipboard) {
          navigator.clipboard.writeText(r.text || '');
          const orig = b.textContent;
          b.textContent = '✓';
          setTimeout(() => { b.textContent = orig; }, 900);
        }
      }));
      errBarEl.querySelectorAll('[data-ppmm-qact]').forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.ppmmQact;
        const dom = b.dataset.ppmmAdom;
        if (!dom) return;
        if (act === 'delete' && !window.confirm(`Purge queued messages for ${dom} on this server?`)) return;
        b.disabled = true;
        try {
          await API.post(`/api/pmta/monitor/${sid}/queue-action`, { action: act, domain: dom, vmta: '*' });
        } catch (_) {}
        setTimeout(() => { if (state.alive) fetchQueueErrorsForServer(sid); }, 700);
      }));
    }

    async function fetchQueueErrorsForServer(sid) {
      if (!state.alive || !sid || state.loadingErrBySid[sid]) return;
      state.loadingErrBySid[sid] = true;
      try {
        const dom = state.selectedDomBySid[sid] || '';
        const q = dom ? `?domain=${encodeURIComponent(dom)}` : '';
        const data = await API.get(`/api/pmta/monitor/${sid}/queue-errors${q}`);
        if (!state.alive) return;
        if (data) {
          state.errDataBySid[sid] = data;
          state.queueCounts[sid] = Number(data.total_rcp || 0);
          renderPills();
          renderPaneErrorStrip(sid);
        }
      } catch (_) {}
      state.loadingErrBySid[sid] = false;
    }

    function attachIframeHooks(sid, iframe) {
      try {
        const cw = iframe.contentWindow;
        const cd = iframe.contentDocument;
        if (!cw || !cd) return;
        const syncDom = () => {
          const dom = extractDomainFromPmtaLocation(cw);
          if (dom && dom !== state.lastObservedBySid[sid]) {
            state.lastObservedBySid[sid] = dom;
            state.selectedDomBySid[sid] = dom;
            fetchQueueErrorsForServer(sid);
          }
        };
        cw.addEventListener('hashchange', syncDom);
        cd.addEventListener('click', (ev) => {
          const a = ev.target && ev.target.closest ? ev.target.closest('a,td') : null;
          if (!a) return;
          const txt = String(a.textContent || '').trim().toLowerCase();
          const m = txt.match(/^([a-z0-9.-]+\.[a-z]{2,})(?:\/.*)?$/);
          if (m && m[1] && !m[1].endsWith('.js') && !m[1].endsWith('.css')) {
            state.selectedDomBySid[sid] = m[1];
            state.lastObservedBySid[sid] = m[1];
            fetchQueueErrorsForServer(sid);
          }
          setTimeout(syncDom, 120);
        }, true);
        syncDom();
      } catch (_) {}
    }

    function createPane(s) {
      const sid = Number(s.id);
      const el = document.createElement('div');
      el.className = 'pmm-pane';
      el.dataset.ppmmPaneSid = String(sid);
      el.innerHTML = `
        <div class="pmm-pane-hd">
          <div class="pmm-pane-info">
            <span>${esc(s.name)}</span>
            <span class="pmm-pane-ip">${esc(s.ip || '')}</span>
            ${state.vmtaSelSet.has(sid) ? `<span class="pmm-pane-vtag">VMTA</span>` : ''}
          </div>
          <div class="pmm-pane-btns">
            <button type="button" class="pmm-pbtn" data-p-act="ref" title="Reload ${esc(s.name)}">&#8635;</button>
            <button type="button" class="pmm-pbtn" data-p-act="solo" title="Maximize / restore">&#9974;</button>
            <button type="button" class="pmm-pbtn" data-p-act="tab" title="Open in new tab">&#8599;</button>
            <button type="button" class="pmm-pbtn x" data-p-act="close" title="Hide ${esc(s.name)}">&times;</button>
          </div>
        </div>
        <div class="pmm-ifwrap">
          <iframe title="PowerMTA ${esc(s.name)}"></iframe>
        </div>
        <div class="pmm-errbar">
          <div class="pmm-errempty"><span>Checking queues on ${esc(s.name)}…</span></div>
        </div>
      `;

      const iframe = el.querySelector('iframe');
      const errBarEl = el.querySelector('.pmm-errbar');
      iframe.addEventListener('load', () => attachIframeHooks(sid, iframe));
      iframe.src = `/pmta/monitor/${sid}/?_t=${Date.now()}`;

      el.querySelector('[data-p-act="ref"]').addEventListener('click', () => {
        iframe.src = `/pmta/monitor/${sid}/?_t=${Date.now()}`;
        fetchQueueErrorsForServer(sid);
      });
      el.querySelector('[data-p-act="solo"]').addEventListener('click', () => {
        state.soloId = state.soloId === sid ? 0 : sid;
        syncGrid();
      });
      el.querySelector('[data-p-act="tab"]').addEventListener('click', () => {
        window.open(`/pmta/monitor/${sid}/`, '_blank', 'noopener');
      });
      el.querySelector('[data-p-act="close"]').addEventListener('click', () => {
        if (state.openIds.size <= 1) return;
        state.openIds.delete(sid);
        if (state.soloId === sid) state.soloId = 0;
        syncGrid();
      });

      const pane = { el, iframe, errBarEl };
      state.panesBySid.set(sid, pane);
      applyZoomToPane(pane);
      fetchQueueErrorsForServer(sid);
      return pane;
    }

    function syncGrid() {
      const vis = getVisibleServers();
      const visIds = new Set(vis.map((s) => Number(s.id)));
      const cols = computeCols(vis.length);

      if (!state.zoomManual) {
        state.zoom = cols >= 3 ? 68 : (cols === 2 ? 76 : 86);
      }

      gridEl.className = `pmm-grid cols-${cols}`;
      gridEl.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

      for (const [sid, pane] of Array.from(state.panesBySid.entries())) {
        if (!state.openIds.has(sid)) {
          pane.el.remove();
          state.panesBySid.delete(sid);
        }
      }

      vis.forEach((s) => {
        const sid = Number(s.id);
        let pane = state.panesBySid.get(sid);
        if (!pane) pane = createPane(s);
        pane.el.style.display = '';
        const soloBtn = pane.el.querySelector('[data-p-act="solo"]');
        if (soloBtn) soloBtn.textContent = state.soloId === sid ? '◫' : '⛶';
        const closeBtn = pane.el.querySelector('[data-p-act="close"]');
        if (closeBtn) closeBtn.style.display = state.openIds.size > 1 ? '' : 'none';
        gridEl.appendChild(pane.el);
      });

      state.panesBySid.forEach((pane, sid) => {
        if (!visIds.has(sid)) pane.el.style.display = 'none';
      });

      renderPills();
      applyZoomAll();
    }

    async function runPmtaCommand(action) {
      const vis = getVisibleServers();
      const ids = vis.map((s) => Number(s.id));
      if (!ids.length) return;
      if ((action === 'clean' || action === 'stop') && !window.confirm(`Run PowerMTA "${action.toUpperCase()}" on ${ids.length} open server(s): ${vis.map((s) => s.name).join(', ')}?`)) {
        return;
      }
      cmdLogEl.removeAttribute('hidden');
      cmdLogTxtEl.textContent = `Executing ${action} on ${ids.length} server(s) (${vis.map((s) => s.name).join(', ')})...`;
      const actBtns = overlay.querySelectorAll('[data-ppmm-cmd]');
      actBtns.forEach((b) => { b.disabled = true; });
      try {
        const payload = {
          servers: ids,
          action,
          target: overlay.querySelector('#ppmm-target')?.value || 'all',
          queues: overlay.querySelector('#ppmm-queues')?.value || '',
          schedule_times: parseInt(overlay.querySelector('#ppmm-sched-times')?.value || '1', 10) || 1,
          schedule_period: parseInt(overlay.querySelector('#ppmm-sched-period')?.value || '100', 10) || 0,
          vmtas: [],
        };
        const r = await API.post('/api/pmta/actions', payload);
        if (!state.alive) return;
        cmdLogTxtEl.textContent = (r && r.logs) ? String(r.logs) : 'Done.';
        if (['restart', 'reload', 'resume', 'schedule', 'clean', 'pause', 'stop', 'reset'].includes(action)) {
          setTimeout(() => {
            if (!state.alive) return;
            ids.forEach((sid) => {
              const p = state.panesBySid.get(sid);
              if (p && p.iframe) p.iframe.src = `/pmta/monitor/${sid}/?_t=${Date.now()}`;
              fetchQueueErrorsForServer(sid);
            });
          }, 800);
        }
      } catch (err) {
        if (state.alive) cmdLogTxtEl.textContent = String((err && err.message) || err || 'Command failed');
      } finally {
        if (state.alive) actBtns.forEach((b) => { b.disabled = false; });
      }
    }

    function close() {
      state.alive = false;
      clearInterval(pollTimer);
      clearInterval(hashTimer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      overlay.remove();
    }
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const onResize = () => { if (state.alive) syncGrid(); };
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#ppmm-close').addEventListener('click', close);

    overlay.querySelector('#ppmm-zout').addEventListener('click', () => { state.zoomManual = true; state.zoom = Math.max(52, state.zoom - 6); applyZoomAll(); });
    overlay.querySelector('#ppmm-zin').addEventListener('click', () => { state.zoomManual = true; state.zoom = Math.min(110, state.zoom + 6); applyZoomAll(); });
    overlay.querySelector('#ppmm-toggle-cmd').addEventListener('click', (e) => {
      const collapsed = cmdPanelEl.classList.toggle('collapsed');
      e.currentTarget.classList.toggle('active', !collapsed);
      e.currentTarget.innerHTML = collapsed ? '&#9656; Commands' : '&#9662; Commands';
    });
    overlay.querySelector('#ppmm-ref-all').addEventListener('click', () => {
      getVisibleServers().forEach((s) => {
        const sid = Number(s.id);
        const p = state.panesBySid.get(sid);
        if (p && p.iframe) p.iframe.src = `/pmta/monitor/${sid}/?_t=${Date.now()}`;
        fetchQueueErrorsForServer(sid);
      });
    });
    overlay.querySelector('#ppmm-btn-sel')?.addEventListener('click', () => {
      state.openIds.clear();
      vmtaSelIds.forEach((id) => state.openIds.add(id));
      state.soloId = 0;
      state.zoomManual = false;
      syncGrid();
    });
    overlay.querySelector('#ppmm-btn-all')?.addEventListener('click', () => {
      state.allServers.forEach((s) => state.openIds.add(Number(s.id)));
      state.soloId = 0;
      state.zoomManual = false;
      syncGrid();
    });
    overlay.querySelector('#ppmm-cmdlog-x').addEventListener('click', () => cmdLogEl.setAttribute('hidden', ''));
    overlay.querySelectorAll('[data-ppmm-cmd]').forEach((b) => b.addEventListener('click', () => runPmtaCommand(b.dataset.ppmmCmd)));

    syncGrid();
    pollTimer = setInterval(() => {
      if (!state.alive) return;
      getVisibleServers().forEach((s) => fetchQueueErrorsForServer(Number(s.id)));
    }, 6000);
    hashTimer = setInterval(() => {
      if (!state.alive) return;
      state.panesBySid.forEach((pane, sid) => {
        if (!state.openIds.has(sid) || !pane.iframe) return;
        try {
          const dom = extractDomainFromPmtaLocation(pane.iframe.contentWindow);
          if (dom && dom !== state.lastObservedBySid[sid]) {
            state.lastObservedBySid[sid] = dom;
            state.selectedDomBySid[sid] = dom;
            fetchQueueErrorsForServer(sid);
          }
        } catch (_) {}
      });
    }, 600);
  }

  window.openPulsePmtaManagementModal = openPulsePmtaManagementModal;
})();
