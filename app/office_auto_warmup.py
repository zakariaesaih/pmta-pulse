"""Automated Office 365 Account Warmup Engine with Pre-Send Inbox Gate & Auto-Regeneration.

Designed to warm up the Office 365 tenant/account itself:
- Configurable daily ramp-up: +N fixed step (+10, +100, ...), Double (x2), Multiply (x1.5), or Flat.
- Strict per-user cap (`max_emails_per_user`) — automatically creates/uses `ceil(volume / max_per_user)` users.
- User rotation mode: create fresh Office users before every cycle, or continue with existing users.
- Mandatory Pre-Warmup Inbox Gate: tests against saved IMAP Test Mailbox(es) before sending.
  If Spam, automatically regenerates Body, Subject, From Name, and/or switches to a fresh User Domain
  (creating a fresh user + VMTA on a clean verified domain) until Inbox is confirmed — or safely aborts!
"""

from __future__ import annotations

import logging
import math
import random
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any

import psycopg2.extras

from app.db import get_app_conn, row_to_dict, rows_to_list
from app.discovery import list_office_accounts, list_office_domains, list_servers
from app.mailbox_verifier import verify_mailbox_deliveries
from app.office_manager import (
    _ensure_manual_warmup_senders,
    delete_office_warmup_users,
    list_account_warmup_senders,
    set_office_warmup_label,
)
from app.pmta_client import inject_test_email
from app.test_engine import build_test_message

log = logging.getLogger(__name__)

_ACTIVE_AUTO_LOCK = threading.Lock()
_ACTIVE_AUTO_CONFIGS: set[int] = set()

# Clean, natural, conversational warmup pools (zero promotional triggers)
_WARMUP_FROM_NAMES = [
    "Hannah Lindqvist", "Daniel Cooper", "Emma Brooks", "Lucas Martin", "Sofia Berg",
    "Oliver Bennett", "Claire Foster", "Nathan Hughes", "Maya Collins", "Liam Parker",
    "Julia Anderson", "Ethan Hayes", "Nora Mitchell", "Caleb Wright", "Grace Turner",
    "Owen Carter", "Elena Morales", "Henry Phillips", "Chloe Sanders", "Samuel Ross",
    "Astrid Holm", "Marcus Reed", "Lydia Evans", "Victor Ward", "Clara Price",
    "Sebastian Cole", "Freja Nystrom", "Jack Sullivan", "Alice Morgan", "Leo Jenkins",
]

_WARMUP_SUBJECTS = [
    "Quick check-in for this week",
    "Following up on our notes",
    "Brief update on the schedule",
    "Question about our next call",
    "Touching base before Friday",
    "Notes from earlier today",
    "Checking in on the timeline",
    "Quick question when you have a moment",
    "Summary of next steps",
    "Updated timing for this week",
    "Just confirming our details",
    "Short follow-up on yesterday",
    "Checking availability next week",
    "Quick note before the weekend",
    "Reviewing the draft outline",
    "Thoughts on the upcoming plan",
    "Status check from my side",
    "Small update on our thread",
    "Catching up on the project notes",
    "Following up as promised",
    "Quick hello and brief update",
    "Checking if this time works",
    "Sharing a quick status note",
    "Coordination for early next week",
]

_WARMUP_BODIES = [
    "Hi,\n\nHope your week is going smoothly so far. Just wanted to check in and share a quick note so we stay aligned on timing.\n\nLet me know if anything changed on your end.\n\nBest regards,",
    "Hello,\n\nTouching base briefly as we wrap up the current tasks. Everything looks on track from our side for the upcoming schedule.\n\nSpeak soon,",
    "Hi there,\n\nJust following up on our earlier conversation. No rush at all — feel free to reply whenever you get a quiet minute.\n\nWarm regards,",
    "Hello,\n\nWanted to drop a quick message to confirm we are still good for next week. I have the notes ready whenever you would like to review them.\n\nKind regards,",
    "Hi,\n\nHope you had a great start to the week. Sending a short update to keep our thread active and make sure nothing slipped through the cracks.\n\nAll the best,",
    "Hello,\n\nQuick note from my end — I went through the outline this morning and everything looks clear. Let me know if you want to adjust anything.\n\nThanks,",
    "Hi,\n\nJust checking in to see how things are progressing on your side. Happy to jump on a brief call later this week if helpful.\n\nBest,",
    "Hello,\n\nSharing a brief status update so we stay in sync. Things are moving along nicely here and I will send the next summary shortly.\n\nCheers,",
    "Hi there,\n\nHope everything is going well. Wanted to circle back quickly and see if Thursday or Friday works better on your calendar.\n\nRegards,",
    "Hello,\n\nJust a quick follow-up to our earlier thread. Everything is organized on my side — let me know once you have had a chance to take a look.\n\nBest regards,",
    "Hi,\n\nDropping a brief hello before the afternoon gets busy. We can finalize the small details early next week whenever convenient for you.\n\nTake care,",
    "Hello,\n\nChecking in briefly so we stay coordinated. Let me know if you need any extra context from our notes before the next step.\n\nWarmly,",
    "Hi,\n\nJust a short note to confirm I received the details earlier. Everything looks good from our end and I will circle back tomorrow.\n\nBest,",
    "Hello,\n\nHope your morning is off to a smooth start. Wanted to check if you had a quick second to go over the timeline together.\n\nKind regards,",
    "Hi there,\n\nSending a quick follow-up so this stays near the top of your inbox. Feel free to reply whenever it suits your schedule.\n\nThanks,",
    "Hello,\n\nWe finished reviewing the latest summary on our side and everything aligns well. Let me know if you would like to add any notes.\n\nBest regards,",
    "Hi,\n\nJust reaching out briefly to make sure we are aligned ahead of next week. No immediate action needed on your side.\n\nWarm regards,",
    "Hello,\n\nQuick check-in from my desk — the checklist is updated and ready whenever you want to take a quick look.\n\nSpeak soon,",
    "Hi,\n\nWanted to keep our conversation moving before the end of the week. Let me know what time window works best for a brief chat.\n\nAll the best,",
    "Hello,\n\nThank you for your note earlier. I have noted the timing and will send over a quick recap once everything is finalized.\n\nRegards,",
    "Hi there,\n\nChecking in lightly to see if there are any updates from your team before we lock in next week's schedule.\n\nCheers,",
    "Hello,\n\nSharing a brief hello and confirming our notes are all set. Just reply here if anything needs to be shifted.\n\nTake care,",
    "Hi,\n\nHope your day is going well. Just wanted to touch base briefly and make sure you have everything you need from our side.\n\nWarmly,",
    "Hello,\n\nDropping a quick line to confirm we are still on track for the upcoming milestone. Looking forward to catching up soon.\n\nBest regards,",
]

_DEFAULT_HEADER = (
    "From: [from_name] <[custom_domain]>\n"
    "To: <[email]>\n"
    "Subject: [subject]\n"
    "Date: [mail_date]\n"
    "MIME-Version: 1.0\n"
    'Content-Type: text/plain; charset="UTF-8"'
)


def compute_auto_warmup_volume(cfg: dict[str, Any], day_num: int) -> int:
    """Compute target daily volume for 1-based `day_num`."""
    d = max(1, int(day_num))
    mode = str(cfg.get("ramp_mode") or "add").strip().lower()
    start = max(1, int(cfg.get("start_volume") or 20))
    step = max(0, int(cfg.get("ramp_step") or 10))
    mult = max(1.05, float(cfg.get("ramp_multiplier") or 2.0))
    cap = max(1, min(int(cfg.get("max_daily_volume") or 5000), 100000))

    if mode == "double":
        vol = start * (2 ** min(d - 1, 16))
    elif mode == "multiply":
        vol = int(round(start * (mult ** min(d - 1, 25))))
    elif mode == "flat":
        vol = start
    else:  # 'add'
        vol = start + (d - 1) * step

    return max(1, min(int(vol), cap))


def preview_auto_warmup_schedule(cfg: dict[str, Any], days: int = 10) -> list[dict[str, Any]]:
    max_per_user = max(1, int(cfg.get("max_emails_per_user") or 25))
    out = []
    for d in range(1, max(1, min(int(days or 10), 30)) + 1):
        vol = compute_auto_warmup_volume(cfg, d)
        out.append({
            "day": d,
            "volume": vol,
            "users_needed": max(1, math.ceil(vol / max_per_user)),
        })
    return out


def list_auto_warmup_configs() -> list[dict[str, Any]]:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT c.*,
                       wl.name AS warmup_list_name,
                       wl.email_count AS warmup_list_count,
                       wl.last_offset AS warmup_list_offset
                FROM office_auto_warmup_configs c
                LEFT JOIN office_warmup_lists wl ON wl.id = c.warmup_list_id
                ORDER BY c.id ASC
                """
            )
            cfgs = rows_to_list(cur.fetchall())
    for c in cfgs:
        nxt_day = int(c.get("current_day") or 0) + 1
        c["next_day_number"] = nxt_day
        c["next_day_volume"] = compute_auto_warmup_volume(c, nxt_day)
        c["next_day_users_needed"] = max(1, math.ceil(c["next_day_volume"] / max(1, int(c.get("max_emails_per_user") or 25))))
        c["is_running"] = int(c["id"]) in _ACTIVE_AUTO_CONFIGS or str(c.get("status") or "") == "running"
    return cfgs


def get_auto_warmup_config(account_id: int) -> dict[str, Any] | None:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT c.*,
                       wl.name AS warmup_list_name,
                       wl.email_count AS warmup_list_count,
                       wl.last_offset AS warmup_list_offset
                FROM office_auto_warmup_configs c
                LEFT JOIN office_warmup_lists wl ON wl.id = c.warmup_list_id
                WHERE c.account_id = %s
                """,
                (int(account_id),),
            )
            row = row_to_dict(cur.fetchone())
    if row:
        nxt_day = int(row.get("current_day") or 0) + 1
        row["next_day_number"] = nxt_day
        row["next_day_volume"] = compute_auto_warmup_volume(row, nxt_day)
        row["next_day_users_needed"] = max(1, math.ceil(row["next_day_volume"] / max(1, int(row.get("max_emails_per_user") or 25))))
        row["is_running"] = int(row["id"]) in _ACTIVE_AUTO_CONFIGS or str(row.get("status") or "") == "running"
    return row


