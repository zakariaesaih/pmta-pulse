"""
PMTA Pulse Test — Full Live IMAP Mailbox Viewer Endpoints (/api/mailboxes/viewer/*).

Reuses PMTA Pulse's `test_mailboxes` credentials (Fernet-encrypted via `decrypt_app_secret`)
and inherits any residential proxy assignment from the Main App's shared PostgreSQL DB
via `pulse_raw_inspect._resolve_mailbox_and_proxy()`.

Exposes on `api_bp` (all `@login_required`):
  - GET  /api/mailboxes/viewer/accounts
  - GET  /api/mailboxes/viewer/accounts/<int:mb_id>/folders
  - GET  /api/mailboxes/viewer/accounts/<int:mb_id>/messages
  - GET  /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>
  - GET  /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/preview
  - GET  /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/raw
  - GET  /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/attachments/<int:part_idx>
  - POST /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/flags
  - POST /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/archive
  - POST /api/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/delete
"""

from __future__ import annotations

import base64
import email
import html as _html_mod
import imaplib
import logging
import re
import ssl
import threading
import time
from collections import OrderedDict
from typing import Any

import psycopg2.extras
from flask import Response, jsonify, request

from app.db import get_app_conn, get_source_conn
from app.imap_proxy import (
    ProxyAuthError,
    ProxyConnectionError,
    ProxyError,
    open_imap_with_optional_proxy,
    open_pop3_with_optional_proxy,
)
from app.pulse_raw_inspect import _decode_hdr, _parse_raw_email, _resolve_mailbox_and_proxy
from app.security import decrypt_app_secret, login_required

log = logging.getLogger("pulse_mailbox_viewer")

import hashlib as _hashlib
import json as _json
import os as _os
import tempfile as _tempfile

_RAW_CACHE: OrderedDict[tuple[int, str, str], tuple[float, bytes]] = OrderedDict()
_CACHE_LOCK = threading.Lock()
_CACHE_TTL = 900.0
_CACHE_MAX = 64
_DISK_CACHE_DIR = "/tmp/aura_imap_cache_pulse"
_FOLDER_CACHE: dict[int, tuple[float, list[dict[str, Any]]]] = {}
_FOLDER_CACHE_TTL = 120.0

try:
    _os.makedirs(_DISK_CACHE_DIR, mode=0o700, exist_ok=True)
except Exception:
    pass


def _disk_raw_path(mb_id: int, folder: str, uid: str) -> str:
    fh = _hashlib.sha1(str(folder).encode("utf-8", "ignore")).hexdigest()[:12]
    safe_u = re.sub(r"[^0-9A-Za-z._-]", "_", str(uid))[:48]
    return _os.path.join(_DISK_CACHE_DIR, f"raw_{int(mb_id)}_{fh}_{safe_u}.eml")


def _disk_folders_path(mb_id: int) -> str:
    return _os.path.join(_DISK_CACHE_DIR, f"folders_{int(mb_id)}.json")


def _prune_disk_cache_lazy() -> None:
    try:
        entries = [
            (_os.path.getmtime(p), p)
            for p in (_os.path.join(_DISK_CACHE_DIR, n) for n in _os.listdir(_DISK_CACHE_DIR))
            if _os.path.isfile(p)
        ]
        if len(entries) <= 180:
            return
        entries.sort()
        for _, p in entries[: len(entries) - 120]:
            try:
                _os.unlink(p)
            except Exception:
                pass
    except Exception:
        pass


def _cache_get(mb_id: int, folder: str, uid: str) -> bytes | None:
    key = (int(mb_id), str(folder), str(uid))
    now = time.monotonic()
    with _CACHE_LOCK:
        ent = _RAW_CACHE.get(key)
        if ent:
            ts, data = ent
            if now - ts <= _CACHE_TTL:
                _RAW_CACHE.move_to_end(key)
                return data
            _RAW_CACHE.pop(key, None)
    dp = _disk_raw_path(mb_id, folder, uid)
    try:
        st = _os.stat(dp)
        if time.time() - st.st_mtime <= _CACHE_TTL:
            with open(dp, "rb") as f:
                data = f.read()
            if data:
                with _CACHE_LOCK:
                    _RAW_CACHE[key] = (now, data)
                    _RAW_CACHE.move_to_end(key)
                    while len(_RAW_CACHE) > _CACHE_MAX:
                        _RAW_CACHE.popitem(last=False)
                return data
    except Exception:
        pass
    return None


def _cache_put(mb_id: int, folder: str, uid: str, raw_b: bytes) -> None:
    if not raw_b or len(raw_b) > 15 * 1024 * 1024:
        return
    key = (int(mb_id), str(folder), str(uid))
    with _CACHE_LOCK:
        _RAW_CACHE[key] = (time.monotonic(), raw_b)
        _RAW_CACHE.move_to_end(key)
        while len(_RAW_CACHE) > _CACHE_MAX:
            _RAW_CACHE.popitem(last=False)
    try:
        dp = _disk_raw_path(mb_id, folder, uid)
        fd, tmp = _tempfile.mkstemp(prefix=".tmp_raw_", dir=_DISK_CACHE_DIR)
        try:
            with _os.fdopen(fd, "wb") as f:
                f.write(raw_b)
            _os.replace(tmp, dp)
        except Exception:
            try:
                _os.unlink(tmp)
            except Exception:
                pass
        _prune_disk_cache_lazy()
    except Exception:
        pass


def _folder_cache_get(mb_id: int) -> list[dict[str, Any]] | None:
    mid = int(mb_id)
    now = time.monotonic()
    with _CACHE_LOCK:
        hit = _FOLDER_CACHE.get(mid)
        if hit and (now - hit[0]) <= _FOLDER_CACHE_TTL:
            return [dict(x) for x in hit[1]]
    dp = _disk_folders_path(mid)
    try:
        st = _os.stat(dp)
        if time.time() - st.st_mtime <= _FOLDER_CACHE_TTL:
            with open(dp, "r", encoding="utf-8") as f:
                data = _json.load(f)
            if isinstance(data, list) and data:
                with _CACHE_LOCK:
                    _FOLDER_CACHE[mid] = (now, data)
                return [dict(x) for x in data]
    except Exception:
        pass
    return None


def _folder_cache_put(mb_id: int, folders: list[dict[str, Any]]) -> None:
    mid = int(mb_id)
    with _CACHE_LOCK:
        _FOLDER_CACHE[mid] = (time.monotonic(), [dict(x) for x in folders])
    try:
        dp = _disk_folders_path(mid)
        fd, tmp = _tempfile.mkstemp(prefix=".tmp_fo_", dir=_DISK_CACHE_DIR)
        try:
            with _os.fdopen(fd, "w", encoding="utf-8") as f:
                _json.dump(folders, f)
            _os.replace(tmp, dp)
        except Exception:
            try:
                _os.unlink(tmp)
            except Exception:
                pass
    except Exception:
        pass


_IMAP_POOL_LOCK = threading.Lock()
_IMAP_POOL: OrderedDict[int, dict[str, Any]] = OrderedDict()
_IMAP_MB_LOCKS: dict[int, threading.Lock] = {}
_IMAP_POOL_TTL = 90.0
_IMAP_POOL_MAX = 16


def _get_mb_lock(mb_id: int) -> threading.Lock:
    mid = int(mb_id)
    with _IMAP_POOL_LOCK:
        lk = _IMAP_MB_LOCKS.get(mid)
        if lk is None:
            lk = threading.Lock()
            _IMAP_MB_LOCKS[mid] = lk
        return lk


def _proxy_sig(proxy_cfg: dict[str, Any] | None) -> str:
    if not proxy_cfg:
        return "direct"
    return f"{proxy_cfg.get('id') or ''}:{proxy_cfg.get('host') or ''}:{proxy_cfg.get('port') or ''}:{proxy_cfg.get('protocol') or ''}"


def _imap_evict(mb_id: int) -> None:
    mid = int(mb_id)
    with _IMAP_POOL_LOCK:
        old = _IMAP_POOL.pop(mid, None)
    if old and old.get("conn"):
        _safe_logout(old["conn"])


