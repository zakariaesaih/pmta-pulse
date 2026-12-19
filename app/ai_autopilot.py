"""PMTA Pulse AI Autopilot Engine — Autonomous Office Inbox Fixer & Opponent Email Analyzer.

Executes real multi-step automation missions in background threads with live step-by-step tracking:
1. Office Inbox Fixer -> 1-Click Push to Main App:
   Runs Warmed-Up-Only Office 365 SMTP/Graph test -> waits for delivery & IMAP/POP3 verification ->
   diagnoses Inbox vs Spam (SCL, Vade, SPF/DKIM/DMARC) -> if Spam, asks OmniRoute AI to rewrite
   Subject/Headers/Body preserving PMTA Pulse tags -> re-tests up to max_attempts -> once domains
   hit INBOX, pauses safely with 1-Click Approval Cards to Push Inboxed Domains to Main App and
   apply the winning creative!
2. Opponent / Competitor Email Analyzer:
   Auto-scans INBOX (and optional Spam) of saved PMTA Pulse seed mailboxes via read-only IMAP/POP3
   (including POP3 Juno/NetZero!) AND/OR pasted raw competitor .eml sources -> extracts ESP/IP/rDNS/
   SPF/DKIM/DMARC/SCL/Vade/HTML fingerprints -> OmniRoute AI generates teardown + Cloned Blueprint
   with 1-Click Apply to PMTA Pulse Composer!
"""

from __future__ import annotations

import email
import email.utils
import json
import logging
import re
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any

import psycopg2.extras
import requests
from flask import Blueprint, jsonify, request, session

from app.ai_agent import (
    _assert_office_account_not_paused,
    _extract_auth_and_scores,
    _friendly_gateway_error,
    _get_ai_cfg,
    _queue_pending_action,
    _tool_diagnose_test_run,
    ensure_ai_tables,
)
from app.db import get_app_conn, row_to_dict, rows_to_list
from app.mailbox_verifier import (
    _decode_hdr,
    _detect_spam_folder,
    _open_imap,
    _open_pop3,
    _parse_folder_list,
)
from app.office_manager import (
    assert_office_account_warmed_up,
    list_office_accounts,
    test_existing_office_multi_graph_users,
    test_existing_office_multi_users,
)
from app.security import login_required, sanitize_str

log = logging.getLogger(__name__)

autopilot_bp = Blueprint("pmta_ai_autopilot", __name__, url_prefix="/api/ai/autopilot")

_TABLES_READY = False
_STOP_FLAGS: dict[int, threading.Event] = {}
_STOP_LOCK = threading.Lock()

_ESP_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Microsoft 365 / Exchange", re.compile(r"protection\.outlook\.com|prod\.outlook\.com|x-ms-exchange", re.I)),
    ("Google Workspace / Gmail", re.compile(r"mail-[a-z0-9-]+\.google\.com|x-gm-message-state", re.I)),
    ("Amazon SES", re.compile(r"amazonses\.com|x-ses-outgoing", re.I)),
    ("SendGrid", re.compile(r"sendgrid\.(net|info)|x-sg-eid", re.I)),
    ("Mailgun", re.compile(r"mailgun\.(org|net|us)|x-mailgun", re.I)),
    ("SparkPost", re.compile(r"sparkpostmail\.com|x-msys-api", re.I)),
    ("Mailjet", re.compile(r"mailjet\.com|x-mj-mid", re.I)),
    ("Brevo / Sendinblue", re.compile(r"sendinblue|brevo|mailin\.fr|sib-email", re.I)),
    ("Klaviyo", re.compile(r"klaviyomail\.com|x-klaviyo", re.I)),
    ("Postmark", re.compile(r"mtasv\.net|x-pm-message-id", re.I)),
    ("Mailchimp / Mandrill", re.compile(r"mcsv\.net|mandrillapp\.com|x-mc-user", re.I)),
    ("Constant Contact", re.compile(r"constantcontact\.com|in\.constantcontact", re.I)),
]

_ISP_STRIP_PREFIXES = (
    "received", "return-path", "delivered-to", "authentication-results",
    "arc-", "dkim-signature", "domainkey-signature", "x-mozilla-", "x-ms-",
    "x-forefront-", "x-microsoft-", "x-google-", "x-gm-", "x-received",
    "x-vr-", "x-spam", "x-gmx-", "ui-inboundreport", "x-originatororg",
    "x-originating-ip", "x-ironport", "x-proofpoint", "x-barracuda",
    "x-mimecast", "x-cmae", "x-antivirus", "x-cloudmark", "x-vade",
    "x-uol-", "x-t-online", "x-kpn", "x-ziggo", "client-request-id",
    "request-id", "x-envid", "x-pmta-", "x-dmarc", "x-spf",
)