def save_auto_warmup_config(data: dict[str, Any]) -> dict[str, Any]:
    account_id = int(data.get("account_id") or 0)
    if account_id <= 0:
        raise ValueError("Select an Office 365 account.")

    accs = {int(a["id"]): a for a in list_office_accounts()}
    acc = accs.get(account_id)
    if not acc:
        raise ValueError(f"Office account #{account_id} not found.")

    warmup_list_id = int(data.get("warmup_list_id") or 0) or None
    test_mailbox_ids = [int(x) for x in (data.get("test_mailbox_ids") or []) if str(x).isdigit()]
    server_ids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
    domain_pool = sorted({str(d).strip().lower() for d in (data.get("domain_pool") or []) if str(d).strip()})

    user_mode = str(data.get("user_mode") or "create_fresh").strip().lower()
    if user_mode not in ("create_fresh", "reuse_existing"):
        user_mode = "create_fresh"
    cleanup_old_users = bool(data.get("cleanup_old_users", True))
    max_emails_per_user = max(1, min(int(data.get("max_emails_per_user") or 25), 5000))
    sku_id = str(data.get("sku_id") or "").strip()[:120]
    distribute_mode = str(data.get("distribute_mode") or "replicate").strip().lower()
    if distribute_mode not in ("replicate", "split"):
        distribute_mode = "replicate"

    start_volume = max(1, min(int(data.get("start_volume") or 20), 50000))
    ramp_mode = str(data.get("ramp_mode") or "add").strip().lower()
    if ramp_mode not in ("add", "double", "multiply", "flat"):
        ramp_mode = "add"
    ramp_step = max(0, min(int(data.get("ramp_step") if data.get("ramp_step") is not None else 10), 50000))
    ramp_multiplier = max(1.05, min(float(data.get("ramp_multiplier") or 2.0), 10.0))
    max_daily_volume = max(start_volume, min(int(data.get("max_daily_volume") or 5000), 100000))
    target_days = max(0, min(int(data.get("target_days") if data.get("target_days") is not None else 30), 365))
    delay_seconds = max(0.0, min(float(data.get("delay_seconds") if data.get("delay_seconds") is not None else 0.5), 30.0))
    run_hour_utc = max(0, min(int(data.get("run_hour_utc") if data.get("run_hour_utc") is not None else 9), 23))

    require_inbox = bool(data.get("require_inbox_before_send", True))
    regen_body = bool(data.get("regen_body", True))
    regen_subject = bool(data.get("regen_subject", True))
    regen_from = bool(data.get("regen_from", True))
    regen_domain = bool(data.get("regen_domain", True))
    max_inbox_attempts = max(1, min(int(data.get("max_inbox_attempts") or 6), 15))
    inbox_wait_seconds = max(10, min(int(data.get("inbox_wait_seconds") or 22), 90))

    enabled = bool(data.get("enabled", False))
    from_name = str(data.get("from_name") or "").strip()[:200]
    subject_tpl = str(data.get("subject_template") or "Quick update [un_4]").strip()[:500]
    body_tpl = str(data.get("body_template") or "Hello,\n\nSharing a brief update for our thread.\n\nBest regards,")
    body_mode = str(data.get("body_mode") or "text").strip().lower()
    if body_mode not in ("text", "html", "multipart"):
        body_mode = "text"
    header_format = str(data.get("header_format") or "").strip() or _DEFAULT_HEADER

    if enabled:
        if not warmup_list_id:
            raise ValueError("Select a Warmup Email List before enabling Auto Warmup.")
        if not server_ids:
            raise ValueError("Select at least one PowerMTA Server before enabling Auto Warmup.")
        if require_inbox and not test_mailbox_ids:
            raise ValueError("Select at least one saved Test Mailbox for the Pre-Warmup Inbox Check.")

    reset_day = bool(data.get("reset_day", False))
    reset_burned = bool(data.get("reset_burned_domains", False))
    reset_burned_bodies = bool(data.get("reset_burned_bodies", False))

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT id, status, current_day FROM office_auto_warmup_configs WHERE account_id = %s",
                (account_id,),
            )
            existing_cfg = cur.fetchone()
            prev_status = str((existing_cfg or {}).get("status") or "").strip().lower()
            prev_day = int((existing_cfg or {}).get("current_day") or 0)
            eff_day = 0 if reset_day else prev_day

            if prev_status == "running":
                next_status = "running"
            elif enabled:
                if reset_day or target_days == 0 or eff_day < target_days:
                    next_status = "idle"
                else:
                    next_status = "completed"
            else:
                next_status = "completed" if prev_status == "completed" else "paused"

            cur.execute(
                """
                INSERT INTO office_auto_warmup_configs (
                    account_id, account_name, enabled, status, warmup_list_id,
                    test_mailbox_ids, server_ids, domain_pool,
                    user_mode, cleanup_old_users, max_emails_per_user, sku_id, distribute_mode,
                    start_volume, ramp_mode, ramp_step, ramp_multiplier, max_daily_volume,
                    target_days, delay_seconds, run_hour_utc,
                    require_inbox_before_send, regen_body, regen_subject, regen_from, regen_domain,
                    max_inbox_attempts, inbox_wait_seconds,
                    from_name, subject_template, body_template, body_mode, header_format,
                    updated_at
                ) VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s,
                    %s, %s, %s, %s, %s,
                    NOW()
                )
                ON CONFLICT (account_id) DO UPDATE SET
                    account_name = EXCLUDED.account_name,
                    enabled = EXCLUDED.enabled,
                    status = EXCLUDED.status,
                    warmup_list_id = EXCLUDED.warmup_list_id,
                    test_mailbox_ids = EXCLUDED.test_mailbox_ids,
                    server_ids = EXCLUDED.server_ids,
                    domain_pool = EXCLUDED.domain_pool,
                    user_mode = EXCLUDED.user_mode,
                    cleanup_old_users = EXCLUDED.cleanup_old_users,
                    max_emails_per_user = EXCLUDED.max_emails_per_user,
                    sku_id = EXCLUDED.sku_id,
                    distribute_mode = EXCLUDED.distribute_mode,
                    start_volume = EXCLUDED.start_volume,
                    ramp_mode = EXCLUDED.ramp_mode,
                    ramp_step = EXCLUDED.ramp_step,
                    ramp_multiplier = EXCLUDED.ramp_multiplier,
                    max_daily_volume = EXCLUDED.max_daily_volume,
                    target_days = EXCLUDED.target_days,
                    delay_seconds = EXCLUDED.delay_seconds,
                    run_hour_utc = EXCLUDED.run_hour_utc,
                    require_inbox_before_send = EXCLUDED.require_inbox_before_send,
                    regen_body = EXCLUDED.regen_body,
                    regen_subject = EXCLUDED.regen_subject,
                    regen_from = EXCLUDED.regen_from,
                    regen_domain = EXCLUDED.regen_domain,
                    max_inbox_attempts = EXCLUDED.max_inbox_attempts,
                    inbox_wait_seconds = EXCLUDED.inbox_wait_seconds,
                    from_name = EXCLUDED.from_name,
                    subject_template = EXCLUDED.subject_template,
                    body_template = EXCLUDED.body_template,
                    body_mode = EXCLUDED.body_mode,
                    header_format = EXCLUDED.header_format,
                    current_day = CASE WHEN %s THEN 0 ELSE office_auto_warmup_configs.current_day END,
                    burned_domains = CASE WHEN %s THEN '[]'::jsonb ELSE office_auto_warmup_configs.burned_domains END,
                    burned_bodies = CASE WHEN %s THEN '[]'::jsonb ELSE office_auto_warmup_configs.burned_bodies END,
                    updated_at = NOW()
                RETURNING *
                """,
                (
                    account_id,
                    str(acc.get("name") or f"Account #{account_id}"),
                    enabled,
                    next_status,
                    warmup_list_id,
                    psycopg2.extras.Json(test_mailbox_ids),
                    psycopg2.extras.Json(server_ids),
                    psycopg2.extras.Json(domain_pool),
                    user_mode,
                    cleanup_old_users,
                    max_emails_per_user,
                    sku_id,
                    distribute_mode,
                    start_volume,
                    ramp_mode,
                    ramp_step,
                    ramp_multiplier,
                    max_daily_volume,
                    target_days,
                    delay_seconds,
                    run_hour_utc,
                    require_inbox,
                    regen_body,
                    regen_subject,
                    regen_from,
                    regen_domain,
                    max_inbox_attempts,
                    inbox_wait_seconds,
                    from_name,
                    subject_tpl,
                    body_tpl,
                    body_mode,
                    header_format,
                    reset_day,
                    reset_burned,
                    reset_burned_bodies,
                ),
            )
            cur.fetchone()

    # Keep bookmark in sync: if starting/resuming active warmup, ensure label is In Warmup;
    # if no bookmark exists yet, initialize as In Warmup.
    try:
        if next_status in ("idle", "running") or not existing_cfg:
            set_office_warmup_label(account_id, "in_warmup")
    except Exception:
        pass

    return get_auto_warmup_config(account_id) or {}


def continue_auto_warmup(account_id: int, data: dict[str, Any]) -> dict[str, Any]:
    """Continue warming up a finished (or warmed-up) Office account with new configuration."""
    aid = int(account_id or 0)
    if aid <= 0:
        raise ValueError("Invalid Office account ID.")

    existing = get_auto_warmup_config(aid) or {}
    existing_day = int(existing.get("current_day") or 0)
    continue_mode = str(data.get("continue_mode") or "extend").strip().lower()
    if continue_mode not in ("extend", "restart"):
        continue_mode = "extend"

    reset_day = (continue_mode == "restart") or bool(data.get("reset_day", False))

    merged: dict[str, Any] = {
        "account_id": aid,
        "enabled": True,
        "warmup_list_id": existing.get("warmup_list_id"),
        "test_mailbox_ids": existing.get("test_mailbox_ids") or [],
        "server_ids": existing.get("server_ids") or [],
        "domain_pool": existing.get("domain_pool") or [],
        "user_mode": existing.get("user_mode") or "create_fresh",
        "cleanup_old_users": existing.get("cleanup_old_users", True),
        "max_emails_per_user": existing.get("max_emails_per_user") or 25,
        "sku_id": existing.get("sku_id") or "",
        "distribute_mode": existing.get("distribute_mode") or "replicate",
        "start_volume": existing.get("start_volume") or 20,
        "ramp_mode": existing.get("ramp_mode") or "add",
        "ramp_step": existing.get("ramp_step") if existing.get("ramp_step") is not None else 10,
        "ramp_multiplier": existing.get("ramp_multiplier") or 2.0,
        "max_daily_volume": existing.get("max_daily_volume") or 5000,
        "target_days": existing.get("target_days") if existing.get("target_days") is not None else 14,
        "delay_seconds": existing.get("delay_seconds") if existing.get("delay_seconds") is not None else 0.5,
        "run_hour_utc": existing.get("run_hour_utc") if existing.get("run_hour_utc") is not None else 9,
        "require_inbox_before_send": existing.get("require_inbox_before_send", True),
        "regen_body": existing.get("regen_body", True),
        "regen_subject": existing.get("regen_subject", True),
        "regen_from": existing.get("regen_from", True),
        "regen_domain": existing.get("regen_domain", True),
        "max_inbox_attempts": existing.get("max_inbox_attempts") or 6,
        "inbox_wait_seconds": existing.get("inbox_wait_seconds") or 22,
        "from_name": existing.get("from_name") or "",
        "subject_template": existing.get("subject_template") or "Quick check-in [un_4]",
        "body_template": existing.get("body_template") or "Hi,\n\nHope your week is going smoothly. Just sharing a quick note to stay in touch.\n\nBest regards,",
        "body_mode": existing.get("body_mode") or "text",
        "header_format": existing.get("header_format") or _DEFAULT_HEADER,
    }

    overridable = (
        "warmup_list_id", "test_mailbox_ids", "server_ids", "domain_pool",
        "user_mode", "cleanup_old_users", "max_emails_per_user", "sku_id", "distribute_mode",
        "start_volume", "ramp_mode", "ramp_step", "ramp_multiplier", "max_daily_volume",
        "target_days", "delay_seconds", "run_hour_utc",
        "require_inbox_before_send", "regen_body", "regen_subject", "regen_from", "regen_domain",
        "max_inbox_attempts", "inbox_wait_seconds",
        "from_name", "subject_template", "body_template", "body_mode", "header_format",
    )
    for k in overridable:
        if k in data and data[k] is not None:
            merged[k] = data[k]

    extra_days = int(data.get("extra_days") or 0)
    if continue_mode == "extend" and not reset_day:
        if extra_days > 0 and "target_days" not in data:
            merged["target_days"] = existing_day + extra_days
        tgt = int(merged.get("target_days") or 0)
        if tgt > 0 and tgt <= existing_day:
            raise ValueError(
                f"Target Days ({tgt}) must be greater than completed Day {existing_day} "
                f"(or 0 for continuous), or choose 'Restart from Day 1'."
            )

    merged["reset_day"] = reset_day
    merged["reset_burned_domains"] = bool(data.get("reset_burned_domains", False))
    merged["reset_burned_bodies"] = bool(data.get("reset_burned_bodies", False))

    cfg = save_auto_warmup_config(merged)
    run_now = bool(data.get("run_now", False))
    run_res = None
    if run_now and cfg.get("id"):
        run_res = trigger_auto_warmup_async(int(cfg["id"]), trigger="manual")

    return {
        "ok": True,
        "config": cfg,
        "schedule_preview": preview_auto_warmup_schedule(cfg, days=10),
        "run_triggered": bool(run_now and run_res and run_res.get("ok")),
        "run_result": run_res,
    }


