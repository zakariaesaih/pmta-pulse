/* PMTA Pulse Test — Full Live IMAP Mailbox Viewer Popup Modal
 * Reuses PMTA Pulse API helper (CSRF-safe) + /api/mailboxes/viewer/* backend.
 * Exposes window.openPulseMailboxViewer(mailboxId, opts)
 */
(function () {
  'use strict';

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escAttr(v) { return esc(v); }

  function fmtSize(bytes) {
    const n = Number(bytes || 0);
    if (!n) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fmtShortDate(dStr) {
    if (!dStr) return '';
    const d = new Date(dStr);
    if (isNaN(d.getTime())) return String(dStr).slice(0, 16);
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function shortSender(fromStr) {
    const s = String(fromStr || '').trim();
    const m = s.match(/^"?([^"<]+?)"?\s*<[^>]+>/);
    return (m ? m[1].trim() : s.replace(/[<>]/g, '').trim()) || '(Unknown Sender)';
  }

  function folderIcon(role) {
    switch (role) {
      case 'inbox': return '📥';
      case 'spam': return '🚫';
      case 'sent': return '📤';
      case 'drafts': return '📝';
      case 'archive': return '📦';
      case 'trash': return '🗑️';
      default: return '📁';
    }
  }

  function copyStr(text, btn) {
    const ok = () => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = '✓ Copied';
      setTimeout(() => { btn.textContent = prev; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); ok(); } catch (_) {}
      ta.remove();
    }
  }

  function dlBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function injectCss() {
    if (document.getElementById('pulse-mbv-css')) return;
    const s = document.createElement('style');
    s.id = 'pulse-mbv-css';
    s.textContent = `
      .pmbv-embedded { width:100%; height:100%; display:flex; flex-direction:column; min-height:0; overflow:hidden; }
      .pmbv-embedded .pmbv-modal { width:100%; max-width:none; height:100%; border-radius:0; border:0; box-shadow:none; }
      .pmbv-embedded #pmbv-close { display:none !important; }
      .pmbv-embedded .pmbv-top { padding:6px 10px; gap:6px; }
      .pmbv-embedded .pmbv-body { grid-template-columns:138px 215px minmax(0, 1fr); }
      @media (max-width: 1220px) { .pmbv-embedded .pmbv-body { grid-template-columns:115px 180px minmax(0, 1fr); } }
      @media (max-width: 960px) { .pmbv-embedded .pmbv-body { grid-template-columns:108px minmax(0, 1fr); } }
      .pmbv-overlay.sub { z-index: 10060 !important; }
      .pmbv-overlay { position: fixed; inset: 0; z-index: 9600; background: rgba(2,6,23,0.72); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 14px; box-sizing: border-box; }
      .pmbv-overlay.sub { z-index: 9850; }
      .pmbv-modal { width: min(1480px, 96vw); height: min(880px, 91vh); background: var(--bg-card, #ffffff); color: var(--text, #0f172a); border: 1px solid var(--border, #cbd5e1); border-radius: 14px; box-shadow: 0 24px 64px rgba(0,0,0,0.45); display: flex; flex-direction: column; overflow: hidden; }
      .pmbv-modal.sub { width: min(1140px, 92vw); height: min(820px, 88vh); }
      .pmbv-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 10px 14px; border-bottom: 1px solid var(--border, #e2e8f0); background: rgba(59,130,246,0.05); flex-shrink: 0; }
      .pmbv-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .pmbv-pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; border: 1px solid var(--border, #cbd5e1); }
      .pmbv-pill.direct { background: rgba(22,163,74,0.14); color: #16a34a; border-color: rgba(22,163,74,0.35); }
      .pmbv-pill.proxy { background: rgba(99,102,241,0.15); color: #6366f1; border-color: rgba(99,102,241,0.38); }
      .pmbv-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 225px 350px minmax(0, 1fr); overflow: hidden; }
      @media (max-width: 1060px) { .pmbv-body { grid-template-columns: 185px 280px minmax(0, 1fr); } }
      @media (max-width: 780px) { .pmbv-body { grid-template-columns: 1fr; overflow-y: auto; } }
      .pmbv-folders { border-right: 1px solid var(--border, #e2e8f0); overflow-y: auto; padding: 10px 8px; display: flex; flex-direction: column; gap: 3px; background: var(--bg-input, rgba(148,163,184,0.05)); }
      .pmbv-fbtn { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 8px 10px; border-radius: 8px; border: 1px solid transparent; background: transparent; color: inherit; cursor: pointer; font-size: 12.5px; text-align: left; }
      .pmbv-fbtn:hover { background: rgba(148,163,184,0.14); }
      .pmbv-fbtn.active { background: rgba(59,130,246,0.15); color: var(--primary, #2563eb); border-color: rgba(59,130,246,0.35); font-weight: 700; }
      .pmbv-badge { font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: rgba(148,163,184,0.22); }
      .pmbv-badge.unseen { background: var(--primary, #2563eb); color: #fff; }
      .pmbv-list-col { border-right: 1px solid var(--border, #e2e8f0); display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
      .pmbv-list-hd { padding: 8px 10px; border-bottom: 1px solid var(--border, #e2e8f0); display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; flex-shrink: 0; }
      .pmbv-list { flex: 1; overflow-y: auto; }
      .pmbv-item { padding: 10px 12px; border-bottom: 1px solid var(--border, #e2e8f0); cursor: pointer; }
      .pmbv-item:hover { background: rgba(59,130,246,0.07); }
      .pmbv-item.active { background: rgba(59,130,246,0.15); box-shadow: inset 3px 0 0 var(--primary, #2563eb); }
      .pmbv-item.unread .pmbv-from, .pmbv-item.unread .pmbv-subj { font-weight: 800; }
      .pmbv-new-pill { display:inline-block; font-size:9.5px; font-weight:800; padding:0 5px; border-radius:999px; background:#16a34a; color:#fff; margin-left:4px; vertical-align:middle; }
      .pmbv-live-on { background:#16a34a !important; border-color:#15803d !important; color:#fff !important; }
      .pmbv-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--primary, #2563eb); margin-right: 5px; vertical-align: middle; }
      .pmbv-read-col { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
      .pmbv-read-bar { padding: 8px 12px; border-bottom: 1px solid var(--border, #e2e8f0); display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
      .pmbv-read-meta { padding: 10px 14px; border-bottom: 1px solid var(--border, #e2e8f0); flex-shrink: 0; }
      .pmbv-content { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
      .pmbv-iframe { width: 100%; flex: 1; border: none; background: #fff; }
      .pmbv-pre { flex: 1; margin: 0; padding: 12px 14px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.48; white-space: pre-wrap; word-break: break-word; background: var(--bg-input, rgba(15,23,42,0.05)); }
      .pmbv-att { padding: 8px 14px; border-top: 1px solid var(--border, #e2e8f0); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; }
      .pmbv-att a { display: inline-flex; align-items: center; gap: 4px; padding: 4px 9px; border-radius: 7px; border: 1px solid var(--border, #cbd5e1); color: inherit; text-decoration: none; }
      .pmbv-att a:hover { border-color: var(--primary, #2563eb); color: var(--primary, #2563eb); }
      .pmbv-empty { padding: 34px 18px; text-align: center; opacity: .72; font-size: 13px; }
      .pmbv-err { margin: 10px 12px; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(239,68,68,0.4); background: rgba(239,68,68,0.1); color: #ef4444; font-size: 12px; }
    `;
    document.head.appendChild(s);
  }

  function openSubInspectModal(msg, mode, mbId, folder) {
    document.getElementById('pulse-mbv-sub')?.remove();
    const s = { mode: mode || 'header', bodySub: msg.html_body ? 'html' : 'text', allowImages: true, wrap: true };
    const ov = document.createElement('div');
    ov.id = 'pulse-mbv-sub';
    ov.className = 'pmbv-overlay sub';
    document.body.appendChild(ov);
    const close = () => { document.removeEventListener('keydown', onK); ov.remove(); };
    const onK = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onK);
    ov.addEventListener('click', (e) => { if (e.target === ov) close(); });

    function draw() {
      const meta = msg.meta || {};
      const pUrl = `/api/mailboxes/viewer/accounts/${mbId}/messages/${encodeURIComponent(msg.uid)}/preview?folder=${encodeURIComponent(folder)}&images=${s.allowImages ? 1 : 0}`;
      let bodyHtml = '';
      if (s.mode === 'header') bodyHtml = `<pre class="pmbv-pre">${esc(msg.raw_headers || '(No raw headers)')}</pre>`;
      else if (s.mode === 'source') bodyHtml = `<pre class="pmbv-pre" style="${s.wrap ? '' : 'white-space:pre;word-break:normal'}">${esc(msg.raw_source || '(No raw source)')}</pre>`;
      else if (s.bodySub === 'html' && msg.html_body) bodyHtml = `<iframe class="pmbv-iframe" src="${escAttr(pUrl)}" sandbox="allow-same-origin allow-popups" referrerpolicy="no-referrer"></iframe>`;
      else bodyHtml = `<pre class="pmbv-pre">${esc(msg.text_body || '(No plain-text part)')}</pre>`;

      ov.innerHTML = `
        <div class="pmbv-modal sub">
          <div class="pmbv-top">
            <div class="pmbv-row">
              <button type="button" class="btn btn-sm ${s.mode === 'header' ? 'btn-primary' : 'btn-ghost'}" data-ps-t="header">📋 View Header</button>
              <button type="button" class="btn btn-sm ${s.mode === 'body' ? 'btn-primary' : 'btn-ghost'}" data-ps-t="body">📄 View Body</button>
              <button type="button" class="btn btn-sm ${s.mode === 'source' ? 'btn-primary' : 'btn-ghost'}" data-ps-t="source">🧬 View Full Source</button>
            </div>
            <div class="pmbv-row">
              ${s.mode === 'body' && msg.html_body ? `<button type="button" class="btn btn-ghost btn-sm" id="ps-img">${s.allowImages ? '🔒 Block Images' : '🖼️ Show Images'}</button>` : ''}
              ${s.mode === 'body' && msg.html_body && msg.text_body ? `<button type="button" class="btn btn-ghost btn-sm" id="ps-bsub">${s.bodySub === 'html' ? 'Plain Text' : 'HTML'}</button>` : ''}
              <button type="button" class="btn btn-ghost btn-sm" id="ps-copy">📋 Copy</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ps-dl">⬇ Download</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ps-close">✕ Close</button>
            </div>
          </div>
          <div class="pmbv-content">${bodyHtml}</div>
        </div>
      `;
      ov.querySelector('#ps-close')?.addEventListener('click', close);
      ov.querySelectorAll('[data-ps-t]').forEach(b => b.addEventListener('click', () => { s.mode = b.dataset.psT; draw(); }));
      ov.querySelector('#ps-img')?.addEventListener('click', () => { s.allowImages = !s.allowImages; draw(); });
      ov.querySelector('#ps-bsub')?.addEventListener('click', () => { s.bodySub = s.bodySub === 'html' ? 'text' : 'html'; draw(); });
      ov.querySelector('#ps-copy')?.addEventListener('click', (e) => {
        const txt = s.mode === 'header' ? (msg.raw_headers || '') : (s.mode === 'source' ? (msg.raw_source || '') : (s.bodySub === 'html' ? (msg.html_body || '') : (msg.text_body || '')));
        copyStr(txt, e.currentTarget);
      });
      ov.querySelector('#ps-dl')?.addEventListener('click', () => {
        if (s.mode === 'source') {
          window.location.href = `/api/mailboxes/viewer/accounts/${mbId}/messages/${encodeURIComponent(msg.uid)}/raw?folder=${encodeURIComponent(folder)}`;
          return;
        }
        const safe = String(meta.subject || 'email').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 48);
        if (s.mode === 'header') dlBlob(msg.raw_headers || '', `${safe}.headers.txt`, 'text/plain;charset=utf-8');
        else if (s.bodySub === 'html' && msg.html_body) dlBlob(msg.html_body, `${safe}.html`, 'text/html;charset=utf-8');
        else dlBlob(msg.text_body || '', `${safe}.txt`, 'text/plain;charset=utf-8');
      });
    }
    draw();
  }

  const _PMBV_CACHE = window._pulseMbvFastCache || (window._pulseMbvFastCache = {
    accounts: null,
    accountsTs: 0,
    folders: new Map(),
    lists: new Map(),
    msgs: new Map(),
  });
  function _pmbvPutMsg(mbId, folder, uid, msgObj) {
    if (!mbId || !uid || !msgObj) return;
    const k = `${mbId}|${folder}|${uid}`;
    _PMBV_CACHE.msgs.delete(k);
    _PMBV_CACHE.msgs.set(k, msgObj);
    if (_PMBV_CACHE.msgs.size > 80) {
      const firstK = _PMBV_CACHE.msgs.keys().next().value;
      _PMBV_CACHE.msgs.delete(firstK);
    }
  }
  function _pmbvGetMsg(mbId, folder, uid) {
    const k = `${mbId}|${folder}|${uid}`;
    const v = _PMBV_CACHE.msgs.get(k);
    if (!v) return null;
    _PMBV_CACHE.msgs.delete(k);
    _PMBV_CACHE.msgs.set(k, v);
    return v;
  }

  function openPulseMailboxViewer(initialMbId, opts) {
    injectCss();
    const mountInto = (opts && opts.mountInto && opts.mountInto.nodeType === 1) ? opts.mountInto : null;
    if (!mountInto) document.getElementById('pulse-mbv-overlay')?.remove();

    const st = {
      accounts: [],
      accountId: initialMbId ? Number(initialMbId) : 0,
      routing: null,
      folders: [],
      activeFolder: (opts && opts.folder) || 'INBOX',
      messages: [],
      page: 1,
      perPage: 25,
      total: 0,
      totalPages: 1,
      query: (opts && opts.query) || '',
      activeUid: null,
      activeMsg: null,
      bodyView: 'html',
      allowImages: true,
      loadingFolders: false,
      loadingMessages: false,
      loadingMsg: false,
      busy: false,
      error: '',
      msgError: '',
      toast: '',
      refreshing: false,
      liveAuto: false,
      newUids: new Set(),
    };

    let overlay;
    if (mountInto) {
      mountInto.innerHTML = '';
      overlay = document.createElement('div');
      overlay.className = 'pmbv-embedded';
      mountInto.appendChild(overlay);
    } else {
      overlay = document.createElement('div');
      overlay.id = 'pulse-mbv-overlay';
      overlay.className = 'pmbv-overlay';
      document.body.appendChild(overlay);
    }

    let alive = true;
    let liveTimer = null;
    let hoverTimer = null;
    const inflightPrefetch = new Set();
    const stopLiveTimer = () => { if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } };
    const startLiveTimer = () => {
      stopLiveTimer();
      if (st.liveAuto) {
        liveTimer = setInterval(() => {
          if (alive && st.liveAuto && !st.refreshing && !st.loadingFolders && !st.loadingMessages && st.page === 1 && !st.query) {
            fastRefresh(true);
          }
        }, 5000);
      }
    };
    const close = () => {
      alive = false;
      stopLiveTimer();
      if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
      if (!mountInto) document.removeEventListener('keydown', onK);
      overlay.remove();
    };
    const onK = (e) => { if (e.key === 'Escape' && !document.getElementById('pulse-mbv-sub')) close(); };
    if (!mountInto) {
      document.addEventListener('keydown', onK);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    }

    function showMsg(txt) {
      st.toast = txt;
      render();
      setTimeout(() => { if (alive && st.toast === txt) { st.toast = ''; render(); } }, 2400);
    }

    function prefetchMsgBg(uid) {
      if (!alive || !st.accountId || !uid) return;
      const u = String(uid);
      const folder = st.activeFolder;
      if (_pmbvGetMsg(st.accountId, folder, u)) return;
      const row = st.messages.find(m => m.uid === u);
      if (row && Number(row.size || 0) > 500000) return;
      const pk = `${st.accountId}|${folder}|${u}`;
      if (inflightPrefetch.has(pk)) return;
      inflightPrefetch.add(pk);
      API.get(`/api/mailboxes/viewer/accounts/${st.accountId}/messages/${encodeURIComponent(u)}?folder=${encodeURIComponent(folder)}&mark_read=0`)
        .then(res => { if (res && res.ok) _pmbvPutMsg(st.accountId, folder, u, res); })
        .catch(() => {})
        .finally(() => inflightPrefetch.delete(pk));
    }

    function prefetchNeighbor(uid) {
      const idx = st.messages.findIndex(m => m.uid === String(uid));
      if (idx >= 0 && idx + 1 < st.messages.length) {
        setTimeout(() => { if (alive) prefetchMsgBg(st.messages[idx + 1].uid); }, 60);
      }
    }

    async function loadAccounts() {
      const now = Date.now();
      const hasFresh = Array.isArray(_PMBV_CACHE.accounts) && _PMBV_CACHE.accounts.length && (now - _PMBV_CACHE.accountsTs < 300000);
      if (hasFresh) {
        st.accounts = _PMBV_CACHE.accounts;
        if (!st.accountId && st.accounts.length) {
          const byEm = opts && opts.email ? st.accounts.find(a => String(a.email || '').toLowerCase() === String(opts.email).toLowerCase()) : null;
          st.accountId = byEm ? Number(byEm.id) : Number(st.accounts[0].id);
        }
        API.get('/api/mailboxes/viewer/accounts').then(res => {
          if (res && Array.isArray(res.accounts)) {
            _PMBV_CACHE.accounts = res.accounts;
            _PMBV_CACHE.accountsTs = Date.now();
            if (alive) { st.accounts = res.accounts; render(); }
          }
        }).catch(() => {});
        if (st.accountId) await selectAccount(st.accountId, true);
        else render();
        return;
      }

      try {
        if (st.accountId) {
          const [acctRes] = await Promise.all([
            API.get('/api/mailboxes/viewer/accounts'),
            selectAccount(st.accountId, true),
          ]);
          if (!alive) return;
          st.accounts = acctRes.accounts || [];
          _PMBV_CACHE.accounts = st.accounts;
          _PMBV_CACHE.accountsTs = Date.now();
          render();
          return;
        }
        const res = await API.get('/api/mailboxes/viewer/accounts');
        if (!alive) return;
        st.accounts = res.accounts || [];
        _PMBV_CACHE.accounts = st.accounts;
        _PMBV_CACHE.accountsTs = Date.now();
        if (!st.accountId && st.accounts.length) {
          const byEm = opts && opts.email ? st.accounts.find(a => String(a.email || '').toLowerCase() === String(opts.email).toLowerCase()) : null;
          st.accountId = byEm ? Number(byEm.id) : Number(st.accounts[0].id);
        } else if (st.accountId && !st.accounts.some(a => Number(a.id) === Number(st.accountId)) && st.accounts.length) {
          st.accountId = Number(st.accounts[0].id);
        }
        if (st.accountId) await selectAccount(st.accountId, true);
        else render();
      } catch (err) {
        st.error = err.message || String(err);
        render();
      }
    }

    async function selectAccount(mbId, keepInitialFolder) {
      const targetId = Number(mbId);
      st.accountId = targetId;
      st.page = 1;
      st.error = '';
      st.msgError = '';
      st.newUids = new Set();

      const reqFolder = (keepInitialFolder && opts && opts.folder) ? String(opts.folder) : '';
      const cachedF = _PMBV_CACHE.folders.get(targetId);
      let initFolder = reqFolder || 'INBOX';
      if (cachedF && Array.isArray(cachedF.folders) && cachedF.folders.length) {
        st.folders = cachedF.folders;
        st.routing = cachedF.routing || st.routing;
        if (reqFolder && cachedF.folders.some(f => f.name.toLowerCase() === reqFolder.toLowerCase())) {
          initFolder = cachedF.folders.find(f => f.name.toLowerCase() === reqFolder.toLowerCase()).name;
        } else {
          const inb = cachedF.folders.find(f => f.role === 'inbox') || cachedF.folders[0];
          initFolder = inb ? inb.name : 'INBOX';
        }
        st.activeFolder = initFolder;
        st.loadingFolders = false;
      } else {
        st.folders = [];
        st.activeFolder = initFolder;
        st.loadingFolders = true;
      }

      const cachedL = _PMBV_CACHE.lists.get(`${targetId}|${initFolder}`);
      if (cachedL && Array.isArray(cachedL.messages)) {
        st.messages = cachedL.messages;
        st.total = cachedL.total;
        st.totalPages = cachedL.totalPages;
        st.loadingMessages = false;
        st.refreshing = true;
        const firstUid = st.messages[0] ? st.messages[0].uid : null;
        const cachedTop = firstUid ? _pmbvGetMsg(targetId, initFolder, firstUid) : null;
        if (cachedTop) {
          st.activeUid = firstUid;
          st.activeMsg = cachedTop;
          st.bodyView = cachedTop.html_body ? 'html' : 'text';
          st.loadingMsg = false;
        } else {
          st.activeUid = null;
          st.activeMsg = null;
        }
      } else {
        st.messages = [];
        st.activeUid = null;
        st.activeMsg = null;
        st.loadingMessages = true;
      }
      render();

      try {
        const qs = new URLSearchParams({
          page: '1',
          per_page: String(st.perPage),
          include_folders: '1',
          prefetch: '1',
        });
        if (reqFolder) qs.set('folder', reqFolder);
        if (st.query) qs.set('q', st.query);
        const res = await API.get(`/api/mailboxes/viewer/accounts/${targetId}/fast-sync?${qs.toString()}`);
        if (!alive || st.accountId !== targetId) return;

        if (Array.isArray(res.folders) && res.folders.length) {
          st.folders = res.folders;
          _PMBV_CACHE.folders.set(targetId, { ts: Date.now(), folders: res.folders, routing: res.routing || null });
        }
        if (res.routing) st.routing = res.routing;
        st.activeFolder = res.folder || initFolder;
        st.messages = res.messages || [];
        st.total = Number(res.total || 0);
        st.totalPages = Number(res.total_pages || 1);
        _PMBV_CACHE.lists.set(`${targetId}|${st.activeFolder}`, {
          ts: Date.now(), messages: st.messages, total: st.total, totalPages: st.totalPages,
          uidnext: res.uidnext || '',
        });

        const pref = res.prefetched || {};
        Object.keys(pref).forEach(u => _pmbvPutMsg(targetId, st.activeFolder, u, pref[u]));

        st.loadingFolders = false;
        st.loadingMessages = false;
        st.refreshing = false;

        if (st.messages.length && (!st.activeUid || !st.messages.some(m => m.uid === st.activeUid))) {
          const topU = st.messages[0].uid;
          const hit = _pmbvGetMsg(targetId, st.activeFolder, topU);
          if (hit) {
            st.activeUid = topU;
            st.activeMsg = hit;
            st.bodyView = hit.html_body ? 'html' : 'text';
            st.loadingMsg = false;
            render();
            if (!st.messages[0].seen) {
              st.messages[0].seen = true;
              API.post(`/api/mailboxes/viewer/accounts/${targetId}/messages/${encodeURIComponent(topU)}/flags`, {
                folder: st.activeFolder, seen: true,
              }).catch(() => {});
            }
            prefetchNeighbor(topU);
            return;
          }
          render();
          await openMessage(topU);
          return;
        }
        render();
      } catch (err) {
        if (!alive) return;
        st.loadingFolders = false;
        st.loadingMessages = false;
        st.refreshing = false;
        st.error = err.message || String(err);
        render();
      }
    }

    async function fastRefresh(silent) {
      if (!st.accountId || st.refreshing) return;
      const targetId = st.accountId;
      const folder = st.activeFolder;
      const prevUids = new Set(st.messages.map(m => String(m.uid)));
      const knownTopUid = st.messages[0] ? String(st.messages[0].uid) : '';
      st.refreshing = true;
      if (!silent) render();
      try {
        const qs = new URLSearchParams({
          folder,
          page: String(st.page || 1),
          per_page: String(st.perPage),
          include_folders: '0',
          prefetch: '1',
        });
        if (st.query) qs.set('q', st.query);
        if (knownTopUid && st.page === 1 && !st.query) {
          qs.set('known_top_uid', knownTopUid);
          const cl = _PMBV_CACHE.lists.get(`${targetId}|${folder}`);
          if (cl && cl.uidnext) {
            qs.set('known_uidnext', String(cl.uidnext));
            qs.set('known_total', String(st.total || 0));
          }
        }
        const res = await API.get(`/api/mailboxes/viewer/accounts/${targetId}/fast-sync?${qs.toString()}`);
        if (!alive || st.accountId !== targetId || st.activeFolder !== folder) return;

        if (res && res.unchanged) {
          st.refreshing = false;
          if (res.unseen != null) {
            const fo0 = st.folders.find(f => f.name === folder);
            if (fo0) fo0.unseen = Number(res.unseen);
          }
          if (!silent) showMsg('Up to date');
          else render();
          return;
        }
        const incoming = res.messages || [];
        const arrived = incoming.filter(m => !prevUids.has(String(m.uid)));
        st.messages = incoming;
        st.total = Number(res.total || 0);
        st.totalPages = Number(res.total_pages || 1);
        const fo = st.folders.find(f => f.name === folder);
        if (fo) {
          fo.messages = st.total;
          if (st.page === 1 && !st.query) fo.unseen = incoming.filter(m => !m.seen).length;
        }
        _PMBV_CACHE.lists.set(`${targetId}|${folder}`, {
          ts: Date.now(), messages: st.messages, total: st.total, totalPages: st.totalPages,
          uidnext: res.uidnext || '',
        });

        const pref = res.prefetched || {};
        Object.keys(pref).forEach(u => _pmbvPutMsg(targetId, folder, u, pref[u]));

        st.refreshing = false;
        if (arrived.length && prevUids.size > 0) {
          arrived.forEach(m => st.newUids.add(String(m.uid)));
          const topNew = String(incoming[0].uid);
          const prefTop = _pmbvGetMsg(targetId, folder, topNew);
          if (prefTop && (!st.activeUid || st.activeUid === knownTopUid)) {
            st.activeUid = topNew;
            st.activeMsg = prefTop;
            st.bodyView = prefTop.html_body ? 'html' : 'text';
            st.loadingMsg = false;
          }
          showMsg(`✨ ${arrived.length} new email${arrived.length === 1 ? '' : 's'} received`);
        } else if (!silent) {
          showMsg('Up to date');
        } else {
          render();
        }
      } catch (err) {
        if (!alive) return;
        st.refreshing = false;
        if (!silent) {
          st.error = err.message || String(err);
          render();
        }
      }
    }

    async function loadMessages(page) {
      if (!st.accountId) return;
      const targetId = st.accountId;
      const folder = st.activeFolder;
      st.page = page || 1;
      st.error = '';

      const cachedL = (st.page === 1 && !st.query) ? _PMBV_CACHE.lists.get(`${targetId}|${folder}`) : null;
      if (cachedL && Array.isArray(cachedL.messages)) {
        st.messages = cachedL.messages;
        st.total = cachedL.total;
        st.totalPages = cachedL.totalPages;
        st.loadingMessages = false;
        st.refreshing = true;
        if (st.messages.length && !st.activeUid) {
          const hit = _pmbvGetMsg(targetId, folder, st.messages[0].uid);
          if (hit) {
            st.activeUid = st.messages[0].uid;
            st.activeMsg = hit;
            st.bodyView = hit.html_body ? 'html' : 'text';
          }
        }
      } else {
        st.loadingMessages = true;
      }
      render();

      try {
        const qs = new URLSearchParams({
          folder,
          page: String(st.page),
          per_page: String(st.perPage),
          include_folders: '0',
          prefetch: st.page === 1 && !st.query ? '1' : '0',
        });
        if (st.query) qs.set('q', st.query);
        const res = await API.get(`/api/mailboxes/viewer/accounts/${targetId}/fast-sync?${qs.toString()}`);
        if (!alive || st.accountId !== targetId || st.activeFolder !== folder) return;
        st.messages = res.messages || [];
        st.total = Number(res.total || 0);
        st.totalPages = Number(res.total_pages || 1);
        const fo = st.folders.find(f => f.name === folder);
        if (fo) fo.messages = st.total;
        if (st.page === 1 && !st.query) {
          _PMBV_CACHE.lists.set(`${targetId}|${folder}`, {
            ts: Date.now(), messages: st.messages, total: st.total, totalPages: st.totalPages,
          });
        }
        const pref = res.prefetched || {};
        Object.keys(pref).forEach(u => _pmbvPutMsg(targetId, folder, u, pref[u]));

        st.loadingMessages = false;
        st.refreshing = false;
        render();
        if (st.messages.length && (!st.activeUid || !st.messages.some(m => m.uid === st.activeUid))) {
          await openMessage(st.messages[0].uid);
        }
      } catch (err) {
        if (!alive) return;
        st.loadingMessages = false;
        st.refreshing = false;
        st.error = err.message || String(err);
        render();
      }
    }

    async function openMessage(uid) {
      if (!st.accountId || !uid) return;
      const u = String(uid);
      const targetId = st.accountId;
      const folder = st.activeFolder;
      st.activeUid = u;
      st.msgError = '';
      st.newUids.delete(u);

      const cached = _pmbvGetMsg(targetId, folder, u);
      if (cached) {
        st.activeMsg = cached;
        st.bodyView = cached.html_body ? 'html' : 'text';
        st.loadingMsg = false;
        const row = st.messages.find(m => m.uid === u);
        if (row && !row.seen) {
          row.seen = true;
          const fo = st.folders.find(f => f.name === folder);
          if (fo && fo.unseen > 0) fo.unseen -= 1;
          API.post(`/api/mailboxes/viewer/accounts/${targetId}/messages/${encodeURIComponent(u)}/flags`, {
            folder, seen: true,
          }).catch(() => {});
        }
        render();
        prefetchNeighbor(u);
        return;
      }

      st.loadingMsg = true;
      render();
      try {
        const res = await API.get(`/api/mailboxes/viewer/accounts/${targetId}/messages/${encodeURIComponent(u)}?folder=${encodeURIComponent(folder)}&mark_read=1`);
        if (!alive || st.activeUid !== u || st.accountId !== targetId) return;
        _pmbvPutMsg(targetId, folder, u, res);
        st.activeMsg = res;
        st.bodyView = res.html_body ? 'html' : 'text';
        st.loadingMsg = false;
        const row = st.messages.find(m => m.uid === u);
        if (row && !row.seen) {
          row.seen = true;
          const fo = st.folders.find(f => f.name === folder);
          if (fo && fo.unseen > 0) fo.unseen -= 1;
        }
        render();
        prefetchNeighbor(u);
      } catch (err) {
        if (!alive) return;
        st.loadingMsg = false;
        st.msgError = err.message || String(err);
        render();
      }
    }

    async function toggleRead() {
      if (!st.activeUid || !st.activeMsg) return;
      const targetSeen = !Boolean(st.activeMsg.seen);
      st.busy = true; render();
      try {
        await API.post(`/api/mailboxes/viewer/accounts/${st.accountId}/messages/${encodeURIComponent(st.activeUid)}/flags`, { folder: st.activeFolder, seen: targetSeen });
        st.activeMsg.seen = targetSeen;
        const row = st.messages.find(m => m.uid === st.activeUid);
        if (row) row.seen = targetSeen;
        showMsg(targetSeen ? 'Marked read' : 'Marked unread');
      } catch (err) { showMsg('Error: ' + err.message); }
      finally { st.busy = false; render(); }
    }

    async function doMove(kind) {
      if (!st.activeUid) return;
      const fo = st.folders.find(f => f.name === st.activeFolder);
      const isTrash = fo && fo.role === 'trash';
      if (kind === 'delete' && isTrash && !confirm('Permanently delete this email from Trash?')) return;
      st.busy = true; render();
      try {
        const r = await API.post(`/api/mailboxes/viewer/accounts/${st.accountId}/messages/${encodeURIComponent(st.activeUid)}/${kind}`, { folder: st.activeFolder, permanent: kind === 'delete' && isTrash });
        const idx = st.messages.findIndex(m => m.uid === st.activeUid);
        st.messages = st.messages.filter(m => m.uid !== st.activeUid);
        st.total = Math.max(0, st.total - 1);
        st.activeUid = null;
        st.activeMsg = null;
        showMsg(r.action || (kind === 'archive' ? 'Archived' : 'Deleted'));
        if (st.messages.length) await openMessage(st.messages[Math.min(idx, st.messages.length - 1)].uid);
      } catch (err) { showMsg('Error: ' + err.message); }
      finally { st.busy = false; render(); }
    }

    function render() {
      const prevListScroll = overlay.querySelector('.pmbv-list')?.scrollTop || 0;
      const prevFoScroll = overlay.querySelector('.pmbv-folders')?.scrollTop || 0;
      const curAcct = st.accounts.find(a => Number(a.id) === Number(st.accountId));
      const isProxy = (st.routing && st.routing.connection_mode === 'proxy') || (curAcct && curAcct.connection_mode === 'proxy');
      const routeTxt = st.routing
        ? (st.routing.connection_mode === 'proxy' ? `🛡️ ${st.routing.proxy_label}` : '🌐 Direct Server IP')
        : (curAcct && curAcct.connection_mode === 'proxy' ? `🛡️ ${curAcct.proxy_label}` : '🌐 Direct Server IP');

      const curIdx = st.messages.findIndex(m => m.uid === st.activeUid);
      const msg = st.activeMsg;
      const meta = (msg && msg.meta) || {};
      const sig = (msg && msg.signals) || {};
      const atts = (msg && Array.isArray(msg.attachments)) ? msg.attachments : [];
      const curFo = st.folders.find(f => f.name === st.activeFolder);
      const isTrash = curFo && curFo.role === 'trash';
      const previewUrl = msg ? `/api/mailboxes/viewer/accounts/${st.accountId}/messages/${encodeURIComponent(msg.uid)}/preview?folder=${encodeURIComponent(st.activeFolder)}&images=${st.allowImages ? 1 : 0}` : '';

      overlay.innerHTML = `
        <div class="pmbv-modal">
          <div class="pmbv-top">
            <div class="pmbv-row">
              <strong style="font-size:15px;">📬 Mailboxes</strong>
              <select id="pmbv-acct" style="font-size:12px;padding:5px 8px;min-width:250px;max-width:350px;font-family:monospace;">
                ${st.accounts.map(a => `<option value="${a.id}" ${Number(a.id) === Number(st.accountId) ? 'selected' : ''}>${a.connection_mode === 'proxy' ? '🛡️' : '🌐'} [${esc(a.provider || 'IMAP')}] ${esc(a.email)}</option>`).join('') || '<option value="0">Loading seeds…</option>'}
              </select>
              <span class="pmbv-pill ${isProxy ? 'proxy' : 'direct'}">${esc(routeTxt)}</span>
              ${st.toast ? `<span class="pmbv-pill direct">${esc(st.toast)}</span>` : ''}
            </div>
            <div class="pmbv-row">
              <form id="pmbv-sform" style="display:flex;gap:5px;margin:0;">
                <input id="pmbv-sinp" value="${escAttr(st.query)}" placeholder="Search subject, sender…" style="font-size:12px;padding:4px 8px;width:200px;" />
                <button type="submit" class="btn btn-ghost btn-sm">🔍 Search</button>
                ${st.query ? `<button type="button" class="btn btn-ghost btn-sm" id="pmbv-sclr">✕</button>` : ''}
              </form>
              <button type="button" class="btn btn-ghost btn-sm ${st.liveAuto ? 'pmbv-live-on' : ''}" id="pmbv-live-auto" title="Auto-check for new emails every 5 seconds">⚡ Auto 5s${st.liveAuto ? ': ON' : ''}</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pmbv-ref" ${(st.loadingFolders || st.loadingMessages || st.refreshing) ? 'disabled' : ''}>${st.refreshing ? '⏳ Checking…' : '↻ Refresh'}</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pmbv-close">✕ Close</button>
            </div>
          </div>

          <div class="pmbv-body">
            <div class="pmbv-folders">
              <div style="font-size:10.5px;font-weight:800;opacity:.62;text-transform:uppercase;padding:2px 8px 6px;">IMAP Folders</div>
              ${st.loadingFolders ? `<div class="pmbv-empty" style="padding:16px 8px;">⏳ Discovering…</div>` : (
                st.folders.map(f => `
                  <button type="button" class="pmbv-fbtn ${f.name === st.activeFolder ? 'active' : ''}" data-pmbv-f="${escAttr(f.name)}">
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${folderIcon(f.role)} ${esc(f.display_name)}</span>
                    <span style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                      ${f.unseen > 0 ? `<span class="pmbv-badge unseen">${f.unseen}</span>` : ''}
                      ${f.messages != null ? `<span class="pmbv-badge">${f.messages}</span>` : ''}
                    </span>
                  </button>
                `).join('') || `<div class="pmbv-empty" style="padding:12px;">No folders</div>`
              )}
            </div>

            <div class="pmbv-list-col">
              <div class="pmbv-list-hd">
                <strong>${esc((curFo && curFo.display_name) || st.activeFolder)} (${st.total})</strong>
                <div class="pmbv-row" style="gap:4px;">
                  <button type="button" class="btn btn-ghost btn-sm" id="pmbv-prev-p" ${st.page <= 1 ? 'disabled' : ''} style="padding:1px 6px;">‹</button>
                  <span class="mono" style="font-size:11px;">${st.page}/${st.totalPages}</span>
                  <button type="button" class="btn btn-ghost btn-sm" id="pmbv-next-p" ${st.page >= st.totalPages ? 'disabled' : ''} style="padding:1px 6px;">›</button>
                </div>
              </div>
              <div class="pmbv-list">
                ${st.error ? `<div class="pmbv-err">${esc(st.error)}</div>` : ''}
                ${st.loadingMessages ? `<div class="pmbv-empty">⏳ Loading emails…</div>` : (
                  st.messages.length ? st.messages.map(m => `
                    <div class="pmbv-item ${m.uid === st.activeUid ? 'active' : ''} ${m.seen ? '' : 'unread'}" data-pmbv-u="${escAttr(m.uid)}">
                      <div style="display:flex;justify-content:space-between;gap:6px;font-size:12px;">
                        <span class="pmbv-from" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">${m.seen ? '' : '<span class="pmbv-dot"></span>'}${esc(shortSender(m.from))}</span>
                        <span style="font-size:10.5px;opacity:.7;white-space:nowrap;">${esc(fmtShortDate(m.date))}</span>
                      </div>
                      <div class="pmbv-subj" style="font-size:12.5px;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.subject)}</div>
                      <div style="font-size:10.5px;opacity:.68;margin-top:3px;display:flex;gap:8px;">
                        ${m.has_attachments ? '<span>📎</span>' : ''}
                        ${m.size ? `<span>${fmtSize(m.size)}</span>` : ''}
                        <span class="mono">#${esc(m.uid)}</span>
                      </div>
                    </div>
                  `).join('') : `<div class="pmbv-empty">${st.query ? 'No emails matched.' : 'Folder is empty.'}</div>`
                )}
              </div>
            </div>

            <div class="pmbv-read-col">
              ${st.loadingMsg ? `<div class="pmbv-empty">⏳ Loading message…</div>` : (
                st.msgError ? `<div class="pmbv-err">${esc(st.msgError)}</div>` : (
                  msg ? `
                    <div class="pmbv-read-bar">
                      <div class="pmbv-row" style="gap:5px;">
                        <button type="button" class="btn btn-ghost btn-sm" id="pmbv-mprev" ${curIdx <= 0 ? 'disabled' : ''}>↑ Prev</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="pmbv-mnext" ${(curIdx < 0 || curIdx >= st.messages.length - 1) ? 'disabled' : ''}>↓ Next</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="pmbv-tread" ${st.busy ? 'disabled' : ''}>${msg.seen ? '📩 Mark Unread' : '✓ Mark Read'}</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="pmbv-arch" ${st.busy ? 'disabled' : ''}>📦 Archive</button>
                        <button type="button" class="btn btn-danger btn-sm" id="pmbv-del" ${st.busy ? 'disabled' : ''}>🗑️ ${isTrash ? 'Delete Forever' : 'Delete'}</button>
                      </div>
                      <div class="pmbv-row" style="gap:5px;">
                        <button type="button" class="btn btn-ghost btn-sm" data-pmbv-insp="header">📋 View Header</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-pmbv-insp="body">📄 View Body</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-pmbv-insp="source">🧬 View Full Source</button>
                      </div>
                    </div>
                    <div class="pmbv-read-meta">
                      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                        <h3 style="margin:0 0 6px;font-size:15px;">${esc(meta.subject || '(No Subject)')}</h3>
                        <div class="pmbv-row" style="gap:5px;">
                          ${msg.html_body ? `<button type="button" class="btn btn-sm ${st.bodyView === 'html' ? 'btn-primary' : 'btn-ghost'}" id="pmbv-vh">HTML</button>` : ''}
                          ${msg.text_body ? `<button type="button" class="btn btn-sm ${st.bodyView === 'text' ? 'btn-primary' : 'btn-ghost'}" id="pmbv-vt">Plain Text</button>` : ''}
                          ${st.bodyView === 'html' && msg.html_body ? `<button type="button" class="btn btn-ghost btn-sm" id="pmbv-vimg">${st.allowImages ? '🔒 Block Images' : '🖼️ Show Images'}</button>` : ''}
                        </div>
                      </div>
                      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:4px 12px;font-size:12px;">
                        <div><b>From:</b> ${esc(meta.from || '—')}</div>
                        <div><b>To:</b> ${esc(meta.to || '—')}</div>
                        <div><b>Date:</b> ${esc(meta.date || '—')}</div>
                      </div>
                      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;">
                        ${sig.spf ? `<span class="badge ${sig.spf === 'pass' ? 'badge-green' : (sig.spf === 'fail' ? 'badge-red' : 'badge-amber')}">SPF:${esc(sig.spf)}</span>` : ''}
                        ${sig.dkim ? `<span class="badge ${sig.dkim === 'pass' ? 'badge-green' : (sig.dkim === 'fail' ? 'badge-red' : 'badge-amber')}">DKIM:${esc(sig.dkim)}</span>` : ''}
                        ${sig.dmarc ? `<span class="badge ${sig.dmarc === 'pass' ? 'badge-green' : (sig.dmarc === 'fail' ? 'badge-red' : 'badge-amber')}">DMARC:${esc(sig.dmarc)}</span>` : ''}
                        ${meta.size ? `<span class="badge badge-gray">${fmtSize(meta.size)}</span>` : ''}
                      </div>
                    </div>
                    <div class="pmbv-content">
                      ${st.bodyView === 'html' && msg.html_body
                        ? ((msg.preview_html || msg.preview_html_no_img)
                          ? `<iframe class="pmbv-iframe" id="pmbv-read-iframe" sandbox="allow-popups" referrerpolicy="no-referrer"></iframe>`
                          : `<iframe class="pmbv-iframe" id="pmbv-read-iframe" src="${escAttr(previewUrl)}" sandbox="allow-same-origin allow-popups" referrerpolicy="no-referrer"></iframe>`)
                        : `<pre class="pmbv-pre">${esc(msg.text_body || '(No plain-text part)')}</pre>`}
                    </div>
                    ${atts.length ? `
                      <div class="pmbv-att">
                        <strong>📎 Attachments (${atts.length}):</strong>
                        ${atts.map(a => `<a href="/api/mailboxes/viewer/accounts/${st.accountId}/messages/${encodeURIComponent(msg.uid)}/attachments/${a.part_index}?folder=${encodeURIComponent(st.activeFolder)}" download="${escAttr(a.filename)}">⬇ ${esc(a.filename)} (${fmtSize(a.size)})</a>`).join('')}
                      </div>` : ''}
                  ` : `<div class="pmbv-empty">Select an email to read.</div>`
                )
              )}
            </div>
          </div>
        </div>
      `;

      const ifr = overlay.querySelector('#pmbv-read-iframe');
      if (ifr && !ifr.getAttribute('src') && msg && msg.html_body) {
        ifr.setAttribute('srcdoc', st.allowImages ? (msg.preview_html || msg.html_body) : (msg.preview_html_no_img || msg.html_body));
      }
      const listElNow = overlay.querySelector('.pmbv-list');
      if (listElNow && prevListScroll > 0) listElNow.scrollTop = prevListScroll;
      const foElNow = overlay.querySelector('.pmbv-folders');
      if (foElNow && prevFoScroll > 0) foElNow.scrollTop = prevFoScroll;

      overlay.querySelector('#pmbv-close')?.addEventListener('click', close);
      overlay.querySelector('#pmbv-acct')?.addEventListener('change', (e) => selectAccount(Number(e.target.value), false));
      overlay.querySelector('#pmbv-ref')?.addEventListener('click', () => fastRefresh(false));
      overlay.querySelector('#pmbv-live-auto')?.addEventListener('click', () => {
        st.liveAuto = !st.liveAuto;
        if (st.liveAuto) { startLiveTimer(); fastRefresh(true); }
        else stopLiveTimer();
        render();
      });
      overlay.querySelector('#pmbv-sform')?.addEventListener('submit', (e) => {
        e.preventDefault();
        st.query = (overlay.querySelector('#pmbv-sinp')?.value || '').trim();
        loadMessages(1);
      });
      overlay.querySelector('#pmbv-sclr')?.addEventListener('click', () => { st.query = ''; loadMessages(1); });
      overlay.querySelectorAll('[data-pmbv-f]').forEach(b => b.addEventListener('click', () => {
        st.activeFolder = b.dataset.pmbvF;
        st.activeUid = null;
        st.activeMsg = null;
        loadMessages(1);
      }));
      overlay.querySelector('#pmbv-prev-p')?.addEventListener('click', () => { if (st.page > 1) loadMessages(st.page - 1); });
      overlay.querySelector('#pmbv-next-p')?.addEventListener('click', () => { if (st.page < st.totalPages) loadMessages(st.page + 1); });
      overlay.querySelectorAll('[data-pmbv-u]').forEach(el => {
        el.addEventListener('click', () => openMessage(el.dataset.pmbvU));
        el.addEventListener('mouseenter', () => {
          const u = el.dataset.pmbvU;
          if (hoverTimer) clearTimeout(hoverTimer);
          hoverTimer = setTimeout(() => prefetchMsgBg(u), 110);
        });
      });
      overlay.querySelector('#pmbv-mprev')?.addEventListener('click', () => { if (curIdx > 0) openMessage(st.messages[curIdx - 1].uid); });
      overlay.querySelector('#pmbv-mnext')?.addEventListener('click', () => { if (curIdx >= 0 && curIdx < st.messages.length - 1) openMessage(st.messages[curIdx + 1].uid); });
      overlay.querySelector('#pmbv-tread')?.addEventListener('click', toggleRead);
      overlay.querySelector('#pmbv-arch')?.addEventListener('click', () => doMove('archive'));
      overlay.querySelector('#pmbv-del')?.addEventListener('click', () => doMove('delete'));
      overlay.querySelector('#pmbv-vh')?.addEventListener('click', () => { st.bodyView = 'html'; render(); });
      overlay.querySelector('#pmbv-vt')?.addEventListener('click', () => { st.bodyView = 'text'; render(); });
      overlay.querySelector('#pmbv-vimg')?.addEventListener('click', () => { st.allowImages = !st.allowImages; render(); });
      overlay.querySelectorAll('[data-pmbv-insp]').forEach(b => b.addEventListener('click', () => {
        if (msg) openSubInspectModal(msg, b.dataset.pmbvInsp, st.accountId, st.activeFolder);
      }));
    }

    loadAccounts();
    return {
      close,
      refresh: () => { if (alive && st.accountId) fastRefresh(false); },
      getAccountId: () => st.accountId,
    };
  }

  window.openPulseMailboxViewer = openPulseMailboxViewer;
})();