def _cur():
    return psycopg2.extras.RealDictCursor


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_autopilot_tables() -> None:
    global _TABLES_READY
    if _TABLES_READY:
        return
    ensure_ai_tables()
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS ai_missions (
                    id SERIAL PRIMARY KEY,
                    mission_type VARCHAR(60) NOT NULL,
                    title VARCHAR(300) NOT NULL DEFAULT '',
                    status VARCHAR(30) NOT NULL DEFAULT 'queued',
                    config JSONB NOT NULL DEFAULT '{}'::jsonb,
                    steps JSONB NOT NULL DEFAULT '[]'::jsonb,
                    result JSONB NOT NULL DEFAULT '{}'::jsonb,
                    current_attempt INTEGER NOT NULL DEFAULT 0,
                    max_attempts INTEGER NOT NULL DEFAULT 1,
                    created_by VARCHAR(200) NOT NULL DEFAULT 'admin',
                    started_at TIMESTAMPTZ,
                    finished_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
                CREATE INDEX IF NOT EXISTS idx_pulse_ai_missions_created
                    ON ai_missions(created_at DESC);
                """
            )
    _TABLES_READY = True


def _create_mission(*, mission_type: str, title: str, config: dict[str, Any], max_attempts: int, created_by: str) -> dict[str, Any]:
    ensure_autopilot_tables()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=_cur()) as cur:
            cur.execute(
                """
                INSERT INTO ai_missions (mission_type, title, status, config, max_attempts, created_by, started_at)
                VALUES (%s, %s, 'running', %s, %s, %s, NOW())
                RETURNING *
                """,
                (mission_type[:60], title[:300], json.dumps(config, default=str), max(1, int(max_attempts or 1)), created_by[:200]),
            )
            return row_to_dict(cur.fetchone()) or {}


def _append_step(
    mission_id: int,
    phase: str,
    title: str,
    status: str = "ok",
    detail: str = "",
    data: dict[str, Any] | None = None,
    current_attempt: int | None = None,
) -> None:
    step = {"ts": _utc_iso(), "phase": phase, "title": title, "status": status, "detail": detail[:1800], "data": data or {}}
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            if current_attempt is not None:
                cur.execute(
                    "UPDATE ai_missions SET steps = COALESCE(steps, '[]'::jsonb) || %s::jsonb, current_attempt = %s WHERE id = %s",
                    (json.dumps([step], default=str), int(current_attempt), int(mission_id)),
                )
            else:
                cur.execute(
                    "UPDATE ai_missions SET steps = COALESCE(steps, '[]'::jsonb) || %s::jsonb WHERE id = %s",
                    (json.dumps([step], default=str), int(mission_id)),
                )


def _finish_mission(mission_id: int, status: str, result: dict[str, Any]) -> None:
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE ai_missions SET status = %s, result = %s, finished_at = NOW() WHERE id = %s",
                (status[:30], json.dumps(result, default=str), int(mission_id)),
            )


def _is_stopped(mission_id: int) -> bool:
    with _STOP_LOCK:
        ev = _STOP_FLAGS.get(int(mission_id))
    return bool(ev and ev.is_set())


def _extract_json_obj(text: str) -> dict[str, Any] | None:
    s = (text or "").strip()
    if not s:
        return None
    m = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", s)
    if m:
        s = m.group(1)
    try:
        obj = json.loads(s)
        return obj if isinstance(obj, dict) else None
    except Exception:
        start, end = s.find("{"), s.rfind("}")
        if start != -1 and end > start:
            try:
                obj = json.loads(s[start : end + 1])
                return obj if isinstance(obj, dict) else None
            except Exception:
                return None
    return None


def _ask_omniroute(*, system_prompt: str, user_prompt: str, model: str | None = None, expect_json: bool = False, temperature: float = 0.25) -> tuple[str, dict[str, Any] | None]:
    cfg = _get_ai_cfg()
    if not cfg.get("api_key"):
        raise RuntimeError("No OmniRoute API key configured.")
    chosen = (model or "").strip() or cfg["default_model"]
    headers = {"Authorization": f"Bearer {cfg['api_key']}", "Content-Type": "application/json"}
    body: dict[str, Any] = {
        "model": chosen,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
    }
    if expect_json:
        body["response_format"] = {"type": "json_object"}
    resp = requests.post(f"{cfg['base_url']}/chat/completions", headers=headers, json=body, timeout=90)
    if resp.status_code == 400 and expect_json and "response_format" in resp.text.lower():
        body.pop("response_format", None)
        resp = requests.post(f"{cfg['base_url']}/chat/completions", headers=headers, json=body, timeout=90)
    if resp.status_code >= 400:
        raise RuntimeError(_friendly_gateway_error(resp.status_code, resp.text))
    data = resp.json() or {}
    content = str((((data.get("choices") or [{}])[0].get("message") or {}).get("content")) or "").strip()
    return content, (_extract_json_obj(content) if expect_json else None)


# ─────────────────────────────────────────────────────────────────────────────
# Opponent Email Forensic Parser & Read-Only IMAP/POP3 Scanner
# ─────────────────────────────────────────────────────────────────────────────

def _mirror_msgid_to_app_tag(mid: str) -> str:
    m = re.search(r"<([^@<>]+)@([^<>]+)>", mid or "")
    if not m:
        return "<[a_7].[n_5].[n_3]@[domain]>"
    local, host = m.group(1), m.group(2)

    def _tok(part: str) -> str:
        n = max(4, min(len(part), 40))
        if part.isdigit():
            return f"[n_{n}]"
        if part.isalpha():
            return f"[au_{n}]" if part.isupper() else f"[a_{n}]"
        if part.isalnum():
            return f"[anu_{n}]" if part.upper() == part else f"[an_{n}]"
        return f"[an_{n}]"

    if "." in local and len(local.split(".")) <= 4:
        local_pat = ".".join(_tok(seg) for seg in local.split("."))
    else:
        local_pat = _tok(local)
    labels = host.split(".")
    host_pat = f"{_tok(labels[0])}." + ".".join(labels[1:]) if len(labels) >= 4 else "[domain]"
    return f"<{local_pat}@{host_pat}>"


def _analyze_raw_email_bytes(raw_bytes: bytes, *, placement: str = "inbox", folder: str = "INBOX", isp_name: str = "") -> dict[str, Any]:
    raw_text = raw_bytes.decode("utf-8", errors="replace")
    msg = email.message_from_bytes(raw_bytes)
    hdr_block = raw_text.split("\r\n\r\n", 1)[0] if "\r\n\r\n" in raw_text else raw_text.split("\n\n", 1)[0]

    subj = _decode_hdr(msg.get("Subject"))
    from_raw = _decode_hdr(msg.get("From"))
    from_name, from_email = email.utils.parseaddr(from_raw)
    from_domain = from_email.rsplit("@", 1)[1].lower() if "@" in from_email else ""
    rp = str(msg.get("Return-Path") or "").strip().strip("<>")
    rp_domain = rp.rsplit("@", 1)[1].lower() if "@" in rp else ""
    mid = str(msg.get("Message-ID") or "").strip()
    date_str = str(msg.get("Date") or "").strip()
    ctype = str(msg.get("Content-Type") or "").split(";")[0].strip().lower()
    cte = str(msg.get("Content-Transfer-Encoding") or "").strip()
    list_unsub = str(msg.get("List-Unsubscribe") or "").strip()[:160]
    list_unsub_post = str(msg.get("List-Unsubscribe-Post") or "").strip()[:80]

    signals = _extract_auth_and_scores(hdr_block)
    dkim_sig = str(msg.get("DKIM-Signature") or "")
    m_d = re.search(r"\bd\s*=\s*([^;\s]+)", dkim_sig, re.I)
    m_s = re.search(r"\bs\s*=\s*([^;\s]+)", dkim_sig, re.I)
    if m_d:
        signals["dkim_domain"] = m_d.group(1).strip().lower()
    if m_s:
        signals["dkim_selector"] = m_s.group(1).strip()

    esp_detected = "Custom SMTP / PowerMTA"
    for esp_name, rx in _ESP_PATTERNS:
        if rx.search(hdr_block):
            esp_detected = esp_name
            break

    sending_ip, sending_rdns = "", ""
    for rcv in (msg.get_all("Received") or []):
        s_rcv = str(rcv)
        m_ip = re.search(r"\[(\d{1,3}(?:\.\d{1,3}){3})\]", s_rcv)
        if m_ip and not m_ip.group(1).startswith(("127.", "10.", "192.168.", "172.16.", "172.17.", "172.18.")):
            sending_ip = m_ip.group(1)
            m_rd = re.search(r"from\s+([a-zA-Z0-9._-]+)", s_rcv, re.I)
            if m_rd:
                sending_rdns = m_rd.group(1)
            break

    clean_headers = []
    for k, v in msg.items():
        if any(k.lower().startswith(p) for p in _ISP_STRIP_PREFIXES):
            continue
        clean_headers.append(f"{k}: {re.sub(r'\\s+', ' ', str(v or '')).strip()[:160]}")

    html_part, text_part = "", ""
    if msg.is_multipart():
        for part in msg.walk():
            p_ct = str(part.get_content_type() or "").lower()
            if p_ct == "text/html" and not html_part:
                pl = part.get_payload(decode=True)
                if pl:
                    html_part = pl.decode(part.get_content_charset() or "utf-8", errors="replace")
            elif p_ct == "text/plain" and not text_part:
                pl = part.get_payload(decode=True)
                if pl:
                    text_part = pl.decode(part.get_content_charset() or "utf-8", errors="replace")
    else:
        pl = msg.get_payload(decode=True)
        dec = pl.decode(msg.get_content_charset() or "utf-8", errors="replace") if pl else str(msg.get_payload() or "")
        if "html" in ctype or "<a " in dec.lower():
            html_part = dec
        else:
            text_part = dec

    links = re.findall(r'href=["\'](https?://[^"\']+)["\']', html_part, re.I)
    imgs = re.findall(r"<img\b", html_part, re.I)
    link_domains = sorted({re.sub(r"^https?://([^/?#]+).*$", r"\1", u, flags=re.I).lower() for u in links})[:8]

    return {
        "isp_name": isp_name,
        "placement": placement,
        "folder": folder,
        "subject": subj[:180],
        "from_name": from_name[:100],
        "from_email": from_email[:150],
        "from_domain": from_domain,
        "return_path_domain": rp_domain,
        "date": date_str[:64],
        "message_id": mid[:160],
        "mirrored_msgid_tag": _mirror_msgid_to_app_tag(mid),
        "esp_detected": esp_detected,
        "sending_ip": sending_ip,
        "sending_rdns": sending_rdns,
        "content_type": ctype,
        "content_transfer_encoding": cte,
        "has_list_unsubscribe": bool(list_unsub),
        "has_one_click_unsub": "One-Click" in list_unsub_post,
        "signals": signals,
        "clean_headers": clean_headers[:16],
        "link_count": len(links),
        "image_count": len(imgs),
        "link_domains": link_domains,
        "body_excerpt": re.sub(r"<[^>]+>", " ", html_part or text_part)[:360].strip(),
        "is_own_probe": bool(msg.get("X-PMTA-Test-ID")),
    }


def _fetch_opponents_from_pulse_mailbox(mb: dict[str, Any], *, include_spam: bool = False, keyword: str = "", limit: int = 10) -> list[dict[str, Any]]:
    proto = str(mb.get("protocol") or "imap").lower()
    if proto == "none":
        return []
    lim = max(1, min(int(limit or 10), 20))
    kw = str(keyword or "").strip().lower()
    isp_name = str(mb.get("label") or mb.get("email") or "")
    out: list[dict[str, Any]] = []

    if proto == "pop3":
        conn = None
        try:
            conn = _open_pop3(mb, timeout=20)
            total_n, _o = conn.stat()
            total_n = int(total_n or 0)
            start_seq = max(1, total_n - (lim * 2) + 1)
            for seq in range(total_n, start_seq - 1, -1):
                try:
                    _r, lines, _oct = conn.top(seq, 80)
                    info = _analyze_raw_email_bytes(b"\r\n".join(lines or []), placement="inbox", folder="INBOX (POP3)", isp_name=isp_name)
                    if info.get("is_own_probe"):
                        continue
                    if kw and kw not in (info["subject"] + " " + info["from_email"] + " " + info["from_name"] + " " + info["body_excerpt"]).lower():
                        continue
                    out.append(info)
                    if len(out) >= lim:
                        break
                except Exception:
                    continue
        finally:
            if conn:
                try:
                    conn.quit()
                except Exception:
                    pass
        return out

    conn = None
    try:
        conn = _open_imap(mb, timeout=20)
        typ, raw_f = conn.list()
        folders = _parse_folder_list(raw_f) if typ == "OK" else []
        inbox_f = str(mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        targets = [(inbox_f, "inbox")]
        if include_spam:
            sf = _detect_spam_folder(folders, str(mb.get("spam_folder") or ""))
            if sf and sf.lower() != inbox_f.lower():
                targets.append((sf, "spam"))
        for fname, placement in targets:
            try:
                st, cnt = conn.select(f'"{fname}"', readonly=True)
                if st != "OK":
                    continue
                total_n = int((cnt[0] or b"0").decode("utf-8", "ignore")) if cnt and cnt[0] else 0
                if total_n <= 0:
                    continue
                start_seq = max(1, total_n - (lim * 2) + 1)
                st2, data = conn.fetch(f"{start_seq}:{total_n}", "(BODY.PEEK[])")
                if st2 != "OK" or not data:
                    continue
                for item in reversed(data):
                    if not isinstance(item, tuple) or len(item) < 2 or not isinstance(item[1], bytes):
                        continue
                    info = _analyze_raw_email_bytes(item[1], placement=placement, folder=fname, isp_name=isp_name)
                    if info.get("is_own_probe"):
                        continue
                    if kw and kw not in (info["subject"] + " " + info["from_email"] + " " + info["from_name"] + " " + info["body_excerpt"]).lower():
                        continue
                    out.append(info)
                    if len(out) >= lim:
                        break
            except Exception:
                continue
    finally:
        if conn:
            try:
                conn.logout()
            except Exception:
                pass
    return out


def _run_opponent_analyzer_mission(mission_id: int, cfg: dict[str, Any], created_by: str) -> None:
    try:
        mailbox_ids = [int(x) for x in (cfg.get("mailbox_ids") or []) if str(x).isdigit()]
        raw_pasted = str(cfg.get("raw_emails") or "").strip()
        include_spam = bool(cfg.get("include_spam", False))
        keyword = str(cfg.get("keyword") or "").strip()
        limit_per_mb = max(1, min(int(cfg.get("limit") or 8), 15))
        model = str(cfg.get("model") or "").strip() or None

        opponents: list[dict[str, Any]] = []
        if raw_pasted:
            chunks = [c.strip() for c in re.split(r"\n={5,}\n", raw_pasted) if c.strip()]
            for ch in chunks[:10]:
                opponents.append(_analyze_raw_email_bytes(ch.encode("utf-8", errors="ignore"), placement="inbox", folder="Pasted Source", isp_name="Pasted"))
            _append_step(mission_id, "parse", f"Parsed {len(opponents)} pasted opponent email(s)", "ok")

        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=_cur()) as cur:
                if mailbox_ids:
                    cur.execute("SELECT * FROM test_mailboxes WHERE id = ANY(%s) ORDER BY id ASC", (mailbox_ids,))
                elif not raw_pasted:
                    cur.execute("SELECT * FROM test_mailboxes WHERE active = TRUE AND protocol <> 'none' ORDER BY id ASC LIMIT 3")
                else:
                    cur.execute("SELECT * FROM test_mailboxes WHERE 1=0")
                target_mbs = rows_to_list(cur.fetchall())

        if target_mbs:
            _append_step(mission_id, "scan", f"Scanning INBOX of {len(target_mbs)} seed mailbox(es) (read-only)…", "running", ", ".join(m["email"] for m in target_mbs))
            scanned = 0
            with ThreadPoolExecutor(max_workers=min(3, len(target_mbs))) as pool:
                futs = {pool.submit(_fetch_opponents_from_pulse_mailbox, mb, include_spam=include_spam, keyword=keyword, limit=limit_per_mb): mb for mb in target_mbs}
                for fut in as_completed(futs):
                    mb = futs[fut]
                    try:
                        found = fut.result()
                        opponents.extend(found)
                        scanned += len(found)
                    except Exception as exc:
                        _append_step(mission_id, "scan", f"Scan warning on {mb['email']}", "warn", str(exc)[:200])
            _append_step(mission_id, "scan", f"Extracted {scanned} competitor email(s)", "ok")

        if not opponents:
            _append_step(mission_id, "done", "No opponent emails found", "warn")
            _finish_mission(mission_id, "completed", {"opponents": [], "summary_markdown": "No competitor emails found."})
            return

        esp_counts = Counter(o["esp_detected"] for o in opponents)
        ct_counts = Counter(o["content_type"] or "unknown" for o in opponents)
        unsub_pct = round((sum(1 for o in opponents if o["has_list_unsubscribe"]) / len(opponents)) * 100)

        _append_step(mission_id, "analyze", f"AI is reverse-engineering {min(len(opponents), 12)} opponent email(s) via OmniRoute…", "running")
        sys_p = """You are an email deliverability analyst inside PMTA Pulse.
Reverse-engineer competitor emails landing in INBOX and produce a clear report + a clean PMTA Pulse Header & Creative Blueprint using valid PMTA Pulse tags ([from_name], [a_7], [n_5], [an_8], [anu_38], [domain], [email], [subject], [mail_date], [al_19_40], [hl_50]).
NEVER include ISP tracking headers (Received, Authentication-Results, X-Mozilla-*, X-MS-*, ARC-*, DKIM-Signature, X-VR-*).
Return strict JSON:
{
  "summary_markdown": "Concise breakdown: 1) Winning ESPs & Infrastructure, 2) Auth & Alignment patterns, 3) Subject/From/HTML patterns, 4) Top actions to beat them.",
  "cloned_blueprint": {
    "reason": "1-sentence summary",
    "subject": "Clean winning subject",
    "headers": "Clean RFC 5322 headers using valid tags",
    "body_html": "Clean HTML creative skeleton"
  }
}"""
        raw_reply, parsed = _ask_omniroute(
            system_prompt=sys_p,
            user_prompt=json.dumps({"stats": {"total": len(opponents), "esps": dict(esp_counts), "unsub_pct": unsub_pct}, "opponents": opponents[:12]}, indent=2),
            model=model,
            expect_json=True,
        )
        summary_md = (parsed or {}).get("summary_markdown") or raw_reply
        bp = (parsed or {}).get("cloned_blueprint") if isinstance((parsed or {}).get("cloned_blueprint"), dict) else None
        approval_card = None
        if bp and any(bp.get(k) for k in ("subject", "headers", "body_html")):
            approval_card = _queue_pending_action(
                action_type="apply_pulse_editor",
                title="Apply Cloned Opponent Blueprint to PMTA Pulse Composer",
                summary=str(bp.get("reason") or "Apply winning opponent header & creative pattern"),
                risk_level="low",
                payload={"subject": bp.get("subject"), "headers": bp.get("headers"), "body_html": bp.get("body_html"), "reason": str(bp.get("reason") or "")},
                created_by=created_by,
            )
        _append_step(mission_id, "done", f"Opponent teardown complete ({len(opponents)} analyzed)", "ok")
        _finish_mission(
            mission_id,
            "completed",
            {
                "stats": {"total_analyzed": len(opponents), "esp_breakdown": dict(esp_counts), "content_types": dict(ct_counts), "list_unsubscribe_pct": unsub_pct},
                "opponents": opponents[:20],
                "summary_markdown": summary_md,
                "cloned_blueprint": bp,
                "approval_action": approval_card,
            },
        )
    except Exception as exc:
        log.exception("PMTA Pulse opponent analyzer #%s failed", mission_id)
        _append_step(mission_id, "error", "Opponent Analyzer failed", "err", str(exc)[:400])
        _finish_mission(mission_id, "failed", {"error": str(exc)[:400]})
    finally:
        with _STOP_LOCK:
            _STOP_FLAGS.pop(mission_id, None)


# ─────────────────────────────────────────────────────────────────────────────
# Autonomous Office Inbox Fixer -> 1-Click Push to Main App
# ─────────────────────────────────────────────────────────────────────────────

def _run_office_inbox_fixer_mission(mission_id: int, cfg: dict[str, Any], created_by: str) -> None:
    try:
        mode = str(cfg.get("mode") or "smtp").strip().lower()
        if mode not in ("smtp", "graph"):
            mode = "smtp"
        account_ids = [int(x) for x in (cfg.get("account_ids") or []) if str(x).isdigit()]
        server_ids = [int(x) for x in (cfg.get("server_ids") or []) if str(x).isdigit()]
        mailbox_ids = [int(x) for x in (cfg.get("mailbox_ids") or []) if str(x).isdigit()]
        domains = [str(d).strip().lower() for d in (cfg.get("domains") or []) if str(d).strip()]
        max_attempts = max(1, min(int(cfg.get("max_attempts") or 3), 5))
        wait_sec = max(20, min(int(cfg.get("wait_sec") or 45), 180))
        model = str(cfg.get("model") or "").strip() or None

        if not account_ids:
            raise ValueError("Select at least one Warmed Up Office 365 account.")
        if mode == "smtp" and not server_ids:
            raise ValueError("Select at least one PowerMTA server for Office SMTP mode.")

        acct_map = {int(a["id"]): a for a in (list_office_accounts(include_secrets=False) or [])}
        names = []
        for aid in account_ids:
            assert_office_account_warmed_up(aid, f"run autonomous Office {mode.upper()} Inbox Fixer")
            _assert_office_account_not_paused(aid, f"run autonomous Office {mode.upper()} Inbox Fixer")
            names.append(str((acct_map.get(aid) or {}).get("name") or f"#{aid}"))

        cur_subject = sanitize_str(cfg.get("subject") or "Quick notice [a_5]", 300)
        cur_headers = str(cfg.get("headers") or "").strip()
        cur_body = str(cfg.get("body_html") or '<p>Hello,</p><p>Here is your latest update.</p>').strip()

        _append_step(
            mission_id,
            "preflight",
            f"Preflight passed — Office {mode.upper()} ({', '.join(names)})",
            "ok",
            detail=f"Servers: {server_ids or ['Graph']} · Mailboxes: {mailbox_ids or ['all active']} · Max Attempts: {max_attempts}",
        )

        attempts_history: list[dict[str, Any]] = []
        winning_domains: list[str] = []
        won_inbox = False

        for attempt in range(1, max_attempts + 1):
            if _is_stopped(mission_id):
                _finish_mission(mission_id, "stopped", {"attempts": attempts_history})
                return

            _append_step(mission_id, "send", f"Attempt {attempt}/{max_attempts}: Launching Office {mode.upper()} test…", "running", f"Subject: {cur_subject[:100]}", current_attempt=attempt)
            tcfg: dict[str, Any] = {"subject": cur_subject, "body_html": cur_body}
            if cur_headers:
                tcfg["header_format"] = cur_headers

            if mode == "graph":
                res = test_existing_office_multi_graph_users(
                    account_ids=account_ids,
                    server_ids=server_ids,
                    domains=domains or None,
                    mailbox_ids=mailbox_ids or None,
                    test_config=tcfg,
                    created_by=created_by,
                )
            else:
                res = test_existing_office_multi_users(
                    account_ids=account_ids,
                    server_ids=server_ids,
                    domains=domains or None,
                    mailbox_ids=mailbox_ids or None,
                    test_config=tcfg,
                    created_by=created_by,
                )

            run_id = int(res.get("run_id") or (res.get("run") or {}).get("id") or 0)
            if not run_id:
                raise RuntimeError(f"Test did not return a run_id: {res}")

            _append_step(mission_id, "wait", f"Attempt {attempt}: Run #{run_id} queued — waiting for delivery & IMAP/POP3 verification…", "ok")
            deadline = time.time() + wait_sec
            while time.time() < deadline:
                if _is_stopped(mission_id):
                    _finish_mission(mission_id, "stopped", {"attempts": attempts_history})
                    return
                with get_app_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT status FROM test_runs WHERE id = %s", (run_id,))
                        row = cur.fetchone()
                if row and str(row[0]).lower() in ("completed", "failed", "cancelled", "finished"):
                    break
                time.sleep(2.5)

            diag = _tool_diagnose_test_run(run_id)
            inboxed = diag.get("inboxed_only_domains") or []
            inbox_rate = float(diag.get("inbox_rate_of_delivered_pct") or 0.0)
            attempts_history.append({
                "attempt": attempt,
                "run_id": run_id,
                "subject": cur_subject,
                "inbox_rate": inbox_rate,
                "inboxed_count": len(inboxed),
                "spam_count": int(diag.get("spam_only_count") or 0),
                "scl": diag.get("scl_distribution"),
                "vade": diag.get("vade_distribution"),
                "auth": diag.get("auth_summary"),
            })

            if inboxed and inbox_rate >= 50.0:
                won_inbox = True
                winning_domains = inboxed
                _append_step(mission_id, "verify", f"✓ Attempt {attempt} HIT INBOX! ({inbox_rate}% · {len(inboxed)} clean domain(s))", "ok", f"Inboxed domains: {', '.join(inboxed[:10])}")
                break

            _append_step(mission_id, "verify", f"Attempt {attempt}: Inbox rate {inbox_rate}% ({len(inboxed)} inbox / {diag.get('spam_only_count', 0)} spam)", "warn", f"SCL: {diag.get('scl_distribution')} · Vade: {diag.get('vade_distribution')}")
            if attempt >= max_attempts:
                if inboxed:
                    winning_domains = inboxed
                break

            _append_step(mission_id, "fix", f"Attempt {attempt}: AI diagnosing Run #{run_id} & rewriting Subject/Headers/Body…", "running")
            sys_p = """You are an autonomous Email Deliverability Engineer inside PMTA Pulse.
Diagnose the test run's SCL, VadeSecure, and SPF/DKIM/DMARC results and rewrite Subject, Headers, and/or HTML Body for higher Inbox placement while keeping valid PMTA Pulse tags ([email], [domain], [from_name], [subject], [mail_date], [a_7], [n_5], [al_19_40], [hl_50]).
Return strict JSON:
{"diagnosis":"...", "changes_made":"...", "subject":"...", "headers":"...", "body_html":"..."}"""
            _raw, fix = _ask_omniroute(
                system_prompt=sys_p,
                user_prompt=json.dumps({"run_diagnostic": diag, "current": {"subject": cur_subject, "headers": cur_headers[:1800], "body_html": cur_body[:2800]}}, indent=2),
                model=model,
                expect_json=True,
                temperature=0.35,
            )
            if not fix:
                break
            cur_subject = sanitize_str(fix.get("subject") or cur_subject, 300)
            if fix.get("headers"):
                cur_headers = str(fix["headers"])
            if fix.get("body_html"):
                cur_body = str(fix["body_html"])
            _append_step(mission_id, "fix", f"AI rewrote creative for Attempt {attempt + 1}", "ok", f"Diagnosis: {str(fix.get('diagnosis') or '')[:260]}\nChanges: {str(fix.get('changes_made') or '')[:320]}")

        fill_card = _queue_pending_action(
            action_type="apply_pulse_editor",
            title=f"{'Apply Winning INBOX Creative' if won_inbox else 'Apply Best AI Creative'} to PMTA Pulse",
            summary=f"Subject: {cur_subject[:90]}",
            risk_level="low",
            payload={"subject": cur_subject, "headers": cur_headers or None, "body_html": cur_body, "reason": f"From AI Inbox Fixer Mission #{mission_id}"},
            created_by=created_by,
        )

        push_card = None
        if winning_domains and len(account_ids) == 1 and server_ids:
            push_card = _queue_pending_action(
                action_type="push_to_main_app",
                title=f"Push {len(winning_domains)} Inboxed Domain(s) to Main App ({names[0]})",
                summary=f"Verified INBOX in Mission #{mission_id} · Domains: {', '.join(winning_domains[:6])}{'…' if len(winning_domains) > 6 else ''} · Servers: {server_ids}",
                risk_level="high",
                payload={
                    "account_id": account_ids[0],
                    "account_name": names[0],
                    "domains": winning_domains,
                    "server_ids": server_ids,
                    "users_per_domain": int(cfg.get("users_per_domain") or 1),
                    "vmta_kind": "office_graph" if mode == "graph" else "office_smtp",
                    "display_name": str(cfg.get("display_name") or ""),
                },
                created_by=created_by,
            )

        _append_step(mission_id, "done", "Ready for your 1-Click Approval!" if (won_inbox or winning_domains) else "Finished all attempts — inspect diagnostics below", "ok" if won_inbox else "warn")
        _finish_mission(
            mission_id,
            "waiting_approval" if (won_inbox or push_card) else "completed",
            {
                "won_inbox": won_inbox,
                "winning_domains": winning_domains,
                "attempts": attempts_history,
                "winning_creative": {"subject": cur_subject, "headers": cur_headers, "body_html": cur_body},
                "push_approval_action": push_card,
                "fill_approval_action": fill_card,
            },
        )
    except Exception as exc:
        log.exception("PMTA Pulse Inbox Fixer #%s failed", mission_id)
        _append_step(mission_id, "error", "Office Inbox Fixer failed", "err", str(exc)[:400])
        _finish_mission(mission_id, "failed", {"error": str(exc)[:400]})
    finally:
        with _STOP_LOCK:
            _STOP_FLAGS.pop(mission_id, None)


def launch_office_inbox_fixer(cfg: dict[str, Any], created_by: str) -> dict[str, Any]:
    max_att = max(1, min(int(cfg.get("max_attempts") or 3), 5))
    mode = str(cfg.get("mode") or "smtp").upper()
    m = _create_mission(mission_type="office_inbox_fixer", title=f"Office {mode} Inbox Fixer (up to {max_att} attempts)", config=cfg, max_attempts=max_att, created_by=created_by)
    mid = int(m["id"])
    with _STOP_LOCK:
        _STOP_FLAGS[mid] = threading.Event()
    threading.Thread(target=_run_office_inbox_fixer_mission, args=(mid, cfg, created_by), daemon=True).start()
    return m


def launch_opponent_analyzer(cfg: dict[str, Any], created_by: str) -> dict[str, Any]:
    label = "Pasted Emails" if cfg.get("raw_emails") else "Seed Mailboxes"
    m = _create_mission(
        mission_type="opponent_analyzer",
        title=f"Opponent Analyzer → {label}",
        config={k: (v[:600] + "…" if k == "raw_emails" and isinstance(v, str) and len(v) > 600 else v) for k, v in cfg.items()},
        max_attempts=1,
        created_by=created_by,
    )
    mid = int(m["id"])
    with _STOP_LOCK:
        _STOP_FLAGS[mid] = threading.Event()
    threading.Thread(target=_run_opponent_analyzer_mission, args=(mid, cfg, created_by), daemon=True).start()
    return m


# ─────────────────────────────────────────────────────────────────────────────
# REST API Endpoints (/api/ai/autopilot/...)
# ─────────────────────────────────────────────────────────────────────────────

@autopilot_bp.get("/missions")
@login_required
def api_list_missions():
    ensure_autopilot_tables()
    limit = max(1, min(int(request.args.get("limit") or 20), 50))
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=_cur()) as cur:
            cur.execute("SELECT id, mission_type, title, status, current_attempt, max_attempts, steps, result, created_by, started_at, finished_at, created_at FROM ai_missions ORDER BY id DESC LIMIT %s", (limit,))
            rows = rows_to_list(cur.fetchall())
    return jsonify({"ok": True, "missions": rows})


@autopilot_bp.get("/missions/<int:mission_id>")
@login_required
def api_get_mission(mission_id: int):
    ensure_autopilot_tables()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=_cur()) as cur:
            cur.execute("SELECT * FROM ai_missions WHERE id = %s", (mission_id,))
            row = row_to_dict(cur.fetchone())
    if not row:
        return jsonify({"ok": False, "error": "Mission not found"}), 404
    return jsonify({"ok": True, "mission": row})


@autopilot_bp.post("/missions/<int:mission_id>/stop")
@login_required
def api_stop_mission(mission_id: int):
    with _STOP_LOCK:
        ev = _STOP_FLAGS.get(mission_id)
        if ev:
            ev.set()
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE ai_missions SET status = 'stopped', finished_at = NOW() WHERE id = %s AND status = 'running'", (mission_id,))
    return jsonify({"ok": True})


@autopilot_bp.post("/inbox-fixer")
@login_required
def api_start_inbox_fixer():
    data = request.get_json(silent=True) or {}
    created_by = str(session.get("user_email") or "admin")
    m = launch_office_inbox_fixer(data, created_by=created_by)
    return jsonify({"ok": True, "mission": m}), 201


@autopilot_bp.post("/opponent-analyzer")
@login_required
def api_start_opponent_analyzer():
    data = request.get_json(silent=True) or {}
    created_by = str(session.get("user_email") or "admin")
    m = launch_opponent_analyzer(data, created_by=created_by)
    return jsonify({"ok": True, "mission": m}), 201