def list_auto_warmup_runs(account_id: int | None = None, limit: int = 50) -> list[dict[str, Any]]:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if account_id:
                cur.execute(
                    "SELECT * FROM office_auto_warmup_runs WHERE account_id = %s ORDER BY id DESC LIMIT %s",
                    (int(account_id), max(1, min(int(limit or 50), 200))),
                )
            else:
                cur.execute(
                    "SELECT * FROM office_auto_warmup_runs ORDER BY id DESC LIMIT %s",
                    (max(1, min(int(limit or 50), 200)),),
                )
            return rows_to_list(cur.fetchall())


def get_auto_warmup_run(run_id: int) -> dict[str, Any] | None:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_auto_warmup_runs WHERE id = %s", (int(run_id),))
            return row_to_dict(cur.fetchone())


def _is_run_cancelled(run_id: int) -> bool:
    try:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT status FROM office_auto_warmup_runs WHERE id = %s", (int(run_id),))
                row = cur.fetchone()
                return bool(row and str(row[0] or "").lower() == "cancelled")
    except Exception:
        return False


def stop_auto_warmup_run(run_id: int) -> dict[str, Any]:
    """Safely request cancellation of a running auto-warmup cycle."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT id, config_id, status FROM office_auto_warmup_runs WHERE id = %s", (int(run_id),))
            run = cur.fetchone()
            if not run:
                return {"ok": False, "error": "Auto warmup run not found"}
            if str(run.get("status") or "").lower() not in ("running", "queued", "pending"):
                return {"ok": True, "already_finished": True, "status": run.get("status")}
            cur.execute(
                """
                UPDATE office_auto_warmup_runs
                SET status = 'cancelled',
                    stage = 'Stopped manually by user',
                    finished_at = NOW()
                WHERE id = %s
                """,
                (int(run_id),),
            )
            if run.get("config_id"):
                cur.execute(
                    """
                    UPDATE office_auto_warmup_configs
                    SET status = CASE WHEN status = 'running' THEN 'idle' ELSE status END,
                        last_status_summary = 'Stopped manually by user',
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (int(run["config_id"]),),
                )
    return {"ok": True, "run_id": int(run_id), "status": "cancelled"}


def unburn_single_domain(config_id: int, domain: str) -> dict[str, Any]:
    """Remove a single domain from burned_domains JSONB list on an auto-warmup config."""
    dom_low = str(domain or "").strip().lower()
    if not dom_low:
        return {"ok": False, "error": "Domain is required"}
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT id, burned_domains FROM office_auto_warmup_configs WHERE id = %s", (int(config_id),))
            row = cur.fetchone()
            if not row:
                return {"ok": False, "error": "Auto warmup config not found"}
            cur_list = [str(d).strip().lower() for d in (row.get("burned_domains") or []) if str(d).strip()]
            new_list = sorted({d for d in cur_list if d != dom_low})
            cur.execute(
                """
                UPDATE office_auto_warmup_configs
                SET burned_domains = %s, updated_at = NOW()
                WHERE id = %s
                """,
                (psycopg2.extras.Json(new_list), int(config_id)),
            )
    return {"ok": True, "domain": dom_low, "burned_domains": new_list}


def _update_run(run_id: int, **fields: Any) -> None:
    if not fields:
        return
    sets = []
    vals = []
    for k, v in fields.items():
        if k == "inbox_attempts_json":
            sets.append(f"{k} = %s")
            vals.append(psycopg2.extras.Json(v))
        else:
            sets.append(f"{k} = %s")
            vals.append(v)
    vals.append(int(run_id))
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(f"UPDATE office_auto_warmup_runs SET {', '.join(sets)} WHERE id = %s", tuple(vals))


def _load_test_mailboxes(mailbox_ids: list[int]) -> list[dict[str, Any]]:
    ids = [int(x) for x in (mailbox_ids or []) if str(x).isdigit()]
    if not ids:
        return []
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_mailboxes WHERE id = ANY(%s) ORDER BY id ASC", (ids,))
            return rows_to_list(cur.fetchall())


def _body_fp(body_text: str) -> str:
    """Stable normalized fingerprint for a warmup body so spam bodies are skipped permanently across days."""
    import hashlib
    norm = re.sub(r"\s+", " ", str(body_text or "").strip().lower())
    return hashlib.sha256(norm.encode("utf-8", errors="ignore")).hexdigest()[:16]


def _body_preview(body_text: str) -> str:
    norm = re.sub(r"\s+", " ", str(body_text or "").strip())
    return (norm[:82] + "…") if len(norm) > 85 else norm


def _parse_burned_bodies(raw: Any) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    if not isinstance(raw, list):
        return out
    for item in raw:
        if isinstance(item, dict) and item.get("hash"):
            h = str(item["hash"]).strip()
            out[h] = {
                "hash": h,
                "preview": str(item.get("preview") or "")[:90],
                "burned_at": str(item.get("burned_at") or ""),
            }
        elif isinstance(item, str) and item.strip():
            h = _body_fp(item)
            out[h] = {"hash": h, "preview": _body_preview(item), "burned_at": ""}
    return out


def _pick_fresh_variant(pool: list[str], used: set[str]) -> str:
    unused = [x for x in pool if x not in used]
    choice = random.choice(unused) if unused else random.choice(pool)
    used.add(choice)
    return choice


def _pick_fresh_body(pool: list[str], burned_fps: set[str], used_fps: set[str]) -> str:
    """Pick a body that is NEITHER permanently burned as spam NOR already tried in this cycle."""
    clean = [b for b in pool if _body_fp(b) not in burned_fps and _body_fp(b) not in used_fps]
    if clean:
        choice = random.choice(clean)
    else:
        not_burned = [b for b in pool if _body_fp(b) not in burned_fps]
        choice = random.choice(not_burned) if not_burned else random.choice(pool)
    used_fps.add(_body_fp(choice))
    return choice


def _probe_sender_inbox(
    *,
    account_id: int,
    sender: dict[str, Any],
    server: dict[str, Any],
    mailboxes: list[dict[str, Any]],
    from_name: str,
    subject: str,
    body_text: str,
    body_mode: str,
    header_format: str,
    wait_seconds: int,
) -> dict[str, Any]:
    """Send 1 test email to each chosen saved test mailbox and verify IMAP Inbox vs Spam."""
    job_id = f"awm_gate_{account_id}_{int(time.time())}"
    sent_targets: list[tuple[dict[str, Any], dict[str, Any]]] = []
    smtp_errors: list[str] = []

    for idx, mb in enumerate(mailboxes, 1):
        rcpt = str(mb.get("email") or "").strip().lower()
        if "@" not in rcpt:
            continue
        uid = f"AWM-{account_id}-{int(time.time()) % 100000}-{idx}"
        env_id = f"awme_{account_id}_{int(time.time())}_{idx}"
        item_stub = {
            "test_uid": uid,
            "run_id": 0,
            "server_name": server.get("name", ""),
            "sending_ip": sender.get("sending_ip") or server.get("main_ip", ""),
            "vmta_name": sender["vmta_name"],
            "vmta_type": "office",
            "rdns": sender["vmta_name"],
            "sending_domain": sender["domain"],
            "smtp_user": sender["smtp_user"],
            "destination_email": rcpt,
            "pmta_job_id": job_id,
            "pmta_env_id": env_id,
        }
        fname = from_name or sender["smtp_user"].split("@")[0].replace(".", " ").title()
        mail_from, helo, msg_id, raw_msg = build_test_message(
            item_stub,
            {
                "from_name": fname,
                "from_email": sender["smtp_user"],
                "header_format": header_format or _DEFAULT_HEADER,
                "subject": subject,
                "body_mode": body_mode or "text",
                "body_raw": body_text,
                "body_text": body_text,
                "body_html": body_text,
            },
        )
        res = inject_test_email(server, mail_from=mail_from, rcpt_to=rcpt, helo=helo, raw_message=raw_msg)
        if not res.get("ok"):
            smtp_errors.append(f"{rcpt}: {str(res.get('response') or 'inject failed')[:140]}")
            continue
        m_sub = re.search(r"(?im)^subject:\s*(.+)$", raw_msg)
        sent_subj = m_sub.group(1).strip() if m_sub else subject
        sent_targets.append((
            mb,
            {
                "test_uid": uid,
                "message_id": msg_id or "",
                "sent_subject": sent_subj,
                "smtp_user": sender["smtp_user"],
                "sending_domain": sender["domain"],
                "sending_ip": item_stub["sending_ip"],
                "destination_email": rcpt,
            },
        ))

    if not sent_targets:
        return {
            "inbox": False,
            "placement": "error",
            "folder": "",
            "scl": None,
            "details": "; ".join(smtp_errors) or "Failed to inject test email to PMTA",
            "per_mailbox": [],
        }

    # Poll IMAP every 5s up to wait_seconds (exits early as soon as all mailboxes resolve!)
    deadline = time.monotonic() + max(10, int(wait_seconds or 22))
    resolved: dict[str, dict[str, Any]] = {}
    time.sleep(6.0)
    while True:
        for mb, tgt in sent_targets:
            uid = tgt["test_uid"]
            if uid in resolved:
                continue
            try:
                out = verify_mailbox_deliveries(mb, [tgt])
                if uid in out:
                    resolved[uid] = {
                        "mailbox": mb.get("email"),
                        "status": out[uid].get("status"),
                        "folder": out[uid].get("folder"),
                        "scl": (out[uid].get("evidence") or {}).get("scl"),
                        "spf": (out[uid].get("evidence") or {}).get("spf"),
                        "dkim": (out[uid].get("evidence") or {}).get("dkim"),
                    }
            except Exception as exc:
                log.debug("Auto warmup IMAP poll error for %s: %s", mb.get("email"), exc)

        if len(resolved) >= len(sent_targets) or time.monotonic() >= deadline:
            break
        time.sleep(min(5.0, max(1.0, deadline - time.monotonic())))

    per_mb = list(resolved.values())
    inbox_hits = [x for x in per_mb if x.get("status") == "delivered_inbox"]
    spam_hits = [x for x in per_mb if x.get("status") == "delivered_spam"]
    first_scl = next((x.get("scl") for x in per_mb if x.get("scl") is not None), None)
    first_folder = next((x.get("folder") for x in per_mb if x.get("folder")), "")

    # Pass condition: at least 1 INBOX hit and 0 SPAM hits across checked mailboxes
    passed = bool(inbox_hits) and not spam_hits
    if passed:
        placement = "inbox"
        detail = f"INBOX ({len(inbox_hits)}/{len(sent_targets)} mailbox(es))" + (f" · SCL {first_scl}" if first_scl is not None else "")
    elif spam_hits:
        placement = "spam"
        detail = f"SPAM ({len(spam_hits)}/{len(sent_targets)} in {first_folder or 'Spam'})" + (f" · SCL {first_scl}" if first_scl is not None else "")
    else:
        placement = "not_found"
        detail = f"Not received in Inbox/Spam within {wait_seconds}s"

    return {
        "inbox": passed,
        "placement": placement,
        "folder": first_folder,
        "scl": first_scl,
        "details": detail,
        "per_mailbox": per_mb,
    }


