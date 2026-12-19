/* Shared API helper, formatting, badges, drawer & toast notifications */

const API = {
  _csrfToken: "",
  _csrfPromise: null,
  setCsrfToken(tok) {
    this._csrfToken = tok ? String(tok) : "";
  },
  async _ensureCsrf(force = false) {
    if (this._csrfToken && !force) return this._csrfToken;
    if (!this._csrfPromise) {
      this._csrfPromise = fetch("/api/auth/me", { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.csrf_token) this._csrfToken = String(d.csrf_token);
          return this._csrfToken;
        })
        .catch(() => "")
        .finally(() => { this._csrfPromise = null; });
    }
    return this._csrfPromise;
  },
  async req(path, opts = {}) {
    const cfg = { credentials: "same-origin", ...opts };
    cfg.headers = { ...(cfg.headers || {}) };
    const method = String(cfg.method || "GET").toUpperCase();
    const needsCsrf = ["POST", "PUT", "PATCH", "DELETE"].includes(method)
      && !path.includes("/api/auth/login")
      && !path.includes("/api/auth/logout")
      && !path.includes("/api/auth/2fa/");

    if (needsCsrf) {
      if (!this._csrfToken) await this._ensureCsrf();
      if (this._csrfToken) cfg.headers["X-CSRF-Token"] = this._csrfToken;
    }

    const rawBody = cfg.body;
    if (rawBody && !(rawBody instanceof FormData) && typeof rawBody === "object") {
      cfg.headers["Content-Type"] = cfg.headers["Content-Type"] || "application/json";
      cfg.body = JSON.stringify(rawBody);
    }

    let resp = await fetch(path, cfg);

    // One-time transparent CSRF refresh if session rotated in another tab
    if (resp.status === 403 && needsCsrf && !opts._csrfRetried) {
      const cloned = resp.clone();
      const errBody = await cloned.json().catch(() => null);
      if (errBody && /csrf/i.test(String(errBody.error || ""))) {
        const fresh = await this._ensureCsrf(true);
        if (fresh) {
          return this.req(path, { ...opts, _csrfRetried: true });
        }
      }
    }

    if (resp.status === 401 && !path.includes("/api/auth/")) {
      this.setCsrfToken("");
      window.App && window.App.showLogin();
      throw new Error("Session expired. Please sign in.");
    }
    const ct = resp.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await resp.json() : await resp.text();
    if (data && typeof data === "object" && data.csrf_token) {
      this.setCsrfToken(data.csrf_token);
    }
    if (!resp.ok) {
      throw new Error((data && data.error) || `Request failed (${resp.status})`);
    }
    return data;
  },
  get(path) { return this.req(path); },
  post(path, body) { return this.req(path, { method: "POST", body }); },
  put(path, body) { return this.req(path, { method: "PUT", body }); },
  del(path) { return this.req(path, { method: "DELETE" }); },
};
window.API = API;

const STATUS_META = {
  delivered_inbox: { label: "Delivered to inbox", cls: "badge-green" },
  delivered_spam: { label: "Delivered to spam", cls: "badge-amber" },
  delivered_unknown: { label: "Delivered, placement unknown", cls: "badge-amber" },
  smtp_accepted: { label: "SMTP accepted, awaiting confirmation", cls: "badge-blue" },
  bounced: { label: "Bounced", cls: "badge-red" },
  smtp_rejected: { label: "SMTP rejected", cls: "badge-red" },
  connection_failed: { label: "Connection failed", cls: "badge-red" },
  auth_failed: { label: "Authentication failed", cls: "badge-red" },
  timeout: { label: "Timeout", cls: "badge-red" },
  dns_failure: { label: "DNS failure", cls: "badge-red" },
  unknown_error: { label: "Unknown/error", cls: "badge-red" },
  queued: { label: "Queued", cls: "badge-gray" },
  running: { label: "Running", cls: "badge-purple" },
  paused: { label: "Paused", cls: "badge-amber" },
  deferred: { label: "Deferred", cls: "badge-amber" },
  completed: { label: "Completed", cls: "badge-green" },
  cancelled: { label: "Cancelled", cls: "badge-gray" },
  failed: { label: "Failed", cls: "badge-red" },
  healthy: { label: "Healthy", cls: "badge-green" },
  degraded: { label: "Degraded", cls: "badge-amber" },
  critical: { label: "Critical", cls: "badge-red" },
  active: { label: "In Warmup", cls: "badge-blue" },
  finished_warmup: { label: "Finished Warmup", cls: "badge-amber" },
  warmed_up: { label: "Warmed Up", cls: "badge-green" },
  untested: { label: "Untested", cls: "badge-gray" },
};

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function statusBadge(st) {
  const m = STATUS_META[st] || { label: st || "Unknown", cls: "badge-gray" };
  return `<span class="badge ${m.cls}">${esc(m.label)}</span>`;
}

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    return d.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  } catch {
    return String(iso).slice(0, 19);
  }
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString();
}

