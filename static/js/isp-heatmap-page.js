/* PMTA Pulse — ISP Placement History Heatmap & ISP Spotlight (Best From/Redirect Domains & TLD Extensions) */
(function () {
  "use strict";

  const st = {
    days: 30,
    groupBy: "redirects", // 'redirects' | 'senders' | 'from_ext' | 'redir_ext' | 'servers'
    ispFilter: "all",     // 'all' or specific ISP like 'telia.com'
    search: "",
    isps: [],
    allIsps: [],
    rows: [],
    spotlight: null,
    loading: false,
  };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function cellStyle(pct) {
    if (pct >= 80) return "background:rgba(16,185,129,0.20);color:#10b981;border:1px solid rgba(16,185,129,0.38);";
    if (pct >= 45) return "background:rgba(245,158,11,0.20);color:#f59e0b;border:1px solid rgba(245,158,11,0.38);";
    return "background:rgba(239,68,68,0.20);color:#ef4444;border:1px solid rgba(239,68,68,0.38);";
  }

  window.PagesIspHeatmap = {
    async render(container) {
      async function load() {
        st.loading = true;
        paint();
        try {
          const qs = new URLSearchParams({
            days: String(st.days),
            group_by: st.groupBy,
            isp: st.ispFilter,
          });
          const r = await API.get(`/api/analytics/isp-heatmap?${qs.toString()}`);
          if (r.mode === "isp_spotlight") {
            st.spotlight = r;
            st.allIsps = r.isps || st.allIsps;
          } else {
            st.spotlight = null;
            st.isps = r.isps || [];
            st.allIsps = r.all_isps || r.isps || [];
            st.rows = r.rows || [];
          }
        } catch (err) {
          toast(err.message || "Failed to load ISP heatmap", "err");
          st.rows = [];
          st.spotlight = null;
        } finally {
          st.loading = false;
          paint();
        }
      }

      function renderLeaderboardCard(title, subtitle, items, showDomainsCol, cardKey) {
        const q = (st.search || "").trim().toLowerCase();
        const filtered = (items || []).filter((it) => !q || String(it.name || "").toLowerCase().includes(q));
        const winners = filtered.filter((it) => it.pct >= 80).map((it) => it.name);

        const bodyHtml = !filtered.length
          ? `<tr><td colspan="${showDomainsCol ? 5 : 4}" style="text-align:center;padding:18px;color:var(--text-muted);">No verified data for this ISP in the last ${st.days}d.</td></tr>`
          : filtered.map((it, idx) => `
              <tr>
                <td style="font-family:monospace;font-weight:700;">
                  <span style="color:var(--text-muted);font-weight:500;margin-right:5px;">#${idx + 1}</span>${esc(it.name)}
                </td>
                <td style="text-align:center;">
                  <span style="padding:2px 8px;border-radius:999px;font-family:monospace;font-weight:800;font-size:11.5px;${cellStyle(it.pct)}">${Math.round(it.pct)}%</span>
                </td>
                <td style="text-align:center;font-family:monospace;font-size:12px;">
                  <span style="color:#10b981;font-weight:700;">${it.inbox}I</span> / <span style="color:#ef4444;font-weight:700;">${it.spam}S</span>
                </td>
                ${showDomainsCol ? `<td style="text-align:center;font-family:monospace;font-size:12px;">${it.domains_tested} dom</td>` : ""}
                <td style="text-align:center;font-family:monospace;font-size:12px;color:var(--text-muted);">${it.avg_scl != null ? "SCL " + esc(it.avg_scl) : "—"}</td>
              </tr>`).join("");

        return `
          <div class="card" style="min-width:0;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div>
                <h3 style="margin:0;font-size:14.5px;">${title}</h3>
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${subtitle}</div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-hm-copy-board="${cardKey}" data-hm-copy-list="${esc(winners.join("\n"))}">📋 Copy ≥80% (${winners.length})</button>
            </div>
            <div style="overflow-x:auto;max-height:360px;overflow-y:auto;">
              <table class="data-table" style="width:100%;">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th style="text-align:center;">Inbox %</th>
                    <th style="text-align:center;">I / S</th>
                    ${showDomainsCol ? `<th style="text-align:center;">Domains</th>` : ""}
                    <th style="text-align:center;">Avg SCL</th>
                  </tr>
                </thead>
                <tbody>${bodyHtml}</tbody>
              </table>
            </div>
          </div>`;
      }

      function paint() {
        const ispOpts = `<option value="all"${st.ispFilter === "all" ? " selected" : ""}>All ISPs (Full Matrix)</option>` +
          (st.allIsps || []).map((isp) =>
            `<option value="${esc(isp)}"${st.ispFilter === isp ? " selected" : ""}>${esc(isp)}</option>`
          ).join("");

        const ispPillsHtml = (st.allIsps || []).length
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">
              <span style="font-size:12px;font-weight:700;color:var(--text-muted);">Filter by ISP:</span>
              <button type="button" class="btn btn-sm ${st.ispFilter === "all" ? "btn-primary" : "btn-ghost"}" data-hm-isp="all">All ISPs</button>
              ${st.allIsps.map((isp) =>
                `<button type="button" class="btn btn-sm ${st.ispFilter === isp ? "btn-primary" : "btn-ghost"}" data-hm-isp="${esc(isp)}">${esc(isp)}</button>`
              ).join("")}
            </div>`
          : "";

        let mainBodyHtml = "";
        let headerActionHtml = "";

        if (st.loading) {
          mainBodyHtml = `<div class="card" style="text-align:center;padding:32px;color:var(--text-muted);">Loading placement analytics…</div>`;
        } else if (st.ispFilter !== "all" && st.spotlight) {
          const sp = st.spotlight;
          const sum = sp.isp_summary || {};
          headerActionHtml = `<button type="button" class="btn btn-ghost btn-sm" data-hm-isp="all">← Back to All-ISPs Matrix</button>`;
          mainBodyHtml = `
            <div class="card" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
              <div>
                <div style="font-size:15px;font-weight:800;">🎯 ISP Spotlight: <span style="color:var(--accent,#2563eb);">${esc(sp.isp)}</span> (Last ${st.days}d)</div>
                <div style="font-size:12.5px;color:var(--text-muted);margin-top:2px;">
                  Ranked best → worst by Inbox % and Inbox volume across From Domains, Redirect Domains, and both Domain Extensions (.tld).
                </div>
              </div>
              <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-family:monospace;font-size:12.5px;">
                <span style="padding:4px 10px;border-radius:999px;font-weight:800;${cellStyle(sum.inbox_pct || 0)}">${Math.round(sum.inbox_pct || 0)}% Inbox</span>
                <span><strong style="color:#10b981;">${sum.inbox || 0}</strong> Inbox / <strong style="color:#ef4444;">${sum.spam || 0}</strong> Spam</span>
                ${sum.avg_scl != null ? `<span>Avg SCL: <strong>${esc(sum.avg_scl)}</strong></span>` : ""}
              </div>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:14px;">
              ${renderLeaderboardCard("🏆 Best From (Sending) Domains", `Top sending domains inboxing on ${sp.isp}`, sp.best_from_domains, false, "from_doms")}
              ${renderLeaderboardCard("🏆 Best Redirect Domains", `Top redirect domains inboxing on ${sp.isp}`, sp.best_redirect_domains, false, "redir_doms")}
              ${renderLeaderboardCard("🌐 Best From Domain Extensions (.tld)", `Top sending domain TLDs on ${sp.isp}`, sp.best_from_exts, true, "from_exts")}
              ${renderLeaderboardCard("🌐 Best Redirect Domain Extensions (.tld)", `Top redirect domain TLDs on ${sp.isp}`, sp.best_redirect_exts, true, "redir_exts")}
            </div>
          `;
        } else {
          const q = (st.search || "").trim().toLowerCase();
          const filtered = (st.rows || []).filter((r) => !q || String(r.entity || "").toLowerCase().includes(q));
          const winners = filtered.filter((r) => r.overall_pct >= 80).map((r) => r.entity);
          const rowLabels = {
            redirects: "Redirect Domain",
            senders: "From (Sending) Domain",
            from_ext: "From Domain Ext (.tld)",
            redir_ext: "Redirect Domain Ext (.tld)",
            servers: "Server / IP",
          };
          const rowLabel = rowLabels[st.groupBy] || "Entity";
          headerActionHtml = `<button type="button" class="btn btn-primary btn-sm" id="hm-copy-winners">📋 Copy ≥80% Winners (${winners.length})</button>`;

          const headCols = st.isps.map((isp) =>
            `<th style="text-align:center;white-space:nowrap;">
              <button type="button" data-hm-isp="${esc(isp)}" title="Click to open ISP Spotlight for ${esc(isp)}" style="background:none;border:none;color:inherit;font:inherit;font-weight:700;cursor:pointer;text-decoration:underline dotted;padding:2px 4px;">${esc(isp)}</button>
            </th>`
          ).join("");

          const bodyRows = !filtered.length
            ? `<tr><td colspan="${st.isps.length + 2}" style="text-align:center;padding:28px;color:var(--text-muted);">No verified Inbox/Spam test items found in the last ${st.days} days for this grouping.</td></tr>`
            : filtered.map((r) => {
                const cells = st.isps.map((isp) => {
                  const c = r.cells && r.cells[isp];
                  if (!c) return `<td style="text-align:center;color:var(--text-muted);font-size:11.5px;">—</td>`;
                  return `<td style="padding:4px;text-align:center;">
                    <button type="button" class="hm-cell-btn" data-ent="${esc(r.entity)}" data-isp="${esc(isp)}" data-inb="${c.inbox}" data-spm="${c.spam}" data-scl="${c.avg_scl ?? ''}" data-at="${esc(c.last_at || '')}"
                      style="width:100%;min-width:56px;padding:5px 6px;border-radius:7px;font-family:monospace;font-weight:800;font-size:12px;cursor:pointer;${cellStyle(c.pct)}">
                      ${Math.round(c.pct)}%
                    </button>
                  </td>`;
                }).join("");
                return `
                  <tr>
                    <td style="font-family:monospace;font-weight:700;white-space:nowrap;">${esc(r.entity)}</td>
                    <td style="text-align:center;white-space:nowrap;">
                      <span style="padding:2px 8px;border-radius:999px;font-family:monospace;font-weight:800;font-size:11.5px;${cellStyle(r.overall_pct)}">${Math.round(r.overall_pct)}%</span>
                      <div style="font-size:10.5px;color:var(--text-muted);">${r.inbox}I / ${r.spam}S</div>
                    </td>
                    ${cells}
                  </tr>`;
              }).join("");

          mainBodyHtml = `
            <div class="card">
              <div id="hm-detail-bar" style="margin-bottom:10px;padding:8px 12px;border-radius:8px;border:1px solid var(--border);font-size:12.5px;color:var(--text-muted);">
                Click any <strong>ISP pill / column header</strong> above to open its Best From Domains, Redirect Domains &amp; Extensions leaderboard — or click any cell below for exact Inbox/Spam &amp; SCL details.
              </div>
              <div style="overflow-x:auto;">
                <table class="data-table" style="width:100%;">
                  <thead>
                    <tr>
                      <th>${rowLabel}</th>
                      <th style="text-align:center;">Overall</th>
                      ${headCols}
                    </tr>
                  </thead>
                  <tbody>${bodyRows}</tbody>
                </table>
              </div>
            </div>`;
        }

        container.innerHTML = `
          <div class="card" style="margin-bottom:14px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
              <div>
                <h2 style="margin:0;font-size:17px;">📊 ISP Placement History Heatmap &amp; Best Domains/Extensions</h2>
                <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px;">Compare Inbox % across all ISPs or select any ISP to see the best <strong>From Domains, Redirect Domains, From Extensions (.tld) &amp; Redirect Extensions (.tld)</strong>.</div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <select id="hm-isp-sel" style="padding:6px 10px;border-radius:7px;font-weight:600;">${ispOpts}</select>
                ${headerActionHtml}
              </div>
            </div>

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <div style="display:flex;gap:6px;flex-wrap:wrap;${st.ispFilter !== "all" ? "opacity:0.55;" : ""}">
                <button type="button" class="btn btn-sm ${st.groupBy === "redirects" ? "btn-primary" : "btn-ghost"}" data-hm-grp="redirects">Redirect Domains</button>
                <button type="button" class="btn btn-sm ${st.groupBy === "senders" ? "btn-primary" : "btn-ghost"}" data-hm-grp="senders">From Domains</button>
                <button type="button" class="btn btn-sm ${st.groupBy === "redir_ext" ? "btn-primary" : "btn-ghost"}" data-hm-grp="redir_ext">Redirect Ext (.tld)</button>
                <button type="button" class="btn btn-sm ${st.groupBy === "from_ext" ? "btn-primary" : "btn-ghost"}" data-hm-grp="from_ext">From Ext (.tld)</button>
                <button type="button" class="btn btn-sm ${st.groupBy === "servers" ? "btn-primary" : "btn-ghost"}" data-hm-grp="servers">Servers / IPs</button>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                ${[7, 14, 30, 90].map((d) =>
                  `<button type="button" class="btn btn-sm ${st.days === d ? "btn-primary" : "btn-ghost"}" data-hm-days="${d}">${d}d</button>`
                ).join("")}
                <input type="text" id="hm-search" value="${esc(st.search)}" placeholder="Search domain or .ext…" style="width:185px;padding:6px 10px;" />
              </div>
            </div>
            ${ispPillsHtml}
          </div>

          ${mainBodyHtml}
        `;

        container.querySelector("#hm-isp-sel")?.addEventListener("change", (e) => { st.ispFilter = e.target.value || "all"; load(); });
        container.querySelectorAll("[data-hm-isp]").forEach((b) => b.addEventListener("click", () => { st.ispFilter = b.dataset.hmIsp || "all"; load(); }));
        container.querySelectorAll("[data-hm-grp]").forEach((b) => b.addEventListener("click", () => { st.groupBy = b.dataset.hmGrp; st.ispFilter = "all"; load(); }));
        container.querySelectorAll("[data-hm-days]").forEach((b) => b.addEventListener("click", () => { st.days = Number(b.dataset.hmDays); load(); }));
        container.querySelector("#hm-search")?.addEventListener("input", (e) => { st.search = e.target.value; paint(); });
        container.querySelector("#hm-copy-winners")?.addEventListener("click", async () => {
          const q = (st.search || "").trim().toLowerCase();
          const list = (st.rows || []).filter((r) => (!q || r.entity.toLowerCase().includes(q)) && r.overall_pct >= 80).map((r) => r.entity);
          if (!list.length) return toast("No ≥80% winners in current view.", "err");
          try { await navigator.clipboard.writeText(list.join("\n")); toast(`Copied ${list.length} winning item(s)!`); }
          catch (_) { toast(`Winners: ${list.length}`); }
        });
        container.querySelectorAll("[data-hm-copy-board]").forEach((b) => b.addEventListener("click", async () => {
          const txt = b.getAttribute("data-hm-copy-list") || "";
          if (!txt.trim()) return toast("No ≥80% winners in this board.", "err");
          const cnt = txt.split("\n").length;
          try { await navigator.clipboard.writeText(txt); toast(`Copied ${cnt} winning item(s)!`); }
          catch (_) { toast(`Winners: ${cnt}`); }
        }));
        container.querySelectorAll(".hm-cell-btn").forEach((b) => b.addEventListener("click", () => {
          const bar = container.querySelector("#hm-detail-bar");
          if (!bar) return;
          const sclTxt = b.dataset.scl ? ` · Avg SCL: <strong>${esc(b.dataset.scl)}</strong>` : "";
          const atTxt = b.dataset.at ? ` · Last tested: ${esc(new Date(b.dataset.at).toLocaleString())}` : "";
          bar.innerHTML = `<strong>${esc(b.dataset.ent)}</strong> on <strong>${esc(b.dataset.isp)}</strong> (last ${st.days}d): <span style="color:#10b981;font-weight:700;">${esc(b.dataset.inb)} Inbox</span> / <span style="color:#ef4444;font-weight:700;">${esc(b.dataset.spm)} Spam</span>${sclTxt}${atTxt}`;
        }));
      }

      await load();
    },
  };
})();
