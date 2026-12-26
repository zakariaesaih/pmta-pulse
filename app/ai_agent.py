"""PMTA Pulse AI Agent — OmniRoute-backed tool-calling assistant with 1-click Approval Queue.

Architecture:
- Talks privately to OmniRoute (default http://omniroute:20128/v1) over the Docker network.
- Tier 1 Read Tools execute automatically so the assistant can inspect real Office accounts,
  servers, test runs, headers (SPF/DKIM/DMARC/ARC/SCL/Vade), and test mailboxes.
- Tier 2 Action Tools NEVER execute automatically: they validate hard guardrails (e.g.
  strict Warmed-Up-Only Office enforcement), queue a pending approval card in Postgres,
  and only execute when the authenticated operator clicks "Approve & Execute".
"""

from __future__ import annotations

import json
import logging
import os
import re
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import psycopg2.extras
import requests
from flask import Blueprint, jsonify, request, session

from app.db import get_app_conn, row_to_dict, rows_to_list
from app.office_manager import (
    assert_office_account_warmed_up,
    cleanup_office_test_vmtas,
    is_office_account_warmed_up,
    list_created_office_test_users,
    list_office_accounts,
    test_existing_office_multi_graph_users,
    test_existing_office_multi_users,
)
from app.security import admin_required, decrypt_app_secret, encrypt_app_secret, login_required, sanitize_str
from app.discovery import list_servers

log = logging.getLogger(__name__)

ai_bp = Blueprint("ai_agent", __name__, url_prefix="/api/ai")

DEFAULT_AI_BASE_URL = os.getenv("OMNIROUTE_BASE_URL", "http://omniroute:20128/v1").strip().rstrip("/")
DEFAULT_AI_MODEL = os.getenv("OMNIROUTE_DEFAULT_MODEL", "auto/best-chat").strip()

_TABLES_READY = False

_CURATED_PRIORITY_MODELS = [
    "auto/best-chat",
    "auto/best-fast",
    "auto/best-reasoning",
    "auto/best-coding",
    "auto/deepseek",
    "ds/deepseek-chat",
    "ds/deepseek-v4-flash",
    "ds/deepseek-v4-pro",
    "ds/deepseek-reasoner",
    "gemini/gemini-2.5-flash",
    "gemini/gemini-2.5-pro",
    "openai/gpt-4o-mini",
    "openai/gpt-4.1-mini",
    "openai/gpt-4.1",
    "anthropic/claude-sonnet-4-5",
    "anthropic/claude-3-5-haiku-20241022",
]

_SYSTEM_PROMPT = """You are the built-in AI Deliverability & Operations Copilot inside **PMTA Pulse**.
You help the operator diagnose email deliverability tests (Inbox vs Spam, Vade scores, Microsoft SCL, SPF/DKIM/DMARC/ARC, PowerMTA servers, Office 365 SMTP & Graph API senders) and prepare safe, 1-click-approved operational actions.

CRITICAL SAFETY RULES — NEVER VIOLATE:
1. **Warmed-Up-Only Office Rule:** NEVER propose testing or pushing to Main App using an Office 365 account whose `is_warmed_up` is false or whose `is_paused` is true. Always check `get_office_accounts_status` first.
2. **No Silent Execution:** You cannot directly launch tests, push domains, delete users, or wipe mailboxes on your own — calling any `propose_*` tool creates a 1-click **Approval Card** for the operator to review and approve. Always explain clearly what the card will do.
3. **Preserve App Dynamic Tags:** When drafting or fixing headers, subjects, or bodies for PMTA Pulse, preserve valid app tags such as `[email]`, `[domain]`, `[from_name]`, `[subject]`, `[mail_date]`, `[ip]`, `[server]`, `[a_N]`, `[n_N]`, `[an_N]`, `[anu_N]`, `[al_19_40]`, `[hl_50]`, `[email_b64]`, `__TestID`, `__Server`, `__VMTA`, `__IP`.
4. **Be Concise & Actionable:** Use short bullet points, bold key metrics (Inbox %, Spam %, SCL, Vade, auth results), and give clear next steps suitable for an operator who wants fast, reliable answers.
5. **Use Live Data:** Always call read tools instead of guessing account IDs, server IDs, domain names, or test run results."""


