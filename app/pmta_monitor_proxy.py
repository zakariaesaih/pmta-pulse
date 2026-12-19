"""Proxy PMTA web monitor through the app.

Fast path: direct HTTP Keep-Alive connection pool from the app server to the MTA
server's PMTA HTTP management port (authorized via locked http-access + firewall
for the app server IP only). Falls back automatically to SSH localhost curl if
direct HTTP is unreachable. Static assets are cached in RAM + shared /tmp across
all Gunicorn workers.
"""

from __future__ import annotations

import base64
import hashlib
import html
import json
import os
import re
import shlex
import threading
import time
from pathlib import Path
from typing import Any

import psycopg2.extras
import requests
from requests.adapters import HTTPAdapter

from app.discovery import get_server as _pulse_get_server
from app.pmta_client import (
    _connect_ssh as _connect,
    discard_ssh_client as forget_ssh_client,
    get_ssh_client as _pulse_get_ssh_client,
    run_ssh as _run,
)


def get_ssh_client(server_id: int, server: dict[str, Any]):
    return _pulse_get_ssh_client(server)


def _read_http_mgmt_port(client) -> int:
    _rc, out = _run(
        client,
        "grep -hEi '^[[:space:]]*http-mgmt-port[[:space:]]+[0-9]+' /etc/pmta/config /etc/pmta/parameters/* 2>/dev/null | tail -n 1",
        timeout=10,
    )
    m = re.search(r"http-mgmt-port\s+(\d+)", out or "", re.I)
    return int(m.group(1)) if m else 2345

_http_port_cache: dict[int, tuple[float, int]] = {}
_HTTP_PORT_TTL = 600.0
_server_cache: dict[int, tuple[float, dict[str, Any]]] = {}
_SERVER_TTL = 60.0
_asset_cache: dict[tuple[int, str], tuple[float, int, dict[str, str], bytes]] = {}
_ASSET_TTL = 3600.0
_direct_backoff: dict[int, float] = {}  # server_id -> monotonic timestamp until retry direct
_DIRECT_BACKOFF_SEC = 20.0
_DISK_CACHE_DIR = Path("/tmp/pulse_pmta_mon_assets_v2")
_cache_lock = threading.Lock()

_HTTP_SESSION = requests.Session()
_HTTP_ADAPTER = HTTPAdapter(pool_connections=32, pool_maxsize=64, max_retries=0)
_HTTP_SESSION.mount("http://", _HTTP_ADAPTER)
_HTTP_SESSION.mount("https://", _HTTP_ADAPTER)

_MIME_BY_EXT = {
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".gif": "image/gif",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
}

_STATIC_EXTS = (".css", ".js", ".gif", ".png", ".jpg", ".jpeg", ".ico", ".svg", ".woff", ".woff2", ".ttf")


def clear_monitor_caches(server_id: int | None = None) -> None:
    with _cache_lock:
        if server_id is None:
            _server_cache.clear()
            _http_port_cache.clear()
            _direct_backoff.clear()
        else:
            sid = int(server_id)
            _server_cache.pop(sid, None)
            _http_port_cache.pop(sid, None)
            _direct_backoff.pop(sid, None)


def _is_binary_path(path: str) -> bool:
    lower = (path or "").lower().split("?")[0]
    return lower.endswith(_STATIC_EXTS)


def _is_static_asset(path: str) -> bool:
    lower = (path or "").lower().split("?")[0]
    return lower.endswith(_STATIC_EXTS)


def _load_server(server_id: int) -> dict[str, Any]:
    sid = int(server_id)
    now = time.time()
    hit = _server_cache.get(sid)
    if hit and now - hit[0] < _SERVER_TTL:
        return hit[1]
    row = _pulse_get_server(sid, include_secrets=True)
    if not row:
        raise ValueError("Server not found")
    data = dict(row)
    _server_cache[sid] = (now, data)
    return data


def _disk_cache_paths(server_id: int, cache_key: str) -> tuple[Path, Path]:
    h = hashlib.sha256(f"{server_id}:{cache_key}".encode("utf-8")).hexdigest()[:32]
    return _DISK_CACHE_DIR / f"{h}.meta", _DISK_CACHE_DIR / f"{h}.bin"


def _asset_cache_get(server_id: int, cache_key: str) -> tuple[int, dict[str, str], bytes] | None:
    now = time.time()
    mem_key = (int(server_id), cache_key)
    hit = _asset_cache.get(mem_key)
    if hit and now - hit[0] < _ASSET_TTL:
        return hit[1], dict(hit[2]), hit[3]
    try:
        meta_p, bin_p = _disk_cache_paths(int(server_id), cache_key)
        if meta_p.is_file() and bin_p.is_file():
            mtime = meta_p.stat().st_mtime
            if now - mtime < _ASSET_TTL:
                meta = json.loads(meta_p.read_text(encoding="utf-8"))
                body = bin_p.read_bytes()
                status = int(meta.get("status") or 200)
                hdrs = dict(meta.get("headers") or {})
                _asset_cache[mem_key] = (mtime, status, hdrs, body)
                return status, dict(hdrs), body
    except Exception:
        pass
    return None


