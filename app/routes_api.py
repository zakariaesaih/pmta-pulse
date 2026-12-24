"""REST API Blueprint for PowerMTA Deliverability & Testing Platform."""

from __future__ import annotations

import time

import io
import logging
import re
import secrets
import threading
from datetime import datetime, timedelta, timezone
from typing import Any

import psycopg2.extras
from flask import Blueprint, jsonify, request, send_file, session

from app.config import (
    APP_NAME,
    FAILURE_STATUSES,
    PROVIDER_IMAP_DEFAULTS,
    STATUS_LABELS,
    SUCCESS_STATUSES,
)
from app.db import (
    get_app_conn,
    get_settings,
    get_source_conn,
    row_to_dict,
    rows_to_list,
    update_settings,
)
from app.discovery import (
    assert_office_account_not_paused,
    get_infrastructure_summary,
    get_server,
    invalidate_discovery_cache,
    is_office_account_paused,
    list_affiliate_networks,
    list_all_office_domains,
    list_office_accounts,
    list_office_domains,
    list_offers,
    list_predefined_headers,
    count_paused_office_routes,
    list_routes,
    list_servers,
    list_storage_accounts,
    list_storage_html_choices,
    list_vmtas,
)
from app.excel_exporter import build_excel_report
from app.mailbox_verifier import test_mailbox_connectivity
from app.office_manager import (
    assert_office_account_warmed_up,
    cleanup_office_test_vmtas,
    compute_warmup_day_volume,
    create_manual_warmup_users,
    create_office_multi_test_users,
    create_office_test_users_only,
    create_warmup_list,
    delete_office_warmup_users,
    execute_warmup_day,
    get_account_domain_inbox_map,
    get_office_account_skus,
    invalidate_office_account_skus,
    list_account_warmup_senders,
    list_account_warmup_users_detailed,
    list_created_office_test_users,
    provision_and_test_office_account,
    provision_warmup_smtp_users,
    refresh_manual_warmup_test,
    refresh_warmup_drop_log,
    run_manual_warmup_drop,
    run_manual_warmup_test,
    run_office_health_check,
    run_popup_domain_test,
    send_warmup_inbox_test,
    set_office_warmup_label,
    test_existing_office_graph_users,
    test_existing_office_multi_graph_users,
    test_existing_office_multi_users,
    test_existing_office_users,
    upsert_warmup_bookmark,
)
from app.pmta_client import check_pmta_health
from app.security import (
    admin_required,
    check_rate_limit,
    clear_login_attempts,
    encrypt_app_secret,
    ensure_csrf_token,
    hash_password,
    invalidate_main_session_cache,
    is_main_session_valid,
    login_required,
    main_app_auth_post,
    record_failed_login,
    sanitize_str,
    verify_password,
)
from app.test_engine import (
    create_test_run,
    infer_provider_from_email,
    poll_accounting_for_run,
    refresh_run_counters,
    verify_mailboxes_for_run,
)

log = logging.getLogger(__name__)
api_bp = Blueprint("api", __name__, url_prefix="/api")


def _client_ip() -> str:
    return (request.headers.get("X-Forwarded-For") or request.remote_addr or "unknown").split(",")[0].strip()


_SLIM_TEST_RUN_COLS = (
    "id, run_uid, name, scope_type, status, total_items, completed_items, "
    "inbox_count, spam_count, unknown_placement_count, smtp_accepted_count, "
    "bounced_count, rejected_count, conn_failed_count, auth_failed_count, "
    "timeout_count, dns_failed_count, error_count, pending_count, "
    "schedule_id, office_account_id, created_by, error_summary, "
    "started_at, finished_at, created_at"
)