function fmtPct(v) {
  if (v === null || v === undefined || v === "") return "—";
  return `${Number(v).toFixed(1)}%`;
}

function toast(msg, type = "ok") {
  const c = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type === "err" ? "toast-err" : "toast-ok"}`;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function openDrawer(title, html) {
  document.getElementById("drawer-title").textContent = title;
  document.getElementById("drawer-body").innerHTML = html;
  document.getElementById("drawer-backdrop").classList.remove("hidden");
  document.getElementById("detail-drawer").classList.remove("hidden");
}

function closeDrawer() {
  document.getElementById("drawer-backdrop").classList.add("hidden");
  document.getElementById("detail-drawer").classList.add("hidden");
}

function authPill(label, val) {
  const v = String(val || "none").toLowerCase();
  let cls = "badge-gray";
  if (v === "pass" || v === "bestguesspass") cls = "badge-green";
  else if (v === "fail" || v === "permerror") cls = "badge-red";
  else if (v === "softfail" || v === "neutral" || v === "temperror") cls = "badge-amber";
  return `<span class="badge ${cls}" style="font-size:10.5px;padding:2px 7px;">${esc(label)}: ${esc(v)}</span>`;
}

const _VADE_CLEAN_SET = new Set(["clean", "legit", "ham", "ok", "white", "whitelisted", "none"]);
const _VADE_WARN_RE = /commercial|newsletter|marketing|social|notification|bulk|graymail|grey|\bpub\b|\bpce\b|\bmce\b|suspect|bounce|promo/i;
const _VADE_THREAT_RE = /phish|malware|ransom|malicious|fraud|scam|virus|trojan|blacklist|spam:high|\bdce\b/i;

function extractVadeSignals(ev) {
  if (!ev || typeof ev !== "object") return null;
  let score = (ev.vade_score !== null && ev.vade_score !== undefined && ev.vade_score !== "") ? Number(ev.vade_score) : null;
  if (score !== null && Number.isNaN(score)) score = null;
  let verdict = String(ev.vade_verdict || "").trim();
  let status = String(ev.vade_status || "").trim();
  let malware = String(ev.vade_malware || "").trim();
  let dom = String(ev.vade_dom || "").trim();
  let engine = String(ev.vade_engine || "").trim();

  const raw = String(ev.raw_headers || "");
  if (!engine && score === null && !verdict && !status && !malware && raw) {
    const getH = (name) => {
      const m = raw.match(new RegExp(`^${name}\\s*:\\s*([^\\r\\n]+)`, "im"));
      return m ? m[1].trim() : "";
    };
    const vsScore = getH("X-VadeSecure-Score");
    const vsVer = getH("X-VadeSecure-Verdict");
    const vsSt = getH("X-VadeSecure-Status");
    const vsMal = getH("X-VadeSecure-Malware");
    const vsDom = getH("X-VadeSecure-Dom");
    if (vsScore || vsVer || vsSt || vsMal) {
      engine = "VadeSecure";
      const mNum = vsScore.match(/-?\d+(?:\.\d+)?/);
      if (mNum) score = Math.round(Number(mNum[0]));
      verdict = vsVer;
      status = vsSt;
      malware = vsMal;
      dom = vsDom;
    } else {
      const rgVer = getH("X-RazorGate-Vade-Verdict");
      const rgCls = getH("X-RazorGate-Vade-Classification");
      if (rgVer || rgCls) {
        engine = "RazorGate-Vade";
        const mNum = rgVer.match(/-?\d+(?:\.\d+)?/);
        if (mNum) score = Math.round(Number(mNum[0]));
        const word = rgVer.replace(/-?\d+(?:\.\d+)?/g, "").trim();
        verdict = word || rgCls;
        status = rgCls || word;
      } else {
        const vrScore = getH("X-VR-SPAMSCORE");
        const vrState = getH("X-VR-SPAMSTATE");
        if (vrScore || vrState) {
          engine = "VadeRetro";
          const mNum = vrScore.match(/-?\d+(?:\.\d+)?/);
          if (mNum) score = Math.round(Number(mNum[0]));
          status = vrState;
          verdict = vrState.toLowerCase();
        }
      }
    }
  }

  if (!engine && score === null && !verdict && !status && !malware) return null;

  let level = String(ev.vade_level || "").trim().toLowerCase();
  if (!level) {
    const malLow = malware.toLowerCase();
    const verLow = verdict.toLowerCase();
    const stLow = status.toLowerCase();
    const comb = `${verLow} ${stLow}`;
    if (malLow && !_VADE_CLEAN_SET.has(malLow)) level = "threat";
    else if (_VADE_THREAT_RE.test(comb) || (score !== null && score >= 350)) level = "threat";
    else if (comb.includes("spam") || (score !== null && score >= 200)) level = "spam";
    else if (_VADE_WARN_RE.test(comb) || (score !== null && score >= 100)) level = "warn";
    else if (_VADE_CLEAN_SET.has(verLow) || _VADE_CLEAN_SET.has(stLow) || (score !== null && score < 100)) level = "clean";
    else level = "warn";
  }

  const tagWord = verdict || status || level || "vade";
  const groupKey = `${tagWord.toLowerCase()}|${score !== null ? score : "na"}`;
  const groupLabel = score !== null ? `Vade ${tagWord} (${score})` : `Vade ${tagWord}`;
  return { score, verdict, status, malware, dom, engine: engine || "VadeSecure", level, groupKey, groupLabel };
}

function vadeBadgeHtml(ev, compact = false) {
  const v = extractVadeSignals(ev);
  if (!v) return "";
  const cls = v.level === "clean" ? "badge-green" : (v.level === "warn" ? "badge-amber" : "badge-red");
  const tipLines = [
    v.engine,
    v.score !== null ? `X-VadeSecure-Score: ${v.score}` : "",
    v.verdict ? `X-VadeSecure-Verdict: ${v.verdict}` : "",
    v.status ? `X-VadeSecure-Status: ${v.status}` : "",
    v.malware ? `X-VadeSecure-Malware: ${v.malware}` : "",
  ].filter(Boolean).join("\n");

  const mainLabel = v.score !== null
    ? `Vade ${v.score}${v.verdict ? ` · ${v.verdict}` : ""}`
    : `Vade: ${v.verdict || v.status}`;
  let out = `<span class="badge ${cls}" style="font-size:10.5px;padding:2px 7px;" title="${esc(tipLines)}">${esc(mainLabel)}</span>`;
  if (!compact) {
    if (v.status && v.status.toLowerCase() !== String(v.verdict || "").toLowerCase()) {
      const stLow = v.status.toLowerCase();
      const stCls = _VADE_CLEAN_SET.has(stLow) ? "badge-green" : (_VADE_WARN_RE.test(stLow) ? "badge-amber" : "badge-red");
      out += ` <span class="badge ${stCls}" style="font-size:10.5px;padding:2px 7px;" title="X-VadeSecure-Status: ${esc(v.status)}">Status: ${esc(v.status)}</span>`;
    }
    if (v.malware) {
      const malOk = _VADE_CLEAN_SET.has(v.malware.toLowerCase());
      out += ` <span class="badge ${malOk ? "badge-green" : "badge-red"}" style="font-size:10.5px;padding:2px 7px;" title="X-VadeSecure-Malware: ${esc(v.malware)}">Malware: ${esc(v.malware)}</span>`;
    }
  }
  return out;
}

function sclBadgeHtml(ev) {
  if (!ev) return "";
  if (ev.scl !== null && ev.scl !== undefined && ev.scl !== "") {
    const n = Number(ev.scl);
    const cls = n <= 1 ? "badge-green" : (n <= 6 ? "badge-amber" : "badge-red");
    const extra = (ev.bcl !== null && ev.bcl !== undefined && ev.bcl !== "") ? ` · BCL ${ev.bcl}` : "";
    return `<span class="badge ${cls}" style="font-size:10.5px;padding:2px 7px;" title="Microsoft Spam Confidence Level (SCL ${n}${ev.sfv ? `, SFV: ${ev.sfv}` : ""})">SCL ${n}${extra}</span>`;
  }
  if (ev.spam_score && !extractVadeSignals(ev)) {
    return `<span class="badge badge-blue" style="font-size:10.5px;padding:2px 7px;" title="${esc(ev.spam_engine || "ISP Spam Score")}">Score ${esc(ev.spam_score)}</span>`;
  }
  return "";
}

async function openDeepHeaderAnalysis(itemId) {
  try {
    toast("Running deep header analysis...");
    const res = await API.get(`/api/tests/items/${itemId}/analyze-headers`);
    const a = res.analysis || {};
    const sig = a.spam_signals || {};
    const auth = a.auth || {};
    const idn = a.identities || {};
    const pl = a.placement || {};
    const findings = a.findings || [];
    const hops = a.hops || [];

    const scoreCls = (a.score ?? 0) >= 85 ? "badge-green" : ((a.score ?? 0) >= 60 ? "badge-amber" : "badge-red");
    const sclTxt = sig.scl !== null && sig.scl !== undefined ? `SCL ${sig.scl}` : (sig.spam_score ? `${sig.spam_engine || "ISP"}: ${sig.spam_score}` : "Not present (non-EOP)");
    const vadeSig = extractVadeSignals(sig);

    const html = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <span class="badge ${scoreCls}" style="font-size:13px;padding:4px 10px;">Deliverability Score: ${a.score ?? 0}/100 (Grade ${esc(a.grade || "-")})</span>
        ${statusBadge(pl.status || "delivered_unknown")}
        ${sclBadgeHtml(sig)}
        ${vadeBadgeHtml(sig)}
        ${a.critical_count ? `<span class="badge badge-red">${a.critical_count} Critical</span>` : ""}
        ${a.warn_count ? `<span class="badge badge-amber">${a.warn_count} Warning(s)</span>` : ""}
      </div>

      <div class="kv-grid">
        <div class="kv-item"><div class="kv-k">Spam Verdict / SCL</div><div class="kv-v mono">${esc(sclTxt)}${sig.sfv ? ` · SFV:${esc(sig.sfv)}` : ""}${sig.bcl !== null && sig.bcl !== undefined ? ` · BCL:${sig.bcl}` : ""}${sig.ff_dir ? ` · DIR:${esc(sig.ff_dir)}` : ""}</div></div>
        ${vadeSig ? `<div class="kv-item"><div class="kv-k">Vade Secure (${esc(vadeSig.engine)})</div><div class="kv-v mono">Score: <b>${vadeSig.score !== null ? vadeSig.score : "—"}</b> · Verdict: <b>${esc(vadeSig.verdict || "—")}</b> · Status: <b>${esc(vadeSig.status || "—")}</b>${vadeSig.malware ? ` · Malware: <b>${esc(vadeSig.malware)}</b>` : ""}</div></div>` : ""}
        <div class="kv-item"><div class="kv-k">Folder / Match</div><div class="kv-v mono">${esc(pl.folder || "—")} ${pl.gmail_tab ? `(${esc(pl.gmail_tab)})` : ""} · ${esc(pl.matched_by || "IMAP")}</div></div>
        <div class="kv-item"><div class="kv-k">From Domain</div><div class="kv-v mono">${esc(idn.from_domain || "—")}</div></div>
        <div class="kv-item"><div class="kv-k">Return-Path Domain</div><div class="kv-v mono">${esc(idn.return_path_domain || "—")} ${auth.spf_aligned ? `<span class="badge badge-green" style="font-size:10px;">Aligned</span>` : ""}</div></div>
        <div class="kv-item"><div class="kv-k">Authentication</div><div class="kv-v" style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">${authPill("SPF", auth.spf)} ${authPill("DKIM", auth.dkim)} ${authPill("DMARC", auth.dmarc)} ${auth.arc && auth.arc !== "none" ? authPill("ARC", auth.arc) : ""}</div></div>
        <div class="kv-item"><div class="kv-k">DKIM Signing Domain</div><div class="kv-v mono">${esc(auth.dkim_domain || "None")} ${auth.dkim_domain ? (auth.dkim_aligned ? `<span class="badge badge-green" style="font-size:10px;">Aligned</span>` : `<span class="badge badge-red" style="font-size:10px;">Misaligned!</span>`) : ""}</div></div>
        ${sig.connecting_ip || sig.ptr ? `<div class="kv-item"><div class="kv-k">Connecting IP / PTR</div><div class="kv-v mono">${esc(sig.connecting_ip || "—")} ${sig.ptr ? `(${esc(sig.ptr)})` : ""}</div></div>` : ""}
        <div class="kv-item"><div class="kv-k">Message-ID</div><div class="kv-v mono" style="font-size:11px;">${esc(idn.message_id || "—")}</div></div>
      </div>

      <div class="form-group">
        <label>Diagnostic Findings &amp; What to Fix (${findings.length})</label>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${findings.map((f) => {
            const borderCol = f.level === "critical" ? "var(--danger)" : (f.level === "warn" ? "var(--warning)" : (f.level === "good" ? "var(--success)" : "var(--info)"));
            const bcls = f.level === "critical" ? "badge-red" : (f.level === "warn" ? "badge-amber" : (f.level === "good" ? "badge-green" : "badge-blue"));
            return `
              <div style="border:1px solid var(--border);border-left:4px solid ${borderCol};border-radius:8px;padding:9px 11px;background:var(--bg-input);">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
                  <span class="badge ${bcls}" style="font-size:10px;text-transform:uppercase;">${esc(f.level)}</span>
                  <span class="badge badge-gray" style="font-size:10px;">${esc(f.area)}</span>
                  <b style="font-size:12.5px;">${esc(f.title)}</b>
                </div>
                <div style="font-size:12px;color:var(--text-muted);">${esc(f.detail)}</div>
                ${f.fix ? `<div style="font-size:12px;margin-top:4px;color:var(--info);"><b>Fix:</b> ${esc(f.fix)}</div>` : ""}
              </div>
            `;
          }).join("")}
        </div>
      </div>

      ${hops.length ? `
        <div class="form-group">
          <label>Received Routing Hops (${hops.length})</label>
          <div class="table-wrap"><table>
            <thead><tr><th>#</th><th>From</th><th>By</th><th>IP</th><th>TLS</th></tr></thead>
            <tbody>
              ${hops.map((h) => `
                <tr>
                  <td>${esc(h.hop)}</td>
                  <td class="mono" style="font-size:11px;">${esc(h.from || "—")}</td>
                  <td class="mono" style="font-size:11px;">${esc(h.by || "—")}</td>
                  <td class="mono" style="font-size:11px;">${esc(h.ip || "—")}</td>
                  <td><span class="badge ${h.tls === "Yes" ? "badge-green" : "badge-amber"}" style="font-size:10px;">${esc(h.protocol)} (${esc(h.tls)})</span></td>
                </tr>
              `).join("")}
            </tbody>
          </table></div>
        </div>` : ""}

      ${a.raw_headers ? `
        <div class="form-group">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
            <label style="margin:0;">Raw Received Headers</label>
            <button class="btn btn-ghost btn-sm" id="deep-copy-raw">Copy Raw Headers</button>
          </div>
          <div class="log-pre" style="max-height:260px;">${esc(a.raw_headers)}</div>
        </div>` : ""}
    `;
    openDrawer(`Deep Header Analysis — ${res.test_uid || ("Item #" + itemId)}`, html);
    document.getElementById("deep-copy-raw")?.addEventListener("click", () => copyTextToClipboard(a.raw_headers || "", "Raw headers copied."));
  } catch (err) {
    toast(err.message, "err");
  }
}

