"""
Zero-dependency pure-Python proxy transport for IMAP / POP3 over:
  - SOCKS5 (RFC 1928 + RFC 1929 username/password auth + remote DNS)
  - SOCKS4 / SOCKS4a (remote DNS)
  - HTTP / HTTPS CONNECT tunnel (with optional Basic Proxy-Authorization)

Also provides:
  - ProxiedIMAP4 / ProxiedIMAP4_SSL / ProxiedPOP3 / ProxiedPOP3_SSL
  - test_proxy_connectivity() (verifies handshake, auth, TLS tunnel, latency & exit IP)
  - parse_bulk_proxies() (validates TXT & CSV residential proxy imports)

Security: NEVER logs passwords or sensitive credentials.
"""

from __future__ import annotations

import base64
import csv
import imaplib
import io
import ipaddress
import poplib
import re
import socket
import ssl
import struct
import time
import urllib.parse
from typing import Any


class ProxyError(RuntimeError):
    """Base proxy tunnel failure."""


class ProxyAuthError(ProxyError):
    """Proxy rejected username/password credentials."""


class ProxyConnectionError(ProxyError):
    """Could not connect to proxy or target via proxy."""


_SOCKS5_ERRORS = {
    0x01: "General SOCKS5 server failure",
    0x02: "Connection not allowed by proxy ruleset",
    0x03: "Network unreachable via proxy",
    0x04: "Destination IMAP host unreachable via proxy",
    0x05: "Connection refused by destination IMAP server",
    0x06: "TTL expired through proxy",
    0x07: "Command not supported by proxy",
    0x08: "Address type not supported by proxy",
}

VALID_PROTOCOLS = ("socks5", "socks4", "http", "https")


def normalize_protocol(proto: str | None) -> str:
    p = str(proto or "socks5").strip().lower()
    if p in ("socks5h", "socks5"):
        return "socks5"
    if p in ("socks4a", "socks4"):
        return "socks4"
    if p in ("http", "https"):
        return p
    return ""


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ProxyConnectionError("Proxy closed connection unexpectedly during handshake")
        buf.extend(chunk)
    return bytes(buf)


def _recv_http_headers(sock: socket.socket, max_bytes: int = 16384) -> bytes:
    """Read strictly up to CRLFCRLF byte-by-byte so zero IMAP greeting bytes are consumed."""
    buf = bytearray()
    while len(buf) < max_bytes:
        ch = sock.recv(1)
        if not ch:
            raise ProxyConnectionError("HTTP proxy closed connection before completing CONNECT response")
        buf.extend(ch)
        if len(buf) >= 4 and buf[-4:] == b"\r\n\r\n":
            return bytes(buf)
    raise ProxyConnectionError("HTTP proxy CONNECT response header exceeded 16KB limit")


def _handshake_socks5(
    sock: socket.socket,
    target_host: str,
    target_port: int,
    username: str = "",
    password: str = "",
) -> None:
    has_auth = bool(username or password)
    methods = b"\x00\x02" if has_auth else b"\x00"
    sock.sendall(bytes([0x05, len(methods)]) + methods)

    ver, chosen = _recv_exact(sock, 2)
    if ver != 0x05:
        raise ProxyConnectionError(f"Invalid SOCKS5 reply version ({ver}) — check proxy protocol")
    if chosen == 0xFF:
        raise ProxyAuthError("SOCKS5 proxy rejected authentication methods (credentials may be required)")
    if chosen == 0x02:
        if not has_auth:
            raise ProxyAuthError("SOCKS5 proxy requires username/password authentication")
        u_b = username.encode("utf-8")[:255]
        p_b = password.encode("utf-8")[:255]
        sock.sendall(bytes([0x01, len(u_b)]) + u_b + bytes([len(p_b)]) + p_b)
        aver, status = _recv_exact(sock, 2)
        if aver != 0x01 or status != 0x00:
            raise ProxyAuthError("SOCKS5 proxy authentication failed (invalid username or password)")
    elif chosen != 0x00:
        raise ProxyAuthError(f"Unsupported SOCKS5 auth method ({chosen})")

    # Build CONNECT request (remote DNS via ATYP=0x03 for domain names)
    addr_part = b""
    try:
        ip_obj = ipaddress.ip_address(target_host)
        if isinstance(ip_obj, ipaddress.IPv4Address):
            addr_part = b"\x01" + ip_obj.packed
        else:
            addr_part = b"\x04" + ip_obj.packed
    except ValueError:
        h_b = target_host.encode("idna")
        if len(h_b) > 255:
            raise ProxyConnectionError("Destination hostname too long for SOCKS5")
        addr_part = bytes([0x03, len(h_b)]) + h_b

    req = b"\x05\x01\x00" + addr_part + struct.pack("!H", int(target_port))
    sock.sendall(req)

    rver, rep, _rsv, atyp = _recv_exact(sock, 4)
    if rver != 0x05:
        raise ProxyConnectionError(f"Invalid SOCKS5 connect response version ({rver})")
    if rep != 0x00:
        raise ProxyConnectionError(_SOCKS5_ERRORS.get(rep, f"SOCKS5 connect failed (code 0x{rep:02x})"))

    # Drain bound address + port cleanly
    if atyp == 0x01:
        _recv_exact(sock, 4 + 2)
    elif atyp == 0x04:
        _recv_exact(sock, 16 + 2)
    elif atyp == 0x03:
        alen = _recv_exact(sock, 1)[0]
        _recv_exact(sock, alen + 2)
    else:
        raise ProxyConnectionError(f"Unknown SOCKS5 reply ATYP ({atyp})")