_RE_HDR_VADE_SCORE = re.compile(r"^X-VadeSecure-Score\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_VADE_VER = re.compile(r"^X-VadeSecure-Verdict\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_VADE_ST = re.compile(r"^X-VadeSecure-Status\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_VADE_MAL = re.compile(r"^X-VadeSecure-Malware\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_VADE_DOM = re.compile(r"^X-VadeSecure-Dom\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_RG_VER = re.compile(r"^X-RazorGate-Vade-Verdict\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_RG_CLS = re.compile(r"^X-RazorGate-Vade-Classification\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_VR_SCORE = re.compile(r"^X-VR-SPAMSCORE\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_HDR_VR_STATE = re.compile(r"^X-VR-SPAMSTATE\s*:\s*([^\r\n]+)", re.I | re.M)
_RE_NUM_TOKEN = re.compile(r"-?\d+(?:\.\d+)?")


def _extract_vade_into_evidence(ev: dict[str, Any], raw_headers: str) -> None:
    """Backfill vade_* keys from raw_headers before stripping raw_headers from list payloads."""
    if not raw_headers:
        return
    if any(ev.get(k) not in (None, "") for k in ("vade_engine", "vade_score", "vade_verdict", "vade_status", "vade_malware")):
        return

    def _m(rx: re.Pattern[str]) -> str:
        hit = rx.search(raw_headers)
        return hit.group(1).strip() if hit else ""

    vs_score = _m(_RE_HDR_VADE_SCORE)
    vs_ver = _m(_RE_HDR_VADE_VER)
    vs_st = _m(_RE_HDR_VADE_ST)
    vs_mal = _m(_RE_HDR_VADE_MAL)
    vs_dom = _m(_RE_HDR_VADE_DOM)
    if vs_score or vs_ver or vs_st or vs_mal:
        ev["vade_engine"] = "VadeSecure"
        nm = _RE_NUM_TOKEN.search(vs_score)
        if nm:
            ev["vade_score"] = round(float(nm.group(0)))
        if vs_ver:
            ev["vade_verdict"] = vs_ver
        if vs_st:
            ev["vade_status"] = vs_st
        if vs_mal:
            ev["vade_malware"] = vs_mal
        if vs_dom:
            ev["vade_dom"] = vs_dom
        return

    rg_ver = _m(_RE_HDR_RG_VER)
    rg_cls = _m(_RE_HDR_RG_CLS)
    if rg_ver or rg_cls:
        ev["vade_engine"] = "RazorGate-Vade"
        nm = _RE_NUM_TOKEN.search(rg_ver)
        if nm:
            ev["vade_score"] = round(float(nm.group(0)))
        word = _RE_NUM_TOKEN.sub("", rg_ver).strip()
        ev["vade_verdict"] = word or rg_cls
        ev["vade_status"] = rg_cls or word
        return

    vr_score = _m(_RE_HDR_VR_SCORE)
    vr_state = _m(_RE_HDR_VR_STATE)
    if vr_score or vr_state:
        ev["vade_engine"] = "VadeRetro"
        nm = _RE_NUM_TOKEN.search(vr_score)
        if nm:
            ev["vade_score"] = round(float(nm.group(0)))
        ev["vade_status"] = vr_state
        ev["vade_verdict"] = vr_state.lower()


_LIST_EVIDENCE_KEYS = frozenset({
    "scl",
    "bcl",
    "pcl",
    "sfv",
    "spam_score",
    "spam_engine",
    "gmail_tab",
    "spf",
    "dkim",
    "dmarc",
    "has_raw_headers",
    "vade_engine",
    "vade_score",
    "vade_verdict",
    "vade_status",
    "vade_malware",
    "vade_dom",
    "vade_level",
    "folder",
    "verified_at",
})


def _slim_test_item_for_list(it: dict[str, Any], include_raw: bool = False) -> dict[str, Any]:
    """Keep only compact badge/table evidence in list/poll views; full raw headers & logs load on item detail."""
    if include_raw:
        return it
    ev = it.get("mailbox_evidence")
    if isinstance(ev, dict) and ev:
        ev_slim: dict[str, Any] = {k: v for k, v in ev.items() if k in _LIST_EVIDENCE_KEYS}
        raw_h = str(ev.get("raw_headers") or "")
        if raw_h:
            ev_slim["has_raw_headers"] = True
            _extract_vade_into_evidence(ev_slim, raw_h)
        it["mailbox_evidence"] = ev_slim
    if it.get("smtp_transaction_log"):
        it["smtp_transaction_log"] = ""
    return it


def _is_truthy_arg(val: str | None) -> bool:
    return str(val or "").strip().lower() in ("1", "true", "yes")


# ---------------------------------------------------------------------------
# Health & Auth
# ---------------------------------------------------------------------------

@api_bp.get("/health")
def health():
    app_db_ok = False
    src_db_ok = False
    try:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                app_db_ok = True
    except Exception:
        pass
    try:
        with get_source_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                src_db_ok = True
    except Exception:
        pass
    ok = app_db_ok and src_db_ok
    return jsonify({
        "ok": ok,
        "app": APP_NAME,
        "app_db": app_db_ok,
        "source_db_ro": src_db_ok,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }), (200 if ok else 503)


def _establish_pulse_session(main_user: dict[str, Any], session_epoch: int, ip: str) -> dict[str, Any]:
    """Upsert shadow row in local app_users for FK continuity and open PMTA Pulse session."""
    email = sanitize_str(main_user.get("email"), 255).lower()
    name = sanitize_str(main_user.get("name") or email.split("@")[0] or "User", 200)
    role = sanitize_str(main_user.get("role") or "admin", 40) or "admin"
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT id, email FROM app_users WHERE LOWER(email) = %s LIMIT 1", (email,))
            existing = cur.fetchone()
            if existing:
                cur.execute(
                    """
                    UPDATE app_users
                    SET email = %s, name = %s, role = %s, active = TRUE, last_login_at = NOW()
                    WHERE id = %s
                    RETURNING id, email, name, role
                    """,
                    (email, name, role, int(existing["id"])),
                )
                row = cur.fetchone()
            else:
                random_hash = hash_password(secrets.token_urlsafe(32))
                cur.execute(
                    """
                    INSERT INTO app_users (email, name, password_hash, role, active, last_login_at)
                    VALUES (%s, %s, %s, %s, TRUE, NOW())
                    ON CONFLICT (email) DO UPDATE
                        SET name = EXCLUDED.name, role = EXCLUDED.role, active = TRUE, last_login_at = NOW()
                    RETURNING id, email, name, role
                    """,
                    (email, name, random_hash, role),
                )
                row = cur.fetchone()

    invalidate_main_session_cache(email)
    session.clear()
    session.permanent = True
    session["user_id"] = int(row["id"])
    session["user_email"] = str(row["email"])
    session["user_name"] = str(row["name"])
    session["user_role"] = str(row["role"])
    session["main_session_epoch"] = int(session_epoch or 1)
    csrf_tok = ensure_csrf_token(force_new=True)
    log.info("Security audit: unified_login_success user=%s ip=%s", row["email"], ip)
    return {
        "ok": True,
        "status": "logged_in",
        "csrf_token": csrf_tok,
        "user": {
            "id": int(row["id"]),
            "email": str(row["email"]),
            "name": str(row["name"]),
            "role": str(row["role"]),
        },
    }


@api_bp.get("/auth/me")
def auth_me():
    uid = session.get("user_id")
    email = str(session.get("user_email") or "").strip().lower()
    if not uid or not email:
        return jsonify({"authenticated": False})
    try:
        epoch = int(session.get("main_session_epoch") or 0)
    except (TypeError, ValueError):
        epoch = 0
    valid, fresh_user = is_main_session_valid(email, epoch)
    if not valid:
        session.clear()
        return jsonify({"authenticated": False})
    if isinstance(fresh_user, dict):
        if fresh_user.get("name"):
            session["user_name"] = str(fresh_user["name"])
        if fresh_user.get("role"):
            session["user_role"] = str(fresh_user["role"])
    return jsonify({
        "authenticated": True,
        "csrf_token": ensure_csrf_token(),
        "user": {
            "id": uid,
            "email": session.get("user_email"),
            "name": session.get("user_name"),
            "role": session.get("user_role", "admin"),
        },
        "app_name": APP_NAME,
        "status_labels": STATUS_LABELS,
    })


@api_bp.post("/auth/login")
def auth_login():
    ip = _client_ip()
    allowed, wait = check_rate_limit(ip)
    if not allowed:
        return jsonify({"ok": False, "error": f"Too many login attempts. Retry in {wait}s."}), 429

    data = request.get_json(silent=True) or {}
    email = sanitize_str(data.get("email") or data.get("username"), 255).lower()
    password = str(data.get("password") or "")
    if not email or not password:
        return jsonify({"ok": False, "error": "Email and password are required."}), 400

    status_code, res = main_app_auth_post(
        "/login",
        {
            "email": email,
            "password": password,
            "ip": ip,
            "user_agent": str(request.headers.get("User-Agent") or "")[:300],
            "app_name": "PMTA Pulse",
        },
    )
    if status_code != 200 or not res.get("ok"):
        if status_code == 401:
            record_failed_login(ip)
        log.warning("Security audit: unified_login_failed email=%s ip=%s status=%s", email, ip, status_code)
        return jsonify({"ok": False, "error": res.get("error") or "Invalid email or password."}), (status_code if status_code >= 400 else 401)

    clear_login_attempts(ip)
    if res.get("requires_2fa") or res.get("requires_2fa_setup"):
        return jsonify(res)

    main_user = res.get("user")
    if not isinstance(main_user, dict):
        return jsonify({"ok": False, "error": "Invalid authentication response from Main App."}), 502
    return jsonify(_establish_pulse_session(main_user, int(res.get("session_epoch") or 1), ip))


@api_bp.post("/auth/2fa/verify")
def auth_2fa_verify():
    ip = _client_ip()
    data = request.get_json(silent=True) or {}
    tok = str(data.get("challenge_token") or "").strip()
    code = str(data.get("code") or "").strip()
    if not tok or not code:
        return jsonify({"ok": False, "error": "Verification code is required."}), 400

    status_code, res = main_app_auth_post(
        "/2fa/verify",
        {"challenge_token": tok, "code": code, "ip": ip, "app_name": "PMTA Pulse"},
    )
    if status_code != 200 or not res.get("ok") or res.get("status") != "logged_in":
        return jsonify({"ok": False, "error": res.get("error") or "Invalid or expired verification code."}), (status_code if status_code >= 400 else 401)

    return jsonify(_establish_pulse_session(res["user"], int(res.get("session_epoch") or 1), ip))


@api_bp.post("/auth/2fa/poll")
def auth_2fa_poll():
    ip = _client_ip()
    data = request.get_json(silent=True) or {}
    tok = str(data.get("challenge_token") or "").strip()
    if not tok:
        return jsonify({"ok": False, "status": "expired", "error": "Missing 2FA session."}), 400

    status_code, res = main_app_auth_post(
        "/2fa/poll",
        {"challenge_token": tok, "ip": ip, "app_name": "PMTA Pulse"},
    )
    if status_code == 200 and res.get("ok") and res.get("status") == "logged_in" and isinstance(res.get("user"), dict):
        return jsonify(_establish_pulse_session(res["user"], int(res.get("session_epoch") or 1), ip))
    return jsonify(res), (status_code if status_code >= 400 else 200)


@api_bp.post("/auth/2fa/resend")
def auth_2fa_resend():
    ip = _client_ip()
    data = request.get_json(silent=True) or {}
    tok = str(data.get("challenge_token") or "").strip()
    if not tok:
        return jsonify({"ok": False, "error": "Missing 2FA session."}), 400
    status_code, res = main_app_auth_post(
        "/2fa/resend",
        {
            "challenge_token": tok,
            "ip": ip,
            "user_agent": str(request.headers.get("User-Agent") or "")[:300],
            "app_name": "PMTA Pulse",
        },
    )
    return jsonify(res), (status_code if status_code >= 400 else 200)


@api_bp.post("/auth/2fa/setup-login/send")
def auth_2fa_setup_login_send():
    ip = _client_ip()
    data = request.get_json(silent=True) or {}
    tok = str(data.get("setup_token") or "").strip()
    tg_handle = str(data.get("tg_handle") or data.get("tg_username") or data.get("tg_chat_id") or "").strip()
    if not tok:
        return jsonify({"ok": False, "error": "Missing 2FA setup session."}), 400
    status_code, res = main_app_auth_post(
        "/2fa/setup-login/send",
        {"setup_token": tok, "tg_handle": tg_handle, "tg_chat_id": tg_handle, "ip": ip},
    )
    return jsonify(res), (status_code if status_code >= 400 else 200)


@api_bp.post("/auth/2fa/setup-login/confirm")
def auth_2fa_setup_login_confirm():
    ip = _client_ip()
    data = request.get_json(silent=True) or {}
    tok = str(data.get("setup_token") or "").strip()
    code = str(data.get("code") or "").strip()
    if not tok or not code:
        return jsonify({"ok": False, "error": "Verification code is required."}), 400
    status_code, res = main_app_auth_post(
        "/2fa/setup-login/confirm",
        {"setup_token": tok, "code": code, "ip": ip, "app_name": "PMTA Pulse"},
    )
    if status_code != 200 or not res.get("ok") or res.get("status") != "logged_in":
        return jsonify({"ok": False, "error": res.get("error") or "Verification failed."}), (status_code if status_code >= 400 else 400)
    out = _establish_pulse_session(res["user"], int(res.get("session_epoch") or 1), ip)
    out["backup_codes"] = res.get("backup_codes") or []
    out["setup_completed"] = True
    return jsonify(out)


@api_bp.post("/auth/logout")
def auth_logout():
    log.info("Security audit: logout user=%s ip=%s", session.get("user_email"), _client_ip())
    invalidate_main_session_cache(session.get("user_email"))
    session.clear()
    return jsonify({"ok": True})


@api_bp.post("/auth/change-password")
@login_required
def auth_change_password():
    return jsonify({
        "ok": False,
        "error": "Passwords are managed centrally in Aura Mailer (Main App). Change your password there and it will apply everywhere automatically.",
    }), 400


# ---------------------------------------------------------------------------
# Dashboard & Charts
# ---------------------------------------------------------------------------

def _build_item_filters(args) -> tuple[str, list[Any]]:
    where = []
    params: list[Any] = []
    if args.get("date_from"):
        where.append("ti.created_at >= %s::timestamptz")
        params.append(args.get("date_from"))
    if args.get("date_to"):
        dt = str(args.get("date_to"))
        if len(dt) == 10:
            dt += "T23:59:59Z"
        where.append("ti.created_at <= %s::timestamptz")
        params.append(dt)
    if args.get("server_id"):
        where.append("ti.server_id = %s")
        params.append(int(args.get("server_id")))
    if args.get("vmta"):
        where.append("ti.vmta_name ILIKE %s")
        params.append(f"%{args.get('vmta').strip()}%")
    if args.get("ip"):
        where.append("ti.sending_ip ILIKE %s")
        params.append(f"%{args.get('ip').strip()}%")
    if args.get("provider"):
        where.append("LOWER(ti.destination_provider) = LOWER(%s)")
        params.append(args.get("provider").strip())
    if args.get("status"):
        where.append("ti.status = %s")
        params.append(args.get("status").strip())
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    return clause, params



_PULSE_ROUTE_CACHE: dict = {}
_PULSE_ROUTE_CACHE_LOCK = threading.Lock()


def _pulse_cache_get(key, ttl: float):
    now = time.time()
    with _PULSE_ROUTE_CACHE_LOCK:
        entry = _PULSE_ROUTE_CACHE.get(key)
        if entry and (now - entry[0]) < ttl:
            return entry[1]
    return None


def _pulse_cache_set(key, val):
    with _PULSE_ROUTE_CACHE_LOCK:
        if len(_PULSE_ROUTE_CACHE) > 64:
            _PULSE_ROUTE_CACHE.clear()
        _PULSE_ROUTE_CACHE[key] = (time.time(), val)


def _cached_jsonify(cache_key, payload: dict):
    _pulse_cache_set(cache_key, payload)
    return jsonify(payload)

@api_bp.get("/dashboard")
@login_required
def dashboard_stats():
    _force_d = _is_truthy_arg(request.args.get("refresh"))
    _dkey = ("dash", tuple(sorted((k, v) for k, v in request.args.items() if k != "refresh")))
    if not _force_d:
        _dc = _pulse_cache_get(_dkey, 15.0)
        if _dc is not None:
            return jsonify(_dc)
    infra = get_infrastructure_summary()
    clause, params = _build_item_filters(request.args)

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # KPIs
            cur.execute(
                f"""
                SELECT
                    COUNT(*) AS total_tests,
                    COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS successful_deliveries,
                    COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox_deliveries,
                    COUNT(*) FILTER (WHERE status = 'delivered_spam') AS spam_placements,
                    COUNT(*) FILTER (WHERE status = 'delivered_unknown') AS unknown_placements,
                    COUNT(*) FILTER (WHERE status = 'smtp_accepted') AS smtp_accepted,
                    COUNT(*) FILTER (WHERE status = 'bounced') AS bounces,
                    COUNT(*) FILTER (WHERE status = 'smtp_rejected') AS smtp_rejections,
                    COUNT(*) FILTER (WHERE status = 'connection_failed') AS connection_failures,
                    COUNT(*) FILTER (WHERE status = 'auth_failed') AS auth_failures,
                    COUNT(*) FILTER (WHERE status = 'timeout') AS timeouts,
                    COUNT(*) FILTER (WHERE status = 'dns_failure') AS dns_failures,
                    COUNT(*) FILTER (WHERE status = 'unknown_error') AS unknown_errors,
                    COUNT(*) FILTER (WHERE status IN ('queued','running','deferred')) AS pending_tests
                FROM test_items ti
                {clause}
                """,
                params,
            )
            kpi = row_to_dict(cur.fetchone())
            total = int(kpi.get("total_tests") or 0)
            succ = int(kpi.get("successful_deliveries") or 0)
            kpi["success_rate"] = round((succ / total) * 100.0, 2) if total else 0.0
            kpi["inbox_rate"] = round((int(kpi.get("inbox_deliveries") or 0) / total) * 100.0, 2) if total else 0.0
            kpi["bounce_rate"] = round((int(kpi.get("bounces") or 0) / total) * 100.0, 2) if total else 0.0

            # Chart 1 & 4: Delivery success & Bounce rate by server
            cur.execute(
                f"""
                SELECT server_id, server_name,
                       COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS delivered,
                       COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                       COUNT(*) FILTER (WHERE status = 'delivered_spam') AS spam,
                       COUNT(*) FILTER (WHERE status = 'smtp_accepted') AS smtp_accepted,
                       COUNT(*) FILTER (WHERE status = 'bounced') AS bounced,
                       COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS errors
                FROM test_items ti
                {clause}
                GROUP BY server_id, server_name
                ORDER BY total DESC
                LIMIT 20
                """,
                params,
            )
            by_server = rows_to_list(cur.fetchall())

            # Chart 2: Delivery success by VMTA (top 15)
            cur.execute(
                f"""
                SELECT vmta_name, server_name, vmta_type,
                       COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS delivered,
                       COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                       COUNT(*) FILTER (WHERE status = 'bounced') AS bounced,
                       COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS errors
                FROM test_items ti
                {clause}
                GROUP BY vmta_name, server_name, vmta_type
                ORDER BY total DESC
                LIMIT 15
                """,
                params,
            )
            by_vmta = rows_to_list(cur.fetchall())

            # Chart 3: Delivery success by IP (top 15)
            cur.execute(
                f"""
                SELECT sending_ip, server_name,
                       COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS delivered,
                       COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                       COUNT(*) FILTER (WHERE status = 'bounced') AS bounced,
                       COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS errors
                FROM test_items ti
                {clause}
                GROUP BY sending_ip, server_name
                ORDER BY total DESC
                LIMIT 15
                """,
                params,
            )
            by_ip = rows_to_list(cur.fetchall())

            # Chart 5: Error & status distribution
            cur.execute(
                f"""
                SELECT status, COUNT(*) AS count
                FROM test_items ti
                {clause}
                GROUP BY status
                ORDER BY count DESC
                """,
                params,
            )
            status_dist = rows_to_list(cur.fetchall())

            # Chart 6 & 7: Performance over time (daily buckets)
            cur.execute(
                f"""
                SELECT DATE_TRUNC('day', created_at)::date AS day,
                       COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                       COUNT(*) FILTER (WHERE status = 'delivered_spam') AS spam,
                       COUNT(*) FILTER (WHERE status = 'smtp_accepted') AS smtp_accepted,
                       COUNT(*) FILTER (WHERE status = 'bounced') AS bounced,
                       COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS errors
                FROM test_items ti
                {clause}
                GROUP BY 1
                ORDER BY 1 ASC
                LIMIT 60
                """,
                params,
            )
            over_time = rows_to_list(cur.fetchall())

            # Recent runs (slim summary columns — omit heavy config HTML bodies)
            cur.execute(
                f"SELECT {_SLIM_TEST_RUN_COLS} FROM test_runs ORDER BY id DESC LIMIT 8"
            )
            recent_runs = rows_to_list(cur.fetchall())

            # Mailbox count & active schedules
            cur.execute("SELECT COUNT(*) FROM test_mailboxes WHERE active = TRUE")
            active_mailboxes = int(cur.fetchone()["count"])
            cur.execute("SELECT COUNT(*) FROM test_schedules WHERE enabled = TRUE")
            active_schedules = int(cur.fetchone()["count"])

    return _cached_jsonify(_dkey, {
        "ok": True,
        "infrastructure": infra,
        "kpi": kpi,
        "active_mailboxes": active_mailboxes,
        "active_schedules": active_schedules,
        "charts": {
            "by_server": by_server,
            "by_vmta": by_vmta,
            "by_ip": by_ip,
            "status_distribution": status_dist,
            "over_time": over_time,
        },
        "recent_runs": recent_runs,
    })


# ---------------------------------------------------------------------------
# Infrastructure Discovery & Server/VMTA/IP Performance
# ---------------------------------------------------------------------------

def _get_servers_with_perf(force_refresh: bool = False) -> list[dict[str, Any]]:
    servers = list_servers(include_secrets=False, force_refresh=force_refresh)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT server_id,
                       COUNT(*) AS total_tests,
                       COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS delivered,
                       COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                       COUNT(*) FILTER (WHERE status = 'delivered_spam') AS spam,
                       COUNT(*) FILTER (WHERE status = 'smtp_accepted') AS smtp_accepted,
                       COUNT(*) FILTER (WHERE status = 'bounced') AS bounces,
                       COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS smtp_errors,
                       MAX(created_at) AS last_test_at
                FROM test_items
                GROUP BY server_id
                """
            )
            perf_map = {int(r["server_id"]): row_to_dict(r) for r in (cur.fetchall() or [])}

    for s in servers:
        p = perf_map.get(int(s["id"]), {})
        tot = int(p.get("total_tests") or 0)
        dlv = int(p.get("delivered") or 0)
        s["perf"] = {
            "total_tests": tot,
            "delivered": dlv,
            "inbox": int(p.get("inbox") or 0),
            "spam": int(p.get("spam") or 0),
            "smtp_accepted": int(p.get("smtp_accepted") or 0),
            "bounces": int(p.get("bounces") or 0),
            "smtp_errors": int(p.get("smtp_errors") or 0),
            "success_pct": round((dlv / tot) * 100.0, 2) if tot else None,
            "last_test_at": p.get("last_test_at"),
        }
    return servers


@api_bp.get("/infrastructure/servers")
@login_required
def infra_servers():
    force = _is_truthy_arg(request.args.get("refresh"))
    return jsonify({"ok": True, "servers": _get_servers_with_perf(force_refresh=force)})


@api_bp.get("/infrastructure/servers/<int:server_id>/probe")
@login_required
def infra_server_probe(server_id: int):
    srv = get_server(server_id, include_secrets=True)
    if not srv:
        return jsonify({"ok": False, "error": "Server not found"}), 404
    res = check_pmta_health(srv)
    return jsonify({"ok": True, "server_id": server_id, "server_name": srv["name"], "probe": res})


@api_bp.get("/infrastructure/servers/<int:server_id>/vmtas")
@login_required
def infra_server_vmtas(server_id: int):
    vtype = request.args.get("vmta_type") or "all"
    search = request.args.get("search") or ""
    limit = min(int(request.args.get("limit") or 500), 10000)
    vmtas = list_vmtas(server_id=server_id, vmta_type=vtype, search=search, limit=limit)

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT DISTINCT ON (vmta_name)
                       vmta_name, status AS last_status, smtp_code AS last_smtp_code,
                       COALESCE(NULLIF(dsn_raw,''), NULLIF(remote_server_response,''), smtp_response) AS last_response,
                       created_at AS last_test_at
                FROM test_items
                WHERE server_id = %s
                ORDER BY vmta_name, id DESC
                """,
                (server_id,),
            )
            latest_map = {r["vmta_name"]: row_to_dict(r) for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT vmta_name,
                       COUNT(*) AS total_tests,
                       COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS delivered,
                       COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                       COUNT(*) FILTER (WHERE status = 'bounced') AS bounces,
                       COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS smtp_errors
                FROM test_items
                WHERE server_id = %s
                GROUP BY vmta_name
                """,
                (server_id,),
            )
            agg_map = {r["vmta_name"]: row_to_dict(r) for r in (cur.fetchall() or [])}

    for v in vmtas:
        vn = v["vmta_name"]
        ag = agg_map.get(vn, {})
        lt = latest_map.get(vn, {})
        tot = int(ag.get("total_tests") or 0)
        dlv = int(ag.get("delivered") or 0)
        v["perf"] = {
            "total_tests": tot,
            "delivered": dlv,
            "inbox": int(ag.get("inbox") or 0),
            "bounces": int(ag.get("bounces") or 0),
            "smtp_errors": int(ag.get("smtp_errors") or 0),
            "success_pct": round((dlv / tot) * 100.0, 2) if tot else None,
            "last_status": lt.get("last_status") or "untested",
            "last_smtp_code": lt.get("last_smtp_code") or "",
            "last_response": (lt.get("last_response") or "")[:240],
            "last_test_at": lt.get("last_test_at"),
        }

    return jsonify({"ok": True, "vmtas": vmtas, "total": len(vmtas)})


@api_bp.get("/infrastructure/vmtas")
@login_required
def infra_all_vmtas():
    sid = request.args.get("server_id")
    server_id_int = int(sid) if sid and sid.isdigit() else None
    vtype = request.args.get("vmta_type") or "all"
    search = request.args.get("search") or ""
    limit = min(int(request.args.get("limit") or 2500), 10000)
    rows = list_vmtas(
        server_id=server_id_int,
        vmta_type=vtype,
        search=search,
        limit=limit,
    )
    vt_l = vtype.lower()
    paused_routes = (
        count_paused_office_routes(server_id=server_id_int)
        if any(k in vt_l for k in ("route", "all", "pmta"))
        else {"count": 0, "accounts": []}
    )
    return jsonify({"ok": True, "vmtas": rows, "paused_routes": paused_routes})


@api_bp.get("/infrastructure/routes")
@login_required
def infra_routes():
    sid = request.args.get("server_id")
    routes = list_routes(server_id=int(sid) if sid and sid.isdigit() else None)
    return jsonify({"ok": True, "routes": routes})


@api_bp.get("/infrastructure/ip-performance")
@login_required
def infra_ip_performance():
    clause, params = _build_item_filters(request.args)
    sort = request.args.get("sort") or "total_tests"
    order_map = {
        "total_tests": "total_tests DESC",
        "success_pct_asc": "success_pct ASC NULLS LAST",
        "success_pct_desc": "success_pct DESC NULLS LAST",
        "bounces": "bounces DESC",
        "errors": "smtp_errors DESC",
        "last_test": "last_test_at DESC",
    }
    order_sql = order_map.get(sort, "total_tests DESC")

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                WITH agg AS (
                    SELECT sending_ip, server_id, server_name, vmta_name, vmta_type, route_type,
                           COUNT(*) AS total_tests,
                           COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown')) AS delivered,
                           COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox,
                           COUNT(*) FILTER (WHERE status = 'delivered_spam') AS spam,
                           COUNT(*) FILTER (WHERE status = 'smtp_accepted') AS smtp_accepted,
                           COUNT(*) FILTER (WHERE status = 'bounced') AS bounces,
                           COUNT(*) FILTER (WHERE status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')) AS smtp_errors,
                           ROUND(
                               (COUNT(*) FILTER (WHERE status IN ('delivered_inbox','delivered_spam','delivered_unknown'))::numeric
                                / NULLIF(COUNT(*), 0)) * 100.0, 2
                           ) AS success_pct,
                           MAX(created_at) AS last_test_at,
                           MAX(id) AS last_item_id
                    FROM test_items ti
                    {clause}
                    GROUP BY sending_ip, server_id, server_name, vmta_name, vmta_type, route_type
                )
                SELECT a.*,
                       li.status AS latest_status,
                       li.smtp_code AS latest_smtp_code,
                       COALESCE(NULLIF(li.dsn_raw,''), NULLIF(li.remote_server_response,''), li.smtp_response) AS latest_response
                FROM agg a
                LEFT JOIN test_items li ON li.id = a.last_item_id
                ORDER BY {order_sql}
                LIMIT 500
                """,
                params,
            )
            rows = rows_to_list(cur.fetchall())
    return jsonify({"ok": True, "rows": rows})


# ---------------------------------------------------------------------------
# Test Runs & Execution Controls
# ---------------------------------------------------------------------------

@api_bp.get("/tests/runs")
@login_required
def list_test_runs():
    limit = min(int(request.args.get("limit") or 50), 200)
    status = request.args.get("status")
    slim = _is_truthy_arg(request.args.get("slim"))
    cols = _SLIM_TEST_RUN_COLS if slim else "*"
    where = "WHERE status = %s" if status else ""
    params = (status, limit) if status else (limit,)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"SELECT {cols} FROM test_runs {where} ORDER BY id DESC LIMIT %s", params)
            runs = rows_to_list(cur.fetchall())
    return jsonify({"ok": True, "runs": runs})


@api_bp.post("/tests/runs")
@login_required
def launch_test_run():
    data = request.get_json(silent=True) or {}
    try:
        run = create_test_run(
            name=sanitize_str(data.get("name"), 255),
            scope_type=sanitize_str(data.get("scope_type") or "full", 40).lower(),
            scope_filter=data.get("scope_filter") or {},
            mailbox_ids=data.get("mailbox_ids"),
            custom_emails=data.get("custom_emails"),
            config=data.get("config") or {},
            created_by=str(session.get("user_email") or "admin"),
        )
        return jsonify({"ok": True, "run": run}), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Failed creating test run")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


def _detect_return_path_placeholder_slot(cfg: dict | None) -> int | None:
    """Detect 1-based [placeholderN] slot referenced inside Return-Path config or header."""
    if not isinstance(cfg, dict):
        return None
    candidates: list[str] = []
    rp_raw = str(cfg.get("return_path") or "").strip()
    if rp_raw:
        candidates.append(rp_raw)
    hdr_raw = str(cfg.get("header_format") or "")
    if hdr_raw:
        for line in hdr_raw.splitlines():
            if line.lower().startswith("return-path:"):
                candidates.append(line)
    for var in (cfg.get("header_variants") or []):
        if isinstance(var, dict):
            vh = str(var.get("header_format") or "")
            for line in vh.splitlines():
                if line.lower().startswith("return-path:"):
                    candidates.append(line)
    for txt in candidates:
        m = re.search(r"\[placeholder_?(\d*)\]", txt, re.I)
        if m:
            num = m.group(1)
            return max(1, int(num)) if num and num.isdigit() else 1
    return None


@api_bp.get("/tests/runs/<int:run_id>")
@login_required
def get_test_run(run_id: int):
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_runs WHERE id = %s", (run_id,))
            run = row_to_dict(cur.fetchone())
            if not run:
                return jsonify({"ok": False, "error": "Test run not found"}), 404
            cur.execute(
                "SELECT * FROM test_items WHERE run_id = %s ORDER BY id ASC LIMIT 2000",
                (run_id,),
            )
            items = rows_to_list(cur.fetchall())

            # Enrich items with per-item placeholder values & Return-Path placeholder value
            run_cfg = run.get("config") if isinstance(run.get("config"), dict) else {}
            item_ph_map = run_cfg.get("_item_placeholders") if isinstance(run_cfg.get("_item_placeholders"), dict) else {}
            rp_slot = _detect_return_path_placeholder_slot(run_cfg)
            if item_ph_map:
                for it in items:
                    pvals = item_ph_map.get(str(it.get("test_uid") or ""))
                    if isinstance(pvals, dict) and pvals:
                        it["placeholder_values"] = pvals
                        if rp_slot:
                            rp_v = str(pvals.get(str(rp_slot)) or "").strip()
                            if rp_v:
                                it["return_path_slot"] = rp_slot
                                it["return_path_value"] = rp_v

            # Enrich Office items with office_account_id & office_account_name for multi-account UI
            sf = run.get("scope_filter") if isinstance(run.get("scope_filter"), dict) else {}
            u2a = sf.get("user_to_account") if isinstance(sf.get("user_to_account"), dict) else {}
            d2a = sf.get("domain_to_account") if isinstance(sf.get("domain_to_account"), dict) else {}
            anames = sf.get("account_names") if isinstance(sf.get("account_names"), dict) else {}
            need_upns: set[str] = set()
            for it in items:
                upn_l = str(it.get("smtp_user") or "").strip().lower()
                dom_l = str(it.get("sending_domain") or "").strip().lower()
                hit = u2a.get(upn_l) or d2a.get(dom_l)
                if isinstance(hit, dict) and hit.get("name"):
                    it["office_account_id"] = int(hit.get("id") or 0) or None
                    it["office_account_name"] = str(hit.get("name") or "")
                elif upn_l and str(run.get("scope_type") or "") in ("office", "office_graph"):
                    need_upns.add(upn_l)
            if need_upns:
                cur.execute(
                    """
                    SELECT LOWER(user_principal_name) AS upn, account_id, account_name
                    FROM office_test_users
                    WHERE LOWER(user_principal_name) = ANY(%s)
                    """,
                    (list(need_upns),),
                )
                db_u2a = {str(r["upn"]): (int(r["account_id"] or 0), str(r["account_name"] or "")) for r in (cur.fetchall() or [])}
                single_oaid = int(run.get("office_account_id") or sf.get("office_account_id") or 0)
                single_name = str(anames.get(str(single_oaid)) or "")
                if single_oaid and not single_name:
                    try:
                        ac_map = {int(a["id"]): str(a.get("name") or "") for a in list_office_accounts(include_secrets=False)}
                        single_name = ac_map.get(single_oaid, "")
                    except Exception:
                        pass
                for it in items:
                    if it.get("office_account_name"):
                        continue
                    upn_l = str(it.get("smtp_user") or "").strip().lower()
                    if upn_l in db_u2a:
                        it["office_account_id"], it["office_account_name"] = db_u2a[upn_l]
                    elif single_oaid and single_name:
                        it["office_account_id"] = single_oaid
                        it["office_account_name"] = single_name
    include_raw = _is_truthy_arg(request.args.get("include_raw"))
    if not include_raw:
        for it in items:
            _slim_test_item_for_list(it, include_raw=False)
    return jsonify({"ok": True, "run": run, "items": items})


@api_bp.post("/tests/runs/<int:run_id>/pause")
@login_required
def pause_test_run(run_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE test_runs SET status = 'paused' WHERE id = %s AND status IN ('queued','running')",
                (run_id,),
            )
    return jsonify({"ok": True, "run": refresh_run_counters(run_id)})


@api_bp.post("/tests/runs/<int:run_id>/resume")
@login_required
def resume_test_run(run_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE test_runs SET status = 'queued' WHERE id = %s AND status = 'paused'",
                (run_id,),
            )
    return jsonify({"ok": True, "run": refresh_run_counters(run_id)})


@api_bp.post("/tests/runs/<int:run_id>/cancel")
@login_required
def cancel_test_run(run_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE test_runs SET status = 'cancelled', finished_at = NOW() WHERE id = %s AND status IN ('queued','running','paused')",
                (run_id,),
            )
            cur.execute(
                "UPDATE test_items SET status = 'cancelled', completed_at = NOW() WHERE run_id = %s AND status IN ('queued','running')",
                (run_id,),
            )
    return jsonify({"ok": True, "run": refresh_run_counters(run_id)})


@api_bp.post("/tests/runs/<int:run_id>/verify")
@login_required
def reverify_test_run(run_id: int):
    """Trigger immediate re-poll of PMTA accounting CSVs and IMAP mailboxes for this run."""
    acct_hits = poll_accounting_for_run(run_id, wait_sec=3)
    mb_hits = verify_mailboxes_for_run(run_id, poll_sec=12)
    run = refresh_run_counters(run_id)
    return jsonify({"ok": True, "accounting_updates": acct_hits, "mailbox_verified": mb_hits, "run": run})


@api_bp.post("/tests/runs/<int:run_id>/delete-mailbox-emails")
@login_required
def delete_run_mailbox_emails(run_id: int):
    """Delete test emails for this run (or all PMTA Pulse runs) from Inbox, Junk/Spam, and Trash via IMAP."""
    from concurrent.futures import ThreadPoolExecutor, as_completed
    from app.mailbox_verifier import delete_mailbox_test_emails

    data = request.get_json(silent=True) or {}
    scope = str(data.get("scope") or "run").strip().lower()
    if scope not in ("run", "all_runs"):
        scope = "run"
    raw_folders = data.get("folders")
    if isinstance(raw_folders, list) and raw_folders:
        folders_scope = [str(x).strip().lower() for x in raw_folders if str(x).strip().lower() in ("inbox", "junk", "trash")]
    else:
        folders_scope = ["inbox", "junk", "trash"]
    if not folders_scope:
        return jsonify({"ok": False, "error": "Select at least one folder (Inbox, Junk/Spam, or Trash)."}), 400

    req_mb_ids = {int(x) for x in (data.get("mailbox_ids") or []) if str(x).isdigit()}

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT id, run_uid, name FROM test_runs WHERE id = %s", (run_id,))
            run_row = row_to_dict(cur.fetchone())
            if not run_row:
                return jsonify({"ok": False, "error": "Test run not found."}), 404

            cur.execute(
                """
                SELECT id, test_uid, destination_mailbox_id, destination_email,
                       message_id, sent_subject, smtp_user, sending_domain,
                       mailbox_evidence, started_at, created_at
                FROM test_items
                WHERE run_id = %s
                """,
                (run_id,),
            )
            run_items = rows_to_list(cur.fetchall())

            mb_ids = {int(it["destination_mailbox_id"]) for it in run_items if it.get("destination_mailbox_id")}
            dest_emails = {str(it.get("destination_email") or "").strip().lower() for it in run_items if it.get("destination_email")}
            if not mb_ids and not dest_emails:
                return jsonify({"ok": False, "error": "This test run has no test mailbox items to delete."}), 400

            cur.execute(
                """
                SELECT * FROM test_mailboxes
                WHERE active = TRUE
                  AND (id = ANY(%s) OR LOWER(email) = ANY(%s))
                ORDER BY id ASC
                """,
                (list(mb_ids) or [-1], list(dest_emails) or [""]),
            )
            mailboxes = rows_to_list(cur.fetchall())
            if req_mb_ids:
                mailboxes = [m for m in mailboxes if int(m["id"]) in req_mb_ids]

            if not mailboxes:
                return jsonify({
                    "ok": False,
                    "error": "No active IMAP test mailboxes found for this run (custom non-IMAP addresses cannot be deleted remotely).",
                }), 400

            # Build targets grouped per mailbox
            all_targets_by_mb: dict[int, list[dict[str, Any]]] = {int(m["id"]): [] for m in mailboxes}
            email_to_mb_id = {str(m.get("email") or "").strip().lower(): int(m["id"]) for m in mailboxes}

            if scope == "all_runs":
                target_mb_ids = list(all_targets_by_mb.keys())
                target_emails = list(email_to_mb_id.keys())
                cur.execute(
                    """
                    SELECT id, test_uid, destination_mailbox_id, destination_email,
                           message_id, sent_subject, smtp_user, sending_domain,
                           mailbox_evidence, started_at, created_at
                    FROM test_items
                    WHERE (destination_mailbox_id = ANY(%s) OR LOWER(destination_email) = ANY(%s))
                      AND created_at >= NOW() - INTERVAL '30 days'
                    ORDER BY id DESC
                    LIMIT 2500
                    """,
                    (target_mb_ids, target_emails),
                )
                source_items = rows_to_list(cur.fetchall())
            else:
                source_items = run_items

            for it in source_items:
                mid = int(it["destination_mailbox_id"]) if it.get("destination_mailbox_id") else email_to_mb_id.get(str(it.get("destination_email") or "").strip().lower())
                if mid and mid in all_targets_by_mb:
                    all_targets_by_mb[mid].append(it)

    results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=min(4, max(1, len(mailboxes)))) as pool:
        futs = {
            pool.submit(
                delete_mailbox_test_emails,
                mb,
                all_targets_by_mb.get(int(mb["id"]), []),
                folders_scope=folders_scope,
                include_all_pmta_markers=(scope == "all_runs"),
            ): mb
            for mb in mailboxes
        }
        for fut in as_completed(futs):
            try:
                results.append(fut.result())
            except Exception as exc:
                mb = futs[fut]
                results.append({
                    "ok": False,
                    "mailbox_id": int(mb["id"]),
                    "email": mb.get("email"),
                    "label": mb.get("label") or mb.get("email"),
                    "deleted_total": 0,
                    "by_category": {"inbox": 0, "junk": 0, "trash": 0},
                    "folder_details": [],
                    "error": str(exc)[:260],
                })

    results.sort(key=lambda r: int(r.get("mailbox_id") or 0))
    deleted_total = sum(int(r.get("deleted_total") or 0) for r in results)
    by_cat_total = {
        "inbox": sum(int((r.get("by_category") or {}).get("inbox") or 0) for r in results),
        "junk": sum(int((r.get("by_category") or {}).get("junk") or 0) for r in results),
        "trash": sum(int((r.get("by_category") or {}).get("trash") or 0) for r in results),
    }
    any_ok = any(r.get("ok") for r in results)
    return jsonify({
        "ok": any_ok,
        "run_id": run_id,
        "run_uid": run_row.get("run_uid") or "",
        "scope": scope,
        "folders": folders_scope,
        "deleted_total": deleted_total,
        "by_category": by_cat_total,
        "mailboxes": results,
    })


@api_bp.delete("/tests/runs/<int:run_id>")
@login_required
def delete_test_run(run_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM test_runs WHERE id = %s", (run_id,))
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Test History & Detailed Item Logs
# ---------------------------------------------------------------------------

@api_bp.get("/tests/items")
@login_required
def search_test_items():
    clause, params = _build_item_filters(request.args)
    q = sanitize_str(request.args.get("q"), 200)
    run_id = request.args.get("run_id")

    extra = []
    if run_id and run_id.isdigit():
        extra.append("ti.run_id = %s")
        params.append(int(run_id))
    if q:
        like = f"%{q}%"
        extra.append(
            "(ti.test_uid ILIKE %s OR ti.sending_ip ILIKE %s OR ti.server_name ILIKE %s "
            "OR ti.vmta_name ILIKE %s OR ti.message_id ILIKE %s OR ti.smtp_code ILIKE %s "
            "OR ti.enhanced_status_code ILIKE %s OR ti.dsn_raw ILIKE %s OR ti.destination_email ILIKE %s "
            "OR ti.smtp_user ILIKE %s)"
        )
        params.extend([like] * 10)

    if extra:
        clause = (clause + " AND " if clause else "WHERE ") + " AND ".join(extra)

    page = max(1, int(request.args.get("page") or 1))
    per_page = max(10, min(int(request.args.get("per_page") or 50), 200))
    offset = (page - 1) * per_page

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"SELECT COUNT(*) AS cnt FROM test_items ti {clause}", params)
            total = int(cur.fetchone()["cnt"])
            cur.execute(
                f"""
                SELECT ti.*, tr.run_uid, tr.name AS run_name, tr.scope_type
                FROM test_items ti
                JOIN test_runs tr ON tr.id = ti.run_id
                {clause}
                ORDER BY ti.id DESC
                LIMIT %s OFFSET %s
                """,
                params + [per_page, offset],
            )
            items = rows_to_list(cur.fetchall())

    include_raw = _is_truthy_arg(request.args.get("include_raw"))
    if not include_raw:
        for it in items:
            _slim_test_item_for_list(it, include_raw=False)

    return jsonify({"ok": True, "items": items, "total": total, "page": page, "per_page": per_page})


@api_bp.get("/tests/items/<int:item_id>")
@login_required
def get_test_item_detail(item_id: int):
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT ti.*, tr.run_uid, tr.name AS run_name, tr.scope_type
                FROM test_items ti
                JOIN test_runs tr ON tr.id = ti.run_id
                WHERE ti.id = %s
                """,
                (item_id,),
            )
            item = row_to_dict(cur.fetchone())
    if not item:
        return jsonify({"ok": False, "error": "Test item not found"}), 404
    return jsonify({"ok": True, "item": item})


# ---------------------------------------------------------------------------
# Header Templates
# ---------------------------------------------------------------------------

@api_bp.get("/templates")
@login_required
def list_templates():
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM header_templates ORDER BY is_default DESC, id ASC")
            own = rows_to_list(cur.fetchall())
    source_headers = list_predefined_headers()
    return jsonify({"ok": True, "templates": own, "source_headers": source_headers})


@api_bp.post("/templates")
@login_required
def create_template():
    data = request.get_json(silent=True) or {}
    name = sanitize_str(data.get("name"), 200)
    if not name:
        return jsonify({"ok": False, "error": "Template name is required"}), 400
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO header_templates (
                    name, from_name, from_email, reply_email, bounce_email, return_path,
                    x_mailer, header_format, subject_template, body_mode, body_text, body_html
                ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (name) DO UPDATE SET
                    from_name = EXCLUDED.from_name,
                    from_email = EXCLUDED.from_email,
                    reply_email = EXCLUDED.reply_email,
                    bounce_email = EXCLUDED.bounce_email,
                    return_path = EXCLUDED.return_path,
                    x_mailer = EXCLUDED.x_mailer,
                    header_format = EXCLUDED.header_format,
                    subject_template = EXCLUDED.subject_template,
                    body_mode = EXCLUDED.body_mode,
                    body_text = EXCLUDED.body_text,
                    body_html = EXCLUDED.body_html
                RETURNING *
                """,
                (
                    name,
                    sanitize_str(data.get("from_name"), 200),
                    sanitize_str(data.get("from_email"), 200),
                    sanitize_str(data.get("reply_email"), 200),
                    sanitize_str(data.get("bounce_email"), 200),
                    sanitize_str(data.get("return_path"), 255),
                    sanitize_str(data.get("x_mailer"), 200),
                    str(data.get("header_format") or "")[:4000],
                    sanitize_str(data.get("subject_template"), 500),
                    sanitize_str(data.get("body_mode") or "multipart", 30),
                    str(data.get("body_text") or "")[:8000],
                    str(data.get("body_html") or "")[:16000],
                ),
            )
            tpl = row_to_dict(cur.fetchone())
    return jsonify({"ok": True, "template": tpl}), 201


