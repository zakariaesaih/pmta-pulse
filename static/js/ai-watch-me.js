/** Watch Me / Stop Watching Semantic Workflow Recorder.
 *  Non-invasively mounts a compact Watch Me / Stop Watching pill on:
 *   - Main App Send Page (`appKind = "main_app"`)
 *   - PMTA Pulse Test Runner (`appKind = "pmta_pulse"`)
 *  Strictly ignores passwords/secrets and detaches ALL listeners instantly on Stop Watching.
 */
(function () {
  "use strict";

  const wSt = {
    appKind: "main_app",
    apiBase: "/api/jm/ai/v2/watch",
    sessionId: null,
    recording: false,
    eventCount: 0,
    queue: [],
    flushTimer: null,
    changeHandler: null,
    clickHandler: null,
    mounted: false,
    statusNote: "",
  };

  function isSecretControl(el) {
    if (!el) return true;
    const t = String(el.type || "").toLowerCase();
    if (t === "password" || t === "hidden" || t === "file") return true;
    const key = ((el.id || "") + " " + (el.name || "") + " " + (el.placeholder || "")).toLowerCase();
    return /(pass|secret|token|api.?key|cookie|auth)/.test(key);
  }

  function classifyControl(el) {
    const id = String(el.id || "");
    const cls = String(el.className || "");
    const lbl = (el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"))) || "";
    const raw = (id + " " + cls + " " + lbl).toLowerCase();
    if (/server|srv/.test(raw)) return ["select_server", "server"];
    if (/vmta|route/.test(raw)) return ["select_vmta", "vmta_type"];
    if (/offer/.test(raw)) return ["select_offer", "offer"];
    if (/list|segment|data/.test(raw)) return ["select_list", "list"];
    if (/isp|mailbox|seed/.test(raw)) return ["select_isp", "isp"];
    if (/batch|volume|limit|bounce|count|start/.test(raw)) return ["update_volume_config", "config"];
    if (/subject|from|header|body/.test(raw)) return ["update_creative", "creative"];
    if (/office|account|graph/.test(raw)) return ["select_office_account", "office_account"];
    return ["update_config", "field"];
  }

  async function req(subpath, opts) {
    const url = wSt.apiBase + subpath;
    const method = String((opts && opts.method) || "GET").toUpperCase();
    const body = opts && opts.body;
    if (wSt.appKind === "pmta_pulse") {
      const pulseApi = (typeof API !== "undefined" && API && typeof API.req === "function") ? API : window.API;
      if (pulseApi) return pulseApi.req(url, { method, body });
    }
    const fopts = { method, credentials: "same-origin", headers: { "Content-Type": "application/json" } };
    if (body !== undefined) fopts.body = JSON.stringify(body);
    const r = await fetch(url, fopts);
    const d = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
    if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
    return d;
  }

  function notify(msg, kind) {
    if (typeof window.toast === "function") { try { window.toast(msg, kind || "info"); return; } catch (_e) {} }
    if (typeof toast === "function") { try { toast(msg, kind === "ok" ? "ok" : (kind === "err" ? "err" : "info")); return; } catch (_e) {} }
  }

  async function flushQueue() {
    if (!wSt.sessionId || !wSt.queue.length) return;
    const batch = wSt.queue.splice(0, 40);
    try {
      await req(`/${wSt.sessionId}/events`, { method: "POST", body: { events: batch } });
    } catch (_e) {
      // Stop silently if session already closed
    }
  }

  function attachDomListeners() {
    detachDomListeners();
    wSt.changeHandler = (e) => {
      if (!wSt.recording) return;
      const el = e.target;
      if (!el || isSecretControl(el)) return;
      if (!["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) return;
      const [etype, entityKey] = classifyControl(el);
      let val = "";
      if (el.type === "checkbox" || el.type === "radio") {
        val = el.checked ? (el.value || "checked") : "unchecked";
      } else if (el.tagName === "SELECT") {
        const opt = el.options && el.options[el.selectedIndex];
        val = opt ? (opt.textContent || el.value || "").trim().slice(0, 140) : String(el.value || "").slice(0, 140);
      } else {
        val = String(el.value || "").slice(0, 140);
      }
      const label = (el.id || el.name || entityKey).slice(0, 100);
      wSt.queue.push({
        event_type: etype,
        target_label: label,
        entity_refs: { [entityKey]: val },
        state: { tag: el.tagName.toLowerCase(), id: el.id || "", value: val },
      });
      wSt.eventCount += 1;
      updateBarDom();
    };

    wSt.clickHandler = (e) => {
      if (!wSt.recording) return;
      const btn = e.target && e.target.closest ? e.target.closest("button") : null;
      if (!btn || btn.closest("#ai-watch-me-bar")) return;
      const txt = (btn.textContent || "").trim().slice(0, 90);
      if (!txt) return;
      const low = txt.toLowerCase();
      let etype = "click_action";
      if (/send test|run test|start test|test now/.test(low)) etype = "submit_test";
      else if (/launch|start drop|send drop|push drop|schedule/.test(low)) etype = "submit_drop";
      else if (/save|apply|verify|check|clean/.test(low)) etype = "apply_action";
      else if (!/(select all|vmta|server|offer|list|isp|header|mailbox)/.test(low)) return;
      wSt.queue.push({
        event_type: etype,
        target_label: txt,
        entity_refs: { button_id: btn.id || "" },
        state: { action_button: txt },
      });
      wSt.eventCount += 1;
      updateBarDom();
    };

    document.addEventListener("change", wSt.changeHandler, true);
    document.addEventListener("click", wSt.clickHandler, true);
    wSt.flushTimer = setInterval(() => { if (!document.hidden) flushQueue(); }, 3000);
  }

  function detachDomListeners() {
    if (wSt.changeHandler) {
      document.removeEventListener("change", wSt.changeHandler, true);
      wSt.changeHandler = null;
    }
    if (wSt.clickHandler) {
      document.removeEventListener("click", wSt.clickHandler, true);
      wSt.clickHandler = null;
    }
    if (wSt.flushTimer) {
      clearInterval(wSt.flushTimer);
      wSt.flushTimer = null;
    }
  }

  async function startWatching(pageName) {
    try {
      const res = await req("/start", { method: "POST", body: { app_source: wSt.appKind, page_name: pageName || "send-page" } });
      wSt.sessionId = res.session.id;
      wSt.recording = true;
      wSt.eventCount = 0;
      wSt.queue = [];
      wSt.statusNote = "";
      attachDomListeners();
      updateBarDom();
      notify("Watch Me active! Perform your normal workflow, then click Stop Watching.", "ok");
    } catch (err) {
      notify(err.message || String(err), "err");
    }
  }

  async function stopWatching() {
    // HARD STOP IMMEDIATELY before network calls so zero post-stop interactions are captured
    wSt.recording = false;
    detachDomListeners();
    const sid = wSt.sessionId;
    wSt.sessionId = null;
    updateBarDom();
    try {
      if (sid && wSt.queue.length) {
        const batch = wSt.queue.splice(0, 60);
        await req(`/${sid}/events`, { method: "POST", body: { events: batch } }).catch(() => {});
      }
      if (sid) {
        const res = await req(`/${sid}/stop`, { method: "POST", body: { trigger_synthesis: true } });
        wSt.statusNote = "Observation Mode Disabled · Preserved " + ((res.session && res.session.event_count) || wSt.eventCount) + " action(s) → check Learned Workflows tab!";
        notify(res.message || "Stopped watching. Observations saved!", "ok");
      }
    } catch (err) {
      wSt.statusNote = "Observation Mode Disabled";
      notify(err.message || String(err), "err");
    }
    updateBarDom();
  }

  function updateBarDom() {
    const bar = document.getElementById("ai-watch-me-bar");
    if (!bar) return;
    if (wSt.recording) {
      bar.innerHTML = `
        <span style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:rgba(239,68,68,0.16);border:1px solid rgba(239,68,68,0.45);color:#ef4444;font-size:12px;font-weight:700;">
          <span>●</span> Watching (#${wSt.sessionId} · ${wSt.eventCount} actions)
        </span>
        <button type="button" id="ai-watch-stop-btn" class="btn btn-danger btn-sm danger sm" style="background:#ef4444;color:#fff;border:none;padding:5px 11px;border-radius:8px;font-size:12px;font-weight:700;cursor:pointer;">&#9632; Stop Watching</button>
      `;
    } else {
      bar.innerHTML = `
        <button type="button" id="ai-watch-start-btn" class="btn btn-ghost btn-sm secondary sm" style="padding:5px 11px;border-radius:8px;font-size:12px;font-weight:700;cursor:pointer;border:1px solid rgba(99,102,241,0.45);background:rgba(99,102,241,0.1);color:#6366f1;">&#128065; Watch Me</button>
        ${wSt.statusNote ? `<span style="font-size:11.5px;opacity:0.8;">${wSt.statusNote}</span>` : `<span style="font-size:11px;opacity:0.65;">Observation mode OFF</span>`}
      `;
    }
  }

  function mountBar(hostEl, pageName, inlineTopbar) {
    if (!hostEl) return;
    let bar = document.getElementById("ai-watch-me-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "ai-watch-me-bar";
      bar.addEventListener("click", (e) => {
        if (e.target.closest("#ai-watch-start-btn")) startWatching(pageName);
        else if (e.target.closest("#ai-watch-stop-btn")) stopWatching();
      });
    }
    if (inlineTopbar) {
      bar.style.cssText = "display:inline-flex;align-items:center;gap:8px;margin-right:8px;";
    } else {
      bar.style.cssText = "display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 10px;padding:7px 12px;border-radius:9px;border:1px solid rgba(99,102,241,0.32);background:rgba(99,102,241,0.06);";
    }
    if (bar.parentNode !== hostEl) {
      hostEl.prepend(bar);
    }
    updateBarDom();
  }

  function autoDetectAndMount() {
    if (wSt.appKind === "main_app") {
      const spRoot = document.querySelector(".send-page") || document.getElementById("send-page-mount");
      const onSendPage = Boolean(
        (spRoot && spRoot.offsetParent !== null) ||
        document.getElementById("send-subject") ||
        document.getElementById("sp-recipients")
      );
      if (onSendPage && spRoot) {
        mountBar(spRoot, "send-page", false);
      }
    } else if (wSt.appKind === "pmta_pulse") {
      const topRight = document.querySelector(".topbar-right");
      if (topRight) {
        mountBar(topRight, "pmta-pulse-runner", true);
        return;
      }
      const runnerHost = document.getElementById("runner-page-content");
      if (runnerHost && !runnerHost.classList.contains("hidden")) {
        mountBar(runnerHost, "pmta-pulse-runner", false);
      }
    }
  }

  window.AiWatchMe = {
    init(opts) {
      if (wSt.mounted) return;
      wSt.mounted = true;
      wSt.appKind = (opts && opts.appKind) || "main_app";
      wSt.apiBase = (opts && opts.apiBase) || (wSt.appKind === "pmta_pulse" ? "/api/ai/watch" : "/api/jm/ai/v2/watch");
      // Resume indicator if an active session already exists
      req("/active?app_source=" + encodeURIComponent(wSt.appKind)).then((r) => {
        if (r && r.session && r.session.status === "recording") {
          wSt.sessionId = r.session.id;
          wSt.recording = true;
          wSt.eventCount = r.session.event_count || 0;
          attachDomListeners();
          updateBarDom();
        }
      }).catch(() => {});
      setInterval(() => { if (!document.hidden) autoDetectAndMount(); }, 4000); window.addEventListener("hashchange", autoDetectAndMount);
      autoDetectAndMount();
    },
    startWatching,
    stopWatching,
  };

  // Auto-init cleanly on both Main App and PMTA Pulse using explicit data-app or unique DOM markers
  if (typeof document !== "undefined") {
    const _meScript = document.currentScript || document.querySelector('script[src*="ai-watch-me.js"]');
    const _explicitApp = _meScript && _meScript.getAttribute("data-app");
    const boot = () => {
      const isPulse = _explicitApp
        ? _explicitApp === "pmta_pulse"
        : Boolean(document.getElementById("runner-page-content") || document.getElementById("pt-subject"));
      window.AiWatchMe.init({ appKind: isPulse ? "pmta_pulse" : "main_app" });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(boot, 350));
    else setTimeout(boot, 350);
  }
})();
