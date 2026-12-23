/* PMTA Pulse Body Studio Tools — 100% parity with Main App Send Page Body Studio
 * Features:
 *   1. Tracking Test Template loader (auto-adapted to Link Type & [redirect])
 *   2. Live Body Preview modal (Desktop / Mobile toggle + live [redirect] image preview)
 *   3. HTML Source Viewer / Editor modal (Copy + Apply Edits)
 *   4. Generated Tracking Links modal (Main App /production/generated-links parity)
 *   5. Convert HTML Creative to Image modal (App Server + Cloud Storage R2/S3/GCS/Azure/DO + New Bucket + Undo)
 */
(function () {
  "use strict";

  const ATTR_LINK_TYPES = new Set(["attr_based", "attr_hex"]);
  const ENCODED_PATH_TYPES = new Set([
    "encrypted_routing",
    "hex_routing",
    "hex_upper_routing",
    "base32_routing",
    "base36_routing",
    "segmented_slug",
    "compact_routing",
  ]);

  let _h2iLastBackupHtml = "";
  let _overlayEl = null;

  function _esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function _toast(msg, type = "ok") {
    if (typeof window.toast === "function") return window.toast(msg, type);
    console.log("[BodyStudio]", type, msg);
  }

  function _copy(text, label = "Copied!") {
    if (typeof window.copyTextToClipboard === "function") {
      return window.copyTextToClipboard(text, label);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text || "")).then(() => _toast(label)).catch(() => {});
    }
  }

  function ensureOverlay() {
    if (_overlayEl && document.body.contains(_overlayEl)) return _overlayEl;
    if (!document.getElementById("pt-bs-style")) {
      const st = document.createElement("style");
      st.id = "pt-bs-style";
      st.textContent = `
        #pt-bs-modal-overlay {
          position: fixed; inset: 0; z-index: 9500;
          background: rgba(15, 23, 42, 0.72);
          backdrop-filter: blur(3px);
          display: flex; align-items: center; justify-content: center;
          padding: 18px;
        }
        #pt-bs-modal-overlay.hidden { display: none !important; }
        .pt-bs-dialog {
          width: 100%; max-width: 980px; max-height: 90vh;
          background: var(--bg-card, #111827);
          color: var(--text, #f1f5f9);
          border: 1px solid var(--border, #334155);
          border-radius: 14px;
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
          display: flex; flex-direction: column; overflow: hidden;
        }
        .pt-bs-dialog.narrow { max-width: 780px; }
        .pt-bs-hd {
          display: flex; align-items: center; justify-content: space-between; gap: 12px;
          padding: 14px 18px; border-bottom: 1px solid var(--border, #334155);
          background: var(--bg-subtle, rgba(255,255,255,0.03));
          flex-wrap: wrap;
        }
        .pt-bs-hd h3 { margin: 0; font-size: 15.5px; font-weight: 700; }
        .pt-bs-sub { margin: 3px 0 0; font-size: 12px; color: var(--text-muted, #94a3b8); }
        .pt-bs-body {
          padding: 16px 18px; overflow-y: auto; flex: 1; min-height: 0;
        }
        .pt-bs-preview-stage {
          display: flex; justify-content: center;
          background: #e2e8f0; border: 1px solid var(--border, #334155);
          border-radius: 10px; padding: 14px; min-height: 520px;
        }
        .pt-bs-preview-frame {
          width: 100%; min-height: 500px; height: 64vh;
          border: 0; border-radius: 8px; background: #fff;
          box-shadow: 0 6px 24px rgba(15, 23, 42, 0.16);
          transition: width 0.18s ease;
        }
        .pt-bs-preview-frame.mobile { width: 390px; max-width: 100%; }
        .pt-bs-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 12px; }
        .pt-bs-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 12px; }
        .pt-bs-grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
        .pt-bs-grid-storage { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1.25fr) minmax(0, 0.9fr); gap: 10px; align-items: end; }
        .pt-h2i-crop-panel { margin-top: 12px; border: 1px solid var(--border, #334155); border-radius: 10px; background: var(--bg-subtle, rgba(255,255,255,0.03)); padding: 12px; }
        .pt-h2i-crop-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
        .pt-h2i-crop-badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: rgba(59,130,246,0.14); color: var(--primary, #3b82f6); border: 1px solid rgba(59,130,246,0.32); }
        .pt-h2i-crop-stage-outer { max-height: 460px; overflow: auto; border: 1px solid var(--border, #334155); border-radius: 8px; padding: 12px; text-align: center; background: repeating-conic-gradient(#cbd5e1 0% 25%, #f8fafc 0% 50%) 50% / 16px 16px; }
        .pt-h2i-crop-wrap { position: relative; display: inline-block; line-height: 0; user-select: none; -webkit-user-select: none; touch-action: none; cursor: crosshair; max-width: 100%; box-shadow: 0 4px 18px rgba(15,23,42,0.22); }
        .pt-h2i-crop-wrap img { display: block; max-width: 100%; height: auto; pointer-events: none; user-select: none; -webkit-user-drag: none; }
        .pt-h2i-crop-mask { position: absolute; background: rgba(15,23,42,0.58); pointer-events: none; }
        .pt-h2i-crop-box { position: absolute; border: 2px solid #2563eb; box-shadow: 0 0 0 1px rgba(255,255,255,0.85) inset; cursor: move; }
        .pt-h2i-crop-grid-v1, .pt-h2i-crop-grid-v2, .pt-h2i-crop-grid-h1, .pt-h2i-crop-grid-h2 { position: absolute; background: rgba(255,255,255,0.42); pointer-events: none; }
        .pt-h2i-crop-grid-v1 { top: 0; bottom: 0; left: 33.333%; width: 1px; }
        .pt-h2i-crop-grid-v2 { top: 0; bottom: 0; left: 66.666%; width: 1px; }
        .pt-h2i-crop-grid-h1 { left: 0; right: 0; top: 33.333%; height: 1px; }
        .pt-h2i-crop-grid-h2 { left: 0; right: 0; top: 66.666%; height: 1px; }
        .pt-h2i-crop-h { position: absolute; width: 13px; height: 13px; border-radius: 50%; background: #2563eb; border: 2px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.4); transform: translate(-50%, -50%); }
        .pt-h2i-crop-h[data-handle="nw"] { left: 0; top: 0; cursor: nwse-resize; }
        .pt-h2i-crop-h[data-handle="n"]  { left: 50%; top: 0; cursor: ns-resize; }
        .pt-h2i-crop-h[data-handle="ne"] { left: 100%; top: 0; cursor: nesw-resize; }
        .pt-h2i-crop-h[data-handle="e"]  { left: 100%; top: 50%; cursor: ew-resize; }
        .pt-h2i-crop-h[data-handle="se"] { left: 100%; top: 100%; cursor: nwse-resize; }
        .pt-h2i-crop-h[data-handle="s"]  { left: 50%; top: 100%; cursor: ns-resize; }
        .pt-h2i-crop-h[data-handle="sw"] { left: 0; top: 100%; cursor: nesw-resize; }
        .pt-h2i-crop-h[data-handle="w"]  { left: 0; top: 50%; cursor: ew-resize; }
        .pt-h2i-crop-coords { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; font-size: 12px; }
        .pt-h2i-crop-coords label { display: inline-flex; align-items: center; gap: 4px; margin: 0; font-weight: 600; }
        .pt-h2i-crop-coords input { width: 74px !important; padding: 4px 6px !important; font-size: 12px; }
        .pt-bs-radio-card {
          display: flex; align-items: flex-start; gap: 9px; padding: 10px 12px;
          border: 1px solid var(--border, #334155); border-radius: 10px;
          background: var(--bg-subtle, rgba(255,255,255,0.03)); cursor: pointer;
        }
        .pt-bs-radio-card:has(input:checked) {
          border-color: var(--primary, #3b82f6);
          background: rgba(59, 130, 246, 0.08);
        }
        .pt-bs-msg {
          padding: 8px 11px; border-radius: 8px; font-size: 12.5px;
          border: 1px solid var(--border, #334155); background: var(--bg-subtle, rgba(255,255,255,0.04));
        }
        .pt-bs-msg.ok { border-color: rgba(34,197,94,0.45); background: rgba(34,197,94,0.1); color: var(--success, #16a34a); }
        .pt-bs-msg.err { border-color: rgba(239,68,68,0.45); background: rgba(239,68,68,0.1); color: var(--danger, #ef4444); }
        .pt-bs-links-tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
        .pt-bs-links-tbl th, .pt-bs-links-tbl td {
          padding: 8px 9px; border-bottom: 1px solid var(--border, #334155); text-align: left; vertical-align: top;
        }
        .pt-bs-links-tbl th { font-size: 11px; text-transform: uppercase; color: var(--text-muted, #94a3b8); }
        .pt-bs-url-cell { word-break: break-all; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
        @media (max-width: 780px) {
          .pt-bs-grid-2, .pt-bs-grid-3, .pt-bs-grid-4, .pt-bs-grid-storage { grid-template-columns: 1fr; }
        }
      `;
      document.head.appendChild(st);
    }

    const ov = document.createElement("div");
    ov.id = "pt-bs-modal-overlay";
    ov.className = "hidden";
    ov.addEventListener("click", (e) => {
      if (e.target === ov) closeModal();
    });
    document.body.appendChild(ov);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && _overlayEl && !_overlayEl.classList.contains("hidden")) {
        closeModal();
      }
    });
    _overlayEl = ov;
    return ov;
  }

  function openModal(innerHtml, { narrow = false } = {}) {
    const ov = ensureOverlay();
    ov.innerHTML = `<div class="pt-bs-dialog${narrow ? " narrow" : ""}">${innerHtml}</div>`;
    ov.classList.remove("hidden");
  }

  function closeModal() {
    if (_overlayEl) {
      _overlayEl.classList.add("hidden");
      _overlayEl.innerHTML = "";
    }
  }

  function rewritePreviewImageUrls(html) {
    let out = String(html || "");
    // Render server-hosted [redirect]/<stored_name>, [an_4].[domain]/<stored_name>, and /uploads/images/<stored_name> live in preview
    out = out.replace(
      /(src\s*=\s*["'])(?:https?:\/\/(?:\[redirect\]|\[static_domain\]|\[placeholder1\]|\[domain\]|\[an_\d+\]\.\[domain\]|[^"'/]+)\/(?:uploads\/images\/)?|\/uploads\/images\/)([A-Za-z0-9._-]+\.(?:png|jpe?g|gif|webp|bmp|svg))(?:\?[^"']*)?(["'])/gi,
      (full, pre, fname, post) => {
        if (/^https?:\/\/(?!\[|aurasmartmail\.site|95\.217\.224\.188)/i.test(full.slice(pre.length)) && !full.includes("/uploads/images/")) {
          return full;
        }
        return `${pre}/api/body/image-preview/${encodeURIComponent(fname)}${post}`;
      }
    );
    return out;
  }

  function applyTrackingLinkType(html, linkType, hasRedirectDomains) {
    let out = String(html || "");
    const lt = String(linkType || "routing").toLowerCase();
    const host = hasRedirectDomains ? "https://[redirect]" : "http://[domain]";
    if (ATTR_LINK_TYPES.has(lt)) {
      return out
        .replaceAll("http://[an_4].[domain]/[url]", `${host}/?c=[url]`)
        .replaceAll("http://[an_4].[domain]/[open]", `${host}/?o=[open]`)
        .replaceAll("http://[an_4].[domain]/[unsub]", `${host}/?u=[unsub]`);
    }
    if (ENCODED_PATH_TYPES.has(lt) || hasRedirectDomains) {
      return out
        .replaceAll("http://[an_4].[domain]/[url]", `${host}/[url]`)
        .replaceAll("http://[an_4].[domain]/[open]", `${host}/[open]`)
        .replaceAll("http://[an_4].[domain]/[unsub]", `${host}/[unsub]`);
    }
    return out;
  }

  // 1. Load Tracking Test Template
  async function loadTrackingTemplate(ctx) {
    const bodyEl = ctx.getBodyEl();
    if (!bodyEl) return;
    const cur = (bodyEl.value || "").trim();
    const isDefault = cur === '<a href="https://cloudflare.com"> [hl_50] </a>';
    if (cur && !isDefault && !confirm("Replace current Test Body with the Tracking Test Template?")) {
      return;
    }
    try {
      const res = await window.API.get("/api/body/tracking-template");
      if (!res || !res.html) throw new Error("Empty template response");
      const adapted = applyTrackingLinkType(res.html, ctx.getLinkType(), ctx.getRedirectDomains().length > 0);
      ctx.setBody(adapted, { ensureHtml: true, saveUndo: true });
      _toast("Loaded Tracking Test Template (click / open / unsub)");
    } catch (err) {
      _toast(err.message || "Failed to load tracking template", "err");
    }
  }

  // 2. Preview Body in Browser Modal
  function openBodyPreview(ctx) {
    const html = (ctx.getBodyEl()?.value || "").trim();
    if (!html) return _toast("Test Body is empty — load a creative or paste HTML first", "err");
    const meta = ctx.getMetaLabel ? ctx.getMetaLabel() : "";
    openModal(`
      <div class="pt-bs-hd">
        <div>
          <h3>&#128187; Body Preview</h3>
          ${meta ? `<p class="pt-bs-sub">${_esc(meta)}</p>` : ""}
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <div class="seg-group">
            <button type="button" class="btn btn-primary btn-sm" id="pt-bs-vp-desk">Desktop</button>
            <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-vp-mob">Mobile (390px)</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-prev-tab" title="Open preview in new browser tab">&#8599; New Tab</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-close">Close</button>
        </div>
      </div>
      <div class="pt-bs-body">
        <div class="pt-bs-preview-stage">
          <iframe id="pt-bs-preview-frame" class="pt-bs-preview-frame" sandbox="allow-same-origin" title="Email Body Preview"></iframe>
        </div>
      </div>
    `);
    const renderHtml = rewritePreviewImageUrls(html);
    const frame = document.getElementById("pt-bs-preview-frame");
    if (frame) frame.srcdoc = renderHtml;

    const deskBtn = document.getElementById("pt-bs-vp-desk");
    const mobBtn = document.getElementById("pt-bs-vp-mob");
    deskBtn?.addEventListener("click", () => {
      frame?.classList.remove("mobile");
      deskBtn.className = "btn btn-primary btn-sm";
      if (mobBtn) mobBtn.className = "btn btn-ghost btn-sm";
    });
    mobBtn?.addEventListener("click", () => {
      frame?.classList.add("mobile");
      mobBtn.className = "btn btn-primary btn-sm";
      if (deskBtn) deskBtn.className = "btn btn-ghost btn-sm";
    });
    document.getElementById("pt-bs-prev-tab")?.addEventListener("click", () => {
      const w = window.open("about:blank", "_blank");
      if (w && w.document) {
        w.document.open();
        w.document.write(renderHtml);
        w.document.close();
      }
    });
    document.getElementById("pt-bs-close")?.addEventListener("click", closeModal);
  }

  // 3. View / Edit HTML Source Modal
  function openBodySource(ctx) {
    const html = ctx.getBodyEl()?.value || "";
    const lines = html ? html.split("\n").length : 0;
    openModal(`
      <div class="pt-bs-hd">
        <div>
          <h3>&#128196; HTML Source</h3>
          <p class="pt-bs-sub">${html.length.toLocaleString()} chars · ${lines.toLocaleString()} lines</p>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-src-copy">Copy HTML</button>
          <button type="button" class="btn btn-primary btn-sm" id="pt-bs-src-apply">&#10003; Apply Edits</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-close">Close</button>
        </div>
      </div>
      <div class="pt-bs-body">
        <textarea id="pt-bs-src-ta" class="mono" spellcheck="false" style="width:100%;height:62vh;min-height:360px;line-height:1.48;font-size:12.5px;">${_esc(html)}</textarea>
      </div>
    `);
    document.getElementById("pt-bs-src-copy")?.addEventListener("click", () => {
      _copy(document.getElementById("pt-bs-src-ta")?.value || "", "Copied HTML source");
    });
    document.getElementById("pt-bs-src-apply")?.addEventListener("click", () => {
      const val = document.getElementById("pt-bs-src-ta")?.value || "";
      ctx.setBody(val, { ensureHtml: false, saveUndo: true });
      _toast("Updated Test Body from HTML Source");
      closeModal();
    });
    document.getElementById("pt-bs-close")?.addEventListener("click", closeModal);
  }

  // 4. Generate Tracking Links Modal (100% Main App parity)
  async function openGeneratedLinks(ctx) {
    const rdoms = ctx.getRedirectDomains();
    const domain = rdoms[0] || "[domain]";
    const linkType = ctx.getLinkType();
    const offer = ctx.getSelectedOffer();
    const assets = ctx.getOfferAssets ? ctx.getOfferAssets() : {};
    const stor = ctx.getSelectedStorageFile ? ctx.getSelectedStorageFile() : null;

    openModal(`
      <div class="pt-bs-hd">
        <div>
          <h3>&#128279; Generated Tracking Links</h3>
          <p class="pt-bs-sub">Building tracking links for <code>${_esc(domain)}</code> · Link Type: <code>${_esc(linkType)}</code></p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-close">Close</button>
      </div>
      <div class="pt-bs-body" id="pt-bs-links-body">
        <div class="pt-bs-msg">Generating tracking links from Main App…</div>
      </div>
    `);
    document.getElementById("pt-bs-close")?.addEventListener("click", closeModal);

    try {
      const res = await window.API.post("/api/body/generated-links", {
        domain,
        link_type: linkType,
        storage_account_id: stor && stor.account_id ? Number(stor.account_id) : null,
        storage_bucket: stor ? String(stor.bucket || "") : "",
        storage_object: stor ? String(stor.path || "") : "",
        offer_id: offer ? Number(offer.id) : null,
        destination_url: assets.destinationUrl || null,
        unsub_url: assets.unsubUrl || null,
        optout_url: assets.optoutUrl || assets.unsubUrl || null,
      });
      const container = document.getElementById("pt-bs-links-body");
      if (!container) return;
      const rows = (res.links || []).map((l) => {
        const displayLink = l.fullUrl || l.link || "";
        const redirect = l.redirectTo
          ? `<div style="font-size:11px;color:var(--text-muted);margin-top:3px;">redirect &rarr; ${_esc(l.redirectTo)}</div>`
          : "";
        return `
          <tr>
            <td style="font-weight:600;white-space:nowrap;">${_esc(l.label || l.type || "")}</td>
            <td><code>${_esc(l.tag || "")}</code></td>
            <td class="pt-bs-url-cell">${_esc(displayLink)}</td>
            <td class="pt-bs-url-cell">${_esc(l.example || "")}${redirect}</td>
            <td style="white-space:nowrap;">
              ${displayLink ? `<button type="button" class="btn btn-ghost btn-sm pt-bs-copy-lnk" data-copy="${_esc(displayLink)}" style="padding:3px 9px;font-size:11px;">Copy</button>` : ""}
            </td>
          </tr>
        `;
      }).join("");
      container.innerHTML = `
        ${res.hint ? `<p style="margin:0 0 10px;font-size:12px;color:var(--text-muted);">${_esc(res.hint)}</p>` : ""}
        <div style="overflow-x:auto;">
          <table class="pt-bs-links-tbl">
            <thead><tr><th>Type</th><th>Tag</th><th>Value</th><th>Full URL / Example</th><th></th></tr></thead>
            <tbody>${rows || `<tr><td colspan="5" style="color:var(--text-muted);">No links returned.</td></tr>`}</tbody>
          </table>
        </div>
      `;
      container.querySelectorAll(".pt-bs-copy-lnk").forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = btn.getAttribute("data-copy") || "";
          const orig = btn.textContent;
          _copy(val, "Copied link");
          btn.textContent = "Copied!";
          setTimeout(() => { btn.textContent = orig; }, 1200);
        });
      });
    } catch (err) {
      const container = document.getElementById("pt-bs-links-body");
      if (container) container.innerHTML = `<div class="pt-bs-msg err">${_esc(err.message || "Could not generate links")}</div>`;
    }
  }

  // 5. Convert HTML Creative to Image Modal (100% Main App Send Page parity)
  async function openHtmlToImage(ctx) {
    const bodyEl = ctx.getBodyEl();
    const rawHtml = (bodyEl?.value || "").trim();
    if (!rawHtml) return _toast("Test Body is empty — select a creative or paste HTML first", "err");

    let storageAccounts = [];
    try {
      const r = await window.API.get("/api/body/storage-accounts");
      storageAccounts = Array.isArray(r?.accounts) ? r.accounts : [];
    } catch (_) {
      storageAccounts = [];
    }

    let prefs = {};
    try { prefs = JSON.parse(localStorage.getItem("mf_h2i_prefs") || "{}") || {}; } catch (_) { prefs = {}; }

    const linkType = String(ctx.getLinkType() || "routing").toLowerCase();
    const isAttr = ATTR_LINK_TYPES.has(linkType);
    const defaultDest = (prefs.destination === "storage" && storageAccounts.length) ? "storage" : "server";
    const defaultTpl = prefs.url_template || "redirect_https";
    const defaultWidth = Number(prefs.width || 640);
    const defaultFmt = prefs.format || "png";
    const defaultScale = Number(prefs.scale || 2);
    const defaultQuality = Number(prefs.quality || 95);
    const defaultPrefix = prefs.storage_prefix || "";
    const defaultAccId = Number(prefs.storage_account_id || (storageAccounts[0]?.id || 0));

    const linkDefaultsFor = (tpl) => {
      const mk = (base) => isAttr
        ? { click: `${base}/?c=[url]`, unsub: `${base}/?u=[unsub]`, open: `${base}/?o=[open]` }
        : { click: `${base}/[url]`, unsub: `${base}/[unsub]`, open: `${base}/[open]` };
      if (tpl === "redirect_http") return mk("http://[redirect]");
      if (tpl === "domain_https") return mk("https://[domain]");
      if (tpl === "domain_http" || tpl === "domain_sub") return mk("http://[domain]");
      if (tpl === "static_https") return mk("https://[static_domain]");
      return mk("https://[redirect]");
    };
    const initLinks = linkDefaultsFor(defaultTpl);

    const provLabel = (p) => ({
      gcs: "Google Cloud Storage",
      s3: "Amazon S3",
      r2: "Cloudflare R2",
      spaces: "DigitalOcean Spaces",
      azure: "Azure Blob",
      b2: "Backblaze B2",
      wasabi: "Wasabi",
    }[String(p || "").toLowerCase()] || String(p || "storage").toUpperCase());

    const accOpts = storageAccounts.length
      ? storageAccounts.map((a) => `<option value="${a.id}" ${Number(a.id) === defaultAccId ? "selected" : ""}>${_esc(a.name)} — ${_esc(provLabel(a.provider))}${a.bucket ? ` (${_esc(a.bucket)})` : ""}</option>`).join("")
      : `<option value="">No storage accounts configured yet</option>`;

    openModal(`
      <div class="pt-bs-hd">
        <div>
          <h3>&#128444; Convert HTML Creative to Image</h3>
          <p class="pt-bs-sub">Renders your Email Body HTML into a crisp image and wraps it in a clickable <code>&lt;a href="..."&gt;&lt;img src="..."&gt;&lt;/a&gt;</code> body.</p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="pt-bs-close">Close</button>
      </div>
      <div class="pt-bs-body">
        <div class="pt-bs-grid-2">
          <label class="pt-bs-radio-card">
            <input type="radio" name="pt-h2i-dest" value="server" ${defaultDest === "server" ? "checked" : ""} style="width:auto;margin-top:3px;">
            <span>
              <b>Default App Server Image</b><br>
              <span style="font-size:11.5px;color:var(--text-muted);">Upload to server &amp; sync to workers (e.g. <code>https://[redirect]/7a64...png</code>)</span>
            </span>
          </label>
          <label class="pt-bs-radio-card">
            <input type="radio" name="pt-h2i-dest" value="storage" ${defaultDest === "storage" ? "checked" : ""} ${storageAccounts.length ? "" : "disabled"} style="width:auto;margin-top:3px;">
            <span>
              <b>Cloud Storage Account</b><br>
              <span style="font-size:11.5px;color:var(--text-muted);">${storageAccounts.length ? `Upload to Google Storage, S3, Cloudflare R2 (${storageAccounts.length} account${storageAccounts.length === 1 ? "" : "s"})` : "Add a Storage Account in Main App first"}</span>
            </span>
          </label>
        </div>

        <div id="pt-h2i-server-opts" style="margin-bottom:12px;${defaultDest === "server" ? "" : "display:none;"}">
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-url-tpl" style="font-size:12px;">Image URL Pattern</label>
            <select id="pt-h2i-url-tpl">
              <option value="redirect_https" ${defaultTpl === "redirect_https" ? "selected" : ""}>https://[redirect]/&lt;hash&gt;.png (Redirect Domains tag)</option>
              <option value="redirect_http" ${defaultTpl === "redirect_http" ? "selected" : ""}>http://[redirect]/&lt;hash&gt;.png</option>
              <option value="domain_sub" ${defaultTpl === "domain_sub" ? "selected" : ""}>http://[an_4].[domain]/&lt;hash&gt;.png (Random subdomain)</option>
              <option value="domain_https" ${defaultTpl === "domain_https" ? "selected" : ""}>https://[domain]/&lt;hash&gt;.png</option>
              <option value="domain_http" ${defaultTpl === "domain_http" ? "selected" : ""}>http://[domain]/&lt;hash&gt;.png</option>
              <option value="static_https" ${defaultTpl === "static_https" ? "selected" : ""}>https://[static_domain]/&lt;hash&gt;.png</option>
              <option value="app_direct" ${defaultTpl === "app_direct" ? "selected" : ""}>Direct App URL (/uploads/images/&lt;hash&gt;.png)</option>
            </select>
          </div>
        </div>

        <div id="pt-h2i-storage-opts" style="margin-bottom:12px;${defaultDest === "storage" ? "" : "display:none;"}">
          <div class="pt-bs-grid-storage">
            <div class="form-group" style="margin:0;">
              <label for="pt-h2i-storage-acc" style="font-size:12px;">Storage Account</label>
              <select id="pt-h2i-storage-acc">${accOpts}</select>
            </div>
            <div class="form-group" style="margin:0;">
              <label for="pt-h2i-storage-bucket" style="font-size:12px;">Bucket</label>
              <div style="display:flex;gap:6px;align-items:center;">
                <select id="pt-h2i-storage-bucket" style="flex:1;min-width:110px;"></select>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-new-bucket-toggle" style="white-space:nowrap;">+ New</button>
              </div>
            </div>
            <div class="form-group" style="margin:0;">
              <label for="pt-h2i-storage-prefix" style="font-size:12px;">Folder / Prefix</label>
              <input id="pt-h2i-storage-prefix" type="text" placeholder="e.g. img" value="${_esc(defaultPrefix)}">
            </div>
          </div>
          <div id="pt-h2i-new-bucket-box" class="hidden" style="margin-top:8px;padding:10px 12px;border:1px dashed var(--border);border-radius:8px;background:var(--bg-subtle);">
            <div class="pt-bs-grid-storage">
              <div class="form-group" style="margin:0;">
                <label style="font-size:11.5px;">New Bucket Name</label>
                <input id="pt-h2i-new-bucket-name" type="text" placeholder="e.g. offers-img-2026" autocomplete="off">
              </div>
              <div class="form-group" style="margin:0;">
                <label style="font-size:11.5px;">Public Base URL (optional)</label>
                <input id="pt-h2i-new-bucket-pub" type="text" placeholder="https://pub-xxx.r2.dev or empty" autocomplete="off">
              </div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-primary btn-sm" id="pt-h2i-new-bucket-create">Create</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-new-bucket-cancel">Cancel</button>
              </div>
            </div>
            <div id="pt-h2i-new-bucket-msg" style="margin-top:6px;"></div>
          </div>
        </div>

        <div class="pt-bs-grid-3">
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-click-href" style="font-size:12px;">Click Link (<code>href</code>)</label>
            <input id="pt-h2i-click-href" type="text" value="${_esc(initLinks.click)}">
          </div>
          <div class="form-group" style="margin:0;">
            <label style="font-size:12px;display:flex;align-items:center;gap:6px;"><input type="checkbox" id="pt-h2i-inc-unsub" checked style="width:auto;margin:0;"> Unsub Link</label>
            <input id="pt-h2i-unsub-href" type="text" value="${_esc(initLinks.unsub)}">
          </div>
          <div class="form-group" style="margin:0;">
            <label style="font-size:12px;display:flex;align-items:center;gap:6px;"><input type="checkbox" id="pt-h2i-inc-open" checked style="width:auto;margin:0;"> Open Pixel</label>
            <input id="pt-h2i-open-src" type="text" value="${_esc(initLinks.open)}">
          </div>
        </div>

        <div class="pt-bs-grid-4">
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-width" style="font-size:12px;">Width (px)</label>
            <select id="pt-h2i-width">
              ${[550, 600, 640, 700, 800, 900, 1000].map((w) => `<option value="${w}" ${w === defaultWidth ? "selected" : ""}>${w}px</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-format" style="font-size:12px;">Image Format</label>
            <select id="pt-h2i-format">
              <option value="png" ${defaultFmt === "png" ? "selected" : ""}>PNG (Lossless · Sharpest)</option>
              <option value="jpg" ${defaultFmt === "jpg" ? "selected" : ""}>JPG (High Quality · 4:4:4)</option>
              <option value="webp" ${defaultFmt === "webp" ? "selected" : ""}>WebP (Modern · Crisp)</option>
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-scale" style="font-size:12px;">Resolution</label>
            <select id="pt-h2i-scale">
              <option value="1" ${defaultScale === 1 ? "selected" : ""}>1x (Standard)</option>
              <option value="2" ${defaultScale === 2 ? "selected" : ""}>2x (HD / Retina)</option>
              <option value="3" ${defaultScale === 3 ? "selected" : ""}>3x (Ultra HD · Sharpest)</option>
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-quality" style="font-size:12px;">Image Quality</label>
            <select id="pt-h2i-quality">
              <option value="100" ${defaultQuality >= 100 ? "selected" : ""}>Max / Lossless (100%)</option>
              <option value="95" ${defaultQuality >= 92 && defaultQuality < 100 ? "selected" : ""}>High Quality (95% · 4:4:4)</option>
              <option value="88" ${defaultQuality >= 82 && defaultQuality < 92 ? "selected" : ""}>Balanced (88%)</option>
              <option value="78" ${defaultQuality < 82 ? "selected" : ""}>Compact (78%)</option>
            </select>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
          <button type="button" class="btn btn-primary btn-sm" id="pt-h2i-convert-apply">Convert &amp; Replace Email Body</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-open-crop" style="border-color:var(--primary,#3b82f6);color:var(--primary,#3b82f6);font-weight:600;">&#9986; Render &amp; Crop Image</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-convert-preview">Convert &amp; Preview Only</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-hq-preset" title="Set PNG Lossless + 3x Ultra HD + 100% Max Quality">&#10024; Ultra HD Preset</button>
          <button type="button" class="btn btn-ghost btn-sm ${_h2iLastBackupHtml ? "" : "hidden"}" id="pt-h2i-undo">&#8617; Restore Previous HTML</button>
        </div>

        <div id="pt-h2i-status"></div>

        <div id="pt-h2i-crop-panel" class="pt-h2i-crop-panel hidden">
          <div class="pt-h2i-crop-bar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pt-h2i-crop-badge" id="pt-h2i-crop-badge">Crop: —</span>
              <span style="font-size:12px;color:var(--text-muted);">Drag corners/edges to crop or draw anywhere on the image.</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-crop-autotrim" title="Automatically snap to creative content and remove outer whitespace margins">&#10024; Auto-Trim Margins</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-crop-reset">&#8634; Full Image</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-crop-close">Close Crop</button>
            </div>
          </div>
          <div class="pt-h2i-crop-stage-outer">
            <div class="pt-h2i-crop-wrap" id="pt-h2i-crop-wrap">
              <img id="pt-h2i-crop-img" alt="Crop source preview">
              <div class="pt-h2i-crop-mask" id="pt-h2i-mask-top"></div>
              <div class="pt-h2i-crop-mask" id="pt-h2i-mask-bot"></div>
              <div class="pt-h2i-crop-mask" id="pt-h2i-mask-left"></div>
              <div class="pt-h2i-crop-mask" id="pt-h2i-mask-right"></div>
              <div class="pt-h2i-crop-box" id="pt-h2i-crop-box">
                <div class="pt-h2i-crop-grid-v1"></div>
                <div class="pt-h2i-crop-grid-v2"></div>
                <div class="pt-h2i-crop-grid-h1"></div>
                <div class="pt-h2i-crop-grid-h2"></div>
                <span class="pt-h2i-crop-h" data-handle="nw"></span>
                <span class="pt-h2i-crop-h" data-handle="n"></span>
                <span class="pt-h2i-crop-h" data-handle="ne"></span>
                <span class="pt-h2i-crop-h" data-handle="e"></span>
                <span class="pt-h2i-crop-h" data-handle="se"></span>
                <span class="pt-h2i-crop-h" data-handle="s"></span>
                <span class="pt-h2i-crop-h" data-handle="sw"></span>
                <span class="pt-h2i-crop-h" data-handle="w"></span>
              </div>
            </div>
          </div>
          <div class="pt-h2i-crop-coords">
            <label>X <input type="number" id="pt-h2i-cx" min="0" step="1"></label>
            <label>Y <input type="number" id="pt-h2i-cy" min="0" step="1"></label>
            <label>W <input type="number" id="pt-h2i-cw" min="16" step="1"></label>
            <label>H <input type="number" id="pt-h2i-ch" min="16" step="1"></label>
            <div style="flex:1;"></div>
            <button type="button" class="btn btn-primary btn-sm" id="pt-h2i-crop-save-apply">&#10003; Save Cropped HQ &amp; Replace Body</button>
            <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-crop-save-preview">Save Cropped &amp; Preview HTML</button>
            <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-crop-download">&#128190; Download HQ Image</button>
          </div>
        </div>

        <div id="pt-h2i-result" class="hidden" style="margin-top:12px;border-top:1px solid var(--border);padding-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <div id="pt-h2i-meta" style="font-size:12px;color:var(--text-muted);"></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="pt-h2i-apply-res">&#10003; Apply to Email Body</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-res-crop">&#9986; Crop Image</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-res-download">&#128190; Download HQ</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-copy-res">Copy HTML</button>
            </div>
          </div>
          <div class="pt-bs-grid-2" style="align-items:start;">
            <div style="max-height:360px;overflow:auto;border:1px solid var(--border);border-radius:8px;background:#fff;padding:8px;text-align:center;">
              <img id="pt-h2i-preview-img" alt="Converted creative preview" style="max-width:100%;height:auto;display:inline-block;">
            </div>
            <div>
              <textarea id="pt-h2i-out-html" class="mono" spellcheck="false" style="width:100%;height:360px;font-size:12px;line-height:1.45;"></textarea>
            </div>
          </div>
        </div>
      </div>
    `);

    document.getElementById("pt-bs-close")?.addEventListener("click", closeModal);

    const syncBuckets = (selectName) => {
      const accSel = document.getElementById("pt-h2i-storage-acc");
      const bSel = document.getElementById("pt-h2i-storage-bucket");
      if (!accSel || !bSel) return;
      const acc = storageAccounts.find((a) => String(a.id) === String(accSel.value));
      const bList = acc ? (Array.isArray(acc.buckets) && acc.buckets.length ? acc.buckets : (acc.bucket ? [acc.bucket] : [])) : [];
      const wanted = selectName || (acc?.bucket || "");
      bSel.innerHTML = bList.length
        ? bList.map((b) => `<option value="${_esc(b)}" ${b === wanted ? "selected" : ""}>${_esc(b)}</option>`).join("")
        : `<option value="">(default bucket)</option>`;
    };
    syncBuckets();
    document.getElementById("pt-h2i-storage-acc")?.addEventListener("change", () => syncBuckets());

    document.querySelectorAll('input[name="pt-h2i-dest"]').forEach((rad) => {
      rad.addEventListener("change", () => {
        const isStor = rad.value === "storage" && rad.checked;
        const so = document.getElementById("pt-h2i-server-opts");
        const sto = document.getElementById("pt-h2i-storage-opts");
        if (so) so.style.display = isStor ? "none" : "";
        if (sto) sto.style.display = isStor ? "" : "none";
      });
    });

    document.getElementById("pt-h2i-url-tpl")?.addEventListener("change", (e) => {
      const d = linkDefaultsFor(e.target.value);
      const c = document.getElementById("pt-h2i-click-href");
      const u = document.getElementById("pt-h2i-unsub-href");
      const o = document.getElementById("pt-h2i-open-src");
      if (c) c.value = d.click;
      if (u) u.value = d.unsub;
      if (o) o.value = d.open;
    });

    document.getElementById("pt-h2i-new-bucket-toggle")?.addEventListener("click", () => {
      const box = document.getElementById("pt-h2i-new-bucket-box");
      if (!box) return;
      box.classList.toggle("hidden");
      const m = document.getElementById("pt-h2i-new-bucket-msg");
      if (m) m.innerHTML = "";
      if (!box.classList.contains("hidden")) document.getElementById("pt-h2i-new-bucket-name")?.focus();
    });
    document.getElementById("pt-h2i-new-bucket-cancel")?.addEventListener("click", () => {
      document.getElementById("pt-h2i-new-bucket-box")?.classList.add("hidden");
    });
    document.getElementById("pt-h2i-new-bucket-create")?.addEventListener("click", async () => {
      const accId = document.getElementById("pt-h2i-storage-acc")?.value || "";
      const nameInp = document.getElementById("pt-h2i-new-bucket-name");
      const pubInp = document.getElementById("pt-h2i-new-bucket-pub");
      const m = document.getElementById("pt-h2i-new-bucket-msg");
      const b = document.getElementById("pt-h2i-new-bucket-create");
      const bName = (nameInp?.value || "").trim();
      if (!accId || !bName) {
        if (m) m.innerHTML = `<div class="pt-bs-msg err">Select an account and enter a bucket name.</div>`;
        return;
      }
      if (b) { b.disabled = true; b.textContent = "Creating…"; }
      if (m) m.innerHTML = `<div class="pt-bs-msg">Creating bucket…</div>`;
      try {
        const res = await window.API.post(`/api/body/storage-accounts/${encodeURIComponent(accId)}/buckets`, {
          name: bName,
          public_base: (pubInp?.value || "").trim(),
        });
        const acc = storageAccounts.find((a) => String(a.id) === String(accId));
        if (acc) {
          acc.buckets = Array.isArray(res.buckets) ? res.buckets : [...(acc.buckets || []), res.bucket];
          acc.bucket = res.bucket;
        }
        syncBuckets(res.bucket);
        if (nameInp) nameInp.value = "";
        if (pubInp) pubInp.value = "";
        if (m) m.innerHTML = `<div class="pt-bs-msg ok">Bucket <b>${_esc(res.bucket)}</b> created &amp; selected!</div>`;
      } catch (e) {
        if (m) m.innerHTML = `<div class="pt-bs-msg err">${_esc(e.message || "Could not create bucket")}</div>`;
      } finally {
        if (b) { b.disabled = false; b.textContent = "Create"; }
      }
    });

    // --- Interactive Crop Studio State & Helpers ---
    const cropState = {
      token: "",
      dataUrl: "",
      natW: 0,
      natH: 0,
      scale: defaultScale,
      renderWidth: defaultWidth,
      suggested: null,
      rect: { x: 0, y: 0, w: 0, h: 0 },
      lastResult: null,
    };

    const clampCrop = () => {
      const { natW, natH } = cropState;
      if (natW < 16 || natH < 16) return;
      let { x, y, w, h } = cropState.rect;
      w = Math.max(16, Math.min(natW, Math.round(w)));
      h = Math.max(16, Math.min(natH, Math.round(h)));
      x = Math.max(0, Math.min(natW - w, Math.round(x)));
      y = Math.max(0, Math.min(natH - h, Math.round(y)));
      cropState.rect = { x, y, w, h };
    };

    const syncCropUI = () => {
      const { natW, natH, scale } = cropState;
      if (!natW || !natH) return;
      clampCrop();
      const r = cropState.rect;
      const lP = (r.x / natW) * 100;
      const tP = (r.y / natH) * 100;
      const wP = (r.w / natW) * 100;
      const hP = (r.h / natH) * 100;
      const rP = 100 - lP - wP;
      const bP = 100 - tP - hP;

      const box = document.getElementById("pt-h2i-crop-box");
      const mTop = document.getElementById("pt-h2i-mask-top");
      const mBot = document.getElementById("pt-h2i-mask-bot");
      const mLeft = document.getElementById("pt-h2i-mask-left");
      const mRight = document.getElementById("pt-h2i-mask-right");
      if (box) { box.style.left = `${lP}%`; box.style.top = `${tP}%`; box.style.width = `${wP}%`; box.style.height = `${hP}%`; }
      if (mTop) { mTop.style.left = "0"; mTop.style.top = "0"; mTop.style.width = "100%"; mTop.style.height = `${Math.max(0, tP)}%`; }
      if (mBot) { mBot.style.left = "0"; mBot.style.bottom = "0"; mBot.style.width = "100%"; mBot.style.height = `${Math.max(0, bP)}%`; }
      if (mLeft) { mLeft.style.left = "0"; mLeft.style.top = `${tP}%`; mLeft.style.width = `${Math.max(0, lP)}%`; mLeft.style.height = `${hP}%`; }
      if (mRight) { mRight.style.right = "0"; mRight.style.top = `${tP}%`; mRight.style.width = `${Math.max(0, rP)}%`; mRight.style.height = `${hP}%`; }

      const cx = document.getElementById("pt-h2i-cx");
      const cy = document.getElementById("pt-h2i-cy");
      const cw = document.getElementById("pt-h2i-cw");
      const ch = document.getElementById("pt-h2i-ch");
      if (cx && document.activeElement !== cx) cx.value = String(r.x);
      if (cy && document.activeElement !== cy) cy.value = String(r.y);
      if (cw && document.activeElement !== cw) cw.value = String(r.w);
      if (ch && document.activeElement !== ch) ch.value = String(r.h);

      const badge = document.getElementById("pt-h2i-crop-badge");
      if (badge) {
        const dw = Math.max(1, Math.round(r.w / (scale || 1)));
        const dh = Math.max(1, Math.round(r.h / (scale || 1)));
        const isCropped = r.x > 0 || r.y > 0 || r.w < natW || r.h < natH;
        badge.textContent = `${isCropped ? "Cropped" : "Full"}: ${r.w}×${r.h} px · Email Display ${dw}×${dh} px (${scale}x)`;
      }
    };

    const bindCropDrag = () => {
      const wrap = document.getElementById("pt-h2i-crop-wrap");
      const img = document.getElementById("pt-h2i-crop-img");
      if (!wrap || !img || wrap.dataset.cropBound) return;
      wrap.dataset.cropBound = "1";
      let drag = null;

      wrap.addEventListener("pointerdown", (e) => {
        if (!cropState.natW || !cropState.natH) return;
        e.preventDefault();
        const ir = img.getBoundingClientRect();
        if (ir.width < 10 || ir.height < 10) return;
        const sx = cropState.natW / ir.width;
        const sy = cropState.natH / ir.height;
        const px = Math.max(0, Math.min(cropState.natW, (e.clientX - ir.left) * sx));
        const py = Math.max(0, Math.min(cropState.natH, (e.clientY - ir.top) * sy));
        const handleEl = e.target.closest?.(".pt-h2i-crop-h");
        const boxEl = e.target.closest?.("#pt-h2i-crop-box");
        let mode = "draw";
        if (handleEl) mode = handleEl.dataset.handle;
        else if (boxEl) mode = "move";
        drag = {
          mode,
          startX: e.clientX,
          startY: e.clientY,
          anchorPx: px,
          anchorPy: py,
          sx,
          sy,
          orig: { ...cropState.rect },
        };
        if (mode === "draw") {
          cropState.rect = { x: Math.round(px), y: Math.round(py), w: 16, h: 16 };
          syncCropUI();
        }
        try { wrap.setPointerCapture(e.pointerId); } catch (_) {}
      });

      wrap.addEventListener("pointermove", (e) => {
        if (!drag) return;
        e.preventDefault();
        const { mode, startX, startY, anchorPx, anchorPy, sx, sy, orig } = drag;
        const dx = (e.clientX - startX) * sx;
        const dy = (e.clientY - startY) * sy;
        const { natW, natH } = cropState;
        const minSz = 24;

        if (mode === "move") {
          cropState.rect.x = Math.max(0, Math.min(natW - orig.w, Math.round(orig.x + dx)));
          cropState.rect.y = Math.max(0, Math.min(natH - orig.h, Math.round(orig.y + dy)));
        } else if (mode === "draw") {
          const curX = Math.max(0, Math.min(natW, anchorPx + dx));
          const curY = Math.max(0, Math.min(natH, anchorPy + dy));
          const x1 = Math.min(anchorPx, curX);
          const y1 = Math.min(anchorPy, curY);
          const x2 = Math.max(anchorPx, curX);
          const y2 = Math.max(anchorPy, curY);
          cropState.rect = { x: Math.round(x1), y: Math.round(y1), w: Math.max(minSz, Math.round(x2 - x1)), h: Math.max(minSz, Math.round(y2 - y1)) };
        } else {
          let x1 = orig.x;
          let y1 = orig.y;
          let x2 = orig.x + orig.w;
          let y2 = orig.y + orig.h;
          if (mode.includes("w")) x1 = Math.max(0, Math.min(x2 - minSz, orig.x + dx));
          if (mode.includes("e")) x2 = Math.min(natW, Math.max(x1 + minSz, orig.x + orig.w + dx));
          if (mode.includes("n")) y1 = Math.max(0, Math.min(y2 - minSz, orig.y + dy));
          if (mode.includes("s")) y2 = Math.min(natH, Math.max(y1 + minSz, orig.y + orig.h + dy));
          cropState.rect = { x: Math.round(x1), y: Math.round(y1), w: Math.round(x2 - x1), h: Math.round(y2 - y1) };
        }
        syncCropUI();
      });

      const endDrag = (e) => {
        if (!drag) return;
        drag = null;
        try { wrap.releasePointerCapture(e.pointerId); } catch (_) {}
      };
      wrap.addEventListener("pointerup", endDrag);
      wrap.addEventListener("pointercancel", endDrag);
    };
    bindCropDrag();

    ["pt-h2i-cx", "pt-h2i-cy", "pt-h2i-cw", "pt-h2i-ch"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", () => {
        cropState.rect = {
          x: Number(document.getElementById("pt-h2i-cx")?.value || 0),
          y: Number(document.getElementById("pt-h2i-cy")?.value || 0),
          w: Number(document.getElementById("pt-h2i-cw")?.value || cropState.natW),
          h: Number(document.getElementById("pt-h2i-ch")?.value || cropState.natH),
        };
        syncCropUI();
      });
    });

    const downloadCanvasCropped = () => {
      const imgEl = document.getElementById("pt-h2i-crop-img");
      if (!imgEl || !cropState.natW || !cropState.natH) return;
      clampCrop();
      const r = cropState.rect;
      const fmt = (document.getElementById("pt-h2i-format")?.value || "png").toLowerCase();
      const qual = Math.max(60, Math.min(100, Number(document.getElementById("pt-h2i-quality")?.value || 95)));
      const mime = fmt === "jpg" ? "image/jpeg" : (fmt === "webp" ? "image/webp" : "image/png");
      const ext = fmt === "jpg" ? "jpg" : (fmt === "webp" ? "webp" : "png");
      const canvas = document.createElement("canvas");
      canvas.width = r.w;
      canvas.height = r.h;
      const c2d = canvas.getContext("2d");
      if (!c2d) return;
      c2d.imageSmoothingEnabled = true;
      c2d.imageSmoothingQuality = "high";
      if (fmt === "jpg") {
        c2d.fillStyle = "#ffffff";
        c2d.fillRect(0, 0, r.w, r.h);
      }
      c2d.drawImage(imgEl, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      const qArg = fmt === "png" ? undefined : Math.min(1, Math.max(0.6, qual / 100));
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `creative_hq_${r.w}x${r.h}.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        _toast(`Saved high-quality image (${r.w}×${r.h}px · ${ext.toUpperCase()})`);
      }, mime, qArg);
    };

    const downloadResultImage = () => {
      const res = cropState.lastResult;
      if (!res) return;
      const url = res.preview_url || res.img_src || "";
      if (!url) return;
      const ext = (res.stored_name?.split(".").pop() || document.getElementById("pt-h2i-format")?.value || "png").toLowerCase();
      const a = document.createElement("a");
      a.href = url;
      a.download = `creative_hq_${res.width || 0}x${res.height || 0}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      _toast(`Downloaded high-quality image (${res.width}×${res.height}px)`);
    };

    const openCropStudio = async () => {
      const st = document.getElementById("pt-h2i-status");
      const btnCrop = document.getElementById("pt-h2i-open-crop");
      const width = Number(document.getElementById("pt-h2i-width")?.value || 640);
      const scale = Number(document.getElementById("pt-h2i-scale")?.value || 2);
      const htmlNow = rawHtml;

      if (btnCrop) btnCrop.disabled = true;
      if (st) st.innerHTML = `<div class="pt-bs-msg">&#9203; Rendering crisp ${scale}x lossless preview for cropping…</div>`;
      try {
        const res = await window.API.post("/api/body/html-to-image/preview", { html: htmlNow, width, scale });
        cropState.token = res.preview_token || "";
        cropState.dataUrl = res.preview_url || "";
        cropState.natW = Number(res.width || 0);
        cropState.natH = Number(res.height || 0);
        cropState.scale = Number(res.scale || scale);
        cropState.renderWidth = Number(res.render_width || width);
        cropState.suggested = res.suggested_crop || { x: 0, y: 0, w: cropState.natW, h: cropState.natH };
        cropState.rect = { x: 0, y: 0, w: cropState.natW, h: cropState.natH };

        const panel = document.getElementById("pt-h2i-crop-panel");
        const img = document.getElementById("pt-h2i-crop-img");
        if (img) {
          img.onload = () => syncCropUI();
          img.src = cropState.dataUrl;
        }
        panel?.classList.remove("hidden");
        syncCropUI();
        if (st) st.innerHTML = `<div class="pt-bs-msg ok">&#10003; Preview ready (${cropState.natW}×${cropState.natH}px · ${cropState.scale}x lossless) — drag to crop, click <b>Auto-Trim Margins</b>, or save / download HQ image below.</div>`;
      } catch (e) {
        if (st) st.innerHTML = `<div class="pt-bs-msg err">${_esc(e.message || "Could not render preview")}</div>`;
      } finally {
        if (btnCrop) btnCrop.disabled = false;
      }
    };

    const runConvert = async (autoApply, useCrop = false) => {
      const dest = document.querySelector('input[name="pt-h2i-dest"]:checked')?.value || "server";
      const btn1 = document.getElementById("pt-h2i-convert-apply");
      const btn2 = document.getElementById("pt-h2i-convert-preview");
      const btnC1 = document.getElementById("pt-h2i-crop-save-apply");
      const btnC2 = document.getElementById("pt-h2i-crop-save-preview");
      const st = document.getElementById("pt-h2i-status");
      const widthVal = Number(document.getElementById("pt-h2i-width")?.value || 640);
      const scaleVal = Number(document.getElementById("pt-h2i-scale")?.value || 2);
      const qualityVal = Number(document.getElementById("pt-h2i-quality")?.value || 95);
      const payload = {
        html: rawHtml,
        destination: dest,
        url_template: document.getElementById("pt-h2i-url-tpl")?.value || "redirect_https",
        storage_account_id: dest === "storage" ? Number(document.getElementById("pt-h2i-storage-acc")?.value || 0) : 0,
        storage_bucket: dest === "storage" ? (document.getElementById("pt-h2i-storage-bucket")?.value || "") : "",
        storage_prefix: dest === "storage" ? (document.getElementById("pt-h2i-storage-prefix")?.value || "").trim() : "",
        width: widthVal,
        format: document.getElementById("pt-h2i-format")?.value || "png",
        scale: scaleVal,
        quality: qualityVal,
        click_href: (document.getElementById("pt-h2i-click-href")?.value || "").trim(),
        include_unsub: Boolean(document.getElementById("pt-h2i-inc-unsub")?.checked),
        unsub_href: (document.getElementById("pt-h2i-unsub-href")?.value || "").trim(),
        include_open: Boolean(document.getElementById("pt-h2i-inc-open")?.checked),
        open_src: (document.getElementById("pt-h2i-open-src")?.value || "").trim(),
      };
      if (useCrop && cropState.natW > 0 && cropState.natH > 0) {
        clampCrop();
        payload.crop = {
          x: cropState.rect.x,
          y: cropState.rect.y,
          w: cropState.rect.w,
          h: cropState.rect.h,
          src_w: cropState.natW,
          src_h: cropState.natH,
        };
        if (cropState.token && cropState.renderWidth === widthVal && cropState.scale === scaleVal) {
          payload.preview_token = cropState.token;
        }
      }
      try {
        localStorage.setItem("mf_h2i_prefs", JSON.stringify({
          destination: dest,
          url_template: payload.url_template,
          storage_account_id: payload.storage_account_id,
          storage_prefix: payload.storage_prefix,
          width: payload.width,
          format: payload.format,
          scale: payload.scale,
          quality: payload.quality,
        }));
      } catch (_) {}

      [btn1, btn2, btnC1, btnC2].forEach((b) => { if (b) b.disabled = true; });
      if (st) st.innerHTML = `<div class="pt-bs-msg">&#9203; ${useCrop ? "Cropping &amp; encoding high-quality image" : "Rendering HTML creative to high-quality image"} &amp; uploading to ${dest === "storage" ? "Storage Account" : "App Server"}…</div>`;

      try {
        const res = await window.API.post("/api/body/html-to-image", payload);
        cropState.lastResult = res;
        const resBox = document.getElementById("pt-h2i-result");
        const imgEl = document.getElementById("pt-h2i-preview-img");
        const outTa = document.getElementById("pt-h2i-out-html");
        const metaEl = document.getElementById("pt-h2i-meta");
        if (imgEl) imgEl.src = res.preview_url || res.img_src || "";
        if (outTa) outTa.value = res.html || "";
        const kb = (Number(res.size_bytes || 0) / 1024).toFixed(1);
        const hostNote = res.destination === "storage"
          ? `Storage: ${res.storage?.account_name || ""} (${res.storage?.provider || ""})`
          : `App Server (${res.stored_name})`;
        const hqTag = `${res.scale || scaleVal}x · Q${res.quality || qualityVal}${res.cropped ? " · Cropped" : ""}`;
        if (metaEl) metaEl.innerHTML = `<b>${res.width}&times;${res.height}px</b> (${hqTag}) · ${kb} KB · ${_esc(hostNote)} · <code>${_esc(res.img_src || "")}</code>`;
        resBox?.classList.remove("hidden");

        if (autoApply) {
          _h2iLastBackupHtml = bodyEl.value || rawHtml;
          ctx.setBody(res.html || "", { ensureHtml: true, saveUndo: true });
          document.getElementById("pt-h2i-undo")?.classList.remove("hidden");
          _toast(`Converted creative to HQ image (${res.width}×${res.height}px, ${kb} KB${res.cropped ? ", cropped" : ""}) & updated Test Body`);
          if (st) st.innerHTML = `<div class="pt-bs-msg ok">&#10003; Converted &amp; applied to Test Body!${res.worker_warning ? ` · &#9888; ${_esc(res.worker_warning)}` : ""}</div>`;
        } else {
          if (st) st.innerHTML = `<div class="pt-bs-msg ok">&#10003; Rendered &amp; uploaded — review preview below and click <b>Apply to Email Body</b>.${res.worker_warning ? ` · &#9888; ${_esc(res.worker_warning)}` : ""}</div>`;
        }
      } catch (e) {
        if (st) st.innerHTML = `<div class="pt-bs-msg err">${_esc(e.message || "Conversion failed")}</div>`;
      } finally {
        [btn1, btn2, btnC1, btnC2].forEach((b) => { if (b) b.disabled = false; });
      }
    };

    document.getElementById("pt-h2i-convert-apply")?.addEventListener("click", () => runConvert(true, false));
    document.getElementById("pt-h2i-convert-preview")?.addEventListener("click", () => runConvert(false, false));
    document.getElementById("pt-h2i-open-crop")?.addEventListener("click", () => openCropStudio());
    document.getElementById("pt-h2i-res-crop")?.addEventListener("click", () => {
      const panel = document.getElementById("pt-h2i-crop-panel");
      if (cropState.dataUrl && panel) {
        panel.classList.remove("hidden");
        syncCropUI();
        panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        openCropStudio();
      }
    });
    document.getElementById("pt-h2i-hq-preset")?.addEventListener("click", () => {
      const f = document.getElementById("pt-h2i-format");
      const s = document.getElementById("pt-h2i-scale");
      const q = document.getElementById("pt-h2i-quality");
      if (f) f.value = "png";
      if (s) s.value = "3";
      if (q) q.value = "100";
      const st = document.getElementById("pt-h2i-status");
      if (st) st.innerHTML = `<div class="pt-bs-msg ok">&#10024; Ultra HD Preset selected: <b>PNG Lossless · 3x Ultra HD · 100% Max Quality</b>.</div>`;
    });
    document.getElementById("pt-h2i-crop-autotrim")?.addEventListener("click", () => {
      if (cropState.suggested) {
        cropState.rect = { ...cropState.suggested };
        syncCropUI();
      }
    });
    document.getElementById("pt-h2i-crop-reset")?.addEventListener("click", () => {
      cropState.rect = { x: 0, y: 0, w: cropState.natW, h: cropState.natH };
      syncCropUI();
    });
    document.getElementById("pt-h2i-crop-close")?.addEventListener("click", () => {
      document.getElementById("pt-h2i-crop-panel")?.classList.add("hidden");
    });
    document.getElementById("pt-h2i-crop-save-apply")?.addEventListener("click", () => runConvert(true, true));
    document.getElementById("pt-h2i-crop-save-preview")?.addEventListener("click", () => runConvert(false, true));
    document.getElementById("pt-h2i-crop-download")?.addEventListener("click", () => downloadCanvasCropped());
    document.getElementById("pt-h2i-res-download")?.addEventListener("click", () => downloadResultImage());
    document.getElementById("pt-h2i-apply-res")?.addEventListener("click", () => {
      const outTa = document.getElementById("pt-h2i-out-html");
      if (outTa && outTa.value.trim()) {
        _h2iLastBackupHtml = bodyEl.value;
        ctx.setBody(outTa.value, { ensureHtml: true, saveUndo: true });
        _toast("Image creative HTML applied to Test Body");
        closeModal();
      }
    });
    document.getElementById("pt-h2i-copy-res")?.addEventListener("click", () => {
      _copy(document.getElementById("pt-h2i-out-html")?.value || "", "Copied HTML");
    });
    document.getElementById("pt-h2i-undo")?.addEventListener("click", () => {
      if (_h2iLastBackupHtml) {
        ctx.setBody(_h2iLastBackupHtml, { ensureHtml: false, saveUndo: false });
        _toast("Restored previous HTML in Test Body");
        const st = document.getElementById("pt-h2i-status");
        if (st) st.innerHTML = `<div class="pt-bs-msg ok">Restored previous HTML in Test Body.</div>`;
      }
    });
  }

  window.PulseBodyStudio = {
    loadTrackingTemplate,
    openBodyPreview,
    openBodySource,
    openGeneratedLinks,
    openHtmlToImage,
    closeModal,
  };
})();