@api_bp.delete("/templates/<int:tpl_id>")
@login_required
def delete_template(tpl_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM header_templates WHERE id = %s AND is_default = FALSE", (tpl_id,))
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Test Mailbox Management
# ---------------------------------------------------------------------------

def _public_mailbox(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    out["has_password"] = bool(out.pop("imap_password_enc", ""))
    return out


def _email_domain(email_addr: str) -> str:
    s = str(email_addr or "").strip().lower()
    if "@" not in s:
        return ""
    return s.split("@", 1)[1].strip().rstrip(".")


def _remember_domain_imap(
    cur,
    *,
    email_addr: str,
    provider: str,
    protocol: str,
    imap_host: str,
    imap_port: int,
    imap_ssl: bool,
    inbox_folder: str,
    spam_folder: str,
) -> None:
    dom = _email_domain(email_addr)
    host = str(imap_host or "").strip()
    if not dom or not host or str(protocol or "imap").lower() == "none":
        return
    cur.execute(
        """
        INSERT INTO imap_domain_presets (
            domain, provider, protocol, imap_host, imap_port, imap_ssl, inbox_folder, spam_folder, updated_at
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
        ON CONFLICT (domain) DO UPDATE SET
            provider = EXCLUDED.provider,
            protocol = EXCLUDED.protocol,
            imap_host = EXCLUDED.imap_host,
            imap_port = EXCLUDED.imap_port,
            imap_ssl = EXCLUDED.imap_ssl,
            inbox_folder = EXCLUDED.inbox_folder,
            spam_folder = EXCLUDED.spam_folder,
            updated_at = NOW()
        """,
        (
            dom[:255],
            sanitize_str(provider or "custom", 80).lower() or "custom",
            sanitize_str(protocol or "imap", 30).lower() or "imap",
            host[:255],
            int(imap_port or (995 if str(protocol or "").lower() == "pop3" else 993)),
            bool(imap_ssl),
            sanitize_str(inbox_folder or "INBOX", 120) or "INBOX",
            sanitize_str(spam_folder or "Spam", 120) or "Spam",
        ),
    )


def _list_domain_presets() -> dict[str, dict[str, Any]]:
    presets: dict[str, dict[str, Any]] = {}
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM imap_domain_presets ORDER BY domain ASC")
            for row in rows_to_list(cur.fetchall()):
                dom = str(row.get("domain") or "").strip().lower()
                if dom and row.get("imap_host"):
                    presets[dom] = {
                        "domain": dom,
                        "provider": row.get("provider") or "custom",
                        "protocol": (row.get("protocol") or "imap").lower(),
                        "imap_host": row.get("imap_host") or "",
                        "imap_port": int(row.get("imap_port") or 993),
                        "imap_ssl": bool(row.get("imap_ssl", True)),
                        "inbox_folder": row.get("inbox_folder") or "INBOX",
                        "spam_folder": row.get("spam_folder") or "Spam",
                        "updated_at": row.get("updated_at"),
                    }
            # Also include any existing test_mailboxes whose domain wasn't yet stored
            cur.execute(
                """
                SELECT email, provider, protocol, imap_host, imap_port, imap_ssl, inbox_folder, spam_folder
                FROM test_mailboxes
                WHERE COALESCE(imap_host, '') <> '' AND LOWER(COALESCE(protocol, 'imap')) <> 'none'
                ORDER BY updated_at DESC, id DESC
                """
            )
            for row in rows_to_list(cur.fetchall()):
                dom = _email_domain(row.get("email") or "")
                if dom and dom not in presets:
                    presets[dom] = {
                        "domain": dom,
                        "provider": row.get("provider") or "custom",
                        "protocol": (row.get("protocol") or "imap").lower(),
                        "imap_host": row.get("imap_host") or "",
                        "imap_port": int(row.get("imap_port") or 993),
                        "imap_ssl": bool(row.get("imap_ssl", True)),
                        "inbox_folder": row.get("inbox_folder") or "INBOX",
                        "spam_folder": row.get("spam_folder") or "Spam",
                    }
    return presets


@api_bp.get("/mailboxes/provider-defaults")
@login_required
def mailbox_provider_defaults():
    return jsonify({
        "ok": True,
        "defaults": PROVIDER_IMAP_DEFAULTS,
        "domain_presets": _list_domain_presets(),
    })


@api_bp.delete("/mailboxes/domain-presets/<path:domain>")
@login_required
def delete_mailbox_domain_preset(domain: str):
    dom = str(domain or "").strip().lower().rstrip(".")
    if not dom:
        return jsonify({"ok": False, "error": "Domain required"}), 400
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM imap_domain_presets WHERE domain = %s", (dom,))
    return jsonify({"ok": True})


@api_bp.get("/mailboxes")
@login_required
def list_mailboxes():
    _sync_pulse_mailboxes_from_source_db(force=False)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_mailboxes ORDER BY id DESC")
            rows = [_public_mailbox(r) for r in rows_to_list(cur.fetchall())]
    try:
        from app.db import get_source_conn
        with get_source_conn() as sconn:
            with sconn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as scur:
                scur.execute(
                    """
                    SELECT LOWER(tm.email) AS em, COALESCE(tm.connection_mode, 'direct') AS connection_mode,
                           p.label AS proxy_label, p.host AS proxy_host, p.port AS proxy_port, p.protocol AS proxy_protocol
                    FROM test_mailboxes tm
                    LEFT JOIN imap_proxies p ON p.id = tm.proxy_id
                    """
                )
                rmap = {str(x["em"]): dict(x) for x in (scur.fetchall() or [])}
        for r in rows:
            info = rmap.get(str(r.get("email") or "").strip().lower())
            if info:
                r["connection_mode"] = info.get("connection_mode") or "direct"
                r["proxy_label"] = info.get("proxy_label") or ""
                r["proxy_host"] = info.get("proxy_host") or ""
                r["proxy_port"] = info.get("proxy_port")
                r["proxy_protocol"] = info.get("proxy_protocol") or ""
    except Exception:
        pass
    return jsonify({"ok": True, "mailboxes": rows})


@api_bp.post("/mailboxes")
@login_required
def create_mailbox():
    data = request.get_json(silent=True) or {}
    email_addr = sanitize_str(data.get("email"), 255).lower()
    if "@" not in email_addr:
        return jsonify({"ok": False, "error": "Valid email address is required"}), 400
    provider = sanitize_str(data.get("provider"), 80).lower() or infer_provider_from_email(email_addr)
    defaults = PROVIDER_IMAP_DEFAULTS.get(provider, PROVIDER_IMAP_DEFAULTS["custom"])
    protocol = sanitize_str(data.get("protocol") or "imap", 30).lower()
    imap_host = sanitize_str(data.get("imap_host") or defaults["imap_host"], 255)
    imap_port = int(data.get("imap_port") or defaults["imap_port"] or 993)
    imap_ssl = bool(data.get("imap_ssl", defaults["imap_ssl"]))
    imap_user = sanitize_str(data.get("imap_username") or email_addr, 255)
    pw_enc = encrypt_app_secret(str(data.get("imap_password") or ""))
    inbox_folder = sanitize_str(data.get("inbox_folder") or defaults["inbox_folder"], 120)
    spam_folder = sanitize_str(data.get("spam_folder") or defaults["spam_folder"], 120)
    assigned = data.get("assigned_test_types") or ["full", "server", "vmta", "ip", "route", "smtp", "office"]

    try:
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    INSERT INTO test_mailboxes (
                        label, email, provider, protocol, imap_host, imap_port, imap_ssl,
                        imap_username, imap_password_enc, inbox_folder, spam_folder,
                        assigned_test_types, active, notes
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    RETURNING *
                    """,
                    (
                        sanitize_str(data.get("label") or email_addr, 200),
                        email_addr,
                        provider,
                        protocol,
                        imap_host,
                        imap_port,
                        imap_ssl,
                        imap_user,
                        pw_enc,
                        inbox_folder,
                        spam_folder,
                        psycopg2.extras.Json(assigned),
                        bool(data.get("active", True)),
                        sanitize_str(data.get("notes"), 1000),
                    ),
                )
                mb = _public_mailbox(row_to_dict(cur.fetchone()))
                _remember_domain_imap(
                    cur,
                    email_addr=email_addr,
                    provider=provider,
                    protocol=protocol,
                    imap_host=imap_host,
                    imap_port=imap_port,
                    imap_ssl=imap_ssl,
                    inbox_folder=inbox_folder,
                    spam_folder=spam_folder,
                )
        return jsonify({"ok": True, "mailbox": mb}), 201
    except psycopg2.errors.UniqueViolation:
        return jsonify({"ok": False, "error": f"Mailbox {email_addr} already exists."}), 409


@api_bp.put("/mailboxes/<int:mb_id>")
@login_required
def update_mailbox(mb_id: int):
    data = request.get_json(silent=True) or {}
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_mailboxes WHERE id = %s", (mb_id,))
            existing = row_to_dict(cur.fetchone())
            if not existing:
                return jsonify({"ok": False, "error": "Mailbox not found"}), 404

            pw_raw = str(data.get("imap_password") or "")
            pw_enc = encrypt_app_secret(pw_raw) if pw_raw else existing["imap_password_enc"]
            cur.execute(
                """
                UPDATE test_mailboxes
                SET label = %s,
                    provider = %s,
                    protocol = %s,
                    imap_host = %s,
                    imap_port = %s,
                    imap_ssl = %s,
                    imap_username = %s,
                    imap_password_enc = %s,
                    inbox_folder = %s,
                    spam_folder = %s,
                    assigned_test_types = %s,
                    active = %s,
                    notes = %s,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (
                    sanitize_str(data.get("label", existing["label"]), 200),
                    sanitize_str(data.get("provider", existing["provider"]), 80).lower(),
                    sanitize_str(data.get("protocol", existing["protocol"]), 30).lower(),
                    sanitize_str(data.get("imap_host", existing["imap_host"]), 255),
                    int(data.get("imap_port", existing["imap_port"]) or 993),
                    bool(data.get("imap_ssl", existing["imap_ssl"])),
                    sanitize_str(data.get("imap_username", existing["imap_username"]), 255),
                    pw_enc,
                    sanitize_str(data.get("inbox_folder", existing["inbox_folder"]), 120),
                    sanitize_str(data.get("spam_folder", existing["spam_folder"]), 120),
                    psycopg2.extras.Json(data.get("assigned_test_types", existing["assigned_test_types"])),
                    bool(data.get("active", existing["active"])),
                    sanitize_str(data.get("notes", existing["notes"]), 1000),
                    mb_id,
                ),
            )
            mb = _public_mailbox(row_to_dict(cur.fetchone()))
            _remember_domain_imap(
                cur,
                email_addr=mb.get("email") or existing.get("email") or "",
                provider=mb.get("provider") or "custom",
                protocol=mb.get("protocol") or "imap",
                imap_host=mb.get("imap_host") or "",
                imap_port=int(mb.get("imap_port") or 993),
                imap_ssl=bool(mb.get("imap_ssl", True)),
                inbox_folder=mb.get("inbox_folder") or "INBOX",
                spam_folder=mb.get("spam_folder") or "Spam",
            )
    return jsonify({"ok": True, "mailbox": mb})


@api_bp.delete("/mailboxes/<int:mb_id>")
@login_required
def delete_mailbox(mb_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM test_mailboxes WHERE id = %s", (mb_id,))
    return jsonify({"ok": True})


@api_bp.post("/mailboxes/<int:mb_id>/test")
@admin_required
def test_mailbox(mb_id: int):
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_mailboxes WHERE id = %s", (mb_id,))
            mb = row_to_dict(cur.fetchone())
    if not mb:
        return jsonify({"ok": False, "error": "Mailbox not found"}), 404

    res = test_mailbox_connectivity(mb)
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE test_mailboxes
                SET last_checked_at = NOW(),
                    last_check_ok = %s,
                    last_check_msg = %s,
                    discovered_folders = %s,
                    spam_folder = CASE WHEN %s <> '' THEN %s ELSE spam_folder END,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (
                    bool(res["ok"]),
                    str(res.get("message") or "")[:500],
                    psycopg2.extras.Json(res.get("folders") or []),
                    str(res.get("detected_spam_folder") or ""),
                    str(res.get("detected_spam_folder") or ""),
                    mb_id,
                ),
            )
            if res.get("ok"):
                _remember_domain_imap(
                    cur,
                    email_addr=mb.get("email") or "",
                    provider=mb.get("provider") or "custom",
                    protocol=mb.get("protocol") or "imap",
                    imap_host=mb.get("imap_host") or "",
                    imap_port=int(mb.get("imap_port") or 993),
                    imap_ssl=bool(mb.get("imap_ssl", True)),
                    inbox_folder=mb.get("inbox_folder") or "INBOX",
                    spam_folder=str(res.get("detected_spam_folder") or mb.get("spam_folder") or "Spam"),
                )
    return jsonify({"ok": True, "result": res})


# ---------------------------------------------------------------------------
# Excel Reports Export
# ---------------------------------------------------------------------------

@api_bp.get("/reports/excel")
@login_required
def export_excel():
    filters = {
        "report_type": request.args.get("report_type") or "all",
        "run_id": request.args.get("run_id"),
        "server_id": request.args.get("server_id"),
        "vmta": request.args.get("vmta"),
        "ip": request.args.get("ip"),
        "provider": request.args.get("provider"),
        "status": request.args.get("status"),
        "date_from": request.args.get("date_from"),
        "date_to": request.args.get("date_to"),
    }
    data_bytes, filename = build_excel_report(filters)
    return send_file(
        io.BytesIO(data_bytes),
        as_attachment=True,
        download_name=filename,
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


# ---------------------------------------------------------------------------
# Schedules & Global Settings
# ---------------------------------------------------------------------------

@api_bp.get("/schedules")
@login_required
def list_schedules():
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_schedules ORDER BY id DESC")
            return jsonify({"ok": True, "schedules": rows_to_list(cur.fetchall())})


@api_bp.post("/schedules")
@login_required
def create_schedule():
    data = request.get_json(silent=True) or {}
    name = sanitize_str(data.get("name"), 255)
    if not name:
        return jsonify({"ok": False, "error": "Schedule name is required"}), 400
    interval_min = max(5, int(data.get("interval_minutes") or 360))
    nxt = datetime.now(timezone.utc) + timedelta(minutes=interval_min)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO test_schedules (
                    name, enabled, scope_type, scope_filter, mailbox_ids,
                    schedule_type, interval_minutes, cron_expr, config, next_run_at
                ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                RETURNING *
                """,
                (
                    name,
                    bool(data.get("enabled", True)),
                    sanitize_str(data.get("scope_type") or "full", 40),
                    psycopg2.extras.Json(data.get("scope_filter") or {}),
                    psycopg2.extras.Json(data.get("mailbox_ids") or []),
                    sanitize_str(data.get("schedule_type") or "interval", 30),
                    interval_min,
                    sanitize_str(data.get("cron_expr"), 120),
                    psycopg2.extras.Json(data.get("config") or {}),
                    nxt,
                ),
            )
            return jsonify({"ok": True, "schedule": row_to_dict(cur.fetchone())}), 201


@api_bp.put("/schedules/<int:sch_id>")
@login_required
def update_schedule(sch_id: int):
    data = request.get_json(silent=True) or {}
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_schedules WHERE id = %s", (sch_id,))
            ex = row_to_dict(cur.fetchone())
            if not ex:
                return jsonify({"ok": False, "error": "Schedule not found"}), 404
            cur.execute(
                """
                UPDATE test_schedules
                SET name = %s, enabled = %s, scope_type = %s, scope_filter = %s,
                    mailbox_ids = %s, schedule_type = %s, interval_minutes = %s,
                    cron_expr = %s, config = %s, updated_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (
                    sanitize_str(data.get("name", ex["name"]), 255),
                    bool(data.get("enabled", ex["enabled"])),
                    sanitize_str(data.get("scope_type", ex["scope_type"]), 40),
                    psycopg2.extras.Json(data.get("scope_filter", ex["scope_filter"])),
                    psycopg2.extras.Json(data.get("mailbox_ids", ex["mailbox_ids"])),
                    sanitize_str(data.get("schedule_type", ex["schedule_type"]), 30),
                    max(5, int(data.get("interval_minutes", ex["interval_minutes"]) or 360)),
                    sanitize_str(data.get("cron_expr", ex["cron_expr"]), 120),
                    psycopg2.extras.Json(data.get("config", ex["config"])),
                    sch_id,
                ),
            )
            return jsonify({"ok": True, "schedule": row_to_dict(cur.fetchone())})


@api_bp.delete("/schedules/<int:sch_id>")
@login_required
def delete_schedule(sch_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM test_schedules WHERE id = %s", (sch_id,))
    return jsonify({"ok": True})


@api_bp.post("/schedules/<int:sch_id>/run-now")
@login_required
def run_schedule_now(sch_id: int):
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_schedules WHERE id = %s", (sch_id,))
            sch = row_to_dict(cur.fetchone())
    if not sch:
        return jsonify({"ok": False, "error": "Schedule not found"}), 404
    try:
        run = create_test_run(
            name=f"[Manual Schedule] {sch['name']}",
            scope_type=sch["scope_type"],
            scope_filter=sch.get("scope_filter") or {},
            mailbox_ids=sch.get("mailbox_ids") or [],
            config=sch.get("config") or {},
            created_by=str(session.get("user_email") or "admin"),
            schedule_id=sch_id,
        )
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE test_schedules SET last_run_at = NOW(), last_run_id = %s WHERE id = %s",
                    (run["id"], sch_id),
                )
        return jsonify({"ok": True, "run": run})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400


@api_bp.get("/settings")
@login_required
def api_get_settings():
    s = dict(get_settings())
    tok = str(s.get("telegram_bot_token") or "").strip()
    s["telegram_token_configured"] = bool(tok)
    s["telegram_bot_token"] = ""
    return jsonify({"ok": True, "settings": s})


@api_bp.put("/settings")
@login_required
def api_put_settings():
    data = dict(request.get_json(silent=True) or {})
    if "telegram_bot_token" in data and not str(data.get("telegram_bot_token") or "").strip():
        data.pop("telegram_bot_token", None)
    if "runner_layout" in data:
        rl = str(data.get("runner_layout") or "").strip().lower()
        data["runner_layout"] = "send_style" if rl == "send_style" else "classic"
    s = dict(update_settings(data))
    tok = str(s.get("telegram_bot_token") or "").strip()
    s["telegram_token_configured"] = bool(tok)
    s["telegram_bot_token"] = ""
    return jsonify({"ok": True, "settings": s})


@api_bp.get("/telegram/settings")
@login_required
def api_telegram_get_settings():
    from app.pulse_telegram import get_telegram_config

    return jsonify({"ok": True, "telegram": get_telegram_config(include_token=False)})


@api_bp.put("/telegram/settings")
@login_required
def api_telegram_put_settings():
    from app.pulse_telegram import save_telegram_config

    data = request.get_json(silent=True) or {}
    return jsonify({"ok": True, "telegram": save_telegram_config(data)})


@api_bp.post("/telegram/detect-chats")
@login_required
def api_telegram_detect_chats():
    from app.pulse_telegram import detect_telegram_chats

    data = request.get_json(silent=True) or {}
    res = detect_telegram_chats(str(data.get("bot_token") or "").strip())
    return jsonify(res), (200 if res.get("ok") else 400)


@api_bp.post("/telegram/test")
@login_required
def api_telegram_test():
    from app.pulse_telegram import send_test_notification

    data = request.get_json(silent=True) or {}
    res = send_test_notification(
        bot_token=str(data.get("bot_token") or "").strip(),
        chat_id=str(data.get("chat_id") or "").strip(),
    )
    return jsonify(res), (200 if res.get("ok") else 400)


# ---------------------------------------------------------------------------
# Office 365 SMTP Testing, Warmup & Health Suite
# ---------------------------------------------------------------------------

def _get_enriched_office_accounts(force_refresh: bool = False) -> list[dict[str, Any]]:
    accounts = list_office_accounts(include_secrets=False, force_refresh=force_refresh)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks")
            bm_map = {int(r["account_id"]): row_to_dict(r) for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT id, account_id, enabled, status, current_day, target_days,
                       start_volume, ramp_mode, ramp_step, ramp_multiplier,
                       max_daily_volume, max_emails_per_user, run_hour_utc,
                       last_run_date, last_status_summary
                FROM office_auto_warmup_configs
                """
            )
            acfg_map = {int(r["account_id"]): row_to_dict(r) for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT DISTINCT ON (account_id) *
                FROM office_health_checks
                ORDER BY account_id, checked_at DESC
                """
            )
            hc_map = {int(r["account_id"]): row_to_dict(r) for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT account_id, COUNT(*) AS created_test_users
                FROM office_test_users
                GROUP BY account_id
                """
            )
            tu_map = {int(r["account_id"]): int(r["created_test_users"]) for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT account_id,
                       COALESCE(SUM(sent_count) FILTER (WHERE run_date = CURRENT_DATE), 0) AS sent_today,
                       COALESCE(SUM(sent_count), 0) AS total_sent
                FROM office_warmup_logs
                GROUP BY account_id
                """
            )
            wsum_map = {int(r["account_id"]): row_to_dict(r) for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT DISTINCT ON (account_id)
                       account_id, warmup_day AS last_day, run_date AS last_date,
                       sent_count AS last_sent, smtp_accepted_count AS last_accepted,
                       bounced_count AS last_bounced, status AS last_status
                FROM office_warmup_logs
                ORDER BY account_id, id DESC
                """
            )
            wlast_map = {int(r["account_id"]): row_to_dict(r) for r in (cur.fetchall() or [])}

    for a in accounts:
        aid = int(a["id"])
        bm = bm_map.get(aid)
        a["warmup_bookmark"] = bm
        lbl = str(a.get("account_label") or "").strip().lower()
        bm_st = str((bm or {}).get("status") or "").strip().lower()
        a["is_warmed_up"] = bool(lbl == "warmed_up" or (not lbl and bm_st == "warmed_up"))
        a["auto_config"] = acfg_map.get(aid)
        a["latest_health"] = hc_map.get(aid)
        a["created_test_users"] = tu_map.get(aid, 0)
        ws = wsum_map.get(aid, {})
        wl = wlast_map.get(aid, {})
        a["warmup_stats"] = {
            "sent_today": int(ws.get("sent_today") or 0),
            "total_sent": int(ws.get("total_sent") or 0),
            "last_day": int(wl.get("last_day") or 0),
            "last_date": wl.get("last_date"),
            "last_sent": int(wl.get("last_sent") or 0),
            "last_accepted": int(wl.get("last_accepted") or 0),
            "last_bounced": int(wl.get("last_bounced") or 0),
            "last_status": wl.get("last_status") or "",
        }
    return accounts


@api_bp.get("/runner/bootstrap")
@login_required
def api_runner_bootstrap():
    """Single-round-trip bootstrap for the PMTA Test Runner page (replaces 10+ startup API calls)."""
    force = _is_truthy_arg(request.args.get("refresh"))
    if force:
        invalidate_discovery_cache()

    _sync_pulse_mailboxes_from_source_db(force=False)

    def _safe(fn, *args, default=None, **kwargs):
        try:
            return fn(*args, **kwargs)
        except Exception:
            return default if default is not None else []

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=7) as _pool:
        f_servers = _pool.submit(_get_servers_with_perf, force_refresh=force)
        f_office = _pool.submit(_get_enriched_office_accounts, force_refresh=force)
        f_headers = _pool.submit(_safe, list_predefined_headers, force_refresh=force, default=[])
        f_nets = _pool.submit(_safe, list_affiliate_networks, force_refresh=force, default=[])
        f_stor = _pool.submit(_safe, list_storage_accounts, force_refresh=force, default=[])
        f_odoms = _pool.submit(_safe, list_all_office_domains, verified_only=True, force_refresh=force, default=[])
        f_ousers = _pool.submit(_safe, list_created_office_test_users, default=[])

        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT * FROM test_mailboxes ORDER BY id ASC")
                mailboxes = [_public_mailbox(r) for r in rows_to_list(cur.fetchall())]

                cur.execute("SELECT * FROM header_templates ORDER BY is_default DESC, id ASC")
                templates = rows_to_list(cur.fetchall())

                cur.execute(f"SELECT {_SLIM_TEST_RUN_COLS} FROM test_runs ORDER BY id DESC LIMIT 20")
                recent_runs = rows_to_list(cur.fetchall())

        servers = f_servers.result()
        office_accounts_list = f_office.result()
        source_headers = f_headers.result()
        networks = f_nets.result()
        storage_accounts = f_stor.result()
        office_domains = f_odoms.result()
        office_users = f_ousers.result()

    settings = dict(get_settings())
    tok = str(settings.get("telegram_bot_token") or "").strip()
    settings["telegram_token_configured"] = bool(tok)
    settings["telegram_bot_token"] = ""

    active_office_accounts = [a for a in office_accounts_list if not bool(a.get("is_paused"))]
    return jsonify({
        "ok": True,
        "servers": servers,
        "mailboxes": mailboxes,
        "templates": templates,
        "source_headers": source_headers,
        "settings": settings,
        "office_accounts": active_office_accounts,
        "recent_runs": recent_runs,
        "networks": networks,
        "storage_accounts": storage_accounts,
        "office_domains": office_domains,
        "office_users": office_users,
    })


@api_bp.get("/office/accounts")
@login_required
def office_accounts():
    force = _is_truthy_arg(request.args.get("refresh"))
    return jsonify({"ok": True, "accounts": _get_enriched_office_accounts(force_refresh=force)})


@api_bp.get("/office/accounts/<int:account_id>/domains")
@login_required
def office_account_domains(account_id: int):
    verified_only = request.args.get("verified_only", "false").lower() in ("1", "true", "yes")
    doms = list_office_domains(account_id, verified_only=verified_only)
    return jsonify({"ok": True, "domains": doms})


@api_bp.get("/office/domains-all")
@login_required
def office_domains_all():
    """Return verified domains across multiple (or all) Office 365 accounts in a single SQL query."""
    raw_ids = str(request.args.get("account_ids") or "").strip()
    verified_only = request.args.get("verified_only", "true").lower() in ("1", "true", "yes")
    force = _is_truthy_arg(request.args.get("refresh"))
    want_ids = [int(x) for x in raw_ids.split(",") if x.strip().isdigit()] if raw_ids else None
    out = list_all_office_domains(account_ids=want_ids, verified_only=verified_only, force_refresh=force)
    return jsonify({"ok": True, "domains": out})


@api_bp.get("/office/accounts/<int:account_id>/skus")
@login_required
def office_account_skus(account_id: int):
    try:
        force = _is_truthy_arg(request.args.get("refresh"))
        return jsonify({"ok": True, "skus": get_office_account_skus(account_id, force_refresh=force)})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


@api_bp.post("/office/accounts/<int:account_id>/provision-and-test")
@login_required
def office_provision_and_test(account_id: int):
    data = request.get_json(silent=True) or {}
    try:
        assert_office_account_not_paused(account_id, "provision users or run tests")
        assert_office_account_warmed_up(account_id, "create Office test users")
        res = provision_and_test_office_account(
            account_id=account_id,
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            users_per_domain=int(data.get("users_per_domain") or 1),
            domains=data.get("domains") or None,
            include_onmicrosoft=bool(data.get("include_onmicrosoft", False)),
            sku_id=sanitize_str(data.get("sku_id"), 120),
            distribute_mode=sanitize_str(data.get("distribute_mode") or "replicate", 30),
            mailbox_ids=data.get("mailbox_ids"),
            custom_emails=data.get("custom_emails"),
            test_config=data.get("test_config") or {},
            created_by=str(session.get("user_email") or "admin"),
            display_name=data.get("display_names") if data.get("display_names") is not None else (data.get("display_name") or ""),
        )
        invalidate_office_account_skus(account_id)
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office provision-and-test error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.post("/office/accounts/<int:account_id>/create-users")
@login_required
def office_create_users_only(account_id: int):
    """Explicitly create new Office 365 user(s) + isolated PowerMTA VMTAs (SMTP or Graph API) without running a test."""
    data = request.get_json(silent=True) or {}
    try:
        assert_office_account_not_paused(account_id, "create Office test users")
        assert_office_account_warmed_up(account_id, "create Office test users")
        res = create_office_test_users_only(
            account_id=account_id,
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            users_per_domain=int(data.get("users_per_domain") or 1),
            domains=data.get("domains") or None,
            include_onmicrosoft=bool(data.get("include_onmicrosoft", False)),
            sku_id=sanitize_str(data.get("sku_id"), 120),
            distribute_mode=sanitize_str(data.get("distribute_mode") or "replicate", 30),
            deploy_vmtas=bool(data.get("deploy_vmtas", True)),
            transport=sanitize_str(data.get("transport") or "smtp", 20).lower(),
            display_name=data.get("display_names") if data.get("display_names") is not None else (data.get("display_name") or ""),
        )
        invalidate_office_account_skus(account_id)
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office create-users error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.post("/office/multi/create-users")
@login_required
def office_multi_create_users():
    """Create Office 365 test users + isolated PMTA VMTAs across multiple Warmed Up accounts at once."""
    data = request.get_json(silent=True) or {}
    try:
        res = create_office_multi_test_users(
            accounts_plan=data.get("accounts") or [],
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            users_per_domain=int(data.get("users_per_domain") or 1),
            distribute_mode=sanitize_str(data.get("distribute_mode") or "replicate", 30),
            deploy_vmtas=bool(data.get("deploy_vmtas", True)),
            transport=sanitize_str(data.get("transport") or "smtp", 20).lower(),
            display_name=data.get("display_names") if data.get("display_names") is not None else (data.get("display_name") or ""),
        )
        invalidate_office_account_skus(None)
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office multi create-users error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.post("/office/accounts/<int:account_id>/test-graph")
@login_required
def office_test_graph_users(account_id: int):
    """Run an Office 365 Graph API (Mail.Send MIME) test routed via selected PowerMTA server(s)."""
    data = request.get_json(silent=True) or {}
    try:
        assert_office_account_not_paused(account_id, "run Graph tests")
        assert_office_account_warmed_up(account_id, "run Office Graph API tests")
        res = test_existing_office_graph_users(
            account_id=account_id,
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            domains=data.get("domains") or None,
            user_ids=[int(x) for x in (data.get("user_ids") or []) if str(x).isdigit()] or None,
            mailbox_ids=data.get("mailbox_ids"),
            custom_emails=data.get("custom_emails"),
            test_config=data.get("test_config") or {},
            created_by=str(session.get("user_email") or "admin"),
        )
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office test-graph error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.post("/office/accounts/<int:account_id>/test-existing")
@login_required
def office_test_existing_users(account_id: int):
    """Run a test using existing Office 365 users/VMTAs without creating new ones."""
    data = request.get_json(silent=True) or {}
    try:
        assert_office_account_not_paused(account_id, "run tests with Office users")
        assert_office_account_warmed_up(account_id, "run Office SMTP tests")
        res = test_existing_office_users(
            account_id=account_id,
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            domains=data.get("domains") or None,
            user_ids=[int(x) for x in (data.get("user_ids") or []) if str(x).isdigit()] or None,
            mailbox_ids=data.get("mailbox_ids"),
            custom_emails=data.get("custom_emails"),
            test_config=data.get("test_config") or {},
            created_by=str(session.get("user_email") or "admin"),
        )
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office test-existing error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.post("/office/multi/test-graph")
@login_required
def office_multi_test_graph_users():
    """Run a unified Office 365 Graph API test across 1 or multiple Office 365 accounts."""
    data = request.get_json(silent=True) or {}
    try:
        account_ids = [int(x) for x in (data.get("account_ids") or []) if str(x).isdigit()]
        res = test_existing_office_multi_graph_users(
            account_ids=account_ids or None,
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            domains=data.get("domains") or None,
            user_ids=[int(x) for x in (data.get("user_ids") or []) if str(x).isdigit()] or None,
            mailbox_ids=data.get("mailbox_ids"),
            custom_emails=data.get("custom_emails"),
            test_config=data.get("test_config") or {},
            created_by=str(session.get("user_email") or "admin"),
        )
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office multi test-graph error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.post("/office/multi/test-existing")
@login_required
def office_multi_test_existing_users():
    """Run a unified Office 365 SMTP test across 1 or multiple Office 365 accounts."""
    data = request.get_json(silent=True) or {}
    try:
        account_ids = [int(x) for x in (data.get("account_ids") or []) if str(x).isdigit()]
        res = test_existing_office_multi_users(
            account_ids=account_ids or None,
            server_ids=[int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()],
            domains=data.get("domains") or None,
            user_ids=[int(x) for x in (data.get("user_ids") or []) if str(x).isdigit()] or None,
            mailbox_ids=data.get("mailbox_ids"),
            custom_emails=data.get("custom_emails"),
            test_config=data.get("test_config") or {},
            created_by=str(session.get("user_email") or "admin"),
        )
        return jsonify(res), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Office multi test-existing error")
        return jsonify({"ok": False, "error": str(exc)[:400]}), 500


@api_bp.get("/tests/items/<int:item_id>/analyze-headers")
@login_required
def api_analyze_item_headers(item_id: int):
    """Deep deliverability analysis of a received email's landed headers (Inbox or Spam)."""
    from app.header_tools import analyze_received_headers

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_items WHERE id = %s", (item_id,))
            item = row_to_dict(cur.fetchone())
    if not item:
        return jsonify({"ok": False, "error": "Test item not found"}), 404
    ev = item.get("mailbox_evidence") or {}
    raw_hdrs = ev.get("raw_headers") or ""
    if not item.get("mailbox_verified") and not raw_hdrs:
        return jsonify({"ok": False, "error": "No mailbox-side received headers captured for this item yet. Click 'Refresh DSN/IMAP' once delivered to an IMAP seed."}), 400
    analysis = analyze_received_headers(raw_hdrs, evidence=ev, item=item)
    return jsonify({"ok": True, "item_id": item_id, "test_uid": item.get("test_uid"), "analysis": analysis})


@api_bp.get("/office/test-users")
@login_required
def office_test_users():
    aid = request.args.get("account_id")
    users = list_created_office_test_users(account_id=int(aid) if aid and aid.isdigit() else None)
    return jsonify({"ok": True, "users": users})


@api_bp.post("/office/cleanup-vmtas")
@login_required
def office_cleanup_vmtas():
    data = request.get_json(silent=True) or {}
    aid = int(data["account_id"]) if str(data.get("account_id") or "").isdigit() else None
    aids = [int(x) for x in (data.get("account_ids") or []) if str(x).isdigit() and int(x) > 0]
    sids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()] or None
    del_users = bool(data.get("delete_users", False))
    try:
        for _check_id in ([aid] if aid else []) + aids:
            assert_office_account_not_paused(
                int(_check_id),
                "clean up or delete users in PMTA Pulse (use Main App -> Office Users List instead)",
            )
        res = cleanup_office_test_vmtas(account_id=aid, account_ids=aids or None, server_ids=sids, delete_users=del_users)
        if del_users:
            invalidate_office_account_skus(aid if (aid and not aids) else None)
        return jsonify(res)
    except ValueError as exc:
        code = 423 if "PAUSED" in str(exc).upper() else 400
        return jsonify({"ok": False, "error": str(exc), "paused": code == 423}), code


@api_bp.get("/office/health")
@login_required
def office_health_history():
    aid = request.args.get("account_id")
    where = "WHERE account_id = %s" if aid and aid.isdigit() else ""
    params = (int(aid),) if aid and aid.isdigit() else ()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"SELECT * FROM office_health_checks {where} ORDER BY checked_at DESC LIMIT 50",
                params,
            )
            return jsonify({"ok": True, "checks": rows_to_list(cur.fetchall())})


@api_bp.post("/office/accounts/<int:account_id>/health-check")
@login_required
def office_run_health_check(account_id: int):
    try:
        assert_office_account_not_paused(account_id, "run a health check")
        res = run_office_health_check(account_id)
        return jsonify({"ok": True, "health": res})
    except ValueError as exc:
        code = 423 if "PAUSED" in str(exc).upper() else 400
        return jsonify({"ok": False, "error": str(exc)[:300], "paused": code == 423}), code
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


@api_bp.post("/office/health-check-all")
@login_required
def office_run_health_check_all():
    accounts = [a for a in list_office_accounts(include_secrets=False) if not bool(a.get("is_paused"))]
    results = []
    for a in accounts:
        try:
            results.append(run_office_health_check(int(a["id"])))
        except Exception as exc:
            results.append({"account_id": a["id"], "account_name": a["name"], "overall_status": "critical", "error": str(exc)[:240]})
    return jsonify({"ok": True, "checks": results})


# Warmup Bookmarks & Lists
@api_bp.get("/office/warmup/bookmarks")
@login_required
def office_warmup_bookmarks():
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT b.*, l.name AS warmup_list_name, l.email_count AS warmup_list_count,
                       (SELECT COUNT(*) FROM office_warmup_logs wl WHERE wl.bookmark_id = b.id) AS total_logged_days,
                       (SELECT COALESCE(SUM(wl.sent_count),0) FROM office_warmup_logs wl WHERE wl.bookmark_id = b.id) AS total_sent,
                       (SELECT COALESCE(SUM(wl.sent_count),0) FROM office_warmup_logs wl WHERE wl.bookmark_id = b.id AND wl.run_date = CURRENT_DATE) AS sent_today,
                       (SELECT wl.sent_count FROM office_warmup_logs wl WHERE wl.bookmark_id = b.id ORDER BY wl.id DESC LIMIT 1) AS last_sent_count,
                       (SELECT COALESCE(SUM(wl.smtp_accepted_count),0) FROM office_warmup_logs wl WHERE wl.bookmark_id = b.id) AS total_accepted,
                       (SELECT COALESCE(SUM(wl.bounced_count),0) FROM office_warmup_logs wl WHERE wl.bookmark_id = b.id) AS total_bounced,
                       (SELECT COUNT(*) FROM office_test_users tu WHERE tu.account_id = b.account_id AND tu.status = 'active') AS active_smtp_users
                FROM office_warmup_bookmarks b
                LEFT JOIN office_warmup_lists l ON l.id = b.warmup_list_id
                ORDER BY b.updated_at DESC
                """
            )
            rows = rows_to_list(cur.fetchall())
    for r in rows:
        nxt = int(r.get("current_day") or 0) + 1
        r["next_day_volume"] = compute_warmup_day_volume(r, nxt)
    return jsonify({"ok": True, "bookmarks": rows})


@api_bp.post("/office/warmup/bookmarks/batch")
@login_required
def office_save_warmup_bookmarks_batch():
    data = request.get_json(silent=True) or {}
    aids = [int(x) for x in (data.get("account_ids") or []) if str(x).isdigit()]
    if not aids:
        return jsonify({"ok": False, "error": "Select at least one Office account."}), 400
    saved = []
    for aid in aids:
        saved.append(upsert_warmup_bookmark(aid, data))
    return jsonify({"ok": True, "bookmarks": saved, "count": len(saved)})


@api_bp.post("/office/warmup/bookmarks/<int:account_id>")
@login_required
def office_save_warmup_bookmark(account_id: int):
    data = request.get_json(silent=True) or {}
    try:
        bm = upsert_warmup_bookmark(account_id, data)
        return jsonify({"ok": True, "bookmark": bm})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


@api_bp.post("/office/warmup/bookmarks/<int:bookmark_id>/provision-smtp")
@login_required
def office_provision_warmup_smtp(bookmark_id: int):
    try:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT account_id FROM office_warmup_bookmarks WHERE id = %s", (bookmark_id,))
                row = cur.fetchone()
        if row and row[0]:
            assert_office_account_not_paused(int(row[0]), "provision warmup SMTP users")
        res = provision_warmup_smtp_users(bookmark_id)
        return jsonify(res)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Warmup SMTP provision error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.delete("/office/warmup/bookmarks/<int:account_id>")
@login_required
def office_delete_warmup_bookmark(account_id: int):
    cleanup = request.args.get("cleanup_vmtas", "false").lower() in ("1", "true", "yes")
    if cleanup:
        try:
            cleanup_office_test_vmtas(account_id=account_id)
        except Exception as exc:
            log.warning("Cleanup VMTAs on warmup remove failed: %s", exc)
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM office_warmup_bookmarks WHERE account_id = %s", (account_id,))
    return jsonify({"ok": True, "cleaned_vmtas": cleanup})


@api_bp.post("/office/warmup/bookmarks/<int:bookmark_id>/run-day")
@login_required
def office_run_warmup_day(bookmark_id: int):
    data = request.get_json(silent=True) or {}
    manual_vol = data.get("manual_volume")
    try:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT account_id FROM office_warmup_bookmarks WHERE id = %s", (bookmark_id,))
                row = cur.fetchone()
        if row and row[0]:
            assert_office_account_not_paused(int(row[0]), "run warmup")
        wlog = execute_warmup_day(
            bookmark_id,
            manual_volume=int(manual_vol) if manual_vol is not None and str(manual_vol).strip() != "" else None,
        )
        return jsonify({"ok": True, "log": wlog})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Warmup day execution error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/accounts/<int:account_id>/mark-warmed-up")
@login_required
def office_mark_warmed_up(account_id: int):
    """Move an Office account into 'warmed_up' state (preserving history, optionally cleaning warmup VMTAs)."""
    data = request.get_json(silent=True) or {}
    cleanup = bool(data.get("cleanup_vmtas", False))
    try:
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT * FROM office_warmup_bookmarks WHERE account_id = %s", (account_id,))
                existing = row_to_dict(cur.fetchone())
        if existing:
            with get_app_conn() as conn:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        "UPDATE office_warmup_bookmarks SET status = 'warmed_up', auto_daily = FALSE, updated_at = NOW() WHERE account_id = %s RETURNING *",
                        (account_id,),
                    )
                    bm = row_to_dict(cur.fetchone())
        else:
            bm = upsert_warmup_bookmark(account_id, {"status": "warmed_up", "auto_daily": False})
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET enabled = FALSE, status = 'completed', updated_at = NOW() WHERE account_id = %s",
                    (account_id,),
                )
        if cleanup:
            cleanup_office_test_vmtas(account_id=account_id)
        from app.office_manager import _sync_account_label_to_main_app
        main_app_synced = _sync_account_label_to_main_app(account_id, "warmed_up")
        invalidate_discovery_cache("office_accounts")
        return jsonify({"ok": True, "bookmark": bm, "main_app_synced": bool(main_app_synced)})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


@api_bp.post("/office/accounts/<int:account_id>/warmup-inbox-test")
@login_required
def office_warmup_inbox_test(account_id: int):
    """Send a pre-warmup inbox test email using the account's warmup SMTP user(s) & settings."""
    data = request.get_json(silent=True) or {}
    raw_emails = data.get("test_emails") or data.get("test_email") or ""
    if isinstance(raw_emails, str):
        emails = [x.strip() for x in raw_emails.replace(";", ",").replace("\n", ",").split(",") if "@" in x]
    else:
        emails = [str(x).strip() for x in raw_emails if "@" in str(x)]
    try:
        assert_office_account_not_paused(account_id, "send warmup inbox test")
        res = send_warmup_inbox_test(
            account_id,
            emails,
            server_ids=data.get("server_ids"),
            from_name=sanitize_str(data.get("from_name"), 200),
            from_email=sanitize_str(data.get("from_email"), 255),
            header_format=str(data.get("header_format") or ""),
            subject_template=sanitize_str(data.get("subject_template"), 500),
            body_mode=sanitize_str(data.get("body_mode") or "text", 30),
            body_template=str(data.get("body_template") or ""),
        )
        return jsonify(res)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Warmup inbox test error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/office/warmup/bookmarks/<int:bookmark_id>/logs")
@login_required
def office_warmup_logs(bookmark_id: int):
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM office_warmup_logs WHERE bookmark_id = %s ORDER BY warmup_day DESC, id DESC LIMIT 120",
                (bookmark_id,),
            )
            return jsonify({"ok": True, "logs": rows_to_list(cur.fetchall())})


@api_bp.post("/office/accounts/<int:account_id>/warmup-label")
@login_required
def office_set_warmup_label(account_id: int):
    """1-click label: 'in_warmup', 'warmed_up', or 'none'."""
    data = request.get_json(silent=True) or {}
    try:
        assert_office_account_not_paused(account_id, "change warmup label")
        lbl_val = sanitize_str(data.get("label") or "none", 30)
        res = set_office_warmup_label(
            account_id,
            lbl_val,
            cleanup_vmtas=bool(data.get("cleanup_vmtas", False)),
        )
        if lbl_val.lower() == "warmed_up":
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE office_auto_warmup_configs SET enabled = FALSE, status = 'completed', updated_at = NOW() WHERE account_id = %s",
                        (account_id,),
                    )
        invalidate_discovery_cache("office_accounts")
        return jsonify(res)
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