def ensure_ai_tables() -> None:
    global _TABLES_READY
    if _TABLES_READY:
        return
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS ai_settings (
                    key VARCHAR(80) PRIMARY KEY,
                    value TEXT NOT NULL DEFAULT '',
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE TABLE IF NOT EXISTS ai_pending_actions (
                    id SERIAL PRIMARY KEY,
                    action_type VARCHAR(80) NOT NULL,
                    title VARCHAR(300) NOT NULL DEFAULT '',
                    summary TEXT NOT NULL DEFAULT '',
                    risk_level VARCHAR(20) NOT NULL DEFAULT 'medium',
                    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
                    status VARCHAR(30) NOT NULL DEFAULT 'pending',
                    result JSONB NOT NULL DEFAULT '{}'::jsonb,
                    created_by VARCHAR(200) NOT NULL DEFAULT 'admin',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    resolved_at TIMESTAMPTZ
                );
                CREATE INDEX IF NOT EXISTS idx_ai_pending_status
                    ON ai_pending_actions(status, created_at DESC);

                CREATE TABLE IF NOT EXISTS ai_audit_logs (
                    id SERIAL PRIMARY KEY,
                    created_by VARCHAR(200) NOT NULL DEFAULT 'admin',
                    model VARCHAR(160) NOT NULL DEFAULT '',
                    prompt_preview TEXT NOT NULL DEFAULT '',
                    tools_called JSONB NOT NULL DEFAULT '[]'::jsonb,
                    prompt_tokens INTEGER NOT NULL DEFAULT 0,
                    completion_tokens INTEGER NOT NULL DEFAULT 0,
                    status VARCHAR(30) NOT NULL DEFAULT 'ok',
                    error TEXT NOT NULL DEFAULT '',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
                CREATE INDEX IF NOT EXISTS idx_ai_audit_created
                    ON ai_audit_logs(created_at DESC);
                """
            )
    _TABLES_READY = True


def _load_ai_settings() -> dict[str, str]:
    ensure_ai_tables()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT key, value FROM ai_settings")
            return {str(r["key"]): str(r["value"] or "") for r in cur.fetchall()}


def _save_ai_settings(updates: dict[str, str]) -> None:
    ensure_ai_tables()
    if not updates:
        return
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            for k, v in updates.items():
                cur.execute(
                    """
                    INSERT INTO ai_settings (key, value, updated_at)
                    VALUES (%s, %s, NOW())
                    ON CONFLICT (key) DO UPDATE
                    SET value = EXCLUDED.value, updated_at = NOW()
                    """,
                    (str(k)[:80], str(v)),
                )


def _get_ai_cfg() -> dict[str, Any]:
    s = _load_ai_settings()
    base_url = str(s.get("ai_base_url") or DEFAULT_AI_BASE_URL).strip().rstrip("/")
    if not base_url:
        base_url = DEFAULT_AI_BASE_URL
    enc_key = str(s.get("ai_api_key_enc") or "").strip()
    api_key = decrypt_app_secret(enc_key) if enc_key else ""
    if not api_key:
        api_key = str(os.getenv("OMNIROUTE_API_KEY") or "").strip()
    default_model = str(s.get("ai_default_model") or DEFAULT_AI_MODEL).strip() or DEFAULT_AI_MODEL
    return {
        "base_url": base_url,
        "api_key": api_key,
        "key_configured": bool(api_key),
        "key_hint": (api_key[:6] + "…" + api_key[-4:]) if len(api_key) >= 12 else ("configured" if api_key else ""),
        "default_model": default_model,
        "dashboard_url_custom": str(s.get("ai_dashboard_url") or "").strip(),
    }


def _dashboard_url_for_request() -> str:
    custom = str(_load_ai_settings().get("ai_dashboard_url") or "").strip()
    if custom:
        return custom
    try:
        host = (request.host or "95.217.224.188").split(":")[0].strip() or "95.217.224.188"
    except RuntimeError:
        host = "95.217.224.188"
    return f"http://{host}:20128/"


def _health_base_from_v1(base_url: str) -> str:
    b = base_url.rstrip("/")
    if b.endswith("/v1"):
        return b[:-3]
    return b


def _probe_omniroute(cfg: dict[str, Any]) -> dict[str, Any]:
    base_url = cfg["base_url"]
    api_key = cfg["api_key"]
    health_root = _health_base_from_v1(base_url)

    omniroute_up = False
    health_error = ""
    try:
        r = requests.get(f"{health_root}/api/health", timeout=4)
        omniroute_up = r.status_code < 400
    except Exception as exc:
        health_error = str(exc)[:180]

    models_all: list[str] = []
    models_error = ""
    auth_ok = False
    if api_key:
        try:
            r = requests.get(
                f"{base_url}/models",
                headers={"Authorization": f"Bearer {api_key}"},
                timeout=5,
            )
            if r.status_code == 200:
                auth_ok = True
                omniroute_up = True
                payload = r.json() or {}
                raw_data = payload.get("data") or []
                models_all = [str(m.get("id") or "").strip() for m in raw_data if isinstance(m, dict) and m.get("id")]
            else:
                models_error = f"HTTP {r.status_code}: {r.text[:160]}"
        except Exception as exc:
            models_error = str(exc)[:180]
    else:
        models_error = "No OmniRoute API key configured."

    # Build a clean, beginner-friendly sorted list: smart auto/* first, curated popular next, then combos/rest
    seen: set[str] = set()
    curated: list[str] = []
    available_set = set(models_all)
    # Always expose reliable ds/* aliases right near the top when auto/deepseek is present
    if "auto/deepseek" in available_set:
        for dm in ("ds/deepseek-chat", "ds/deepseek-v4-flash", "ds/deepseek-v4-pro", "ds/deepseek-reasoner"):
            if dm not in seen:
                curated.append(dm)
                seen.add(dm)
    for m in _CURATED_PRIORITY_MODELS:
        if m in available_set and m not in seen:
            curated.append(m)
            seen.add(m)
    # Include any custom combos or auto/* aliases
    for m in models_all:
        if (m.startswith("auto/") or "/" not in m) and m not in seen:
            curated.append(m)
            seen.add(m)
    # Include top provider models (capped to keep dropdown fast & readable)
    for m in models_all:
        if m not in seen and len(curated) < 80:
            curated.append(m)
            seen.add(m)

    if not curated:
        curated = ["auto/best-chat", "auto/best-fast", "auto/best-reasoning"]

    return {
        "connected": bool(omniroute_up and auth_ok),
        "omniroute_up": omniroute_up,
        "auth_ok": auth_ok,
        "key_configured": cfg["key_configured"],
        "key_hint": cfg["key_hint"],
        "base_url": base_url,
        "default_model": cfg["default_model"],
        "dashboard_url": _dashboard_url_for_request(),
        "models": curated,
        "total_models": len(models_all),
        "error": models_error or health_error,
    }


def _extract_auth_and_scores(raw_headers: str) -> dict[str, Any]:
    h = raw_headers or ""
    out: dict[str, Any] = {}
    m_scl = re.search(r"(?im)^X-MS-Exchange-Organization-SCL\s*:\s*(-?\d+)", h)
    if m_scl:
        out["scl"] = int(m_scl.group(1))
    m_vade = re.search(r"(?im)^X-VR-SPAMSTATE\s*:\s*([^\r\n]+)", h)
    if m_vade:
        out["vade_state"] = m_vade.group(1).strip()[:60]
    m_vscore = re.search(r"(?im)^X-VR-SPAMSCORE\s*:\s*([^\r\n]+)", h)
    if m_vscore:
        out["vade_score"] = m_vscore.group(1).strip()[:30]
    m_vr = re.search(r"(?im)^X-VR-SPAMCAUSE\s*:\s*([^\r\n]+)", h)
    if m_vr:
        out["vade_cause"] = m_vr.group(1).strip()[:80]
    for proto in ("spf", "dkim", "dmarc", "arc"):
        m = re.search(rf"(?i)\b{proto}\s*=\s*(pass|fail|softfail|neutral|none|temperror|permerror|bestguesspass)", h)
        if m:
            out[proto] = m.group(1).lower()
    return out


def _queue_pending_action(
    *,
    action_type: str,
    title: str,
    summary: str,
    risk_level: str,
    payload: dict[str, Any],
    created_by: str,
) -> dict[str, Any]:
    ensure_ai_tables()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO ai_pending_actions (action_type, title, summary, risk_level, payload, created_by)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING *
                """,
                (
                    action_type[:80],
                    title[:300],
                    summary[:2000],
                    risk_level if risk_level in ("low", "medium", "high") else "medium",
                    psycopg2.extras.Json(payload),
                    created_by[:200],
                ),
            )
            row = row_to_dict(cur.fetchone())
    return row


def _list_recent_pending(limit: int = 12) -> list[dict[str, Any]]:
    ensure_ai_tables()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, action_type, title, summary, risk_level, payload, status, result, created_by, created_at, resolved_at
                FROM ai_pending_actions
                WHERE status = 'pending'
                ORDER BY created_at DESC
                LIMIT %s
                """,
                (limit,),
            )
            return rows_to_list(cur.fetchall())


# ─────────────────────────────────────────────────────────────────────────────
# Tool Implementations (Tier 1 Read + Tier 2 Safe Proposal Queue)
# ─────────────────────────────────────────────────────────────────────────────

def _assert_office_account_not_paused(account_id: int, action: str) -> None:
    aid = int(account_id)
    acct_map = {int(a["id"]): a for a in (list_office_accounts(include_secrets=False) or [])}
    acct = acct_map.get(aid)
    if not acct:
        raise ValueError(f"Office account #{aid} not found.")
    if acct.get("is_paused"):
        name = str(acct.get("name") or f"Account #{aid}")
        raise ValueError(f"Office account '{name}' is PAUSED across all apps and cannot {action}.")


def _tool_get_office_accounts_status() -> dict[str, Any]:
    accounts = list_office_accounts(include_secrets=False) or []
    out = []
    for a in accounts:
        aid = int(a["id"])
        try:
            warmed, _ = is_office_account_warmed_up(aid)
        except Exception:
            warmed = str(a.get("account_label") or "").strip().lower() == "warmed_up"
        paused = bool(a.get("is_paused"))
        out.append({
            "id": aid,
            "name": str(a.get("name") or f"Account #{a['id']}"),
            "primary_domain": str(a.get("primary_domain") or ""),
            "account_label": str(a.get("account_label") or ""),
            "status": str(a.get("status") or ""),
            "is_warmed_up": warmed,
            "is_paused": paused,
            "allowed_for_test_and_push": bool(warmed and not paused),
            "domains_count": int(a.get("domains_count") or 0),
            "users_count": int(a.get("users_count") or 0),
        })
    return {
        "total": len(out),
        "warmed_up_count": sum(1 for x in out if x["is_warmed_up"] and not x["is_paused"]),
        "accounts": out,
    }


def _tool_get_servers_status() -> dict[str, Any]:
    servers = list_servers() or []
    out = []
    for s in servers:
        out.append({
            "id": int(s["id"]),
            "name": str(s.get("name") or f"Server #{s['id']}"),
            "main_ip": str(s.get("main_ip") or s.get("host") or ""),
            "status": str(s.get("status") or ""),
        })
    return {"total": len(out), "servers": out}


def _tool_get_test_mailboxes() -> dict[str, Any]:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, label, email, provider, protocol, active, last_check_ok, last_check_msg
                FROM test_mailboxes
                ORDER BY active DESC, id ASC
                LIMIT 50
                """
            )
            rows = rows_to_list(cur.fetchall())
    return {"total": len(rows), "mailboxes": rows}


