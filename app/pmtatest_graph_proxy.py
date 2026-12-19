#!/usr/bin/env python3
"""Isolated local SMTP -> Microsoft Graph API (/sendMail) proxy for PMTA Pulse.

Runs on each PowerMTA server at 127.0.0.1:2536 (/opt/pmtatest-oauth2/), completely
separate from mailflow-jm (/opt/mailflow-oauth2 on port 2526, Gmail on 2527, proxy on 2528).

All Microsoft Entra OAuth2 token requests AND Graph API /sendMail calls originate
directly from this PowerMTA server's own outbound IP — never from the main app server.
"""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import ctypes
import gc
import json
import os
import re
import socket
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROXY_VERSION = "2026-12-02-pmtatest-graph-v1"
ROOT = Path("/opt/pmtatest-oauth2")
CFG_PATH = ROOT / "config.json"
CERT_PATH = ROOT / "tls.crt"
KEY_PATH = ROOT / "tls.key"
LOG_PATH = ROOT / "proxy.log"
LISTEN_HOST = "127.0.0.1"
LISTEN_PORT = 2536

DEFAULT_PUBLIC_CLIENT_ID = "d3590ed6-52b3-4102-aeff-aad2292ab01c"
GRAPH_DELEGATED_SCOPE = "https://graph.microsoft.com/Mail.Send offline_access"
GRAPH_APP_SCOPE = "https://graph.microsoft.com/.default"

_MAX_LOG_BYTES = 2 * 1024 * 1024
_MAX_MSG_BYTES = 20 * 1024 * 1024

_token_cache: dict[str, tuple[float, str]] = {}
_token_lock = threading.Lock()
_log_lock = threading.Lock()

_cfg_lock = threading.Lock()
_cfg_sig: tuple[int, int] | None = None
_cfg_accounts: dict[str, dict] = {}

_ssl_lock = threading.Lock()
_srv_ssl_sig: tuple[int, int] | None = None
_srv_ssl_ctx: ssl.SSLContext | None = None

_handled_lock = threading.Lock()
_handled_count = 0

_STRIP_HEADERS = frozenset({
    "x-virtual-mta",
    "x-intended-mta",
    "x-job",
    "x-envid",
    "return-path",
    "bcc",
})

try:
    _LIBC = ctypes.CDLL("libc.so.6")
except Exception:
    _LIBC = None


def _trim_memory() -> None:
    try:
        gc.collect()
        if _LIBC is not None and hasattr(_LIBC, "malloc_trim"):
            _LIBC.malloc_trim(0)
    except Exception:
        pass


def log_line(msg: str) -> None:
    try:
        ROOT.mkdir(parents=True, exist_ok=True)
        line = time.strftime("%Y-%m-%d %H:%M:%S") + " " + (msg or "")[:500] + "\n"
        with _log_lock:
            try:
                if LOG_PATH.is_file() and LOG_PATH.stat().st_size >= _MAX_LOG_BYTES:
                    LOG_PATH.replace(LOG_PATH.with_suffix(".log.old"))
            except Exception:
                pass
            with LOG_PATH.open("a", encoding="utf-8") as fh:
                fh.write(line)
    except Exception:
        pass


def _load_accounts() -> dict[str, dict]:
    global _cfg_sig, _cfg_accounts
    try:
        st = CFG_PATH.stat()
        sig = (int(st.st_mtime_ns), int(st.st_size))
    except OSError:
        return {}
    with _cfg_lock:
        if _cfg_sig == sig:
            return _cfg_accounts
        try:
            raw = json.loads(CFG_PATH.read_text(encoding="utf-8"))
        except Exception as exc:
            log_line(f"CFG_ERR {exc}")
            return _cfg_accounts
        accs = raw.get("accounts") or {}
        norm: dict[str, dict] = {}
        for k, v in accs.items():
            if isinstance(v, dict):
                norm[str(k).strip().lower()] = v
        _cfg_sig = sig
        _cfg_accounts = norm
        return _cfg_accounts


def ensure_tls_files() -> None:
    if CERT_PATH.is_file() and KEY_PATH.is_file():
        return
    ROOT.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "openssl", "req", "-x509", "-nodes", "-newkey", "rsa:2048",
            "-keyout", str(KEY_PATH), "-out", str(CERT_PATH),
            "-days", "3650", "-subj", "/CN=127.0.0.1",
        ],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        os.chmod(KEY_PATH, 0o600)
        os.chmod(CERT_PATH, 0o600)
    except OSError:
        pass