@api_bp.get("/office/accounts/<int:account_id>/warmup-users")
@login_required
def office_account_warmup_users(account_id: int):
    purpose = sanitize_str(request.args.get("purpose") or "", 20).lower() or None
    if purpose == "all":
        purpose = None
    users = list_account_warmup_users_detailed(account_id, purpose=purpose)
    return jsonify({
        "ok": True,
        "users": users,
        "domain_inbox_map": get_account_domain_inbox_map(account_id),
    })


@api_bp.post("/office/warmup/users/create")
@login_required
def office_create_warmup_users():
    data = request.get_json(silent=True) or {}
    try:
        if str(data.get("account_id") or "").isdigit():
            assert_office_account_not_paused(int(data["account_id"]), "create warmup SMTP users")
        res = create_manual_warmup_users(data)
        invalidate_office_account_skus(int(data["account_id"]) if str(data.get("account_id") or "").isdigit() else None)
        return jsonify(res)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Create warmup SMTP users error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/warmup/popup-test")
@login_required
def office_warmup_popup_test():
    data = request.get_json(silent=True) or {}
    try:
        if str(data.get("account_id") or "").isdigit():
            assert_office_account_not_paused(int(data["account_id"]), "run popup domain test")
        return jsonify(run_popup_domain_test(data))
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Popup domain inbox test error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/warmup/users/delete")
@login_required
def office_delete_warmup_users():
    data = request.get_json(silent=True) or {}
    try:
        if str(data.get("account_id") or "").isdigit():
            assert_office_account_not_paused(int(data["account_id"]), "delete warmup users")
        raw_p = sanitize_str(data.get("user_purpose") or "", 20).lower() or None
        del_aid = int(data["account_id"]) if str(data.get("account_id") or "").isdigit() else None
        res = delete_office_warmup_users(
            user_ids=data.get("user_ids"),
            account_id=del_aid,
            delete_from_office=bool(data.get("delete_from_office", True)),
            user_purpose=raw_p,
        )
        invalidate_office_account_skus(del_aid)
        return jsonify(res)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Delete warmup SMTP users error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/office/accounts/<int:account_id>/warmup-senders")