def _create_single_domain_users(
    *,
    account_id: int,
    domain: str,
    count: int,
    server_ids: list[int],
    distribute_mode: str,
    sku_id: str,
    reuse_existing: bool,
    wait_ready: bool = True,
) -> tuple[list[dict[str, Any]], int]:
    senders, created = _ensure_manual_warmup_senders(
        account_id=account_id,
        domains=[domain],
        users_per_domain=max(1, int(count)),
        server_ids=server_ids,
        distribute_mode=distribute_mode,
        reuse_existing=reuse_existing,
        sku_id=sku_id,
        user_purpose="warmup",
    )
    # Minimal settle time only when about to immediately probe a brand-new user
    if created > 0 and wait_ready:
        time.sleep(1.5)
    return senders, created


def execute_auto_warmup_cycle(config_id: int, *, trigger: str = "manual") -> dict[str, Any]:
    """Execute one full Auto Warmup cycle (Inbox Gate + Auto-Regen + Ramp-Up Send)."""
    with _ACTIVE_AUTO_LOCK:
        if int(config_id) in _ACTIVE_AUTO_CONFIGS:
            return {"ok": False, "error": "An Auto Warmup cycle is already running for this account."}
        _ACTIVE_AUTO_CONFIGS.add(int(config_id))

    run_id = 0
    try:
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT * FROM office_auto_warmup_configs WHERE id = %s", (int(config_id),))
                cfg = row_to_dict(cur.fetchone())
                if not cfg:
                    raise ValueError(f"Auto warmup config #{config_id} not found.")
                from app.discovery import is_office_account_paused
                _is_p, _pname = is_office_account_paused(int(cfg["account_id"]))
                if _is_p:
                    return {
                        "ok": False,
                        "error": f"Office account '{_pname}' (#{cfg['account_id']}) is PAUSED in Main App.",
                    }
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET status = 'running', updated_at = NOW() WHERE id = %s",
                    (int(config_id),),
                )

        account_id = int(cfg["account_id"])
        account_name = str(cfg.get("account_name") or f"Account #{account_id}")
        next_day = int(cfg.get("current_day") or 0) + 1
        target_vol = compute_auto_warmup_volume(cfg, next_day)
        max_per_user = max(1, int(cfg.get("max_emails_per_user") or 25))
        users_needed = max(1, math.ceil(target_vol / max_per_user))
        server_ids = [int(x) for x in (cfg.get("server_ids") or []) if str(x).isdigit()]
        if not server_ids:
            raise ValueError("No PowerMTA server selected for Auto Warmup.")

        warmup_list_id = int(cfg.get("warmup_list_id") or 0)
        if not warmup_list_id:
            raise ValueError("No Warmup Email List selected for Auto Warmup.")

        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    INSERT INTO office_auto_warmup_runs (
                        config_id, account_id, account_name, warmup_day,
                        target_volume, max_per_user, status, stage, percent
                    ) VALUES (%s, %s, %s, %s, %s, %s, 'running', 'Initializing Auto Warmup cycle…', 3)
                    RETURNING id
                    """,
                    (int(config_id), account_id, account_name, next_day, target_vol, max_per_user),
                )
                run_id = int(cur.fetchone()["id"])
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET last_run_id = %s, last_run_at = NOW() WHERE id = %s",
                    (run_id, int(config_id)),
                )

        user_mode = str(cfg.get("user_mode") or "create_fresh").lower()
        cleanup_old = bool(cfg.get("cleanup_old_users", True))
        sku_id = str(cfg.get("sku_id") or "").strip()
        dist_mode = str(cfg.get("distribute_mode") or "replicate").lower()
        server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}
        valid_server_ids = [sid for sid in server_ids if sid in server_map]
        if not valid_server_ids:
            raise ValueError("Selected PowerMTA server(s) not found.")

        # 1. Optional cleanup of previous cycle's warmup users if create_fresh + cleanup_old_users
        if user_mode == "create_fresh" and cleanup_old:
            _update_run(run_id, stage="Cleaning up previous cycle's warmup users & VMTAs…", percent=6)
            try:
                delete_office_warmup_users(account_id=account_id, delete_from_office=True)
            except Exception as exc:
                log.warning("Auto warmup pre-cycle cleanup warning for acc %s: %s", account_id, exc)

        # 2. Build available verified domain pool (excluding previously burned spam domains unless none left)
        _update_run(run_id, stage="Loading verified domains on Office account…", percent=10)
        cfg_domains = [str(d).strip().lower() for d in (cfg.get("domain_pool") or []) if str(d).strip()]
        if not cfg_domains:
            live_doms = list_office_domains(account_id, verified_only=True)
            cfg_domains = [
                str(d.get("domain") or "").strip().lower()
                for d in live_doms
                if d.get("domain") and not str(d.get("domain") or "").lower().endswith(".onmicrosoft.com")
            ]
            if not cfg_domains:
                cfg_domains = [
                    str(d.get("domain") or "").strip().lower()
                    for d in live_doms
                    if d.get("domain")
                ]
        if not cfg_domains:
            raise ValueError("No verified domains found on this Office 365 account.")

        burned_set = {str(d).strip().lower() for d in (cfg.get("burned_domains") or []) if str(d).strip()}
        candidate_domains = [d for d in cfg_domains if d not in burned_set]
        if not candidate_domains:
            # All domains were previously burned — reset pool so we can re-probe cleanly
            candidate_domains = list(cfg_domains)
            burned_set.clear()
        random.shuffle(candidate_domains)

        # Content state (starts with configured template, skips permanently burned spam bodies — NEVER burns subjects!)
        require_inbox = bool(cfg.get("require_inbox_before_send", True))
        regen_body = bool(cfg.get("regen_body", True))
        regen_subject = bool(cfg.get("regen_subject", True))
        regen_from = bool(cfg.get("regen_from", True))
        regen_domain = bool(cfg.get("regen_domain", True))

        burned_body_map = _parse_burned_bodies(cfg.get("burned_bodies"))
        burned_body_fps: set[str] = set(burned_body_map.keys())
        used_body_fps: set[str] = set()

        cur_from = str(cfg.get("from_name") or "").strip()
        cur_subj = str(cfg.get("subject_template") or "Quick update [un_4]").strip()
        cur_body = str(cfg.get("body_template") or "Hello,\n\nSharing a brief update for our thread.\n\nBest regards,")
        last_win_body = str(cfg.get("last_winning_body") or "").strip()
        # If configured base body was previously burned as spam, start with last winning INBOX body or a fresh non-burned body!
        if cur_body and _body_fp(cur_body) in burned_body_fps:
            if last_win_body and _body_fp(last_win_body) not in burned_body_fps:
                cur_body = last_win_body
            elif regen_body:
                cur_body = _pick_fresh_body(_WARMUP_BODIES, burned_body_fps, used_body_fps)
        cur_body_mode = str(cfg.get("body_mode") or "text").strip().lower()
        cur_header = str(cfg.get("header_format") or "").strip() or _DEFAULT_HEADER

        used_froms: set[str] = {cur_from} if cur_from else set()
        used_subjs: set[str] = {cur_subj} if cur_subj else set()
        if cur_body:
            used_body_fps.add(_body_fp(cur_body))
        winning_body = ""
        max_attempts = max(1, int(cfg.get("max_inbox_attempts") or 6))
        wait_sec = max(10, int(cfg.get("inbox_wait_seconds") or 22))

        test_mbs = _load_test_mailboxes(cfg.get("test_mailbox_ids") or [])
        if require_inbox and not test_mbs:
            raise ValueError("Pre-Warmup Inbox Check is enabled, but no saved Test Mailbox is selected.")

        total_users_created = 0
        attempts_log: list[dict[str, Any]] = []
        winning_domain = ""
        winning_senders: list[dict[str, Any]] = []

        # 3. Pre-Warmup Inbox Gate + Auto-Regeneration Loop
        if require_inbox:
            tried_domains: set[str] = set()
            domain_idx = 0
            cur_domain = ""
            cur_probe_sender: dict[str, Any] | None = None
            content_retried_on_cur_dom = False

            # If reuse_existing, see what active senders already exist
            existing_senders = (
                list_account_warmup_senders(account_id, server_ids=valid_server_ids)
                if user_mode == "reuse_existing"
                else []
            )

            for attempt in range(1, max_attempts + 1):
                if _is_run_cancelled(run_id):
                    return {"ok": False, "run_id": run_id, "status": "cancelled", "error": "Stopped manually by user"}
                pct = 12 + int(((attempt - 1) / max(1, max_attempts)) * 38)
                action_note = "Initial test"

                if attempt == 1:
                    if user_mode == "reuse_existing" and existing_senders:
                        # Prefer an existing sender whose domain isn't burned
                        pick = next(
                            (s for s in existing_senders if str(s.get("domain") or "").lower() not in burned_set),
                            existing_senders[0],
                        )
                        cur_probe_sender = pick
                        cur_domain = str(pick.get("domain") or "").lower()
                    else:
                        cur_domain = candidate_domains[domain_idx % len(candidate_domains)]
                        domain_idx += 1
                        _update_run(
                            run_id,
                            stage=f"Inbox Gate #{attempt}/{max_attempts}: creating fresh user on {cur_domain}…",
                            percent=pct,
                            inbox_attempts_json=attempts_log,
                        )
                        created_senders, n_cr = _create_single_domain_users(
                            account_id=account_id,
                            domain=cur_domain,
                            count=1,
                            server_ids=valid_server_ids,
                            distribute_mode=dist_mode,
                            sku_id=sku_id,
                            reuse_existing=False,
                        )
                        total_users_created += n_cr
                        cur_probe_sender = created_senders[0]
                else:
                    # Previous attempt landed in SPAM -> decide what to regenerate!
                    has_content_regen = regen_body or regen_subject or regen_from
                    should_switch_domain = False
                    if regen_domain:
                        # Switch domain immediately if content regen is disabled OR we already retried content on this domain
                        if (not has_content_regen) or content_retried_on_cur_dom:
                            should_switch_domain = True

                    changes: list[str] = []
                    if regen_from:
                        cur_from = _pick_fresh_variant(_WARMUP_FROM_NAMES, used_froms)
                        changes.append("From")
                    if regen_subject:
                        cur_subj = _pick_fresh_variant(_WARMUP_SUBJECTS, used_subjs)
                        changes.append("Subject")
                    if regen_body:
                        cur_body = _pick_fresh_body(_WARMUP_BODIES, burned_body_fps, used_body_fps)
                        changes.append("Body")

                    if should_switch_domain:
                        if cur_domain:
                            tried_domains.add(cur_domain)
                            burned_set.add(cur_domain)
                        next_doms = [d for d in candidate_domains if d not in tried_domains]
                        if next_doms:
                            cur_domain = next_doms[0]
                            content_retried_on_cur_dom = False
                            changes.append(f"New Domain ({cur_domain})")
                            _update_run(
                                run_id,
                                stage=f"Inbox Gate #{attempt}/{max_attempts}: previous domain hit Spam — switching to {cur_domain} & creating fresh user…",
                                percent=pct,
                                inbox_attempts_json=attempts_log,
                            )
                            # Check if reuse_existing has an existing sender on next_dom
                            reuse_pick = (
                                next((s for s in existing_senders if str(s.get("domain") or "").lower() == cur_domain), None)
                                if user_mode == "reuse_existing"
                                else None
                            )
                            if reuse_pick:
                                cur_probe_sender = reuse_pick
                            else:
                                created_senders, n_cr = _create_single_domain_users(
                                    account_id=account_id,
                                    domain=cur_domain,
                                    count=1,
                                    server_ids=valid_server_ids,
                                    distribute_mode=dist_mode,
                                    sku_id=sku_id,
                                    reuse_existing=False,
                                )
                                total_users_created += n_cr
                                cur_probe_sender = created_senders[0]
                        else:
                            changes.append("No unused domains left — retrying with new content")
                    else:
                        content_retried_on_cur_dom = True

                    action_note = "Regenerated: " + (", ".join(changes) if changes else "Retry")

                if not cur_probe_sender:
                    raise RuntimeError("Could not provision a sender user for the Inbox Gate.")

                srv = server_map.get(int(cur_probe_sender["server_id"])) or server_map[valid_server_ids[0]]
                _update_run(
                    run_id,
                    stage=f"Inbox Gate #{attempt}/{max_attempts}: testing {cur_probe_sender['smtp_user']} → {len(test_mbs)} test mailbox(es) ({action_note})…",
                    percent=min(48, pct + 4),
                    inbox_attempts_json=attempts_log,
                )

                probe = _probe_sender_inbox(
                    account_id=account_id,
                    sender=cur_probe_sender,
                    server=srv,
                    mailboxes=test_mbs,
                    from_name=cur_from,
                    subject=cur_subj,
                    body_text=cur_body,
                    body_mode=cur_body_mode,
                    header_format=cur_header,
                    wait_seconds=wait_sec,
                )

                entry = {
                    "attempt": attempt,
                    "action": action_note,
                    "domain": cur_domain,
                    "smtp_user": cur_probe_sender["smtp_user"],
                    "from_name": cur_from or cur_probe_sender["smtp_user"].split("@")[0].replace(".", " ").title(),
                    "subject": cur_subj,
                    "placement": probe["placement"],
                    "folder": probe["folder"],
                    "scl": probe["scl"],
                    "details": probe["details"],
                    "passed": bool(probe["inbox"]),
                    "ts": datetime.now(timezone.utc).strftime("%H:%M:%S UTC"),
                }
                attempts_log.append(entry)
                _update_run(run_id, inbox_attempts_json=attempts_log, users_created=total_users_created)

                if probe["inbox"]:
                    winning_domain = cur_domain
                    winning_senders = [cur_probe_sender]
                    winning_body = cur_body
                    # Remove winning domain & winning body from burned sets if they succeeded
                    burned_set.discard(winning_domain)
                    win_fp = _body_fp(cur_body)
                    burned_body_map.pop(win_fp, None)
                    burned_body_fps.discard(win_fp)
                    break
                elif probe.get("placement") == "spam" and cur_body:
                    # Burn ONLY the spam body (never burn the subject — subject can inbox with a clean body!)
                    bfp = _body_fp(cur_body)
                    burned_body_fps.add(bfp)
                    burned_body_map[bfp] = {
                        "hash": bfp,
                        "preview": _body_preview(cur_body),
                        "burned_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
                    }

            # Persist updated burned_domains, burned_bodies (bodies only, subjects excluded), and last_winning_body
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE office_auto_warmup_configs
                        SET burned_domains = %s,
                            burned_bodies = %s,
                            last_winning_body = CASE WHEN %s <> '' THEN %s ELSE last_winning_body END,
                            updated_at = NOW()
                        WHERE id = %s
                        """,
                        (
                            psycopg2.extras.Json(sorted(burned_set)),
                            psycopg2.extras.Json(list(burned_body_map.values())),
                            winning_body,
                            winning_body,
                            int(config_id),
                        ),
                    )

            if not winning_domain:
                summary = f"Aborted Day #{next_day}: all {len(attempts_log)} Inbox Gate attempt(s) landed in Spam / not Inbox."
                _update_run(
                    run_id,
                    status="aborted_spam",
                    stage=summary,
                    percent=100,
                    inbox_attempts_json=attempts_log,
                    users_created=total_users_created,
                    error_text=summary,
                    finished_at=datetime.now(timezone.utc),
                )
                with get_app_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            UPDATE office_auto_warmup_configs
                            SET status = 'aborted_spam', last_status_summary = %s, updated_at = NOW()
                            WHERE id = %s
                            """,
                            (summary, int(config_id)),
                        )
                try:
                    from app.pulse_telegram import notify_auto_warmup_daily

                    notify_auto_warmup_daily(
                        account_name=account_name,
                        day_number=next_day,
                        target_days=int(cfg.get("target_days") or 0),
                        sent_count=0,
                        target_volume=target_vol,
                        status="aborted_spam",
                        users_used=0,
                        max_per_user=max_per_user,
                        note=summary,
                    )
                except Exception:
                    pass
                return {"ok": False, "run_id": run_id, "status": "aborted_spam", "error": summary, "attempts": attempts_log}
        else:
            # Inbox gate disabled — pick first clean domain
            winning_domain = candidate_domains[0]

        # 4. Prepare exact number of senders needed so NO user exceeds `max_emails_per_user`!
        _update_run(
            run_id,
            stage=f"INBOX verified on {winning_domain}! Preparing {users_needed} sender user(s) (max {max_per_user} emails/user for {target_vol} volume)…",
            percent=55,
            winning_domain=winning_domain,
            winning_user=(winning_senders[0]["smtp_user"] if winning_senders else ""),
            winning_from=cur_from,
            winning_subject=cur_subj,
            inbox_attempts_json=attempts_log,
        )

        # Deduplicate senders by unique smtp_user (1 slot per unique Office user for per-user cap math!)
        all_acct_senders = list_account_warmup_senders(account_id, server_ids=valid_server_ids)
        unique_senders_by_upn: dict[str, dict[str, Any]] = {}
        if user_mode == "reuse_existing":
            # Prefer senders on winning_domain first, then other non-burned domains
            ordered = sorted(
                all_acct_senders,
                key=lambda s: (
                    0 if str(s.get("domain") or "").lower() == winning_domain else 1,
                    1 if str(s.get("domain") or "").lower() in burned_set else 0,
                ),
            )
            for s in ordered:
                upn = str(s.get("smtp_user") or "").lower()
                if upn and upn not in unique_senders_by_upn:
                    unique_senders_by_upn[upn] = s
        else:
            # create_fresh mode: keep winning probe sender(s) on winning_domain
            for s in winning_senders:
                upn = str(s.get("smtp_user") or "").lower()
                if upn:
                    unique_senders_by_upn[upn] = s

        deficit = max(0, users_needed - len(unique_senders_by_upn))
        if deficit > 0:
            # Create ALL remaining users needed on winning_domain (in chunks of 60 for live progress & Graph reliability)
            target_create = min(deficit, 2000)
            created_so_far = 0
            chunk_sz = 60
            while created_so_far < target_create:
                batch_cnt = min(chunk_sz, target_create - created_so_far)
                _update_run(
                    run_id,
                    stage=f"Creating additional Office users ({created_so_far}/{target_create} created, need {users_needed} total) on {winning_domain}…",
                    percent=min(64, 56 + int((created_so_far / max(1, target_create)) * 8)),
                )
                new_senders, n_cr = _create_single_domain_users(
                    account_id=account_id,
                    domain=winning_domain,
                    count=batch_cnt,
                    server_ids=valid_server_ids,
                    distribute_mode=dist_mode,
                    sku_id=sku_id,
                    reuse_existing=False,
                    wait_ready=False,
                )
                total_users_created += n_cr
                added_unique = 0
                for s in new_senders:
                    upn = str(s.get("smtp_user") or "").lower()
                    if upn and upn not in unique_senders_by_upn:
                        unique_senders_by_upn[upn] = s
                        added_unique += 1
                created_so_far += max(n_cr, added_unique)
                if n_cr <= 0 and added_unique <= 0:
                    break
                if len(unique_senders_by_upn) >= users_needed:
                    break

        active_senders = list(unique_senders_by_upn.values())
        if not active_senders:
            raise RuntimeError("No active sender users available to execute warmup send.")

        # Enforce strict max_emails_per_user across the active senders
        max_possible_vol = len(active_senders) * max_per_user
        effective_target = min(target_vol, max_possible_vol)

        # 5. Fetch next slice of recipients from warmup_list_id (wrapping cleanly if at end)
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT id, name, email_count, last_offset FROM office_warmup_lists WHERE id = %s", (warmup_list_id,))
                wlist = row_to_dict(cur.fetchone())
                if not wlist:
                    raise ValueError("Selected Warmup Email List no longer exists.")
                cur.execute(
                    "SELECT COUNT(*) AS cnt FROM office_warmup_list_emails WHERE list_id = %s AND active = TRUE",
                    (warmup_list_id,),
                )
                total_in_list = int((cur.fetchone() or {}).get("cnt") or 0)
                if total_in_list <= 0:
                    raise ValueError("Selected Warmup Email List has 0 active addresses.")

                start_off = int(wlist.get("last_offset") or 0)
                if start_off >= total_in_list:
                    start_off = 0

                cur.execute(
                    """
                    SELECT email, provider
                    FROM office_warmup_list_emails
                    WHERE list_id = %s AND active = TRUE
                    ORDER BY id ASC
                    OFFSET %s LIMIT %s
                    """,
                    (warmup_list_id, start_off, effective_target),
                )
                recipients = rows_to_list(cur.fetchall())
                # Wrap around from start of list if we reached the end and still need more
                if len(recipients) < effective_target and start_off > 0:
                    need_more = effective_target - len(recipients)
                    cur.execute(
                        """
                        SELECT email, provider
                        FROM office_warmup_list_emails
                        WHERE list_id = %s AND active = TRUE
                        ORDER BY id ASC
                        LIMIT %s
                        """,
                        (warmup_list_id, need_more),
                    )
                    recipients.extend(rows_to_list(cur.fetchall()))
                    next_off = need_more % total_in_list
                else:
                    next_off = (start_off + len(recipients)) % total_in_list

        # Ensure bookmark exists so we also write to office_warmup_logs (keeps Accounts & Health synced!)
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT * FROM office_warmup_bookmarks WHERE account_id = %s", (account_id,))
                bm = row_to_dict(cur.fetchone())
                if not bm:
                    bm = set_office_warmup_label(account_id, "in_warmup")["bookmark"]
                bookmark_id = int(bm["id"])
                cur.execute(
                    """
                    INSERT INTO office_warmup_logs (
                        bookmark_id, account_id, warmup_day, run_date,
                        server_name, senders_used, target_volume, status, started_at
                    ) VALUES (%s, %s, %s, CURRENT_DATE, %s, %s, %s, 'running', NOW())
                    RETURNING id
                    """,
                    (
                        bookmark_id,
                        account_id,
                        next_day,
                        f"Auto ({winning_domain})",
                        len(active_senders),
                        len(recipients),
                    ),
                )
                wlog_id = int(cur.fetchone()["id"])

        # 6. Send warmup batch round-robin (strictly <= max_per_user per Office user!)
        delay_sec = max(0.0, float(cfg.get("delay_seconds") or 0.5))
        per_user_sent: dict[str, int] = {str(s["smtp_user"]).lower(): 0 for s in active_senders}
        sent_ok = 0
        bounced = 0
        job_id = f"awm_{account_id}_d{next_day}_{int(time.time())}"
        log_details: list[dict[str, Any]] = []

        _update_run(
            run_id,
            stage=f"Sending Day #{next_day} warmup batch: 0/{len(recipients)} emails across {len(active_senders)} user(s) (max {max_per_user}/user)…",
            percent=65,
            users_created=total_users_created,
            users_used=len(active_senders),
        )

        rr_idx = 0
        for idx, rec in enumerate(recipients, 1):
            rcpt = str(rec.get("email") or "").strip().lower()
            if "@" not in rcpt:
                continue
            # Find next sender still under max_per_user cap
            chosen = None
            for _ in range(len(active_senders)):
                cand = active_senders[rr_idx % len(active_senders)]
                rr_idx += 1
                upn_low = str(cand["smtp_user"]).lower()
                if per_user_sent.get(upn_low, 0) < max_per_user:
                    chosen = cand
                    break
            if not chosen:
                break

            srv = server_map.get(int(chosen["server_id"])) or server_map[valid_server_ids[0]]
            upn_low = str(chosen["smtp_user"]).lower()
            uid = f"AWMD-{account_id}-{next_day}-{idx:05d}"
            env_id = f"awmd_{account_id}_{next_day}_{idx}"
            item_stub = {
                "test_uid": uid,
                "run_id": 0,
                "server_name": srv.get("name", ""),
                "sending_ip": chosen.get("sending_ip") or srv.get("main_ip", ""),
                "vmta_name": chosen["vmta_name"],
                "vmta_type": "office",
                "rdns": chosen["vmta_name"],
                "sending_domain": chosen["domain"],
                "smtp_user": chosen["smtp_user"],
                "destination_email": rcpt,
                "pmta_job_id": job_id,
                "pmta_env_id": env_id,
            }
            fname = cur_from or chosen["smtp_user"].split("@")[0].replace(".", " ").title()
            mail_from, helo, _msg_id, raw_msg = build_test_message(
                item_stub,
                {
                    "from_name": fname,
                    "from_email": chosen["smtp_user"],
                    "header_format": cur_header,
                    "subject": cur_subj,
                    "body_mode": cur_body_mode,
                    "body_raw": cur_body,
                    "body_text": cur_body,
                    "body_html": cur_body,
                },
            )
            res = inject_test_email(srv, mail_from=mail_from, rcpt_to=rcpt, helo=helo, raw_message=raw_msg)
            per_user_sent[upn_low] = per_user_sent.get(upn_low, 0) + 1
            if res.get("ok"):
                sent_ok += 1
            else:
                bounced += 1
            if len(log_details) < 300:
                log_details.append({
                    "env_id": env_id,
                    "server": srv.get("name", ""),
                    "sender": chosen["smtp_user"],
                    "domain": chosen["domain"],
                    "recipient": rcpt,
                    "status": "smtp_accepted" if res.get("ok") else "smtp_rejected",
                    "dsn": str(res.get("response") or "")[:200],
                })

            if idx % 10 == 0 and _is_run_cancelled(run_id):
                _update_run(
                    run_id,
                    sent_count=sent_ok,
                    delivered_count=sent_ok,
                    bounced_count=bounced,
                    stage=f"Stopped manually after {sent_ok}/{len(recipients)} emails",
                )
                return {"ok": False, "run_id": run_id, "status": "cancelled", "sent": sent_ok}
            if idx % 10 == 0 or idx == len(recipients):
                pct = 65 + int((idx / max(1, len(recipients))) * 33)
                _update_run(
                    run_id,
                    sent_count=sent_ok,
                    delivered_count=sent_ok,
                    bounced_count=bounced,
                    percent=min(98, pct),
                    stage=f"Sending Day #{next_day}: {idx}/{len(recipients)} sent ({sent_ok} accepted, {bounced} failed) via {winning_domain}…",
                )
            if delay_sec > 0 and idx < len(recipients):
                time.sleep(delay_sec)

        # 7. Finalize DB state: advance list offset, update office_warmup_logs, office_warmup_bookmarks, and config
        target_days = int(cfg.get("target_days") or 0)
        shortfall_reasons: list[str] = []
        if effective_target < target_vol:
            shortfall_reasons.append(f"only {len(active_senders)}/{users_needed} user(s) available (cap {max_possible_vol})")
        if len(recipients) < effective_target:
            shortfall_reasons.append(f"list had only {len(recipients)} active email(s)")
        if bounced > 0:
            shortfall_reasons.append(f"{bounced} bounced/rejected")

        min_ok_vol = max(1, int(math.ceil(target_vol * 0.95)))
        if sent_ok >= target_vol or (effective_target >= target_vol and sent_ok >= min_ok_vol):
            run_status = "completed"
        elif sent_ok > 0:
            run_status = "partial"
        else:
            run_status = "failed"

        shortfall_note = ("; ".join(shortfall_reasons)) if (run_status != "completed" and shortfall_reasons) else ""
        if run_status == "completed":
            summary = (
                f"Day #{next_day} completed ({trigger}): sent {sent_ok}/{target_vol} via {len(active_senders)} user(s) "
                f"on {winning_domain} (max {max_per_user}/user, Inbox verified in {len(attempts_log)} attempt(s))."
            )
        elif run_status == "partial":
            summary = (
                f"Day #{next_day} partial ({trigger}): sent {sent_ok}/{target_vol} via {len(active_senders)} user(s) "
                f"on {winning_domain} — {shortfall_note or 'did not reach full target'}."
            )
        else:
            summary = (
                f"Day #{next_day} failed ({trigger}): sent 0/{target_vol} via {len(active_senders)} user(s) "
                f"on {winning_domain} — {shortfall_note or 'all messages failed'}."
            )

        finished_all_days = (run_status == "completed") and (target_days > 0 and next_day >= target_days)
        new_day_val = next_day if run_status == "completed" else int(cfg.get("current_day") or 0)
        new_cfg_status = "completed" if finished_all_days else ("idle" if run_status in ("completed", "partial") else "error")

        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE office_warmup_lists SET last_offset = %s WHERE id = %s",
                    (next_off, warmup_list_id),
                )
                cur.execute(
                    """
                    UPDATE office_warmup_logs
                    SET sent_count = %s, smtp_accepted_count = %s, bounced_count = %s,
                        target_volume = %s,
                        status = %s, details_json = %s, finished_at = NOW()
                    WHERE id = %s
                    """,
                    (sent_ok, sent_ok, bounced, target_vol, run_status, psycopg2.extras.Json(log_details), wlog_id),
                )
                cur.execute(
                    """
                    UPDATE office_warmup_bookmarks
                    SET current_day = GREATEST(COALESCE(current_day, 0), %s),
                        status = CASE WHEN %s AND status != 'warmed_up' THEN 'finished_warmup' ELSE status END,
                        last_run_date = CURRENT_DATE,
                        last_run_status = %s,
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (new_day_val, finished_all_days, run_status, bookmark_id),
                )
                cur.execute(
                    """
                    UPDATE office_auto_warmup_configs
                    SET current_day = %s,
                        status = %s,
                        last_run_date = CURRENT_DATE,
                        last_run_at = NOW(),
                        last_status_summary = %s,
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (new_day_val, new_cfg_status, summary, int(config_id)),
                )
                total_sent_acc = sent_ok
                if finished_all_days:
                    cur.execute(
                        "SELECT COALESCE(SUM(sent_count), 0) FROM office_warmup_logs WHERE account_id = %s",
                        (account_id,),
                    )
                    r_tot = cur.fetchone()
                    if r_tot:
                        total_sent_acc = max(int(r_tot[0] or 0), sent_ok)

        _update_run(
            run_id,
            status=run_status,
            stage=summary,
            percent=100,
            sent_count=sent_ok,
            delivered_count=sent_ok,
            bounced_count=bounced,
            users_created=total_users_created,
            users_used=len(active_senders),
            winning_domain=winning_domain,
            winning_from=cur_from,
            winning_subject=cur_subj,
            inbox_attempts_json=attempts_log,
            finished_at=datetime.now(timezone.utc),
        )

        # Send Telegram Daily Report (+ Warmup Finish Notification if final day completed)
        try:
            from app.pulse_telegram import notify_auto_warmup_daily, notify_warmup_completed

            notify_auto_warmup_daily(
                account_name=account_name,
                day_number=next_day,
                target_days=target_days,
                sent_count=sent_ok,
                target_volume=target_vol,
                status=run_status,
                users_used=len(active_senders),
                max_per_user=max_per_user,
                winning_domain=winning_domain,
                note=shortfall_note,
            )
            if finished_all_days:
                notify_warmup_completed(
                    account_name=account_name,
                    completed_days=next_day,
                    target_days=target_days,
                    source="auto_finished",
                    total_sent=total_sent_acc,
                )
        except Exception:
            pass

        return {"ok": run_status in ("completed", "partial"), "run_id": run_id, "status": run_status, "summary": summary}

    except Exception as exc:
        log.exception("Auto warmup config #%s crashed: %s", config_id, exc)
        err = str(exc)[:400]
        if run_id:
            _update_run(
                run_id,
                status="failed",
                stage=f"Failed: {err}",
                percent=100,
                error_text=err,
                finished_at=datetime.now(timezone.utc),
            )
        try:
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE office_auto_warmup_configs SET status = 'error', last_status_summary = %s, updated_at = NOW() WHERE id = %s",
                        (f"Error: {err}", int(config_id)),
                    )
        except Exception:
            pass
        try:
            from app.pulse_telegram import notify_auto_warmup_daily

            notify_auto_warmup_daily(
                account_name=locals().get("account_name") or f"Config #{config_id}",
                day_number=int(locals().get("next_day") or 0),
                target_days=int((locals().get("cfg") or {}).get("target_days") or 0),
                sent_count=0,
                target_volume=int(locals().get("target_vol") or 0),
                status="failed",
                note=err,
            )
        except Exception:
            pass
        return {"ok": False, "run_id": run_id, "status": "failed", "error": err}
    finally:
        with _ACTIVE_AUTO_LOCK:
            _ACTIVE_AUTO_CONFIGS.discard(int(config_id))


def trigger_auto_warmup_async(config_id: int, *, trigger: str = "manual") -> dict[str, Any]:
    """Start an Auto Warmup cycle in a background thread immediately."""
    with _ACTIVE_AUTO_LOCK:
        if int(config_id) in _ACTIVE_AUTO_CONFIGS:
            return {"ok": False, "error": "An Auto Warmup cycle is already running for this account."}
    t = threading.Thread(
        target=execute_auto_warmup_cycle,
        args=(int(config_id),),
        kwargs={"trigger": trigger},
        daemon=True,
        name=f"auto-warmup-{config_id}",
    )
    t.start()
    return {"ok": True, "started": True, "config_id": int(config_id)}


def check_due_auto_warmups() -> None:
    """Called every 60s by worker.py APScheduler to run enabled daily Auto Warmup plans."""
    now_utc = datetime.now(timezone.utc)
    cur_hour = now_utc.hour
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, account_id, account_name, run_hour_utc
                FROM office_auto_warmup_configs
                WHERE enabled = TRUE
                  AND status NOT IN ('running', 'completed')
                  AND warmup_list_id IS NOT NULL
                  AND (target_days = 0 OR current_day < target_days)
                  AND (last_run_date IS NULL OR last_run_date < CURRENT_DATE)
                ORDER BY id ASC
                """
            )
            due = rows_to_list(cur.fetchall())

    from app.discovery import is_office_account_paused

    for row in due:
        if cur_hour < int(row.get("run_hour_utc") or 0):
            continue
        paused, pname = is_office_account_paused(int(row.get("account_id") or 0))
        if paused:
            log.info("Skipping Auto Warmup for paused Office account #%s (%s)", row.get("account_id"), pname)
            continue
        cid = int(row["id"])
        log.info("Scheduler launching daily Auto Warmup cycle for config #%s (%s)", cid, row.get("account_name"))
        trigger_auto_warmup_async(cid, trigger="scheduled")