def _imap_prune_idle() -> None:
    now = time.monotonic()
    stale = []
    with _IMAP_POOL_LOCK:
        for mid in list(_IMAP_POOL.keys()):
            ent = _IMAP_POOL.get(mid)
            if ent and (now - ent["ts"] > _IMAP_POOL_TTL):
                stale.append(_IMAP_POOL.pop(mid))
        while len(_IMAP_POOL) > _IMAP_POOL_MAX:
            _, ent = _IMAP_POOL.popitem(last=False)
            stale.append(ent)
    for ent in stale:
        if ent and ent.get("conn"):
            _safe_logout(ent["conn"])


def _imap_borrow(mb: dict[str, Any], timeout: float = 18.0) -> tuple[imaplib.IMAP4, dict[str, Any] | None, str]:
    mid = int(mb["id"])
    p_cfg, r_lbl = _proxy_routing_for_email(str(mb.get("email") or ""))
    sig = _proxy_sig(p_cfg)
    _imap_prune_idle()
    with _IMAP_POOL_LOCK:
        ent = _IMAP_POOL.pop(mid, None)
    if ent and ent.get("conn") and ent.get("sig") == sig and (time.monotonic() - ent["ts"]) <= _IMAP_POOL_TTL:
        conn = ent["conn"]
        try:
            if getattr(conn, "sock", None):
                conn.sock.settimeout(min(8.0, timeout))
            st, _ = conn.noop()
            if st == "OK":
                if getattr(conn, "sock", None):
                    conn.sock.settimeout(timeout)
                return conn, p_cfg, r_lbl
        except Exception:
            pass
        _safe_logout(conn)
    elif ent and ent.get("conn"):
        _safe_logout(ent["conn"])
    return _open_mb_imap(mb, timeout=timeout)


def _imap_return(mb: dict[str, Any], conn: imaplib.IMAP4 | None, proxy_cfg: dict[str, Any] | None) -> None:
    if not conn:
        return
    mid = int(mb["id"])
    sig = _proxy_sig(proxy_cfg)
    with _IMAP_POOL_LOCK:
        replaced = _IMAP_POOL.pop(mid, None)
        _IMAP_POOL[mid] = {"conn": conn, "sig": sig, "ts": time.monotonic()}
        _IMAP_POOL.move_to_end(mid)
    if replaced and replaced.get("conn") and replaced["conn"] is not conn:
        _safe_logout(replaced["conn"])


def _with_pooled_imap(mb: dict[str, Any], fn, timeout: float = 20.0):
    mid = int(mb["id"])
    lk = _get_mb_lock(mid)
    with lk:
        for attempt in range(2):
            conn = None
            p_cfg = None
            try:
                conn, p_cfg, r_lbl = _imap_borrow(mb, timeout=timeout)
                res = fn(conn, p_cfg, r_lbl)
                _imap_return(mb, conn, p_cfg)
                return res
            except (imaplib.IMAP4.abort, OSError, EOFError, ConnectionError) as exc:
                _safe_logout(conn)
                if attempt == 0:
                    continue
                raise exc
            except Exception:
                _safe_logout(conn)
                raise


def _cache_clear_mb(mb_id: int) -> None:
    mid = int(mb_id)
    with _CACHE_LOCK:
        for k in [k for k in _RAW_CACHE if k[0] == mid]:
            _RAW_CACHE.pop(k, None)
        _FOLDER_CACHE.pop(mid, None)
    _imap_evict(mid)
    try:
        prefix = f"raw_{mid}_"
        for n in _os.listdir(_DISK_CACHE_DIR):
            if n.startswith(prefix) or n == f"folders_{mid}.json":
                try:
                    _os.unlink(_os.path.join(_DISK_CACHE_DIR, n))
                except Exception:
                    pass
    except Exception:
        pass


def _get_pulse_mailbox(mb_id: int) -> dict[str, Any] | None:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_mailboxes WHERE id = %s", (int(mb_id),))
            row = cur.fetchone()
    return dict(row) if row else None


def _proxy_routing_for_email(email_addr: str) -> tuple[dict[str, Any] | None, str]:
    _, _, proxy_cfg, routing_lbl = _resolve_mailbox_and_proxy({"destination_email": email_addr})
    return proxy_cfg, routing_lbl


def _friendly_err(exc: Exception, mb: dict[str, Any], proxy_cfg: dict[str, Any] | None) -> str:
    s = str(exc or "").strip()
    low = s.lower()
    if isinstance(exc, ProxyAuthError):
        return f"Proxy authentication failed ({proxy_cfg.get('host')}:{proxy_cfg.get('port')}): check proxy credentials."
    if isinstance(exc, (ProxyConnectionError, ProxyError)):
        return f"Residential proxy error ({proxy_cfg.get('host')}:{proxy_cfg.get('port')}): {s}"
    if isinstance(exc, ssl.SSLError) or "ssl" in low:
        return f"TLS/SSL error connecting to {mb.get('imap_host')}:{mb.get('imap_port')}: {s[:200]}"
    if isinstance(exc, imaplib.IMAP4.error) or "authentication" in low or "login" in low:
        return f"IMAP error on {mb.get('email')}: {s[:220]}"
    return f"Mailbox error ({mb.get('email')}): {s[:240]}"


def _open_mb_imap(mb: dict[str, Any], timeout: float = 20.0) -> tuple[imaplib.IMAP4, dict[str, Any] | None, str]:
    proxy_cfg, routing_lbl = _proxy_routing_for_email(str(mb.get("email") or ""))
    conn = open_imap_with_optional_proxy(
        host=str(mb.get("imap_host") or "").strip(),
        port=int(mb.get("imap_port") or 993),
        use_ssl=bool(mb.get("imap_ssl", True)),
        username=str(mb.get("imap_username") or mb.get("email") or "").strip(),
        password=decrypt_app_secret(str(mb.get("imap_password_enc") or "")),
        proxy_cfg=proxy_cfg,
        timeout=timeout,
    )
    return conn, proxy_cfg, routing_lbl


def _safe_logout(conn: imaplib.IMAP4 | None) -> None:
    if not conn:
        return
    try:
        conn.logout()
    except Exception:
        try:
            conn.shutdown()
        except Exception:
            pass


def _q_folder(folder: str) -> str:
    f = str(folder or "INBOX").strip()
    if f.startswith('"') and f.endswith('"') and len(f) >= 2:
        return f
    return '"' + f.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _sel_folder(conn: imaplib.IMAP4, folder: str, *, readonly: bool = True) -> tuple[bool, int]:
    for c in (_q_folder(folder), folder):
        try:
            st, data = conn.select(c, readonly=readonly)
            if st == "OK":
                cnt = 0
                if data and data[0]:
                    raw = data[0].decode("ascii", "ignore") if isinstance(data[0], bytes) else str(data[0])
                    if raw.strip().isdigit():
                        cnt = int(raw.strip())
                return True, cnt
        except Exception:
            continue
    return False, 0


def _decode_utf7(name: str) -> str:
    if "&" not in name:
        return name
    out, i, n = [], 0, len(name)
    while i < n:
        if name[i] == "&":
            end = name.find("-", i + 1)
            if end == -1:
                out.append(name[i:])
                break
            if end == i + 1:
                out.append("&")
            else:
                b64 = name[i + 1 : end].replace(",", "/")
                pad = (-len(b64)) % 4
                try:
                    out.append(base64.b64decode(b64 + "=" * pad).decode("utf-16-be", errors="replace"))
                except Exception:
                    out.append(name[i : end + 1])
            i = end + 1
        else:
            out.append(name[i])
            i += 1
    return "".join(out)


_ROLE_ORD = {"inbox": 0, "spam": 1, "sent": 2, "drafts": 3, "archive": 4, "trash": 5, "custom": 6}