def _asset_cache_put(server_id: int, cache_key: str, status: int, headers: dict[str, str], body: bytes) -> None:
    now = time.time()
    mem_key = (int(server_id), cache_key)
    with _cache_lock:
        if len(_asset_cache) > 500:
            _asset_cache.clear()
        _asset_cache[mem_key] = (now, status, dict(headers), body)
    try:
        _DISK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        meta_p, bin_p = _disk_cache_paths(int(server_id), cache_key)
        tmp_b = bin_p.with_suffix(".tmp")
        tmp_m = meta_p.with_suffix(".tmp")
        tmp_b.write_bytes(body)
        tmp_m.write_text(json.dumps({"status": status, "headers": headers}), encoding="utf-8")
        os.replace(tmp_b, bin_p)
        os.replace(tmp_m, meta_p)
    except Exception:
        pass


def _guess_content_type(path: str, body: bytes) -> str:
    lower = (path or "").lower()
    for ext, mime in _MIME_BY_EXT.items():
        if lower.endswith(ext) or f"{ext}?" in lower:
            return mime
    if body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
        return "text/html; charset=utf-8"
    if b"{" in body[:80] and b"}" in body[:200]:
        return "application/json; charset=utf-8"
    return "text/plain; charset=utf-8"


def _cached_http_port(server_id: int, client, default: int) -> int:
    now = time.time()
    hit = _http_port_cache.get(int(server_id))
    if hit and now - hit[0] < _HTTP_PORT_TTL:
        return hit[1]
    port = _read_http_mgmt_port(client, default)
    _http_port_cache[int(server_id)] = (now, port)
    return port


def _proxy_path(proxy_base: str, target: str) -> str:
    if not target:
        return proxy_base.rstrip("/") + "/"
    if target.startswith(("http://", "https://", "//", "javascript:", "#", "data:", "mailto:")):
        return target
    base = proxy_base.rstrip("/")
    stripped = target.split("?", 1)[0]
    if stripped == base or stripped.startswith(base + "/"):
        return target
    if target.startswith("/"):
        return f"{base}{target}"
    return f"{base}/{target}"


def _rewrite_html(body: str, proxy_base: str, direct_base: str = "") -> str:
    """Keep every asset on the same-origin proxy so the iframe can render."""
    del direct_base

    def repl_quoted(match: re.Match) -> str:
        attr, quote, path = match.group(1), match.group(2), match.group(3)
        return f"{attr}={quote}{_proxy_path(proxy_base, path)}{quote}"

    body = re.sub(r'\b(href|src|action)=(["\'])([^"\']*)\2', repl_quoted, body, flags=re.I)

    def repl_unquoted(match: re.Match) -> str:
        attr, path = match.group(1), match.group(2)
        return f'{attr}="{_proxy_path(proxy_base, path)}"'

    body = re.sub(
        r'\b(href|src|action)=([^"\'\s>]+)',
        repl_unquoted,
        body,
        flags=re.I,
    )
    body = re.sub(
        r'<meta[^>]+http-equiv=["\']refresh["\'][^>]*>',
        "",
        body,
        flags=re.I,
    )
    body = re.sub(
        r"<script>\s*setTimeout\(\s*function\(\)\s*\{\s*location\.reload\(\);\s*\}\s*,\s*\d+\s*\)\s*;\s*</script>",
        "",
        body,
        flags=re.I,
    )
    return body


def _rewrite_pmta5_js(body: str, proxy_base: str) -> str:
    """Point the PMTA 5 monitor at this proxy instead of the server root."""
    base = proxy_base.rstrip("/")
    body = body.replace(
        'this.pmtaUrl=t?"https://"+t+":"+a:""',
        f'this.pmtaUrl=t?"https://"+t+":"+a:"{base}"',
    )
    body = body.replace('l.p="/ui/"', f'l.p="{base}/ui/"')
    body = body.replace("l.p='/ui/'", f"l.p='{base}/ui/'")
    body = body.replace('"homepage":"/ui"', f'"homepage":"{base}/ui"')
    body = body.replace("return S.a.post(a,n,r)", "return S.a.post(a,n)")
    return body


def _redirect(location: str) -> tuple[int, dict[str, str], bytes]:
    headers = {
        "Location": location,
        "Cache-Control": "no-store",
        "X-Frame-Options": "SAMEORIGIN",
    }
    return 302, headers, b""


def _location_path(header_text: str) -> str:
    for line in header_text.splitlines():
        if line.lower().startswith("location:"):
            target = line.split(":", 1)[1].strip()
            if "://" in target:
                target = target.split("://", 1)[1]
                target = target.split("/", 1)[1] if "/" in target else ""
                target = "/" + target
            if target.startswith("/"):
                return target
    return ""