def _handshake_socks4(
    sock: socket.socket,
    target_host: str,
    target_port: int,
    username: str = "",
) -> None:
    user_b = (username or "").encode("utf-8", errors="ignore")[:128]
    use_4a = False
    try:
        ip_obj = ipaddress.ip_address(target_host)
        if isinstance(ip_obj, ipaddress.IPv4Address):
            ip_bytes = ip_obj.packed
        else:
            raise ProxyConnectionError("SOCKS4 does not support IPv6 targets; use SOCKS5 instead")
    except ValueError:
        use_4a = True
        ip_bytes = b"\x00\x00\x00\x01"

    req = b"\x04\x01" + struct.pack("!H", int(target_port)) + ip_bytes + user_b + b"\x00"
    if use_4a:
        req += target_host.encode("idna") + b"\x00"
    sock.sendall(req)

    resp = _recv_exact(sock, 8)
    rep = resp[1]
    if rep == 0x5A:
        return
    if rep in (0x5C, 0x5D):
        raise ProxyAuthError("SOCKS4 proxy authentication / identd rejected")
    raise ProxyConnectionError(f"SOCKS4 proxy rejected connection (code 0x{rep:02x})")


def _handshake_http_connect(
    sock: socket.socket,
    target_host: str,
    target_port: int,
    username: str = "",
    password: str = "",
) -> None:
    host_hdr = f"[{target_host}]:{int(target_port)}" if ":" in target_host else f"{target_host}:{int(target_port)}"
    lines = [
        f"CONNECT {host_hdr} HTTP/1.1",
        f"Host: {host_hdr}",
        "Proxy-Connection: Keep-Alive",
    ]
    if username or password:
        tok = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
        lines.append(f"Proxy-Authorization: Basic {tok}")
    raw_req = ("\r\n".join(lines) + "\r\n\r\n").encode("ascii")
    sock.sendall(raw_req)

    hdr_bytes = _recv_http_headers(sock)
    status_line = hdr_bytes.split(b"\r\n", 1)[0].decode("iso-8859-1", errors="replace").strip()
    parts = status_line.split(" ", 2)
    code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    if code == 200:
        return
    if code == 407:
        raise ProxyAuthError("HTTP proxy authentication failed (407 Proxy Authentication Required)")
    if code == 403:
        raise ProxyConnectionError(f"HTTP proxy blocked CONNECT to port {target_port} (403 Forbidden — use SOCKS5 for IMAP ports)")
    raise ProxyConnectionError(f"HTTP proxy CONNECT failed: {status_line or 'invalid response'}")