@login_required
def office_account_warmup_senders(account_id: int):
    raw_doms = sanitize_str(request.args.get("domains"), 4000)
    domains = [x.strip().lower() for x in raw_doms.split(",") if x.strip()] if raw_doms else None
    raw_srvs = sanitize_str(request.args.get("server_ids"), 400)
    server_ids = [int(x) for x in raw_srvs.split(",") if x.strip().isdigit()] if raw_srvs else None
    scope = sanitize_str(request.args.get("scope") or "account", 30).lower()
    senders = list_account_warmup_senders(
        account_id,
        domains=domains,
        server_ids=server_ids,
        include_all_warmup_accounts=(scope == "all_warmup"),
    )
    return jsonify({"ok": True, "senders": senders})


@api_bp.post("/office/warmup/manual-test")
@login_required
def office_manual_warmup_test():
    data = request.get_json(silent=True) or {}
    try:
        if str(data.get("account_id") or "").isdigit():
            assert_office_account_not_paused(int(data["account_id"]), "send manual warmup test")
        return jsonify(run_manual_warmup_test(data))
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Manual warmup test error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/warmup/manual-test/refresh")
@login_required
def office_manual_warmup_test_refresh():
    data = request.get_json(silent=True) or {}
    try:
        return jsonify(
            refresh_manual_warmup_test(
                job_id=sanitize_str(data.get("job_id"), 120),
                server_ids=data.get("server_ids") or [],
                rows=data.get("results") or [],
            )
        )
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Manual warmup test refresh error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/warmup/logs/<int:log_id>/refresh")
@login_required
def office_warmup_log_refresh(log_id: int):
    try:
        return jsonify(refresh_warmup_drop_log(log_id))
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 404
    except Exception as exc:
        log.exception("Warmup drop log refresh error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/warmup/manual-drop")