def _normalize_location(target: str) -> str:
    t = (target or "").strip()
    if "://" in t:
        t = t.split("://", 1)[1]
        t = "/" + t.split("/", 1)[1] if "/" in t else "/"
    return t if t.startswith("/") else ""


def _direct_http_exchange(
    server_ip: str,
    http_port: int,
    path: str,
    q: str,
    *,
    method: str = "GET",
    payload: bytes | None = None,
    content_type: str | None = None,
    timeout: tuple[float, float] = (2.2, 8.0),
) -> tuple[int, dict[str, str], bytes]:
    url = f"http://{server_ip}:{http_port}/{path}{q}"
    req_headers: dict[str, str] = {"Accept": "*/*"}
    if method.upper() == "POST":
        req_headers["Content-Type"] = (content_type or "application/octet-stream").replace("\r", "").replace("\n", "")
        resp = _HTTP_SESSION.post(url, data=payload or b"", headers=req_headers, allow_redirects=False, timeout=(2.5, 15.0))
    else:
        resp = _HTTP_SESSION.get(url, headers=req_headers, allow_redirects=False, timeout=timeout)
    resp_hdrs = {k.lower(): v for k, v in resp.headers.items()}
    return int(resp.status_code), resp_hdrs, resp.content


def _curl_exchange(
    client,
    url: str,
    binary: bool,
    method: str = "GET",
    payload: bytes | None = None,
    content_type: str | None = None,
) -> tuple[int, str, bytes]:
    target = shlex.quote(url)
    marker = "MFMON7"
    posting = (method or "GET").upper() == "POST"
    if binary:
        body_cmd = 'base64 -w0 "$b"; echo'
        timeout = 15
        curl_max = 10
    else:
        body_cmd = 'cat "$b"'
        timeout = 25 if posting else 12
        curl_max = 15 if posting else 8
    upload = ""
    extra = ""
    cleanup = 'rm -f "$h" "$b"'
    if posting:
        raw = payload or b""
        if len(raw) > 512_000:
            raise RuntimeError("monitor command is too large")
        encoded = shlex.quote(base64.b64encode(raw).decode())
        ctype = (content_type or "application/octet-stream").replace("\r", "").replace("\n", "")
        header = shlex.quote("Content-Type: " + ctype)
        upload = f'p=$(mktemp); printf %s {encoded} | base64 -d > "$p"; '
        extra = f'-X POST -H {header} --data-binary @"$p" '
        cleanup = 'rm -f "$h" "$b" "$p"'
    cmd = (
        f"h=$(mktemp); b=$(mktemp); {upload}"
        f"code=$(curl -sS -m {curl_max} -D \"$h\" -o \"$b\" -w '%{{http_code}}' "
        f"-H 'Accept: */*' {extra}{target}); "
        f"echo {marker}CODE $code; echo {marker}HDR; cat \"$h\"; echo; echo {marker}BODY; "
        f"{body_cmd}; echo; echo {marker}END; {cleanup}"
    )
    _, out = _run(client, cmd, timeout=timeout)
    code_at = out.find(f"{marker}CODE ")
    hdr_at = out.find(f"{marker}HDR")
    body_at = out.find(f"{marker}BODY")
    end_at = out.rfind(f"{marker}END")
    if code_at < 0 or hdr_at < 0 or body_at < 0:
        raise RuntimeError(out[:180] or "empty monitor response")
    code_str = out[code_at + len(f"{marker}CODE ") : hdr_at].strip()
    status_m = re.match(r"(\d{3})", code_str)
    status = int(status_m.group(1)) if status_m else 502
    headers = out[hdr_at + len(f"{marker}HDR") : body_at]
    raw = out[body_at + len(f"{marker}BODY") : end_at if end_at > body_at else None]
    if binary:
        body = base64.b64decode(raw.strip() or b"")
    else:
        body = raw.encode("utf-8", errors="replace")
        if body.endswith(b"\n"):
            body = body[:-1]
    return status, headers, body


