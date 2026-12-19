/* PMTA Pulse Test — View Header, View Body & View Full Source Inspection Modal
 * Calls GET /api/tests/items/<itemId>/inspect-raw (with exact original IMAP RFC822 MIME source)
 * Exposes window.openPulseEmailInspect(itemId, mode)  // mode: 'header' | 'body' | 'source'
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

  function sanitizeHtml(html, allowImages) {
    if (!html) return '';
    let clean = String(html)
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
      .replace(/<object\b[^<]*(?:(?!<\/object>)<[^<]*)*<\/object>/gi, '')
      .replace(/<embed\b[^>]*>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    if (!allowImages) {
      clean = clean.replace(/(<img\b[^>]*?\s)src\s*=\s*(["'])(https?:\/\/[^"']+)\2/gi, '$1data-blocked-src="$3" alt="[External image blocked]"');
      clean = clean.replace(/url\(\s*(['"]?)(https?:\/\/[^)'"]+)\1\s*\)/gi, 'none');
    }
    return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{margin:12px 14px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:13.5px;line-height:1.5;color:#0f172a;background:#fff;word-wrap:break-word;}img{max-width:100%;height:auto;}table{max-width:100%;}</style></head><body>${clean}</body></html>`;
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
    if (document.getElementById('pulse-einsp-css')) return;
    const s = document.createElement('style');
    s.id = 'pulse-einsp-css';
    s.textContent = `
      .pe-overlay { position: fixed; inset: 0; z-index: 9800; background: rgba(2,6,23,0.72); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 14px; box-sizing: border-box; }
      .pe-modal { width: min(1160px, 94vw); height: min(840px, 89vh); background: var(--bg-card, #111827); color: var(--text, #f1f5f9); border: 1px solid var(--border, #334155); border-radius: 14px; box-shadow: 0 24px 64px rgba(0,0,0,0.55); display: flex; flex-direction: column; overflow: hidden; }
      .pe-top { padding: 10px 14px; border-bottom: 1px solid var(--border, #334155); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; background: rgba(59,130,246,0.06); }
      .pe-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
      .pe-tab { padding: 5px 11px; border-radius: 7px; border: 1px solid var(--border, #334155); background: transparent; color: inherit; cursor: pointer; font-size: 12px; font-weight: 700; }
      .pe-tab.active { background: var(--primary, #3b82f6); color: #fff; border-color: var(--primary, #3b82f6); }
      .pe-meta { padding: 10px 14px; border-bottom: 1px solid var(--border, #334155); font-size: 12px; }
      .pe-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
      .pe-pre { flex: 1; margin: 0; padding: 12px 14px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.48; white-space: pre-wrap; word-break: break-word; background: var(--bg-input, #0b1120); color: inherit; }
      .pe-pre.nowrap { white-space: pre; word-break: normal; }
      .pe-iframe { width: 100%; flex: 1; border: none; background: #fff; }
      .pe-att { padding: 8px 14px; border-top: 1px solid var(--border, #334155); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; }
      .pe-att a { display: inline-flex; align-items: center; gap: 4px; padding: 4px 9px; border-radius: 7px; border: 1px solid var(--border, #334155); color: inherit; text-decoration: none; }
      .pe-att a:hover { border-color: var(--primary, #3b82f6); color: var(--primary, #3b82f6); }
      .pe-warn { margin: 8px 14px 0; padding: 8px 11px; border-radius: 8px; border: 1px solid rgba(245,158,11,0.45); background: rgba(245,158,11,0.12); color: #fbbf24; font-size: 12px; }
      .pe-err { margin: 14px; padding: 12px; border-radius: 8px; border: 1px solid rgba(239,68,68,0.45); background: rgba(239,68,68,0.12); color: #f87171; font-size: 12.5px; }
      .pe-empty { padding: 36px 20px; text-align: center; opacity: .75; font-size: 13px; }
    `;
    document.head.appendChild(s);
  }

  // Short-lived client cache keyed strictly by itemId so switching buttons is instant
  const itemCache = new Map();

  function openPulseEmailInspect(itemId, initialMode) {
    injectCss();
    document.getElementById('pulse-einsp-overlay')?.remove();

    const st = {
      itemId: Number(itemId),
      mode: initialMode || 'header', // 'header' | 'body' | 'source'
      bodySub: 'html',
      allowImages: true,
      wrapSource: true,
      loading: !itemCache.has(Number(itemId)),
      error: '',
      data: itemCache.get(Number(itemId)) || null,
    };

    const overlay = document.createElement('div');
    overlay.id = 'pulse-einsp-overlay';
    overlay.className = 'pe-overlay';
    document.body.appendChild(overlay);

    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    function render() {
      const d = st.data || {};
      const meta = d.meta || {};
      const sig = d.signals || {};
      const atts = Array.isArray(d.attachments) ? d.attachments : [];
      const hasHtml = Boolean(d.html_body);
      const hasText = Boolean(d.text_body);
      if (st.bodySub === 'html' && !hasHtml && hasText) st.bodySub = 'text';

      let mainHtml = '';
      if (st.loading) {
        mainHtml = `<div class="pe-empty">⏳ Connecting to IMAP seed mailbox and fetching original RFC822 source for Test Item #${st.itemId}…</div>`;
      } else if (st.error) {
        mainHtml = `<div class="pe-err"><strong>Inspection Error:</strong> ${esc(st.error)}</div>`;
      } else if (st.mode === 'header') {
        mainHtml = `<pre class="pe-pre">${esc(d.raw_headers || '(No raw headers captured)')}</pre>`;
      } else if (st.mode === 'source') {
        if (d.raw_source) {
          mainHtml = `<pre class="pe-pre ${st.wrapSource ? '' : 'nowrap'}">${esc(d.raw_source)}</pre>`;
        } else {
          mainHtml = `<div class="pe-empty">Original raw RFC822 source is no longer available on the IMAP server (may have been deleted or purged). Captured raw headers remain available in <strong>View Header</strong>.</div>`;
        }
      } else {
        if (!hasHtml && !hasText) {
          mainHtml = `<div class="pe-empty">${d.source_available === false ? 'Message body unavailable on IMAP server (deleted or moved).' : '(Empty message body)'}</div>`;
        } else if (st.bodySub === 'html' && hasHtml) {
          mainHtml = `<iframe class="pe-iframe" sandbox="" referrerpolicy="no-referrer" id="pe-iframe"></iframe>`;
        } else {
          mainHtml = `<pre class="pe-pre">${esc(d.text_body || '(No plain-text MIME part)')}</pre>`;
        }
      }

      overlay.innerHTML = `
        <div class="pe-modal">
          <div class="pe-top">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="pe-tabs">
                <button type="button" class="pe-tab ${st.mode === 'header' ? 'active' : ''}" data-pe-tab="header">📋 View Header</button>
                <button type="button" class="pe-tab ${st.mode === 'body' ? 'active' : ''}" data-pe-tab="body">📄 View Body</button>
                <button type="button" class="pe-tab ${st.mode === 'source' ? 'active' : ''}" data-pe-tab="source">🧬 View Full Source</button>
              </div>
              <span class="badge badge-gray mono">#${st.itemId}${d.test_uid ? ` · ${esc(d.test_uid)}` : ''}</span>
              ${meta.size ? `<span class="badge badge-gray">${fmtSize(meta.size)}</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${!st.loading && !st.error && st.mode === 'body' ? `
                ${hasHtml ? `<button type="button" class="btn btn-ghost btn-sm" id="pe-b-html" style="${st.bodySub === 'html' ? 'border-color:var(--primary,#3b82f6);font-weight:700' : ''}">HTML</button>` : ''}
                ${hasText ? `<button type="button" class="btn btn-ghost btn-sm" id="pe-b-text" style="${st.bodySub === 'text' ? 'border-color:var(--primary,#3b82f6);font-weight:700' : ''}">Plain Text</button>` : ''}
                ${st.bodySub === 'html' && hasHtml ? `<button type="button" class="btn btn-ghost btn-sm" id="pe-b-img">${st.allowImages ? '🔒 Block Images' : '🖼️ Show Images'}</button>` : ''}
              ` : ''}
              ${!st.loading && !st.error && st.mode === 'source' && d.raw_source ? `
                <button type="button" class="btn btn-ghost btn-sm" id="pe-wrap">${st.wrapSource ? 'No Wrap' : 'Wrap Lines'}</button>
              ` : ''}
              ${!st.loading && !st.error ? `
                <button type="button" class="btn btn-ghost btn-sm" id="pe-copy">📋 Copy</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pe-dl">⬇ Download</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pe-reload" title="Re-fetch fresh from IMAP">↻</button>
              ` : ''}
              <button type="button" class="btn btn-ghost btn-sm" id="pe-close">✕ Close</button>
            </div>
          </div>

          ${!st.loading && !st.error ? `
            <div class="pe-meta">
              <div style="font-weight:800;font-size:14px;margin-bottom:4px;">${esc(meta.subject || '(No Subject)')}</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px;opacity:.88;">
                ${meta.from ? `<span><b>From:</b> ${esc(meta.from)}</span>` : ''}
                ${meta.to ? `<span><b>To:</b> ${esc(meta.to)}</span>` : (d.destination_email ? `<span><b>To:</b> ${esc(d.destination_email)}</span>` : '')}
                ${meta.date ? `<span><b>Date:</b> ${esc(meta.date)}</span>` : ''}
                ${d.folder ? `<span><b>Folder:</b> <span class="mono">${esc(d.folder)}</span></span>` : ''}
                ${d.routing_label ? `<span class="badge badge-blue">${esc(d.routing_label)}</span>` : ''}
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;">
                ${sig.spf ? `<span class="badge ${sig.spf === 'pass' ? 'badge-green' : (sig.spf === 'fail' ? 'badge-red' : 'badge-amber')}">SPF:${esc(sig.spf)}</span>` : ''}
                ${sig.dkim ? `<span class="badge ${sig.dkim === 'pass' ? 'badge-green' : (sig.dkim === 'fail' ? 'badge-red' : 'badge-amber')}">DKIM:${esc(sig.dkim)}</span>` : ''}
                ${sig.dmarc ? `<span class="badge ${sig.dmarc === 'pass' ? 'badge-green' : (sig.dmarc === 'fail' ? 'badge-red' : 'badge-amber')}">DMARC:${esc(sig.dmarc)}</span>` : ''}
              </div>
            </div>
          ` : ''}

          ${d.warning ? `<div class="pe-warn">⚠ ${esc(d.warning)}</div>` : ''}

          <div class="pe-body">${mainHtml}</div>

          ${!st.loading && !st.error && atts.length && d.source_available ? `
            <div class="pe-att">
              <strong>📎 Attachments (${atts.length}):</strong>
              ${atts.map(a => `
                <a href="/api/tests/items/${st.itemId}/attachment/${a.part_index}" download="${escAttr(a.filename)}">
                  ⬇ ${esc(a.filename)} <span style="opacity:.65">(${fmtSize(a.size)})</span>
                </a>
              `).join('')}
            </div>
          ` : ''}
        </div>
      `;

      const ifr = overlay.querySelector('#pe-iframe');
      if (ifr && d.html_body) {
        ifr.setAttribute('srcdoc', sanitizeHtml(d.html_body, st.allowImages));
      }

      overlay.querySelector('#pe-close')?.addEventListener('click', close);
      overlay.querySelectorAll('[data-pe-tab]').forEach(b => b.addEventListener('click', () => {
        st.mode = b.dataset.peTab;
        render();
      }));
      overlay.querySelector('#pe-b-html')?.addEventListener('click', () => { st.bodySub = 'html'; render(); });
      overlay.querySelector('#pe-b-text')?.addEventListener('click', () => { st.bodySub = 'text'; render(); });
      overlay.querySelector('#pe-b-img')?.addEventListener('click', () => { st.allowImages = !st.allowImages; render(); });
      overlay.querySelector('#pe-wrap')?.addEventListener('click', () => { st.wrapSource = !st.wrapSource; render(); });
      overlay.querySelector('#pe-reload')?.addEventListener('click', () => {
        itemCache.delete(st.itemId);
        fetchNow();
      });

      overlay.querySelector('#pe-copy')?.addEventListener('click', (e) => {
        const txt = st.mode === 'header'
          ? (d.raw_headers || '')
          : st.mode === 'source'
            ? (d.raw_source || '')
            : (st.bodySub === 'html' ? (d.html_body || d.text_body || '') : (d.text_body || d.html_body || ''));
        copyStr(txt, e.currentTarget);
      });

      overlay.querySelector('#pe-dl')?.addEventListener('click', () => {
        if (st.mode === 'source' && d.source_available) {
          window.location.href = `/api/tests/items/${st.itemId}/raw-eml`;
          return;
        }
        const safeSubj = String(meta.subject || `item-${st.itemId}`).replace(/[^a-z0-9._-]+/gi, '_').slice(0, 48);
        if (st.mode === 'header') dlBlob(d.raw_headers || '', `${safeSubj}.headers.txt`, 'text/plain;charset=utf-8');
        else if (st.mode === 'source') dlBlob(d.raw_source || '', `${safeSubj}.eml`, 'message/rfc822');
        else if (st.bodySub === 'html' && d.html_body) dlBlob(d.html_body, `${safeSubj}.html`, 'text/html;charset=utf-8');
        else dlBlob(d.text_body || d.html_body || '', `${safeSubj}.txt`, 'text/plain;charset=utf-8');
      });
    }

    async function fetchNow() {
      st.loading = true;
      st.error = '';
      render();
      try {
        const res = await API.get(`/api/tests/items/${st.itemId}/inspect-raw`);
        st.data = res;
        itemCache.set(st.itemId, res);
        st.loading = false;
        render();
      } catch (err) {
        st.error = err.message || String(err);
        st.loading = false;
        render();
      }
    }

    render();
    if (st.loading) fetchNow();
  }

  window.openPulseEmailInspect = openPulseEmailInspect;
})();