def _classify_role(name: str, disp: str, flags: set[str], mb: dict[str, Any]) -> str:
    lf = {f.lower() for f in flags}
    ln, ld = name.lower(), disp.lower()
    if ln == "inbox" or ln == str(mb.get("inbox_folder") or "INBOX").strip().lower() or "\\inbox" in lf:
        return "inbox"
    if "\\junk" in lf or (mb.get("spam_folder") and ln == str(mb["spam_folder"]).strip().lower()):
        return "spam"
    if "\\sent" in lf:
        return "sent"
    if "\\drafts" in lf:
        return "drafts"
    if "\\trash" in lf:
        return "trash"
    if "\\archive" in lf or "\\all" in lf:
        return "archive"
    for p in ("spam", "junk", "bulk", "verdacht", "unerw", "indesir", "indésir", "ongewenst", "skräp"):
        if p in ln or p in ld:
            return "spam"
    for p in ("sent", "gesendet", "envoy", "verzonden", "skickat", "wysłane", "wyslane"):
        if p in ln or p in ld:
            return "sent"
    for p in ("draft", "entw", "brouillon", "concept", "utkast", "szkice"):
        if p in ln or p in ld:
            return "drafts"
    for p in ("trash", "deleted", "papierkorb", "corbeille", "prullenbak", "papperskorg", "kosz", "bin"):
        if p in ln or p in ld:
            return "trash"
    for p in ("archive", "archiv", "all mail", "alle nachrichten"):
        if p in ln or p in ld:
            return "archive"
    return "custom"


def _discover_folders(conn: imaplib.IMAP4, mb: dict[str, Any], *, with_counts: bool = True, fast_counts: bool = False) -> list[dict[str, Any]]:
    st, raw_list = conn.list()
    if st != "OK" or not raw_list:
        return [{"name": "INBOX", "display_name": "Inbox", "role": "inbox", "messages": 0, "unseen": 0}]
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in raw_list:
        s = item.decode("utf-8", errors="ignore") if isinstance(item, bytes) else str(item)
        mf = re.match(r"^\(([^)]*)\)\s+", s)
        flags = set(mf.group(1).split()) if mf else set()
        if any(f.lower() == "\\noselect" for f in flags):
            continue
        mn = re.search(r'\)\s+"[^"]*"\s+(?:"((?:\\.|[^"\\])*)"|([^\s]+))\s*$', s) or re.search(r'\)\s+NIL\s+(?:"((?:\\.|[^"\\])*)"|([^\s]+))\s*$', s)
        if not mn:
            continue
        rname = (mn.group(1) or mn.group(2) or "").replace('\\"', '"').replace("\\\\", "\\").strip()
        if not rname or rname in seen:
            continue
        seen.add(rname)
        disp = _decode_utf7(rname)
        out.append({
            "name": rname,
            "display_name": "Inbox" if rname.upper() == "INBOX" else disp,
            "role": _classify_role(rname, disp, flags, mb),
            "messages": None,
            "unseen": None,
        })
    if not any(f["role"] == "inbox" for f in out):
        out.insert(0, {"name": "INBOX", "display_name": "Inbox", "role": "inbox", "messages": None, "unseen": None})
    out.sort(key=lambda f: (_ROLE_ORD.get(f["role"], 9), f["display_name"].lower()))
    if with_counts:
        target_folders = [f for f in out if f.get("role") in ("inbox", "spam")][:3] if fast_counts else out[:24]
        for f in target_folders:
            try:
                sq, sd = conn.status(_q_folder(f["name"]), "(MESSAGES UNSEEN)")
                if sq == "OK" and sd and sd[0]:
                    ln = sd[0].decode("utf-8", errors="ignore") if isinstance(sd[0], bytes) else str(sd[0])
                    mm = re.search(r"MESSAGES\s+(\d+)", ln, re.I)
                    mu = re.search(r"UNSEEN\s+(\d+)", ln, re.I)
                    f["messages"] = int(mm.group(1)) if mm else 0
                    f["unseen"] = int(mu.group(1)) if mu else 0
            except Exception:
                continue
    return out


def _fetch_raw_uid(mb: dict[str, Any], folder: str, uid: str) -> tuple[bytes, set[str], dict[str, Any] | None]:
    cached = _cache_get(int(mb["id"]), folder, uid)
    if cached is not None:
        p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))
        return cached, set(), p_cfg

    proto = str(mb.get("protocol") or "imap").strip().lower()
    p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))
    if proto == "pop3":
        pop = None
        try:
            use_ssl = bool(mb.get("imap_ssl", True))
            pop = open_pop3_with_optional_proxy(
                host=str(mb.get("imap_host") or "").strip(),
                port=int(mb.get("imap_port") or (995 if use_ssl else 110)),
                use_ssl=use_ssl,
                username=str(mb.get("imap_username") or mb.get("email") or "").strip(),
                password=decrypt_app_secret(str(mb.get("imap_password_enc") or "")),
                proxy_cfg=p_cfg,
                timeout=22.0,
            )
            _, lines, _ = pop.retr(int(uid))
            raw_b = b"\r\n".join(lines)
            _cache_put(int(mb["id"]), folder, uid, raw_b)
            return raw_b, {"\\seen"}, p_cfg
        finally:
            if pop:
                try:
                    pop.quit()
                except Exception:
                    pass

    def _do_fetch(conn, p_cfg, _rl):
        ok, _ = _sel_folder(conn, folder, readonly=True)
        if not ok:
            raise FileNotFoundError(f"Could not open IMAP folder '{folder}'")
        sf, fd = conn.uid("FETCH", str(uid), "(FLAGS BODY.PEEK[])")
        if sf != "OK" or not fd:
            raise FileNotFoundError(f"Message UID {uid} no longer exists in '{folder}'")
        raw_b = b""
        flags: set[str] = set()
        for item in fd:
            if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[1], (bytes, bytearray)):
                ms = item[0].decode("utf-8", errors="ignore") if isinstance(item[0], bytes) else str(item[0])
                mfl = re.search(r"FLAGS\s+\(([^)]*)\)", ms, re.I)
                if mfl:
                    flags = {f.lower() for f in mfl.group(1).split()}
                raw_b = bytes(item[1])
                break
        if not raw_b:
            raise FileNotFoundError(f"Empty response fetching UID {uid}")
        _cache_put(int(mb["id"]), folder, uid, raw_b)
        return raw_b, flags, p_cfg

    return _with_pooled_imap(mb, _do_fetch, timeout=22.0)


def _sanitize_html_doc(html: str, *, allow_images: bool = True) -> str:
    clean = str(html or "")
    clean = re.sub(r"<script\b[^<]*(?:(?!</script>)<[^<]*)*</script>", "", clean, flags=re.I | re.S)
    clean = re.sub(r"<iframe\b[^<]*(?:(?!</iframe>)<[^<]*)*</iframe>", "", clean, flags=re.I | re.S)
    clean = re.sub(r"<object\b[^<]*(?:(?!</object>)<[^<]*)*</object>", "", clean, flags=re.I | re.S)
    clean = re.sub(r"<embed\b[^>]*>", "", clean, flags=re.I)
    clean = re.sub(r"\son[a-z]+\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s>]+)", "", clean, flags=re.I)
    if not allow_images:
        clean = re.sub(r"(<img\b[^>]*?\s)src\s*=\s*([\"'])(https?://[^\"']+)\2", r'\1data-blocked-src="\3" alt="[External image blocked]"', clean, flags=re.I)
        clean = re.sub(r"url\(\s*(['\"]?)(https?://[^)'\"]+)\1\s*\)", "none", clean, flags=re.I)
    head_inj = (
        '<meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank">'
        '<style>html,body{margin:0;padding:10px 14px;background:#fff;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.5;word-wrap:break-word;}img{max-width:100%;height:auto;}table{max-width:100%;}</style>'
    )
    if re.search(r"<head\b[^>]*>", clean, re.I):
        return re.sub(r"(<head\b[^>]*>)", r"\1" + head_inj, clean, count=1, flags=re.I)
    if re.search(r"<html\b[^>]*>", clean, re.I):
        return re.sub(r"(<html\b[^>]*>)", r"\1<head>" + head_inj + "</head>", clean, count=1, flags=re.I)
    return f"<!doctype html><html><head>{head_inj}</head><body>{clean}</body></html>"




def _flatten_imap_fetch_env(f_data: list) -> list[bytes]:
    merged: list[bytes] = []
    buf = bytearray()

    def _quote_lit(b: bytes) -> bytes:
        s = b.decode("utf-8", errors="replace").replace("\\", "\\\\").replace('"', '\\"').replace("\r", " ").replace("\n", " ")
        return ('"' + s + '"').encode("utf-8")

    for item in (f_data or []):
        if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[0], (bytes, bytearray)):
            head = re.sub(rb"\{\d+\}\s*$", b"", bytes(item[0]))
            buf.extend(head)
            buf.extend(_quote_lit(bytes(item[1])))
        elif isinstance(item, (bytes, bytearray)):
            b = bytes(item).strip()
            if not b:
                continue
            if buf:
                buf.extend(b)
                if b == b")" or b.endswith(b")"):
                    merged.append(bytes(buf))
                    buf = bytearray()
            else:
                merged.append(b)
    if buf:
        merged.append(bytes(buf))
    return merged