def _unavailable_page(message: str, http_port: Any, server_id: int | None = None) -> tuple[int, dict[str, str], bytes]:
    button = ""
    if server_id:
        button = (
            "<br><br><button id=\"pmta-restart\" type=\"button\" "
            "style=\"background:#2563eb;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer\">"
            "Restart PMTA</button>"
            "<pre id=\"pmta-restart-log\" style=\"white-space:pre-wrap;color:#94a3b8\"></pre>"
            "<script>"
            "document.getElementById('pmta-restart').onclick=function(){"
            "var b=this;b.disabled=true;b.textContent='Restarting...';"
            f"fetch('/api/mta-servers/{int(server_id)}/pmta-restart',{{method:'POST',credentials:'same-origin',headers:{{'Content-Type':'application/json'}},body:'{{}}'}})"
            ".then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j};});})"
            ".then(function(x){document.getElementById('pmta-restart-log').textContent=(x.j.log||x.j.error||'');"
            "if(x.j.ok){setTimeout(function(){location.reload();},700);}else{b.disabled=false;b.textContent='Restart PMTA';}})"
            ".catch(function(e){b.disabled=false;b.textContent='Restart PMTA';document.getElementById('pmta-restart-log').textContent=String(e);});"
            "};"
            "</script>"
        )
    body = (
        '<!doctype html><html><body style="font-family:sans-serif;padding:16px;'
        'background:#0f1419;color:#cbd5e1;font-size:14px">'
        f"<b>PMTA web monitor not reachable</b> (port {html.escape(str(http_port))}).<br>"
        f'<span style="color:#94a3b8">{html.escape(str(message))[:300]}</span><br><br>'
        "PMTA is stopped. Click Restart PMTA. The queue stays on disk."
        f"{button}"
        "</body></html>"
    )
    headers = {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "SAMEORIGIN",
        "Cache-Control": "no-store, no-cache, must-revalidate",
    }
    return 503, headers, body.encode("utf-8")


def _posted_field(payload: bytes | None, name: str) -> str:
    text = (payload or b"").decode("utf-8", "replace")
    marker = f'name="{name}"'
    at = text.find(marker)
    if at >= 0:
        chunk = text[at:].split("\r\n\r\n", 1)
        if len(chunk) == 2:
            return chunk[1].split("\r\n", 1)[0].strip()
    try:
        from urllib.parse import parse_qs

        values = parse_qs(text, keep_blank_values=True).get(name) or []
    except Exception:
        values = []
    return (values[0] if values else "").strip()


def _monitor_restart_response(client, payload: bytes | None) -> tuple[int, dict[str, str], bytes]:
    """PMTA 5 has no restart command. Restart systemd and answer the monitor page."""
    from app.pmta_ssh import restart_pmta

    ok, log = restart_pmta(client)
    since = ""
    for line in (log or "").splitlines():
        if "Active:" in line and "since" in line:
            since = " ".join(line.split())
            break
    if ok:
        data = "PMTA restarted."
        if since:
            data += "\n" + since
        status = "success"
        message = ""
    else:
        data = ""
        status = "fail"
        message = "Restart failed"
    body = json.dumps({
        "data": data,
        "CSRFToken": _posted_field(payload, "CSRFToken"),
        "status": status,
        "message": message,
    }).encode()
    return 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "SAMEORIGIN",
    }, body


def _finalize_get_response(
    server_id: int,
    path: str,
    q: str,
    base: str,
    status: int,
    body: bytes,
    asset: bool,
    resp_ct: str = "",
) -> tuple[int, dict[str, str], bytes]:
    content_type = _guess_content_type(path or "index.html", body)
    if resp_ct and not asset and not content_type.startswith(("text/html", "application/javascript")):
        content_type = resp_ct
    if content_type.startswith("text/html"):
        text = body.decode("utf-8", errors="replace")
        if "PowerMTA" in text or "<html" in text.lower():
            text = _rewrite_html(text, base)
        body = text.encode("utf-8")
    elif "javascript" in content_type or (path or "").lower().split("?")[0].endswith(".js"):
        text = _rewrite_pmta5_js(body.decode("utf-8", errors="replace"), base)
        body = text.encode("utf-8")
        content_type = "application/javascript; charset=utf-8"

    headers: dict[str, str] = {
        "Content-Type": content_type,
        "X-Frame-Options": "SAMEORIGIN",
    }
    if content_type.startswith("text/html"):
        headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        headers["Pragma"] = "no-cache"
    elif asset:
        # PMTA 5 hashed static bundles (/ui/static/...) are safe to cache in browser + shared disk cache
        if "/static/" in f"/{path}" or path.startswith("ui/static/"):
            headers["Cache-Control"] = "public, max-age=3600"
        else:
            headers["Cache-Control"] = "public, max-age=300"
        _asset_cache_put(server_id, path + q, status, headers, body)
    return status, headers, body