def open_proxied_socket(
    target_host: str,
    target_port: int,
    proxy_cfg: dict[str, Any],
    timeout: float = 18.0,
) -> socket.socket:
    """Open a TCP socket to (target_host, target_port) tunneled via proxy_cfg."""
    proto = normalize_protocol(proxy_cfg.get("protocol"))
    if not proto:
        raise ProxyConnectionError(f"Unsupported proxy protocol: {proxy_cfg.get('protocol')}")
    p_host = str(proxy_cfg.get("host") or "").strip()
    p_port = int(proxy_cfg.get("port") or 0)
    if not p_host or p_port <= 0 or p_port > 65535:
        raise ProxyConnectionError("Invalid proxy host or port")
    p_user = str(proxy_cfg.get("username") or "")
    p_pass = str(proxy_cfg.get("password") or "")

    sock: socket.socket | None = None
    try:
        sock = socket.create_connection((p_host, p_port), timeout=timeout)
        sock.settimeout(timeout)

        # If protocol is HTTPS proxy, wrap proxy connection in TLS before CONNECT
        if proto == "https":
            p_ctx = ssl.create_default_context()
            p_ctx.check_hostname = False
            p_ctx.verify_mode = ssl.CERT_NONE
            sock = p_ctx.wrap_socket(sock, server_hostname=p_host)

        if proto == "socks5":
            _handshake_socks5(sock, target_host, target_port, p_user, p_pass)
        elif proto == "socks4":
            _handshake_socks4(sock, target_host, target_port, p_user)
        else:
            _handshake_http_connect(sock, target_host, target_port, p_user, p_pass)
        return sock
    except (ProxyError, socket.timeout, TimeoutError):
        if sock:
            try:
                sock.close()
            except Exception:
                pass
        raise
    except OSError as exc:
        if sock:
            try:
                sock.close()
            except Exception:
                pass
        raise ProxyConnectionError(f"Could not reach proxy {p_host}:{p_port}: {exc}") from exc


class ProxiedIMAP4(imaplib.IMAP4):
    def __init__(self, host: str, port: int, proxy_cfg: dict[str, Any], timeout: float = 18.0):
        self._proxy_cfg = proxy_cfg
        super().__init__(host, port, timeout=timeout)

    def _create_socket(self, timeout):
        return open_proxied_socket(self.host, self.port, self._proxy_cfg, timeout=timeout or 18.0)


class ProxiedIMAP4_SSL(imaplib.IMAP4_SSL):
    def __init__(
        self,
        host: str,
        port: int,
        proxy_cfg: dict[str, Any],
        ssl_context: ssl.SSLContext | None = None,
        timeout: float = 18.0,
    ):
        self._proxy_cfg = proxy_cfg
        super().__init__(host, port, ssl_context=ssl_context, timeout=timeout)

    def _create_socket(self, timeout):
        raw_sock = open_proxied_socket(self.host, self.port, self._proxy_cfg, timeout=timeout or 18.0)
        try:
            return self.ssl_context.wrap_socket(raw_sock, server_hostname=self.host)
        except Exception as exc:
            try:
                raw_sock.close()
            except Exception:
                pass
            raise ssl.SSLError(f"TLS handshake with IMAP server {self.host}:{self.port} via proxy failed: {exc}") from exc


class ProxiedPOP3(poplib.POP3):
    def __init__(self, host: str, port: int, proxy_cfg: dict[str, Any], timeout: float = 18.0):
        self._proxy_cfg = proxy_cfg
        super().__init__(host, port, timeout=timeout)

    def _create_socket(self, timeout):
        return open_proxied_socket(self.host, self.port, self._proxy_cfg, timeout=timeout or 18.0)


class ProxiedPOP3_SSL(poplib.POP3_SSL):
    def __init__(
        self,
        host: str,
        port: int,
        proxy_cfg: dict[str, Any],
        context: ssl.SSLContext | None = None,
        timeout: float = 18.0,
    ):
        self._proxy_cfg = proxy_cfg
        super().__init__(host, port, timeout=timeout, context=context)

    def _create_socket(self, timeout):
        raw_sock = open_proxied_socket(self.host, self.port, self._proxy_cfg, timeout=timeout or 18.0)
        try:
            return self.context.wrap_socket(raw_sock, server_hostname=self.host)
        except Exception as exc:
            try:
                raw_sock.close()
            except Exception:
                pass
            raise ssl.SSLError(f"TLS handshake with POP3 server {self.host}:{self.port} via proxy failed: {exc}") from exc