def server_ssl_ctx() -> ssl.SSLContext:
    global _srv_ssl_sig, _srv_ssl_ctx
    ensure_tls_files()
    try:
        st_c = CERT_PATH.stat()
        st_k = KEY_PATH.stat()
        sig = (int(st_c.st_mtime_ns), int(st_k.st_mtime_ns))
    except OSError:
        sig = (0, 0)
    with _ssl_lock:
        if _srv_ssl_ctx is not None and _srv_ssl_sig == sig:
            return _srv_ssl_ctx
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(str(CERT_PATH), str(KEY_PATH))
        _srv_ssl_ctx = ctx
        _srv_ssl_sig = sig
        return ctx


def _extract_err(body: str, status_code: int) -> str:
    txt = str(body or "").strip()
    try:
        j = json.loads(txt)
        if isinstance(j, dict):
            if j.get("error_description"):
                return str(j["error_description"]).splitlines()[0][:240]
            err = j.get("error")
            if isinstance(err, dict):
                code = str(err.get("code") or "")
                msg = str(err.get("message") or "")
                return f"{code}: {msg}".strip(": ")[:240]
            if err:
                return str(err)[:240]
    except Exception:
        pass
    return " ".join(txt.split())[:240] or f"HTTP {status_code}"


def _http_post_form(url: str, data: dict[str, str], timeout: int = 25) -> tuple[int, dict, str]:
    body = urllib.parse.urlencode(data).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            code = int(getattr(resp, "status", 200) or 200)
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return code, json.loads(raw), ""
            except Exception:
                return code, {}, raw[:240]
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        return int(exc.code), {}, _extract_err(raw, int(exc.code))
    except Exception as exc:
        return 0, {}, str(exc)[:240]