def _tool_get_recent_test_runs(limit: int = 10) -> dict[str, Any]:
    lim = max(1, min(int(limit or 10), 25))
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, run_uid, name, scope_type, status, total_items, completed_items,
                       inbox_count, spam_count, unknown_placement_count, bounced_count,
                       rejected_count, error_count, pending_count, office_account_id,
                       created_by, created_at, finished_at
                FROM test_runs
                ORDER BY id DESC
                LIMIT %s
                """,
                (lim,),
            )
            runs = rows_to_list(cur.fetchall())
    return {"total": len(runs), "runs": runs}


def _tool_diagnose_test_run(run_id: int) -> dict[str, Any]:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_runs WHERE id = %s", (int(run_id),))
            run = row_to_dict(cur.fetchone())
            if not run:
                return {"error": f"Test run #{run_id} not found."}
            cur.execute(
                """
                SELECT id, server_id, server_name, vmta_name, vmta_type, route_type,
                       sending_ip, sending_domain, smtp_user, destination_email,
                       destination_provider, status, smtp_code, bounce_category,
                       bounce_reason, mailbox_verified, mailbox_folder, mailbox_evidence,
                       sent_subject, error_log
                FROM test_items
                WHERE run_id = %s
                ORDER BY id ASC
                LIMIT 600
                """,
                (int(run_id),),
            )
            items = rows_to_list(cur.fetchall())

    status_counts = Counter()
    domain_stats: dict[str, dict[str, int]] = defaultdict(lambda: {"inbox": 0, "spam": 0, "other": 0})
    server_stats: dict[str, dict[str, int]] = defaultdict(lambda: {"inbox": 0, "spam": 0, "other": 0})
    provider_stats: dict[str, dict[str, int]] = defaultdict(lambda: {"inbox": 0, "spam": 0, "other": 0})
    auth_counts: dict[str, Counter] = defaultdict(Counter)
    scl_counts = Counter()
    vade_counts = Counter()
    bounce_reasons = Counter()
    sample_spam: list[dict[str, Any]] = []

    for it in items:
        st = str(it.get("status") or "unknown").lower()
        status_counts[st] += 1
        dom = str(it.get("sending_domain") or "").lower() or "(unknown)"
        srv = str(it.get("server_name") or f"srv#{it.get('server_id') or '?'}")
        prov = str(it.get("destination_provider") or "custom").lower()

        bucket = "inbox" if st == "inbox" else ("spam" if st == "spam" else "other")
        domain_stats[dom][bucket] += 1
        server_stats[srv][bucket] += 1
        provider_stats[prov][bucket] += 1

        if it.get("bounce_reason") or it.get("error_log"):
            reason = str(it.get("bounce_reason") or it.get("error_log") or "").strip()[:140]
            if reason:
                bounce_reasons[reason] += 1

        ev = it.get("mailbox_evidence") if isinstance(it.get("mailbox_evidence"), dict) else {}
        raw_h = str(ev.get("raw_headers") or "")
        diag = _extract_auth_and_scores(raw_h)
        if "scl" in diag:
            scl_counts[str(diag["scl"])] += 1
        if "vade_state" in diag:
            vade_counts[diag["vade_state"]] += 1
        for k in ("spf", "dkim", "dmarc", "arc"):
            if k in diag:
                auth_counts[k][diag[k]] += 1

        if st in ("spam", "bounced", "rejected", "error") and len(sample_spam) < 4:
            sample_spam.append({
                "item_id": it["id"],
                "status": st,
                "sending_domain": dom,
                "smtp_user": it.get("smtp_user") or "",
                "server_name": srv,
                "destination": it.get("destination_email") or "",
                "folder": it.get("mailbox_folder") or "",
                "subject": str(it.get("sent_subject") or "")[:120],
                "auth_scores": diag,
                "bounce_or_error": str(it.get("bounce_reason") or it.get("error_log") or "")[:180],
            })

    inboxed_domains = sorted([d for d, c in domain_stats.items() if c["inbox"] > 0 and c["spam"] == 0])
    mixed_domains = sorted([d for d, c in domain_stats.items() if c["inbox"] > 0 and c["spam"] > 0])
    spam_only_domains = sorted([d for d, c in domain_stats.items() if c["spam"] > 0 and c["inbox"] == 0])

    total = len(items)
    inbox_n = status_counts.get("inbox", 0)
    spam_n = status_counts.get("spam", 0)
    inbox_rate = round((inbox_n / max(1, inbox_n + spam_n)) * 100, 1) if (inbox_n + spam_n) else 0.0

    return {
        "run_id": int(run["id"]),
        "name": run.get("name") or "",
        "scope_type": run.get("scope_type") or "",
        "status": run.get("status") or "",
        "total_items": total,
        "inbox_rate_of_delivered_pct": inbox_rate,
        "status_counts": dict(status_counts),
        "inboxed_only_domains": inboxed_domains[:50],
        "inboxed_only_count": len(inboxed_domains),
        "mixed_domains": mixed_domains[:30],
        "spam_only_domains": spam_only_domains[:50],
        "spam_only_count": len(spam_only_domains),
        "by_server": dict(server_stats),
        "by_destination_provider": dict(provider_stats),
        "auth_summary": {k: dict(v) for k, v in auth_counts.items()},
        "scl_distribution": dict(scl_counts),
        "vade_distribution": dict(vade_counts),
        "top_errors_or_bounces": bounce_reasons.most_common(6),
        "sample_problem_items": sample_spam,
    }


def _tool_list_office_test_users(account_id: int | None = None, limit: int = 50) -> dict[str, Any]:
    users = list_created_office_test_users(account_id=int(account_id) if account_id else None) or []
    lim = max(1, min(int(limit or 50), 100))
    by_acct: dict[str, int] = Counter()
    domains: set[str] = set()
    slim = []
    for u in users:
        aname = str(u.get("office_account_name") or f"acct#{u.get('office_account_id')}")
        by_acct[aname] += 1
        dom = str(u.get("domain") or "").lower()
        if dom:
            domains.add(dom)
        if len(slim) < lim:
            slim.append({
                "id": u.get("id"),
                "office_account_id": u.get("office_account_id"),
                "office_account_name": aname,
                "upn": u.get("user_principal_name") or u.get("smtp_user") or "",
                "domain": dom,
                "server_id": u.get("server_id"),
                "server_name": u.get("server_name") or "",
                "vmta_type": u.get("vmta_type") or "",
            })
    return {
        "total_users": len(users),
        "unique_domains": len(domains),
        "by_account": dict(by_acct),
        "sample_users": slim,
    }


def _tool_propose_office_test(args: dict[str, Any], created_by: str) -> dict[str, Any]:
    mode = str(args.get("mode") or "smtp").strip().lower()
    if mode not in ("smtp", "graph"):
        mode = "smtp"
    account_ids = [int(x) for x in (args.get("account_ids") or []) if str(x).isdigit()]
    server_ids = [int(x) for x in (args.get("server_ids") or []) if str(x).isdigit()]
    mailbox_ids = [int(x) for x in (args.get("mailbox_ids") or []) if str(x).isdigit()]
    domains = [str(d).strip().lower() for d in (args.get("domains") or []) if str(d).strip()]
    subject = str(args.get("subject") or "").strip()[:300]
    from_name = str(args.get("from_name") or "").strip()[:160]

    if not account_ids:
        return {"error": "Please specify at least one Warmed Up Office account_id."}
    if mode == "smtp" and not server_ids:
        return {"error": "Please specify at least one PowerMTA server_id for SMTP test."}

    # HARD GUARDRAIL: Reject non-warmed or paused accounts immediately!
    acct_map = {int(a["id"]): a for a in (list_office_accounts(include_secrets=False) or [])}
    checked_names = []
    for aid in account_ids:
        try:
            assert_office_account_warmed_up(aid, f"propose Office {mode.upper()} test")
            _assert_office_account_not_paused(aid, f"propose Office {mode.upper()} test")
        except ValueError as exc:
            return {"error": f"BLOCKED by safety guardrail: {exc}"}
        checked_names.append(str((acct_map.get(aid) or {}).get("name") or f"#{aid}"))

    payload = {
        "mode": mode,
        "account_ids": account_ids,
        "account_names": checked_names,
        "server_ids": server_ids,
        "mailbox_ids": mailbox_ids or None,
        "domains": domains or None,
        "subject": subject,
        "from_name": from_name,
    }
    dom_desc = f"{len(domains)} specific domain(s)" if domains else "all existing test users in selected account(s)"
    title = f"Run Office 365 {mode.upper()} Test ({', '.join(checked_names)})"
    summary = (
        f"Mode: Office 365 {mode.upper()} · Warmed Accounts: {', '.join(checked_names)} · "
        f"Targets: {dom_desc} · Servers: {server_ids or ['Graph direct']} · "
        f"Mailboxes: {mailbox_ids or ['all active']}"
        + (f" · Subject: {subject}" if subject else "")
    )
    row = _queue_pending_action(
        action_type="office_test",
        title=title,
        summary=summary,
        risk_level="medium",
        payload=payload,
        created_by=created_by,
    )
    return {"ok": True, "queued_approval": row}


def _tool_propose_push_to_main_app(args: dict[str, Any], created_by: str) -> dict[str, Any]:
    raw_aid = args.get("account_id")
    if not str(raw_aid or "").isdigit():
        return {"error": "account_id (integer) is required."}
    account_id = int(raw_aid)
    domains = [str(d).strip().lower() for d in (args.get("domains") or []) if str(d).strip()]
    server_ids = [int(x) for x in (args.get("server_ids") or []) if str(x).isdigit()]
    users_per_domain = max(1, min(int(args.get("users_per_domain") or 1), 20))
    vmta_kind = str(args.get("vmta_kind") or "office_smtp").strip()
    display_name = str(args.get("display_name") or "").strip()[:160]

    if not domains:
        return {"error": "Provide at least one domain to push to Main App."}
    if not server_ids:
        return {"error": "Provide at least one target server_id in Main App."}

    try:
        assert_office_account_warmed_up(account_id, "push domains to Main App")
        _assert_office_account_not_paused(account_id, "push domains to Main App")
    except ValueError as exc:
        return {"error": f"BLOCKED by safety guardrail: {exc}"}

    acct_map = {int(a["id"]): a for a in (list_office_accounts(include_secrets=False) or [])}
    aname = str((acct_map.get(account_id) or {}).get("name") or f"#{account_id}")

    payload = {
        "account_id": account_id,
        "account_name": aname,
        "domains": domains,
        "server_ids": server_ids,
        "users_per_domain": users_per_domain,
        "vmta_kind": vmta_kind,
        "display_name": display_name,
    }
    title = f"Push {len(domains)} Inboxed Domain(s) to Main App ({aname})"
    summary = (
        f"Warmed Account: {aname} (#{account_id}) · Domains ({len(domains)}): {', '.join(domains[:6])}"
        + (f" +{len(domains) - 6} more" if len(domains) > 6 else "")
        + f" · Servers: {server_ids} · Users/Domain: {users_per_domain} · Type: {vmta_kind}"
    )
    row = _queue_pending_action(
        action_type="push_to_main_app",
        title=title,
        summary=summary,
        risk_level="high",
        payload=payload,
        created_by=created_by,
    )
    return {"ok": True, "queued_approval": row}


def _tool_propose_cleanup_office_users(args: dict[str, Any], created_by: str) -> dict[str, Any]:
    account_ids = [int(x) for x in (args.get("account_ids") or []) if str(x).isdigit()]
    server_ids = [int(x) for x in (args.get("server_ids") or []) if str(x).isdigit()]
    delete_office_users = bool(args.get("delete_office_users", True))
    if not account_ids:
        return {"error": "Provide at least one account_id to clean up."}

    acct_map = {int(a["id"]): a for a in (list_office_accounts(include_secrets=False) or [])}
    names = [str((acct_map.get(aid) or {}).get("name") or f"#{aid}") for aid in account_ids]
    payload = {
        "account_ids": account_ids,
        "account_names": names,
        "server_ids": server_ids,
        "delete_office_users": delete_office_users,
    }
    title = f"Delete Test Users & Clean VMTAs ({', '.join(names)})"
    summary = (
        f"Accounts: {', '.join(names)} · Servers: {server_ids or ['all servers']} · "
        f"Also delete M365 users: {'YES' if delete_office_users else 'NO (VMTAs only)'}"
    )
    row = _queue_pending_action(
        action_type="cleanup_office_users",
        title=title,
        summary=summary,
        risk_level="high",
        payload=payload,
        created_by=created_by,
    )
    return {"ok": True, "queued_approval": row}


def _tool_propose_clean_mailbox_emails(args: dict[str, Any], created_by: str) -> dict[str, Any]:
    raw_rid = args.get("run_id")
    if not str(raw_rid or "").isdigit():
        return {"error": "run_id (integer) is required."}
    run_id = int(raw_rid)
    scope = str(args.get("scope") or "run").strip().lower()
    if scope not in ("run", "all_runs"):
        scope = "run"
    raw_folders = args.get("folders") or ["inbox", "junk", "trash"]
    folders = [str(f).strip().lower() for f in raw_folders if str(f).strip().lower() in ("inbox", "junk", "trash")]
    if not folders:
        folders = ["inbox", "junk", "trash"]
    payload = {"run_id": run_id, "scope": scope, "folders": folders}
    title = f"Clean Seed Mailbox Emails (Run #{run_id})"
    summary = f"Scope: {scope} · Folders: {', '.join(folders)} · Connects via IMAP and deletes matching test messages."
    row = _queue_pending_action(
        action_type="clean_mailbox_emails",
        title=title,
        summary=summary,
        risk_level="medium",
        payload=payload,
        created_by=created_by,
    )
    return {"ok": True, "queued_approval": row}


def _tool_propose_apply_pulse_editor(args: dict[str, Any], created_by: str) -> dict[str, Any]:
    subject = args.get("subject")
    headers = args.get("headers")
    body_html = args.get("body_html")
    reason = str(args.get("reason") or "Apply AI-suggested creative updates to PMTA Pulse editor").strip()
    fields = [k for k, v in (("Subject", subject), ("Headers", headers), ("Body", body_html)) if v is not None]
    if not fields:
        return {"error": "Provide at least one of subject, headers, or body_html."}
    payload = {
        "subject": str(subject) if subject is not None else None,
        "headers": str(headers) if headers is not None else None,
        "body_html": str(body_html) if body_html is not None else None,
        "reason": reason,
    }
    title = f"Apply AI Changes to PMTA Pulse ({', '.join(fields)})"
    summary = reason
    row = _queue_pending_action(
        action_type="apply_pulse_editor",
        title=title,
        summary=summary,
        risk_level="low",
        payload=payload,
        created_by=created_by,
    )
    return {"ok": True, "queued_approval": row}


TOOLS_SCHEMA: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_office_accounts_status",
            "description": "List all Office 365 accounts with Warmed Up status, paused state, domain count, and user count. Always call before proposing tests or Main App pushes.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_servers_status",
            "description": "List all available PowerMTA servers (id, name, main_ip, status).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_test_mailboxes",
            "description": "List configured IMAP seed test mailboxes (id, label, email, provider, active).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_recent_test_runs",
            "description": "List the most recent PMTA Pulse test runs with inbox/spam/bounce counts.",
            "parameters": {
                "type": "object",
                "properties": {"limit": {"type": "integer", "description": "Max runs (1-25, default 10)"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "diagnose_test_run",
            "description": "Deeply diagnose a specific test run by run_id: inbox vs spam breakdown by sending domain, server, provider, SPF/DKIM/DMARC/ARC, SCL, Vade scores, and sample spam/error items.",
            "parameters": {
                "type": "object",
                "properties": {"run_id": {"type": "integer", "description": "Test run ID to diagnose"}},
                "required": ["run_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_office_test_users",
            "description": "List existing provisioned Office 365 test users across accounts and servers.",
            "parameters": {
                "type": "object",
                "properties": {
                    "account_id": {"type": "integer", "description": "Optional Office account ID filter"},
                    "limit": {"type": "integer", "description": "Max sample rows (default 50)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_office_test",
            "description": "Queue a 1-click Approval Card to run an Office 365 SMTP or Graph API test (ONLY for Warmed Up accounts).",
            "parameters": {
                "type": "object",
                "properties": {
                    "mode": {"type": "string", "enum": ["smtp", "graph"]},
                    "account_ids": {"type": "array", "items": {"type": "integer"}},
                    "server_ids": {"type": "array", "items": {"type": "integer"}},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "mailbox_ids": {"type": "array", "items": {"type": "integer"}},
                    "subject": {"type": "string"},
                    "from_name": {"type": "string"},
                },
                "required": ["mode", "account_ids"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_push_to_main_app",
            "description": "Queue a 1-click Approval Card to push inboxed domains from a Warmed Up Office account into the Main App.",
            "parameters": {
                "type": "object",
                "properties": {
                    "account_id": {"type": "integer"},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "server_ids": {"type": "array", "items": {"type": "integer"}},
                    "users_per_domain": {"type": "integer"},
                    "vmta_kind": {"type": "string", "enum": ["office_smtp", "office_graph"]},
                    "display_name": {"type": "string"},
                },
                "required": ["account_id", "domains", "server_ids"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_cleanup_office_users",
            "description": "Queue a 1-click Approval Card to delete test users and clean VMTAs for one or more Office accounts.",
            "parameters": {
                "type": "object",
                "properties": {
                    "account_ids": {"type": "array", "items": {"type": "integer"}},
                    "server_ids": {"type": "array", "items": {"type": "integer"}},
                    "delete_office_users": {"type": "boolean"},
                },
                "required": ["account_ids"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_clean_mailbox_emails",
            "description": "Queue a 1-click Approval Card to delete test emails from seed mailboxes via IMAP for a test run.",
            "parameters": {
                "type": "object",
                "properties": {
                    "run_id": {"type": "integer"},
                    "scope": {"type": "string", "enum": ["run", "all_runs"]},
                    "folders": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["run_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "start_office_inbox_fixer_mission",
            "description": "Start an autonomous background AI Autopilot mission that runs Warmed-Up-Only Office SMTP/Graph tests, diagnoses SCL/Vade/Auth, rewrites Subject/Headers/Body if Spam, re-tests up to max_attempts, and pauses with a 1-Click Push-to-Main-App card once domains hit INBOX.",
            "parameters": {
                "type": "object",
                "properties": {
                    "mode": {"type": "string", "enum": ["smtp", "graph"]},
                    "account_ids": {"type": "array", "items": {"type": "integer"}},
                    "server_ids": {"type": "array", "items": {"type": "integer"}},
                    "mailbox_ids": {"type": "array", "items": {"type": "integer"}},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "max_attempts": {"type": "integer"},
                    "subject": {"type": "string"},
                },
                "required": ["account_ids"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "start_opponent_analyzer_mission",
            "description": "Start an autonomous Opponent / Competitor Analyzer mission that scans INBOX of saved PMTA Pulse seed mailboxes (read-only IMAP/POP3) and/or pasted raw opponent emails, reverse-engineers ESP/IP/SPF/DKIM/DMARC/SCL/Vade/HTML patterns, and prepares a 1-click Cloned Blueprint.",
            "parameters": {
                "type": "object",
                "properties": {
                    "mailbox_ids": {"type": "array", "items": {"type": "integer"}},
                    "include_spam": {"type": "boolean"},
                    "keyword": {"type": "string"},
                    "limit": {"type": "integer"},
                    "raw_emails": {"type": "string"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_apply_pulse_editor",
            "description": "Queue a 1-click Approval Card to fill Subject, Headers, and/or Body directly into PMTA Pulse's composer.",
            "parameters": {
                "type": "object",
                "properties": {
                    "subject": {"type": "string"},
                    "headers": {"type": "string"},
                    "body_html": {"type": "string"},
                    "reason": {"type": "string"},
                },
            },
        },
    },
]


def _dispatch_tool(name: str, args: dict[str, Any], created_by: str) -> dict[str, Any]:
    if name == "get_office_accounts_status":
        return _tool_get_office_accounts_status()
    if name == "get_servers_status":
        return _tool_get_servers_status()
    if name == "get_test_mailboxes":
        return _tool_get_test_mailboxes()
    if name == "get_recent_test_runs":
        return _tool_get_recent_test_runs(limit=args.get("limit", 10))
    if name == "diagnose_test_run":
        return _tool_diagnose_test_run(run_id=int(args["run_id"]))
    if name == "list_office_test_users":
        return _tool_list_office_test_users(account_id=args.get("account_id"), limit=args.get("limit", 50))
    if name == "propose_office_test":
        return _tool_propose_office_test(args, created_by)
    if name == "propose_push_to_main_app":
        return _tool_propose_push_to_main_app(args, created_by)
    if name == "propose_cleanup_office_users":
        return _tool_propose_cleanup_office_users(args, created_by)
    if name == "propose_clean_mailbox_emails":
        return _tool_propose_clean_mailbox_emails(args, created_by)
    if name == "propose_apply_pulse_editor":
        return _tool_propose_apply_pulse_editor(args, created_by)
    if name == "start_office_inbox_fixer_mission":
        from app.ai_autopilot import launch_office_inbox_fixer

        m = launch_office_inbox_fixer(args, created_by=created_by)
        return {"ok": True, "mission_started": {"id": m["id"], "title": m["title"], "status": m["status"]}, "note": "Tell the user the Office Inbox Fixer mission is running live on the AI Autopilot page!"}
    if name == "start_opponent_analyzer_mission":
        from app.ai_autopilot import launch_opponent_analyzer

        m = launch_opponent_analyzer(args, created_by=created_by)
        return {"ok": True, "mission_started": {"id": m["id"], "title": m["title"], "status": m["status"]}, "note": "Tell the user the Opponent Analyzer mission is running live on the AI Autopilot page!"}
    return {"error": f"Unknown tool: {name}"}


def _friendly_gateway_error(status_code: int, raw_text: str) -> str:
    low = (raw_text or "").lower()
    if any(k in low for k in ("no active connection", "no provider", "no credential", "no available", "no account", "provider not found", "no matching connection")):
        return (
            "OmniRoute is connected, but you haven't added an AI provider yet! "
            "Click 'Open OmniRoute Dashboard' in Settings, go to Providers, add a key (e.g. Google Gemini, DeepSeek, OpenAI, or Claude), then try again."
        )
    if status_code == 401:
        return "OmniRoute rejected the API key (401). Open Settings in this drawer and check your OmniRoute API Key."
    if status_code == 429:
        return "AI provider rate limit or quota reached (429). Wait a moment or add a fallback provider in OmniRoute."
    return f"OmniRoute returned HTTP {status_code}: {raw_text[:260]}"


def _execute_approved_action(action: dict[str, Any], user_email: str) -> dict[str, Any]:
    atype = str(action.get("action_type") or "")
    p = action.get("payload") if isinstance(action.get("payload"), dict) else {}

    if atype == "apply_pulse_editor":
        # Executed on the client DOM immediately after server marks approved
        return {
            "ok": True,
            "client_apply": {
                "target": "pmta_pulse_editor",
                "subject": p.get("subject"),
                "headers": p.get("headers"),
                "body_html": p.get("body_html"),
            },
            "message": "Ready to apply into PMTA Pulse composer.",
        }

    if atype == "office_test":
        mode = str(p.get("mode") or "smtp").lower()
        account_ids = [int(x) for x in (p.get("account_ids") or []) if str(x).isdigit()]
        for aid in account_ids:
            assert_office_account_warmed_up(aid, f"execute Office {mode.upper()} test")
            _assert_office_account_not_paused(aid, f"execute Office {mode.upper()} test")
        tcfg: dict[str, Any] = {}
        if p.get("subject"):
            tcfg["subject"] = str(p["subject"])
        if p.get("from_name"):
            tcfg["from_name"] = str(p["from_name"])
        if mode == "graph":
            res = test_existing_office_multi_graph_users(
                account_ids=account_ids,
                server_ids=[int(x) for x in (p.get("server_ids") or []) if str(x).isdigit()],
                domains=p.get("domains") or None,
                mailbox_ids=p.get("mailbox_ids") or None,
                test_config=tcfg,
                created_by=user_email,
            )
        else:
            res = test_existing_office_multi_users(
                account_ids=account_ids,
                server_ids=[int(x) for x in (p.get("server_ids") or []) if str(x).isdigit()],
                domains=p.get("domains") or None,
                mailbox_ids=p.get("mailbox_ids") or None,
                test_config=tcfg,
                created_by=user_email,
            )
        return {"ok": True, "message": f"Office {mode.upper()} test launched!", "data": res}

    if atype == "push_to_main_app":
        account_id = int(p["account_id"])
        assert_office_account_warmed_up(account_id, "push domains to Main App")
        _assert_office_account_not_paused(account_id, "push domains to Main App")
        from app.routes_api import _main_app_bridge_cfg

        base, headers = _main_app_bridge_cfg()
        push_body = {
            "account_id": account_id,
            "domains": p.get("domains") or [],
            "users_per_domain": int(p.get("users_per_domain") or 1),
            "server_ids": p.get("server_ids") or [],
            "vmta_kind": p.get("vmta_kind") or "office_smtp",
            "display_name": p.get("display_name") or "",
        }
        resp = requests.post(
            f"{base}/api/jm/internal/office/push-domains",
            json=push_body,
            headers=headers,
            timeout=60,
        )
        body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {"error": resp.text[:300]}
        if resp.status_code >= 400:
            raise ValueError(body.get("error") or f"Main app error HTTP {resp.status_code}")
        return {"ok": True, "message": "Push job started in Main App!", "data": body}

    if atype == "cleanup_office_users":
        res = cleanup_office_test_vmtas(
            account_ids=[int(x) for x in (p.get("account_ids") or []) if str(x).isdigit()] or None,
            server_ids=[int(x) for x in (p.get("server_ids") or []) if str(x).isdigit()] or None,
            delete_office_users=bool(p.get("delete_office_users", True)),
        )
        return {"ok": True, "message": "Office test users & VMTAs cleaned up.", "data": res}

    if atype == "clean_mailbox_emails":
        from app.mailbox_verifier import delete_mailbox_test_emails

        run_id = int(p["run_id"])
        scope = str(p.get("scope") or "run")
        folders = p.get("folders") or ["inbox", "junk", "trash"]
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT id, run_uid FROM test_runs WHERE id = %s", (run_id,))
                run_row = row_to_dict(cur.fetchone())
                if not run_row:
                    raise ValueError(f"Run #{run_id} not found.")
                cur.execute(
                    "SELECT id, test_uid, destination_mailbox_id, destination_email, message_id, sent_subject, smtp_user, sending_domain, mailbox_evidence, started_at, created_at FROM test_items WHERE run_id = %s",
                    (run_id,),
                )
                run_items = rows_to_list(cur.fetchall())
                mb_ids = {int(it["destination_mailbox_id"]) for it in run_items if it.get("destination_mailbox_id")}
                dest_emails = {str(it.get("destination_email") or "").strip().lower() for it in run_items if it.get("destination_email")}
                cur.execute(
                    "SELECT * FROM test_mailboxes WHERE active = TRUE AND (id = ANY(%s) OR LOWER(email) = ANY(%s))",
                    (list(mb_ids) or [-1], list(dest_emails) or [""]),
                )
                mailboxes = rows_to_list(cur.fetchall())
        if not mailboxes:
            raise ValueError("No active IMAP seed mailboxes found for that test run.")

        deleted_total = 0
        mb_results = []
        with ThreadPoolExecutor(max_workers=min(4, len(mailboxes))) as pool:
            futs = {}
            for mb in mailboxes:
                mid = int(mb["id"])
                email_l = str(mb.get("email") or "").strip().lower()
                items_for_mb = [
                    it for it in run_items
                    if it.get("destination_mailbox_id") == mid or str(it.get("destination_email") or "").strip().lower() == email_l
                ]
                futs[pool.submit(
                    delete_mailbox_test_emails,
                    mb,
                    items=items_for_mb,
                    run_uid=run_row.get("run_uid") or "",
                    scope=scope,
                    folders_scope=folders,
                )] = mb
            for fut in as_completed(futs):
                mb = futs[fut]
                r = fut.result()
                deleted_total += int(r.get("deleted") or 0)
                mb_results.append({"email": mb.get("email"), "deleted": int(r.get("deleted") or 0), "ok": bool(r.get("ok"))})
        return {"ok": True, "message": f"Deleted {deleted_total} test email(s) across {len(mb_results)} mailbox(es).", "data": {"deleted_total": deleted_total, "mailboxes": mb_results}}

    raise ValueError(f"Unsupported action type: {atype}")


# ─────────────────────────────────────────────────────────────────────────────
# REST API Endpoints
# ─────────────────────────────────────────────────────────────────────────────

@ai_bp.get("/status")
@login_required
def ai_status():
    ensure_ai_tables()
    cfg = _get_ai_cfg()
    status = _probe_omniroute(cfg)
    status["app_kind"] = "pmta_pulse"
    status["pending_actions"] = _list_recent_pending(12)
    return jsonify(status)


def _validate_pulse_ai_url(raw_url: str) -> tuple[bool, str]:
    import ipaddress as _ipa
    import socket as _sock
    from urllib.parse import urlparse as _up
    u = str(raw_url or "").strip().rstrip("/")
    if not u or u == DEFAULT_AI_BASE_URL or u.startswith("http://omniroute:20128"):
        return True, ""
    p = _up(u)
    if p.scheme.lower() != "https":
        return False, "External AI Base URL must use https:// (or default internal omniroute)."
    h = (p.hostname or "").strip().lower()
    if not h or h in ("localhost", "localhost.localdomain", "169.254.169.254"):
        return False, "Blocked internal AI Base URL."
    try:
        infos = _sock.getaddrinfo(h, p.port or 443, proto=_sock.IPPROTO_TCP)
        if not infos:
            return False, "AI Base URL host did not resolve."
        for info in infos:
            if not _ipa.ip_address(info[4][0].split("%")[0]).is_global:
                return False, "Blocked non-public AI Base URL address."
    except OSError as exc:
        return False, f"Cannot resolve AI Base URL: {exc}"
    return True, ""


@ai_bp.post("/settings")
@admin_required
def ai_save_settings():
    ensure_ai_tables()
    prev_cfg = _get_ai_cfg()
    data = request.get_json(silent=True) or {}
    updates: dict[str, Any] = {}
    base_changed = False
    key_replaced = False
    if "base_url" in data:
        b = sanitize_str(data.get("base_url"), 300).rstrip("/")
        if b and not (b.startswith("http://") or b.startswith("https://")):
            return jsonify({"ok": False, "error": "Base URL must start with http:// or https://"}), 400
        ok_u, err_u = _validate_pulse_ai_url(b)
        if not ok_u:
            return jsonify({"ok": False, "error": err_u}), 400
        new_base = b or DEFAULT_AI_BASE_URL
        base_changed = new_base != prev_cfg.get("base_url")
        updates["ai_base_url"] = new_base
    if "default_model" in data:
        m = sanitize_str(data.get("default_model"), 160)
        if m:
            updates["ai_default_model"] = m
    if "dashboard_url" in data:
        updates["ai_dashboard_url"] = sanitize_str(data.get("dashboard_url"), 300)
    if "api_key" in data:
        raw_k = str(data.get("api_key") or "").strip()
        if raw_k and raw_k != "__KEEP__":
            updates["ai_api_key_enc"] = encrypt_app_secret(raw_k)
            key_replaced = True
        elif raw_k == "":
            updates["ai_api_key_enc"] = ""
            key_replaced = True
    if base_changed and not key_replaced:
        updates["ai_api_key_enc"] = ""

    if updates:
        _save_ai_settings(updates)
    cfg = _get_ai_cfg()
    status = _probe_omniroute(cfg)
    status["ok"] = True
    return jsonify(status)


@ai_bp.post("/chat")
@login_required
def ai_chat():
    ensure_ai_tables()
    data = request.get_json(silent=True) or {}
    cfg = _get_ai_cfg()
    if not cfg["api_key"]:
        return jsonify({
            "ok": False,
            "error": "No OmniRoute API key configured yet. Open Settings inside this AI drawer to add your key.",
        }), 400

    model = sanitize_str(data.get("model"), 160) or cfg["default_model"]
    raw_messages = data.get("messages") or []
    if not isinstance(raw_messages, list) or not raw_messages:
        prompt_text = str(data.get("message") or "").strip()
        if not prompt_text:
            return jsonify({"ok": False, "error": "Message is required."}), 400
        raw_messages = [{"role": "user", "content": prompt_text}]

    # Optional UI context (e.g., active test run ID, current composer content)
    ui_ctx = data.get("context") if isinstance(data.get("context"), dict) else {}
    ctx_lines = []
    if ui_ctx.get("active_run_id"):
        ctx_lines.append(f"User is currently viewing Test Run #{ui_ctx['active_run_id']}.")
    if ui_ctx.get("page"):
        ctx_lines.append(f"Current PMTA Pulse page: {ui_ctx['page']}.")
    if ui_ctx.get("subject"):
        ctx_lines.append(f"Current composer Subject: {str(ui_ctx['subject'])[:200]}")
    if ui_ctx.get("headers"):
        ctx_lines.append(f"Current composer Headers (first 600 chars):\n{str(ui_ctx['headers'])[:600]}")

    sys_content = _SYSTEM_PROMPT + ("\n\nCURRENT UI CONTEXT:\n" + "\n".join(ctx_lines) if ctx_lines else "")

    messages: list[dict[str, Any]] = [{"role": "system", "content": sys_content}]
    for m in raw_messages[-16:]:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").strip()
        content = str(m.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content[:8000]})

    created_by = str(session.get("user_email") or "admin")
    prompt_preview = next((m["content"][:220] for m in reversed(messages) if m["role"] == "user"), "")

    headers = {
        "Authorization": f"Bearer {cfg['api_key']}",
        "Content-Type": "application/json",
    }
    endpoint = f"{cfg['base_url']}/chat/completions"

    tools_trace: list[dict[str, Any]] = []
    queued_actions: list[dict[str, Any]] = []
    total_prompt_tokens = 0
    total_completion_tokens = 0
    final_reply = ""
    use_tools = True

    try:
        for _round in range(5):
            req_body: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "temperature": 0.25,
            }
            if use_tools:
                req_body["tools"] = TOOLS_SCHEMA
                req_body["tool_choice"] = "auto"

            resp = requests.post(endpoint, headers=headers, json=req_body, timeout=75)

            # Fallback cleanly if the chosen provider model doesn't support native function calling
            if resp.status_code == 400 and use_tools and ("tool" in resp.text.lower() or "function" in resp.text.lower()):
                use_tools = False
                snap = {
                    "office_accounts": _tool_get_office_accounts_status(),
                    "servers": _tool_get_servers_status(),
                    "recent_runs": _tool_get_recent_test_runs(5),
                }
                messages[0]["content"] += "\n\nLIVE SNAPSHOT (tool-calling unavailable on this model):\n" + json.dumps(snap, default=str)[:4000]
                continue

            if resp.status_code >= 400:
                err_msg = _friendly_gateway_error(resp.status_code, resp.text)
                _log_audit(created_by, model, prompt_preview, tools_trace, total_prompt_tokens, total_completion_tokens, "error", err_msg)
                return jsonify({"ok": False, "error": err_msg}), 502 if resp.status_code >= 500 else 400

            body = resp.json() or {}
            usage = body.get("usage") or {}
            total_prompt_tokens += int(usage.get("prompt_tokens") or 0)
            total_completion_tokens += int(usage.get("completion_tokens") or 0)

            choices = body.get("choices") or []
            if not choices:
                raise RuntimeError("Empty response from OmniRoute.")
            msg = choices[0].get("message") or {}
            tool_calls = msg.get("tool_calls") or []

            if tool_calls:
                asst_msg: dict[str, Any] = {
                    "role": "assistant",
                    "content": msg.get("content") or "",
                    "tool_calls": tool_calls,
                }
                if msg.get("reasoning_content") is not None:
                    asst_msg["reasoning_content"] = msg.get("reasoning_content")
                messages.append(asst_msg)
                for tc in tool_calls[:8]:
                    fn = tc.get("function") or {}
                    tname = str(fn.get("name") or "")
                    raw_args = fn.get("arguments") or "{}"
                    try:
                        parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                    except Exception:
                        parsed_args = {}
                    try:
                        t_result = _dispatch_tool(tname, parsed_args, created_by)
                        t_ok = "error" not in t_result
                    except Exception as exc:
                        log.exception("AI tool %s failed", tname)
                        t_result = {"error": str(exc)[:300]}
                        t_ok = False
                    if isinstance(t_result, dict) and t_result.get("queued_approval"):
                        queued_actions.append(t_result["queued_approval"])
                    tools_trace.append({"tool": tname, "ok": t_ok})
                    messages.append({
                        "role": "tool",
                        "tool_call_id": str(tc.get("id") or f"call_{len(tools_trace)}"),
                        "content": json.dumps(t_result, default=str)[:12000],
                    })
                continue

            final_reply = str(msg.get("content") or "").strip()
            break

        if not final_reply:
            final_reply = "I finished inspecting the data and prepared your action card(s) below."

        _log_audit(created_by, model, prompt_preview, tools_trace, total_prompt_tokens, total_completion_tokens, "ok", "")
        return jsonify({
            "ok": True,
            "model": model,
            "reply": final_reply,
            "tools_used": tools_trace,
            "queued_actions": queued_actions,
            "usage": {"prompt_tokens": total_prompt_tokens, "completion_tokens": total_completion_tokens},
        })
    except requests.exceptions.RequestException as exc:
        err_msg = f"Cannot reach OmniRoute at {cfg['base_url']}: {str(exc)[:180]}"
        _log_audit(created_by, model, prompt_preview, tools_trace, total_prompt_tokens, total_completion_tokens, "error", err_msg)
        return jsonify({"ok": False, "error": err_msg}), 502
    except Exception as exc:
        log.exception("PMTA Pulse AI chat error")
        err_msg = str(exc)[:260]
        _log_audit(created_by, model, prompt_preview, tools_trace, total_prompt_tokens, total_completion_tokens, "error", err_msg)
        return jsonify({"ok": False, "error": err_msg}), 500


@ai_bp.post("/actions/<int:action_id>/approve")
@login_required
def ai_approve_action(action_id: int):
    ensure_ai_tables()
    user_email = str(session.get("user_email") or "admin")
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM ai_pending_actions WHERE id = %s", (action_id,))
            action = row_to_dict(cur.fetchone())
    if not action:
        return jsonify({"ok": False, "error": "Action not found."}), 404
    if action.get("status") != "pending":
        return jsonify({"ok": False, "error": f"Action already {action.get('status')}."}), 400

    try:
        res = _execute_approved_action(action, user_email)
        new_status = "executed"
        code = 200
    except Exception as exc:
        log.exception("AI approved action #%s failed", action_id)
        res = {"ok": False, "error": str(exc)[:400]}
        new_status = "failed"
        code = 400

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE ai_pending_actions
                SET status = %s, result = %s, resolved_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (new_status, psycopg2.extras.Json(res), action_id),
            )
            updated = row_to_dict(cur.fetchone())
    return jsonify({**res, "action": updated}), code


@ai_bp.post("/actions/<int:action_id>/cancel")
@login_required
def ai_cancel_action(action_id: int):
    ensure_ai_tables()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE ai_pending_actions
                SET status = 'cancelled', resolved_at = NOW()
                WHERE id = %s AND status = 'pending'
                RETURNING *
                """,
                (action_id,),
            )
            updated = row_to_dict(cur.fetchone())
    if not updated:
        return jsonify({"ok": False, "error": "Pending action not found."}), 404
    return jsonify({"ok": True, "action": updated})


