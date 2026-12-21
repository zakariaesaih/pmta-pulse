/* Cloudflare Domains List Popup Modal — Shared UI for Main App Send Page & PMTA Pulse */
(function () {
  const CSS_ID = 'cf-dom-popup-css';
  const MODAL_ID = 'cf-dom-popup-overlay';

  const CSS_TEXT = `
    .cfp-overlay {
      position: fixed; inset: 0; z-index: 10020;
      background: rgba(15, 23, 42, 0.58); backdrop-filter: blur(2.5px);
      display: flex; align-items: center; justify-content: center; padding: 14px;
      box-sizing: border-box;
    }
    .cfp-modal {
      width: 1020px; max-width: 100%; height: min(86vh, 760px); max-height: 92vh;
      border-radius: 14px; border: 1px solid var(--border, #cbd5e1);
      background: var(--panel, var(--card, var(--surface, #ffffff)));
      color: var(--text, #0f172a);
      box-shadow: 0 22px 60px rgba(0, 0, 0, 0.34);
      display: flex; flex-direction: column; overflow: hidden;
      font-family: inherit;
    }
    .cfp-head {
      padding: 12px 16px; border-bottom: 1px solid var(--border, #cbd5e1);
      background: var(--input-bg, var(--bg-soft, rgba(148,163,184,0.08)));
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .cfp-head-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .cfp-ico {
      width: 34px; height: 34px; border-radius: 9px; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center;
      background: rgba(249, 115, 22, 0.16); color: #f97316; font-size: 18px; font-weight: 800;
    }
    .cfp-title { margin: 0; font-size: 15px; font-weight: 800; line-height: 1.2; }
    .cfp-sub { font-size: 11.5px; color: var(--muted, var(--text-muted, #64748b)); margin-top: 2px; }
    .cfp-head-acts { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }

    .cfp-controls {
      padding: 10px 16px; border-bottom: 1px solid var(--border, #cbd5e1);
      display: flex; flex-direction: column; gap: 9px;
      background: var(--panel, var(--card, var(--surface, #ffffff)));
    }
    .cfp-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .cfp-pills { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .cfp-pill {
      padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700;
      border: 1px solid var(--border, #cbd5e1); background: var(--input-bg, transparent);
      color: var(--muted, var(--text-muted, #64748b)); cursor: pointer;
      display: inline-flex; align-items: center; gap: 5px; transition: all .12s;
    }
    .cfp-pill:hover { border-color: #2563eb; color: var(--text, inherit); }
    .cfp-pill.is-on { background: #2563eb; border-color: #2563eb; color: #fff; }
    .cfp-pill .cnt { font-family: ui-monospace, monospace; font-size: 11px; opacity: 0.85; }

    .cfp-inp, .cfp-sel {
      height: 32px; padding: 0 10px; border-radius: 7px; font-size: 12.5px;
      border: 1px solid var(--border, #cbd5e1);
      background: var(--input-bg, var(--surface2, #f8fafc)); color: var(--text, inherit);
      box-sizing: border-box;
    }
    .cfp-inp:focus, .cfp-sel:focus { outline: none; border-color: #2563eb; }

    .cfp-bulk {
      padding: 7px 11px; border-radius: 9px; border: 1px solid var(--border, #cbd5e1);
      background: var(--input-bg, var(--bg-soft, rgba(148,163,184,0.06)));
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      font-size: 12px;
    }
    .cfp-btn {
      height: 30px; padding: 0 10px; border-radius: 7px; font-size: 12px; font-weight: 700;
      border: 1px solid var(--border, #cbd5e1); background: var(--panel, var(--card, #fff));
      color: var(--text, inherit); cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
      white-space: nowrap; transition: all .12s;
    }
    .cfp-btn:hover:not(:disabled) { border-color: #2563eb; color: #2563eb; }
    .cfp-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .cfp-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    .cfp-btn.primary:hover:not(:disabled) { background: #1d4ed8; color: #fff; }
    .cfp-btn.danger { color: #ef4444; border-color: rgba(239,68,68,0.4); }
    .cfp-btn.danger:hover:not(:disabled) { background: rgba(239,68,68,0.1); color: #ef4444; }
    .cfp-btn.emerald { background: #059669; border-color: #059669; color: #fff; }
    .cfp-btn.emerald:hover:not(:disabled) { background: #047857; border-color: #047857; color: #fff; }
    .cfp-item-left { cursor: pointer; user-select: none; }
    .cfp-tag.rep-ex { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
    .cfp-tag.rep-gd { background: #dbeafe; color: #1e40af; border: 1px solid #93c5fd; }
    .cfp-tag.rep-fr { background: #fef3c7; color: #92400e; border: 1px solid #fcd34d; }
    .cfp-tag.rep-pr { background: #ffedd5; color: #9a3412; border: 1px solid #fdba74; }
    .cfp-tag.rep-bl { background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; }
    .cfp-rep-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: currentColor; margin-right: 4px; vertical-align: middle; opacity: 0.88; }
    .cfp-btn.sm { height: 26px; padding: 0 8px; font-size: 11.5px; }

    .cfp-body { flex: 1; min-height: 0; display: flex; overflow: hidden; }
    @media (max-width: 820px) { .cfp-body { flex-direction: column; } }
    .cfp-list { flex: 1; min-width: 0; overflow-y: auto; padding: 11px 14px; display: flex; flex-direction: column; gap: 7px; user-select: none; -webkit-user-select: none; }
    .cfp-list.is-dragging { cursor: grabbing; }
    .cfp-item {
      border: 1px solid var(--border, #cbd5e1); border-radius: 10px; padding: 9px 11px;
      background: var(--input-bg, var(--bg-soft, rgba(148,163,184,0.04)));
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      transition: border-color .12s, background .12s;
      cursor: pointer; user-select: none; -webkit-user-select: none;
    }
    .cfp-item:hover { border-color: rgba(37,99,235,0.45); }
    .cfp-item.is-sel { border-color: #2563eb; background: rgba(37,99,235,0.09); }
    .cfp-item-left { display: flex; align-items: flex-start; gap: 9px; min-width: 0; flex: 1; }
    .cfp-item-cb { width: 15px; height: 15px; margin-top: 2px; accent-color: #2563eb; cursor: pointer; flex-shrink: 0; }
    .cfp-dom { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 800; font-size: 13px; word-break: break-all; }
    .cfp-meta { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 3px; font-size: 11.5px; color: var(--muted, var(--text-muted, #64748b)); }
    .cfp-tag {
      display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border-radius: 999px;
      font-size: 11px; font-weight: 700; white-space: nowrap;
    }
    .cfp-tag.ok { background: rgba(16,185,129,0.16); color: #10b981; }
    .cfp-tag.warn { background: rgba(245,158,11,0.18); color: #d97706; }
    .cfp-tag.err { background: rgba(239,68,68,0.16); color: #ef4444; }
    .cfp-tag.blue { background: rgba(37,99,235,0.14); color: #2563eb; }
    .cfp-tag.cf { background: rgba(249,115,22,0.15); color: #f97316; }
    .cfp-tag.muted { background: rgba(148,163,184,0.2); color: var(--muted, var(--text-muted, #64748b)); }
    .cfp-item-acts { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; flex-shrink: 0; }

    .cfp-dns {
      width: 390px; max-width: 100%; border-left: 1px solid var(--border, #cbd5e1);
      background: var(--input-bg, var(--bg-soft, rgba(148,163,184,0.05)));
      display: flex; flex-direction: column; overflow: hidden; flex-shrink: 0;
    }
    @media (max-width: 820px) {
      .cfp-dns { width: 100%; height: 48%; border-left: 0; border-top: 1px solid var(--border, #cbd5e1); }
    }
    .cfp-dns-hd {
      padding: 10px 13px; border-bottom: 1px solid var(--border, #cbd5e1);
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      background: var(--panel, var(--card, #fff));
    }
    .cfp-dns-bd { flex: 1; overflow-y: auto; padding: 11px 13px; display: flex; flex-direction: column; gap: 9px; font-size: 12px; }
    .cfp-dns-card {
      border: 1px solid var(--border, #cbd5e1); border-radius: 9px; padding: 9px 10px;
      background: var(--panel, var(--card, #fff)); display: flex; flex-direction: column; gap: 6px;
    }
    .cfp-rec-row {
      border: 1px solid var(--border, #cbd5e1); border-radius: 8px; padding: 7px 9px;
      background: var(--panel, var(--card, #fff));
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .cfp-foot {
      padding: 8px 16px; border-top: 1px solid var(--border, #cbd5e1);
      background: var(--input-bg, var(--bg-soft, rgba(148,163,184,0.06)));
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      font-size: 11.5px; color: var(--muted, var(--text-muted, #64748b));
    }
  `;

  function ensureCss() {
    if (document.getElementById(CSS_ID)) return;
    const s = document.createElement('style');
    s.id = CSS_ID;
    s.textContent = CSS_TEXT;
    document.head.appendChild(s);
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function isPulseApp() {
    return typeof window.API !== 'undefined' && typeof window.API.req === 'function' && typeof window.api !== 'function';
  }

  async function cfApi(subpath, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    if (isPulseApp()) {
      const cfg = { method };
      if (opts.body !== undefined) cfg.body = opts.body;
      return await window.API.req('/api/cf-popup' + subpath, cfg);
    }
    const cfg = { method };
    if (opts.body !== undefined) {
      cfg.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    return await window.api('/jm/cf-popup' + subpath, cfg);
  }

  let _activeModalCleanup = null;

  function closeModal() {
    if (typeof _activeModalCleanup === 'function') {
      try { _activeModalCleanup(); } catch (_) {}
      _activeModalCleanup = null;
    }
    const el = document.getElementById(MODAL_ID);
    if (el) el.remove();
    document.removeEventListener('keydown', _onEscKey);
  }

  function _onEscKey(e) {
    if (e.key === 'Escape') closeModal();
  }

  window.openCloudflareDomainsModal = function (opts) {
    ensureCss();
    closeModal();

    const options = opts || {};
    const st = {
      loading: true,
      syncing: false,
      checkingRep: false,
      error: '',
      feedback: '',
      accounts: [],
      domains: [],
      servers: [],
      accountId: 0,
      cfst: 'active',
      search: '',
      sort: 'score:desc',
      selected: new Set(),
      lastClickIdx: -1,
      dnsDomain: null,
      dnsLoading: false,
      dnsRecords: [],
      dnsErr: '',
      dnsPointBusy: false,
      dnsAddBusy: false,
      preferredServerIp: String(options.preferredServerIp || '').trim(),
    };

    const overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    overlay.className = 'cfp-overlay';
    overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });
    document.body.appendChild(overlay);
    document.addEventListener('keydown', _onEscKey);

    function filteredDomains() {
      const q = st.search.trim().toLowerCase();
      let list = st.domains.filter(d => {
        if (st.accountId > 0 && Number(d.account_id) !== Number(st.accountId)) return false;
        const cfs = String(d.cf_status || d.status || 'active').toLowerCase();
        if (st.cfst === 'active' && cfs !== 'active') return false;
        if (st.cfst === 'pending' && cfs !== 'pending') return false;
        if (st.cfst === 'invalid' && !cfs.includes('invalid') && cfs !== 'moved' && cfs !== 'deactivated') return false;
        if (st.cfst === 'free' && (d.server_name || cfs !== 'active')) return false;
        if (q) {
          const hay = `${d.name} ${d.server_name || ''} ${d.account_name || ''} ${cfs} ${d.score ?? ''} ${d.reputation || ''} ${d.server_name ? 'taken' : 'free'}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const numScore = (x) => (x && x.score !== null && x.score !== undefined && Number.isFinite(Number(x.score))) ? Number(x.score) : -1;
      const numRank = (x) => Number(x && x.reputation_rank ? x.reputation_rank : 0);
      const expTs = (x) => (x && x.expires_at ? new Date(x.expires_at).getTime() : Number.NaN);
      const sMode = st.sort || 'score:desc';
      if (sMode === 'score:desc' || sMode === 'score:asc') {
        const mul = sMode === 'score:desc' ? -1 : 1;
        list.sort((a, b) => {
          const sa = numScore(a), sb = numScore(b);
          if (sa !== sb) return (sa - sb) * mul;
          const ra = numRank(a), rb = numRank(b);
          if (ra !== rb) return (ra - rb) * mul;
          return a.name.localeCompare(b.name);
        });
      } else if (sMode === 'reputation:desc' || sMode === 'reputation:asc') {
        const mul = sMode === 'reputation:desc' ? -1 : 1;
        list.sort((a, b) => {
          const ra = numRank(a), rb = numRank(b);
          if (ra !== rb) return (ra - rb) * mul;
          const sa = numScore(a), sb = numScore(b);
          if (sa !== sb) return (sa - sb) * mul;
          return a.name.localeCompare(b.name);
        });
      } else if (sMode === 'expires:asc' || sMode === 'expires:desc') {
        const mul = sMode === 'expires:desc' ? -1 : 1;
        list.sort((a, b) => {
          const ta = expTs(a), tb = expTs(b);
          const va = Number.isNaN(ta), vb = Number.isNaN(tb);
          if (va && vb) return a.name.localeCompare(b.name);
          if (va) return 1;
          if (vb) return -1;
          return (ta - tb) * mul;
        });
      } else if (sMode === 'name:asc') {
        list.sort((a, b) => a.name.localeCompare(b.name));
      } else if (sMode === 'name:desc') {
        list.sort((a, b) => b.name.localeCompare(a.name));
      } else {
        list.sort((a, b) => b.id - a.id);
      }
      return list;
    }

    function statusTag(s) {
      const low = String(s || 'active').toLowerCase();
      if (low === 'active') return '<span class="cfp-tag ok">Active</span>';
      if (low === 'pending') return '<span class="cfp-tag warn">Pending</span>';
      return `<span class="cfp-tag err">${esc(low || 'Invalid')}</span>`;
    }

    function scoreTag(d) {
      if (d.score === null || d.score === undefined || !Number.isFinite(Number(d.score))) {
        return '<span class="cfp-tag muted">—</span>';
      }
      const sc = Math.max(0, Math.min(100, Math.round(Number(d.score))));
      const lbl = String(d.reputation || '').toLowerCase();
      const hits = Array.isArray(d.dnsbl_hits) ? d.dnsbl_hits : [];
      const checked = Boolean(d.reputation_checked);
      let cls = 'rep-pr', txt = 'Poor';
      if (lbl === 'blacklisted' || hits.length > 0) {
        cls = 'rep-bl';
        txt = hits.length ? `Blacklisted (${hits.length})` : 'Blacklisted';
      } else if (lbl === 'excellent' || (!lbl && sc >= 85)) {
        cls = 'rep-ex'; txt = 'Excellent';
      } else if (lbl === 'good' || (!lbl && sc >= 70)) {
        cls = 'rep-gd'; txt = 'Good';
      } else if (lbl === 'fair' || (!lbl && sc >= 50)) {
        cls = 'rep-fr'; txt = 'Fair';
      }
      const baseTip = String(d.reputation_summary || `Score ${sc}/100`);
      const tip = baseTip + (checked ? ' · Live DNSBL verified' : ' · Baseline estimate (click Check Reputation for live DNSBL scan)');
      const dot = checked ? '<span class="cfp-rep-dot"></span>' : '';
      return `<span class="cfp-tag ${cls}" title="${esc(tip)}">${dot}${sc} · ${esc(txt)}</span>`;
    }

    function setFeedback(msg, isErr) {
      st.feedback = msg || '';
      st.error = isErr ? (msg || '') : '';
      render();
    }

    function injectTarget(names, target, injectOpts) {
      const clean = [...new Set((names || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean))];
      if (!clean.length) return;
      const replace = Boolean(injectOpts && injectOpts.replace);
      if (target === 'redirect' && typeof options.onInjectRedirect === 'function') {
        options.onInjectRedirect(clean, { replace });
        setFeedback(
          replace
            ? `Replaced Redirect Domains [redirect] with ${clean.length} selected domain(s)`
            : `Added ${clean.length} domain(s) to Redirect Domains [redirect]`,
          false
        );
      } else if (target === 'placeholder' && typeof options.onInjectPlaceholder === 'function') {
        options.onInjectPlaceholder(clean, { replace });
        setFeedback(`Added ${clean.length} domain(s) to Placeholder`, false);
      }
    }

    async function copyText(txt, msg) {
      try {
        await navigator.clipboard.writeText(txt);
      } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = txt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setFeedback(msg || 'Copied to clipboard', false);
    }

    async function loadDomains() {
      st.loading = true;
      st.error = '';
      render();
      try {
        const data = await cfApi('/domains');
        st.accounts = data?.accounts || [];
        st.domains = data?.domains || [];
        st.servers = data?.servers || [];
      } catch (e) {
        st.error = e?.message || 'Failed to load Cloudflare domains';
      } finally {
        st.loading = false;
        render();
        const inp = overlay.querySelector('#cfp-search');
        if (inp) inp.focus();
      }
    }

    async function syncCloudflare() {
      st.syncing = true;
      st.error = '';
      render();
      try {
        const data = await cfApi('/sync', { method: 'POST', body: { account_id: st.accountId } });
        st.accounts = data?.accounts || st.accounts;
        st.domains = data?.domains || st.domains;
        st.servers = data?.servers || st.servers;
        st.feedback = `Synced ${data?.synced ?? st.domains.length} zones live from Cloudflare (${data?.account_name || 'account'})`;
      } catch (e) {
        st.error = e?.message || 'Cloudflare sync failed';
      } finally {
        st.syncing = false;
        render();
      }
    }

    async function checkReputation() {
      st.checkingRep = true;
      st.error = '';
      render();
      try {
        const selIds = st.selected.size
          ? st.domains.filter(d => st.selected.has(d.name)).map(d => d.id)
          : [];
        const data = await cfApi('/check-reputation', {
          method: 'POST',
          body: { account_id: st.accountId, domain_ids: selIds },
        });
        st.accounts = data?.accounts || st.accounts;
        st.domains = data?.domains || st.domains;
        st.servers = data?.servers || st.servers;
        const rr = data?.rep_result || {};
        st.feedback = `Checked ${rr.checked ?? st.domains.length} domain(s) live via DNSBL (${rr.excellent ?? 0} Excellent · ${rr.good ?? 0} Good · ${rr.blacklisted ?? 0} Blacklisted)`;
      } catch (e) {
        st.error = e?.message || 'Reputation check failed';
      } finally {
        st.checkingRep = false;
        render();
      }
    }

    async function openDns(domObj) {
      st.dnsDomain = domObj;
      st.dnsLoading = true;
      st.dnsErr = '';
      st.dnsRecords = [];
      render();
      try {
        const qs = new URLSearchParams({
          domain: domObj.name,
          account_id: String(domObj.account_id || st.accountId || 0),
        });
        const res = await cfApi('/dns?' + qs.toString());
        st.dnsRecords = res?.records || [];
      } catch (e) {
        st.dnsErr = e?.message || 'Failed to load Cloudflare DNS records';
      } finally {
        st.dnsLoading = false;
        render();
      }
    }

    async function pointDomainA(ip, proxied) {
      if (!st.dnsDomain || !ip) return;
      st.dnsPointBusy = true;
      st.dnsErr = '';
      render();
      try {
        await cfApi('/point-a', {
          method: 'POST',
          body: {
            domain: st.dnsDomain.name,
            account_id: st.dnsDomain.account_id || st.accountId || 0,
            ip,
            proxied: Boolean(proxied),
          },
        });
        st.feedback = `Pointed @ & * A-records of ${st.dnsDomain.name} → ${ip} (${proxied ? 'Cloudflare Proxied + SSL Flexible' : 'DNS Only'})`;
        await openDns(st.dnsDomain);
      } catch (e) {
        st.dnsErr = e?.message || 'Point A failed';
        render();
      } finally {
        st.dnsPointBusy = false;
        render();
      }
    }

    async function addDnsRec(rtype, name, content, proxied) {
      if (!st.dnsDomain || !content) return;
      st.dnsAddBusy = true;
      st.dnsErr = '';
      render();
      try {
        await cfApi('/dns', {
          method: 'POST',
          body: {
            domain: st.dnsDomain.name,
            account_id: st.dnsDomain.account_id || st.accountId || 0,
            type: rtype,
            name: name || '@',
            content,
            proxied: Boolean(proxied),
          },
        });
        st.feedback = `Added ${rtype} record on ${st.dnsDomain.name}`;
        await openDns(st.dnsDomain);
      } catch (e) {
        st.dnsErr = e?.message || 'Add DNS record failed';
        render();
      } finally {
        st.dnsAddBusy = false;
        render();
      }
    }

    async function delDnsRec(recordId) {
      if (!st.dnsDomain || !recordId) return;
      try {
        await cfApi('/dns', {
          method: 'DELETE',
          body: {
            domain: st.dnsDomain.name,
            account_id: st.dnsDomain.account_id || st.accountId || 0,
            record_id: recordId,
          },
        });
        st.feedback = `Deleted DNS record on ${st.dnsDomain.name}`;
        await openDns(st.dnsDomain);
      } catch (e) {
        st.dnsErr = e?.message || 'Delete DNS record failed';
        render();
      }
    }

    function renderDnsPane() {
      if (!st.dnsDomain) return '';
      const d = st.dnsDomain;
      const srvOpts = st.servers.map(s => {
        const sel = (st.preferredServerIp && s.ip === st.preferredServerIp) || (d.server_ip && s.ip === d.server_ip);
        return `<option value="${esc(s.ip)}"${sel ? ' selected' : ''}>${esc(s.name)} (${esc(s.ip)})</option>`;
      }).join('');

      return `
        <div class="cfp-dns">
          <div class="cfp-dns-hd">
            <div style="min-width:0">
              <div class="cfp-dom" style="font-size:12.5px">${esc(d.name)}</div>
              <div class="cfp-sub">Cloudflare DNS Records</div>
            </div>
            <button type="button" class="cfp-btn sm" id="cfp-dns-close">&times;</button>
          </div>
          <div class="cfp-dns-bd">
            <div class="cfp-dns-card">
              <div style="font-weight:800;font-size:12px">1-Click Point Redirect A-Records (@, www, *)</div>
              <div style="display:flex;gap:6px;align-items:center">
                <select id="cfp-pt-srv" class="cfp-sel" style="flex:1;min-width:0">${srvOpts || '<option value="">No active server</option>'}</select>
                <button type="button" class="cfp-btn primary sm" id="cfp-pt-go" ${st.dnsPointBusy || !st.servers.length ? 'disabled' : ''}>${st.dnsPointBusy ? '…' : 'Point A'}</button>
              </div>
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:11.5px;cursor:pointer;margin:0">
                <input type="checkbox" id="cfp-pt-proxy" checked style="accent-color:#f97316" />
                <span>Cloudflare Proxied (Orange Cloud + SSL Flexible)</span>
              </label>
            </div>

            <details class="cfp-dns-card">
              <summary style="cursor:pointer;font-weight:800;font-size:12px">+ Add DNS Record</summary>
              <div style="display:grid;grid-template-columns:76px 1fr;gap:6px;margin-top:7px">
                <select id="cfp-add-type" class="cfp-sel">
                  <option>A</option><option>CNAME</option><option>TXT</option><option>MX</option><option>AAAA</option>
                </select>
                <input id="cfp-add-name" class="cfp-inp" placeholder="Host (@, *, mail…)" value="@" />
              </div>
              <input id="cfp-add-val" class="cfp-inp" placeholder="Value / IP / Target" style="width:100%" />
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:11.5px;margin:0;cursor:pointer">
                  <input type="checkbox" id="cfp-add-proxy" style="accent-color:#f97316" /> Proxied
                </label>
                <button type="button" class="cfp-btn primary sm" id="cfp-add-go" ${st.dnsAddBusy ? 'disabled' : ''}>${st.dnsAddBusy ? 'Saving…' : 'Save Record'}</button>
              </div>
            </details>

            ${st.dnsErr ? `<div style="color:#ef4444;font-weight:700;padding:6px 8px;border-radius:7px;background:rgba(239,68,68,0.1)">${esc(st.dnsErr)}</div>` : ''}

            <div style="font-weight:800;font-size:12px">Live Records (${st.dnsRecords.length})</div>
            ${st.dnsLoading ? '<div class="cfp-sub" style="padding:14px;text-align:center">Fetching live Cloudflare DNS records…</div>' : (
              st.dnsRecords.length ? st.dnsRecords.map(r => `
                <div class="cfp-rec-row">
                  <div style="min-width:0;flex:1">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <span class="cfp-tag blue">${esc(r.type)}</span>
                      <span style="font-family:monospace;font-weight:700;font-size:11.5px;word-break:break-all">${esc(r.name)}</span>
                      ${r.proxied ? '<span class="cfp-tag cf">☁ Proxied</span>' : '<span class="cfp-tag muted">DNS only</span>'}
                    </div>
                    <div style="font-family:monospace;font-size:11px;color:var(--muted,#64748b);word-break:break-all;margin-top:3px">${esc(r.content)}</div>
                  </div>
                  <button type="button" class="cfp-btn danger sm" data-cfp-del="${esc(r.id)}" title="Delete record">&times;</button>
                </div>
              `).join('') : '<div class="cfp-sub">No DNS records found in this Cloudflare zone.</div>'
            )}
          </div>
        </div>`;
    }

    function render() {
      const prevListScroll = overlay.querySelector('.cfp-list')?.scrollTop || 0;
      const prevDnsScroll = overlay.querySelector('.cfp-dns-bd')?.scrollTop || 0;
      const scoped = st.accountId > 0 ? st.domains.filter(d => Number(d.account_id) === Number(st.accountId)) : st.domains;
      const cntAll = scoped.length;
      const cntAct = scoped.filter(d => String(d.cf_status || d.status).toLowerCase() === 'active').length;
      const cntPend = scoped.filter(d => String(d.cf_status || d.status).toLowerCase() === 'pending').length;
      const cntInv = scoped.filter(d => {
        const s = String(d.cf_status || d.status).toLowerCase();
        return s.includes('invalid') || s === 'moved' || s === 'deactivated';
      }).length;
      const cntFree = scoped.filter(d => String(d.cf_status || d.status).toLowerCase() === 'active' && !d.server_name).length;

      const list = filteredDomains();
      const allChecked = list.length > 0 && list.every(d => st.selected.has(d.name));
      const accLabel = st.accounts.length === 1
        ? `${st.accounts[0].name} · Cloudflare`
        : `${st.accounts.length} Cloudflare Account(s)`;

      overlay.innerHTML = `
        <div class="cfp-modal">
          <div class="cfp-head">
            <div class="cfp-head-left">
              <div class="cfp-ico">&#9729;</div>
              <div style="min-width:0">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <h3 class="cfp-title">Cloudflare Domains List</h3>
                  ${st.accounts.length > 1 ? `
                    <select id="cfp-acct-sel" class="cfp-sel" style="height:26px;font-size:11.5px">
                      <option value="0"${st.accountId === 0 ? ' selected' : ''}>All CF Accounts (${st.accounts.length})</option>
                      ${st.accounts.map(a => `<option value="${a.id}"${st.accountId === Number(a.id) ? ' selected' : ''}>${esc(a.name)} · Cloudflare</option>`).join('')}
                    </select>
                  ` : `<span class="cfp-tag cf">${esc(accLabel)}</span>`}
                  <span class="cfp-tag muted">${cntAll} zones</span>
                </div>
                <div class="cfp-sub">Pick domains directly into Redirect / Placeholder, copy, or manage Cloudflare DNS records in 1 click</div>
              </div>
            </div>
            <div class="cfp-head-acts">
              <button type="button" class="cfp-btn" id="cfp-check-rep" ${st.checkingRep ? 'disabled' : ''} title="Run live Spamhaus DBL / SURBL / URIBL / SEM reputation scan">${st.checkingRep ? '⏳ Checking…' : '&#8635; Check Reputation'}</button>
              <button type="button" class="cfp-btn" id="cfp-sync" ${st.syncing ? 'disabled' : ''}>${st.syncing ? '⏳ Syncing…' : '&#8635; Sync CF'}</button>
              <button type="button" class="cfp-btn" id="cfp-close">&times; Close</button>
            </div>
          </div>

          <div class="cfp-controls">
            <div class="cfp-row">
              <div class="cfp-pills">
                <button type="button" class="cfp-pill${st.cfst === 'all' ? ' is-on' : ''}" data-cfp-st="all">All <span class="cnt">${cntAll}</span></button>
                <button type="button" class="cfp-pill${st.cfst === 'active' ? ' is-on' : ''}" data-cfp-st="active">Active <span class="cnt">${cntAct}</span></button>
                <button type="button" class="cfp-pill${st.cfst === 'pending' ? ' is-on' : ''}" data-cfp-st="pending">Pending <span class="cnt">${cntPend}</span></button>
                <button type="button" class="cfp-pill${st.cfst === 'invalid' ? ' is-on' : ''}" data-cfp-st="invalid">Invalid NS <span class="cnt">${cntInv}</span></button>
                <button type="button" class="cfp-pill${st.cfst === 'free' ? ' is-on' : ''}" data-cfp-st="free">Free / Redirect-Ready <span class="cnt">${cntFree}</span></button>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <input type="search" id="cfp-search" class="cfp-inp" style="width:210px" value="${esc(st.search)}" placeholder="Search Cloudflare domain…" />
                <select id="cfp-sort" class="cfp-sel" title="Sort domains">
                  <option value="score:desc"${st.sort === 'score:desc' ? ' selected' : ''}>Domain Score (Highest first)</option>
                  <option value="score:asc"${st.sort === 'score:asc' ? ' selected' : ''}>Domain Score (Lowest first)</option>
                  <option value="reputation:desc"${st.sort === 'reputation:desc' ? ' selected' : ''}>Reputation (Best first)</option>
                  <option value="reputation:asc"${st.sort === 'reputation:asc' ? ' selected' : ''}>Reputation (Worst first)</option>
                  <option value="expires:asc"${st.sort === 'expires:asc' ? ' selected' : ''}>Expiration (Soonest first)</option>
                  <option value="expires:desc"${st.sort === 'expires:desc' ? ' selected' : ''}>Expiration (Latest first)</option>
                  <option value="name:asc"${st.sort === 'name:asc' ? ' selected' : ''}>Domain (A → Z)</option>
                  <option value="name:desc"${st.sort === 'name:desc' ? ' selected' : ''}>Domain (Z → A)</option>
                  <option value="newest"${st.sort === 'newest' ? ' selected' : ''}>Newest First</option>
                </select>
              </div>
            </div>

            <div class="cfp-bulk">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <label style="display:inline-flex;align-items:center;gap:5px;font-weight:700;cursor:pointer;margin:0" title="Select or deselect all currently shown domains">
                  <input type="checkbox" id="cfp-chk-all" ${allChecked ? 'checked' : ''} style="accent-color:#2563eb;cursor:pointer" />
                  <span id="cfp-sel-cnt">${st.selected.size} selected</span>
                </label>
                <button type="button" class="cfp-btn sm" id="cfp-top5" title="Select top 5 highest-scored free domains">Top 5 Clean</button>
                <button type="button" class="cfp-btn sm" id="cfp-top10" title="Select top 10 highest-scored free domains">Top 10 Clean</button>
                <button type="button" class="cfp-btn sm" id="cfp-top20" title="Select top 20 highest-scored free domains">Top 20 Clean</button>
                <button type="button" class="cfp-btn sm" id="cfp-clr-sel" style="${st.selected.size ? '' : 'display:none'}">Clear</button>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <button type="button" class="cfp-btn primary sm" id="cfp-use-redir" ${!st.selected.size ? 'disabled' : ''} title="Replace existing domains in the Redirect box with your selected domains">&rarr; Use as Redirect${st.selected.size ? ` (${st.selected.size})` : ''}</button>
                <button type="button" class="cfp-btn sm" id="cfp-use-ph" ${!st.selected.size ? 'disabled' : ''}>&rarr; Placeholder${st.selected.size ? ` (${st.selected.size})` : ''}</button>
                <button type="button" class="cfp-btn ${st.selected.size ? 'emerald ' : ''}sm" id="cfp-copy-sel" ${!st.selected.size ? 'disabled' : ''} title="Copy all selected domains (one per line)">&#128203; Copy Selected${st.selected.size ? ` (${st.selected.size})` : ''}</button>
                <button type="button" class="cfp-btn sm" id="cfp-copy-all" ${!list.length ? 'disabled' : ''} title="Copy all ${list.length} currently shown domains in sorted order">&#128203; Copy All (${list.length})</button>
              </div>
            </div>
          </div>

          <div class="cfp-body">
            <div class="cfp-list">
              ${st.loading ? '<div class="cfp-sub" style="padding:36px;text-align:center">Loading Cloudflare domains…</div>' : (
                list.length ? list.map((d, idx) => {
                  const sel = st.selected.has(d.name);
                  const dnsOn = st.dnsDomain && st.dnsDomain.id === d.id;
                  return `
                    <div class="cfp-item${sel ? ' is-sel' : ''}" data-cfp-row="${idx}" data-cfp-name="${esc(d.name)}" title="Click to toggle · Shift/Ctrl+Shift+Click for range · Click &amp; drag across rows to multi-select">
                      <div class="cfp-item-left">
                        <input type="checkbox" class="cfp-item-cb" data-cfp-cb="${esc(d.name)}" data-cfp-idx="${idx}" ${sel ? 'checked' : ''} tabindex="-1" />
                        <div style="min-width:0">
                          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                            <span class="cfp-dom">${esc(d.name)}</span>
                            ${statusTag(d.cf_status || d.status)}
                            ${scoreTag(d)}
                          </div>
                          <div class="cfp-meta">
                            <span>${d.server_name ? `Server: <strong style="color:var(--text,inherit)">${esc(d.server_name)}</strong>` : 'Redirect-ready (free)'}</span>
                            ${d.expires_at ? `<span>· Expires ${esc(d.expires_at)}</span>` : ''}
                            ${d.spf_status && d.spf_status !== 'none' ? `<span>· SPF: ${esc(d.spf_status)}</span>` : ''}
                          </div>
                        </div>
                      </div>
                      <div class="cfp-item-acts">
                        <button type="button" class="cfp-btn primary sm" data-cfp-redir="${esc(d.name)}" title="Append this domain to Redirect">+ Redirect</button>
                        <button type="button" class="cfp-btn sm" data-cfp-ph="${esc(d.name)}">+ PH</button>
                        <button type="button" class="cfp-btn sm" data-cfp-dns="${d.id}" style="${dnsOn ? 'border-color:#2563eb;color:#2563eb' : ''}">DNS</button>
                        <button type="button" class="cfp-btn sm" data-cfp-copy="${esc(d.name)}" title="Copy domain">&#128203;</button>
                      </div>
                    </div>`;
                }).join('') : '<div class="cfp-sub" style="padding:36px;text-align:center">No Cloudflare domains match your filter.</div>'
              )}
            </div>
            ${renderDnsPane()}
          </div>

          <div class="cfp-foot">
            <span style="color:${st.error ? '#ef4444' : (st.feedback ? '#10b981' : 'inherit')};font-weight:${(st.error || st.feedback) ? '700' : '400'}">
              ${esc(st.error || st.feedback || 'Tip: Shift+Click or Ctrl+Shift+Click for range · Click & drag across rows to multi-select')}
            </span>
            <span>Showing ${list.length} of ${cntAll} Cloudflare domain(s)</span>
          </div>
        </div>`;

      // Restore scroll positions cleanly
      const newListEl = overlay.querySelector('.cfp-list');
      if (newListEl && prevListScroll > 0) newListEl.scrollTop = prevListScroll;
      const newDnsEl = overlay.querySelector('.cfp-dns-bd');
      if (newDnsEl && prevDnsScroll > 0) newDnsEl.scrollTop = prevDnsScroll;

      // Bind modal controls
      overlay.querySelector('#cfp-close')?.addEventListener('click', closeModal);
      overlay.querySelector('#cfp-sync')?.addEventListener('click', syncCloudflare);
      overlay.querySelector('#cfp-check-rep')?.addEventListener('click', checkReputation);
      overlay.querySelector('#cfp-acct-sel')?.addEventListener('change', e => {
        st.accountId = Number(e.target.value) || 0;
        render();
      });
      overlay.querySelectorAll('[data-cfp-st]').forEach(b => {
        b.onclick = () => { st.cfst = b.dataset.cfpSt; render(); };
      });
      overlay.querySelector('#cfp-search')?.addEventListener('input', e => {
        st.search = e.target.value || '';
        render();
        const inp = overlay.querySelector('#cfp-search');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
      });
      overlay.querySelector('#cfp-sort')?.addEventListener('change', e => {
        st.sort = e.target.value;
        render();
      });
      overlay.querySelector('#cfp-chk-all')?.addEventListener('change', e => {
        if (e.target.checked) list.forEach(d => st.selected.add(d.name));
        else list.forEach(d => st.selected.delete(d.name));
        render();
      });
      const orderedSelected = () => {
        const shownOrdered = list.filter(d => st.selected.has(d.name)).map(d => d.name);
        const extras = [...st.selected].filter(n => !shownOrdered.includes(n));
        return [...shownOrdered, ...extras];
      };
      const pickTop = (n) => {
        st.selected.clear();
        const pool = list.filter(d => String(d.cf_status || d.status).toLowerCase() === 'active' && !d.server_name);
        const base = pool.length ? pool : scoped.filter(d => String(d.cf_status || d.status).toLowerCase() === 'active' && !d.server_name)
          .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.reputation_rank ?? 0) - (a.reputation_rank ?? 0) || a.name.localeCompare(b.name));
        base.slice(0, n).forEach(d => st.selected.add(d.name));
        st.feedback = `Selected top ${st.selected.size} highest-scored free Cloudflare domain(s) — click Copy Selected or Use as Redirect`;
        render();
      };
      overlay.querySelector('#cfp-top5')?.addEventListener('click', () => pickTop(5));
      overlay.querySelector('#cfp-top10')?.addEventListener('click', () => pickTop(10));
      overlay.querySelector('#cfp-top20')?.addEventListener('click', () => pickTop(20));
      overlay.querySelector('#cfp-clr-sel')?.addEventListener('click', () => { st.selected.clear(); st.lastClickIdx = -1; render(); });
      overlay.querySelector('#cfp-use-redir')?.addEventListener('click', () => {
        injectTarget(orderedSelected(), 'redirect', { replace: true });
        closeModal();
      });
      overlay.querySelector('#cfp-use-ph')?.addEventListener('click', () => {
        injectTarget(orderedSelected(), 'placeholder', { replace: false });
        closeModal();
      });
      overlay.querySelector('#cfp-copy-sel')?.addEventListener('click', () => {
        const arr = orderedSelected();
        if (!arr.length) return;
        copyText(arr.join('\n'), `Copied ${arr.length} selected domain(s) to clipboard`);
      });
      overlay.querySelector('#cfp-copy-all')?.addEventListener('click', () => {
        const arr = list.map(d => d.name);
        if (!arr.length) return;
        copyText(arr.join('\n'), `Copied all ${arr.length} shown domain(s) to clipboard`);
      });

      // Live DOM selection sync (60fps smooth for Shift+Click, Ctrl+Shift+Click, Ctrl+Click, and mouse drag-sweep!)
      const rowNodes = Array.from(overlay.querySelectorAll('.cfp-item[data-cfp-row]'));
      const syncSelectionDom = () => {
        const n = st.selected.size;
        for (let i = 0; i < rowNodes.length; i++) {
          const r = rowNodes[i];
          const isSel = st.selected.has(r.dataset.cfpName);
          r.classList.toggle('is-sel', isSel);
          const cb = r.querySelector('.cfp-item-cb');
          if (cb) cb.checked = isSel;
        }
        const chkAll = overlay.querySelector('#cfp-chk-all');
        if (chkAll) chkAll.checked = list.length > 0 && list.every(d => st.selected.has(d.name));
        const cntEl = overlay.querySelector('#cfp-sel-cnt');
        if (cntEl) cntEl.textContent = `${n} selected`;
        const clrBtn = overlay.querySelector('#cfp-clr-sel');
        if (clrBtn) clrBtn.style.display = n ? '' : 'none';
        const redirBtn = overlay.querySelector('#cfp-use-redir');
        if (redirBtn) {
          redirBtn.disabled = !n;
          redirBtn.innerHTML = `&rarr; Use as Redirect${n ? ` (${n})` : ''}`;
        }
        const phBtn = overlay.querySelector('#cfp-use-ph');
        if (phBtn) {
          phBtn.disabled = !n;
          phBtn.innerHTML = `&rarr; Placeholder${n ? ` (${n})` : ''}`;
        }
        const copyBtn = overlay.querySelector('#cfp-copy-sel');
        if (copyBtn) {
          copyBtn.disabled = !n;
          copyBtn.classList.toggle('emerald', n > 0);
          copyBtn.innerHTML = `&#128203; Copy Selected${n ? ` (${n})` : ''}`;
        }
      };

      const applyRangeFromBase = (baseSet, lo, hi, wantSel) => {
        st.selected = new Set(baseSet);
        const a = Math.max(0, Math.min(lo, hi));
        const b = Math.min(list.length - 1, Math.max(lo, hi));
        for (let i = a; i <= b; i++) {
          if (wantSel) st.selected.add(list[i].name);
          else st.selected.delete(list[i].name);
        }
        syncSelectionDom();
      };

      let dragState = null;
      const finishDrag = () => {
        if (!dragState) return;
        st.lastClickIdx = dragState.curIdx;
        dragState = null;
        const lEl = overlay.querySelector('.cfp-list');
        if (lEl) lEl.classList.remove('is-dragging');
      };
      if (typeof _activeModalCleanup === 'function') {
        try { _activeModalCleanup(); } catch (_) {}
      }
      const _onWinKeyDown = (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 'a') {
          const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
          if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
          ev.preventDefault();
          list.forEach(d => st.selected.add(d.name));
          syncSelectionDom();
        }
      };
      window.addEventListener('mouseup', finishDrag);
      document.addEventListener('keydown', _onWinKeyDown);
      _activeModalCleanup = () => {
        window.removeEventListener('mouseup', finishDrag);
        document.removeEventListener('keydown', _onWinKeyDown);
      };

      rowNodes.forEach(rowEl => {
        rowEl.addEventListener('mousedown', (ev) => {
          if (ev.button !== 0) return;
          if (ev.target && ev.target.closest && ev.target.closest('.cfp-item-acts')) return;
          ev.preventDefault(); // Prevent text highlighting and native checkbox double-toggle
          const idx = Number(rowEl.dataset.cfpRow);
          const nm = rowEl.dataset.cfpName;
          const prevSel = new Set(st.selected);
          const useRange = Boolean(ev.shiftKey) && st.lastClickIdx >= 0 && st.lastClickIdx < list.length;
          const anchorIdx = useRange ? st.lastClickIdx : idx;
          const wantSel = !prevSel.has(nm);
          dragState = { anchorIdx, curIdx: idx, wantSel, prevSel };
          const lEl = overlay.querySelector('.cfp-list');
          if (lEl) lEl.classList.add('is-dragging');
          applyRangeFromBase(prevSel, anchorIdx, idx, wantSel);
        });
        rowEl.addEventListener('mouseenter', (ev) => {
          if (!dragState || !(ev.buttons & 1)) return;
          const idx = Number(rowEl.dataset.cfpRow);
          if (idx === dragState.curIdx) return;
          dragState.curIdx = idx;
          applyRangeFromBase(dragState.prevSel, dragState.anchorIdx, idx, dragState.wantSel);
        });
      });
      overlay.querySelectorAll('[data-cfp-cb]').forEach(cb => {
        cb.addEventListener('click', (ev) => { ev.preventDefault(); });
      });
      overlay.querySelectorAll('[data-cfp-redir]').forEach(b => {
        b.onclick = () => injectTarget([b.dataset.cfpRedir], 'redirect', { replace: false });
      });
      overlay.querySelectorAll('[data-cfp-ph]').forEach(b => {
        b.onclick = () => injectTarget([b.dataset.cfpPh], 'placeholder', { replace: false });
      });
      overlay.querySelectorAll('[data-cfp-copy]').forEach(b => {
        b.onclick = () => copyText(b.dataset.cfpCopy, `Copied ${b.dataset.cfpCopy}`);
      });
      overlay.querySelectorAll('[data-cfp-dns]').forEach(b => {
        b.onclick = () => {
          const domObj = st.domains.find(x => String(x.id) === String(b.dataset.cfpDns));
          if (domObj) openDns(domObj);
        };
      });

      // DNS panel controls
      overlay.querySelector('#cfp-dns-close')?.addEventListener('click', () => {
        st.dnsDomain = null;
        render();
      });
      overlay.querySelector('#cfp-pt-go')?.addEventListener('click', () => {
        const ip = overlay.querySelector('#cfp-pt-srv')?.value || '';
        const prox = Boolean(overlay.querySelector('#cfp-pt-proxy')?.checked);
        pointDomainA(ip, prox);
      });
      overlay.querySelector('#cfp-add-go')?.addEventListener('click', () => {
        const t = overlay.querySelector('#cfp-add-type')?.value || 'A';
        const nm = overlay.querySelector('#cfp-add-name')?.value || '@';
        const val = overlay.querySelector('#cfp-add-val')?.value || '';
        const prox = Boolean(overlay.querySelector('#cfp-add-proxy')?.checked);
        addDnsRec(t, nm, val, prox);
      });
      overlay.querySelectorAll('[data-cfp-del]').forEach(b => {
        b.onclick = () => {
          if (confirm('Delete this DNS record from Cloudflare?')) delDnsRec(b.dataset.cfpDel);
        };
      });
    }

    render();
    loadDomains();
  };
})();