def _parse_imap_sexpr(text: str, pos: int):
    n = len(text)
    while pos < n and text[pos].isspace():
        pos += 1
    if pos >= n:
        return None, pos
    ch = text[pos]
    if ch == "(":
        pos += 1
        arr = []
        while pos < n:
            while pos < n and text[pos].isspace():
                pos += 1
            if pos >= n:
                break
            if text[pos] == ")":
                return arr, pos + 1
            val, pos = _parse_imap_sexpr(text, pos)
            arr.append(val)
        return arr, pos
    if ch == '"':
        pos += 1
        out: list[str] = []
        while pos < n:
            c = text[pos]
            if c == "\\" and pos + 1 < n:
                out.append(text[pos + 1])
                pos += 2
            elif c == '"':
                return "".join(out), pos + 1
            else:
                out.append(c)
                pos += 1
        return "".join(out), pos
    start = pos
    while pos < n and not text[pos].isspace() and text[pos] not in "()":
        pos += 1
    tok = text[start:pos]
    return (None if tok.upper() == "NIL" else tok), pos


def _fmt_env_addrs(alist, dec_fn) -> str:
    if not isinstance(alist, list):
        return ""
    out: list[str] = []
    for entry in alist:
        if not isinstance(entry, list) or len(entry) < 4:
            continue
        name = dec_fn(entry[0]) if entry[0] else ""
        mbox = str(entry[2] or "").strip()
        host = str(entry[3] or "").strip()
        addr = f"{mbox}@{host}" if (mbox and host) else (mbox or host)
        if name and addr:
            out.append(f"{name} <{addr}>")
        elif addr:
            out.append(addr)
        elif name:
            out.append(name)
    return ", ".join(out)


def _parse_envelope_fetch_rows(f_data: list, folder: str, dec_fn) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen_u: set[str] = set()
    for raw in _flatten_imap_fetch_env(f_data):
        s = raw.decode("utf-8", errors="replace")
        m_uid = re.search(r"\bUID\s+(\d+)", s, re.I)
        if not m_uid:
            continue
        u = m_uid.group(1)
        if u in seen_u:
            continue
        seen_u.add(u)
        m_env = re.search(r"\bENVELOPE\s*\(", s, re.I)
        if not m_env:
            continue
        env, _ = _parse_imap_sexpr(s, m_env.end() - 1)
        if not isinstance(env, list) or len(env) < 10:
            continue
        m_sz = re.search(r"RFC822\.SIZE\s+(\d+)", s, re.I)
        m_fl = re.search(r"FLAGS\s+\(([^)]*)\)", s, re.I)
        fset = {f.lower() for f in (m_fl.group(1).split() if m_fl else [])}
        m_id = re.search(r'INTERNALDATE\s+"([^"]+)"', s, re.I)
        rows.append({
            "uid": u,
            "folder": folder,
            "from": _fmt_env_addrs(env[2], dec_fn),
            "to": _fmt_env_addrs(env[5], dec_fn),
            "cc": _fmt_env_addrs(env[6], dec_fn),
            "subject": dec_fn(env[1]) or "(No Subject)",
            "date": str(env[0] or (m_id.group(1) if m_id else "")).strip(),
            "message_id": str(env[9] or "").strip(),
            "size": int(m_sz.group(1)) if m_sz else 0,
            "seen": "\\seen" in fset,
            "flagged": "\\flagged" in fset,
            "has_attachments": False,
        })
    rows.sort(key=lambda r: int(r["uid"]) if str(r["uid"]).isdigit() else 0, reverse=True)
    return rows


def _imap_folder_status_fast(conn: imaplib.IMAP4, q_folder: str) -> tuple[int | None, int | None, str]:
    try:
        st_q, st_d = conn.status(q_folder, "(MESSAGES UNSEEN UIDNEXT)")
        if st_q == "OK" and st_d and st_d[0]:
            ln = st_d[0].decode("utf-8", errors="ignore") if isinstance(st_d[0], bytes) else str(st_d[0])
            mm = re.search(r"MESSAGES\s+(\d+)", ln, re.I)
            mu = re.search(r"UNSEEN\s+(\d+)", ln, re.I)
            mn = re.search(r"UIDNEXT\s+(\d+)", ln, re.I)
            return (
                int(mm.group(1)) if mm else None,
                int(mu.group(1)) if mu else None,
                mn.group(1) if mn else "",
            )
    except Exception:
        pass
    return None, None, ""