@login_required
def office_manual_warmup_drop():
    data = request.get_json(silent=True) or {}
    try:
        if str(data.get("account_id") or "").isdigit():
            assert_office_account_not_paused(int(data["account_id"]), "send manual warmup drop")
        return jsonify(run_manual_warmup_drop(data))
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Manual warmup drop error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/office/warmup/history")
@login_required
def office_warmup_history():
    aid = request.args.get("account_id")
    where = "WHERE wl.account_id = %s" if aid and aid.isdigit() else ""
    params = (int(aid),) if aid and aid.isdigit() else ()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT wl.*, b.account_name, b.primary_domain
                FROM office_warmup_logs wl
                LEFT JOIN office_warmup_bookmarks b ON b.id = wl.bookmark_id
                {where}
                ORDER BY wl.id DESC
                LIMIT 150
                """,
                params,
            )
            return jsonify({"ok": True, "logs": rows_to_list(cur.fetchall())})


@api_bp.get("/office/warmup/lists")
@login_required
def office_warmup_lists():
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_lists ORDER BY id DESC")
            return jsonify({"ok": True, "lists": rows_to_list(cur.fetchall())})


@api_bp.get("/office/warmup/lists/<int:list_id>/emails")
@login_required
def office_warmup_list_emails(list_id: int):
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT id, email, provider, active FROM office_warmup_list_emails WHERE list_id = %s ORDER BY id ASC LIMIT 500",
                (list_id,),
            )
            return jsonify({"ok": True, "emails": rows_to_list(cur.fetchall())})


@api_bp.post("/office/warmup/lists")
@login_required
def office_create_warmup_list():
    if request.content_type and "multipart/form-data" in request.content_type:
        name = sanitize_str(request.form.get("name"), 255) or "Uploaded Warmup List"
        desc = sanitize_str(request.form.get("description"), 1000)
        f = request.files.get("file")
        raw = f.read().decode("utf-8", errors="replace") if f else str(request.form.get("emails") or "")
    else:
        data = request.get_json(silent=True) or {}
        name = sanitize_str(data.get("name"), 255) or "Warmup List"
        desc = sanitize_str(data.get("description"), 1000)
        raw = str(data.get("emails") or "")
    try:
        lst = create_warmup_list(name, raw, desc)
        return jsonify({"ok": True, "list": lst}), 201
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400


@api_bp.delete("/office/warmup/lists/<int:list_id>")
@login_required
def office_delete_warmup_list(list_id: int):
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM office_warmup_lists WHERE id = %s", (list_id,))
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Pre-Send IP Blacklist & Domain DNS Health + Header Linter & Live Preview
# ---------------------------------------------------------------------------

@api_bp.post("/intel/health-check")
@login_required
def api_intel_health_check():
    from app.health_intel import batch_health_check

    data = request.get_json(silent=True) or {}
    ips = data.get("ips") or []
    domains = data.get("domains") or []
    force = bool(data.get("force", False))
    try:
        res = batch_health_check(ips=list(ips), domains=list(domains), force=force)
        return jsonify({"ok": True, **res})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


@api_bp.post("/headers/lint")
@login_required
def api_headers_lint():
    from app.header_tools import lint_header_config

    data = request.get_json(silent=True) or {}
    cfg = data.get("config") if isinstance(data.get("config"), dict) else data
    test_mode = sanitize_str(data.get("test_mode") or "pmta", 30).lower()
    return jsonify({"ok": True, "lint": lint_header_config(cfg, test_mode=test_mode)})


@api_bp.post("/headers/preview")
@login_required
def api_headers_preview():
    from app.header_tools import render_header_preview

    data = request.get_json(silent=True) or {}
    cfg = data.get("config") if isinstance(data.get("config"), dict) else data
    test_mode = sanitize_str(data.get("test_mode") or "pmta", 30).lower()
    dest = sanitize_str(data.get("destination_email") or "seed@gmail.com", 255)
    sample_target = data.get("sample_target") if isinstance(data.get("sample_target"), dict) else None

    if not sample_target and data.get("server_ids"):
        sids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
        if sids:
            vmtas = list_vmtas(server_ids=sids[:1], vmta_type="default", limit=5) or list_vmtas(server_ids=sids[:1], limit=5)
            if vmtas:
                v = vmtas[0]
                sample_target = {
                    "server_name": v.get("server_name") or "",
                    "vmta_name": v.get("vmta_name") or "",
                    "vmta_type": v.get("vmta_type") or "default",
                    "sending_ip": v.get("ip") or v.get("server_ip") or "",
                    "rdns": v.get("rdns") or "",
                    "sending_domain": v.get("domain") or "",
                    "smtp_user": v.get("smtp_user") or "",
                }

    try:
        prev = render_header_preview(cfg, sample_target=sample_target, destination_email=dest, test_mode=test_mode)
        return jsonify({"ok": True, "preview": prev})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:300]}), 400


# ── Office 365 Auto Warmup (Scheduled Ramp-Up + Inbox Gate + Auto-Regen) ─────


@api_bp.get("/office/auto-warmup/configs")
@login_required
def api_office_auto_warmup_list():
    from app.office_auto_warmup import list_auto_warmup_configs

    return jsonify({"ok": True, "configs": list_auto_warmup_configs()})


@api_bp.get("/office/auto-warmup/configs/<int:account_id>")
@login_required
def api_office_auto_warmup_get(account_id: int):
    from app.office_auto_warmup import get_auto_warmup_config

    return jsonify({"ok": True, "config": get_auto_warmup_config(account_id)})


@api_bp.post("/office/auto-warmup/configs")
@login_required
def api_office_auto_warmup_save():
    from app.office_auto_warmup import preview_auto_warmup_schedule, save_auto_warmup_config

    data = request.get_json(silent=True) or {}
    try:
        if data.get("enabled") and str(data.get("account_id") or "").isdigit():
            assert_office_account_not_paused(int(data["account_id"]), "enable Auto Warmup")
        cfg = save_auto_warmup_config(data)
        return jsonify({"ok": True, "config": cfg, "schedule_preview": preview_auto_warmup_schedule(cfg, days=10)})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Save auto warmup config error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/auto-warmup/configs/<int:account_id>/continue")
@login_required
def api_office_auto_warmup_continue(account_id: int):
    from app.office_auto_warmup import continue_auto_warmup

    data = request.get_json(silent=True) or {}
    try:
        _p, _pn = is_office_account_paused(int(account_id))
        if _p:
            return jsonify({"ok": False, "error": f"Office account '{_pn}' is PAUSED in Main App. Resume it first."}), 423
        res = continue_auto_warmup(account_id, data)
        return jsonify(res)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Continue auto warmup config error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/office/auto-warmup/configs/<int:config_id>/toggle")
@login_required
def api_office_auto_warmup_toggle(config_id: int):
    data = request.get_json(silent=True) or {}
    enabled = bool(data.get("enabled", False))
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_auto_warmup_configs WHERE id = %s", (config_id,))
            cfg = row_to_dict(cur.fetchone())
            if not cfg:
                return jsonify({"ok": False, "error": "Auto warmup config not found"}), 404
            if enabled:
                _p, _pn = is_office_account_paused(int(cfg.get("account_id") or 0))
                if _p:
                    return jsonify({"ok": False, "error": f"Office account '{_pn}' is PAUSED in Main App. Resume it first."}), 423
                if not cfg.get("warmup_list_id"):
                    return jsonify({"ok": False, "error": "Select a Warmup Email List first."}), 400
                if not (cfg.get("server_ids") or []):
                    return jsonify({"ok": False, "error": "Select at least one PowerMTA Server first."}), 400
                if cfg.get("require_inbox_before_send") and not (cfg.get("test_mailbox_ids") or []):
                    return jsonify({"ok": False, "error": "Select at least one saved Test Mailbox first."}), 400
            cur.execute(
                "UPDATE office_auto_warmup_configs SET enabled = %s, status = CASE WHEN %s THEN 'idle' ELSE 'paused' END, updated_at = NOW() WHERE id = %s RETURNING *",
                (enabled, enabled, config_id),
            )
            updated = row_to_dict(cur.fetchone())
    return jsonify({"ok": True, "config": updated})


@api_bp.post("/office/auto-warmup/configs/<int:config_id>/run-now")
@login_required
def api_office_auto_warmup_run_now(config_id: int):
    from app.office_auto_warmup import trigger_auto_warmup_async

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_auto_warmup_configs WHERE id = %s", (config_id,))
            cfg = row_to_dict(cur.fetchone())
    if not cfg:
        return jsonify({"ok": False, "error": "Save your Auto Warmup configuration first."}), 404
    _p, _pn = is_office_account_paused(int(cfg.get("account_id") or 0))
    if _p:
        return jsonify({"ok": False, "error": f"Office account '{_pn}' is PAUSED in Main App. Resume it first."}), 423
    if not cfg.get("warmup_list_id"):
        return jsonify({"ok": False, "error": "Select a Warmup Email List first."}), 400
    if not (cfg.get("server_ids") or []):
        return jsonify({"ok": False, "error": "Select at least one PowerMTA Server first."}), 400
    if cfg.get("require_inbox_before_send") and not (cfg.get("test_mailbox_ids") or []):
        return jsonify({"ok": False, "error": "Select at least one saved Test Mailbox for the Pre-Warmup Inbox Check."}), 400

    res = trigger_auto_warmup_async(config_id, trigger="manual")
    if not res.get("ok"):
        return jsonify(res), 409
    return jsonify(res), 202


@api_bp.post("/office/auto-warmup/configs/<int:config_id>/reset-burned")
@login_required
def api_office_auto_warmup_reset_burned(config_id: int):
    data = request.get_json(silent=True) or {}
    mb_key = str(data.get("mailbox_id") or "").strip()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if mb_key:
                cur.execute("SELECT burned_domains_by_mailbox FROM office_auto_warmup_configs WHERE id = %s", (config_id,))
                row = cur.fetchone() or {}
                by_mb = dict(row.get("burned_domains_by_mailbox") or {})
                by_mb.pop(mb_key, None)
                flat = sorted({d for lst in by_mb.values() if isinstance(lst, list) for d in lst if str(d).strip()})
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET burned_domains_by_mailbox = %s, burned_domains = %s, updated_at = NOW() WHERE id = %s",
                    (psycopg2.extras.Json(by_mb), psycopg2.extras.Json(flat), config_id),
                )
            else:
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET burned_domains = '[]'::jsonb, burned_domains_by_mailbox = '{}'::jsonb, updated_at = NOW() WHERE id = %s",
                    (config_id,),
                )
    return jsonify({"ok": True})


@api_bp.post("/office/auto-warmup/configs/<int:config_id>/unburn-domain")
@login_required
def api_office_auto_warmup_unburn_domain(config_id: int):
    from app.office_auto_warmup import unburn_single_domain

    data = request.get_json(silent=True) or {}
    res = unburn_single_domain(
        config_id,
        str(data.get("domain") or ""),
        mailbox_id=str(data.get("mailbox_id") or "").strip() or None,
    )
    return jsonify(res), (200 if res.get("ok") else 400)


@api_bp.post("/office/auto-warmup/runs/<int:run_id>/stop")
@login_required
def api_office_auto_warmup_stop_run(run_id: int):
    from app.office_auto_warmup import stop_auto_warmup_run

    res = stop_auto_warmup_run(run_id)
    return jsonify(res), (200 if res.get("ok") else 404)


@api_bp.post("/office/auto-warmup/configs/<int:config_id>/reset-burned-bodies")
@login_required
def api_office_auto_warmup_reset_burned_bodies(config_id: int):
    data = request.get_json(silent=True) or {}
    mb_key = str(data.get("mailbox_id") or "").strip()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if mb_key:
                cur.execute("SELECT burned_bodies_by_mailbox FROM office_auto_warmup_configs WHERE id = %s", (config_id,))
                row = cur.fetchone() or {}
                by_mb = dict(row.get("burned_bodies_by_mailbox") or {})
                by_mb.pop(mb_key, None)
                flat_map = {}
                for lst in by_mb.values():
                    if isinstance(lst, list):
                        for item in lst:
                            if isinstance(item, dict) and item.get("hash"):
                                flat_map[str(item["hash"])] = item
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET burned_bodies_by_mailbox = %s, burned_bodies = %s, updated_at = NOW() WHERE id = %s",
                    (psycopg2.extras.Json(by_mb), psycopg2.extras.Json(list(flat_map.values())), config_id),
                )
            else:
                cur.execute(
                    "UPDATE office_auto_warmup_configs SET burned_bodies = '[]'::jsonb, burned_bodies_by_mailbox = '{}'::jsonb, updated_at = NOW() WHERE id = %s",
                    (config_id,),
                )
    return jsonify({"ok": True})


@api_bp.get("/office/auto-warmup/runs")
@login_required
def api_office_auto_warmup_runs():
    from app.office_auto_warmup import list_auto_warmup_runs

    aid = request.args.get("account_id")
    account_id = int(aid) if (aid and aid.isdigit()) else None
    return jsonify({"ok": True, "runs": list_auto_warmup_runs(account_id=account_id, limit=60)})


@api_bp.get("/office/auto-warmup/runs/<int:run_id>")
@login_required
def api_office_auto_warmup_run_detail(run_id: int):
    from app.office_auto_warmup import get_auto_warmup_run

    run = get_auto_warmup_run(run_id)
    if not run:
        return jsonify({"ok": False, "error": "Auto warmup run not found"}), 404
    return jsonify({"ok": True, "run": run})


@api_bp.get("/office/warmup-tracker")
@login_required
def api_office_warmup_tracker():
    from app.office_auto_warmup import get_warmup_progress_tracker

    try:
        return jsonify(get_warmup_progress_tracker())
    except Exception as exc:
        log.exception("Warmup progress tracker error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/source/networks")
@login_required
def api_source_affiliate_networks():
    try:
        force = _is_truthy_arg(request.args.get("refresh"))
        return jsonify({"ok": True, "networks": list_affiliate_networks(force_refresh=force)})
    except Exception as exc:
        log.exception("List affiliate networks error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/source/offers")
@login_required
def api_source_offers():
    nid = request.args.get("network_id", type=int)
    q = sanitize_str(request.args.get("search") or "", 120)
    limit = request.args.get("limit", type=int) or 5000
    force = _is_truthy_arg(request.args.get("refresh"))
    try:
        return jsonify({"ok": True, "offers": list_offers(network_id=nid, search=q or None, limit=limit, force_refresh=force)})
    except Exception as exc:
        log.exception("List source offers error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/source/storage-accounts")
@login_required
def api_source_storage_accounts():
    provider = sanitize_str(request.args.get("provider") or "", 40).lower() or None
    force = _is_truthy_arg(request.args.get("refresh"))
    try:
        return jsonify({"ok": True, "accounts": list_storage_accounts(provider=provider, force_refresh=force)})
    except Exception as exc:
        log.exception("List source storage accounts error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/source/storage-html")
@login_required
def api_source_storage_html():
    provider = sanitize_str(request.args.get("provider") or "", 40).lower()
    if not provider:
        return jsonify({"ok": True, "files": []})
    try:
        return jsonify({"ok": True, "files": list_storage_html_choices(provider)})
    except Exception as exc:
        log.exception("List source storage html error")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


def _main_app_bridge_cfg() -> tuple[str, dict[str, str]]:
    import hashlib
    import hmac
    import os
    from app.config import SOURCE_ENCRYPTION_KEY

    base = os.getenv("MAILFLOW_INTERNAL_URL", "http://mailflow-jm:5000").rstrip("/")
    key_src = str(SOURCE_ENCRYPTION_KEY or "").strip()
    if not key_src:
        raise RuntimeError("SOURCE_ENCRYPTION_KEY is not configured")
    sig = hmac.new(key_src.encode("utf-8"), b"pmta-pulse-internal-bridge", hashlib.sha256).hexdigest()
    return base, {"X-Internal-Key": sig, "Content-Type": "application/json"}


_pulse_healthy_dom_lock = threading.Lock()
_pulse_healthy_dom_cache: dict[str, Any] = {"ts": 0.0, "data": None}
_PULSE_HEALTHY_DOM_TTL = 30.0


@api_bp.get("/office/healthy-domains")
@login_required
def api_office_healthy_domains():
    """Return live Microsoft 365 Healthy domain map from Main App (30s cache, ?refresh=1 to force)."""
    import time as _t
    import requests

    force = str(request.args.get("refresh") or "").strip().lower() in ("1", "true", "yes")
    now = _t.monotonic()
    if not force:
        with _pulse_healthy_dom_lock:
            cached = _pulse_healthy_dom_cache.get("data")
            if cached is not None and (now - float(_pulse_healthy_dom_cache.get("ts") or 0.0)) < _PULSE_HEALTHY_DOM_TTL:
                out = dict(cached)
                out["cached"] = True
                return jsonify(out)
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.get(
            f"{base}/api/jm/internal/office/healthy-domains" + ("?refresh=1" if force else ""),
            headers=headers,
            timeout=45,
        )
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400 or not body.get("ok"):
            return jsonify({"ok": False, "error": body.get("error") or f"Main App error (HTTP {resp.status_code})"}), max(400, resp.status_code)
        with _pulse_healthy_dom_lock:
            _pulse_healthy_dom_cache["ts"] = _t.monotonic()
            _pulse_healthy_dom_cache["data"] = body
        return jsonify(body)
    except Exception as exc:
        log.exception("Fetch office healthy domains from Main App failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.get("/source/offers/<int:offer_id>/send-assets")
@login_required
def api_source_offer_send_assets(offer_id: int):
    """Fetch offer creatives, subjects & from names live from Main App (Send Page parity)."""
    import requests

    force = _is_truthy_arg(request.args.get("refresh"))
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.get(
            f"{base}/api/jm/internal/offers/{int(offer_id)}/send-assets" + ("?refresh=1" if force else ""),
            headers=headers,
            timeout=45,
        )
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"Main App error (HTTP {resp.status_code})"}), max(400, resp.status_code)
        body.setdefault("ok", True)
        return jsonify(body)
    except Exception as exc:
        log.exception("Fetch offer send-assets from Main App failed (offer_id=%s)", offer_id)
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.get("/body/tracking-template")
@login_required
def api_body_tracking_template():
    import requests

    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.get(f"{base}/api/jm/internal/body/tracking-template", headers=headers, timeout=15)
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), max(400, resp.status_code)
        return jsonify(body)
    except Exception as exc:
        log.exception("Load tracking template failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.post("/body/generated-links")
@login_required
def api_body_generated_links():
    import requests

    data = request.get_json(silent=True) or {}
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(f"{base}/api/jm/internal/body/generated-links", json=data, headers=headers, timeout=30)
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), max(400, resp.status_code)
        body.setdefault("ok", True)
        return jsonify(body)
    except Exception as exc:
        log.exception("Generate tracking links failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.get("/body/storage-accounts")
@login_required
def api_body_storage_accounts():
    import requests

    provider = sanitize_str(request.args.get("provider") or "", 40).lower()
    try:
        base, headers = _main_app_bridge_cfg()
        qs = f"?provider={provider}" if provider else ""
        resp = requests.get(f"{base}/api/jm/internal/body/storage-accounts{qs}", headers=headers, timeout=20)
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), max(400, resp.status_code)
        return jsonify(body)
    except Exception as exc:
        log.exception("List storage accounts for Body Studio failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.post("/body/storage-accounts/<int:account_id>/buckets")
@login_required
def api_body_storage_create_bucket(account_id: int):
    import requests

    data = request.get_json(silent=True) or {}
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(
            f"{base}/api/jm/internal/body/storage-accounts/{int(account_id)}/buckets",
            json=data,
            headers=headers,
            timeout=30,
        )
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), max(400, resp.status_code)
        body.setdefault("ok", True)
        return jsonify(body)
    except Exception as exc:
        log.exception("Create storage bucket failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.post("/body/html-to-image/preview")
@login_required
def api_body_html_to_image_preview():
    import requests

    data = request.get_json(silent=True) or {}
    if not str(data.get("html") or "").strip():
        return jsonify({"ok": False, "error": "Email Body HTML is empty — select a creative or paste HTML first."}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(f"{base}/api/jm/internal/body/html-to-image/preview", json=data, headers=headers, timeout=90)
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), max(400, resp.status_code)
        body.setdefault("ok", True)
        return jsonify(body), 200
    except Exception as exc:
        log.exception("HTML-to-Image preview via Main App failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.post("/body/html-to-image")
@login_required
def api_body_html_to_image():
    import requests

    data = request.get_json(silent=True) or {}
    if not str(data.get("html") or "").strip():
        return jsonify({"ok": False, "error": "Email Body HTML is empty — select a creative or paste HTML first."}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(f"{base}/api/jm/internal/body/html-to-image", json=data, headers=headers, timeout=90)
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), max(400, resp.status_code)
        prev = str(body.get("preview_url") or "")
        stored = str(body.get("stored_name") or "")
        if stored and prev.startswith("/uploads/images/"):
            body["preview_url"] = f"/api/body/image-preview/{stored}"
        body.setdefault("ok", True)
        return jsonify(body), 201
    except Exception as exc:
        log.exception("HTML-to-Image conversion via Main App failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.get("/body/image-preview/<string:stored_name>")
@login_required
def api_body_image_preview(stored_name: str):
    import requests
    from pathlib import Path as _P
    from flask import Response

    safe = _P(stored_name).name
    if not safe or safe != stored_name or ".." in safe:
        return jsonify({"ok": False, "error": "Invalid filename"}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.get(f"{base}/api/jm/internal/body/image/{safe}", headers=headers, timeout=15)
        if resp.status_code != 200:
            return jsonify({"ok": False, "error": "Image not found"}), resp.status_code
        ct = resp.headers.get("Content-Type") or "image/png"
        return Response(resp.content, status=200, mimetype=ct, headers={"Cache-Control": "private, max-age=3600"})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:200]}), 502


@api_bp.post("/creative/convert")
@login_required
def api_creative_convert():
    """Convert affiliate click/unsub links to app tags & mirror external images to Main App + workers."""
    import requests

    data = request.get_json(silent=True) or {}
    if not str(data.get("html") or "").strip():
        return jsonify({"ok": False, "error": "Email body is empty"}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(
            f"{base}/api/jm/internal/creative/convert",
            json=data,
            headers=headers,
            timeout=90,
        )
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"Main App error (HTTP {resp.status_code})"}), max(400, resp.status_code)
        body.setdefault("ok", True)
        return jsonify(body)
    except Exception as exc:
        log.exception("Creative convert via Main App failed")
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


@api_bp.post("/office/push-to-main-app")
@admin_required
def api_office_push_to_main_app():
    import requests

    data = request.get_json(silent=True) or {}
    raw_aid = data.get("account_id")
    if raw_aid is not None and str(raw_aid).strip() != "":
        try:
            aid_int = int(str(raw_aid).strip())
        except (TypeError, ValueError):
            return jsonify({"ok": False, "error": "Invalid account_id"}), 400
        try:
            assert_office_account_warmed_up(aid_int, "push domains and create users in Main App")
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(
            f"{base}/api/jm/internal/office/push-domains",
            json=data,
            headers=headers,
            timeout=60,
        )
        try:
            body = resp.json()
        except Exception:
            body = {"ok": False, "error": resp.text[:300] or f"HTTP {resp.status_code}"}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"Main app error (HTTP {resp.status_code})"}), resp.status_code
        return jsonify(body)
    except Exception as exc:
        log.exception("Push inboxed domains to main app failed")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/office/push-to-main-app/<job_id>")
@login_required
def api_office_push_to_main_app_status(job_id: str):
    import requests

    jid = sanitize_str(job_id, 64)
    if not jid or not re.match(r"^[A-Za-z0-9_-]{4,64}$", jid):
        return jsonify({"ok": False, "error": "Invalid job_id"}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.get(
            f"{base}/api/jm/internal/office/push-domains/{jid}",
            headers=headers,
            timeout=20,
        )
        try:
            body = resp.json()
        except Exception:
            body = {"ok": False, "error": resp.text[:300] or f"HTTP {resp.status_code}"}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"Main app error (HTTP {resp.status_code})"}), resp.status_code
        return jsonify(body)
    except Exception as exc:
        log.exception("Poll main app push status failed")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


# ── Internal Bridge for Main App ("All Apps VMTAs List") ────────────────────

def _verify_main_app_bridge() -> bool:
    import hashlib
    import hmac
    from app.config import SOURCE_ENCRYPTION_KEY

    key_src = str(SOURCE_ENCRYPTION_KEY or "").strip()
    if not key_src:
        return False
    expected = hmac.new(key_src.encode("utf-8"), b"pmta-pulse-internal-bridge", hashlib.sha256).hexdigest()
    got = str(request.headers.get("X-Internal-Key") or "").strip()
    return bool(got) and hmac.compare_digest(got, expected)


@api_bp.get("/internal/mailboxes")
def internal_list_pulse_mailboxes():
    """Return saved PMTA Pulse test_mailboxes for Main App 1-click import (HMAC bridge only)."""
    if not _verify_main_app_bridge():
        return jsonify({"ok": False, "error": "Unauthorized"}), 403
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_mailboxes ORDER BY id ASC")
            rows = rows_to_list(cur.fetchall())
    out = []
    from app.security import decrypt_app_secret
    for r in rows:
        pw_plain = decrypt_app_secret(str(r.get("imap_password_enc") or ""))
        out.append({
            "id": r.get("id"),
            "label": r.get("label") or "",
            "email": r.get("email") or "",
            "provider": r.get("provider") or "custom",
            "protocol": r.get("protocol") or "imap",
            "imap_host": r.get("imap_host") or "",
            "imap_port": int(r.get("imap_port") or 993),
            "imap_ssl": bool(r.get("imap_ssl", True)),
            "imap_username": r.get("imap_username") or "",
            "imap_password": pw_plain,
            "inbox_folder": r.get("inbox_folder") or "INBOX",
            "spam_folder": r.get("spam_folder") or "Spam",
            "active": bool(r.get("active", True)),
            "notes": r.get("notes") or "",
        })
    return jsonify({"ok": True, "mailboxes": out})

_PULSE_MB_AUTOSYNC_TS = 0.0
_PULSE_MB_SYNC_LOCK = threading.Lock()


def _upsert_pulse_mailboxes_from_items(items: list[dict], deleted_emails: list[str] | None = None) -> dict:
    """Upsert Master mailboxes into pmta-tester-db.test_mailboxes by LOWER(email).
    NEVER changes existing row IDs so test_runs / test_items foreign keys stay 100% intact.
    """
    from app.security import encrypt_app_secret
    inserted = 0
    updated = 0
    disabled = 0
    default_types = ["full", "server", "vmta", "ip", "route", "smtp", "office"]

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            for item in items or []:
                em = sanitize_str(item.get("email"), 255).lower()
                if "@" not in em:
                    continue
                lbl = sanitize_str(item.get("label") or em, 200)
                prov = sanitize_str(item.get("provider") or infer_provider_from_email(em), 80).lower()
                proto = sanitize_str(item.get("protocol") or "imap", 30).lower()
                host = sanitize_str(item.get("imap_host") or "", 255)
                port = int(item.get("imap_port") or (995 if proto == "pop3" else 993))
                use_ssl = bool(item.get("imap_ssl", True))
                user = sanitize_str(item.get("imap_username") or em, 255)
                pw_plain = str(item.get("imap_password") or "")
                pw_enc = encrypt_app_secret(pw_plain) if pw_plain else ""
                inbox_f = sanitize_str(item.get("inbox_folder") or "INBOX", 120)
                spam_f = sanitize_str(item.get("spam_folder") or "Spam", 120)
                active = bool(item.get("active", True))
                notes = sanitize_str(item.get("notes") or "", 1000)

                cur.execute("SELECT id, imap_password_enc FROM test_mailboxes WHERE LOWER(email) = LOWER(%s) LIMIT 1", (em,))
                ex = cur.fetchone()
                if ex:
                    cur.execute(
                        """
                        UPDATE test_mailboxes
                        SET label=%s, provider=%s, protocol=%s, imap_host=%s, imap_port=%s,
                            imap_ssl=%s, imap_username=%s,
                            imap_password_enc=CASE WHEN %s <> '' THEN %s ELSE imap_password_enc END,
                            inbox_folder=%s, spam_folder=%s, active=%s, notes=%s, updated_at=NOW()
                        WHERE id=%s
                        """,
                        (lbl, prov, proto, host, port, use_ssl, user, pw_enc, pw_enc, inbox_f, spam_f, active, notes, int(ex["id"])),
                    )
                    updated += 1
                elif active:
                    cur.execute(
                        """
                        INSERT INTO test_mailboxes (
                            label, email, provider, protocol, imap_host, imap_port, imap_ssl,
                            imap_username, imap_password_enc, inbox_folder, spam_folder,
                            assigned_test_types, active, notes
                        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                        """,
                        (lbl, em, prov, proto, host, port, use_ssl, user, pw_enc, inbox_f, spam_f, psycopg2.extras.Json(default_types), True, notes),
                    )
                    inserted += 1

            for dem in (deleted_emails or []):
                de = str(dem or "").strip().lower()
                if "@" in de:
                    cur.execute("UPDATE test_mailboxes SET active = FALSE, updated_at = NOW() WHERE LOWER(email) = LOWER(%s) AND active = TRUE", (de,))
                    disabled += cur.rowcount

            cur.execute("SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE active = TRUE) AS act FROM test_mailboxes")
            cnt = cur.fetchone() or {}

    try:
        invalidate_discovery_cache()
    except Exception:
        pass
    return {
        "ok": True,
        "inserted": inserted,
        "updated": updated,
        "disabled": disabled,
        "total": int(cnt.get("total") or 0),
        "active": int(cnt.get("act") or 0),
    }


def _sync_pulse_mailboxes_from_source_db(force: bool = False) -> dict:
    """Pull Master `test_mailboxes` directly from Main App PostgreSQL (`get_source_conn`)."""
    global _PULSE_MB_AUTOSYNC_TS
    now = time.time()
    if not force and (now - _PULSE_MB_AUTOSYNC_TS) < 60.0:
        return {"ok": True, "cached": True}
    with _PULSE_MB_SYNC_LOCK:
        now = time.time()
        if not force and (now - _PULSE_MB_AUTOSYNC_TS) < 60.0:
            return {"ok": True, "cached": True}
        try:
            from app.db import get_source_conn
            from app.security import decrypt_source_secret
            items = []
            master_emails: set[str] = set()
            with get_source_conn() as sconn:
                with sconn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as scur:
                    scur.execute("SELECT * FROM test_mailboxes ORDER BY id ASC")
                    for r in scur.fetchall() or []:
                        em = str(r.get("email") or "").strip().lower()
                        if "@" not in em:
                            continue
                        master_emails.add(em)
                        pw_plain = decrypt_source_secret(str(r.get("imap_password_enc") or ""))
                        sync_pulse_flag = r.get("sync_pulse", True)
                        items.append({
                            "label": r.get("label") or em,
                            "email": em,
                            "provider": r.get("provider") or "custom",
                            "protocol": r.get("protocol") or "imap",
                            "imap_host": r.get("imap_host") or "",
                            "imap_port": int(r.get("imap_port") or 993),
                            "imap_ssl": bool(r.get("imap_ssl", True)),
                            "imap_username": r.get("imap_username") or em,
                            "imap_password": pw_plain,
                            "inbox_folder": r.get("inbox_folder") or "INBOX",
                            "spam_folder": r.get("spam_folder") or "Spam",
                            "active": bool(r.get("active", True)) and (True if sync_pulse_flag is None else bool(sync_pulse_flag)),
                            "notes": r.get("notes") or "",
                        })
            res = _upsert_pulse_mailboxes_from_items(items)
            _PULSE_MB_AUTOSYNC_TS = time.time()
            return res
        except Exception as exc:
            log.warning("Pulse direct DB mailbox sync failed: %s", exc)
            return {"ok": False, "error": str(exc)[:200]}


@api_bp.post("/internal/mailboxes/sync")
def internal_sync_pulse_mailboxes():
    """Receive Master mailbox sync push from Main App (HMAC bridge only)."""
    if not _verify_main_app_bridge():
        return jsonify({"ok": False, "error": "Unauthorized"}), 403
    data = request.get_json(silent=True) or {}
    res = _upsert_pulse_mailboxes_from_items(data.get("mailboxes") or [], data.get("deleted_emails") or [])
    global _PULSE_MB_AUTOSYNC_TS
    _PULSE_MB_AUTOSYNC_TS = time.time()
    return jsonify(res)


@api_bp.post("/mailboxes/sync-from-main")
@login_required
def api_sync_mailboxes_from_main():
    """Manual 1-click sync from Main App Master Mailboxes."""
    res = _sync_pulse_mailboxes_from_source_db(force=True)
    return jsonify(res), (200 if res.get("ok") else 500)


@api_bp.get("/internal/vmtas")
def internal_list_pulse_vmtas():
    """Return all PMTA Pulse Office 365 test/warmup VMTA records for the Main App."""
    if not _verify_main_app_bridge():
        return jsonify({"ok": False, "error": "Unauthorized"}), 403
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT u.id, u.account_id, u.account_name, u.domain, u.user_principal_name,
                       u.display_name, u.deployed_servers, u.status, u.user_purpose,
                       COALESCE(b.status, '') AS account_warmup_status,
                       u.last_test_status, u.last_placement, u.created_at, u.last_tested_at
                FROM office_test_users u
                LEFT JOIN office_warmup_bookmarks b ON b.account_id = u.account_id
                ORDER BY u.id DESC
                """
            )
            rows = rows_to_list(cur.fetchall())
    return jsonify({"ok": True, "users": rows})


