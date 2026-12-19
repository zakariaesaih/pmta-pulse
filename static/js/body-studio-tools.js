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
        .pt-bs-grid-storage { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1.25fr) minmax(0, 0.9fr); gap: 10px; align-items: end; }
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
        @media (max-width: 760px) {
          .pt-bs-grid-2, .pt-bs-grid-3, .pt-bs-grid-storage { grid-template-columns: 1fr; }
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
    const defaultScale = Number(prefs.scale || 1);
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

        <div class="pt-bs-grid-3">
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-width" style="font-size:12px;">Width (px)</label>
            <select id="pt-h2i-width">
              ${[550, 600, 640, 700, 800].map((w) => `<option value="${w}" ${w === defaultWidth ? "selected" : ""}>${w}px</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-format" style="font-size:12px;">Image Format</label>
            <select id="pt-h2i-format">
              <option value="png" ${defaultFmt === "png" ? "selected" : ""}>PNG (sharpest text)</option>
              <option value="jpg" ${defaultFmt === "jpg" ? "selected" : ""}>JPG (smaller size)</option>
              <option value="webp" ${defaultFmt === "webp" ? "selected" : ""}>WebP</option>
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label for="pt-h2i-scale" style="font-size:12px;">Resolution</label>
            <select id="pt-h2i-scale">
              <option value="1" ${defaultScale === 1 ? "selected" : ""}>1x (Standard)</option>
              <option value="2" ${defaultScale === 2 ? "selected" : ""}>2x (Retina / HD)</option>
            </select>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
          <button type="button" class="btn btn-primary btn-sm" id="pt-h2i-convert-apply">Convert &amp; Replace Email Body</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pt-h2i-convert-preview">Convert &amp; Preview Only</button>
          <button type="button" class="btn btn-ghost btn-sm ${_h2iLastBackupHtml ? "" : "hidden"}" id="pt-h2i-undo">&#8617; Restore Previous HTML</button>
        </div>

        <div id="pt-h2i-status"></div>

        <div id="pt-h2i-result" class="hidden" style="margin-top:12px;border-top:1px solid var(--border);padding-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <div id="pt-h2i-meta" style="font-size:12px;color:var(--text-muted);"></div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-primary btn-sm" id="pt-h2i-apply-res">&#10003; Apply to Email Body</button>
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

    const runConvert = async (autoApply) => {
      const dest = document.querySelector('input[name="pt-h2i-dest"]:checked')?.value || "server";
      const btn1 = document.getElementById("pt-h2i-convert-apply");
      const btn2 = document.getElementById("pt-h2i-convert-preview");
      const st = document.getElementById("pt-h2i-status");
      const payload = {
        html: rawHtml,
        destination: dest,
        url_template: document.getElementById("pt-h2i-url-tpl")?.value || "redirect_https",
        storage_account_id: dest === "storage" ? Number(document.getElementById("pt-h2i-storage-acc")?.value || 0) : 0,
        storage_bucket: dest === "storage" ? (document.getElementById("pt-h2i-storage-bucket")?.value || "") : "",
        storage_prefix: dest === "storage" ? (document.getElementById("pt-h2i-storage-prefix")?.value || "").trim() : "",
        width: Number(document.getElementById("pt-h2i-width")?.value || 640),
        format: document.getElementById("pt-h2i-format")?.value || "png",
        scale: Number(document.getElementById("pt-h2i-scale")?.value || 1),
        click_href: (document.getElementById("pt-h2i-click-href")?.value || "").trim(),
        include_unsub: Boolean(document.getElementById("pt-h2i-inc-unsub")?.checked),
        unsub_href: (document.getElementById("pt-h2i-unsub-href")?.value || "").trim(),
        include_open: Boolean(document.getElementById("pt-h2i-inc-open")?.checked),
        open_src: (document.getElementById("pt-h2i-open-src")?.value || "").trim(),
      };
      try {
        localStorage.setItem("mf_h2i_prefs", JSON.stringify({
          destination: dest,
          url_template: payload.url_template,
          storage_account_id: payload.storage_account_id,
          storage_prefix: payload.storage_prefix,
          width: payload.width,
          format: payload.format,
          scale: payload.scale,
        }));
      } catch (_) {}

      if (btn1) btn1.disabled = true;
      if (btn2) btn2.disabled = true;
      if (st) st.innerHTML = `<div class="pt-bs-msg">&#9203; Rendering HTML creative to image &amp; uploading to ${dest === "storage" ? "Storage Account" : "App Server"}…</div>`;

      try {
        const res = await window.API.post("/api/body/html-to-image", payload);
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
        if (metaEl) metaEl.innerHTML = `<b>${res.width}&times;${res.height}px</b> · ${kb} KB · ${_esc(hostNote)} · <code>${_esc(res.img_src || "")}</code>`;
        resBox?.classList.remove("hidden");

        if (autoApply) {
          _h2iLastBackupHtml = bodyEl.value || rawHtml;
          ctx.setBody(res.html || "", { ensureHtml: true, saveUndo: true });
          document.getElementById("pt-h2i-undo")?.classList.remove("hidden");
          _toast(`Converted creative to image (${res.width}×${res.height}px, ${kb} KB) & updated Test Body`);
          if (st) st.innerHTML = `<div class="pt-bs-msg ok">&#10003; Converted &amp; applied to Test Body!${res.worker_warning ? ` · &#9888; ${_esc(res.worker_warning)}` : ""}</div>`;
        } else {
          if (st) st.innerHTML = `<div class="pt-bs-msg ok">&#10003; Rendered &amp; uploaded — review preview below and click <b>Apply to Email Body</b>.${res.worker_warning ? ` · &#9888; ${_esc(res.worker_warning)}` : ""}</div>`;
        }
      } catch (e) {
        if (st) st.innerHTML = `<div class="pt-bs-msg err">${_esc(e.message || "Conversion failed")}</div>`;
      } finally {
        if (btn1) btn1.disabled = false;
        if (btn2) btn2.disabled = false;
      }
    };

    document.getElementById("pt-h2i-convert-apply")?.addEventListener("click", () => runConvert(true));
    document.getElementById("pt-h2i-convert-preview")?.addEventListener("click", () => runConvert(false));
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