def _format_ramp_label(cfg: dict[str, Any]) -> str:
    mode = str(cfg.get("ramp_mode") or "add").lower()
    step = int(cfg.get("ramp_step") or 10)
    mult = float(cfg.get("ramp_multiplier") or 1.5)
    cap = int(cfg.get("max_daily_volume") or 500)
    if mode == "double":
        return f"×2/day (cap {cap})"
    if mode == "multiply":
        return f"×{mult:g}/day (cap {cap})"
    if mode == "flat":
        return f"Flat {int(cfg.get('start_volume') or 10)}/day"
    return f"+{step}/day (cap {cap})"


def get_warmup_progress_tracker() -> dict[str, Any]:
    """Unified Warmup Progress Tracker combining Auto Warmup AND Manual Warmup across all Office accounts."""
    from datetime import date, timedelta

    all_accounts = list_office_accounts()
    acc_by_id = {int(a["id"]): a for a in all_accounts}
    today = datetime.now(timezone.utc).date()
    days_14 = [(today - timedelta(days=i)).isoformat() for i in range(13, -1, -1)]
    cutoff_date = today - timedelta(days=14)

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks ORDER BY id ASC")
            bookmarks = {int(r["account_id"]): row_to_dict(r) for r in cur.fetchall() or []}

            cur.execute("SELECT * FROM office_auto_warmup_configs ORDER BY id ASC")
            auto_cfgs = {int(r["account_id"]): row_to_dict(r) for r in cur.fetchall() or []}

            cur.execute(
                """
                SELECT account_id,
                       COUNT(*) AS total_runs,
                       COUNT(*) FILTER (WHERE status = 'completed') AS ok_runs,
                       COALESCE(SUM(sent_count), 0) AS sent_total,
                       COALESCE(SUM(CASE WHEN started_at::date = CURRENT_DATE THEN sent_count ELSE 0 END), 0) AS sent_today,
                       MAX(started_at) AS last_run_at
                FROM office_auto_warmup_runs
                GROUP BY account_id
                """
            )
            auto_run_agg = {int(r["account_id"]): dict(r) for r in cur.fetchall() or []}

            cur.execute(
                """
                SELECT account_id,
                       started_at::date AS d,
                       COALESCE(SUM(sent_count), 0) AS sent
                FROM office_auto_warmup_runs
                WHERE started_at::date >= %s
                GROUP BY account_id, started_at::date
                """,
                (cutoff_date,),
            )
            auto_daily: dict[tuple[int, str], int] = {}
            for r in cur.fetchall() or []:
                auto_daily[(int(r["account_id"]), r["d"].isoformat())] = int(r["sent"] or 0)

            cur.execute(
                """
                SELECT DISTINCT ON (account_id)
                       account_id, id, warmup_day, status, stage, percent,
                       target_volume, sent_count, winning_domain, winning_user,
                       error_text, started_at, finished_at
                FROM office_auto_warmup_runs
                ORDER BY account_id, id DESC
                """
            )
            latest_auto_run = {int(r["account_id"]): row_to_dict(r) for r in cur.fetchall() or []}

            # Manual + logged drops from office_warmup_logs (Auto Warmup sets server_name = 'Auto (<domain>)')
            cur.execute(
                """
                SELECT account_id,
                       COUNT(DISTINCT created_at::date) AS days_active,
                       COUNT(*) AS drops_count,
                       COALESCE(SUM(sent_count), 0) AS sent_total,
                       COALESCE(SUM(smtp_accepted_count), 0) AS delivered_total,
                       COALESCE(SUM(bounced_count), 0) AS bounced_total,
                       COALESCE(SUM(CASE WHEN created_at::date = CURRENT_DATE THEN sent_count ELSE 0 END), 0) AS sent_today,
                       COALESCE(SUM(CASE WHEN COALESCE(server_name, '') NOT ILIKE 'Auto (%%' THEN sent_count ELSE 0 END), 0) AS manual_only_sent,
                       COALESCE(SUM(CASE WHEN COALESCE(server_name, '') NOT ILIKE 'Auto (%%' AND created_at::date = CURRENT_DATE THEN sent_count ELSE 0 END), 0) AS manual_only_today,
                       COUNT(DISTINCT CASE WHEN COALESCE(server_name, '') NOT ILIKE 'Auto (%%' THEN created_at::date END) AS manual_only_days,
                       MAX(CASE WHEN COALESCE(server_name, '') NOT ILIKE 'Auto (%%' THEN created_at END) AS last_manual_at,
                       MAX(created_at) AS last_any_at
                FROM office_warmup_logs
                GROUP BY account_id
                """
            )
            log_agg = {int(r["account_id"]): dict(r) for r in cur.fetchall() or []}

            cur.execute(
                """
                SELECT account_id,
                       created_at::date AS d,
                       COALESCE(SUM(CASE WHEN COALESCE(server_name, '') NOT ILIKE 'Auto (%%' THEN sent_count ELSE 0 END), 0) AS manual_sent,
                       COALESCE(SUM(sent_count), 0) AS total_sent,
                       COALESCE(SUM(smtp_accepted_count), 0) AS delivered,
                       COALESCE(SUM(bounced_count), 0) AS bounced
                FROM office_warmup_logs
                WHERE created_at::date >= %s
                GROUP BY account_id, created_at::date
                """,
                (cutoff_date,),
            )
            manual_daily: dict[tuple[int, str], dict[str, int]] = {}
            for r in cur.fetchall() or []:
                manual_daily[(int(r["account_id"]), r["d"].isoformat())] = {
                    "manual_sent": int(r["manual_sent"] or 0),
                    "total_sent": int(r["total_sent"] or 0),
                    "delivered": int(r["delivered"] or 0),
                    "bounced": int(r["bounced"] or 0),
                }

            cur.execute(
                """
                SELECT account_id,
                       COUNT(*) FILTER (WHERE COALESCE(user_purpose, 'warmup') != 'test') AS warmup_users,
                       COUNT(*) FILTER (WHERE user_purpose = 'test') AS test_users,
                       COUNT(DISTINCT LOWER(domain)) FILTER (WHERE last_placement = 'inbox') AS inboxed_domains
                FROM office_test_users
                WHERE status = 'active'
                GROUP BY account_id
                """
            )
            user_agg = {int(r["account_id"]): dict(r) for r in cur.fetchall() or []}

            # Recent 15 logs per account (for the quick Detail Drawer)
            cur.execute(
                """
                SELECT id, account_id, warmup_day, target_volume, sent_count,
                       smtp_accepted_count AS delivered_count, bounced_count,
                       status, server_name AS notes, created_at
                FROM office_warmup_logs
                ORDER BY id DESC
                LIMIT 300
                """
            )
            recent_logs_by_acc: dict[int, list[dict[str, Any]]] = {}
            for r in cur.fetchall() or []:
                aid = int(r["account_id"])
                lst = recent_logs_by_acc.setdefault(aid, [])
                if len(lst) < 15:
                    lst.append(row_to_dict(r))

    tracked_ids = set(bookmarks.keys()) | set(auto_cfgs.keys()) | set(log_agg.keys()) | set(auto_run_agg.keys())
    items: list[dict[str, Any]] = []

    tot_in_warmup = 0
    tot_finished_warmup = 0
    tot_warmed_up = 0
    tot_paused = 0
    tot_auto_active = 0
    tot_manual_only = 0
    tot_sent_today = 0
    tot_sent_all = 0
    tot_deliv_all = 0
    tot_bounced_all = 0

    for aid in sorted(tracked_ids):
        acc = acc_by_id.get(aid) or {}
        bm = bookmarks.get(aid)
        acfg = auto_cfgs.get(aid)
        arun = auto_run_agg.get(aid) or {}
        lrun = latest_auto_run.get(aid) or {}
        lagg = log_agg.get(aid) or {}
        uagg = user_agg.get(aid) or {}

        acc_name = str(
            acc.get("name")
            or (bm or {}).get("account_name")
            or (acfg or {}).get("account_name")
            or f"Account #{aid}"
        )
        primary_domain = str(acc.get("primary_domain") or (bm or {}).get("primary_domain") or "")

        bm_status = str((bm or {}).get("status") or "").lower()
        has_auto = bool(acfg)
        auto_enabled = bool((acfg or {}).get("enabled"))
        auto_status = str((acfg or {}).get("status") or ("idle" if has_auto else ""))

        if bm_status == "warmed_up":
            label = "warmed_up"
        elif bm_status in ("finished_warmup", "completed") or auto_status == "completed":
            label = "finished_warmup"
        elif bm:
            label = "in_warmup"
        else:
            label = "unlabeled"

        manual_only_sent = int(lagg.get("manual_only_sent") or 0)
        auto_sent_total = int(arun.get("sent_total") or 0)
        has_manual = manual_only_sent > 0 or (label == "in_warmup" and not has_auto)

        if has_auto and manual_only_sent > 0:
            mode = "both"
        elif has_auto:
            mode = "auto"
        else:
            mode = "manual"

        # Avoid double-counting auto warmup logs inside office_warmup_logs
        total_sent = max(int(lagg.get("sent_total") or 0), auto_sent_total + manual_only_sent)
        sent_today = max(int(lagg.get("sent_today") or 0), int(arun.get("sent_today") or 0) + int(lagg.get("manual_only_today") or 0))
        delivered_total = int(lagg.get("delivered_total") or 0)
        bounced_total = int(lagg.get("bounced_total") or 0)
        resolved_deliv = delivered_total + bounced_total
        delivery_pct = round((delivered_total / resolved_deliv) * 100.0, 1) if resolved_deliv > 0 else (100.0 if total_sent > 0 and bounced_total == 0 else None)

        # Progress bar metrics
        if has_auto:
            cur_day = int(acfg.get("current_day") or 0)
            tgt_days = int(acfg.get("target_days") or 14)
            pct = min(100, int(round((cur_day / tgt_days) * 100))) if tgt_days > 0 else min(100, cur_day * 10)
            next_vol = compute_auto_warmup_volume(acfg, cur_day + 1)
            ramp_label = _format_ramp_label(acfg)
            max_per_user = int(acfg.get("max_emails_per_user") or 25)
            burned_list = acfg.get("burned_domains") or []
            burned_bodies_list = acfg.get("burned_bodies") or []
        else:
            cur_day = int(lagg.get("manual_only_days") or lagg.get("days_active") or 0)
            tgt_days = int((bm or {}).get("target_days") or 14)
            pct = 100 if label in ("warmed_up", "finished_warmup") else (min(100, int(round((cur_day / tgt_days) * 100))) if tgt_days > 0 else 0)
            next_vol = 0
            ramp_label = "Manual Drops"
            max_per_user = 0
            burned_list = []
            burned_bodies_list = []

        if label in ("warmed_up", "finished_warmup"):
            pct = 100

        # Build 14-day daily chart series
        series = []
        for d_iso in days_14:
            a_s = auto_daily.get((aid, d_iso), 0)
            m_rec = manual_daily.get((aid, d_iso)) or {}
            m_s = int(m_rec.get("manual_sent") or 0)
            t_s = max(int(m_rec.get("total_sent") or 0), a_s + m_s)
            series.append({
                "date": d_iso,
                "label": d_iso[5:],
                "auto_sent": a_s,
                "manual_sent": m_s,
                "total_sent": t_s,
                "delivered": int(m_rec.get("delivered") or 0),
                "bounced": int(m_rec.get("bounced") or 0),
            })

        last_activity = None
        candidates_ts = [arun.get("last_run_at"), lagg.get("last_any_at"), (acfg or {}).get("updated_at"), (bm or {}).get("updated_at")]
        valid_ts = [(t.isoformat() if hasattr(t, "isoformat") else str(t)) for t in candidates_ts if t]
        if valid_ts:
            last_activity = max(valid_ts)

        is_paused = bool(acc.get("is_paused"))
        is_auto_actively_scheduled = (not is_paused) and ((auto_enabled and auto_status != "completed") or auto_status == "running")
        if is_paused:
            tot_paused += 1
        elif label == "finished_warmup":
            tot_finished_warmup += 1
        elif label == "warmed_up":
            tot_warmed_up += 1
        elif label == "in_warmup" or is_auto_actively_scheduled:
            tot_in_warmup += 1

        if is_auto_actively_scheduled:
            tot_auto_active += 1
        elif (not is_paused) and mode == "manual":
            tot_manual_only += 1

        tot_sent_today += sent_today
        tot_sent_all += total_sent
        tot_deliv_all += delivered_total
        tot_bounced_all += bounced_total

        live_run = None
        if str(lrun.get("status") or "").lower() == "running":
            live_run = {
                "id": int(lrun["id"]),
                "warmup_day": int(lrun.get("warmup_day") or (cur_day + 1)),
                "status": "running",
                "stage": str(lrun.get("stage") or "Running..."),
                "percent": int(lrun.get("percent") or 0),
                "target_volume": int(lrun.get("target_volume") or next_vol or 0),
                "sent_count": int(lrun.get("sent_count") or 0),
                "winning_domain": str(lrun.get("winning_domain") or ""),
                "started_at": lrun.get("started_at").isoformat() if hasattr(lrun.get("started_at"), "isoformat") else str(lrun.get("started_at") or ""),
            }
        items.append({
            "account_id": aid,
            "account_name": acc_name,
            "primary_domain": primary_domain,
            "is_paused": is_paused,
            "label": label,
            "mode": mode,
            "auto_config_id": int(acfg["id"]) if acfg else None,
            "auto_enabled": auto_enabled,
            "auto_status": auto_status,
            "run_hour_utc": int((acfg or {}).get("run_hour_utc") or 0) if acfg else None,
            "current_day": cur_day,
            "target_days": tgt_days,
            "progress_pct": pct,
            "ramp_label": ramp_label,
            "next_volume": next_vol,
            "max_emails_per_user": max_per_user,
            "winning_domain": str(lrun.get("winning_domain") or ""),
            "last_auto_stage": str(lrun.get("stage") or (acfg or {}).get("last_status_summary") or ""),
            "last_auto_status": str(lrun.get("status") or ""),
            "last_run_id": int(lrun["id"]) if lrun.get("id") else None,
            "last_run_sent": int(lrun.get("sent_count") or 0) if lrun else 0,
            "last_run_target": int(lrun.get("target_volume") or 0) if lrun else 0,
            "last_run_day": int(lrun.get("warmup_day") or 0) if lrun else 0,
            "live_run": live_run,
            "burned_domains": burned_list,
            "burned_domains_count": len(burned_list),
            "burned_bodies": burned_bodies_list,
            "burned_bodies_count": len(burned_bodies_list),
            "auto_sent_total": auto_sent_total,
            "auto_runs_count": int(arun.get("total_runs") or 0),
            "manual_sent_total": manual_only_sent,
            "manual_days_active": int(lagg.get("manual_only_days") or 0),
            "manual_sent_today": int(lagg.get("manual_only_today") or 0),
            "total_sent": total_sent,
            "sent_today": sent_today,
            "delivered_total": delivered_total,
            "bounced_total": bounced_total,
            "delivery_pct": delivery_pct,
            "active_warmup_users": int(uagg.get("warmup_users") or 0),
            "active_test_users": int(uagg.get("test_users") or 0),
            "inboxed_domains_count": int(uagg.get("inboxed_domains") or 0),
            "last_activity_at": last_activity,
            "daily_series": series,
            "recent_logs": recent_logs_by_acc.get(aid) or [],
        })

    # Sort: Running first, then Aborted, then Finished Warmup (needs action!), then Active/In Warmup, then Warmed Up
    def _sort_key(x: dict[str, Any]) -> tuple:
        pri = 6 if x.get("is_paused") else (
            0 if (x["auto_status"] == "running" or x.get("live_run")) else (
                1 if x["auto_status"] == "aborted_spam" else (
                    2 if x["label"] == "finished_warmup" else (
                        3 if ((x["auto_enabled"] and x["auto_status"] != "completed") or x["label"] == "in_warmup") else (
                            4 if x["label"] == "warmed_up" else 5
                        )
                    )
                )
            )
        )
        return (pri, -x["sent_today"], -x["total_sent"], x["account_name"].lower())

    items.sort(key=_sort_key)
    tot_resolved = tot_deliv_all + tot_bounced_all
    overall_deliv_pct = round((tot_deliv_all / tot_resolved) * 100.0, 1) if tot_resolved > 0 else (100.0 if tot_sent_all > 0 and tot_bounced_all == 0 else None)

    return {
        "ok": True,
        "summary": {
            "total_tracked": len(items),
            "in_warmup": tot_in_warmup,
            "finished_warmup": tot_finished_warmup,
            "warmed_up": tot_warmed_up,
            "paused": tot_paused,
            "auto_active": tot_auto_active,
            "manual_only": tot_manual_only,
            "sent_today_all": tot_sent_today,
            "total_sent_all": tot_sent_all,
            "overall_delivery_pct": overall_deliv_pct,
        },
        "accounts": items,
    }
