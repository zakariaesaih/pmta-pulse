"""Security helpers: Fernet encryption, scrypt password hashing, auth & headers."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import json
import os
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict
from functools import wraps
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from flask import jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from app.config import (
    APP_ENCRYPTION_KEY,
    LOGIN_LOCKOUT_SECONDS,
    LOGIN_MAX_ATTEMPTS,
    SOURCE_ENCRYPTION_KEY,
)


def _fernet_from_key(raw_key: str) -> Fernet:
    digest = hashlib.sha256(str(raw_key or "").encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_app_secret(value: str) -> str:
    if not value:
        return ""
    return _fernet_from_key(APP_ENCRYPTION_KEY).encrypt(str(value).encode("utf-8")).decode("utf-8")


def decrypt_app_secret(value: str) -> str:
    if not value:
        return ""
    try:
        return _fernet_from_key(APP_ENCRYPTION_KEY).decrypt(str(value).encode("utf-8")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def decrypt_source_secret(value: str) -> str:
    """Decrypt Fernet-encrypted secrets from read-only mailflow_jm DB (never logged)."""
    if not value or not SOURCE_ENCRYPTION_KEY:
        return ""
    try:
        return _fernet_from_key(SOURCE_ENCRYPTION_KEY).decrypt(str(value).encode("utf-8")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def hash_password(password: str) -> str:
    return generate_password_hash(password, method="scrypt")


def verify_password(password_hash: str, password: str) -> bool:
    if not password_hash or not password:
        return False
    return check_password_hash(password_hash, password)


_login_attempts: dict[str, list[float]] = defaultdict(list)


def check_rate_limit(key: str) -> tuple[bool, int]:
    now = time.time()
    recent = [t for t in _login_attempts[key] if now - t < LOGIN_LOCKOUT_SECONDS]
    _login_attempts[key] = recent
    if len(recent) >= LOGIN_MAX_ATTEMPTS:
        wait = int(LOGIN_LOCKOUT_SECONDS - (now - recent[0]))
        return False, max(wait, 1)
    return True, 0


def record_failed_login(key: str) -> None:
    _login_attempts[key].append(time.time())


def clear_login_attempts(key: str) -> None:
    _login_attempts.pop(key, None)


_MAIN_AUTH_BASE_URL = (os.getenv("MAIN_APP_INTERNAL_URL") or "http://mailflow-jm-mailflow-jm-1:5000").rstrip("/")
_main_session_cache_lock = threading.Lock()
_main_session_cache: dict[tuple[str, int], tuple[float, bool, dict | None]] = {}
_MAIN_SESSION_CACHE_TTL = 10.0


def _main_internal_bridge_key() -> str:
    explicit = str(os.getenv("MAIN_APP_INTERNAL_KEY") or "").strip()
    if explicit:
        return explicit
    key_src = str(SOURCE_ENCRYPTION_KEY or "").strip()
    if not key_src:
        return ""
    return hmac.new(key_src.encode("utf-8"), b"pmta-pulse-internal-bridge", hashlib.sha256).hexdigest()


def main_app_auth_post(path: str, payload: dict[str, Any], timeout: float = 12.0) -> tuple[int, dict[str, Any]]:
    bridge_key = _main_internal_bridge_key()
    if not bridge_key:
        return 503, {"ok": False, "error": "Main App authentication bridge key is not configured."}
    url = f"{_MAIN_AUTH_BASE_URL}/api/jm/internal/auth{path}"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Internal-Key": bridge_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return int(resp.status), json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        try:
            raw = exc.read().decode("utf-8", errors="replace")
            data = json.loads(raw) if raw else {}
        except Exception:
            data = {"ok": False, "error": f"Authentication error ({exc.code})"}
        return int(exc.code), data if isinstance(data, dict) else {"ok": False, "error": str(data)}
    except Exception as exc:
        return 503, {"ok": False, "error": f"Cannot reach Aura Mailer authentication service: {exc}"}


def invalidate_main_session_cache(email: str | None = None) -> None:
    with _main_session_cache_lock:
        if not email:
            _main_session_cache.clear()
            return
        low = email.strip().lower()
        for k in [k for k in _main_session_cache if k[0] == low]:
            _main_session_cache.pop(k, None)


def is_main_session_valid(email: str, session_epoch: int) -> tuple[bool, dict | None]:
    low = str(email or "").strip().lower()
    if not low:
        return False, None
    ep = int(session_epoch or 0)
    now = time.monotonic()
    ck = (low, ep)
    with _main_session_cache_lock:
        hit = _main_session_cache.get(ck)
        if hit and hit[0] > now:
            return hit[1], (dict(hit[2]) if hit[2] else None)
    status_code, data = main_app_auth_post("/check-user", {"email": low, "session_epoch": ep}, timeout=5.0)
    if status_code == 200 and data.get("ok"):
        valid = bool(data.get("active")) and bool(data.get("epoch_valid"))
        u = data.get("user") if isinstance(data.get("user"), dict) else None
        ttl = _MAIN_SESSION_CACHE_TTL if valid else 2.0
        with _main_session_cache_lock:
            _main_session_cache[ck] = (now + ttl, valid, dict(u) if u else None)
        return valid, u
    # Transient Gunicorn HUP reload grace for already-established sessions (3s cache)
    with _main_session_cache_lock:
        _main_session_cache[ck] = (now + 3.0, True, None)
    return True, None


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not session.get("user_id"):
            return jsonify({"ok": False, "error": "Authentication required"}), 401
        email = str(session.get("user_email") or "").strip().lower()
        try:
            epoch = int(session.get("main_session_epoch") or 0)
        except (TypeError, ValueError):
            epoch = 0
        if not email:
            session.clear()
            return jsonify({"ok": False, "error": "Authentication required"}), 401
        valid, fresh_u = is_main_session_valid(email, epoch)
        if not valid:
            session.clear()
            return jsonify({"ok": False, "error": "Session expired or account disabled. Please sign in again."}), 401
        if isinstance(fresh_u, dict) and fresh_u.get("role"):
            session["user_role"] = str(fresh_u["role"])
        return fn(*args, **kwargs)
    return wrapper


def admin_required(fn):
    @login_required
    @wraps(fn)
    def wrapper(*args, **kwargs):
        role = str(session.get("user_role") or "").strip().lower()
        if role != "admin":
            return jsonify({"ok": False, "error": "Administrator permissions required"}), 403
        return fn(*args, **kwargs)
    return wrapper


_CSRF_EXEMPT_PATHS = frozenset({
    "/api/auth/login",
    "/api/auth/logout",
    "/api/auth/2fa/verify",
    "/api/auth/2fa/poll",
    "/api/auth/2fa/resend",
    "/api/auth/2fa/setup-login/send",
    "/api/auth/2fa/setup-login/confirm",
})


def is_https_request() -> bool:
    proto = (request.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
    return bool(request.is_secure or proto == "https")


def ensure_csrf_token(force_new: bool = False) -> str:
    tok = session.get("csrf_token")
    if force_new or not tok or not isinstance(tok, str) or len(tok) < 32:
        tok = secrets.token_urlsafe(32)
        session["csrf_token"] = tok
    return tok


def _is_same_origin_browser_req() -> bool:
    from urllib.parse import urlparse as _up
    host = (request.host or "").strip().lower()
    if not host:
        return False
    sfs = (request.headers.get("Sec-Fetch-Site") or "").strip().lower()
    if sfs and sfs not in ("same-origin", "none"):
        return False
    origin = (request.headers.get("Origin") or "").strip()
    if origin:
        return (_up(origin).netloc or "").strip().lower() == host
    ref = (request.headers.get("Referer") or "").strip()
    if ref:
        return (_up(ref).netloc or "").strip().lower() == host
    return False


def verify_csrf_before_request():
    path = request.path or ""
    if path.startswith("/pmta/monitor/"):
        if not session.get("user_id"):
            return None
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            if not _is_same_origin_browser_req():
                return jsonify({"ok": False, "error": "Cross-site request blocked on PMTA monitor"}), 403
        elif request.method == "GET" and request.query_string:
            sfs = (request.headers.get("Sec-Fetch-Site") or "").strip().lower()
            if sfs and sfs not in ("same-origin", "none"):
                return jsonify({"ok": False, "error": "Cross-site command blocked on PMTA monitor"}), 403
        return None
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return None
    if not path.startswith("/api/"):
        return None
    if path in _CSRF_EXEMPT_PATHS or path.startswith("/api/internal/"):
        return None
    if not session.get("user_id"):
        return None
    expected = str(session.get("csrf_token") or "")
    provided = str(request.headers.get("X-CSRF-Token") or "").strip()
    if not expected or not provided or not hmac.compare_digest(expected, provided):
        return jsonify({"ok": False, "error": "Invalid or missing CSRF token"}), 403
    return None


def apply_security_headers(response):
    if request.path.startswith("/pmta/monitor/"):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline' 'unsafe-eval'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; "
            "connect-src 'self'; frame-src 'self'; "
            "frame-ancestors 'self'"
        )
        if is_https_request():
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        return response
    if request.path.startswith("/api/mailboxes/viewer/") and request.path.endswith("/preview"):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        allow_img = str(request.args.get("images") or "1").strip().lower() not in ("0", "false", "no")
        img_csp = "img-src 'self' data: blob: https: http:; media-src https: http: data:;" if allow_img else "img-src 'self' data: blob:; media-src 'none';"
        response.headers["Content-Security-Policy"] = (
            "default-src 'none'; "
            "style-src 'self' 'unsafe-inline' https: http: data:; "
            "font-src 'self' data: https: http:; "
            f"{img_csp} "
            "frame-ancestors 'self'"
        )
        if is_https_request():
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        return response
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob: https: http:; "
        "connect-src 'self'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'none'"
    )
    if is_https_request():
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


def sanitize_str(value: Any, max_len: int = 500) -> str:
    if value is None:
        return ""
    return str(value).strip()[:max_len]


def mask_secret_in_text(text: str, secrets_list: list[str] | None = None) -> str:
    out = str(text or "")
    for sec in secrets_list or []:
        if sec and len(sec) >= 4:
            out = out.replace(sec, "***REDACTED***")
    return out