@api_bp.post("/internal/vmtas/delete")
def internal_delete_pulse_vmtas():
    """Delete selected PMTA Pulse test/warmup users & their PowerMTA .conf VMTAs."""
    if not _verify_main_app_bridge():
        return jsonify({"ok": False, "error": "Unauthorized"}), 403
    data = request.get_json(silent=True) or {}
    user_ids = [int(x) for x in (data.get("user_ids") or []) if str(x).isdigit()]
    vmta_targets = data.get("vmta_targets") or []
    delete_from_office = bool(data.get("delete_from_office", False))
    if not user_ids and not vmta_targets:
        return jsonify({"ok": True, "deleted_db": 0, "updated_db": 0, "removed_vmtas": 0, "deleted_office": 0, "pmta_results": [], "office_errors": []})
    try:
        from app.office_manager import delete_pulse_vmta_targets

        if vmta_targets and not user_ids:
            res = delete_pulse_vmta_targets(vmta_targets, delete_from_office=delete_from_office)
            return jsonify(res)
        res = delete_office_warmup_users(
            user_ids=user_ids,
            delete_from_office=delete_from_office,
        ) if user_ids else {"ok": True, "deleted_db": 0, "removed_vmtas": 0, "deleted_office": 0, "pmta_results": [], "office_errors": []}
        if vmta_targets:
            rem_targets = [t for t in vmta_targets if isinstance(t, dict) and int(t.get("user_id") or 0) not in set(user_ids)]
            if rem_targets:
                r2 = delete_pulse_vmta_targets(rem_targets, delete_from_office=delete_from_office)
                res["ok"] = bool(res.get("ok", True)) and bool(r2.get("ok", True))
                res["deleted_db"] = int(res.get("deleted_db") or 0) + int(r2.get("deleted_db") or 0)
                res["updated_db"] = int(res.get("updated_db") or 0) + int(r2.get("updated_db") or 0)
                res["removed_vmtas"] = int(res.get("removed_vmtas") or 0) + int(r2.get("removed_vmtas") or 0)
                res["deleted_office"] = int(res.get("deleted_office") or 0) + int(r2.get("deleted_office") or 0)
                res["pmta_results"] = list(res.get("pmta_results") or []) + list(r2.get("pmta_results") or [])
                res["office_errors"] = list(res.get("office_errors") or []) + list(r2.get("office_errors") or [])
        return jsonify(res)
    except Exception as exc:
        log.exception("Internal delete pulse VMTAs failed")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.post("/internal/office-accounts/pause-notify")
def internal_office_account_pause_notify():
    """Called by Main App when an Office account is paused/resumed; cancels queued runs when paused."""
    if not _verify_main_app_bridge():
        return jsonify({"ok": False, "error": "Unauthorized"}), 403
    data = request.get_json(silent=True) or {}
    aid = int(data.get("account_id") or 0)
    paused = bool(data.get("paused", False))
    cancelled_runs = 0
    if aid > 0 and paused:
        try:
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE test_runs
                        SET status = 'cancelled', finished_at = NOW(), error_summary = 'Office account paused in Main App'
                        WHERE office_account_id = %s AND status IN ('queued', 'running')
                        """,
                        (aid,),
                    )
                    cancelled_runs = int(cur.rowcount or 0)
                    cur.execute(
                        """
                        UPDATE office_auto_warmup_configs
                        SET enabled = FALSE,
                            status = CASE WHEN status = 'completed' THEN 'completed' ELSE 'paused' END,
                            updated_at = NOW()
                        WHERE account_id = %s AND (enabled = TRUE OR status = 'running')
                        """,
                        (aid,),
                    )
        except Exception as exc:
            log.warning("pause-notify queued run cancel failed for account #%s: %s", aid, exc)
    invalidate_discovery_cache()
    return jsonify({"ok": True, "account_id": aid, "paused": paused, "cancelled_queued_runs": cancelled_runs})


# ── Send Tested Config to Main App Send Page ────────────────────────────────

def _pulse_config_to_main_send_draft(
    raw_cfg: dict,
    *,
    label: str = "",
    scope_type: str = "",
    scope_filter: dict | None = None,
    server_ids: list[int] | None = None,
    filter_domains: list[str] | None = None,
    header_variant: str = "",
    vmta_kind: str = "",
) -> dict:
    """Translate a PMTA Pulse test config (or completed test_run) into Main App applyReopenProcess shape."""
    import re as _re

    cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
    sf = scope_filter if isinstance(scope_filter, dict) else {}

    # 1. Resolve Header Format (preferring specific winning A/B variant if requested)
    hdr_text = ""
    hv_list = cfg.get("header_variants")
    want_hv = str(header_variant or "").strip().lower()
    if isinstance(hv_list, list) and hv_list:
        if want_hv:
            for item in hv_list:
                if isinstance(item, dict):
                    nm = str(item.get("name") or item.get("label") or "").strip().lower()
                    if nm == want_hv and str(item.get("content") or item.get("header_format") or "").strip():
                        hdr_text = str(item.get("content") or item.get("header_format") or "")
                        break
        if not hdr_text:
            parts = []
            for item in hv_list:
                if isinstance(item, dict):
                    c = str(item.get("content") or item.get("header_format") or "").strip()
                    if c:
                        parts.append(c)
                elif isinstance(item, str) and item.strip():
                    parts.append(item.strip())
            if parts:
                hdr_text = "\n\n".join(parts)
    if not hdr_text:
        hdr_text = str(cfg.get("header_format") or "").strip()

    hdr_text = hdr_text.replace("\r\n", "\n").replace("\r", "\n").strip()

    # Extract Return-Path from config or header, and keep Main App's custom_headers clean
    return_path = str(cfg.get("return_path") or "").strip()
    if not return_path and hdr_text:
        m_rp = _re.search(r"^Return-Path\s*:\s*<?([^>\r\n]+)>?\s*$", hdr_text, _re.I | _re.M)
        if m_rp:
            rp_cand = m_rp.group(1).strip()
            if rp_cand and rp_cand.lower() not in ("[return_path]", "__return_path"):
                return_path = rp_cand
    if hdr_text:
        hdr_text = _re.sub(r"^Return-Path\s*:[^\n]*\n?", "", hdr_text, flags=_re.I | _re.M).strip()

    # Prepend custom Received header if specified and not already present
    received_val = str(cfg.get("received") or "").strip()
    if received_val and hdr_text and not _re.search(r"^Received\s*:", hdr_text, _re.I | _re.M):
        rec_line = received_val if _re.match(r"^Received\s*:", received_val, _re.I) else f"Received: {received_val}"
        hdr_text = f"{rec_line}\n{hdr_text}"

    # Extract charset & content_type from header or body_mode
    body_mode = str(cfg.get("body_mode") or "html").strip().lower()
    content_type = "text/plain" if body_mode == "plain" else "text/html"
    m_ct = _re.search(r"^Content-Type\s*:\s*([^;\r\n]+)", hdr_text, _re.I | _re.M) if hdr_text else None
    if m_ct:
        ct_val = m_ct.group(1).strip().lower()
        if ct_val in ("text/html", "text/plain", "multipart/alternative"):
            content_type = ct_val
    charset = "UTF-8"
    m_cs = _re.search(r'charset\s*=\s*"?([A-Za-z0-9._-]+)"?', hdr_text, _re.I) if hdr_text else None
    if m_cs:
        charset = m_cs.group(1).strip()

    transfer_encoding = str(cfg.get("transfer_encoding") or "7bit").strip() or "7bit"

    # Resolve body
    if body_mode == "plain":
        body_html = str(cfg.get("body_text") or cfg.get("body_raw") or cfg.get("body_html") or "")
    else:
        body_html = str(cfg.get("body_html") or cfg.get("body_raw") or cfg.get("body_text") or "")

    # Resolve Subject & From Name
    subject = str(cfg.get("subject") or "").strip()
    if not subject and hdr_text:
        m_sub = _re.search(r"^Subject\s*:\s*(.+)$", hdr_text, _re.I | _re.M)
        if m_sub:
            cand = m_sub.group(1).strip()
            if cand and cand.lower() not in ("[subject]", "__subject"):
                subject = cand

    from_name = str(cfg.get("from_name") or "").strip()
    if not from_name and hdr_text:
        m_fr = _re.search(r'^From\s*:\s*"?([^"<\r\n]+?)"?\s*<', hdr_text, _re.I | _re.M)
        if m_fr:
            cand = m_fr.group(1).strip()
            if cand and "[" not in cand and "__" not in cand and "@" not in cand:
                from_name = cand

    # Resolve Redirect Domains
    raw_redirs = cfg.get("redirect_domains")
    if isinstance(raw_redirs, list):
        redir_list = [str(x or "").strip() for x in raw_redirs if str(x or "").strip()]
    elif isinstance(raw_redirs, str):
        redir_list = [x.strip() for x in raw_redirs.replace(",", "\n").splitlines() if x.strip()]
    else:
        redir_list = []
    if not redir_list and cfg.get("redirect_domain"):
        rd = str(cfg.get("redirect_domain") or "").strip()
        if rd:
            redir_list = [rd]
    redirect_domains_str = "\n".join(redir_list)

    # Resolve Link Types
    link_type = str(cfg.get("link_type") or "").strip()
    link_types = [str(x).strip().lower() for x in (cfg.get("link_types") or []) if str(x).strip()]
    link_type_combo = bool(cfg.get("link_type_combination", False))

    # Resolve Storage fields (if passed directly)
    storage_account_id = cfg.get("storage_account_id")
    try:
        storage_account_id = int(storage_account_id) if storage_account_id else None
    except (TypeError, ValueError):
        storage_account_id = None
    storage_bucket = str(cfg.get("storage_bucket") or "").strip()
    storage_object = str(cfg.get("storage_object") or "").strip()

    # Resolve Target Servers
    sids: list[int] = []
    seen_s: set[int] = set()
    for src in (server_ids or [], sf.get("server_ids") or [], cfg.get("server_ids") or []):
        if isinstance(src, list):
            for x in src:
                try:
                    n = int(x)
                except (TypeError, ValueError):
                    continue
                if n > 0 and n not in seen_s:
                    seen_s.add(n)
                    sids.append(n)
        if sids:
            break

    # Resolve VMTA Mode in Main App
    vk = str(vmta_kind or "").strip().lower()
    st = str(scope_type or "").strip().lower()
    tr = str(sf.get("transport") or "").strip().lower()
    if vk in ("oauth2-graph", "oath2-graph", "graph") or st == "office_graph" or "graph" in tr:
        default_vmta = "oath2-graph-vmtas"
    elif vk in ("oauth2", "oath2", "office", "smtp") and (vk in ("oauth2", "oath2", "office") or st in ("office", "office_smtp")):
        default_vmta = "oauth2-vmtas"
    elif st in ("office", "office_smtp"):
        default_vmta = "oauth2-vmtas"
    elif vk in ("route", "routes") or st == "route" or (
        isinstance(sf.get("vmta_types"), list)
        and [str(x).lower() for x in sf.get("vmta_types") if x] == ["route"]
    ):
        default_vmta = "routes"
    else:
        default_vmta = "default-vmtas"

    # Resolve Filter Domains (e.g. inboxed domains from the test run or pushed domains)
    fdoms: list[str] = []
    seen_fd: set[str] = set()
    for d in (filter_domains or []):
        dl = str(d or "").strip().lower()
        if dl and dl not in seen_fd:
            seen_fd.add(dl)
            fdoms.append(dl)

    offer_id = cfg.get("offer_id")
    try:
        offer_id = int(offer_id) if offer_id else None
    except (TypeError, ValueError):
        offer_id = None
    net_id = cfg.get("affiliate_network_id") or cfg.get("network_id")
    try:
        net_id = int(net_id) if net_id else None
    except (TypeError, ValueError):
        net_id = None

    main_cfg = {
        "custom_headers": hdr_text,
        "from_header": return_path,
        "content_type": content_type,
        "charset": charset,
        "transfer_encoding": transfer_encoding,
        "subject": subject,
        "from_name": from_name,
        "network_id": net_id,
        "track_queue": link_type or "routing",
        "link_type": link_type or "routing",
        "link_types": link_types,
        "link_type_combination": link_type_combo,
        "redirect_domains": redirect_domains_str,
        "redirect_combination": bool(cfg.get("redirect_combination", False)),
        "placeholder_groups": [
            {
                "rotation": max(1, int(g.get("rotation") or 1)),
                "combination": bool(g.get("combination")),
                "values": "\n".join(g.get("values") or []) if isinstance(g.get("values"), list) else str(g.get("values") or ""),
            }
            for g in (cfg.get("placeholder_groups") or [])
            if isinstance(g, dict)
        ],
        "storage_account_id": storage_account_id,
        "storage_bucket": storage_bucket,
        "storage_object": storage_object,
        "server_ids": sids,
        "default_vmta": default_vmta,
        "filter_type": "contains" if fdoms else "",
        "filter_query": "\n".join(fdoms),
        "filter_values": fdoms,
    }

    return {
        "process_type": "pulse_draft",
        "label": label or "PMTA Pulse Config",
        "offer_id": offer_id,
        "subject": subject,
        "from_name": from_name,
        "body_html": body_html,
        "config": main_cfg,
    }


@api_bp.post("/send-to-main-app")
@login_required
def api_send_config_to_main_app():
    """Stash a PMTA Pulse tested config (from a run_id or live editor) into Main App Send Page."""
    import os
    import requests

    data = request.get_json(silent=True) or {}
    run_id = int(data.get("run_id") or 0) if str(data.get("run_id") or "").isdigit() else 0
    header_variant = sanitize_str(data.get("header_variant") or "", 120)
    vmta_kind = sanitize_str(data.get("vmta_kind") or "", 32)
    req_server_ids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
    req_filter_domains = [str(x).strip().lower() for x in (data.get("filter_domains") or []) if str(x).strip()]
    use_inboxed_filter = bool(data.get("use_inboxed_filter", True))
    only_inboxed_redirects = bool(data.get("only_inboxed_redirects", use_inboxed_filter))
    only_inboxed_return_paths = bool(data.get("only_inboxed_return_paths", only_inboxed_redirects))
    stripped_spam_redirects = 0
    stripped_spam_return_paths = 0

    label = sanitize_str(data.get("label") or "", 200)
    scope_type = sanitize_str(data.get("scope_type") or "", 40)
    scope_filter: dict = {}
    raw_cfg: dict = {}

    if run_id > 0:
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    "SELECT id, run_uid, name, scope_type, scope_filter, config FROM test_runs WHERE id = %s",
                    (run_id,),
                )
                run_row = cur.fetchone()
                if not run_row:
                    return jsonify({"ok": False, "error": f"Test run #{run_id} not found"}), 404
                raw_cfg = run_row["config"] if isinstance(run_row.get("config"), dict) else {}
                scope_type = scope_type or str(run_row.get("scope_type") or "")
                scope_filter = run_row["scope_filter"] if isinstance(run_row.get("scope_filter"), dict) else {}
                if not label:
                    uid = str(run_row.get("run_uid") or f"#{run_id}")
                    rname = str(run_row.get("name") or "").strip()
                    label = f"{uid} — {rname}" if rname else f"Run {uid}"
                # Collect server_ids & inboxed domains from actual run items
                cur.execute(
                    """
                    SELECT DISTINCT
                        test_uid,
                        server_id,
                        COALESCE(sending_ip, '') AS sending_ip,
                        CASE
                            WHEN COALESCE(sending_domain, '') <> '' AND LOWER(sending_domain) <> 'pmta-test.local' THEN LOWER(sending_domain)
                            WHEN POSITION('@' IN COALESCE(smtp_user, '')) > 0 THEN LOWER(SPLIT_PART(smtp_user, '@', 2))
                            ELSE ''
                        END AS dom,
                        LOWER(TRIM(COALESCE(redirect_domain, ''))) AS redir,
                        status
                    FROM test_items
                    WHERE run_id = %s
                    """,
                    (run_id,),
                )
                item_rows = cur.fetchall() or []
                is_pmta_scope = scope_type.lower() not in ("office", "office_graph")
                if not req_server_ids and use_inboxed_filter and is_pmta_scope:
                    inb_srvs = sorted({
                        int(r["server_id"]) for r in item_rows
                        if str(r.get("status") or "").lower() in ("delivered_inbox", "inbox") and r.get("server_id")
                    })
                    if inb_srvs:
                        req_server_ids = inb_srvs
                if not req_server_ids and not scope_filter.get("server_ids"):
                    req_server_ids = sorted({int(r["server_id"]) for r in item_rows if r.get("server_id")})
                if not req_filter_domains and use_inboxed_filter:
                    inb = sorted({
                        str(r["dom"] or (r.get("sending_ip") if is_pmta_scope else "")) for r in item_rows
                        if str(r.get("status") or "").lower() in ("delivered_inbox", "inbox")
                        and (r.get("dom") or (is_pmta_scope and r.get("sending_ip")))
                    })
                    if inb:
                        req_filter_domains = inb
                if only_inboxed_redirects:
                    tested_redirs = sorted({str(r["redir"]) for r in item_rows if r.get("redir")})
                    inb_redirs = sorted({
                        str(r["redir"]) for r in item_rows
                        if str(r.get("status") or "").lower() in ("delivered_inbox", "inbox") and r.get("redir")
                    })
                    if tested_redirs and inb_redirs:
                        stripped_spam_redirects = max(0, len(tested_redirs) - len(inb_redirs))
                        raw_cfg = dict(raw_cfg)
                        raw_cfg["redirect_domains"] = inb_redirs
                if only_inboxed_return_paths:
                    rp_slot = _detect_return_path_placeholder_slot(raw_cfg)
                    iph_map = raw_cfg.get("_item_placeholders") if isinstance(raw_cfg.get("_item_placeholders"), dict) else {}
                    if rp_slot and iph_map:
                        slot_k = str(rp_slot)
                        tested_rps: list[str] = []
                        seen_trp: set[str] = set()
                        inb_rp_set: set[str] = set()
                        for r in item_rows:
                            pv = iph_map.get(str(r.get("test_uid") or ""))
                            if not isinstance(pv, dict):
                                continue
                            val = str(pv.get(slot_k) or "").strip()
                            if not val:
                                continue
                            if val not in seen_trp:
                                seen_trp.add(val)
                                tested_rps.append(val)
                            if str(r.get("status") or "").lower() in ("delivered_inbox", "inbox"):
                                inb_rp_set.add(val)
                        inb_rps = [v for v in tested_rps if v in inb_rp_set]
                        if tested_rps and inb_rps:
                            stripped_spam_return_paths = max(0, len(tested_rps) - len(inb_rps))
                            raw_cfg = dict(raw_cfg)
                            new_groups = []
                            for idx_g, g in enumerate(raw_cfg.get("placeholder_groups") or []):
                                if not isinstance(g, dict):
                                    continue
                                g_copy = dict(g)
                                g_idx = int(g_copy.get("index") or (idx_g + 1))
                                if g_idx == rp_slot:
                                    g_copy["values"] = list(inb_rps)
                                new_groups.append(g_copy)
                            if new_groups:
                                raw_cfg["placeholder_groups"] = new_groups
    else:
        raw_cfg = data.get("config") if isinstance(data.get("config"), dict) else {}
        if not raw_cfg:
            return jsonify({"ok": False, "error": "Provide either run_id or config"}), 400
        if not label:
            label = "PMTA Pulse Editor Config"

    payload = _pulse_config_to_main_send_draft(
        raw_cfg,
        label=label,
        scope_type=scope_type,
        scope_filter=scope_filter,
        server_ids=req_server_ids,
        filter_domains=req_filter_domains,
        header_variant=header_variant,
        vmta_kind=vmta_kind,
    )

    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(
            f"{base}/api/jm/internal/send-draft",
            json={"source": "pmta_pulse", "label": payload["label"], "payload": payload},
            headers=headers,
            timeout=25,
        )
        try:
            body = resp.json()
        except Exception:
            body = {"ok": False, "error": resp.text[:300] or f"HTTP {resp.status_code}"}
        if resp.status_code >= 400 or not body.get("draft_id"):
            return jsonify({"ok": False, "error": body.get("error") or f"Main app error (HTTP {resp.status_code})"}), max(400, resp.status_code)
        mcfg = payload["config"]
        return jsonify({
            "ok": True,
            "draft_id": body["draft_id"],
            "label": payload["label"],
            "main_app_public_url": (os.getenv("MAIN_APP_PUBLIC_URL", "").strip() or "https://aurasmartmail.site").rstrip("/"),
            "summary": {
                "has_headers": bool(mcfg.get("custom_headers")),
                "has_body": bool(payload.get("body_html")),
                "has_subject": bool(payload.get("subject")),
                "offer_id": payload.get("offer_id"),
                "server_count": len(mcfg.get("server_ids") or []),
                "redirect_count": len([x for x in str(mcfg.get("redirect_domains") or "").splitlines() if x.strip()]),
                "stripped_spam_redirects": stripped_spam_redirects,
                "stripped_spam_return_paths": stripped_spam_return_paths,
                "only_inboxed_redirects": only_inboxed_redirects,
                "filter_domain_count": len(mcfg.get("filter_values") or []),
                "vmta_mode": mcfg.get("default_vmta"),
            },
        })
    except Exception as exc:
        log.exception("Send tested config to Main App failed")
        return jsonify({"ok": False, "error": str(exc)[:300]}), 500


@api_bp.get("/office-outbound-radar")
@login_required
def api_office_outbound_radar():
    from app.discovery import get_office_outbound_radar
    items = get_office_outbound_radar()
    return jsonify({"ok": True, "accounts": items})


@api_bp.get("/internal/office-health")
def internal_office_health_bridge():
    """Return latest PMTA Pulse office_health_checks for Main App Enterprise Account Health Agent."""
    if not _verify_main_app_bridge():
        return jsonify({"ok": False, "error": "Unauthorized"}), 403
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT DISTINCT ON (account_id)
                    account_id, account_name, overall_status, graph_ok, org_name,
                    users_total, domains_total, domains_healthy, domains_incomplete,
                    domains_pending, licenses_total, licenses_used, licenses_available,
                    smtp_vmtas_active, recent_test_success_rate, issues_json, checked_at
                FROM office_health_checks
                ORDER BY account_id, checked_at DESC
                """
            )
            checks = rows_to_list(cur.fetchall())
    return jsonify({"ok": True, "checks": checks})