def open_imap_with_optional_proxy(
    *,
    host: str,
    port: int,
    use_ssl: bool,
    username: str,
    password: str,
    proxy_cfg: dict[str, Any] | None = None,
    timeout: float = 18.0,
) -> imaplib.IMAP4:
    """Open an authenticated IMAP4/IMAP4_SSL connection directly or via residential proxy."""
    if not host:
        raise ValueError("IMAP host is not configured for this mailbox.")
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE

    conn: imaplib.IMAP4 | None = None
    try:
        if proxy_cfg:
            if use_ssl:
                conn = ProxiedIMAP4_SSL(host, int(port), proxy_cfg, ssl_context=ctx, timeout=timeout)
            else:
                conn = ProxiedIMAP4(host, int(port), proxy_cfg, timeout=timeout)
                try:
                    conn.starttls(ssl_context=ctx)
                except Exception:
                    pass
        else:
            if use_ssl:
                conn = imaplib.IMAP4_SSL(host, int(port), ssl_context=ctx, timeout=timeout)
            else:
                conn = imaplib.IMAP4(host, int(port), timeout=timeout)
                try:
                    conn.starttls(ssl_context=ctx)
                except Exception:
                    pass
        conn.login(username, password)
        return conn
    except Exception:
        if conn:
            try:
                conn.logout()
            except Exception:
                try:
                    conn.shutdown()
                except Exception:
                    pass
        raise


def open_pop3_with_optional_proxy(
    *,
    host: str,
    port: int,
    use_ssl: bool,
    username: str,
    password: str,
    proxy_cfg: dict[str, Any] | None = None,
    timeout: float = 18.0,
) -> poplib.POP3:
    if not host:
        raise ValueError("POP3 host is not configured for this mailbox.")
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE

    conn: poplib.POP3 | None = None
    try:
        if proxy_cfg:
            if use_ssl:
                conn = ProxiedPOP3_SSL(host, int(port), proxy_cfg, context=ctx, timeout=timeout)
            else:
                conn = ProxiedPOP3(host, int(port), proxy_cfg, timeout=timeout)
                try:
                    conn.stls(context=ctx)
                except Exception:
                    pass
        else:
            if use_ssl:
                conn = poplib.POP3_SSL(host, int(port), context=ctx, timeout=timeout)
            else:
                conn = poplib.POP3(host, int(port), timeout=timeout)
                try:
                    conn.stls(context=ctx)
                except Exception:
                    pass
        conn.user(username)
        conn.pass_(password)
        return conn
    except Exception:
        if conn:
            try:
                conn.quit()
            except Exception:
                pass
        raise


def test_proxy_connectivity(proxy_cfg: dict[str, Any], timeout: float = 12.0) -> dict[str, Any]:
    """Verify proxy connectivity, auth, TLS tunneling, latency and real outbound exit IP."""
    t0 = time.monotonic()
    targets = [
        ("api.ipify.org", 443, "/?format=text"),
        ("icanhazip.com", 443, "/"),
    ]
    last_err = ""
    for host, port, path in targets:
        sock = None
        tls_sock = None
        try:
            sock = open_proxied_socket(host, port, proxy_cfg, timeout=timeout)
            ctx = ssl.create_default_context()
            tls_sock = ctx.wrap_socket(sock, server_hostname=host)
            tls_sock.settimeout(timeout)
            req = f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: AuraProxyCheck/1.0\r\nConnection: close\r\n\r\n"
            tls_sock.sendall(req.encode("ascii"))
            chunks = []
            while True:
                data = tls_sock.recv(4096)
                if not data:
                    break
                chunks.append(data)
                if sum(len(c) for c in chunks) > 16384:
                    break
            raw = b"".join(chunks).decode("utf-8", errors="replace")
            body = raw.split("\r\n\r\n", 1)[1].strip() if "\r\n\r\n" in raw else raw.strip()
            # Handle chunked encoding if present
            ip_m = re.search(r"\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}", body)
            exit_ip = ip_m.group(0) if ip_m else ""
            latency_ms = int((time.monotonic() - t0) * 1000)
            return {
                "ok": True,
                "latency_ms": latency_ms,
                "exit_ip": exit_ip,
                "error": "",
            }
        except ProxyAuthError as exc:
            return {
                "ok": False,
                "latency_ms": int((time.monotonic() - t0) * 1000),
                "exit_ip": "",
                "error": str(exc),
            }
        except Exception as exc:
            last_err = str(exc)
        finally:
            for s in (tls_sock, sock):
                if s:
                    try:
                        s.close()
                    except Exception:
                        pass
    return {
        "ok": False,
        "latency_ms": int((time.monotonic() - t0) * 1000),
        "exit_ip": "",
        "error": last_err or "Proxy connectivity test failed",
    }