function copyTextToClipboard(text, label = "Copied to clipboard.") {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(label)).catch(() => toast("Copy failed", "err"));
  } else {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast(label);
  }
}

window._healthCache = { ips: {}, domains: {} };

function healthBadgeHtml(kind, key) {
  const rec = kind === "ip" ? window._healthCache.ips[key] : window._healthCache.domains[key];
  if (!rec) return "";
  const sev = rec.severity || "gray";
  const cls = sev === "green" ? "badge-green" : (sev === "red" ? "badge-red" : (sev === "yellow" ? "badge-amber" : "badge-gray"));
  const safeKey = String(key).replace(/'/g, "\\'");
  return `<span class="badge ${cls}" style="cursor:pointer;font-size:10.5px;padding:2px 7px;" title="${esc(rec.summary || "")} (click for full DNS/RBL report)" onclick="event.preventDefault();event.stopPropagation();openHealthDetailDrawer('${kind}','${safeKey}')">${esc(rec.summary || rec.status)}</span>`;
}

function openHealthDetailDrawer(kind, key) {
  const rec = kind === "ip" ? window._healthCache.ips[key] : window._healthCache.domains[key];
  if (!rec) return toast("No health report cached yet for " + key, "err");

  if (kind === "ip") {
    const sevCls = rec.severity === "green" ? "badge-green" : (rec.severity === "red" ? "badge-red" : "badge-amber");
    const rbls = rec.rbls || [];
    const html = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
        <span class="badge ${sevCls}">${esc(rec.summary)}</span>
        <span class="mono" style="color:var(--text-muted);">IPv${rec.ip_version || 4}</span>
        ${rec.cached ? `<span class="badge badge-gray">Cached (10m)</span>` : ""}
      </div>
      <div class="kv-grid">
        <div class="kv-item"><div class="kv-k">IP Address</div><div class="kv-v mono">${esc(rec.ip)}</div></div>
        <div class="kv-item"><div class="kv-k">rDNS / PTR</div><div class="kv-v mono">${esc(rec.ptr || "Missing")}</div></div>
        <div class="kv-item"><div class="kv-k">Forward-Confirmed rDNS</div><div class="kv-v">${rec.fcrdns_ok ? `<span class="badge badge-green">PASS</span>` : `<span class="badge badge-amber">FAIL / Missing</span>`}</div></div>
        <div class="kv-item"><div class="kv-k">Listed Count</div><div class="kv-v">${(rec.listed_on || []).length} blacklist(s)</div></div>
      </div>
      ${rbls.length ? `
        <div class="form-group">
          <label>DNSBL / RBL Blacklist Checks</label>
          <div class="table-wrap"><table>
            <thead><tr><th>Blacklist</th><th>Zone</th><th>Status</th><th>Details</th></tr></thead>
            <tbody>
              ${rbls.map((r) => {
                const bcls = r.listed ? "badge-red" : (r.status === "clean" ? "badge-green" : "badge-amber");
                return `<tr>
                  <td><b>${esc(r.label)}</b></td>
                  <td class="mono" style="font-size:11.5px;">${esc(r.zone)}</td>
                  <td><span class="badge ${bcls}">${esc(r.status)}</span></td>
                  <td class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc(r.note)}</td>
                </tr>`;
              }).join("")}
            </tbody>
          </table></div>
        </div>` : `<div class="alert alert-info">IPv4 RBL queries apply to IPv4 addresses; rDNS/FCrDNS was checked for this IPv6 address.</div>`}
    `;
    openDrawer(`IP Health & Blacklists — ${rec.ip}`, html);
  } else {
    const sevCls = rec.severity === "green" ? "badge-green" : (rec.severity === "red" ? "badge-red" : "badge-amber");
    const spf = rec.spf || {};
    const dkim = rec.dkim || {};
    const dmarc = rec.dmarc || {};
    const mx = rec.mx || {};
    const html = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
        <span class="badge ${sevCls}">${esc(rec.summary)}</span>
        ${rec.cached ? `<span class="badge badge-gray">Cached (10m)</span>` : ""}
      </div>
      <div class="kv-grid">
        <div class="kv-item"><div class="kv-k">SPF</div><div class="kv-v">${spf.ok ? `<span class="badge badge-green">${esc(spf.note)}</span>` : `<span class="badge badge-red">${esc(spf.note || "Missing")}</span>`}</div></div>
        <div class="kv-item"><div class="kv-k">DKIM</div><div class="kv-v">${dkim.ok ? `<span class="badge badge-green">${esc(dkim.note)}</span>` : `<span class="badge badge-amber">${esc(dkim.note || "Not found")}</span>`}</div></div>
        <div class="kv-item"><div class="kv-k">DMARC</div><div class="kv-v">${dmarc.ok ? `<span class="badge badge-green">${esc(dmarc.note)}</span>` : `<span class="badge badge-amber">${esc(dmarc.note || "Missing")}</span>`}</div></div>
        <div class="kv-item"><div class="kv-k">MX</div><div class="kv-v">${mx.ok ? `<span class="badge badge-green">${esc(mx.note)}</span>` : `<span class="badge badge-amber">Missing</span>`}</div></div>
      </div>
      ${spf.record ? `<div class="form-group"><label>SPF Record (${spf.lookups || 0}/10 DNS lookups)</label><div class="log-pre">${esc(spf.record)}</div></div>` : ""}
      ${dmarc.record ? `<div class="form-group"><label>DMARC Record (_dmarc.${esc(rec.domain)})</label><div class="log-pre">${esc(dmarc.record)}</div></div>` : ""}
      ${(dkim.selectors || []).length ? `<div class="form-group"><label>Detected DKIM Selector(s)</label><div class="log-pre">${dkim.selectors.map((s) => `${esc(s.selector)}._domainkey.${esc(rec.domain)}\n${esc(s.record)}`).join("\n\n")}</div></div>` : ""}
      ${(mx.records || []).length ? `<div class="form-group"><label>MX Records</label><div class="log-pre">${esc(mx.records.join("\n"))}</div></div>` : ""}
    `;
    openDrawer(`Domain DNS Health — ${rec.domain}`, html);
  }
}