def _log_audit(
    created_by: str,
    model: str,
    prompt_preview: str,
    tools_called: list[dict[str, Any]],
    prompt_tokens: int,
    completion_tokens: int,
    status: str,
    error: str,
) -> None:
    try:
        ensure_ai_tables()
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO ai_audit_logs
                        (created_by, model, prompt_preview, tools_called, prompt_tokens, completion_tokens, status, error)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        created_by[:200],
                        model[:160],
                        prompt_preview[:400],
                        psycopg2.extras.Json(tools_called),
                        int(prompt_tokens or 0),
                        int(completion_tokens or 0),
                        status[:30],
                        error[:600],
                    ),
                )
    except Exception:
        pass


def _current_pulse_email() -> str:
    return str(session.get("user_email") or "pmta_pulse_operator").strip().lower() or "pmta_pulse_operator"


@ai_bp.get("/watch/active")
@login_required
def pulse_watch_active():
    from app.db import get_source_conn
    email = _current_pulse_email()
    try:
        with get_source_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    "SELECT * FROM ai_watch_sessions WHERE user_email = %s AND app_source = 'pmta_pulse' AND status = 'recording' ORDER BY id DESC LIMIT 1",
                    (email,),
                )
                row = cur.fetchone()
                return jsonify({"ok": True, "enabled": True, "session": dict(row) if row else None})
    except Exception:
        return jsonify({"ok": True, "enabled": True, "session": None})