# ── ISP Placement History Heatmap & ISP Spotlight (Domains + TLD Extensions) ──

_TWO_PART_TLDS = frozenset({
    "co.uk", "org.uk", "ac.uk", "gov.uk",
    "com.au", "net.au", "org.au", "edu.au",
    "co.nz", "net.nz", "org.nz",
    "com.br", "com.mx", "co.jp", "co.za", "com.tr", "com.ar", "co.in", "com.cn",
})


def _extract_domain_ext(domain: str) -> str:
    d = str(domain or "").strip().lower().strip(".")
    if not d or "." not in d:
        return ""
    if "://" in d:
        d = d.split("://", 1)[1].split("/", 1)[0]
    d = d.split(":", 1)[0].strip(".")
    parts = [p for p in d.split(".") if p]
    if len(parts) < 2:
        return ""
    if len(parts) >= 3:
        tail2 = f"{parts[-2]}.{parts[-1]}"
        if tail2 in _TWO_PART_TLDS:
            return "." + tail2
    return "." + parts[-1]


def _clean_dom_name(raw: str) -> str:
    d = str(raw or "").strip().lower()
    if "://" in d:
        d = d.split("://", 1)[1]
    d = d.split("/", 1)[0].split(":", 1)[0].strip(".")
    return d


@api_bp.get("/analytics/isp-heatmap")
@login_required
def api_analytics_isp_heatmap():
    days = max(1, min(int(request.args.get("days") or 30), 180))
    group_by = str(request.args.get("group_by") or "redirects").strip().lower()
    if group_by not in ("redirects", "senders", "from_ext", "redir_ext", "servers"):
        group_by = "redirects"
    isp_filter = str(request.args.get("isp") or "").strip().lower()
    _force_hm = _is_truthy_arg(request.args.get("refresh"))
    _hm_key = ("isp_hm", days, group_by, isp_filter)
    if not _force_hm:
        _hmc = _pulse_cache_get(_hm_key, 30.0)
        if _hmc is not None:
            return jsonify(_hmc)

    isp_expr = """LOWER(TRIM(CASE
        WHEN POSITION('@' IN COALESCE(destination_email, '')) > 0 THEN SPLIT_PART(destination_email, '@', 2)
        WHEN COALESCE(destination_provider, '') <> '' THEN destination_provider
        ELSE 'other'
    END))"""

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT
                    {isp_expr} AS isp,
                    LOWER(TRIM(COALESCE(redirect_domain, ''))) AS redir_dom,
                    LOWER(TRIM(CASE
                        WHEN COALESCE(sending_domain, '') <> '' THEN sending_domain
                        WHEN POSITION('@' IN COALESCE(smtp_user, '')) > 0 THEN SPLIT_PART(smtp_user, '@', 2)
                        ELSE ''
                    END)) AS from_dom,
                    COALESCE(NULLIF(TRIM(server_name), ''), NULLIF(TRIM(server_ip), ''), 'Server #' || COALESCE(server_id::text, '?')) AS srv_lbl,
                    status,
                    CASE
                        WHEN (mailbox_evidence->>'scl') ~ '^-?[0-9]+([.][0-9]+)?$'
                        THEN (mailbox_evidence->>'scl')::numeric
                        ELSE NULL
                    END AS scl_val,
                    created_at
                FROM test_items
                WHERE created_at >= NOW() - (%s * INTERVAL '1 day')
                  AND status IN ('delivered_inbox', 'delivered_spam')
                ORDER BY id DESC
                LIMIT 25000
                """,
                (days,),
            )
            items = cur.fetchall() or []

    # Collect all available ISPs first (so dropdown always shows every active ISP)
    isp_totals_all: dict[str, int] = {}
    for r in items:
        isp = str(r.get("isp") or "other").strip()
        isp_totals_all[isp] = isp_totals_all.get(isp, 0) + 1
    all_isps_sorted = [k for k, _ in sorted(isp_totals_all.items(), key=lambda kv: (-kv[1], kv[0]))[:20]]

    # If a specific ISP is selected, build the 4-board ISP Spotlight!
    if isp_filter and isp_filter != "all":
        isp_items = [r for r in items if str(r.get("isp") or "").strip().lower() == isp_filter]

        def _rank_bucket(rows_src, key_fn, track_distinct_dom=False):
            acc: dict[str, dict[str, Any]] = {}
            for r in rows_src:
                k, dom_for_set = key_fn(r)
                if not k:
                    continue
                rec = acc.setdefault(k, {
                    "name": k, "inbox": 0, "spam": 0, "total": 0,
                    "scl_sum": 0.0, "scl_cnt": 0, "last_at": None, "domains": set(),
                })
                rec["total"] += 1
                if r.get("status") == "delivered_inbox":
                    rec["inbox"] += 1
                else:
                    rec["spam"] += 1
                if r.get("scl_val") is not None:
                    rec["scl_sum"] += float(r["scl_val"])
                    rec["scl_cnt"] += 1
                cat = r.get("created_at")
                if cat and (rec["last_at"] is None or cat > rec["last_at"]):
                    rec["last_at"] = cat
                if track_distinct_dom and dom_for_set:
                    rec["domains"].add(dom_for_set)
            out = []
            for rec in acc.values():
                pct = round((rec["inbox"] / max(1, rec["total"])) * 100.0, 1)
                out.append({
                    "name": rec["name"],
                    "inbox": rec["inbox"],
                    "spam": rec["spam"],
                    "total": rec["total"],
                    "pct": pct,
                    "avg_scl": round(rec["scl_sum"] / rec["scl_cnt"], 1) if rec["scl_cnt"] > 0 else None,
                    "domains_tested": len(rec["domains"]) if track_distinct_dom else 1,
                    "last_at": rec["last_at"].isoformat() if rec["last_at"] else "",
                })
            # Rank best first: highest inbox %, then highest inbox count, then lowest spam!
            out.sort(key=lambda x: (-x["pct"], -x["inbox"], x["spam"], x["name"]))
            return out[:50]

        best_from_domains = _rank_bucket(isp_items, lambda r: (_clean_dom_name(r.get("from_dom") or ""), ""))
        best_redirect_domains = _rank_bucket(isp_items, lambda r: (_clean_dom_name(r.get("redir_dom") or ""), ""))
        best_from_exts = _rank_bucket(
            isp_items,
            lambda r: (_extract_domain_ext(r.get("from_dom") or ""), _clean_dom_name(r.get("from_dom") or "")),
            track_distinct_dom=True,
        )
        best_redirect_exts = _rank_bucket(
            isp_items,
            lambda r: (_extract_domain_ext(r.get("redir_dom") or ""), _clean_dom_name(r.get("redir_dom") or "")),
            track_distinct_dom=True,
        )

        tot_i = sum(1 for r in isp_items if r.get("status") == "delivered_inbox")
        tot_s = len(isp_items) - tot_i
        scls = [float(r["scl_val"]) for r in isp_items if r.get("scl_val") is not None]
        return _cached_jsonify(_hm_key, {
            "ok": True,
            "mode": "isp_spotlight",
            "isp": isp_filter,
            "days": days,
            "isps": all_isps_sorted,
            "isp_summary": {
                "total": len(isp_items),
                "inbox": tot_i,
                "spam": tot_s,
                "inbox_pct": round((tot_i / max(1, len(isp_items))) * 100.0, 1) if isp_items else 0.0,
                "avg_scl": round(sum(scls) / len(scls), 1) if scls else None,
            },
            "best_from_domains": best_from_domains,
            "best_redirect_domains": best_redirect_domains,
            "best_from_exts": best_from_exts,
            "best_redirect_exts": best_redirect_exts,
        })

    # Otherwise build All-ISPs Matrix for the chosen group_by
    ent_map: dict[str, dict[str, Any]] = {}
    for r in items:
        isp = str(r.get("isp") or "other").strip()
        if group_by == "redirects":
            ent = _clean_dom_name(r.get("redir_dom") or "")
        elif group_by == "senders":
            ent = _clean_dom_name(r.get("from_dom") or "")
        elif group_by == "from_ext":
            ent = _extract_domain_ext(r.get("from_dom") or "")
        elif group_by == "redir_ext":
            ent = _extract_domain_ext(r.get("redir_dom") or "")
        else:
            ent = str(r.get("srv_lbl") or "").strip()
        if not ent:
            continue

        rec = ent_map.setdefault(ent, {"entity": ent, "total": 0, "inbox": 0, "spam": 0, "cells": {}})
        rec["total"] += 1
        is_inb = r.get("status") == "delivered_inbox"
        if is_inb:
            rec["inbox"] += 1
        else:
            rec["spam"] += 1

        c = rec["cells"].setdefault(isp, {"inbox": 0, "spam": 0, "total": 0, "scl_sum": 0.0, "scl_cnt": 0, "last_at": None})
        c["total"] += 1
        if is_inb:
            c["inbox"] += 1
        else:
            c["spam"] += 1
        if r.get("scl_val") is not None:
            c["scl_sum"] += float(r["scl_val"])
            c["scl_cnt"] += 1
        cat = r.get("created_at")
        if cat and (c["last_at"] is None or cat > c["last_at"]):
            c["last_at"] = cat

    isps_cols = all_isps_sorted[:12]
    rows_out = []
    for rec in sorted(ent_map.values(), key=lambda x: (-x["total"], -(x["inbox"] / max(1, x["total"])), x["entity"]))[:60]:
        cells_clean = {}
        for k_isp, c in rec["cells"].items():
            cells_clean[k_isp] = {
                "inbox": c["inbox"],
                "spam": c["spam"],
                "total": c["total"],
                "pct": round((c["inbox"] / max(1, c["total"])) * 100.0, 1),
                "avg_scl": round(c["scl_sum"] / c["scl_cnt"], 1) if c["scl_cnt"] > 0 else None,
                "last_at": c["last_at"].isoformat() if c["last_at"] else "",
            }
        rows_out.append({
            "entity": rec["entity"],
            "total": rec["total"],
            "inbox": rec["inbox"],
            "spam": rec["spam"],
            "overall_pct": round((rec["inbox"] / max(1, rec["total"])) * 100.0, 1),
            "cells": cells_clean,
        })

    return _cached_jsonify(_hm_key, {
        "ok": True,
        "mode": "matrix",
        "days": days,
        "group_by": group_by,
        "isps": isps_cols,
        "all_isps": all_isps_sorted,
        "rows": rows_out,
    })


@api_bp.get("/spy-draft/<draft_id>")
@login_required
def api_get_spy_draft(draft_id: str):
    """Fetch a cloned Competitor Spy creative stashed in Main App send_page_drafts."""
    import requests
    did = re.sub(r"[^a-zA-Z0-9_-]", "", str(draft_id or "").strip())[:40]
    if not did:
        return jsonify({"ok": False, "error": "Invalid draft ID"}), 400
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.get(f"{base}/api/jm/internal/send-draft/{did}", headers=headers, timeout=20)
        body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {"ok": False, "error": resp.text[:250]}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), resp.status_code
        return jsonify(body)
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502

from app.pulse_raw_inspect import register_pulse_inspect_routes
register_pulse_inspect_routes(api_bp)

from app.pulse_mailbox_viewer import register_pulse_mailbox_viewer_routes
register_pulse_mailbox_viewer_routes(api_bp)


# ── Live PowerMTA Queue Errors & Quick Actions (Split View) ──────────────────

@api_bp.get("/pmta/monitor/<int:server_id>/queue-errors")
@login_required
def api_pmta_monitor_queue_errors(server_id: int):
    from app.pmta_monitor_proxy import fetch_queue_errors
    dom = str(request.args.get("domain") or "").strip().lower()
    return jsonify(fetch_queue_errors(server_id, dom))


@api_bp.post("/pmta/monitor/<int:server_id>/queue-action")
@admin_required
def api_pmta_monitor_queue_action(server_id: int):
    from app.pmta_monitor_proxy import run_queue_action
    data = request.get_json(silent=True) or {}
    res = run_queue_action(
        server_id,
        str(data.get("action") or ""),
        str(data.get("domain") or ""),
        str(data.get("vmta") or "*"),
    )
    return jsonify(res), (200 if res.get("ok") else 400)


@api_bp.post("/pmta/actions")
@admin_required
def api_pmta_execute_actions():
    """Execute PowerMTA commands (Clean/Resume/Pause/Schedule/Restart/Stop/Reload/Reset) via Main App internal bridge."""
    data = request.get_json(silent=True) or {}
    server_ids = data.get("servers") or data.get("server_ids") or []
    action = str(data.get("action") or "").strip().lower()
    if not server_ids or not action:
        return jsonify({"ok": False, "error": "Servers and action required"}), 400
    payload = {
        "servers": [int(x) for x in server_ids if str(x).strip().isdigit()],
        "action": action,
        "target": str(data.get("target") or "all").strip(),
        "queues": str(data.get("queues") or "").strip(),
        "schedule_times": int(data.get("schedule_times") or 1),
        "schedule_period": int(data.get("schedule_period") or 100),
        "vmtas": data.get("vmtas") or [],
        "user_id": session.get("user_id"),
    }
    try:
        base, headers = _main_app_bridge_cfg()
        resp = requests.post(f"{base}/api/jm/internal/pmta/actions", json=payload, headers=headers, timeout=120)
        body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {"error": resp.text[:300]}
        if resp.status_code >= 400:
            return jsonify({"ok": False, "error": body.get("error") or f"HTTP {resp.status_code}"}), resp.status_code
        return jsonify(body)
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:260]}), 502


try:
    from app.cf_domains_popup import register_cf_popup_routes as _register_cf_popup_routes

    _register_cf_popup_routes(api_bp)
except Exception as _exc:
    log.warning("Could not register Cloudflare Domains Popup routes: %s", _exc)
