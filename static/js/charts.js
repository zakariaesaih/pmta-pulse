/* Chart.js visualizers for Dashboard */

const Charts = {
  instances: {},

  destroyAll() {
    Object.values(this.instances).forEach((ch) => { try { ch.destroy(); } catch {} });
    this.instances = {};
  },

  colors() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    return {
      text: isLight ? "#334155" : "#cbd5e1",
      grid: isLight ? "rgba(15,23,42,0.08)" : "rgba(148,163,184,0.12)",
    };
  },

  make(canvasId, config) {
    const el = document.getElementById(canvasId);
    if (!el || typeof Chart === "undefined") return;
    if (this.instances[canvasId]) {
      try { this.instances[canvasId].destroy(); } catch {}
    }
    this.instances[canvasId] = new Chart(el.getContext("2d"), config);
  },

  renderDashboardCharts(chartsData) {
    const c = this.colors();
    const baseOpts = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: c.text, boxWidth: 12, font: { size: 11 } } } },
      scales: {
        x: { ticks: { color: c.text, font: { size: 11 } }, grid: { color: c.grid } },
        y: { beginAtZero: true, ticks: { color: c.text, font: { size: 11 } }, grid: { color: c.grid } },
      },
    };

    // 1. Performance Over Time
    const ot = chartsData.over_time || [];
    this.make("chart-over-time", {
      type: "line",
      data: {
        labels: ot.map((d) => String(d.day || "").slice(0, 10)),
        datasets: [
          { label: "Inbox", data: ot.map((d) => d.inbox), borderColor: "#22c55e", backgroundColor: "rgba(34,197,94,0.15)", fill: true, tension: 0.3 },
          { label: "Spam", data: ot.map((d) => d.spam), borderColor: "#f59e0b", backgroundColor: "rgba(245,158,11,0.12)", fill: false, tension: 0.3 },
          { label: "SMTP Accepted", data: ot.map((d) => d.smtp_accepted), borderColor: "#38bdf8", fill: false, tension: 0.3 },
          { label: "Bounced", data: ot.map((d) => d.bounced), borderColor: "#ef4444", fill: false, tension: 0.3 },
          { label: "Errors", data: ot.map((d) => d.errors), borderColor: "#a855f7", fill: false, tension: 0.3 },
        ],
      },
      options: baseOpts,
    });

    // 2. Delivery Success by Server
    const srv = chartsData.by_server || [];
    this.make("chart-by-server", {
      type: "bar",
      data: {
        labels: srv.map((s) => s.server_name || `#${s.server_id}`),
        datasets: [
          { label: "Inbox", data: srv.map((s) => s.inbox), backgroundColor: "#22c55e" },
          { label: "Spam", data: srv.map((s) => s.spam), backgroundColor: "#f59e0b" },
          { label: "SMTP Accepted", data: srv.map((s) => s.smtp_accepted), backgroundColor: "#38bdf8" },
          { label: "Bounced", data: srv.map((s) => s.bounced), backgroundColor: "#ef4444" },
          { label: "Errors", data: srv.map((s) => s.errors), backgroundColor: "#a855f7" },
        ],
      },
      options: { ...baseOpts, scales: { x: { ...baseOpts.scales.x, stacked: true }, y: { ...baseOpts.scales.y, stacked: true } } },
    });

    // 3. Bounce Rate by Server (%)
    this.make("chart-bounce-server", {
      type: "bar",
      data: {
        labels: srv.map((s) => s.server_name || `#${s.server_id}`),
        datasets: [
          {
            label: "Bounce Rate %",
            data: srv.map((s) => (s.total ? Number(((s.bounced / s.total) * 100).toFixed(1)) : 0)),
            backgroundColor: "rgba(239,68,68,0.75)",
            borderRadius: 6,
          },
          {
            label: "Error Rate %",
            data: srv.map((s) => (s.total ? Number(((s.errors / s.total) * 100).toFixed(1)) : 0)),
            backgroundColor: "rgba(168,85,247,0.75)",
            borderRadius: 6,
          },
        ],
      },
      options: { ...baseOpts, scales: { ...baseOpts.scales, y: { ...baseOpts.scales.y, max: 100 } } },
    });

    // 4. Error & Status Distribution
    const sd = chartsData.status_distribution || [];
    const palette = {
      delivered_inbox: "#22c55e",
      delivered_spam: "#f59e0b",
      delivered_unknown: "#eab308",
      smtp_accepted: "#38bdf8",
      bounced: "#ef4444",
      smtp_rejected: "#dc2626",
      connection_failed: "#f97316",
      auth_failed: "#a855f7",
      timeout: "#ec4899",
      dns_failure: "#6366f1",
      unknown_error: "#64748b",
      queued: "#94a3b8",
      running: "#818cf8",
      deferred: "#fbbf24",
    };
    this.make("chart-status-dist", {
      type: "doughnut",
      data: {
        labels: sd.map((x) => (STATUS_META[x.status] && STATUS_META[x.status].label) || x.status),
        datasets: [{ data: sd.map((x) => x.count), backgroundColor: sd.map((x) => palette[x.status] || "#64748b"), borderWidth: 0 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "right", labels: { color: c.text, boxWidth: 11, font: { size: 11 } } } },
      },
    });

    // 5. Delivery by VMTA
    const vm = chartsData.by_vmta || [];
    this.make("chart-by-vmta", {
      type: "bar",
      data: {
        labels: vm.map((v) => String(v.vmta_name || "").slice(0, 24)),
        datasets: [
          { label: "Delivered", data: vm.map((v) => v.delivered), backgroundColor: "#22c55e" },
          { label: "Bounced", data: vm.map((v) => v.bounced), backgroundColor: "#ef4444" },
          { label: "Errors", data: vm.map((v) => v.errors), backgroundColor: "#f59e0b" },
        ],
      },
      options: { ...baseOpts, indexAxis: "y" },
    });

    // 6. Delivery by IP
    const ips = chartsData.by_ip || [];
    this.make("chart-by-ip", {
      type: "bar",
      data: {
        labels: ips.map((x) => x.sending_ip || "—"),
        datasets: [
          { label: "Delivered", data: ips.map((x) => x.delivered), backgroundColor: "#3b82f6" },
          { label: "Inbox", data: ips.map((x) => x.inbox), backgroundColor: "#22c55e" },
          { label: "Bounced", data: ips.map((x) => x.bounced), backgroundColor: "#ef4444" },
        ],
      },
      options: { ...baseOpts, indexAxis: "y" },
    });
  },
};