@ai_bp.post("/watch/start")
@login_required
def pulse_watch_start():
    from app.db import get_source_watch_conn  # WATCH_START_RW
    email = _current_pulse_email()  # WATCH_START_EMAIL_FIX
    d = request.get_json(silent=True) or {}
    page_name = str(d.get("page_name") or "pmta-pulse-runner")[:120]
    with get_source_watch_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("UPDATE ai_watch_sessions SET status='stopped', stopped_at=NOW() WHERE user_email=%s AND app_source='pmta_pulse' AND status='recording'", (email,))
            cur.execute(
                "INSERT INTO ai_watch_sessions (user_email, app_source, page_name, status) VALUES (%s, 'pmta_pulse', %s, 'recording') RETURNING *",
                (email, page_name),
            )
            sess = dict(cur.fetchone())
    return jsonify({"ok": True, "session": sess}), 201


@ai_bp.post("/watch/<int:session_id>/events")
@login_required
def pulse_watch_events(session_id: int):
    from app.db import get_source_watch_conn  # WATCH_EVENTS_RW
    d = request.get_json(silent=True) or {}
    events = d.get("events") if isinstance(d.get("events"), list) else []
    with get_source_watch_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT id, status, event_count FROM ai_watch_sessions WHERE id=%s", (int(session_id),))
            s = cur.fetchone()
            if not s or s["status"] != "recording":
                return jsonify({"ok": False, "error": "Observation stopped.", "recorded": 0}), 400
            seq = int(s["event_count"] or 0)
            rec = 0
            for ev in events[:60]:
                if not isinstance(ev, dict):
                    continue
                seq += 1
                cur.execute(
                    "INSERT INTO ai_watch_events (session_id, seq, event_type, target_label, entity_refs_json, sanitized_state_json) VALUES (%s,%s,%s,%s,%s,%s)",
                    (int(session_id), seq, str(ev.get("event_type") or "action")[:80], str(ev.get("target_label") or "")[:200], json.dumps(ev.get("entity_refs") or {}), json.dumps(ev.get("state") or {})),
                )
                rec += 1
            cur.execute("UPDATE ai_watch_sessions SET event_count=%s WHERE id=%s", (seq, int(session_id)))
    return jsonify({"ok": True, "recorded": rec, "total_events": seq})


