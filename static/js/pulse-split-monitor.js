/* PMTA Pulse — Live Split Monitor Modal (Native PowerMTA Web Monitor + Click-Domain Queue Error Strip + Live IMAP Mailbox) */
(function () {
  'use strict';
  if (window.openPulseSplitMonitor) return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function injectStyles() {
    if (document.getElementById('pulse-split-mon-css')) return;
    const st = document.createElement('style');
    st.id = 'pulse-split-mon-css';
    st.textContent = `
      .spmon-overlay {
        position:fixed; inset:0; z-index:9940; background:rgba(15,23,42,.66);
        backdrop-filter:blur(2px); display:flex; align-items:center; justify-content:center; padding:8px;
      }
      .spmon-modal {
        width:98vw; max-width:1760px; height:95vh; background:#fff; border-radius:12px;
        box-shadow:0 24px 72px rgba(0,0,0,.42); display:flex; flex-direction:column;
        overflow:hidden; border:1px solid #cbd5e1; color:#0f172a;
        font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
      }
      .spmon-topbar {
        background:#0f172a; color:#fff; height:38px; padding:0 12px; flex-shrink:0;
        display:flex; align-items:center; justify-content:space-between; gap:8px;
      }
      .spmon-brand { display:flex; align-items:center; gap:7px; font-weight:700; font-size:12.5px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .spmon-ctrls { display:flex; align-items:center; gap:6px; flex-shrink:0; }
      .spmon-rgroup { display:inline-flex; background:rgba(255,255,255,.09); border-radius:7px; padding:2px; gap:2px; }
      .spmon-rbtn { border:0; background:transparent; color:#cbd5e1; font-size:11px; font-weight:600; padding:3px 7px; border-radius:5px; cursor:pointer; }
      .spmon-rbtn.active { background:#3b82f6; color:#fff; }
      .spmon-rbtn:hover:not(.active) { background:rgba(255,255,255,.12); color:#fff; }
      .spmon-tbtn { border:1px solid rgba(255,255,255,.18); background:rgba(255,255,255,.08); color:#fff; font-size:11px; font-weight:600; padding:3px 8px; border-radius:6px; cursor:pointer; }
      .spmon-tbtn:hover { background:rgba(255,255,255,.18); }
      .spmon-close { border:0; background:rgba(239,68,68,.24); color:#fecaca; width:26px; height:26px; border-radius:6px; font-size:16px; font-weight:700; cursor:pointer; }
      .spmon-close:hover { background:#dc2626; color:#fff; }

      .spmon-mtabs { display:none; background:#1e293b; padding:5px 8px; gap:6px; flex-shrink:0; }
      .spmon-mtabs button { flex:1; border:0; border-radius:6px; padding:5px; font-size:11.5px; font-weight:700; background:rgba(255,255,255,.1); color:#cbd5e1; cursor:pointer; }
      .spmon-mtabs button.active { background:#3b82f6; color:#fff; }

      .spmon-body { flex:1; display:flex; min-height:0; position:relative; }
      .spmon-body.stacked { flex-direction:column; }
      .spmon-pane { display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden; background:#fff; }
      .spmon-left { flex:0 0 52%; border-right:1px solid #e2e8f0; }
      .spmon-right { flex:1 1 48%; }
      .spmon-body.stacked .spmon-left { flex:0 0 52%; border-right:0; border-bottom:2px solid #cbd5e1; }
      .spmon-body.stacked .spmon-right { flex:1 1 48%; }

      .spmon-div { width:7px; background:#e2e8f0; cursor:col-resize; display:flex; align-items:center; justify-content:center; flex-shrink:0; user-select:none; }
      .spmon-div:hover, .spmon-div.dragging { background:#4f46e5; }
      .spmon-div::after { content:""; width:2px; height:32px; border-left:1px solid #94a3b8; border-right:1px solid #94a3b8; }
      .spmon-body.stacked .spmon-div { display:none; }
      .spmon-drag-shield { position:absolute; inset:0; z-index:20; display:none; cursor:col-resize; }
      .spmon-body.is-dragging .spmon-drag-shield { display:block; }

      .spmon-sbar {
        height:34px; padding:0 8px; background:#f1f5f9; border-bottom:1px solid #e2e8f0;
        display:flex; align-items:center; justify-content:space-between; gap:6px; flex-shrink:0;
      }
      .spmon-stabs { display:flex; align-items:center; gap:4px; overflow-x:auto; min-width:0; }
      .spmon-stab {
        border:1px solid #cbd5e1; background:#fff; color:#334155; padding:3px 9px;
        border-radius:6px; font-size:11px; font-weight:700; cursor:pointer;
        display:inline-flex; align-items:center; gap:5px; white-space:nowrap;
      }
      .spmon-stab.active { background:#0f172a; border-color:#0f172a; color:#fff; }
      .spmon-stab .qcnt { font-size:10px; padding:0 5px; border-radius:999px; font-weight:800; background:#fee2e2; color:#b91c1c; }
      .spmon-stab.active .qcnt { background:#ef4444; color:#fff; }
      .spmon-stab .qok { font-size:10px; padding:0 5px; border-radius:999px; font-weight:700; background:#dcfce7; color:#15803d; }
      .spmon-stab.active .qok { background:rgba(34,197,94,.25); color:#86efac; }
      .spmon-stools { display:flex; align-items:center; gap:3px; flex-shrink:0; }
      .spmon-mini { border:1px solid #cbd5e1; background:#fff; color:#334155; border-radius:5px; padding:2px 6px; font-size:11px; font-weight:700; cursor:pointer; }
      .spmon-mini:hover { background:#e2e8f0; }

      .spmon-ifwrap { flex:1; min-height:0; overflow:auto; position:relative; background:#fff; }
      .spmon-ifwrap iframe { border:0; display:block; background:#fff; transform-origin:top left; }

      .spmon-errbar { border-top:2px solid #cbd5e1; background:#fff; flex-shrink:0; }
      .spmon-errbar.has-err { border-top-color:#dc2626; }
      .spmon-errempty {
        padding:5px 10px; font-size:11px; color:#15803d; background:#f0fdf4;
        display:flex; align-items:center; justify-content:space-between; gap:8px; font-weight:600;
      }
      .spmon-errlist {
        max-height:148px; overflow:auto; padding:5px 7px; background:#fef2f2;
        display:flex; flex-direction:column; gap:4px;
      }
      .spmon-errrow {
        background:#fff; border:1px solid #fecaca; border-left:3px solid #dc2626;
        border-radius:6px; padding:5px 8px; display:flex; align-items:flex-start;
        justify-content:space-between; gap:7px;
        font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px;
      }
      .spmon-errrow.c4 { border-color:#fde68a; border-left-color:#d97706; }
      .spmon-errmain { min-width:0; flex:1; line-height:1.38; }
      .spmon-edom { display:inline-block; background:#0f172a; color:#fff; padding:0 5px; border-radius:4px; font-weight:700; font-size:10.5px; margin-right:5px; }
      .spmon-ecode { display:inline-block; background:#fee2e2; color:#991b1b; padding:0 5px; border-radius:4px; font-weight:800; font-size:10.5px; margin-right:5px; }
      .spmon-errrow.c4 .spmon-ecode { background:#fef3c7; color:#92400e; }
      .spmon-ecnt { display:inline-block; background:#e2e8f0; color:#334155; padding:0 5px; border-radius:4px; font-weight:700; font-size:10px; margin-right:5px; }
      .spmon-etxt { color:#7f1d1d; word-break:break-word; }
      .spmon-errrow.c4 .spmon-etxt { color:#78350f; }
      .spmon-eacts { display:flex; gap:3px; flex-shrink:0; }
      .spmon-eact { border:1px solid #cbd5e1; background:#fff; color:#334155; border-radius:4px; padding:2px 6px; font-size:10.5px; font-weight:700; cursor:pointer; font-family:Inter,sans-serif; }
      .spmon-eact:hover { background:#f1f5f9; }
      .spmon-eact.r { color:#1d4ed8; border-color:#93c5fd; background:#eff6ff; }
      .spmon-eact.d { color:#b91c1c; border-color:#fca5a5; background:#fef2f2; }
      .spmon-dpills { display:flex; gap:4px; flex-wrap:wrap; padding:4px 8px; background:#fff7ed; border-bottom:1px solid #fed7aa; align-items:center; }
      .spmon-dpill { border:1px solid #fdba74; background:#fff; color:#9a3412; border-radius:999px; padding:1px 7px; font-size:10.5px; font-weight:700; cursor:pointer; font-family:monospace; }
      .spmon-dpill.active { background:#ea580c; border-color:#ea580c; color:#fff; }

      .pt-seed-open-split {
        background: rgba(99, 102, 241, 0.14) !important;
        border-color: rgba(99, 102, 241, 0.36) !important;
        color: #4338ca !important;
      }
      .pt-seed-open-split:hover {
        background: #4f46e5 !important;
        border-color: #4338ca !important;
        color: #ffffff !important;
      }

      @media (max-width: 780px) {
        .spmon-mtabs { display:flex; }
        .spmon-body { flex-direction:column; }
        .spmon-left { flex:0 0 54% !important; border-right:0; border-bottom:2px solid #cbd5e1; }
        .spmon-right { flex:1 1 46% !important; }
        .spmon-div { display:none; }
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

  async function openPulseSplitMonitor(mbId, opts) {
    injectStyles();
    document.getElementById('pulse-split-mon-overlay')?.remove();

    const mailboxId = Number(mbId || 0);
    const seedEmail = String((opts && opts.email) || '').trim();
    const folder = String((opts && opts.folder) || '').trim();
    const focusServerId = Number((opts && opts.serverId) || 0);
    const focusServerName = String((opts && opts.serverName) || '').trim();

    let servers = Array.isArray(opts && opts.servers) ? opts.servers.filter((s) => s && Number(s.id) > 0) : [];
    if (!servers.length && typeof window._ptGetSelectedSplitServers === 'function') {
      try { servers = window._ptGetSelectedSplitServers() || []; } catch (_) {}
    }
    if (!servers.length && typeof API !== 'undefined' && API.get) {
      try {
        const res = await API.get('/api/infrastructure/servers');
        const rows = (res && res.servers) || [];
        servers = rows
          .filter((s) => String(s.status || 'active').toLowerCase() !== 'inactive' && String(s.status || '').toLowerCase() !== 'deleted')
          .map((s) => ({ id: Number(s.id), name: String(s.name || ('#' + s.id)), ip: String(s.main_ip || s.host || '') }));
      } catch (_) {}
    }

    // If opened from a specific live result row, make sure that row's server is included and focused first
    if (focusServerId > 0) {
      const idx = servers.findIndex((s) => Number(s.id) === focusServerId);
      if (idx > 0) {
        const [item] = servers.splice(idx, 1);
        servers.unshift(item);
      } else if (idx === -1) {
        servers.unshift({ id: focusServerId, name: focusServerName || ('#' + focusServerId), ip: '' });
      }
    }

    const state = {
      servers,
      activeServerId: servers.length ? Number(servers[0].id) : 0,
      zoom: 80,
      selectedDomain: '',
      queueCounts: {},
      lastErrData: null,
      loadingErr: false,
      mbHandle: null,
      alive: true,
    };

    const overlay = document.createElement('div');
    overlay.id = 'pulse-split-mon-overlay';
    overlay.className = 'spmon-overlay';
    overlay.innerHTML = `
      <div class="spmon-modal">
        <div class="spmon-topbar">
          <div class="spmon-brand">
            <span>⚡</span>
            <span id="pspmon-title">PowerMTA ⇄ ${esc(seedEmail || 'Mailbox')}</span>
          </div>
          <div class="spmon-ctrls">
            <div class="spmon-rgroup" id="pspmon-rgroup">
              <button type="button" class="spmon-rbtn active" data-r="52">50/50</button>
              <button type="button" class="spmon-rbtn" data-r="64">65/35</button>
              <button type="button" class="spmon-rbtn" data-r="38">35/65</button>
              <button type="button" class="spmon-rbtn" data-r="stack">⇅</button>
            </div>
            <button type="button" class="spmon-tbtn" id="pspmon-ref-both" title="Refresh PowerMTA & Mailbox">↻ Both</button>
            <button type="button" class="spmon-close" id="pspmon-close" title="Close (Esc)">&times;</button>
          </div>
        </div>
        <div class="spmon-mtabs" id="pspmon-mtabs">
          <button type="button" class="active" data-mp="both">Both</button>
          <button type="button" data-mp="pmta">PowerMTA</button>
          <button type="button" data-mp="mail">Mailbox</button>
        </div>
        <div class="spmon-body" id="pspmon-body">
          <div class="spmon-drag-shield" id="pspmon-shield"></div>
          <div class="spmon-pane spmon-left" id="pspmon-left">
            <div class="spmon-sbar">
              <div class="spmon-stabs" id="pspmon-stabs"></div>
              <div class="spmon-stools">
                <button type="button" class="spmon-mini" id="pspmon-zout" title="Zoom out">−</button>
                <span id="pspmon-zlbl" style="font-size:10.5px;font-weight:700;color:#475569;min-width:30px;text-align:center;">80%</span>
                <button type="button" class="spmon-mini" id="pspmon-zin" title="Zoom in">+</button>
                <button type="button" class="spmon-mini" id="pspmon-pmta-ref" title="Reload PowerMTA & errors">↻</button>
                <button type="button" class="spmon-mini" id="pspmon-pmta-tab" title="Open PowerMTA in new tab">↗</button>
              </div>
            </div>
            <div class="spmon-ifwrap" id="pspmon-ifwrap">
              <iframe id="pspmon-pmta-iframe" title="PowerMTA Monitor"></iframe>
            </div>
            <div class="spmon-errbar" id="pspmon-errbar">
              <div class="spmon-errempty"><span>Checking PowerMTA queues…</span></div>
            </div>
          </div>
          <div class="spmon-div" id="pspmon-div" title="Drag to resize"></div>
          <div class="spmon-pane spmon-right" id="pspmon-right"></div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const pmtaIframe = overlay.querySelector('#pspmon-pmta-iframe');
    const errBarEl = overlay.querySelector('#pspmon-errbar');
    const stabsEl = overlay.querySelector('#pspmon-stabs');
    const titleEl = overlay.querySelector('#pspmon-title');
    const rightEl = overlay.querySelector('#pspmon-right');
    const bodyEl = overlay.querySelector('#pspmon-body');
    const leftEl = overlay.querySelector('#pspmon-left');

    let pollTimer = null;
    let hashTimer = null;
    let lastObservedDom = '';

    const divEl = overlay.querySelector('#pspmon-div');
    let dragging = false;
    const onMove = (e) => {
      if (!dragging) return;
      const r = bodyEl.getBoundingClientRect();
      const pct = Math.min(76, Math.max(24, ((e.clientX - r.left) / r.width) * 100));
      leftEl.style.flex = `0 0 ${pct.toFixed(1)}%`;
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      divEl.classList.remove('dragging');
      bodyEl.classList.remove('is-dragging');
      document.body.style.userSelect = '';
    };

    function close() {
      state.alive = false;
      clearInterval(pollTimer);
      clearInterval(hashTimer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try { if (state.mbHandle && typeof state.mbHandle.close === 'function') state.mbHandle.close(); } catch (_) {}
      overlay.remove();
    }
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.getElementById('pulse-mbv-sub')) close();
    };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#pspmon-close').addEventListener('click', close);

    function applyZoom() {
      const z = state.zoom;
      overlay.querySelector('#pspmon-zlbl').textContent = z + '%';
      const sc = z / 100;
      pmtaIframe.style.transform = `scale(${sc})`;
      pmtaIframe.style.width = `${(100 / sc).toFixed(2)}%`;
      pmtaIframe.style.height = `${(100 / sc).toFixed(2)}%`;
    }

    function updateTitle() {
      const s = state.servers.find((x) => Number(x.id) === Number(state.activeServerId));
      const srvLbl = s ? `${s.name}${s.ip ? ' (' + s.ip + ')' : ''}` : 'PowerMTA';
      titleEl.textContent = `${srvLbl} ⇄ ${seedEmail || 'Mailbox'}`;
    }

    function renderServerTabs() {
      if (!state.servers.length) {
        stabsEl.innerHTML = `<span style="font-size:11px;color:#64748b;font-weight:600;">No active PowerMTA servers found</span>`;
        return;
      }
      stabsEl.innerHTML = state.servers.map((s) => {
        const sid = Number(s.id);
        const active = sid === Number(state.activeServerId);
        const q = state.queueCounts[sid];
        const badge = q == null ? '' : (q > 0 ? `<span class="qcnt">${q}</span>` : `<span class="qok">0</span>`);
        return `<button type="button" class="spmon-stab${active ? ' active' : ''}" data-pspmon-sid="${sid}" title="${esc(s.ip || '')}">${esc(s.name)}${badge}</button>`;
      }).join('');
      stabsEl.querySelectorAll('[data-pspmon-sid]').forEach((b) => b.addEventListener('click', () => {
        const sid = Number(b.dataset.pspmonSid);
        if (sid === state.activeServerId) return;
        state.activeServerId = sid;
        state.selectedDomain = '';
        lastObservedDom = '';
        loadActivePmta(true);
      }));
    }

    function renderErrorStrip() {
      const d = state.lastErrData;
      const srv = state.servers.find((x) => Number(x.id) === Number(state.activeServerId));
      const sname = srv ? srv.name : ('#' + state.activeServerId);
      if (!d) {
        errBarEl.classList.remove('has-err');
        errBarEl.innerHTML = `<div class="spmon-errempty"><span>Checking queues on ${esc(sname)}…</span></div>`;
        return;
      }
      const doms = Array.isArray(d.domains) ? d.domains : [];
      const errs = Array.isArray(d.errors) ? d.errors : [];
      const reqDom = state.selectedDomain || d.requested_domain || '';

      if (!errs.length && !doms.length) {
        errBarEl.classList.remove('has-err');
        errBarEl.innerHTML = `<div class="spmon-errempty"><span>✓ 0 queue errors on ${esc(sname)}</span></div>`;
        return;
      }

      const showErrs = reqDom ? errs.filter((e) => String(e.domain || '').toLowerCase() === reqDom.toLowerCase()) : errs;
      const rows = showErrs.length ? showErrs : errs;

      if (!rows.length) {
        errBarEl.classList.remove('has-err');
        errBarEl.innerHTML = `
          ${doms.length ? `<div class="spmon-dpills">${doms.map((dm) => `<button type="button" class="spmon-dpill${reqDom === dm.name ? ' active' : ''}" data-pspmon-dom="${esc(dm.name)}">${esc(dm.name)} (${dm.rcp})</button>`).join('')}</div>` : ''}
          <div class="spmon-errempty"><span>${reqDom ? `${esc(reqDom)}: no error logged` : `✓ 0 queue errors on ${esc(sname)}`}</span></div>`;
        bindErrActions();
        return;
      }

      errBarEl.classList.add('has-err');
      const pillsHtml = doms.length > 1
        ? `<div class="spmon-dpills">
             <button type="button" class="spmon-dpill${!reqDom ? ' active' : ''}" data-pspmon-dom="">All (${d.total_rcp || 0})</button>
             ${doms.map((dm) => `<button type="button" class="spmon-dpill${reqDom === dm.name ? ' active' : ''}" data-pspmon-dom="${esc(dm.name)}">${esc(dm.name)} (${dm.rcp})</button>`).join('')}
           </div>`
        : '';

      errBarEl.innerHTML = `
        ${pillsHtml}
        <div class="spmon-errlist">
          ${rows.map((r, idx) => {
            const is4 = String(r.code || '').startsWith('4') || String(r.code || '') === 'QUEUED';
            return `
              <div class="spmon-errrow${is4 ? ' c4' : ''}">
                <div class="spmon-errmain">
                  <span class="spmon-edom">${esc(r.domain || reqDom || 'queue')}</span>
                  <span class="spmon-ecode">${esc(r.code || 'ERR')}</span>
                  <span class="spmon-ecnt">&times;${Number(r.count || 1)}</span>
                  <span class="spmon-etxt">${esc(r.text || '')}</span>
                </div>
                <div class="spmon-eacts">
                  <button type="button" class="spmon-eact" data-pspmon-copy="${idx}" title="Copy error">📋</button>
                  <button type="button" class="spmon-eact r" data-pspmon-act="retry" data-pspmon-adom="${esc(r.domain || reqDom || '')}" title="Retry queue now">↻</button>
                  <button type="button" class="spmon-eact d" data-pspmon-act="delete" data-pspmon-adom="${esc(r.domain || reqDom || '')}" title="Purge queue">🗑</button>
                </div>
              </div>`;
          }).join('')}
        </div>`;
      bindErrActions(rows);
    }

    function bindErrActions(rows) {
      errBarEl.querySelectorAll('[data-pspmon-dom]').forEach((b) => b.addEventListener('click', () => {
        state.selectedDomain = String(b.dataset.pspmonDom || '').trim().toLowerCase();
        fetchQueueErrorsNow();
      }));
      errBarEl.querySelectorAll('[data-pspmon-copy]').forEach((b) => b.addEventListener('click', () => {
        const r = (rows || [])[Number(b.dataset.pspmonCopy)];
        if (r && navigator.clipboard) {
          navigator.clipboard.writeText(r.text || '');
          const orig = b.textContent;
          b.textContent = '✓';
          setTimeout(() => { b.textContent = orig; }, 900);
        }
      }));
      errBarEl.querySelectorAll('[data-pspmon-act]').forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.pspmonAct;
        const dom = b.dataset.pspmonAdom;
        if (!dom || !state.activeServerId) return;
        if (act === 'delete' && !window.confirm(`Purge queued messages for ${dom} on this server?`)) return;
        b.disabled = true;
        try {
          await API.post(`/api/pmta/monitor/${state.activeServerId}/queue-action`, { action: act, domain: dom, vmta: '*' });
        } catch (_) {}
        setTimeout(() => { if (state.alive) fetchQueueErrorsNow(); }, 700);
      }));
    }

    async function fetchQueueErrorsNow() {
      if (!state.alive || !state.activeServerId || state.loadingErr) return;
      state.loadingErr = true;
      try {
        const q = state.selectedDomain ? `?domain=${encodeURIComponent(state.selectedDomain)}` : '';
        const data = await API.get(`/api/pmta/monitor/${state.activeServerId}/queue-errors${q}`);
        if (!state.alive) return;
        if (data) {
          state.lastErrData = data;
          state.queueCounts[state.activeServerId] = Number(data.total_rcp || 0);
          renderServerTabs();
          renderErrorStrip();
        }
      } catch (_) {}
      state.loadingErr = false;
    }

    function attachIframeHooks() {
      try {
        const cw = pmtaIframe.contentWindow;
        const cd = pmtaIframe.contentDocument;
        if (!cw || !cd) return;
        const syncDomFromLoc = () => {
          const dom = extractDomainFromPmtaLocation(cw);
          if (dom && dom !== lastObservedDom) {
            lastObservedDom = dom;
            state.selectedDomain = dom;
            fetchQueueErrorsNow();
          }
        };
        cw.addEventListener('hashchange', syncDomFromLoc);
        cd.addEventListener('click', (ev) => {
          const a = ev.target && ev.target.closest ? ev.target.closest('a,td') : null;
          if (!a) return;
          const txt = String(a.textContent || '').trim().toLowerCase();
          const m = txt.match(/^([a-z0-9.-]+\.[a-z]{2,})(?:\/.*)?$/);
          if (m && m[1] && !m[1].endsWith('.js') && !m[1].endsWith('.css')) {
            state.selectedDomain = m[1];
            lastObservedDom = m[1];
            fetchQueueErrorsNow();
          }
          setTimeout(syncDomFromLoc, 120);
        }, true);
        syncDomFromLoc();
      } catch (_) {}
    }

    pmtaIframe.addEventListener('load', attachIframeHooks);

    function loadActivePmta(reloadIframe) {
      updateTitle();
      renderServerTabs();
      if (!state.activeServerId) {
        errBarEl.innerHTML = `<div class="spmon-errempty"><span>Select a server / VMTA first</span></div>`;
        return;
      }
      if (reloadIframe) {
        pmtaIframe.src = `/pmta/monitor/${state.activeServerId}/?_t=${Date.now()}`;
      }
      applyZoom();
      fetchQueueErrorsNow();
    }

    overlay.querySelector('#pspmon-zout').addEventListener('click', () => { state.zoom = Math.max(55, state.zoom - 6); applyZoom(); });
    overlay.querySelector('#pspmon-zin').addEventListener('click', () => { state.zoom = Math.min(110, state.zoom + 6); applyZoom(); });
    overlay.querySelector('#pspmon-pmta-ref').addEventListener('click', () => loadActivePmta(true));
    overlay.querySelector('#pspmon-pmta-tab').addEventListener('click', () => {
      if (state.activeServerId) window.open(`/pmta/monitor/${state.activeServerId}/`, '_blank', 'noopener');
    });
    overlay.querySelector('#pspmon-ref-both').addEventListener('click', () => {
      loadActivePmta(true);
      try { if (state.mbHandle && typeof state.mbHandle.refresh === 'function') state.mbHandle.refresh(); } catch (_) {}
    });

    overlay.querySelectorAll('#pspmon-rgroup .spmon-rbtn').forEach((b) => b.addEventListener('click', () => {
      overlay.querySelectorAll('#pspmon-rgroup .spmon-rbtn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      if (b.dataset.r === 'stack') { bodyEl.classList.add('stacked'); leftEl.style.flex = ''; }
      else { bodyEl.classList.remove('stacked'); leftEl.style.flex = `0 0 ${b.dataset.r}%`; }
      setTimeout(applyZoom, 60);
    }));

    overlay.querySelectorAll('#pspmon-mtabs button').forEach((b) => b.addEventListener('click', () => {
      overlay.querySelectorAll('#pspmon-mtabs button').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      leftEl.style.display = b.dataset.mp === 'mail' ? 'none' : 'flex';
      rightEl.style.display = b.dataset.mp === 'pmta' ? 'none' : 'flex';
    }));

    divEl.addEventListener('mousedown', () => {
      dragging = true;
      divEl.classList.add('dragging');
      bodyEl.classList.add('is-dragging');
      document.body.style.userSelect = 'none';
    });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    if (typeof window.openPulseMailboxViewer === 'function') {
      state.mbHandle = window.openPulseMailboxViewer(mailboxId, {
        email: seedEmail,
        folder,
        mountInto: rightEl,
      });
    } else {
      rightEl.innerHTML = `<div style="padding:24px;color:#64748b;">Mailbox viewer not loaded.</div>`;
    }

    loadActivePmta(true);
    pollTimer = setInterval(() => { if (state.alive) fetchQueueErrorsNow(); }, 5000);
    hashTimer = setInterval(() => {
      if (!state.alive) return;
      try {
        const dom = extractDomainFromPmtaLocation(pmtaIframe.contentWindow);
        if (dom && dom !== lastObservedDom) {
          lastObservedDom = dom;
          state.selectedDomain = dom;
          fetchQueueErrorsNow();
        }
      } catch (_) {}
    }, 500);
  }

  window.openPulseSplitMonitor = openPulseSplitMonitor;
})();