def _http_post_raw(url: str, data: bytes, headers: dict[str, str], timeout: int = 40) -> tuple[int, str]:
    req = urllib.request.Request(url, data=data, method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(getattr(resp, "status", 200) or 200), ""
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        return int(exc.code), _extract_err(raw, int(exc.code))
    except Exception as exc:
        return 0, str(exc)[:240]


def _get_ropc_token(tenant_id: str, upn: str, password: str, public_client_id: str) -> tuple[str, str]:
    tid = str(tenant_id or "common").strip() or "common"
    ck = f"ropc|{tid.lower()}|{upn.lower()}"
    now = time.time()
    with _token_lock:
        hit = _token_cache.get(ck)
        if hit and hit[0] > now + 60:
            return hit[1], ""
    url = f"https://login.microsoftonline.com/{urllib.parse.quote(tid)}/oauth2/v2.0/token"
    payload = {
        "client_id": public_client_id or DEFAULT_PUBLIC_CLIENT_ID,
        "grant_type": "password",
        "username": upn,
        "password": password,
        "scope": GRAPH_DELEGATED_SCOPE,
    }
    transient = ("AADSTS50034", "AADSTS50126", "temporarily_unavailable")
    last_err = ""
    for attempt in range(3):
        code, body, err = _http_post_form(url, payload, timeout=25)
        if code == 200 and body.get("access_token"):
            tok = str(body["access_token"])
            exp = int(body.get("expires_in") or 3600)
            with _token_lock:
                _token_cache[ck] = (time.time() + max(120, exp - 120), tok)
            return tok, ""
        last_err = err or f"ROPC HTTP {code}"
        if attempt < 2 and any(t in last_err for t in transient):
            time.sleep(2.0 + attempt * 1.5)
            continue
        break
    return "", last_err


def _get_app_token(tenant_id: str, client_id: str, client_secret: str) -> tuple[str, str]:
    tid = str(tenant_id or "").strip()
    cid = str(client_id or "").strip()
    sec = str(client_secret or "").strip()
    if not (tid and cid and sec):
        return "", ""
    ck = f"app|{tid.lower()}|{cid.lower()}"
    now = time.time()
    with _token_lock:
        hit = _token_cache.get(ck)
        if hit and hit[0] > now + 60:
            return hit[1], ""
    url = f"https://login.microsoftonline.com/{urllib.parse.quote(tid)}/oauth2/v2.0/token"
    code, body, err = _http_post_form(
        url,
        {
            "client_id": cid,
            "client_secret": sec,
            "grant_type": "client_credentials",
            "scope": GRAPH_APP_SCOPE,
        },
        timeout=25,
    )
    if code == 200 and body.get("access_token"):
        tok = str(body["access_token"])
        exp = int(body.get("expires_in") or 3600)
        with _token_lock:
            _token_cache[ck] = (time.time() + max(120, exp - 120), tok)
        return tok, ""
    return "", err or f"App token HTTP {code}"


def _prepare_graph_mime(data: bytes, upn: str, rcpts: list[str]) -> bytes:
    """Strip internal PMTA headers, bind From mailbox to exact UPN, normalize CRLF."""
    text = data.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    if "\n\n" in text:
        head, body = text.split("\n\n", 1)
    else:
        head, body = text, ""

    kept: list[str] = []
    skip_cont = False
    has_from = False
    has_to = False
    for line in head.split("\n"):
        if line and line[0] in (" ", "\t"):
            if not skip_cont:
                kept.append(line)
            continue
        skip_cont = False
        if ":" in line:
            hname, hval = line.split(":", 1)
            hlow = hname.strip().lower()
            if hlow in _STRIP_HEADERS:
                skip_cont = True
                continue
            if hlow == "from":
                has_from = True
                skip_cont = True
                val = hval.strip()
                disp = ""
                if val.startswith('"') and '" <' in val:
                    disp = val[1 : val.find('" <')].replace('\\"', '"')
                elif "<" in val:
                    cand = val.split("<", 1)[0].strip().strip('"')
                    if cand and "@" not in cand:
                        disp = cand
                if disp and "@" not in disp:
                    safe_disp = disp.replace("\\", "\\\\").replace('"', '\\"')
                    kept.append(f'From: "{safe_disp}" <{upn}>')
                else:
                    kept.append(f"From: <{upn}>")
                continue
            if hlow == "to":
                has_to = True
                hlow_val = hval.lower()
                if rcpts and not any(r.lower() in hlow_val for r in rcpts):
                    skip_cont = True
                    kept.append("To: " + ", ".join(f"<{r}>" for r in rcpts))
                else:
                    kept.append(line)
                continue
        kept.append(line)

    if not has_from:
        kept.insert(0, f"From: <{upn}>")
    if not has_to and rcpts:
        kept.append("To: " + ", ".join(f"<{r}>" for r in rcpts))

    out = "\r\n".join(kept) + "\r\n\r\n" + body.replace("\n", "\r\n")
    return out.encode("utf-8", errors="replace")


def _addr(raw: str) -> str:
    s = str(raw or "").strip()
    m = re.search(r"<([^>]+)>", s)
    if m:
        return m.group(1).strip()
    return s.strip("<> \t\r\n")


def _extract_from_email(data: bytes) -> str:
    head = data.split(b"\r\n\r\n", 1)[0] if b"\r\n\r\n" in data else data.split(b"\n\n", 1)[0]
    for line in head.decode("utf-8", errors="replace").splitlines():
        if line.lower().startswith("from:"):
            val = _addr(line.split(":", 1)[1])
            if "@" in val:
                return val.lower()
    return ""


def relay_graph(auth_user: str, mail_from: str, rcpts: list[str], data: bytes) -> tuple[int, str]:
    accounts = _load_accounts()
    upn = ""
    acc = None
    for cand in (auth_user, _addr(mail_from), _extract_from_email(data)):
        c = str(cand or "").strip().lower()
        if c and c in accounts:
            upn = c
            acc = accounts[c]
            break
    if not acc or not upn:
        return 550, f"5.7.1 Unknown PMTA Pulse Graph mailbox: {auth_user or mail_from}"

    tenant_id = str(acc.get("tenant_id") or "common").strip() or "common"
    password = str(acc.get("password") or "").strip()
    pub_cid = str(acc.get("public_client_id") or DEFAULT_PUBLIC_CLIENT_ID).strip()
    app_cid = str(acc.get("client_id") or "").strip()
    app_sec = str(acc.get("client_secret") or "").strip()

    raw_mime = _prepare_graph_mime(data, upn, rcpts)
    encoded = base64.b64encode(raw_mime)

    ropc_err = ""
    # 1. Primary: Delegated user OAuth2 token (ROPC) -> /v1.0/me/sendMail from THIS PowerMTA server IP
    if password:
        utok, ropc_err = _get_ropc_token(tenant_id, upn, password, pub_cid)
        if utok:
            code, err = _http_post_raw(
                "https://graph.microsoft.com/v1.0/me/sendMail",
                encoded,
                {"Authorization": f"Bearer {utok}", "Content-Type": "text/plain"},
            )
            if code in (200, 202):
                log_line(f"OK ROPC {upn} -> {','.join(rcpts)[:80]} HTTP {code}")
                return 250, f"2.0.0 OK (Graph API /me/sendMail HTTP {code})"
            ropc_err = f"HTTP {code} {err}"
            log_line(f"ROPC_FAIL {upn} {ropc_err[:160]}")
            if code in (0, 429, 500, 502, 503, 504):
                return 451, f"4.4.1 Graph temporary error: {ropc_err[:200]}"
            if code in (401, 403):
                with _token_lock:
                    _token_cache.pop(f"ropc|{tenant_id.lower()}|{upn.lower()}", None)
        else:
            log_line(f"ROPC_TOK_FAIL {upn} {ropc_err[:160]}")

    # 2. Fallback: Tenant App-Only token -> /v1.0/users/{upn}/sendMail from THIS PowerMTA server IP
    app_err = ""
    if app_cid and app_sec:
        atok, app_err = _get_app_token(tenant_id, app_cid, app_sec)
        if atok:
            url = f"https://graph.microsoft.com/v1.0/users/{urllib.parse.quote(upn)}/sendMail"
            code, err = _http_post_raw(
                url,
                encoded,
                {"Authorization": f"Bearer {atok}", "Content-Type": "text/plain"},
            )
            if code in (200, 202):
                log_line(f"OK APP {upn} -> {','.join(rcpts)[:80]} HTTP {code}")
                return 250, f"2.0.0 OK (Graph API /users/sendMail HTTP {code})"
            app_err = f"HTTP {code} {err}"
            log_line(f"APP_FAIL {upn} {app_err[:160]}")
            if code in (0, 429, 500, 502, 503, 504):
                return 451, f"4.4.1 Graph temporary error: {app_err[:200]}"
            if code in (401, 403):
                with _token_lock:
                    _token_cache.pop(f"app|{tenant_id.lower()}|{app_cid.lower()}", None)
                return 535, f"5.7.8 Graph auth failed: {app_err[:200]}"
            return 550, f"5.7.1 Graph rejected: {app_err[:200]}"

    combined = app_err or ropc_err or "Graph API authentication failed"
    smtp_code = 535 if any(k in combined.lower() for k in ("aadsts", "401", "403", "unauthorized", "invalid_grant")) else 550
    return smtp_code, f"5.7.8 {combined[:220]}"


def _readline(f) -> str:
    line = f.readline(65536)
    if not line:
        return ""
    return line.decode("utf-8", errors="replace").rstrip("\r\n")


def _send(conn: socket.socket, msg: str) -> None:
    conn.sendall((msg + "\r\n").encode("utf-8", errors="replace"))


def handle(conn: socket.socket) -> None:
    f = conn.makefile("rb")
    auth_user = ""
    mail_from = ""
    rcpts: list[str] = []
    in_tls = False

    _send(conn, f"220 pmtatest-graph-proxy ESMTP {PROXY_VERSION}")
    while True:
        line = _readline(f)
        if not line:
            return
        cmd_parts = line.split(None, 1)
        cmd = cmd_parts[0].upper()
        arg = cmd_parts[1] if len(cmd_parts) > 1 else ""

        if cmd == "EHLO":
            _send(conn, "250-pmtatest-graph-proxy")
            if not in_tls:
                _send(conn, "250-STARTTLS")
            _send(conn, "250-AUTH PLAIN LOGIN")
            _send(conn, f"250-SIZE {_MAX_MSG_BYTES}")
            _send(conn, "250 8BITMIME")
        elif cmd == "HELO":
            _send(conn, "250 pmtatest-graph-proxy")
        elif cmd == "STARTTLS":
            if in_tls:
                _send(conn, "454 TLS already active")
                continue
            _send(conn, "220 Ready to start TLS")
            try:
                f.close()
                conn = server_ssl_ctx().wrap_socket(conn, server_side=True)
                f = conn.makefile("rb")
                in_tls = True
            except Exception as exc:
                log_line(f"TLS_ERR {exc}")
                return
        elif cmd == "AUTH":
            ap = arg.split(None, 1)
            mech = ap[0].upper() if ap else ""
            if mech == "PLAIN":
                b64 = ap[1].strip() if len(ap) > 1 else ""
                if not b64:
                    _send(conn, "334 ")
                    b64 = _readline(f).strip()
                try:
                    raw = base64.b64decode(b64).decode("utf-8", errors="replace")
                    parts = raw.split("\x00")
                    if len(parts) >= 2:
                        auth_user = (parts[1] or parts[0]).strip().lower()
                except Exception:
                    pass
                _send(conn, "235 2.7.0 Authentication successful")
            elif mech == "LOGIN":
                if len(ap) > 1 and ap[1].strip():
                    ub64 = ap[1].strip()
                else:
                    _send(conn, "334 VXNlcm5hbWU6")
                    ub64 = _readline(f).strip()
                try:
                    auth_user = base64.b64decode(ub64).decode("utf-8", errors="replace").strip().lower()
                except Exception:
                    auth_user = ""
                _send(conn, "334 UGFzc3dvcmQ6")
                _readline(f)
                _send(conn, "235 2.7.0 Authentication successful")
            else:
                _send(conn, "504 Unrecognized authentication type")
        elif cmd == "MAIL":
            m = re.search(r"FROM:\s*(.+)", arg, re.I)
            mail_from = _addr(m.group(1).split()[0]) if m else ""
            rcpts = []
            _send(conn, "250 2.1.0 OK")
        elif cmd == "RCPT":
            m = re.search(r"TO:\s*(.+)", arg, re.I)
            r = _addr(m.group(1).split()[0]) if m else ""
            if r:
                rcpts.append(r)
            _send(conn, "250 2.1.5 OK")
        elif cmd == "DATA":
            _send(conn, "354 Start mail input; end with <CRLF>.<CRLF>")
            chunks: list[bytes] = []
            size = 0
            while True:
                raw_ln = f.readline(65536)
                if not raw_ln:
                    return
                if raw_ln in (b".\r\n", b".\n"):
                    break
                if raw_ln.startswith(b".."):
                    raw_ln = raw_ln[1:]
                size += len(raw_ln)
                if size <= _MAX_MSG_BYTES:
                    chunks.append(raw_ln)
            if size > _MAX_MSG_BYTES:
                _send(conn, "552 5.3.4 Message exceeds fixed maximum message size")
                continue
            code, resp_msg = relay_graph(auth_user, mail_from, rcpts, b"".join(chunks))
            _send(conn, f"{code} {resp_msg}")
            mail_from = ""
            rcpts = []
        elif cmd == "RSET":
            mail_from = ""
            rcpts = []
            _send(conn, "250 OK")
        elif cmd == "NOOP":
            _send(conn, "250 OK")
        elif cmd == "QUIT":
            _send(conn, "221 Bye")
            return
        else:
            _send(conn, "500 Command unrecognized")


def _safe(conn: socket.socket) -> None:
    global _handled_count
    try:
        conn.settimeout(120)
        handle(conn)
    except Exception as exc:
        log_line(f"CONN_ERR {exc}")
    finally:
        try:
            conn.close()
        except Exception:
            pass
        do_trim = False
        with _handled_lock:
            _handled_count += 1
            if _handled_count % 200 == 0:
                do_trim = True
        if do_trim:
            _trim_memory()


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    ensure_tls_files()
    try:
        threading.stack_size(512 * 1024)
    except Exception:
        pass
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((LISTEN_HOST, LISTEN_PORT))
    sock.listen(128)
    log_line(f"STARTED {PROXY_VERSION} on {LISTEN_HOST}:{LISTEN_PORT}")
    with ThreadPoolExecutor(max_workers=24, thread_name_prefix="pt-graph") as pool:
        while True:
            conn, _addr = sock.accept()
            pool.submit(_safe, conn)


if __name__ == "__main__":
    main()