def _try_direct_fetch(
    server_id: int,
    server_ip: str,
    http_port: int,
    path: str,
    q: str,
    base: str,
    asset: bool,
    method: str,
    payload: bytes | None,
    content_type: str | None,
) -> tuple[int, dict[str, str], bytes] | None:
    if not server_ip:
        return None
    if time.monotonic() < _direct_backoff.get(int(server_id), 0.0):
        return None
    try:
        if (method or "GET").upper() == "POST":
            status, resp_hdrs, resp_body = _direct_http_exchange(
                server_ip, http_port, path, q, method="POST", payload=payload, content_type=content_type
            )
            if status in (401, 403):
                # Direct IP does not yet have admin access; fall back to SSH localhost
                _direct_backoff[int(server_id)] = time.monotonic() + _DIRECT_BACKOFF_SEC
                return None
            ctype = resp_hdrs.get("content-type") or "application/json; charset=utf-8"
            return status, {
                "Content-Type": ctype,
                "Cache-Control": "no-store",
                "X-Frame-Options": "SAMEORIGIN",
            }, resp_body

        status, resp_hdrs, resp_body = _direct_http_exchange(server_ip, http_port, path, q, method="GET")
        if status in (401, 403):
            _direct_backoff[int(server_id)] = time.monotonic() + _DIRECT_BACKOFF_SEC
            return None
        if status in (301, 302, 303, 307, 308):
            loc = _normalize_location(resp_hdrs.get("location", ""))
            if loc.startswith("/ui"):
                loc_path, _, loc_q = loc.partition("?")
                if loc_path.rstrip("/") == "/ui":
                    loc_path = "/ui/"
                dest = f"{base}{loc_path}" + (f"?{loc_q}" if loc_q else "")
                return _redirect(dest)
            hops = 0
            cur_path = path
            while status in (301, 302, 303, 307, 308) and hops < 3:
                loc = _normalize_location(resp_hdrs.get("location", ""))
                if not loc:
                    break
                hops += 1
                loc_path, _, loc_q = loc.partition("?")
                cur_path = loc_path.lstrip("/")
                status, resp_hdrs, resp_body = _direct_http_exchange(
                    server_ip, http_port, cur_path, f"?{loc_q}" if loc_q else "", method="GET"
                )
            path = cur_path
        if status != 200:
            return None
        if _is_binary_path(path) and not resp_body:
            return None
        return _finalize_get_response(
            server_id, path, q, base, status, resp_body, asset, resp_ct=resp_hdrs.get("content-type", "")
        )
    except Exception:
        _direct_backoff[int(server_id)] = time.monotonic() + _DIRECT_BACKOFF_SEC
        return None