def _validate_host(host: str) -> bool:
    h = (host or "").strip().strip("[]")
    if not h or len(h) > 253 or any(c.isspace() for c in h):
        return False
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        return bool(re.match(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$", h))


def parse_proxy_line(line: str, default_protocol: str = "socks5") -> tuple[dict[str, Any] | None, str]:
    """Parse a single proxy line in URL, host:port:user:pass, user:pass@host:port, or host:port format."""
    s = (line or "").strip()
    if not s:
        return None, "Empty line"

    proto = normalize_protocol(default_protocol) or "socks5"
    host = ""
    port = 0
    username = ""
    password = ""
    label = ""

    # 1. URL format: socks5://user:pass@host:port
    if "://" in s:
        try:
            u = urllib.parse.urlparse(s)
            p_norm = normalize_protocol(u.scheme)
            if not p_norm:
                return None, f"Unsupported protocol '{u.scheme}'"
            proto = p_norm
            host = (u.hostname or "").strip()
            port = int(u.port or 0)
            username = urllib.parse.unquote(u.username or "")
            password = urllib.parse.unquote(u.password or "")
        except Exception as exc:
            return None, f"Invalid proxy URL: {exc}"
    elif "@" in s:
        # user:pass@host:port OR host:port@user:pass
        left, right = s.rsplit("@", 1)
        if ":" in right:
            hp = right.rsplit(":", 1)
            if hp[1].isdigit():
                host, port = hp[0].strip(), int(hp[1])
                if ":" in left:
                    username, password = left.split(":", 1)
                else:
                    username = left
            else:
                return None, "Invalid port after '@'"
        else:
            return None, "Missing :port after '@'"
    else:
        parts = s.split(":")
        if len(parts) == 2:
            host = parts[0].strip()
            port = int(parts[1]) if parts[1].strip().isdigit() else 0
        elif len(parts) == 4:
            # host:port:user:pass (most common residential proxy export)
            if parts[1].strip().isdigit():
                host, port, username, password = parts[0].strip(), int(parts[1].strip()), parts[2], parts[3]
            elif parts[3].strip().isdigit():
                # user:pass:host:port fallback
                username, password, host, port = parts[0], parts[1], parts[2].strip(), int(parts[3].strip())
            else:
                return None, "Could not identify numeric port in 4-part line"
        elif len(parts) == 5 and parts[1].strip().isdigit():
            # host:port:user:pass:protocol OR protocol:host:port:user:pass
            host, port, username, password = parts[0].strip(), int(parts[1].strip()), parts[2], parts[3]
            p_cand = normalize_protocol(parts[4])
            if p_cand:
                proto = p_cand
            else:
                label = parts[4].strip()
        elif len(parts) == 5 and normalize_protocol(parts[0]) and parts[2].strip().isdigit():
            proto = normalize_protocol(parts[0])
            host, port, username, password = parts[1].strip(), int(parts[2].strip()), parts[3], parts[4]
        else:
            return None, "Unrecognized proxy format (use host:port, host:port:user:pass, or socks5://user:pass@host:port)"

    if not _validate_host(host):
        return None, f"Invalid host/IP '{host}'"
    if port < 1 or port > 65535:
        return None, f"Invalid port '{port}' (must be 1–65535)"

    return {
        "protocol": proto,
        "host": host,
        "port": port,
        "username": username.strip(),
        "password": password,
        "label": label or f"{proto.upper()} {host}:{port}",
    }, ""


def parse_bulk_proxies(raw_text: str, default_protocol: str = "socks5", *, is_csv: bool = False) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Parse TXT or CSV proxy bulk import into (valid_rows, failed_rows)."""
    text = (raw_text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return [], []

    valid: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []

    lines = text.split("\n")
    first_nonempty = next((ln.strip() for ln in lines if ln.strip() and not ln.strip().startswith("#")), "")
    looks_csv = is_csv or ("," in first_nonempty and "://" not in first_nonempty)

    if looks_csv:
        reader = csv.reader(io.StringIO(text))
        header_map: dict[str, int] | None = None
        for idx, row in enumerate(reader, 1):
            if not row or all(not str(c).strip() for c in row):
                continue
            first_cell = str(row[0] or "").strip()
            if first_cell.startswith("#"):
                continue
            low_cells = [str(c or "").strip().lower() for c in row]
            if idx == 1 and any(k in low_cells for k in ("host", "ip", "server", "proxy", "address")) and any(k in low_cells for k in ("port", "protocol")):
                header_map = {name: i for i, name in enumerate(low_cells)}
                continue
            try:
                if header_map is not None:
                    def _col(*names: str) -> str:
                        for n in names:
                            if n in header_map and header_map[n] < len(row):
                                return str(row[header_map[n]] or "").strip()
                        return ""
                    host = _col("host", "ip", "server", "address", "proxy")
                    port_s = _col("port")
                    user = _col("username", "user", "login")
                    pw = _col("password", "pass", "pwd")
                    proto = normalize_protocol(_col("protocol", "type", "scheme") or default_protocol)
                    label = _col("label", "name", "tag")
                    if "://" in host or (":" in host and not port_s):
                        parsed, err = parse_proxy_line(host, proto or default_protocol)
                        if parsed:
                            if user and not parsed["username"]:
                                parsed["username"] = user
                            if pw and not parsed["password"]:
                                parsed["password"] = pw
                            if label:
                                parsed["label"] = label
                            valid.append(parsed)
                        else:
                            failed.append({"line": idx, "raw": ",".join(row)[:120], "error": err})
                        continue
                    port = int(port_s) if port_s.isdigit() else 0
                    if not proto:
                        failed.append({"line": idx, "raw": ",".join(row)[:120], "error": "Unsupported protocol"})
                        continue
                    if not _validate_host(host) or port < 1 or port > 65535:
                        failed.append({"line": idx, "raw": ",".join(row)[:120], "error": f"Invalid host/port ({host}:{port_s})"})
                        continue
                    valid.append({
                        "protocol": proto,
                        "host": host,
                        "port": port,
                        "username": user,
                        "password": pw,
                        "label": label or f"{proto.upper()} {host}:{port}",
                    })
                else:
                    # Positional CSV: host,port[,username,password[,protocol[,label]]]
                    if len(row) == 1:
                        parsed, err = parse_proxy_line(row[0], default_protocol)
                        if parsed:
                            valid.append(parsed)
                        else:
                            failed.append({"line": idx, "raw": row[0][:120], "error": err})
                        continue
                    host = str(row[0] or "").strip()
                    port_s = str(row[1] or "").strip() if len(row) > 1 else ""
                    user = str(row[2] or "").strip() if len(row) > 2 else ""
                    pw = str(row[3] or "") if len(row) > 3 else ""
                    proto = normalize_protocol(str(row[4] or "").strip() if len(row) > 4 and str(row[4]).strip() else default_protocol)
                    label = str(row[5] or "").strip() if len(row) > 5 else ""
                    port = int(port_s) if port_s.isdigit() else 0
                    if not proto:
                        failed.append({"line": idx, "raw": ",".join(row)[:120], "error": "Unsupported protocol"})
                        continue
                    if not _validate_host(host) or port < 1 or port > 65535:
                        failed.append({"line": idx, "raw": ",".join(row)[:120], "error": f"Invalid host/port ({host}:{port_s})"})
                        continue
                    valid.append({
                        "protocol": proto,
                        "host": host,
                        "port": port,
                        "username": user,
                        "password": pw,
                        "label": label or f"{proto.upper()} {host}:{port}",
                    })
            except Exception as exc:
                failed.append({"line": idx, "raw": ",".join(row)[:120], "error": str(exc)[:120]})
        return valid, failed

    # TXT line-by-line mode
    for idx, ln in enumerate(lines, 1):
        s = ln.strip()
        if not s or s.startswith("#") or s.startswith("//"):
            continue
        parsed, err = parse_proxy_line(s, default_protocol)
        if parsed:
            valid.append(parsed)
        else:
            # Redact anything after password delimiter in error preview
            preview = s.split("@")[-1][:90] if "@" in s else ":".join(s.split(":")[:2])[:90]
            failed.append({"line": idx, "raw": preview, "error": err})
    return valid, failed