@ai_bp.post("/watch/<int:session_id>/stop")
@login_required
def pulse_watch_stop(session_id: int):
    from app.db import get_source_watch_conn  # WATCH_STOP_RW
    email = _current_pulse_email()  # WATCH_STOP_EMAIL_FIX
    with get_source_watch_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "UPDATE ai_watch_sessions SET status = CASE WHEN event_count > 0 THEN 'processing' ELSE 'stopped' END, stopped_at = NOW() WHERE id=%s RETURNING *",
                (int(session_id),),
            )
            sess = cur.fetchone()
            if not sess:
                return jsonify({"ok": False, "error": "Watch session not found."}), 404
            sess = dict(sess)
            if int(sess.get("event_count") or 0) > 0:
                cur.execute(
                    """
                    INSERT INTO ai_tasks (idempotency_key, agent_name, task_type, title, status, priority, input_json, owner_email)
                    VALUES (%s, 'workflow_learning', 'workflow_learning.synthesize_watch_session', %s, 'pending', 7, %s, %s)
                    ON CONFLICT (idempotency_key) DO NOTHING
                    """,
                    (f"watch-synth-{session_id}", f"Learn Workflow from PMTA Pulse Session #{session_id}", json.dumps({"session_id": int(session_id)}), email),
                )
    return jsonify({"ok": True, "observation_disabled": True, "session": sess, "message": "Stopped watching PMTA Pulse immediately. Workflow Learning Agent is processing your observations!"})