async function openTestItemDetail(itemId, focusHeaders = false) {
  try {
    const res = await API.get(`/api/tests/items/${itemId}`);
    const it = res.item;
    const ev = it.mailbox_evidence || {};
    const rawHdrs = ev.raw_headers || "";
    const hops = Array.isArray(ev.received_hops) ? ev.received_hops : [];
    const tabBadge = ev.gmail_tab ? `<span class="badge ${ev.gmail_tab === "Primary" ? "badge-green" : (ev.gmail_tab === "Spam" ? "badge-red" : "badge-amber")}">${esc(ev.gmail_tab)}</span>` : "";

    const html = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        ${statusBadge(it.status)}
        ${tabBadge}
        ${it.header_variant ? `<span class="badge badge-purple">Header: ${esc(it.header_variant)}</span>` : ""}
        <span class="mono" style="color:var(--text-muted);">${esc(it.test_uid)}</span>
        ${it.run_id ? `<button type="button" class="btn btn-primary btn-sm" style="margin-left:auto;padding:3px 10px;font-size:11.5px;font-weight:700;" data-run-id="${Number(it.run_id)}" data-hv="${esc(it.header_variant || "")}" onclick="sendPulseConfigToMainApp({ run_id: Number(this.dataset.runId), header_variant: this.dataset.hv || '', use_inboxed_filter: true }, this)">&#128640; Send to Main App</button>` : ""}
      </div>
      <div class="kv-grid">
        <div class="kv-item"><div class="kv-k">Server</div><div class="kv-v">${esc(it.server_name)} (${esc(it.server_ip)})</div></div>
        <div class="kv-item"><div class="kv-k">VMTA</div><div class="kv-v mono">${esc(it.vmta_name)} <span class="badge badge-gray">${esc(it.vmta_type)}</span></div></div>
        <div class="kv-item"><div class="kv-k">Sending IP</div><div class="kv-v mono">${esc(it.sending_ip)}</div></div>
        <div class="kv-item"><div class="kv-k">Route Type</div><div class="kv-v">${esc(it.route_type)}</div></div>
        <div class="kv-item"><div class="kv-k">SMTP User / Domain</div><div class="kv-v mono">${esc(it.smtp_user || it.sending_domain)}</div></div>
        <div class="kv-item"><div class="kv-k">Destination Mailbox</div><div class="kv-v mono">${esc(it.destination_email)} (${esc(it.destination_provider)})</div></div>
        <div class="kv-item"><div class="kv-k">Started</div><div class="kv-v">${fmtDate(it.started_at || it.created_at)}</div></div>
        <div class="kv-item"><div class="kv-k">Completed</div><div class="kv-v">${fmtDate(it.completed_at)}</div></div>
        <div class="kv-item"><div class="kv-k">SMTP Code / Enhanced</div><div class="kv-v mono">${esc(it.smtp_code || "—")} / ${esc(it.enhanced_status_code || "—")}</div></div>
        <div class="kv-item"><div class="kv-k">Retries / PMTA Record</div><div class="kv-v">${it.retry_count || 0} retries · Record: ${esc(it.pmta_record_type || "none")}</div></div>
      </div>

      ${it.mailbox_verified ? `
        <div class="card" style="padding:12px 14px;margin-bottom:14px;background:var(--bg-input);" id="drawer-imap-section">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <b style="font-size:13px;">Mailbox Placement &amp; Authentication</b>
            <span style="font-size:11.5px;color:var(--text-muted);">Folder: <b class="mono">${esc(it.mailbox_folder)}</b> · Matched via ${esc(ev.matched_by || "IMAP")}</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;align-items:center;">
            ${sclBadgeHtml(ev)}
            ${vadeBadgeHtml(ev)}
            ${authPill("SPF", ev.spf)}
            ${authPill("DKIM", ev.dkim)}
            ${ev.dkim_domain ? `<span class="badge badge-gray" style="font-size:10.5px;">d=${esc(ev.dkim_domain)}</span>` : ""}
            ${authPill("DMARC", ev.dmarc)}
            ${ev.x_mailer ? `<span class="badge badge-amber" style="font-size:10.5px;">X-Mailer: ${esc(ev.x_mailer)}</span>` : ""}
            <div style="margin-left:auto;display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 8px;font-size:11px;" onclick="openPulseEmailInspect(${it.id}, 'header')">View Header</button>
              <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 8px;font-size:11px;" onclick="openPulseEmailInspect(${it.id}, 'body')">View Body</button>
              <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 8px;font-size:11px;" onclick="openPulseEmailInspect(${it.id}, 'source')">View Full Source</button>
              <button type="button" class="btn btn-primary btn-sm" style="padding:2px 9px;font-size:11px;" onclick="openDeepHeaderAnalysis(${it.id})">Deep Analyze Header</button>
            </div>
          </div>
          ${(() => {
            const v = extractVadeSignals(ev);
            if (!v) return "";
            const lcls = v.level === "clean" ? "var(--success)" : (v.level === "warn" ? "var(--warning)" : "var(--danger)");
            return `<div class="kv-grid" style="margin-bottom:10px;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));border-left:3px solid ${lcls};padding-left:8px;">
              <div class="kv-item"><div class="kv-k">Vade Score</div><div class="kv-v mono"><b>${v.score !== null ? v.score : "—"}</b></div></div>
              <div class="kv-item"><div class="kv-k">Vade Verdict</div><div class="kv-v mono"><b>${esc(v.verdict || "—")}</b></div></div>
              <div class="kv-item"><div class="kv-k">Vade Status</div><div class="kv-v mono"><b>${esc(v.status || "—")}</b></div></div>
              <div class="kv-item"><div class="kv-k">Vade Malware</div><div class="kv-v mono"><b>${esc(v.malware || "—")}</b></div></div>
            </div>`;
          })()}
          ${ev.authentication_results ? `<div class="form-group" style="margin-bottom:8px;"><label>Authentication-Results</label><div class="log-pre" style="max-height:110px;">${esc(ev.authentication_results)}</div></div>` : ""}
          ${hops.length ? `<div class="form-group" style="margin-bottom:8px;"><label>Received Hops (${hops.length})</label><div class="log-pre" style="max-height:130px;">${hops.map((h, i) => `[${i + 1}] ${esc(h)}`).join("\n")}</div></div>` : ""}
          ${rawHdrs ? `
            <div class="form-group" style="margin-bottom:0;">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
                <label style="margin:0;">Full Raw Received Headers</label>
                <button class="btn btn-ghost btn-sm" id="drawer-copy-raw-hdrs">Copy Raw Headers</button>
              </div>
              <div class="log-pre" style="max-height:320px;">${esc(rawHdrs)}</div>
            </div>` : `<div class="log-pre">${esc(JSON.stringify(ev, null, 2))}</div>`}
        </div>` : ""}

      <div class="form-group"><label>Message-ID</label><div class="log-pre">${esc(ev.message_id || it.message_id || "—")}</div></div>
      ${it.sent_subject ? `<div class="form-group"><label>Rendered Subject</label><div class="log-pre">${esc(it.sent_subject)}</div></div>` : ""}
      ${it.bounce_category || it.bounce_reason || it.dsn_raw ? `
        <div class="form-group">
          <label>Bounce &amp; Remote DSN Diagnostics (${esc(it.bounce_type || "—")} · ${esc(it.bounce_category || "—")})</label>
          <div class="log-pre">${esc(it.dsn_raw || it.remote_server_response || it.bounce_reason)}</div>
        </div>` : ""}
      <div class="form-group"><label>SMTP Transaction Log</label><div class="log-pre">${esc(it.smtp_transaction_log || it.smtp_response || "No transaction trace recorded.")}</div></div>
      ${it.error_log ? `<div class="form-group"><label>Error Log</label><div class="log-pre">${esc(it.error_log)}</div></div>` : ""}
    `;
    openDrawer(`Test ${it.test_uid}`, html);
    const copyBtn = document.getElementById("drawer-copy-raw-hdrs");
    if (copyBtn) copyBtn.onclick = () => copyTextToClipboard(rawHdrs, "Raw received headers copied.");
    if (focusHeaders) {
      document.getElementById("drawer-imap-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (err) {
    toast(err.message, "err");
  }
}

async function sendPulseConfigToMainApp(payload = {}, triggerBtn = null) {
  const prevText = triggerBtn ? triggerBtn.innerHTML : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Sending to Main App…";
  }
  // Open target tab synchronously inside click handler so browser popup blockers never intercept it
  let win = null;
  try {
    win = window.open("about:blank", "_blank");
    if (win && win.document) {
      win.document.title = "Loading Main App Send Page…";
      win.document.body.innerHTML =
        '<div style="font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;height:100vh;display:flex;align-items:center;justify-content:center;margin:0;">' +
        '<div style="text-align:center;"><div style="font-size:18px;font-weight:700;margin-bottom:8px;">&#128640; Transferring PMTA Pulse config to Main App Send Page…</div>' +
        '<div style="font-size:13px;color:#94a3b8;">Headers, Body, Subject, Encodings, Offer &amp; Redirect Domains</div></div></div>';
    }
  } catch (_) {
    win = null;
  }

  try {
    const res = await API.post("/api/send-to-main-app", payload || {});
    if (!res || !res.draft_id) {
      throw new Error((res && res.error) || "Failed to transfer config to Main App");
    }
    const fallbackBase = location.hostname.endsWith(".aurasmartmail.site")
      ? "https://aurasmartmail.site"
      : `${location.protocol}//${location.hostname}:3001`;
    const base = String(res.main_app_public_url || fallbackBase).replace(/\/+$/, "");
    const targetUrl = `${base}/?pulse_draft=${encodeURIComponent(res.draft_id)}#send-page`;
    if (win && !win.closed) {
      win.location.href = targetUrl;
    } else {
      window.open(targetUrl, "_blank");
    }
    const s = res.summary || {};
    const parts = [];
    if (s.has_headers) parts.push("Headers");
    if (s.has_body) parts.push("Body");
    if (s.has_subject) parts.push("Subject");
    if (s.offer_id) parts.push(`Offer #${s.offer_id}`);
    if (s.redirect_count) parts.push(`${s.redirect_count} Inboxed Redirect(s)` + (s.stripped_spam_redirects ? ` (${s.stripped_spam_redirects} spam stripped)` : ""));
    if (s.server_count) parts.push(`${s.server_count} Server(s)`);
    if (s.filter_domain_count) parts.push(`${s.filter_domain_count} Inboxed Domain(s)`);
    toast(`Opened Main App Send Page (${parts.join(" · ") || "Config transferred"})!`);
    return res;
  } catch (err) {
    try { if (win && !win.closed) win.close(); } catch (_) {}
    toast(err.message || "Failed to send config to Main App", "err");
    return null;
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.innerHTML = prevText;
    }
  }
}
window.sendPulseConfigToMainApp = sendPulseConfigToMainApp;