def _parse_hdr_rows_fast(fd: list, folder: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen_u: set[str] = set()
    for item in (fd or []):
        if not isinstance(item, tuple) or len(item) < 2 or not isinstance(item[1], (bytes, bytearray)):
            continue
        ms = item[0].decode("utf-8", errors="ignore") if isinstance(item[0], bytes) else str(item[0])
        mu = re.search(r"\bUID\s+(\d+)", ms, re.I)
        if not mu:
            continue
        u = mu.group(1)
        if u in seen_u:
            continue
        seen_u.add(u)
        msz = re.search(r"RFC822\.SIZE\s+(\d+)", ms, re.I)
        mfl = re.search(r"FLAGS\s+\(([^)]*)\)", ms, re.I)
        fset = {f.lower() for f in (mfl.group(1).split() if mfl else [])}
        mid = re.search(r'INTERNALDATE\s+"([^"]+)"', ms, re.I)
        hm = email.message_from_bytes(bytes(item[1]))
        ct = str(hm.get("Content-Type") or "").lower()
        rows.append({
            "uid": u,
            "folder": folder,
            "from": _decode_hdr(hm.get("From")),
            "to": _decode_hdr(hm.get("To")),
            "subject": _decode_hdr(hm.get("Subject")) or "(No Subject)",
            "date": str(hm.get("Date") or (mid.group(1) if mid else "")).strip(),
            "message_id": str(hm.get("Message-ID") or "").strip(),
            "size": int(msz.group(1)) if msz else 0,
            "seen": "\\seen" in fset,
            "has_attachments": ("multipart/mixed" in ct or "multipart/related" in ct),
        })
    rows.sort(key=lambda r: int(r["uid"]) if str(r["uid"]).isdigit() else 0, reverse=True)
    return rows


def _fetch_folder_page_fast(
    conn: imaplib.IMAP4, folder: str, page: int, per_page: int, query: str = ""
) -> tuple[int, list[dict[str, Any]]]:
    ok, total_exists = _sel_folder(conn, folder, readonly=True)
    if not ok:
        raise FileNotFoundError(f"Could not open folder '{folder}'")
    spec = "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID CONTENT-TYPE)])"
    if not query:
        total = max(0, int(total_exists or 0))
        if total == 0:
            return 0, []
        end_seq = total - (page - 1) * per_page
        if end_seq < 1:
            return total, []
        start_seq = max(1, end_seq - per_page + 1)
        se, ed = conn.fetch(f"{start_seq}:{end_seq}", "(UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE)")
        if se == "OK" and ed:
            env_rows = _parse_envelope_fetch_rows(ed, folder, _decode_hdr)
            if env_rows:
                return total, env_rows
        sf, fd = conn.fetch(f"{start_seq}:{end_seq}", spec)
        if sf != "OK" or not fd:
            sf, fd = conn.fetch(f"{start_seq}:{end_seq}", "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER])")
        return total, _parse_hdr_rows_fast(fd or [], folder)

    uids: list[str] = []
    sq = query.replace('"', "").replace("\\", "")
    searched = False
    try:
        sq.encode("ascii")
        st_s, sd = conn.uid("SEARCH", None, "OR", "OR", "SUBJECT", f'"{sq}"', "FROM", f'"{sq}"', "TO", f'"{sq}"')
        if st_s == "OK" and sd and sd[0] is not None:
            uids = [u.decode("ascii", "ignore") for u in sd[0].split() if u]
            searched = True
    except Exception:
        pass
    if not searched:
        try:
            st_s, sd = conn.uid("SEARCH", None, "TEXT", f'"{sq}"')
            if st_s == "OK" and sd and sd[0] is not None:
                uids = [u.decode("ascii", "ignore") for u in sd[0].split() if u]
                searched = True
        except Exception:
            pass
    if not searched:
        st_s, sd = conn.uid("SEARCH", None, "ALL")
        uids = [u.decode("ascii", "ignore") for u in (sd[0].split() if (st_s == "OK" and sd and sd[0]) else []) if u][-120:]
    uids.reverse()
    total = len(uids)
    page_uids = uids[(page - 1) * per_page : page * per_page]
    if not page_uids:
        return total, []
    csv_u = ",".join(page_uids)
    sf, fd = conn.uid("FETCH", csv_u, spec)
    if sf != "OK" or not fd:
        sf, fd = conn.uid("FETCH", csv_u, "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER])")
    rows = _parse_hdr_rows_fast(fd or [], folder)
    by_u = {r["uid"]: r for r in rows}
    return total, [by_u[u] for u in page_uids if u in by_u]


def _build_msg_payload(mb_id: int, folder: str, uid: str, raw_b: bytes, *, seen: bool = True) -> dict[str, Any]:
    parsed = _parse_raw_email(raw_b)
    html_raw = parsed.get("html_body") or ""
    if not html_raw and parsed.get("text_body"):
        html_raw = f"<pre style='white-space:pre-wrap;font-family:inherit;'>{_html_mod.escape(parsed['text_body'])}</pre>"
    preview_html = _sanitize_html_doc(html_raw or "<p style='color:#64748b'>(Empty email body)</p>", allow_images=True)
    preview_html_no_img = _sanitize_html_doc(html_raw or "<p style='color:#64748b'>(Empty email body)</p>", allow_images=False)
    return {
        "ok": True,
        "mailbox_id": int(mb_id),
        "folder": folder,
        "uid": str(uid),
        "seen": bool(seen),
        "preview_html": preview_html,
        "preview_html_no_img": preview_html_no_img,
        **parsed,
    }


def _mark_seen_async(mb: dict[str, Any], folder: str, uid: str) -> None:
    def _worker():
        try:
            def _do(conn, _p, _rl):
                ok, _ = _sel_folder(conn, folder, readonly=False)
                if ok:
                    conn.uid("STORE", str(uid), "+FLAGS", r"(\Seen)")
            _with_pooled_imap(mb, _do, timeout=12.0)
        except Exception:
            pass
    threading.Thread(target=_worker, daemon=True).start()


def _batch_prefetch_raw(
    conn: imaplib.IMAP4, mb_id: int, folder: str, messages: list[dict[str, Any]], *, max_count: int = 3
) -> dict[str, dict[str, Any]]:
    prefetched: dict[str, dict[str, Any]] = {}
    miss_uids: list[str] = []
    meta_by_u: dict[str, dict[str, Any]] = {}
    for idx, m in enumerate(messages[:max_count]):
        u = str(m.get("uid") or "")
        if not u:
            continue
        sz = int(m.get("size") or 0)
        limit = 1_500_000 if idx == 0 else 350_000
        if sz > limit:
            continue
        meta_by_u[u] = m
        cached = _cache_get(mb_id, folder, u)
        if cached:
            prefetched[u] = _build_msg_payload(mb_id, folder, u, cached, seen=bool(m.get("seen")))
        else:
            miss_uids.append(u)
    if miss_uids:
        try:
            sf, fd = conn.uid("FETCH", ",".join(miss_uids), "(UID FLAGS BODY.PEEK[])")
            if sf == "OK" and fd:
                for item in fd:
                    if not isinstance(item, tuple) or len(item) < 2 or not isinstance(item[1], (bytes, bytearray)):
                        continue
                    ms = item[0].decode("utf-8", errors="ignore") if isinstance(item[0], bytes) else str(item[0])
                    mu = re.search(r"\bUID\s+(\d+)", ms, re.I)
                    u = mu.group(1) if mu else (miss_uids[0] if len(miss_uids) == 1 else "")
                    if not u:
                        continue
                    raw_b = bytes(item[1])
                    if not raw_b:
                        continue
                    _cache_put(mb_id, folder, u, raw_b)
                    mfl = re.search(r"FLAGS\s+\(([^)]*)\)", ms, re.I)
                    fset = {f.lower() for f in (mfl.group(1).split() if mfl else [])}
                    ref = meta_by_u.get(u) or {}
                    prefetched[u] = _build_msg_payload(
                        mb_id, folder, u, raw_b, seen=("\\seen" in fset) if mfl else bool(ref.get("seen"))
                    )
        except Exception:
            pass
    return prefetched


def register_pulse_mailbox_viewer_routes(api_bp) -> None:
    @api_bp.get("/mailboxes/viewer/accounts")
    @login_required
    def api_pulse_mbv_accounts():
        # Fetch proxy map from Main App shared PostgreSQL cleanly (read-only)
        proxy_by_email: dict[str, dict[str, Any]] = {}
        try:
            with get_source_conn() as sc:
                with sc.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT LOWER(tm.email) AS em, COALESCE(tm.connection_mode, 'direct') AS mode,
                               p.label AS p_label, p.protocol AS p_proto, p.host AS p_host, p.last_exit_ip AS p_ip
                        FROM test_mailboxes tm
                        LEFT JOIN imap_proxies p ON p.id = tm.proxy_id
                        """
                    )
                    for r in cur.fetchall() or []:
                        proxy_by_email[str(r["em"])] = dict(r)
        except Exception:
            pass

        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, label, email, provider, protocol, imap_host, imap_port, imap_ssl,
                           inbox_folder, spam_folder, active, last_check_ok
                    FROM test_mailboxes
                    WHERE COALESCE(protocol, 'imap') <> 'none'
                    ORDER BY active DESC, LOWER(provider), LOWER(email)
                    """
                )
                rows = []
                for r in cur.fetchall() or []:
                    d = dict(r)
                    px = proxy_by_email.get(str(d["email"] or "").lower()) or {}
                    is_px = px.get("mode") == "proxy" and bool(px.get("p_host"))
                    d["connection_mode"] = "proxy" if is_px else "direct"
                    d["proxy_label"] = (px.get("p_label") or f"{px.get('p_proto')}://{px.get('p_host')}") if is_px else ""
                    d["proxy_exit_ip"] = px.get("p_ip") or "" if is_px else ""
                    rows.append(d)
        return jsonify({"ok": True, "accounts": rows})

    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/folders")
    @login_required
    def api_pulse_mbv_folders(mb_id: int):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        p_cfg, r_lbl = _proxy_routing_for_email(str(mb.get("email") or ""))
        routing = {
            "connection_mode": "proxy" if p_cfg else "direct",
            "proxy_label": r_lbl,
        }
        if str(mb.get("protocol") or "imap").lower() == "pop3":
            pop = None
            try:
                use_ssl = bool(mb.get("imap_ssl", True))
                pop = open_pop3_with_optional_proxy(
                    host=str(mb.get("imap_host") or "").strip(),
                    port=int(mb.get("imap_port") or (995 if use_ssl else 110)),
                    use_ssl=use_ssl,
                    username=str(mb.get("imap_username") or mb.get("email") or "").strip(),
                    password=decrypt_app_secret(str(mb.get("imap_password_enc") or "")),
                    proxy_cfg=p_cfg,
                    timeout=18.0,
                )
                cnt, _ = pop.stat()
                return jsonify({"ok": True, "protocol": "pop3", "routing": routing, "folders": [{"name": "INBOX", "display_name": "Inbox (POP3)", "role": "inbox", "messages": int(cnt), "unseen": None}]})
            except Exception as exc:
                return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg), "routing": routing}), 502
            finally:
                if pop:
                    try:
                        pop.quit()
                    except Exception:
                        pass

        full_counts = str(request.args.get("full_counts") or "0") in ("1", "true")
        force_ref = str(request.args.get("refresh") or "0") in ("1", "true")
        if not force_ref and not full_counts:
            cf = _folder_cache_get(mb_id)
            if cf:
                return jsonify({"ok": True, "protocol": "imap", "routing": routing, "folders": cf, "cached": True})
        try:
            folders = _with_pooled_imap(
                mb,
                lambda conn, _p, _rl: _discover_folders(conn, mb, with_counts=True, fast_counts=not full_counts),
                timeout=20.0,
            )
            _folder_cache_put(mb_id, folders)
            return jsonify({"ok": True, "protocol": "imap", "routing": routing, "folders": folders})
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg), "routing": routing}), 502

    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/messages")
    @login_required
    def api_pulse_mbv_messages(mb_id: int):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        folder = str(request.args.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        page = max(1, int(request.args.get("page") or 1))
        per_page = max(5, min(int(request.args.get("per_page") or 25), 50))
        query = str(request.args.get("q") or "").strip()
        p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))

        if str(mb.get("protocol") or "imap").lower() == "pop3":
            pop = None
            try:
                use_ssl = bool(mb.get("imap_ssl", True))
                pop = open_pop3_with_optional_proxy(
                    host=str(mb.get("imap_host") or "").strip(),
                    port=int(mb.get("imap_port") or (995 if use_ssl else 110)),
                    use_ssl=use_ssl,
                    username=str(mb.get("imap_username") or mb.get("email") or "").strip(),
                    password=decrypt_app_secret(str(mb.get("imap_password_enc") or "")),
                    proxy_cfg=p_cfg,
                    timeout=18.0,
                )
                total, _ = pop.stat()
                nums = list(range(total, 0, -1))[(page - 1) * per_page : page * per_page]
                msgs = []
                ql = query.lower()
                for n in nums:
                    try:
                        _, lines, octs = pop.top(n, 0)
                        m = email.message_from_bytes(b"\r\n".join(lines))
                        subj = _decode_hdr(m.get("Subject")) or "(No Subject)"
                        frm = _decode_hdr(m.get("From"))
                        to = _decode_hdr(m.get("To"))
                        if ql and ql not in subj.lower() and ql not in frm.lower() and ql not in to.lower():
                            continue
                        msgs.append({"uid": str(n), "folder": "INBOX", "from": frm, "to": to, "subject": subj, "date": str(m.get("Date") or "").strip(), "message_id": str(m.get("Message-ID") or "").strip(), "size": int(octs or 0), "seen": True, "has_attachments": "multipart/mixed" in str(m.get("Content-Type") or "").lower()})
                    except Exception:
                        continue
                return jsonify({"ok": True, "folder": "INBOX", "page": page, "per_page": per_page, "total": total, "total_pages": max(1, (total + per_page - 1) // per_page), "messages": msgs})
            except Exception as exc:
                return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502
            finally:
                if pop:
                    try:
                        pop.quit()
                    except Exception:
                        pass

        try:
            total, messages = _with_pooled_imap(
                mb,
                lambda conn, _p, _rl: _fetch_folder_page_fast(conn, folder, page, per_page, query),
                timeout=22.0,
            )
            return jsonify({"ok": True, "folder": folder, "page": page, "per_page": per_page, "total": total, "total_pages": max(1, (total + per_page - 1) // per_page), "messages": messages})
        except FileNotFoundError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 404
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502


    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/fast-sync")
    @login_required
    def api_pulse_mbv_fast_sync(mb_id: int):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        req_folder = str(request.args.get("folder") or "").strip()
        page = max(1, int(request.args.get("page") or 1))
        per_page = max(5, min(int(request.args.get("per_page") or 25), 50))
        query = str(request.args.get("q") or "").strip()
        include_folders = str(request.args.get("include_folders") or "1") not in ("0", "false")
        force_folders = str(request.args.get("force_folders") or "0") in ("1", "true")
        do_prefetch = str(request.args.get("prefetch") or "1") not in ("0", "false")
        known_top_uid = str(request.args.get("known_top_uid") or "").strip()
        known_uidnext = str(request.args.get("known_uidnext") or "").strip()
        known_total_raw = str(request.args.get("known_total") or "").strip()

        p_cfg, r_lbl = _proxy_routing_for_email(str(mb.get("email") or ""))
        routing = {"connection_mode": "proxy" if p_cfg else "direct", "proxy_label": r_lbl, "mode": "proxy" if p_cfg else "direct", "label": r_lbl}

        if str(mb.get("protocol") or "imap").lower() == "pop3":
            pop = None
            try:
                use_ssl = bool(mb.get("imap_ssl", True))
                pop = open_pop3_with_optional_proxy(
                    host=str(mb.get("imap_host") or "").strip(),
                    port=int(mb.get("imap_port") or (995 if use_ssl else 110)),
                    use_ssl=use_ssl,
                    username=str(mb.get("imap_username") or mb.get("email") or "").strip(),
                    password=decrypt_app_secret(str(mb.get("imap_password_enc") or "")),
                    proxy_cfg=p_cfg,
                    timeout=18.0,
                )
                total, _ = pop.stat()
                nums = list(range(total, 0, -1))[(page - 1) * per_page : page * per_page]
                msgs = []
                ql = query.lower()
                for n in nums:
                    try:
                        _, lines, octs = pop.top(n, 0)
                        m = email.message_from_bytes(b"\r\n".join(lines))
                        subj = _decode_hdr(m.get("Subject")) or "(No Subject)"
                        frm = _decode_hdr(m.get("From"))
                        to = _decode_hdr(m.get("To"))
                        if ql and ql not in subj.lower() and ql not in frm.lower() and ql not in to.lower():
                            continue
                        msgs.append({"uid": str(n), "folder": "INBOX", "from": frm, "to": to, "subject": subj, "date": str(m.get("Date") or "").strip(), "message_id": str(m.get("Message-ID") or "").strip(), "size": int(octs or 0), "seen": True, "has_attachments": "multipart/mixed" in str(m.get("Content-Type") or "").lower()})
                    except Exception:
                        continue
                return jsonify({
                    "ok": True,
                    "protocol": "pop3",
                    "routing": routing,
                    "folders": [{"name": "INBOX", "display_name": "Inbox (POP3)", "role": "inbox", "messages": int(total), "unseen": None}],
                    "folder": "INBOX",
                    "page": page,
                    "per_page": per_page,
                    "total": total,
                    "total_pages": max(1, (total + per_page - 1) // per_page),
                    "messages": msgs,
                    "prefetched": {},
                })
            except Exception as exc:
                return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg), "routing": routing}), 502
            finally:
                if pop:
                    try:
                        pop.quit()
                    except Exception:
                        pass

        def _run_sync(conn, _p, _rl):
            folders = None
            if include_folders:
                cf = None if force_folders else _folder_cache_get(mb_id)
                if cf:
                    folders = cf
                else:
                    folders = _discover_folders(conn, mb, with_counts=True, fast_counts=True)
                    _folder_cache_put(mb_id, folders)

            folder = req_folder
            if not folder:
                if folders:
                    inb = next((f for f in folders if f.get("role") == "inbox"), folders[0])
                    folder = inb["name"]
                else:
                    folder = str(mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
            elif folders and not any(f["name"] == folder for f in folders):
                hit = next((f for f in folders if f["name"].lower() == folder.lower()), None)
                if hit:
                    folder = hit["name"]

            st_msgs, st_unseen, uidnext_now = _imap_folder_status_fast(conn, _q_folder(folder)) if (page == 1 and not query) else (None, None, "")
            if (
                not include_folders
                and page == 1
                and not query
                and known_uidnext
                and uidnext_now
                and uidnext_now == known_uidnext
                and known_total_raw.isdigit()
                and st_msgs is not None
                and int(known_total_raw) == int(st_msgs)
            ):
                return {
                    "ok": True,
                    "unchanged": True,
                    "protocol": "imap",
                    "routing": routing,
                    "folder": folder,
                    "page": page,
                    "per_page": per_page,
                    "total": int(st_msgs),
                    "unseen": st_unseen,
                    "uidnext": uidnext_now,
                    "new_arrival": False,
                }

            total, messages = _fetch_folder_page_fast(conn, folder, page, per_page, query)

            if folders:
                for f in folders:
                    if f["name"] == folder:
                        f["messages"] = total
                        if page == 1 and not query:
                            f["unseen"] = sum(1 for m in messages if not m.get("seen"))
                        break
                _folder_cache_put(mb_id, folders)

            prefetched: dict[str, dict[str, Any]] = {}
            new_arrival = bool(messages and known_top_uid and str(messages[0]["uid"]) != known_top_uid)
            if do_prefetch and page == 1 and messages and not query:
                cnt = 1 if (known_top_uid and not new_arrival) else 3
                prefetched = _batch_prefetch_raw(conn, mb_id, folder, messages, max_count=cnt)

            return {
                "ok": True,
                "protocol": "imap",
                "routing": routing,
                "folders": folders,
                "folder": folder,
                "page": page,
                "per_page": per_page,
                "total": total,
                "total_pages": max(1, (total + per_page - 1) // per_page),
                "messages": messages,
                "prefetched": prefetched,
                "new_arrival": new_arrival,
            }

        try:
            return jsonify(_with_pooled_imap(mb, _run_sync, timeout=22.0))
        except FileNotFoundError as exc:
            return jsonify({"ok": False, "error": str(exc), "routing": routing}), 404
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg), "routing": routing}), 502

    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>")
    @login_required
    def api_pulse_mbv_get_msg(mb_id: int, uid: str):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        folder = str(request.args.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        mark_read = str(request.args.get("mark_read") or "0") in ("1", "true", "yes")
        p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))
        try:
            raw_b, flags, p_cfg = _fetch_raw_uid(mb, folder, str(uid))
            seen = "\\seen" in flags
            if mark_read and not seen and str(mb.get("protocol") or "imap").lower() == "imap":
                seen = True
                _mark_seen_async(mb, folder, str(uid))
            return jsonify(_build_msg_payload(mb_id, folder, str(uid), raw_b, seen=seen))
        except FileNotFoundError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 404
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502

    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/preview")
    @login_required
    def api_pulse_mbv_preview(mb_id: int, uid: str):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return Response("Mailbox not found", status=404, mimetype="text/plain")
        folder = str(request.args.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        allow_img = str(request.args.get("images") or "1").strip().lower() not in ("0", "false", "no")
        p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))
        try:
            raw_b, _, p_cfg = _fetch_raw_uid(mb, folder, str(uid))
            parsed = _parse_raw_email(raw_b)
            html_raw = parsed.get("html_body") or ""
            if not html_raw and parsed.get("text_body"):
                html_raw = f"<pre style='white-space:pre-wrap;font-family:inherit;'>{_html_mod.escape(parsed['text_body'])}</pre>"
            doc = _sanitize_html_doc(html_raw or "<p style='color:#64748b'>(Empty email body)</p>", allow_images=allow_img)
            resp = Response(doc, mimetype="text/html; charset=utf-8")
            resp.headers["X-Frame-Options"] = "SAMEORIGIN"
            resp.headers["Referrer-Policy"] = "no-referrer"
            resp.headers["Content-Security-Policy"] = (
                "default-src 'none'; style-src 'self' 'unsafe-inline' https: http: data:; "
                "font-src 'self' data: https: http:; img-src 'self' data: blob: https: http:; "
                "media-src https: http: data:; frame-ancestors 'self'"
            )
            return resp
        except FileNotFoundError as exc:
            return Response(str(exc), status=404, mimetype="text/plain")
        except Exception as exc:
            return Response(_friendly_err(exc, mb, p_cfg), status=502, mimetype="text/plain")

    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/raw")
    @login_required
    def api_pulse_mbv_raw(mb_id: int, uid: str):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        folder = str(request.args.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))
        try:
            raw_b, _, p_cfg = _fetch_raw_uid(mb, folder, str(uid))
            resp = Response(raw_b, mimetype="message/rfc822")
            resp.headers["Content-Disposition"] = f'attachment; filename="pulse-mailbox-{mb_id}-{uid}.eml"'
            resp.headers["X-Content-Type-Options"] = "nosniff"
            return resp
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502

    @api_bp.get("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/attachments/<int:part_idx>")
    @login_required
    def api_pulse_mbv_att(mb_id: int, uid: str, part_idx: int):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        folder = str(request.args.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        p_cfg, _ = _proxy_routing_for_email(str(mb.get("email") or ""))
        try:
            raw_b, _, p_cfg = _fetch_raw_uid(mb, folder, str(uid))
            msg = email.message_from_bytes(raw_b)
            data, fname, ctype, hit = b"", f"attachment-{part_idx}", "application/octet-stream", False
            if msg.is_multipart():
                for idx, part in enumerate(msg.walk()):
                    if idx == part_idx and not part.is_multipart():
                        ctype = (part.get_content_type() or ctype).lower()
                        fname = _decode_hdr(part.get_filename()) or fname
                        data = part.get_payload(decode=True) or b""
                        hit = True
                        break
            elif part_idx == 0:
                ctype = (msg.get_content_type() or ctype).lower()
                fname = _decode_hdr(msg.get_filename()) or fname
                data = msg.get_payload(decode=True) or b""
                hit = True
            if not hit:
                return jsonify({"ok": False, "error": "Attachment not found"}), 404
            safe_fn = re.sub(r'[^A-Za-z0-9._ -]+', "_", fname).strip() or f"attachment-{part_idx}"
            resp = Response(data, mimetype=ctype)
            resp.headers["Content-Disposition"] = f'attachment; filename="{safe_fn}"'
            resp.headers["X-Content-Type-Options"] = "nosniff"
            return resp
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502

    @api_bp.post("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/flags")
    @login_required
    def api_pulse_mbv_flags(mb_id: int, uid: str):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        if str(mb.get("protocol") or "imap").lower() != "imap":
            return jsonify({"ok": False, "error": "Flags require IMAP"}), 400
        d = request.get_json(silent=True) or {}
        folder = str(d.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        seen = d.get("seen")
        conn, p_cfg = None, None
        try:
            conn, p_cfg, _ = _open_mb_imap(mb, timeout=20.0)
            ok, _ = _sel_folder(conn, folder, readonly=False)
            if not ok:
                return jsonify({"ok": False, "error": f"Could not select '{folder}'"}), 404
            if seen is not None:
                conn.uid("STORE", str(uid), "+FLAGS" if bool(seen) else "-FLAGS", r"(\Seen)")
            return jsonify({"ok": True, "uid": str(uid), "seen": seen})
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502
        finally:
            _safe_logout(conn)

    @api_bp.post("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/delete")
    @login_required
    def api_pulse_mbv_delete(mb_id: int, uid: str):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        d = request.get_json(silent=True) or {}
        folder = str(d.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        permanent = bool(d.get("permanent"))
        conn, p_cfg = None, None
        try:
            conn, p_cfg, _ = _open_mb_imap(mb, timeout=22.0)
            trash_f = None
            if not permanent:
                t_obj = next((f for f in _discover_folders(conn, mb, with_counts=False) if f["role"] == "trash"), None)
                if t_obj and t_obj["name"].lower() != folder.lower():
                    trash_f = t_obj["name"]
            ok, _ = _sel_folder(conn, folder, readonly=False)
            if not ok:
                return jsonify({"ok": False, "error": f"Could not select '{folder}'"}), 404
            if trash_f:
                st_cp, _ = conn.uid("COPY", str(uid), _q_folder(trash_f))
                if st_cp != "OK":
                    raise RuntimeError(f"IMAP COPY to {trash_f} failed")
            conn.uid("STORE", str(uid), "+FLAGS", r"(\Deleted)")
            conn.expunge()
            _cache_clear_mb(mb_id)
            return jsonify({"ok": True, "action": f"Moved to {trash_f}" if trash_f else "Permanently deleted"})
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502
        finally:
            _safe_logout(conn)

    @api_bp.post("/mailboxes/viewer/accounts/<int:mb_id>/messages/<uid>/archive")
    @login_required
    def api_pulse_mbv_archive(mb_id: int, uid: str):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        if str(mb.get("protocol") or "imap").lower() != "imap":
            return jsonify({"ok": False, "error": "Archive requires IMAP"}), 400
        d = request.get_json(silent=True) or {}
        folder = str(d.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        conn, p_cfg = None, None
        try:
            conn, p_cfg, _ = _open_mb_imap(mb, timeout=22.0)
            arch = next((f for f in _discover_folders(conn, mb, with_counts=False) if f["role"] == "archive"), None)
            dest = arch["name"] if arch else "Archive"
            if not arch:
                try:
                    conn.create(_q_folder(dest))
                except Exception:
                    pass
            ok, _ = _sel_folder(conn, folder, readonly=False)
            if not ok:
                return jsonify({"ok": False, "error": f"Could not select '{folder}'"}), 404
            if dest.lower() != folder.lower():
                st_cp, _ = conn.uid("COPY", str(uid), _q_folder(dest))
                if st_cp != "OK":
                    raise RuntimeError(f"IMAP COPY to {dest} failed")
                conn.uid("STORE", str(uid), "+FLAGS", r"(\Deleted)")
                conn.expunge()
            _cache_clear_mb(mb_id)
            return jsonify({"ok": True, "action": f"Moved to {dest}"})
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502
        finally:
            _safe_logout(conn)

    def _batch_move_or_delete_uids(
        conn: imaplib.IMAP4,
        *,
        src_folder: str,
        uids: list[str],
        dest_folder: str | None = None,
        chunk_size: int = 100,
    ) -> tuple[int, str]:
        ok, _ = _sel_folder(conn, src_folder, readonly=False)
        if not ok:
            raise FileNotFoundError(f"Could not select '{src_folder}'")
        clean_uids: list[str] = []
        seen_u: set[str] = set()
        for raw in uids:
            u = str(raw or "").strip()
            if u and u.isdigit() and u not in seen_u:
                seen_u.add(u)
                clean_uids.append(u)
        if not clean_uids:
            return 0, "Nothing to delete"
        copy_dest = dest_folder if (dest_folder and dest_folder.lower() != src_folder.lower()) else None
        q_dest = _q_folder(copy_dest) if copy_dest else None
        for i in range(0, len(clean_uids), chunk_size):
            chunk = clean_uids[i : i + chunk_size]
            uid_set = ",".join(chunk)
            if q_dest:
                st_cp, _ = conn.uid("COPY", uid_set, q_dest)
                if st_cp != "OK":
                    copied_any = False
                    for one in chunk:
                        st1, _ = conn.uid("COPY", one, q_dest)
                        if st1 == "OK":
                            copied_any = True
                    if not copied_any:
                        raise RuntimeError(f"IMAP COPY to '{copy_dest}' failed")
            st_del, _ = conn.uid("STORE", uid_set, "+FLAGS.SILENT", r"(\Deleted)")
            if st_del != "OK":
                st_del, _ = conn.uid("STORE", uid_set, "+FLAGS", r"(\Deleted)")
            if st_del != "OK":
                for one in chunk:
                    conn.uid("STORE", one, "+FLAGS", r"(\Deleted)")
        conn.expunge()
        n = len(clean_uids)
        label = f"Moved {n} email{'s' if n != 1 else ''} to {copy_dest}" if copy_dest else f"Permanently deleted {n} email{'s' if n != 1 else ''}"
        return n, label

    @api_bp.post("/mailboxes/viewer/accounts/<int:mb_id>/messages/batch-delete")
    @login_required
    def api_pulse_mbv_batch_delete(mb_id: int):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        d = request.get_json(silent=True) or {}
        folder = str(d.get("folder") or mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
        raw_uids = d.get("uids") or []
        if not isinstance(raw_uids, list) or not raw_uids:
            return jsonify({"ok": False, "error": "Select at least one email to delete"}), 400
        clean_uids: list[str] = []
        seen_u: set[str] = set()
        for u in raw_uids:
            su = str(u or "").strip()
            if su and su.isdigit() and su not in seen_u:
                seen_u.add(su)
                clean_uids.append(su)
        if not clean_uids:
            return jsonify({"ok": False, "error": "No valid email UIDs provided"}), 400
        if len(clean_uids) > 5000:
            return jsonify({"ok": False, "error": "Too many UIDs in one batch (max 5000). Use Delete All Folder instead."}), 400
        permanent = bool(d.get("permanent"))
        conn, p_cfg = None, None
        try:
            conn, p_cfg, _ = _open_mb_imap(mb, timeout=35.0)
            trash_f = None
            if not permanent:
                t_obj = next((f for f in _discover_folders(conn, mb, with_counts=False) if f["role"] == "trash"), None)
                if t_obj and t_obj["name"].lower() != folder.lower():
                    trash_f = t_obj["name"]
            deleted, action = _batch_move_or_delete_uids(
                conn, src_folder=folder, uids=clean_uids, dest_folder=trash_f
            )
            _cache_clear_mb(mb_id)
            return jsonify({"ok": True, "deleted": deleted, "uids": clean_uids, "folder": folder, "action": action})
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502
        finally:
            _safe_logout(conn)

    @api_bp.post("/mailboxes/viewer/accounts/<int:mb_id>/folders/empty")
    @login_required
    def api_pulse_mbv_empty_folder(mb_id: int):
        mb = _get_pulse_mailbox(mb_id)
        if not mb:
            return jsonify({"ok": False, "error": "Mailbox not found"}), 404
        d = request.get_json(silent=True) or {}
        req_folder = str(d.get("folder") or "").strip()
        req_role = str(d.get("role") or "").strip().lower()
        permanent = bool(d.get("permanent", True))
        conn, p_cfg = None, None
        try:
            conn, p_cfg, _ = _open_mb_imap(mb, timeout=45.0)
            folders = _discover_folders(conn, mb, with_counts=False)
            target_obj = None
            if req_folder:
                target_obj = next((f for f in folders if f["name"].lower() == req_folder.lower()), None)
            if not target_obj and req_role:
                target_obj = next((f for f in folders if f["role"] == req_role), None)

            if target_obj:
                target_folder = target_obj["name"]
                target_role = target_obj["role"]
                display_name = target_obj.get("display_name") or target_folder
            elif req_folder:
                target_folder = req_folder
                target_role = req_role or ("inbox" if req_folder.upper() == "INBOX" else "other")
                display_name = req_folder
            elif req_role == "inbox":
                target_folder = str(mb.get("inbox_folder") or "INBOX").strip() or "INBOX"
                target_role = "inbox"
                display_name = "Inbox"
            elif req_role == "spam":
                sf = str(mb.get("spam_folder") or "").strip()
                if not sf:
                    return jsonify({"ok": False, "error": "No Spam folder found on this mailbox"}), 404
                target_folder = sf
                target_role = "spam"
                display_name = "Spam"
            else:
                return jsonify({"ok": False, "error": "Specify a folder or role (inbox/spam/trash)"}), 400

            ok, _ = _sel_folder(conn, target_folder, readonly=False)
            if not ok:
                return jsonify({"ok": False, "error": f"Could not select '{target_folder}'"}), 404

            st_s, s_data = conn.uid("SEARCH", None, "ALL")
            uids: list[str] = []
            if st_s == "OK" and s_data and s_data[0]:
                raw_line = s_data[0].decode("ascii", "ignore") if isinstance(s_data[0], (bytes, bytearray)) else str(s_data[0])
                uids = [tok for tok in raw_line.split() if tok.isdigit()]

            if not uids:
                _cache_clear_mb(mb_id)
                return jsonify({
                    "ok": True,
                    "deleted": 0,
                    "folder": target_folder,
                    "role": target_role,
                    "action": f"{display_name} is already empty",
                })

            is_gmail = "gmail" in str(mb.get("imap_host") or "").lower() or any("[gmail]" in f["name"].lower() for f in folders)
            t_obj = next((f for f in folders if f["role"] == "trash"), None)
            trash_name = t_obj["name"] if (t_obj and t_obj["name"].lower() != target_folder.lower()) else None

            dest_folder = None
            if is_gmail and target_role == "inbox" and trash_name:
                dest_folder = trash_name
            elif not permanent and target_role not in ("spam", "trash") and trash_name:
                dest_folder = trash_name

            deleted, _ = _batch_move_or_delete_uids(
                conn, src_folder=target_folder, uids=uids, dest_folder=dest_folder, chunk_size=150
            )
            _cache_clear_mb(mb_id)
            verb = f"Moved {deleted} email{'s' if deleted != 1 else ''} from {display_name} to {dest_folder}" if dest_folder else f"Deleted all {deleted} email{'s' if deleted != 1 else ''} from {display_name}"
            return jsonify({
                "ok": True,
                "deleted": deleted,
                "folder": target_folder,
                "role": target_role,
                "action": verb,
            })
        except Exception as exc:
            return jsonify({"ok": False, "error": _friendly_err(exc, mb, p_cfg)}), 502
        finally:
            _safe_logout(conn)