_HIDDEN_INJECT_SPAN_RE = re.compile(
    r"<(font|span|b|i|u|em|strong|sup|sub)\b[^>]*display\s*:\s*none[^>]*>.*?</\1>",
    re.I | re.S,
)


def _strip_hidden_injector_spans(html_text: str) -> tuple[str, int]:
    count = 0
    cur = str(html_text or "")
    for _ in range(3):
        nxt, n = _HIDDEN_INJECT_SPAN_RE.subn("", cur)
        count += n
        cur = nxt
        if n == 0:
            break
    return cur, count


@ai_bp.post("/rephrase")
def ai_rephrase_creative():
    """Fast slot-based + redesign AI Rephraser for PMTA Pulse Studio via OmniRoute."""
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    cfg = _get_ai_cfg()
    if not cfg.get("api_key"):
        return jsonify({"ok": False, "error": "OmniRoute API key is not configured yet in PMTA Pulse AI settings."}), 400
    from app.ai_rephrase_engine import run_ai_rephrase

    res, code = run_ai_rephrase(cfg, request.get_json(silent=True) or {})
    return jsonify(res), code


@ai_bp.post("/studio-chat")
def ai_studio_chat():
    """Conversational multi-turn AI Creative Studio (Body, Subject, FromName) via OmniRoute."""
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    cfg = _get_ai_cfg()
    if not cfg.get("api_key"):
        return jsonify({"ok": False, "error": "OmniRoute API key is not configured yet in PMTA Pulse AI settings."}), 400
    from app.ai_rephrase_engine import run_ai_studio_chat

    res, code = run_ai_studio_chat(cfg, request.get_json(silent=True) or {})
    return jsonify(res), code


