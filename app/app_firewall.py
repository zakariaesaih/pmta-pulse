"""Client-IP allowlist middleware using /srv/mailflow-allow/allowed_domains.txt.

Strictly checks the TCP peer IP (never trusting spoofed X-Forwarded-For headers)
against the dynamic DNS domains and IP/CIDR entries in MAILFLOW_ALLOW_FILE.
Refreshes automatically every 15 seconds (no container restart required).
Container loopback (127.0.0.1 / ::1) is allowed for Docker healthchecks.
"""

from __future__ import annotations

import ipaddress
import logging
import os
import socket
import threading
import time

from flask import jsonify, request

log = logging.getLogger("pmta-tester.firewall")

ALLOW_FILE = os.environ.get("MAILFLOW_ALLOW_FILE", "/srv/mailflow-allow/allowed_domains.txt")
REFRESH_SEC = int(os.environ.get("MAILFLOW_ALLOW_REFRESH_SEC", "15") or "15")

_lock = threading.Lock()
_loaded_at = 0.0
_file_mtime = 0.0
_entries: list[str] = []
_networks: tuple[ipaddress._BaseNetwork, ...] = ()
_resolved: frozenset[str] = frozenset()


def _parse_lines(text: str) -> list[str]:
    out: list[str] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.lower().startswith(("domain=", "ip=", "allow=")):
            line = line.split("=", 1)[1].strip()
        line = line.split()[0].strip().rstrip(".")
        line = line.replace("https://", "").replace("http://", "").split("/")[0]
        if line:
            out.append(line.lower())
    return out


def _as_network(token: str) -> ipaddress._BaseNetwork | None:
    try:
        if "/" in token:
            return ipaddress.ip_network(token, strict=False)
        ip = ipaddress.ip_address(token.strip("[]"))
        return ipaddress.ip_network(ip.exploded)
    except ValueError:
        return None


def _resolve_domain(host: str) -> set[str]:
    ips: set[str] = set()
    infos = []
    for attempt in range(2):
        try:
            infos = socket.getaddrinfo(host, None)
            break
        except OSError:
            if attempt:
                return ips
            time.sleep(0.25)
    for info in infos:
        addr = (info[4][0] or "").split("%")[0]
        if addr:
            ips.add(addr)
    return ips


def _refresh_locked(force: bool = False) -> None:
    global _loaded_at, _file_mtime, _entries, _networks, _resolved

    now = time.time()
    path = ALLOW_FILE
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        mtime = 0.0
        text = ""
        exists = False
    else:
        exists = True
        try:
            with open(path, encoding="utf-8", errors="replace") as fh:
                text = fh.read()
        except OSError:
            text = ""

    stale = force or (now - _loaded_at >= max(5, REFRESH_SEC)) or (mtime != _file_mtime)
    if not stale:
        return

    _loaded_at = now
    _file_mtime = mtime
    entries = _parse_lines(text) if exists else []
    _entries = entries

    networks: list[ipaddress._BaseNetwork] = []
    resolved: set[str] = set()
    for token in entries:
        host = token
        if ":" in token and not token.startswith("[") and "/" not in token:
            left, right = token.rsplit(":", 1)
            if right.isdigit():
                host = left
        net = _as_network(host)
        if net is not None:
            networks.append(net)
            continue
        resolved.update(_resolve_domain(host))

    _networks = tuple(networks)
    _resolved = frozenset(resolved)


def _ip_allowed(ip_s: str) -> bool:
    if not ip_s:
        return False
    try:
        ip = ipaddress.ip_address(ip_s.split("%")[0].strip("[]"))
    except ValueError:
        return False
    if ip.is_loopback:
        return True
    if str(ip) in _resolved:
        return True
    if ip.version == 6 and ip.ipv4_mapped:
        if str(ip.ipv4_mapped) in _resolved:
            return True
    for net in _networks:
        try:
            if ip in net:
                return True
            if ip.version == 6 and ip.ipv4_mapped and ip.ipv4_mapped in net:
                return True
        except Exception:
            continue
    return False


_TRUSTED_PROXY_HOST = (os.environ.get("TRUSTED_PROXY_HOST") or "aura-https-proxy").strip()
_proxy_ip_ts = 0.0
_proxy_ip_set: frozenset[str] = frozenset()


def _trusted_proxy_ips() -> frozenset[str]:
    global _proxy_ip_ts, _proxy_ip_set
    now = time.monotonic()
    if now - _proxy_ip_ts < 30.0 and _proxy_ip_set:
        return _proxy_ip_set
    ips: set[str] = set()
    if _TRUSTED_PROXY_HOST:
        try:
            for info in socket.getaddrinfo(_TRUSTED_PROXY_HOST, None):
                if info[4][0]:
                    ips.add(str(info[4][0]).split("%")[0])
        except OSError:
            pass
    _proxy_ip_set = frozenset(ips)
    _proxy_ip_ts = now
    return _proxy_ip_set


def firewall_before_request():
    raw_peer = (request.remote_addr or "").strip().replace("::ffff:", "").split("%")[0].strip("[]")
    peer_ip = raw_peer
    if raw_peer in _trusted_proxy_ips():
        _xff = (request.headers.get("X-Forwarded-For") or "").strip()
        if _xff:
            peer_ip = _xff.split(",")[-1].strip()
    path = request.path or "/"
    # Allow internal container-to-container bridge calls to /api/internal/*
    # (those endpoints still strictly validate the shared HMAC X-Internal-Key).
    if path.startswith("/api/internal/"):
        try:
            pip = ipaddress.ip_address(peer_ip.split("%")[0].strip("[]"))
            if pip.is_loopback or pip.is_private:
                return None
        except ValueError:
            pass
    with _lock:
        _refresh_locked()
        if not _entries:
            return None
        ok = _ip_allowed(peer_ip)
    if ok:
        return None
    log.warning("Blocked unauthorized request from %s to %s", peer_ip, path)
    if path.startswith("/api/"):
        return jsonify({"ok": False, "error": "Forbidden"}), 403
    return ("Forbidden", 403)