def fetch_monitor(
    server_id: int,
    subpath: str = "",
    query: str = "",
    *,
    proxy_base: str | None = None,
    method: str = "GET",
    body: bytes | None = None,
    content_type: str | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Fast pooled HTTP Keep-Alive proxy with cross-worker asset cache and automatic SSH fallback."""
    path = subpath.lstrip("/")
    if any(part == ".." for part in path.split("/")):
        raise ValueError("bad path")
    q = f"?{query}" if query else ""
    base = (proxy_base or f"/pmta/monitor/{server_id}").rstrip("/")
    if path == "ui":
        return _redirect(f"{base}/ui/{q}")

    asset = _is_static_asset(path)
    is_post = (method or "GET").upper() == "POST"
    if asset and not is_post:
        cached = _asset_cache_get(int(server_id), path + q)
        if cached is not None:
            return cached

    server = _load_server(server_id)
    server_ip = str(server.get("main_ip") or server.get("host") or "").strip()
    cached_port = _http_port_cache.get(int(server_id))
    http_port: int = int(cached_port[1]) if (cached_port and time.time() - cached_port[0] < _HTTP_PORT_TTL) else int(server.get("pmta_http_port") or 2345)

    # Special case: PMTA 5 restart command must run systemd restart over SSH
    is_restart_cmd = is_post and path.rstrip("/") == "command" and _posted_field(body, "command").strip().lower() in {
        "restart",
        "restart pmta",
    }

    # Fast path: direct Keep-Alive HTTP from app server -> MTA server (20-50ms instead of 1000ms SSH)
    if not is_restart_cmd:
        direct_res = _try_direct_fetch(
            server_id, server_ip, http_port, path, q, base, asset, method, body, content_type
        )
        if direct_res is not None:
            return direct_res

    # Fallback path: SSH localhost curl (used only if direct port is unreachable or restart command)
    try:
        client = get_ssh_client(server_id, server)
        http_port = _cached_http_port(server_id, client, int(http_port))
    except Exception as exc:
        if asset:
            raise
        try:
            forget_ssh_client(server_id)
            client = _connect(server)
            http_port = _cached_http_port(server_id, client, int(http_port))
        except Exception as exc2:
            return _unavailable_page(f"SSH to the server failed: {exc2}", http_port, server_id)

    if is_post:
        if is_restart_cmd:
            return _monitor_restart_response(client, body)
        url = f"http://127.0.0.1:{http_port}/{path}{q}"
        try:
            status, resp_headers, resp_body = _curl_exchange(
                client,
                url,
                False,
                method="POST",
                payload=body or b"",
                content_type=content_type,
            )
        except Exception as exc:
            message = str(exc).replace('"', "'")[:180]
            return 502, {"Content-Type": "application/json; charset=utf-8"}, (
                '{"status":"fail","message":"' + message + '"}'
            ).encode()
        ctype = "application/json; charset=utf-8"
        for line in (resp_headers or "").splitlines():
            if line.lower().startswith("content-type:"):
                ctype = line.split(":", 1)[1].strip() or ctype
                break
        headers = {
            "Content-Type": ctype,
            "Cache-Control": "no-store",
            "X-Frame-Options": "SAMEORIGIN",
        }
        return status, headers, resp_body

    urls = [
        f"http://127.0.0.1:{http_port}/{path}{q}",
    ]
    last_err = ""
    binary = _is_binary_path(path)
    for url in urls:
        try:
            status, resp_headers, resp_body = _curl_exchange(client, url, binary)
        except Exception as exc:
            last_err = str(exc)[:200]
            continue
        if status in (301, 302, 303, 307, 308):
            loc = _location_path(resp_headers)
            if loc.startswith("/ui"):
                loc_path, _, loc_q = loc.partition("?")
                if loc_path.rstrip("/") == "/ui":
                    loc_path = "/ui/"
                dest = f"{base}{loc_path}"
                if loc_q:
                    dest += "?" + loc_q
                return _redirect(dest)
        hops = 0
        while status in (301, 302, 303, 307, 308) and hops < 3:
            loc = _location_path(resp_headers)
            if not loc:
                break
            hops += 1
            loc_path, _, loc_q = loc.partition("?")
            try:
                status, resp_headers, resp_body = _curl_exchange(
                    client,
                    f"http://127.0.0.1:{http_port}{loc_path}" + (f"?{loc_q}" if loc_q else ""),
                    _is_binary_path(loc_path),
                )
            except Exception as exc:
                last_err = str(exc)[:200]
                status = 502
                break
        if status != 200:
            last_err = f"HTTP {status}"
            continue
        if binary and not resp_body:
            last_err = "Empty asset"
            continue
        return _finalize_get_response(server_id, path, q, base, status, resp_body, asset)

    if asset:
        raise RuntimeError(last_err or "PMTA monitor asset not reachable")
    return _unavailable_page(last_err or "No response from the monitor", http_port, server_id)


# ── Live Queue Error Radar & Quick Retry/Purge (for Split View) ─────────────

_QERR_FALLBACK_CACHE: dict[tuple[int, str], tuple[float, list[dict[str, Any]]]] = {}
_QERR_FALLBACK_TTL = 8.0
_SAFE_Q_RE = re.compile(r"^[A-Za-z0-9._:*+-]{1,180}$")
_SMTP_CODE_EXTRACT_RE = re.compile(r"\b([45]\d{2})(?:\s+([45]\.\d{1,3}\.\d{1,3}))?\b")


def _extract_smtp_code(text: str) -> str:
    m = _SMTP_CODE_EXTRACT_RE.search(str(text or ""))
    if not m:
        low = str(text or "").lower()
        if "timeout" in low or "timed out" in low or "etimedout" in low:
            return "TIMEOUT"
        if "nxdomain" in low or "doesn't exist" in low or "does not exist" in low or "no mx" in low:
            return "DNS"
        if "refused" in low or "reset" in low:
            return "CONN"
        return "ERR"
    return f"{m.group(1)} {m.group(2)}" if m.group(2) else m.group(1)


def _ssh_acct_last_errors_for_domain(server_id: int, domain: str) -> list[dict[str, Any]]:
    """Fast cached fallback reading latest pmta show queues / acct*.csv error lines for a domain."""
    key = (int(server_id), domain.lower())
    now = time.time()
    hit = _QERR_FALLBACK_CACHE.get(key)
    if hit and (now - hit[0]) < _QERR_FALLBACK_TTL:
        return hit[1]
    out: list[dict[str, Any]] = []
    try:
        server = _load_server(server_id)
        client = get_ssh_client(int(server_id), server)
        dom_q = shlex.quote(domain)
        # Try pmta show queues --errors <dom>/* first, then latest acct csv for that domain
        cmd = (
            f"pmta show queues --errors {shlex.quote(domain + '/*')} 2>/dev/null | head -n 40; "
            f"echo '---ACCT---'; "
            f"f=$(ls -t /var/log/pmta/acct*.csv 2>/dev/null | head -n 1); "
            f'[ -n "$f" ] && grep -i {dom_q} "$f" 2>/dev/null | tail -n 30 || true'
        )
        _rc, txt = _run(client, cmd, timeout=12)
        parts = (txt or "").split("---ACCT---", 1)
        q_part = parts[0] if parts else ""
        a_part = parts[1] if len(parts) > 1 else ""
        for line in q_part.splitlines():
            line = line.strip()
            if not line or line.startswith(("queue", "---", "0 of")) or "matching queue" in line:
                continue
            m = re.match(r"^(\S+/\S+)\s+(\d+)\s+[\d.]+\s+\d+(?:\s+\S+)?(?:\s+\S+)?\s+(.+)$", line)
            if m:
                qname, rcp_s, err_s = m.group(1), m.group(2), m.group(3).strip()
                if err_s and err_s.lower() not in ("normal", "paused", "backoff"):
                    vmta = qname.split("/", 1)[1] if "/" in qname else ""
                    out.append({
                        "queue": qname,
                        "vmta": vmta,
                        "rcp": int(rcp_s),
                        "time": "",
                        "text": err_s[:500],
                        "code": _extract_smtp_code(err_s),
                    })
        if not out and a_part.strip():
            import csv as _csv
            import io as _io
            for row in reversed(list(_csv.reader(_io.StringIO(a_part)))):
                if len(row) < 10:
                    continue
                rec_type = (row[0] or "").strip().lower()
                if rec_type not in ("b", "t", "tq", "rb"):
                    continue
                # Find SMTP error column (contains smtp; or 4xx/5xx or error text)
                err_txt = ""
                vmta_txt = ""
                for col in row:
                    c = (col or "").strip()
                    if not err_txt and (c.lower().startswith("smtp;") or _SMTP_CODE_EXTRACT_RE.search(c) or "domain doesn't exist" in c.lower() or "timed out" in c.lower()):
                        err_txt = c
                    if not vmta_txt and (c.startswith("vmta-") or c.startswith("oauth2-") or c.startswith("smtp-")):
                        vmta_txt = c
                if err_txt:
                    out.append({
                        "queue": f"{domain}/{vmta_txt}" if vmta_txt else domain,
                        "vmta": vmta_txt,
                        "rcp": 1,
                        "time": (row[1] or "")[:19],
                        "text": err_txt[:500],
                        "code": _extract_smtp_code(err_txt),
                    })
                    if len(out) >= 10:
                        break
    except Exception:
        pass
    _QERR_FALLBACK_CACHE[key] = (now, out)
    return out


def fetch_queue_errors(server_id: int, domain: str = "") -> dict[str, Any]:
    """Return live queued domains & grouped SMTP error messages from PowerMTA HTTP JSON."""
    from urllib.parse import quote as _q

    sid = int(server_id)
    base = f"/pmta/monitor/{sid}"
    req_dom = str(domain or "").strip().lower()

    # 1. Fetch active queued domains via native JSON (~15ms)
    domains_list: list[dict[str, Any]] = []
    total_rcp = 0
    try:
        st, _h, body = fetch_monitor(sid, "domains", "format=json", proxy_base=base)
        if st == 200 and body:
            js = json.loads(body.decode("utf-8", "replace"))
            d = (js.get("data") or {})
            total_rcp = int(d.get("totalRcp") or 0)
            for item in (d.get("domains") or []):
                nm = str(item.get("name") or "").strip().lower()
                if nm:
                    domains_list.append({
                        "name": nm,
                        "rcp": int(item.get("rcp") or 0),
                        "kb": float(item.get("kb") or 0),
                        "conn": int(item.get("conn") or 0),
                    })
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:220], "server_id": sid, "domains": [], "errors": [], "total_rcp": 0}

    # Determine which domain(s) to inspect for errors
    targets: list[str] = []
    if req_dom:
        targets = [req_dom]
    else:
        targets = [d["name"] for d in domains_list[:5] if d.get("rcp", 0) > 0]

    raw_errors: list[dict[str, Any]] = []
    queues_summary: list[dict[str, Any]] = []

    for dom in targets:
        try:
            st, _h, body = fetch_monitor(sid, "domainDetail", f"domain={_q(dom)}&format=json", proxy_base=base)
            if st != 200 or not body:
                continue
            js = json.loads(body.decode("utf-8", "replace"))
            dom_obj = ((js.get("data") or {}).get("domain") or {})
            q_rows = dom_obj.get("queues") or []
            e_rows = dom_obj.get("errors") or []
            dom_rcp = int(dom_obj.get("rcp") or 0)

            for qr in q_rows[:25]:
                qname = str(qr.get("name") or "")
                vmta = qname.split("/", 1)[1] if "/" in qname else ""
                queues_summary.append({
                    "domain": dom,
                    "queue": qname,
                    "vmta": vmta,
                    "rcp": int(qr.get("rcp") or 0),
                    "conn": int(qr.get("conn") or 0),
                    "paused": bool(qr.get("paused")),
                    "mode": str(qr.get("mode") or "normal"),
                    "retry_time": str(qr.get("retryTime") or ""),
                })

            dom_errs: list[dict[str, Any]] = []
            for er in e_rows[:30]:
                qname = str(er.get("queue") or dom)
                vmta = qname.split("/", 1)[1] if "/" in qname else ""
                txt = str(er.get("text") or "").strip()
                if not txt:
                    continue
                dom_errs.append({
                    "domain": dom,
                    "queue": qname,
                    "vmta": vmta,
                    "time": str(er.get("time") or ""),
                    "text": txt[:600],
                    "code": _extract_smtp_code(txt),
                    "rcp": 1,
                })

            # Fallback 1: check queueDetail JSON for first queued item if domain.errors is empty
            if not dom_errs and q_rows:
                for qr in q_rows[:3]:
                    qn = str(qr.get("name") or "")
                    if not qn:
                        continue
                    try:
                        stq, _hq, bq = fetch_monitor(sid, "queueDetail", f"queue={_q(qn)}&format=json", proxy_base=base)
                        if stq == 200 and bq:
                            jq = json.loads(bq.decode("utf-8", "replace"))
                            qd = (jq.get("data") or {})
                            for er in (qd.get("errors") or (qd.get("queue") or {}).get("errors") or []):
                                txt = str(er.get("text") or "").strip()
                                if txt:
                                    dom_errs.append({
                                        "domain": dom,
                                        "queue": qn,
                                        "vmta": qn.split("/", 1)[1] if "/" in qn else "",
                                        "time": str(er.get("time") or ""),
                                        "text": txt[:600],
                                        "code": _extract_smtp_code(txt),
                                        "rcp": int(qr.get("rcp") or 1),
                                    })
                    except Exception:
                        pass
                    if dom_errs:
                        break

            # Fallback 2: if recipients are sitting in queue (or domain was explicitly clicked) and PMTA memory errors are empty, read recent acct/queue error
            if not dom_errs and (dom_rcp > 0 or req_dom):
                for fb in _ssh_acct_last_errors_for_domain(sid, dom):
                    fb["domain"] = dom
                    dom_errs.append(fb)

            raw_errors.extend(dom_errs)
        except Exception:
            continue

    # Group identical (domain, error text) cleanly so 20 VMTAs with same error show as 1 compact row with xN
    grouped: dict[tuple[str, str], dict[str, Any]] = {}
    for er in raw_errors:
        dom = er.get("domain") or req_dom or ""
        txt = str(er.get("text") or "").strip()
        if not txt:
            continue
        # Strip trailing Outlook diagnostic timestamp/GUID so identical ATTR5 errors group cleanly
        norm = re.sub(r"\s*\[[^\]]+\]\s*$", "", txt).strip()
        gkey = (dom, norm)
        if gkey not in grouped:
            grouped[gkey] = {
                "domain": dom,
                "code": er.get("code") or _extract_smtp_code(txt),
                "text": txt,
                "count": 0,
                "vmtas": [],
                "time": er.get("time") or "",
            }
        g = grouped[gkey]
        g["count"] += max(1, int(er.get("rcp") or 1))
        vm = str(er.get("vmta") or "").strip()
        if vm and vm not in g["vmtas"] and len(g["vmtas"]) < 25:
            g["vmtas"].append(vm)
        if er.get("time") and (not g["time"] or er["time"] > g["time"]):
            g["time"] = er["time"]

    # If a domain has queued recipients but STILL no error line found (e.g. brand new queue waiting initial connect), show retry status cleanly
    if not grouped and queues_summary:
        by_dom: dict[str, dict[str, Any]] = {}
        for q in queues_summary:
            d = q["domain"]
            if d not in by_dom:
                by_dom[d] = {"domain": d, "code": "QUEUED", "text": f"Queued (retry {q['retry_time'] or 'pending'})", "count": 0, "vmtas": [], "time": q["retry_time"]}
            by_dom[d]["count"] += max(1, int(q["rcp"] or 0))
            if q["vmta"] and q["vmta"] not in by_dom[d]["vmtas"]:
                by_dom[d]["vmtas"].append(q["vmta"])
        grouped_list = list(by_dom.values())
    else:
        grouped_list = sorted(grouped.values(), key=lambda x: (-int(x["count"]), x["domain"]))

    return {
        "ok": True,
        "server_id": sid,
        "requested_domain": req_dom,
        "total_rcp": total_rcp,
        "domains": domains_list,
        "queues": queues_summary[:30],
        "errors": grouped_list[:20],
    }


def run_queue_action(server_id: int, action: str, domain: str, vmta: str = "") -> dict[str, Any]:
    """Run instant Retry (schedule) or Purge (delete) on a PowerMTA queue via HTTP /command."""
    from urllib.parse import quote as _q

    sid = int(server_id)
    act = str(action or "").strip().lower()
    dom = str(domain or "").strip().lower()
    vm = str(vmta or "*").strip() or "*"
    if act not in ("retry", "delete"):
        return {"ok": False, "error": "Invalid action (use retry or delete)"}
    if not dom or not _SAFE_Q_RE.match(dom) or not _SAFE_Q_RE.match(vm):
        return {"ok": False, "error": "Invalid domain or VMTA name"}

    target = f"{dom}/{vm}"
    pmta_cmd = f"schedule {target}" if act == "retry" else f"delete --queue={target}"
    st, _h, body = fetch_monitor(
        sid,
        "command",
        f"format=xml&command={_q(pmta_cmd)}",
        proxy_base=f"/pmta/monitor/{sid}",
    )
    txt = (body or b"").decode("utf-8", "replace")
    ok = st == 200 and "<fail>" not in txt.lower()
    # Invalidate fallback cache for this domain
    _QERR_FALLBACK_CACHE.pop((sid, dom), None)
    return {"ok": ok, "action": act, "target": target, "status": st, "output": re.sub(r"<[^>]+>", " ", txt).strip()[:300]}