@ai_bp.get("/prompts")
def ai_list_saved_prompts():
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    from app.ai_rephrase_engine import list_saved_prompts

    tgt = str(request.args.get("target") or "").strip().lower()
    return jsonify({"ok": True, "prompts": list_saved_prompts(tgt)})


@ai_bp.post("/prompts")
def ai_create_saved_prompt():
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    from app.ai_rephrase_engine import create_saved_prompt

    res, code = create_saved_prompt(request.get_json(silent=True) or {}, created_by=str(session.get("username") or session.get("user_id") or ""))
    return jsonify(res), code


@ai_bp.put("/prompts/<int:prompt_id>")
def ai_update_saved_prompt(prompt_id: int):
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    from app.ai_rephrase_engine import update_saved_prompt

    res, code = update_saved_prompt(prompt_id, request.get_json(silent=True) or {})
    return jsonify(res), code


@ai_bp.post("/prompts/<int:prompt_id>/use")
def ai_use_saved_prompt(prompt_id: int):
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    from app.ai_rephrase_engine import bump_saved_prompt_use

    res, code = bump_saved_prompt_use(prompt_id)
    return jsonify(res), code


@ai_bp.delete("/prompts/<int:prompt_id>")
def ai_delete_saved_prompt(prompt_id: int):
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    from app.ai_rephrase_engine import delete_saved_prompt

    res, code = delete_saved_prompt(prompt_id)
    return jsonify(res), code


@ai_bp.post("/body/image-to-html")
def ai_body_image_to_html():
    """Convert an uploaded/pasted/URL image into clean email HTML text using AI Vision."""
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    cfg = _get_ai_cfg()
    if not cfg.get("api_key"):
        return jsonify({"ok": False, "error": "OmniRoute API key is not configured yet in PMTA Pulse AI settings."}), 400
    from app.body_ai_studio import run_image_to_html

    res, code = run_image_to_html(cfg, request.get_json(silent=True) or {})
    return jsonify(res), code


@ai_bp.post("/body/detect-translate")
def ai_body_detect_translate():
    """Auto-detect email creative language and translate into any target language preserving HTML/tags."""
    if not session.get("user_id"):
        return jsonify({"ok": False, "error": "Authentication required."}), 401
    cfg = _get_ai_cfg()
    if not cfg.get("api_key"):
        return jsonify({"ok": False, "error": "OmniRoute API key is not configured yet in PMTA Pulse AI settings."}), 400
    from app.body_ai_studio import run_detect_and_translate

    res, code = run_detect_and_translate(cfg, request.get_json(silent=True) or {})
    return jsonify(res), code
