"""Core PowerMTA testing engine: run planner, template macros, queue execution, accounting & mailbox verification."""

from __future__ import annotations

import base64
import hashlib
import logging
import os
import quopri
import random
import re
import secrets
import string
import time
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from email.header import Header
from email.utils import format_datetime, formataddr, formatdate, parseaddr
from typing import Any

import psycopg2.extras

from app.config import (
    DEFAULT_IMAP_POLL_SEC,
    DEFAULT_VERIFY_WAIT_SEC,
    MAX_CONCURRENT_TESTS,
    RETRYABLE_STATUSES,
    SOURCE_ENCRYPTION_KEY,
)
from app.db import get_app_conn, get_settings, row_to_dict, rows_to_list
from app.discovery import get_server, list_routes, list_servers, list_vmtas
from app.mailbox_verifier import verify_mailbox_deliveries
from app.pmta_client import (
    fetch_pmta_accounting_events,
    fetch_pmta_queue_errors,
    inject_test_email,
    parse_dsn_diagnostics,
)

log = logging.getLogger(__name__)

_LEGACY_RANDOM_TAG_RE = re.compile(r"__Random_(uniq|com)\[(\d+),(\d+),([a-zA-Z]+)\]")
_MAILFLOW_RANDOM_TAG_RE = re.compile(
    r"\[(uanl|uanu|uan|ual|uau|ua|uhu|uhl|un|anl|anu|an|al|au|a|hu|hl|n)"
    r"(?:_(\d+)(?:_(\d+))?)?\]",
    re.I,
)


def _mf_random_pool(kind: str) -> str:
    k = kind.lower()
    if k in ("n", "un"):
        return string.digits
    if k in ("hu", "uhu"):
        return "0123456789ABCDEF"
    if k in ("hl", "uhl"):
        return "0123456789abcdef"
    if k in ("au", "uau", "anu", "uanu"):
        return string.ascii_uppercase + (string.digits if "an" in k else "")
    if k in ("al", "ual", "anl", "uanl"):
        return string.ascii_lowercase + (string.digits if "an" in k else "")
    if k in ("an", "uan"):
        return string.ascii_lowercase + string.digits
    return string.ascii_lowercase


def _expand_random_macros(text: str, cache: dict[str, str]) -> str:
    """Expand both mailflow-jm [a_8]/[ua_6]/[n_4]/[un_6] tags and legacy __Random_uniq[...] tags."""
    def _mf_repl(m: re.Match) -> str:
        full = m.group(0)
        kind = m.group(1).lower()
        n1, n2 = m.group(2), m.group(3)
        if not n1:
            size = 8
        elif n2:
            lo, hi = int(n1), int(n2)
            size = random.randint(min(lo, hi), max(lo, hi))
        else:
            size = int(n1)
        size = max(1, min(size, 64))
        pool = _mf_random_pool(kind)
        if kind.startswith("u"):
            return "".join(random.choices(pool, k=size))
        if full not in cache:
            cache[full] = "".join(random.choices(pool, k=size))
        return cache[full]

    def _legacy_repl(m: re.Match) -> str:
        kind, n1, n2, pool_code = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4).lower()
        key = m.group(0)
        if kind == "com" and key in cache:
            return cache[key]
        lo, hi = min(n1, n2), max(n1, n2)
        size = random.randint(max(1, lo), min(64, max(1, hi)))
        if pool_code in ("n", "num", "d"):
            chars = string.digits
        elif pool_code in ("l", "a", "alpha"):
            chars = string.ascii_lowercase
        elif pool_code in ("u", "upper"):
            chars = string.ascii_uppercase
        else:
            chars = string.ascii_lowercase + string.digits
        val = "".join(random.choices(chars, k=size))
        if kind == "com":
            cache[key] = val
        return val

    out = _MAILFLOW_RANDOM_TAG_RE.sub(_mf_repl, text or "")
    out = _LEGACY_RANDOM_TAG_RE.sub(_legacy_repl, out)
    return out


def infer_provider_from_email(addr: str) -> str:
    dom = str(addr or "").strip().lower().split("@")[-1] if "@" in str(addr or "") else ""
    if any(x in dom for x in ("gmail.com", "googlemail.com")):
        return "gmail"
    if any(x in dom for x in ("outlook.", "hotmail.", "live.", "msn.", "office365.")):
        return "outlook"
    if any(x in dom for x in ("yahoo.", "ymail.", "rocketmail.")):
        return "yahoo"
    if "aol." in dom:
        return "aol"
    if any(x in dom for x in ("icloud.", "me.com", "mac.com")):
        return "icloud"
    if "zoho." in dom:
        return "zoho"
    if "videotron." in dom:
        return "videotron"
    if "sympatico." in dom:
        return "sympatico"
    if "virginmedia." in dom or "ntlworld." in dom:
        return "virginmedia"
    if "bigpond." in dom:
        return "bigpond"
    return dom.split(".")[0] if "." in dom else "custom"


def _normalize_placeholder_groups(raw: Any) -> list[dict[str, Any]]:
    """Normalize multi-tab placeholder groups ([placeholder1], [placeholder2], ...).
    Preserves exact 1-based tab index so [placeholder2] stays slot 2 even if slot 1 is empty.
    """
    if not raw or not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    any_val = False
    for idx, entry in enumerate(raw[:10], start=1):
        if not isinstance(entry, dict):
            continue
        raw_vals = entry.get("values")
        if isinstance(raw_vals, list):
            lines = [str(v).strip() for v in raw_vals if str(v).strip()]
        else:
            lines = [ln.strip() for ln in str(raw_vals or "").replace("\r\n", "\n").replace("\r", "\n").split("\n") if ln.strip()]
        try:
            rot = max(1, int(entry.get("rotation") or 1))
        except (TypeError, ValueError):
            rot = 1
        try:
            slot_idx = max(1, min(10, int(entry.get("index") or idx)))
        except (TypeError, ValueError):
            slot_idx = idx
        if lines:
            any_val = True
        out.append({
            "index": slot_idx,
            "rotation": rot,
            "combination": bool(entry.get("combination", False)),
            "values": lines,
        })
    return out if any_val else []


def _normalize_redirect_domains(raw: Any) -> list[str]:
    """Parse newline/comma/semicolon-separated redirect domain list (preserving order, deduplicated)."""
    if isinstance(raw, list):
        pieces = [str(x or "") for x in raw]
    else:
        pieces = re.split(r"[\r\n,;]+", str(raw or ""))
    out: list[str] = []
    seen: set[str] = set()
    for p in pieces:
        d = p.strip()
        d = re.sub(r"^https?://", "", d, flags=re.I)
        d = d.split("/", 1)[0].strip().rstrip(".")
        low = d.lower()
        if d and low not in seen:
            seen.add(low)
            out.append(d)
    return out


_ENCODED_PATH_LINK_TYPES = frozenset(
    {
        "encrypted_routing",
        "hex_routing",
        "hex_upper_routing",
        "base32_routing",
        "base36_routing",
        "segmented_slug",
        "compact_routing",
    }
)
_ATTR_LINK_TYPES = frozenset({"attr_based", "attr_hex"})
_ENCRYPTED_LINK_TYPES = _ENCODED_PATH_LINK_TYPES | _ATTR_LINK_TYPES
_STORAGE_LINK_TYPES = frozenset({"gcs", "s3", "azure", "r2", "digitalocean", "hubspot"})
_B36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"
_SLUG_GROUPS = (8, 4, 4, 4, 12, 8, 4, 4, 12)


def _mm_pack_v2(segment: str, *, compact: bool = False) -> bytes:
    seg = str(segment or "").strip().lstrip("/").encode("utf-8")
    if not seg:
        return b""
    if compact:
        min_pad = max(2, 33 - (13 + len(seg)))
        pre_len = min_pad + secrets.randbelow(4)
        suf_len = secrets.randbelow(4)
    else:
        pre_len = 4 + secrets.randbelow(9)
        suf_len = 4 + secrets.randbelow(9)
    pre = secrets.token_bytes(pre_len) if pre_len else b""
    suf = secrets.token_bytes(suf_len) if suf_len else b""
    return (
        b"\x02"
        + bytes([pre_len, suf_len])
        + pre
        + len(seg).to_bytes(2, "big")
        + seg
        + suf
    )


def _mm_v2_keystream(key: bytes, salt: bytes, length: int) -> bytes:
    out = bytearray()
    ctr = 0
    while len(out) < length:
        out.extend(hashlib.sha256(key + salt + ctr.to_bytes(2, "big")).digest())
        ctr += 1
    return bytes(out[:length])


def _mm_v2_encrypt(inner: bytes, key: bytes) -> bytes:
    salt = secrets.token_bytes(6)
    ks = _mm_v2_keystream(key, salt, len(inner))
    ct = bytes(a ^ b for a, b in zip(inner, ks))
    mac = hashlib.sha256(key + salt + ct).digest()[:2]
    return salt + mac + ct


def _mm_b36_encode(raw: bytes) -> str:
    n = int.from_bytes(b"\x01" + raw, "big")
    chars: list[str] = []
    while n:
        n, rem = divmod(n, 36)
        chars.append(_B36_ALPHABET[rem])
    return "".join(reversed(chars)) or "0"


def _mm_slug_group(hex_str: str) -> str:
    parts: list[str] = []
    pos = 0
    idx = 0
    total = len(hex_str)
    while pos < total:
        step = _SLUG_GROUPS[idx % len(_SLUG_GROUPS)]
        parts.append(hex_str[pos : pos + step])
        pos += step
        idx += 1
    return "-".join(parts)


def _mm_encrypt_path_segment(segment: str, *, link_type: str = "encrypted_routing") -> str:
    """Exact mailflow-jm mm_tracking.encrypt_mm_path_segment() compatible token builder."""
    plain_str = str(segment or "").strip().lstrip("/")
    plain = plain_str.encode("utf-8")
    if not plain:
        return ""
    key_src = (
        os.environ.get("TRACKING_TOKEN_KEY")
        or SOURCE_ENCRYPTION_KEY
        or "dev-change-me-32-chars-minimum!!"
    )
    key = hashlib.sha256(str(key_src).encode()).digest()
    lt = str(link_type or "encrypted_routing").strip().lower().replace("-", "_").replace(" ", "_")
    if lt == "hex_routing":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str), key)
        return "h1" + env.hex() + "_"
    if lt == "attr_hex":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str), key)
        return "h1" + env.hex()
    if lt == "hex_upper_routing":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str), key)
        return "H2" + env.hex().upper() + "_"
    if lt == "base32_routing":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str), key)
        b32 = base64.b32encode(env).decode("ascii").rstrip("=").lower()
        return "b3" + b32 + "_"
    if lt == "base36_routing":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str), key)
        return "z4" + _mm_b36_encode(env) + "_"
    if lt == "segmented_slug":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str), key)
        return "s5-" + _mm_slug_group(env.hex()) + "_"
    if lt == "compact_routing":
        env = _mm_v2_encrypt(_mm_pack_v2(plain_str, compact=True), key)
        tok = base64.urlsafe_b64encode(env).decode("ascii").rstrip("=")
        return "k6" + tok + "_"
    pre_len = 32
    suf_len = 24
    payload = (
        b"\x01"
        + bytes([pre_len, suf_len])
        + secrets.token_bytes(pre_len)
        + len(plain).to_bytes(2, "big")
        + plain
        + secrets.token_bytes(suf_len)
    )
    enc = bytes(b ^ key[i % len(key)] for i, b in enumerate(payload))
    tok = base64.urlsafe_b64encode(enc).decode("ascii").rstrip("=")
    if lt == "attr_based":
        return tok
    return tok + "__"


_LINK_TYPE_ALIASES = {
    "encrypted": "encrypted_routing",
    "encryptedrouting": "encrypted_routing",
    "hex": "hex_routing",
    "hex_lower": "hex_routing",
    "hexrouting": "hex_routing",
    "hex_upper": "hex_upper_routing",
    "hexupper": "hex_upper_routing",
    "hexupperrouting": "hex_upper_routing",
    "base32": "base32_routing",
    "b32": "base32_routing",
    "base32routing": "base32_routing",
    "base36": "base36_routing",
    "b36": "base36_routing",
    "base36routing": "base36_routing",
    "slug": "segmented_slug",
    "uuid_slug": "segmented_slug",
    "segmentedslug": "segmented_slug",
    "compact": "compact_routing",
    "short_encrypted": "compact_routing",
    "compactrouting": "compact_routing",
    "attr": "attr_based",
    "attrbased": "attr_based",
    "attrhex": "attr_hex",
    "attr_based_hex": "attr_hex",
    "google_storage": "gcs",
    "google_storage_routing": "gcs",
}
_NON_STORAGE_LINK_TYPES = {"routing"} | _ENCRYPTED_LINK_TYPES


def _normalize_single_link_type(raw: Any) -> str:
    lt = str(raw or "routing").strip().lower().replace("-", "_").replace(" ", "_")
    lt = _LINK_TYPE_ALIASES.get(lt, lt)
    valid = _NON_STORAGE_LINK_TYPES | _STORAGE_LINK_TYPES
    return lt if lt in valid else "routing"


def _normalize_link_types(raw: Any) -> list[str]:
    if isinstance(raw, list):
        pieces = [str(x or "") for x in raw]
    elif isinstance(raw, str) and raw.strip():
        pieces = re.split(r"[\r\n,;]+", raw)
    else:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for p in pieces:
        s = p.strip()
        if not s:
            continue
        lt = _normalize_single_link_type(s)
        if lt in _STORAGE_LINK_TYPES:
            continue
        if lt not in seen:
            seen.add(lt)
            out.append(lt)
    return out


_MAIL_DATE_TAG_RE = re.compile(
    r"\[mail_date(?:_([+-]\d+[smhd]))?(?:_([+-]\d+[smhd]))?(?:_(utc|[+-]\d{4}))?\]",
    re.I,
)


def _offset_to_seconds(tok: str) -> int:
    s = str(tok or "").strip().lower()
    if len(s) < 3:
        return 0
    mult = {"s": 1, "m": 60, "h": 3600, "d": 86400}.get(s[-1], 0)
    try:
        return int(s[:-1]) * mult
    except ValueError:
        return 0


def _tz_from_spec(spec: str | None) -> timezone | None:
    if not spec:
        return None
    s = str(spec).strip().lower()
    if s == "utc":
        return timezone.utc
    if len(s) == 5 and s[0] in ("+", "-") and s[1:].isdigit():
        sign = 1 if s[0] == "+" else -1
        hh, mm = int(s[1:3]), int(s[3:5])
        if hh <= 23 and mm <= 59:
            return timezone(timedelta(minutes=sign * (hh * 60 + mm)))
    return None


def _expand_mail_date_tags(text: str) -> str:
    if not text or "[mail_date" not in text.lower():
        return text
    now = datetime.now(timezone.utc)

    def _repl(m: re.Match[str]) -> str:
        off1, off2, tz_spec = m.group(1), m.group(2), m.group(3)
        delta_sec = 0
        if off1 and off2:
            s1, s2 = _offset_to_seconds(off1), _offset_to_seconds(off2)
            lo, hi = (s1, s2) if s1 <= s2 else (s2, s1)
            delta_sec = random.randint(lo, hi) if lo != hi else lo
        elif off1:
            delta_sec = _offset_to_seconds(off1)
        dt = now + timedelta(seconds=delta_sec)
        tz = _tz_from_spec(tz_spec)
        if tz is not None:
            dt = dt.astimezone(tz)
        return format_datetime(dt)

    return _MAIL_DATE_TAG_RE.sub(_repl, text)


_ATTR_TAG_PAIR = (("url", "c"), ("open", "o"), ("unsub", "u"), ("optout", "p"))


def _adapt_link_tag_syntax(text: str, link_type: str) -> str:
    if not text or "[" not in text:
        return text
    lt = _normalize_single_link_type(link_type)
    out = text
    if lt in _ATTR_LINK_TYPES:
        for tkey, qparam in _ATTR_TAG_PAIR:
            out = re.sub(rf"/(?:\?[coup]=)?\[{tkey}\]", f"/?{qparam}=[{tkey}]", out, flags=re.I)
    elif lt not in _STORAGE_LINK_TYPES:
        for tkey, _qparam in _ATTR_TAG_PAIR:
            out = re.sub(rf"/\?[coup]=\[{tkey}\]", f"/[{tkey}]", out, flags=re.I)
    return out


def _build_mm_tracking_tags(
    *,
    offer_id: str,
    server_id: int,
    link_type: str,
    link_domain: str,
    job_id: int = 0,
    storage_file_url: str = "",
    storage_file_mode: str = "domain",
) -> dict[str, str]:
    """Build exact mailflow-jm [url]/[open]/[unsub]/[optout]/[tracking_link] values."""
    oid = str(offer_id or "0").strip() or "0"
    sid = int(server_id or 0)
    jid = int(job_id or 0)
    lt = str(link_type or "routing").strip().lower().replace("-", "_").replace(" ", "_")
    aliases = {
        "encrypted": "encrypted_routing",
        "encryptedrouting": "encrypted_routing",
        "hex": "hex_routing",
        "hex_lower": "hex_routing",
        "hexrouting": "hex_routing",
        "hex_upper": "hex_upper_routing",
        "hexupper": "hex_upper_routing",
        "hexupperrouting": "hex_upper_routing",
        "base32": "base32_routing",
        "b32": "base32_routing",
        "base32routing": "base32_routing",
        "base36": "base36_routing",
        "b36": "base36_routing",
        "base36routing": "base36_routing",
        "slug": "segmented_slug",
        "uuid_slug": "segmented_slug",
        "segmentedslug": "segmented_slug",
        "compact": "compact_routing",
        "short_encrypted": "compact_routing",
        "compactrouting": "compact_routing",
        "attr": "attr_based",
        "attrbased": "attr_based",
        "attrhex": "attr_hex",
        "attr_based_hex": "attr_hex",
        "google_storage": "gcs",
        "google_storage_routing": "gcs",
    }
    lt = aliases.get(lt, lt)
    valid_types = {"routing"} | _ENCRYPTED_LINK_TYPES | _STORAGE_LINK_TYPES
    if lt not in valid_types:
        lt = "routing"

    raw_segs = {
        "url": f"cl/0_mt/{oid}/0/{jid}/0/{sid}",
        "open": f"op/0_mt/{oid}/0/{jid}/0/{sid}",
        "unsub": f"un/0_mt/{oid}/0/{jid}/0/{sid}",
        "optout": f"oop/0_mt/{oid}/0/{jid}/0/{sid}",
    }
    segs = dict(raw_segs)
    if lt in _ENCRYPTED_LINK_TYPES:
        segs = {k: _mm_encrypt_path_segment(v, link_type=lt) for k, v in raw_segs.items()}

    dom = str(link_domain or "").strip().rstrip("/")

    def _full(key: str) -> str:
        seg = segs[key]
        if not dom:
            return seg
        if lt in _ATTR_LINK_TYPES:
            qmap = {"url": "c", "open": "o", "unsub": "u", "optout": "p"}
            return f"http://{dom}/?{qmap.get(key, 'c')}={urllib.parse.quote(seg, safe='')}"
        return f"http://{dom}/{seg}"

    full_click = _full("url")
    s_url = str(storage_file_url or "").strip()
    s_mode = str(storage_file_mode or "domain").strip().lower()
    if s_url and lt in _STORAGE_LINK_TYPES:
        def _wrap(key: str) -> str:
            if s_mode == "router":
                return f"{s_url}#u={urllib.parse.quote(_full(key), safe='')}"
            tok = _mm_encrypt_path_segment(raw_segs[key], link_type="encrypted_routing")
            return f"{s_url}#{tok}" if tok else s_url

        segs["url"] = _wrap("url")
        segs["unsub"] = _wrap("unsub")
        segs["optout"] = _wrap("optout")
        full_click = segs["url"]

    return {
        "[url]": segs["url"],
        "[open]": segs["open"],
        "[unsub]": segs["unsub"],
        "[optout]": segs["optout"],
        "[unsubscribe]": segs["unsub"],
        "[tracking_link]": full_click,
    }


def _sending_domain_for_target(target: dict[str, Any]) -> str:
    smtp_user = str(target.get("smtp_user") or "").strip()
    if "@" in smtp_user:
        return smtp_user.split("@", 1)[1].lower()
    dom = str(target.get("sending_domain") or target.get("domain") or "").strip().lower()
    if dom and "." in dom and "smtp." not in dom and "office365" not in dom:
        return dom
    rdns = str(target.get("rdns") or "").strip().lower()
    if rdns and "." in rdns and not rdns.startswith("smtp-"):
        return rdns
    return "pmta-test.local"


_EMAIL_RE = re.compile(r"^[^@\s<>\[\]]+@[^@\s<>\[\]]+$")
_HELO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$")
_META_CONTENT_TYPE_RE = re.compile(r"(?is)<\s*meta\b[^>]*http-equiv\s*=\s*([\"']?)content-type\1[^>]*>")


def _safe_helo(*candidates: Any, ip: str = "") -> str:
    """Exact mailflow-jm SMTP HELO helper for local PMTA inject."""
    for raw in candidates:
        name = str(raw or "").strip().rstrip(".")
        if "@" in name:
            name = name.rsplit("@", 1)[-1].strip().rstrip(".")
        if name and _HELO_RE.match(name) and "." in name:
            return name.lower()
    ip_s = str(ip or "").strip()
    if ip_s and ":" not in ip_s and _HELO_RE.match(ip_s.replace(".", "-")):
        return f"mail.{ip_s}.nip.io"
    return "localhost"


def _fit_envelope(addr: str) -> str:
    """PMTA rejects MAIL FROM when local-part exceeds 64 chars."""
    bare = str(addr or "").strip().strip("<>").strip()
    if "@" not in bare:
        return bare
    local, domain = bare.rsplit("@", 1)
    domain = domain.strip().rstrip(".")
    if len(local) > 64:
        local = local[:64].rstrip(".")
    if not local:
        local = "bounce"
    return f"{local}@{domain}" if domain else local


def _strip_return_path_header(hdr: str) -> str:
    lines = [ln for ln in (hdr or "").split("\n") if not re.match(r"^return-path:", ln, re.I)]
    return "\n".join(lines).strip()


def _map_transfer_encoding(value: str) -> str:
    mapping = {
        "plain text": "7bit",
        "quoted-printable": "quoted-printable",
        "base64": "base64",
        "8bit": "8bit",
        "7bit": "7bit",
    }
    return mapping.get(str(value or "").strip().lower(), "7bit")


def _encode_rfc2047(value: str, charset: str = "UTF-8") -> str:
    text = str(value or "")
    if not text:
        return text
    try:
        text.encode("ascii")
        return text
    except UnicodeEncodeError:
        return str(Header(text, charset or "UTF-8").encode())


def _apply_header_field_encodings(hdr: str, charset: str = "UTF-8") -> str:
    lines: list[str] = []
    for line in (hdr or "").split("\n"):
        if re.match(r"^subject:\s*", line, re.I):
            val = line.split(":", 1)[1].strip()
            lines.append(f"Subject: {_encode_rfc2047(val, charset)}")
        elif re.match(r"^from:\s*", line, re.I):
            val = line.split(":", 1)[1].strip()
            name, addr = parseaddr(val)
            if name and addr:
                enc_name = _encode_rfc2047(name, charset)
                if enc_name != name:
                    lines.append(f"From: {formataddr((enc_name, addr))}")
                else:
                    lines.append(line)
            else:
                lines.append(line)
        else:
            lines.append(line)
    return "\n".join(lines)


def _sync_transfer_encoding_header(hdr: str, transfer: str) -> str:
    enc = _map_transfer_encoding(transfer)
    if re.search(r"^content-transfer-encoding:", hdr, re.I | re.M):
        return re.sub(
            r"^content-transfer-encoding:.*$",
            f"Content-Transfer-Encoding: {enc}",
            hdr,
            count=1,
            flags=re.I | re.M,
        )
    return hdr + (f"\nContent-Transfer-Encoding: {enc}" if hdr else f"Content-Transfer-Encoding: {enc}\n")


def _encode_body_content(body: str, transfer: str, charset: str = "UTF-8") -> str:
    enc = _map_transfer_encoding(transfer)
    raw = (body or "").encode(charset or "UTF-8", errors="replace")
    if enc == "base64":
        return base64.encodebytes(raw).decode("ascii")
    if enc == "quoted-printable":
        return quopri.encodestring(raw, quotetabs=False).decode("ascii")
    return body or ""


def _unfold_rfc822(hdr: str) -> str:
    return re.sub(r"\r?\n[ \t]+", " ", hdr or "")


def _strip_content_type_meta(text: str) -> str:
    return _META_CONTENT_TYPE_RE.sub("", text or "")


def _strip_html_meta_from_headers(hdr: str) -> str:
    out = _strip_content_type_meta(hdr or "")
    out = re.sub(r"(?is)<meta\b[^>]*http-equiv\b[^>]*>", "", out)
    out = re.sub(r"(?is)<meta\b[^>]*content-type[^>]*>", "", out)
    return "\n".join(ln for ln in out.splitlines() if not re.match(r"(?i)^\s*<meta\b", ln))


def _strip_inner_mime_version(body: str) -> str:
    return re.sub(r"(?im)^[ \t]*Mime-Version\s*:.*\n?", "", body or "")


def _content_type_value(hdr: str) -> str:
    unfolded = _unfold_rfc822(hdr or "")
    m = re.search(r"^content-type:\s*(.+)$", unfolded, re.I | re.M)
    return (m.group(1) if m else "").strip()


def _header_is_multipart(hdr: str) -> bool:
    val = _content_type_value(hdr).lower()
    return "multipart/" in val or "boundary=" in val


def _mime_boundary_from_headers(hdr: str) -> str:
    val = _content_type_value(hdr)
    m = re.search(r'boundary\s*=\s*"?([^";\r\n]+)"?', val, re.I)
    return (m.group(1) if m else "").strip().strip('"')


def _set_multipart_boundary(hdr: str, boundary: str) -> str:
    bnd = str(boundary or "").strip().strip('"')
    if not bnd:
        return hdr or ""
    current = _content_type_value(hdr)
    subtype = "alternative"
    sm = re.search(r"multipart/([\w-]+)", current, re.I)
    if sm:
        subtype = sm.group(1).lower()
    line = f'Content-Type: multipart/{subtype}; boundary="{bnd}"'
    if re.search(r"^content-type:", hdr or "", re.I | re.M):
        return re.sub(r"^content-type:.*$", line, hdr or "", count=1, flags=re.I | re.M)
    return (hdr or "").rstrip() + "\n" + line + "\n"


def _body_uses_boundary(body: str, boundary: str) -> bool:
    bnd = str(boundary or "").strip()
    if not bnd:
        return False
    return re.search(rf"(?m)^--{re.escape(bnd)}(?:--)?\s*$", body or "") is not None


def _first_body_boundary(body: str) -> str:
    m = re.search(r"(?m)^[ \t]*--(?!--)(\S+?)(?:--)?[ \t]*$", body or "")
    if not m:
        return ""
    token = m.group(1).strip()
    if token.endswith("--"):
        token = token[:-2]
    return token.strip('"')


def _unindent_mime_body(body: str) -> str:
    text = (body or "").replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    in_mime = False
    for line in text.split("\n"):
        stripped = line.lstrip(" \t")
        if re.match(r"^--\S+", stripped):
            in_mime = True
            out.append(stripped)
            continue
        if in_mime and re.match(
            r"^(content-type|content-transfer-encoding|mime-version|content-disposition)\s*:",
            stripped,
            re.I,
        ):
            out.append(stripped)
            continue
        if in_mime and line.startswith("\t"):
            out.append(line[1:])
        else:
            out.append(line)
    return "\n".join(out)


def _body_looks_like_mime(body: str, boundary: str) -> bool:
    bnd = str(boundary or "").strip()
    if not bnd or not _body_uses_boundary(body, bnd):
        return False
    return (
        re.search(
            rf"(?im)^--{re.escape(bnd)}(?:--)?\s*\n"
            rf"(?:content-type|content-transfer-encoding|mime-version)\s*:",
            body or "",
        )
        is not None
    )


def _html_to_plain_text(html_str: str) -> str:
    txt = re.sub(r"(?is)<script[^>]*>.*?</script>", " ", html_str or "")
    txt = re.sub(r"(?is)<style[^>]*>.*?</style>", " ", txt)
    txt = re.sub(r"(?is)<br\s*/?>", "\n", txt)
    txt = re.sub(r"(?is)</p>|</div>|</li>", "\n", txt)
    txt = re.sub(r"(?is)<[^>]+>", " ", txt)
    txt = re.sub(r"[ \t]+\n", "\n", txt)
    txt = re.sub(r"\n{3,}", "\n\n", txt)
    txt = re.sub(r"[ \t]{2,}", " ", txt)
    return (txt.strip() or " ")[:20000]


def _wrap_body_with_boundary(body: str, boundary: str, charset: str, transfer: str) -> str:
    bnd = str(boundary or "").strip()
    if not bnd or _body_uses_boundary(body, bnd):
        return body or ""
    inner = _map_transfer_encoding(transfer)
    html_src = body or ""
    plain_src = _html_to_plain_text(html_src) if ("<" in html_src and ">" in html_src) else html_src
    html_part = _encode_body_content(html_src if ("<" in html_src and ">" in html_src) else f"<p>{html_src}</p>", inner, charset)
    plain_part = _encode_body_content(plain_src, inner, charset)
    return (
        f"--{bnd}\n"
        f"Content-Type: text/plain; charset={charset}\n"
        f"Content-Transfer-Encoding: {inner}\n"
        f"\n"
        f"{plain_part}\n"
        f"--{bnd}\n"
        f"Content-Type: text/html; charset={charset}\n"
        f"Content-Transfer-Encoding: {inner}\n"
        f"\n"
        f"{html_part}\n"
        f"--{bnd}--\n"
    )


def _prepare_multipart(hdr: str, bdy: str, charset: str, transfer: str) -> tuple[str, str]:
    """Exact mailflow-jm MIME preparation: preserve pasted/nested MIME, unindent, or wrap cleanly."""
    hdr = _strip_html_meta_from_headers(hdr or "")
    bdy = _strip_content_type_meta(_unindent_mime_body(bdy or ""))
    bdy = _strip_inner_mime_version(bdy)
    header_bnd = _mime_boundary_from_headers(hdr)
    body_bnd = _first_body_boundary(bdy)
    if header_bnd and _body_looks_like_mime(bdy, header_bnd):
        return hdr, bdy
    if body_bnd and _body_looks_like_mime(bdy, body_bnd):
        if header_bnd != body_bnd:
            hdr = _set_multipart_boundary(hdr, body_bnd)
        return hdr, bdy
    if header_bnd:
        if not _body_uses_boundary(bdy, header_bnd):
            bdy = _wrap_body_with_boundary(bdy, header_bnd, charset, transfer)
        return hdr, bdy
    return hdr, bdy


def _apply_smtp_mailbox_from(hdr: str, mailbox: str) -> str:
    """Exact mailflow-jm From rewriting for Office/SMTP VMTAs.

    Preserves display name and replaces a bare-domain address (e.g. From: Name <[custom_domain]>)
    with the authenticated SMTP mailbox; leaves full valid emails untouched.
    """
    mailbox = (mailbox or "").strip()
    if "@" not in mailbox or not hdr:
        return hdr
    m = re.search(r"^from:\s*(.+)$", hdr, re.I | re.M)
    if not m:
        return f"From: <{mailbox}>\n" + hdr
    name, addr = parseaddr(m.group(1).strip())
    if addr and addr.count("@") == 1 and _EMAIL_RE.match(addr):
        return hdr
    new_line = f"From: {formataddr((name, mailbox))}" if name else f"From: {mailbox}"
    return re.sub(r"^from:\s*.+$", new_line, hdr, count=1, flags=re.I | re.M)


def build_test_message(
    item: dict[str, Any],
    cfg: dict[str, Any],
) -> tuple[str, str, str, str]:
    """Build RFC822 message using the exact mailflow-jm production_test.py patterns.

    - [custom_domain] expands to the sending/Office domain (NOT user@domain);
      for Office/SMTP VMTAs, From: Name <[custom_domain]> is rewritten to Name <smtp_user>
      exactly like mailflow-jm's _apply_smtp_mailbox_from().
    - Return Path box alone controls SMTP MAIL FROM and Return-Path header:
      blank or domain-only -> MAIL FROM:<> (null sender) with no Return-Path header;
      valid email -> MAIL FROM:<email> + Return-Path: <email>.
    - Received box injects a top Received: header when provided.
    Returns (mail_from, helo, message_id, raw_message).
    """
    cache: dict[str, str] = {}
    domain = _sending_domain_for_target(item)
    test_uid = item["test_uid"]
    action_id = str(item.get("run_id") or "")
    smtp_user = str(item.get("smtp_user") or "").strip()
    vmta_type = str(item.get("vmta_type") or "default").lower()
    is_smtp_relay = vmta_type in ("smtp", "office", "oauth2", "oauth2-gmail", "oauth2-graph")

    # Legacy fallback values (only used if an older saved header template references [from_name]/[from_email]/etc.)
    if smtp_user and "@" in smtp_user and is_smtp_relay:
        from_addr = smtp_user
        reply_addr = smtp_user
        bounce_addr = smtp_user
    else:
        raw_from = str(cfg.get("from_email") or "admin").strip()
        from_addr = raw_from if "@" in raw_from else f"{raw_from}@{domain}"
        raw_bounce = str(cfg.get("bounce_email") or raw_from).strip()
        bounce_addr = raw_bounce if "@" in raw_bounce else f"{raw_bounce}@{domain}"
        raw_reply = str(cfg.get("reply_email") or raw_from).strip()
        reply_addr = raw_reply if "@" in raw_reply else f"{raw_reply}@{domain}"

    message_id = item.get("message_id") or f"<{test_uid}.{int(time.time())}@{domain}>"
    date_hdr = formatdate(localtime=True)
    from_name = str(cfg.get("from_name") or "").strip()
    x_mailer = str(cfg.get("x_mailer") or "").strip()
    received_tpl = str(cfg.get("received") or "").strip()
    return_path_tpl = str(cfg.get("return_path") or "").strip()

    dest_email = str(item.get("destination_email") or "")
    local_rcpt = dest_email.split("@", 1)[0] if "@" in dest_email else dest_email
    name_parts = [p for p in re.split(r"[._\-+0-9]+", local_rcpt) if p]
    first_name = name_parts[0].title() if name_parts else "Friend"
    last_name = name_parts[1].title() if len(name_parts) > 1 else ""

    # Exact mailflow-jm boundary token format
    bnd_tok = "".join(random.choices(string.ascii_letters + string.digits, k=20))
    boundary_tok = f"----=_Part_{bnd_tok}"
    cache["[boundary]"] = boundary_tok

    body_mode = str(cfg.get("body_mode") or "text").lower()
    charset = str(cfg.get("charset") or "UTF-8").strip() or "UTF-8"
    transfer = _map_transfer_encoding(str(cfg.get("transfer_encoding") or "7bit"))
    ct_val = "text/html" if body_mode == "html" else ("multipart/alternative" if body_mode == "multipart" else "text/plain")
    email_b64 = base64.b64encode(dest_email.encode("utf-8")).decode("ascii") if dest_email else ""

    # Exact mailflow-jm rule: [custom_domain] is ALWAYS the domain only (never user@domain!)
    custom_domain_val = (
        smtp_user.split("@", 1)[1].strip().lower()
        if (smtp_user and "@" in smtp_user)
        else domain
    )

    # Redirect domain placeholder ([redirect] / [redirect_domain] / [static_domain] / legacy [placeholder1]) + mailflow-jm tracking tags
    redir_domain = str(item.get("redirect_domain") or cfg.get("redirect_domain") or "").strip()
    if not redir_domain:
        rd_list = _normalize_redirect_domains(cfg.get("redirect_domains"))
        if rd_list:
            redir_domain = rd_list[0]
    effective_link_dom = redir_domain or domain

    offer_tid = str(cfg.get("offer_tracking_id") or cfg.get("offer_id") or "").strip()
    link_type = _normalize_single_link_type(item.get("link_type") or cfg.get("link_type") or "routing")
    storage_file_url = str(cfg.get("storage_file_url") or "").strip()
    storage_file_mode = str(cfg.get("storage_file_mode") or "domain").strip().lower()
    mm_tags = _build_mm_tracking_tags(
        offer_id=offer_tid or "0",
        server_id=int(item.get("server_id") or 0),
        link_type=link_type,
        link_domain=effective_link_dom,
        job_id=int(item.get("run_id") or 0),
        storage_file_url=storage_file_url,
        storage_file_mode=storage_file_mode,
    )

    email_user = dest_email.split("@", 1)[0] if "@" in dest_email else dest_email
    email_domain = dest_email.rsplit("@", 1)[1].lower() if "@" in dest_email else ""
    rcpt_low = dest_email.strip().lower()
    full_name = " ".join(p for p in (first_name, last_name) if p).strip()
    now_local = datetime.now().astimezone()
    now_ts = now_local.timestamp()
    tomorrow_local = now_local + timedelta(days=1)
    next_week_local = now_local + timedelta(days=7)
    _hr = now_local.hour
    greeting = "Good morning" if 5 <= _hr < 12 else ("Good afternoon" if 12 <= _hr < 18 else "Good evening")
    item_ph: dict[str, str] = {}
    raw_item_ph = (cfg.get("_item_placeholders") or {}).get(test_uid)
    if isinstance(raw_item_ph, dict):
        item_ph = {str(k): str(v) for k, v in raw_item_ph.items() if v is not None}
    else:
        for _g in _normalize_placeholder_groups(cfg.get("placeholder_groups")):
            if _g.get("values"):
                item_ph[str(_g["index"])] = str(_g["values"][0])
    ph1_val = item_ph.get("1") or effective_link_dom
    dynamic_ph_tags: dict[str, str] = {
        "[placeholder]": ph1_val,
        "[placeholder1]": ph1_val,
        "[placeholder_1]": ph1_val,
    }
    for _pk, _pv in item_ph.items():
        if _pk.isdigit():
            dynamic_ph_tags[f"[placeholder{_pk}]"] = _pv
            dynamic_ph_tags[f"[placeholder_{_pk}]"] = _pv
    replacements = {
        # Exact mailflow-jm [tag] placeholders (aligned 1:1 with production_test._date_and_extra_tags)
        "[mail_date]": date_hdr,
        "[date]": now_local.strftime("%a, %d %b %Y"),
        "[date_num]": now_local.strftime("%d-%m-%Y"),
        "[date_slash]": now_local.strftime("%d/%m/%Y"),
        "[date_us]": now_local.strftime("%m/%d/%Y"),
        "[date_iso]": now_local.strftime("%Y-%m-%d"),
        "[date_short]": now_local.strftime("%d %b %Y"),
        "[date_long]": now_local.strftime("%B %d, %Y"),
        "[date_full]": now_local.strftime("%A, %B %d, %Y"),
        "[time]": now_local.strftime("%H:%M"),
        "[time_sec]": now_local.strftime("%H:%M:%S"),
        "[time_12]": now_local.strftime("%I:%M %p"),
        "[datetime]": now_local.strftime("%d-%m-%Y %H:%M"),
        "[year]": now_local.strftime("%Y"),
        "[month]": now_local.strftime("%B"),
        "[month_short]": now_local.strftime("%b"),
        "[month_num]": now_local.strftime("%m"),
        "[day]": now_local.strftime("%A"),
        "[day_short]": now_local.strftime("%a"),
        "[day_num]": now_local.strftime("%d"),
        "[tomorrow]": tomorrow_local.strftime("%a, %d %b %Y"),
        "[tomorrow_num]": tomorrow_local.strftime("%d-%m-%Y"),
        "[next_week]": next_week_local.strftime("%a, %d %b %Y"),
        "[timestamp]": str(int(now_ts)),
        "[greeting]": greeting,
        "[full_name]": full_name,
        "[email]": dest_email,
        "[to]": dest_email,
        "[email_user]": email_user,
        "[to_name]": email_user,
        "[email_domain]": email_domain,
        "[email_md5]": hashlib.md5(rcpt_low.encode("utf-8")).hexdigest(),
        "[email_sha256]": hashlib.sha256(rcpt_low.encode("utf-8")).hexdigest(),
        "[uuid]": cache.setdefault("[uuid]", str(uuid.uuid4())),
        "[order_id]": cache.setdefault("[order_id]", "ORD-" + "".join(random.choices(string.digits, k=6))),
        "[ref_id]": cache.setdefault("[ref_id]", "REF-" + "".join(random.choices(string.ascii_uppercase + string.digits, k=8))),
        "[email_b64]": email_b64,
        "[domain]": domain,
        "[dom]": domain,
        "[custom_domain]": custom_domain_val,
        "[static_domain]": effective_link_dom,
        "[redirect]": effective_link_dom,
        "[redirect_domain]": effective_link_dom,
        "[rd]": effective_link_dom,
        **dynamic_ph_tags,
        **mm_tags,
        "[ip]": str(item.get("sending_ip") or ""),
        "[server]": str(item.get("server_name") or ""),
        "[vmta]": str(item.get("vmta_name") or ""),
        "[rdns]": str(item.get("rdns") or domain or ""),
        "[ptr]": str(item.get("rdns") or domain or ""),
        "[from_name]": from_name,
        "[fromname]": from_name,
        "[from_email]": from_addr,
        "[reply_to]": reply_addr,
        "[reply_email]": reply_addr,
        "[bounce_email]": bounce_addr,
        "[x_mailer]": x_mailer,
        "[message_id]": message_id,
        "[test_id]": test_uid,
        "[action_id]": action_id,
        "[smtp_user]": smtp_user,
        "[boundary]": boundary_tok,
        "[content_type]": ct_val,
        "[charset]": charset,
        "[content_transfer_encoding]": transfer,
        "[first_name]": first_name,
        "[last_name]": last_name,
        "[firstname]": first_name,
        "[lastname]": last_name,
        "[fname]": first_name,
        "[lname]": last_name,
        # Legacy __Tag backward compatibility
        "__TestID": test_uid,
        "__ActionId": action_id,
        "__Server": str(item.get("server_name") or ""),
        "__IP": str(item.get("sending_ip") or ""),
        "__IPDomain": domain,
        "__Domain": domain,
        "__VMTA": str(item.get("vmta_name") or ""),
        "__FromName": from_name,
        "__FromEmail": from_addr,
        "__ReplyEmail": reply_addr,
        "__BounceEmail": bounce_addr,
        "__To": dest_email,
        "__Date": date_hdr,
        "__smtpDate": date_hdr,
        "__MessageID": message_id,
        "__XMailer": x_mailer,
    }

    def _subst(text: str) -> str:
        out = _adapt_link_tag_syntax(str(text or ""), link_type)
        for k, v in replacements.items():
            out = out.replace(k, v)
        out = _expand_mail_date_tags(out)
        return _expand_random_macros(out, cache)

    # Expand Return Path & Received fields first using the same shared random cache
    rp_expanded = _subst(return_path_tpl).strip().strip("<>").strip() if return_path_tpl else ""
    recv_expanded = _subst(received_tpl).strip() if received_tpl else ""
    if recv_expanded.lower().startswith("received:"):
        recv_expanded = recv_expanded.split(":", 1)[1].strip()
    replacements["[return_path]"] = rp_expanded
    replacements["__ReturnPath"] = rp_expanded
    replacements["[received]"] = recv_expanded
    replacements["__Received"] = recv_expanded

    subject_tpl = str(cfg.get("subject") or "").strip()
    subject = _subst(subject_tpl) if subject_tpl else ""
    if subject:
        if cfg.get("add_server_to_subject") and item.get("server_name") and item["server_name"] not in subject:
            subject = f"{subject} [{item['server_name']}]"
        if cfg.get("add_action_id_to_subject") and action_id and action_id not in subject:
            subject = f"{subject} [#{action_id}]"
        if cfg.get("add_ip_to_subject") and item.get("sending_ip") and item["sending_ip"] not in subject:
            subject = f"{subject} [{item['sending_ip']}]"
    replacements["[subject]"] = subject
    replacements["__Subject"] = subject

    raw_body_input = cfg.get("body_raw")
    if raw_body_input is None:
        raw_body_input = cfg.get("body_html") if body_mode == "html" else cfg.get("body_text")
    body_text = _subst(
        raw_body_input
        if raw_body_input is not None and str(raw_body_input).strip() != ""
        else "PowerMTA Deliverability Diagnostic Test\nTest ID: [test_id]\nServer: [server]\nVMTA: [vmta]\nIP: [ip]\n"
    )
    # If a storage file link ([url] = https://...r2.dev/file.html#tok) was placed after http://domain/, collapse the redundant prefix
    if mm_tags.get("[url]", "").startswith(("http://", "https://")):
        body_text = re.sub(r"https?://[^/\"'\s<>]+/(https?://)", r"\1", body_text, flags=re.I)
    body_html = _subst(cfg.get("body_html") or f"<p>{body_text}</p>")
    if mm_tags.get("[url]", "").startswith(("http://", "https://")):
        body_html = re.sub(r"https?://[^/\"'\s<>]+/(https?://)", r"\1", body_html, flags=re.I)

    # Exact mailflow-jm envelope MAIL FROM: Return Path field only (empty or non-email -> MAIL FROM:<>)
    mail_from = _fit_envelope(rp_expanded) if (rp_expanded and _EMAIL_RE.match(rp_expanded)) else ""

    full_header_tpl = str(cfg.get("header_format") or "").strip()
    if full_header_tpl:
        had_received_tag = ("[received]" in full_header_tpl) or ("__Received" in full_header_tpl)
        hdr = _strip_return_path_header(full_header_tpl.replace("\r\n", "\n"))
        hdr = _subst(hdr).strip()

        # Strip any user-supplied internal PMTA routing headers so our VMTA/job/envid always win
        cleaned_lines: list[str] = []
        extracted_msgid = ""
        for raw_line in hdr.split("\n"):
            if not raw_line.strip():
                continue
            if raw_line[0] in (" ", "\t"):
                cleaned_lines.append(raw_line)
                continue
            if ":" in raw_line:
                hname, hval = raw_line.split(":", 1)
                hlow = hname.strip().lower()
                if hlow in ("x-virtual-mta", "x-intended-mta", "x-job", "x-envid", "x-pmta-test-id"):
                    continue
                if hlow == "message-id":
                    extracted_msgid = hval.strip()
            cleaned_lines.append(raw_line)
        hdr = "\n".join(cleaned_lines)

        if extracted_msgid:
            message_id = extracted_msgid
        elif is_smtp_relay:
            message_id = ""

        # Exact mailflow-jm From rewriting for Office/SMTP relays (e.g. From: Name <[custom_domain]> -> Name <smtp_user>)
        if smtp_user and "@" in smtp_user and is_smtp_relay:
            hdr = _apply_smtp_mailbox_from(hdr, smtp_user)

        # Exact mailflow-jm Return-Path header injection (only when Return Path resolves to a valid email)
        if mail_from:
            rp_line = f"Return-Path: <{mail_from}>"
            if re.search(r"^return-path:", hdr, re.I | re.M):
                hdr = re.sub(r"^return-path:\s*.+$", rp_line, hdr, count=1, flags=re.I | re.M)
            else:
                hdr = rp_line + "\n" + hdr

        # Inject top Received: header when the user filled the Received box (and didn't place [received] manually)
        if recv_expanded and not had_received_tag:
            hdr = f"Received: {recv_expanded}\n" + hdr

        # Apply RFC2047 encoding for non-ASCII Subject / From display names
        hdr = _apply_header_field_encodings(hdr, charset)

        # Ensure body_mode (Text / Html / Multipart) aligns with Content-Type when user didn't paste raw MIME
        body = body_text
        has_raw_mime_body = bool(_first_body_boundary(body)) and _body_looks_like_mime(body, _first_body_boundary(body))
        ct_now = _content_type_value(hdr).lower()
        if body_mode == "html":
            if not ct_now:
                hdr = hdr.rstrip() + f"\nContent-Type: text/html; charset={charset}"
            elif "text/plain" in ct_now:
                hdr = re.sub(r"^content-type:.*$", f"Content-Type: text/html; charset={charset}", hdr, count=1, flags=re.I | re.M)
        elif body_mode == "multipart":
            if not _header_is_multipart(hdr) and not has_raw_mime_body:
                hdr = _set_multipart_boundary(hdr, boundary_tok)
        else:
            if not ct_now:
                hdr = hdr.rstrip() + f"\nContent-Type: text/plain; charset={charset}"
            elif "text/html" in ct_now and not has_raw_mime_body:
                hdr = re.sub(r"^content-type:.*$", f"Content-Type: text/plain; charset={charset}", hdr, count=1, flags=re.I | re.M)

        # Exact mailflow-jm _prepare_multipart + _sync_transfer_encoding_header + _encode_body_content
        hdr, body = _prepare_multipart(hdr, body, charset, transfer)
        if not (_header_is_multipart(hdr) or _mime_boundary_from_headers(hdr)):
            hdr = _sync_transfer_encoding_header(hdr, transfer)
            body = _encode_body_content(body, transfer, charset)

        # Ensure essential headers only if absent (never inject synthetic Message-ID on Office/SMTP relays)
        if not re.search(r"^from:", hdr, re.I | re.M):
            hdr = (f"From: {from_name} <{from_addr}>\n" if from_name else f"From: <{from_addr}>\n") + hdr
        if not re.search(r"^to:", hdr, re.I | re.M):
            hdr = hdr.rstrip() + f"\nTo: <{dest_email}>"
        if not re.search(r"^subject:", hdr, re.I | re.M) and subject:
            hdr = hdr.rstrip() + f"\nSubject: {_encode_rfc2047(subject, charset)}"
        if not re.search(r"^date:", hdr, re.I | re.M):
            hdr = hdr.rstrip() + f"\nDate: {date_hdr}"
        if not re.search(r"^message-id:", hdr, re.I | re.M) and not is_smtp_relay:
            hdr = hdr.rstrip() + f"\nMessage-ID: {message_id}"
        if not re.search(r"^mime-version:", hdr, re.I | re.M):
            hdr = hdr.rstrip() + "\nMIME-Version: 1.0"

        # Prepend internal PowerMTA routing & accounting headers (stripped by PMTA before outbound relay)
        prefix = [
            f"X-Virtual-MTA: {item['vmta_name']}",
            f"x-job: {item['pmta_job_id']}",
            f"x-envid: {item['pmta_env_id']}",
        ]
        if not is_smtp_relay and not cfg.get("omit_test_headers"):
            prefix.append(f"X-PMTA-Test-ID: {test_uid}")

        raw_message = _strip_content_type_meta("\n".join(prefix) + "\n" + hdr.strip() + "\n\n" + body)
    else:
        headers = [
            f"X-Virtual-MTA: {item['vmta_name']}",
            f"x-job: {item['pmta_job_id']}",
            f"x-envid: {item['pmta_env_id']}",
        ]
        if not is_smtp_relay and not cfg.get("omit_test_headers"):
            headers.append(f"X-PMTA-Test-ID: {test_uid}")
        if mail_from:
            headers.append(f"Return-Path: <{mail_from}>")
        if recv_expanded:
            headers.append(f"Received: {recv_expanded}")
        headers.extend([
            f"From: {from_name} <{from_addr}>" if from_name else f"From: <{from_addr}>",
            f"To: <{dest_email}>",
            f"Subject: {_encode_rfc2047(subject or f'Test {test_uid}', charset)}",
            f"Date: {date_hdr}",
            "MIME-Version: 1.0",
        ])
        if not is_smtp_relay:
            headers.append(f"Message-ID: {message_id}")
        else:
            message_id = ""
        if body_mode == "html":
            headers.append(f"Content-Type: text/html; charset={charset}")
            headers.append(f"Content-Transfer-Encoding: {transfer}")
            body = _encode_body_content(body_html, transfer, charset)
        elif body_mode == "multipart":
            headers.append(f'Content-Type: multipart/alternative; boundary="{boundary_tok}"')
            body = _wrap_body_with_boundary(body_text, boundary_tok, charset, transfer)
        else:
            headers.append(f"Content-Type: text/plain; charset={charset}")
            headers.append(f"Content-Transfer-Encoding: {transfer}")
            body = _encode_body_content(body_text, transfer, charset)
        raw_message = _strip_content_type_meta("\n".join(headers) + "\n\n" + body)

    # Exact mailflow-jm HELO resolution
    helo = _safe_helo(
        item.get("rdns") if not str(item.get("rdns") or "").startswith(("smtp-", "pmtatest-")) else "",
        custom_domain_val,
        domain,
        ip=str(item.get("sending_ip") or ""),
    )
    return mail_from, helo, message_id, raw_message


def resolve_targets_for_scope(scope_type: str, scope_filter: dict[str, Any]) -> list[dict[str, Any]]:
    """Auto-discover all eligible targets from mailflow_jm for the chosen test scope."""
    scope = str(scope_type or "full").lower()
    server_ids = [int(x) for x in (scope_filter.get("server_ids") or []) if str(x).isdigit()]
    vmta_ids = [int(x) for x in (scope_filter.get("vmta_ids") or []) if str(x).isdigit()]
    vmta_types = [str(x).lower() for x in (scope_filter.get("vmta_types") or []) if x]
    ips = [str(x).strip() for x in (scope_filter.get("ips") or []) if str(x).strip()]
    max_items = int(scope_filter.get("max_vmtas") or 2000)

    if scope == "route":
        vmtas = list_vmtas(server_ids=server_ids or None, vmta_type="route", limit=max_items)
        if not vmtas:
            # Fallback to pmta_routes directly
            routes = []
            for sid in (server_ids or [None]):
                routes.extend(list_routes(server_id=sid))
            return [
                {
                    "server_id": r["server_id"],
                    "server_name": r.get("server_name", ""),
                    "server_ip": r.get("server_ip", ""),
                    "vmta_id": None,
                    "vmta_name": r.get("vmta_name", ""),
                    "vmta_type": "route",
                    "route_type": "domain-route",
                    "sending_ip": r.get("sending_ip") or r.get("server_ip", ""),
                    "rdns": r.get("domain", ""),
                    "sending_domain": r.get("domain", ""),
                    "smtp_user": "",
                    "smtp_host": "",
                }
                for r in routes
                if r.get("vmta_name")
            ]
    elif scope == "default_route":
        vmtas = list_vmtas(server_ids=server_ids or None, vmta_type="default", limit=max(max_items, 5000))
    elif scope == "smtp":
        vmtas = list_vmtas(server_ids=server_ids or None, vmta_type="smtp", vmta_ids=vmta_ids or None, limit=max(max_items, len(vmta_ids), 5000))
    elif scope == "vmta":
        vt_arg = ",".join(vmta_types) if vmta_types else ("all" if vmta_ids else "default,route")
        vmtas = list_vmtas(
            server_ids=server_ids or None,
            vmta_type=vt_arg,
            vmta_ids=vmta_ids or None,
            limit=max(max_items, len(vmta_ids), 5000),
        )
    elif scope == "ip":
        vt_arg = ",".join(vmta_types) if vmta_types else "default,route"
        vmtas = list_vmtas(server_ids=server_ids or None, vmta_type=vt_arg, limit=10000)
        if ips:
            ip_set = set(ips)
            vmtas = [v for v in vmtas if str(v.get("ip") or "").strip() in ip_set]
        else:
            # Deduplicate 1 representative VMTA per unique (server_id, ip)
            seen = set()
            dedup = []
            for v in vmtas:
                key = (v["server_id"], v.get("ip"))
                if key not in seen:
                    seen.add(key)
                    dedup.append(v)
            vmtas = dedup
    elif scope == "server":
        vt_arg = ",".join(vmta_types) if vmta_types else "default,route"
        vmtas = list_vmtas(server_ids=server_ids or None, vmta_type=vt_arg, limit=max(max_items, 5000))
    else:
        # Full infrastructure discovery
        vt_arg = ",".join(vmta_types) if vmta_types else "default,route"
        vmtas = list_vmtas(server_ids=server_ids or None, vmta_type=vt_arg, limit=max(max_items, 5000))

    # Optional explicit IP filter on top of any scope
    if ips and scope != "ip":
        ip_set = set(ips)
        vmtas = [v for v in vmtas if str(v.get("ip") or "").strip() in ip_set]

    # IPv4 / IPv6 / Both filter
    ip_ver = str(scope_filter.get("ip_version") or "both").strip().lower()
    if ip_ver == "ipv4":
        vmtas = [v for v in vmtas if ":" not in str(v.get("ip") or v.get("server_ip") or "")]
    elif ip_ver == "ipv6":
        vmtas = [v for v in vmtas if ":" in str(v.get("ip") or v.get("server_ip") or "")]

    targets: list[dict[str, Any]] = []
    for v in vmtas:
        if not v.get("vmta_name"):
            continue
        targets.append({
            "server_id": int(v["server_id"]),
            "server_name": str(v.get("server_name") or ""),
            "server_ip": str(v.get("server_ip") or ""),
            "vmta_id": int(v["id"]) if v.get("id") else None,
            "vmta_name": str(v.get("vmta_name") or ""),
            "vmta_type": str(v.get("vmta_type") or "default"),
            "route_type": str(v.get("route_type") or "direct"),
            "sending_ip": str(v.get("ip") or v.get("server_ip") or ""),
            "rdns": str(v.get("rdns") or ""),
            "sending_domain": str(v.get("domain") or ""),
            "smtp_user": str(v.get("smtp_user") or ""),
            "smtp_host": str(v.get("smtp_host") or ""),
        })
    return targets


def _resolve_destination_mailboxes(
    mailbox_ids: list[int] | None,
    custom_emails: list[str] | None,
    scope_type: str,
) -> list[dict[str, Any]]:
    destinations: list[dict[str, Any]] = []
    seen: set[str] = set()

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if mailbox_ids:
                cur.execute(
                    "SELECT * FROM test_mailboxes WHERE id = ANY(%s) AND active = TRUE ORDER BY id",
                    ([int(x) for x in mailbox_ids],),
                )
                rows = rows_to_list(cur.fetchall())
            elif not custom_emails:
                cur.execute(
                    "SELECT * FROM test_mailboxes WHERE active = TRUE ORDER BY id"
                )
                all_mb = rows_to_list(cur.fetchall())
                rows = [
                    m for m in all_mb
                    if not m.get("assigned_test_types") or scope_type in (m.get("assigned_test_types") or [])
                ] or all_mb
            else:
                rows = []

    for m in rows:
        em = str(m["email"]).strip().lower()
        if em and em not in seen:
            seen.add(em)
            destinations.append({
                "id": int(m["id"]),
                "email": em,
                "provider": str(m.get("provider") or infer_provider_from_email(em)),
            })

    # Look up any custom_emails that actually match an active saved IMAP mailbox so IMAP verification runs automatically!
    known_mb_by_email: dict[str, dict[str, Any]] = {}
    if custom_emails:
        clean_custom = [str(raw or "").strip().lower() for raw in custom_emails if "@" in str(raw or "")]
        if clean_custom:
            with get_app_conn() as conn:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        "SELECT * FROM test_mailboxes WHERE LOWER(email) = ANY(%s) AND active = TRUE",
                        (clean_custom,),
                    )
                    for m in rows_to_list(cur.fetchall()):
                        known_mb_by_email[str(m["email"]).strip().lower()] = m

    for raw in custom_emails or []:
        em = str(raw or "").strip().lower()
        if "@" in em and em not in seen:
            seen.add(em)
            matched_mb = known_mb_by_email.get(em)
            destinations.append({
                "id": int(matched_mb["id"]) if matched_mb else None,
                "email": em,
                "provider": str(matched_mb.get("provider") or infer_provider_from_email(em)) if matched_mb else infer_provider_from_email(em),
            })

    return destinations


def create_test_run(
    *,
    name: str,
    scope_type: str,
    scope_filter: dict[str, Any] | None = None,
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    explicit_targets: list[dict[str, Any]] | None = None,
    config: dict[str, Any] | None = None,
    created_by: str = "admin",
    schedule_id: int | None = None,
    office_account_id: int | None = None,
) -> dict[str, Any]:
    """Create a persistent test_run and all its queued test_items."""
    settings = get_settings()
    scope_filter = scope_filter or {}
    cfg = dict(config or {})
    eff_oaid = int(office_account_id or scope_filter.get("office_account_id") or cfg.get("office_account_id") or 0)
    eff_oaids = sorted({
        int(x) for x in (
            ([eff_oaid] if eff_oaid > 0 else [])
            + list(scope_filter.get("office_account_ids") or [])
            + list(cfg.get("office_account_ids") or [])
        )
        if str(x).isdigit() and int(x) > 0
    })
    if eff_oaids:
        from app.discovery import assert_office_account_not_paused
        for _aid in eff_oaids:
            assert_office_account_not_paused(_aid, "start a test run")
    cfg.setdefault("concurrency", int(settings.get("max_concurrent_tests", MAX_CONCURRENT_TESTS)))
    cfg.setdefault("delay_ms", int(settings.get("default_delay_ms", 250)))
    cfg.setdefault("max_retries", int(settings.get("default_max_retries", 2)))
    cfg.setdefault("verify_wait_sec", int(settings.get("default_verify_wait_sec", DEFAULT_VERIFY_WAIT_SEC)))
    cfg.setdefault("imap_poll_sec", int(settings.get("default_imap_poll_sec", DEFAULT_IMAP_POLL_SEC)))

    targets = explicit_targets if explicit_targets is not None else resolve_targets_for_scope(scope_type, scope_filter)
    if not targets:
        raise ValueError("No eligible PowerMTA servers/VMTAs found for the selected scope.")

    from app.discovery import find_paused_accounts_for_targets

    _paused_targets = find_paused_accounts_for_targets(targets)
    if _paused_targets:
        _pnames = ", ".join(f"'{p['name']}' (#{p['id']})" for p in _paused_targets)
        raise ValueError(
            f"Cannot start test run: selected VMTA(s) belong to PAUSED Office account(s) {_pnames}. "
            "Resume them in Main App before sending tests."
        )

    # Optional pre-send IP Blacklist & Domain DNS health filter
    skipped_unhealthy: list[dict[str, Any]] = []
    if bool(scope_filter.get("skip_unhealthy_targets")):
        from app.health_intel import batch_health_check

        ips_to_check = list({str(t.get("sending_ip") or "").strip() for t in targets if str(t.get("sending_ip") or "").strip()})
        doms_to_check = list({
            _sending_domain_for_target(t)
            for t in targets
            if _sending_domain_for_target(t) not in ("", "pmta-test.local")
        })
        health = batch_health_check(ips=ips_to_check, domains=doms_to_check, force=False)
        ip_h = health.get("ips") or {}
        dom_h = health.get("domains") or {}
        kept: list[dict[str, Any]] = []
        for t in targets:
            tip = str(t.get("sending_ip") or "").strip()
            tdom = _sending_domain_for_target(t)
            reasons: list[str] = []
            if tip and (ip_h.get(tip) or {}).get("severity") == "red":
                reasons.append(f"IP {tip}: {(ip_h.get(tip) or {}).get('summary', 'Listed')}")
            if tdom and tdom != "pmta-test.local" and (dom_h.get(tdom) or {}).get("severity") == "red":
                reasons.append(f"Domain {tdom}: {(dom_h.get(tdom) or {}).get('summary', 'Broken DNS')}")
            if reasons:
                skipped_unhealthy.append({
                    "vmta_name": t.get("vmta_name", ""),
                    "sending_ip": tip,
                    "sending_domain": tdom,
                    "reason": "; ".join(reasons),
                })
            else:
                kept.append(t)
        targets = kept
        cfg["skipped_unhealthy"] = skipped_unhealthy[:100]
        if not targets:
            sample = "; ".join(x["reason"] for x in skipped_unhealthy[:3])
            raise ValueError(f"All {len(skipped_unhealthy)} target(s) were skipped by Pre-Send Health Guard ({sample}).")

    destinations = _resolve_destination_mailboxes(mailbox_ids, custom_emails, scope_type)
    if not destinations:
        raise ValueError("Configure at least one active test mailbox or specify a destination email address.")

    # Optional Header A/B/C split-test variants
    raw_variants = cfg.get("header_variants") or []
    variants: list[dict[str, Any]] = []
    variants_map: dict[str, dict[str, Any]] = {}
    if isinstance(raw_variants, list) and len(raw_variants) >= 2:
        for v_idx, v in enumerate(raw_variants[:6], start=1):
            if not isinstance(v, dict):
                continue
            label = str(v.get("label") or f"Header {chr(64 + v_idx)}").strip()[:120]
            if label in variants_map:
                label = f"{label} ({v_idx})"
            v_clean = {
                "label": label,
                "header_format": str(v.get("header_format") or ""),
            }
            for opt_k in ("from_name", "from_email", "reply_email", "bounce_email", "return_path", "x_mailer", "subject"):
                if v.get(opt_k) not in (None, ""):
                    v_clean[opt_k] = str(v[opt_k])
            variants.append(v_clean)
            variants_map[label] = v_clean
        if variants_map:
            cfg["header_variants_map"] = variants_map

    run_uid = f"TR-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:6].upper()}"
    pmta_job_id = f"pt_{run_uid.replace('-', '').lower()}"
    send_to_all = bool(cfg.get("send_to_all_mailboxes", True))

    # Redirect domain placeholder(s) + Combination matrix (just like mailflow-jm Send Page!)
    redirect_domains = _normalize_redirect_domains(cfg.get("redirect_domains"))
    redirect_combination = bool(cfg.get("redirect_combination", True))
    if redirect_domains:
        cfg["redirect_domains"] = redirect_domains
        cfg["redirect_combination"] = redirect_combination

    # Link Type Combination / Rotation matrix
    default_lt = _normalize_single_link_type(cfg.get("link_type") or "routing")
    link_types = _normalize_link_types(cfg.get("link_types"))
    link_type_combination = bool(cfg.get("link_type_combination", True))
    if len(link_types) >= 2:
        cfg["link_types"] = link_types
        cfg["link_type_combination"] = link_type_combination

    base_pairs: list[tuple[dict[str, Any], dict[str, Any], str]] = []
    variant_labels = [v["label"] for v in variants] if variants else [""]
    if send_to_all:
        for vlabel in variant_labels:
            for t in targets:
                for d in destinations:
                    base_pairs.append((t, d, vlabel))
    else:
        for vlabel in variant_labels:
            for idx, t in enumerate(targets):
                base_pairs.append((t, destinations[idx % len(destinations)], vlabel))

    redir_pairs: list[tuple[dict[str, Any], dict[str, Any], str, str]] = []
    if redirect_domains and redirect_combination:
        for rdom in redirect_domains:
            for t, d, vlabel in base_pairs:
                redir_pairs.append((t, d, vlabel, rdom))
    elif redirect_domains:
        for idx, (t, d, vlabel) in enumerate(base_pairs):
            redir_pairs.append((t, d, vlabel, redirect_domains[idx % len(redirect_domains)]))
    else:
        for t, d, vlabel in base_pairs:
            redir_pairs.append((t, d, vlabel, ""))

    planned_pairs: list[tuple[dict[str, Any], dict[str, Any], str, str, str]] = []
    if len(link_types) >= 2 and link_type_combination:
        for lt in link_types:
            for t, d, vlabel, rdom in redir_pairs:
                planned_pairs.append((t, d, vlabel, rdom, lt))
    elif len(link_types) >= 2:
        for idx, (t, d, vlabel, rdom) in enumerate(redir_pairs):
            planned_pairs.append((t, d, vlabel, rdom, link_types[idx % len(link_types)]))
    else:
        single_lt = link_types[0] if len(link_types) == 1 else default_lt
        for t, d, vlabel, rdom in redir_pairs:
            planned_pairs.append((t, d, vlabel, rdom, single_lt))

    # Multi-tab Placeholders ([placeholder1], [placeholder2], ...) Combination & Rotation
    ph_groups = _normalize_placeholder_groups(cfg.get("placeholder_groups"))
    active_ph_groups = [g for g in ph_groups if g.get("values")]
    if ph_groups:
        cfg["placeholder_groups"] = ph_groups

    expanded_pairs: list[tuple[dict[str, Any], dict[str, Any], str, str, str, dict[str, str]]] = [
        (t, d, vlabel, rdom, item_lt, {}) for (t, d, vlabel, rdom, item_lt) in planned_pairs
    ]
    if active_ph_groups:
        max_combo_items = 2500
        rot_groups: list[dict[str, Any]] = []
        for g in active_ph_groups:
            vals = g["values"]
            key = str(g["index"])
            if g.get("combination") and len(vals) >= 2 and (len(expanded_pairs) * len(vals) <= max_combo_items):
                next_pairs: list[tuple[dict[str, Any], dict[str, Any], str, str, str, dict[str, str]]] = []
                for v in vals:
                    for (t, d, vlabel, rdom, item_lt, pmap) in expanded_pairs:
                        nm = dict(pmap)
                        nm[key] = v
                        next_pairs.append((t, d, vlabel, rdom, item_lt, nm))
                expanded_pairs = next_pairs
            else:
                rot_groups.append(g)
        for g in rot_groups:
            vals = g["values"]
            key = str(g["index"])
            rot = max(1, int(g.get("rotation") or 1))
            for idx_p, (t, d, vlabel, rdom, item_lt, pmap) in enumerate(expanded_pairs):
                pmap[key] = vals[(idx_p // rot) % len(vals)]

    ph_suffix = (
        f" · {len(active_ph_groups)} placeholder(s)"
        if active_ph_groups
        else ""
    )
    ab_suffix = f" · A/B ({len(variants)} headers)" if len(variants) >= 2 else ""
    rd_suffix = (
        f" · {len(redirect_domains)} redirect doms ({'Combo' if redirect_combination else 'Rotate'})"
        if redirect_domains
        else ""
    )
    lt_suffix = (
        f" · {len(link_types)} link types ({'Combo' if link_type_combination else 'Rotate'})"
        if len(link_types) >= 2
        else ""
    )
    offer_suffix = f" · Offer #{cfg.get('offer_tracking_id') or cfg.get('offer_id')}" if (cfg.get("offer_tracking_id") or cfg.get("offer_id")) else ""
    run_title = name.strip() or f"{scope_type.upper()} Test ({len(targets)} targets × {len(destinations)} mailbox{rd_suffix}{ph_suffix}{lt_suffix}{offer_suffix}{ab_suffix})"

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO test_runs (
                    run_uid, name, scope_type, scope_filter, status, config,
                    total_items, pending_count, schedule_id, office_account_id, created_by
                ) VALUES (%s, %s, %s, %s, 'queued', %s, %s, %s, %s, %s, %s)
                RETURNING *
                """,
                (
                    run_uid,
                    run_title[:255],
                    scope_type,
                    psycopg2.extras.Json(scope_filter),
                    psycopg2.extras.Json(cfg),
                    len(expanded_pairs),
                    len(expanded_pairs),
                    schedule_id,
                    office_account_id,
                    created_by,
                ),
            )
            run_row = row_to_dict(cur.fetchone())
            run_id = int(run_row["id"])

            tuples = []
            item_ph_by_uid: dict[str, dict[str, str]] = {}
            for idx, (t, d, vlabel, rdom, item_lt, item_ph_map) in enumerate(expanded_pairs, start=1):
                test_uid = f"PT-{run_id}-{idx:04d}-{uuid.uuid4().hex[:5].upper()}"
                if item_ph_map:
                    item_ph_by_uid[test_uid] = item_ph_map
                pmta_env_id = f"env_{test_uid.replace('-', '').lower()}"
                dom = _sending_domain_for_target(t)
                msg_id = f"<{test_uid.lower()}@{dom}>"
                tuples.append((
                    test_uid,
                    run_id,
                    int(t["server_id"]),
                    str(t.get("server_name") or ""),
                    str(t.get("server_ip") or ""),
                    t.get("vmta_id"),
                    str(t.get("vmta_name") or ""),
                    str(t.get("vmta_type") or "default"),
                    str(t.get("route_type") or "direct"),
                    str(t.get("sending_ip") or ""),
                    str(t.get("rdns") or ""),
                    dom,
                    str(t.get("smtp_user") or ""),
                    str(t.get("smtp_host") or ""),
                    d.get("id"),
                    d["email"],
                    d["provider"],
                    msg_id,
                    pmta_job_id,
                    pmta_env_id,
                    vlabel,
                    rdom,
                    item_lt,
                ))

            psycopg2.extras.execute_values(
                cur,
                """
                INSERT INTO test_items (
                    test_uid, run_id, server_id, server_name, server_ip,
                    vmta_id, vmta_name, vmta_type, route_type, sending_ip,
                    rdns, sending_domain, smtp_user, smtp_host,
                    destination_mailbox_id, destination_email, destination_provider,
                    message_id, pmta_job_id, pmta_env_id, header_variant, redirect_domain, link_type
                ) VALUES %s
                """,
                tuples,
                page_size=250,
            )
            if item_ph_by_uid:
                cfg["_item_placeholders"] = item_ph_by_uid
                cur.execute(
                    "UPDATE test_runs SET config = %s WHERE id = %s",
                    (psycopg2.extras.Json(cfg), run_id),
                )
                run_row["config"] = cfg

    return run_row


def refresh_run_counters(run_id: int) -> dict[str, Any]:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*) AS total_items,
                    COUNT(*) FILTER (WHERE status NOT IN ('queued','running')) AS completed_items,
                    COUNT(*) FILTER (WHERE status = 'delivered_inbox') AS inbox_count,
                    COUNT(*) FILTER (WHERE status = 'delivered_spam') AS spam_count,
                    COUNT(*) FILTER (WHERE status = 'delivered_unknown') AS unknown_placement_count,
                    COUNT(*) FILTER (WHERE status = 'smtp_accepted') AS smtp_accepted_count,
                    COUNT(*) FILTER (WHERE status = 'bounced') AS bounced_count,
                    COUNT(*) FILTER (WHERE status = 'smtp_rejected') AS rejected_count,
                    COUNT(*) FILTER (WHERE status = 'connection_failed') AS conn_failed_count,
                    COUNT(*) FILTER (WHERE status = 'auth_failed') AS auth_failed_count,
                    COUNT(*) FILTER (WHERE status = 'timeout') AS timeout_count,
                    COUNT(*) FILTER (WHERE status = 'dns_failure') AS dns_failed_count,
                    COUNT(*) FILTER (WHERE status = 'unknown_error') AS error_count,
                    COUNT(*) FILTER (WHERE status IN ('queued','running')) AS pending_count
                FROM test_items
                WHERE run_id = %s
                """,
                (int(run_id),),
            )
            stats = dict(cur.fetchone() or {})
            cur.execute(
                """
                UPDATE test_runs
                SET total_items = %s,
                    completed_items = %s,
                    inbox_count = %s,
                    spam_count = %s,
                    unknown_placement_count = %s,
                    smtp_accepted_count = %s,
                    bounced_count = %s,
                    rejected_count = %s,
                    conn_failed_count = %s,
                    auth_failed_count = %s,
                    timeout_count = %s,
                    dns_failed_count = %s,
                    error_count = %s,
                    pending_count = %s
                WHERE id = %s
                RETURNING *
                """,
                (
                    int(stats.get("total_items") or 0),
                    int(stats.get("completed_items") or 0),
                    int(stats.get("inbox_count") or 0),
                    int(stats.get("spam_count") or 0),
                    int(stats.get("unknown_placement_count") or 0),
                    int(stats.get("smtp_accepted_count") or 0),
                    int(stats.get("bounced_count") or 0),
                    int(stats.get("rejected_count") or 0),
                    int(stats.get("conn_failed_count") or 0),
                    int(stats.get("auth_failed_count") or 0),
                    int(stats.get("timeout_count") or 0),
                    int(stats.get("dns_failed_count") or 0),
                    int(stats.get("error_count") or 0),
                    int(stats.get("pending_count") or 0),
                    int(run_id),
                ),
            )
            return row_to_dict(cur.fetchone())


def _get_run_status(run_id: int) -> str:
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT status FROM test_runs WHERE id = %s", (int(run_id),))
            row = cur.fetchone()
            return str(row[0]) if row else "cancelled"


def _classify_inject_failure(res: dict[str, Any]) -> str:
    stage = str(res.get("stage") or "").lower()
    resp = str(res.get("response") or "").lower()
    code = str(res.get("code") or "")
    if stage == "timeout" or "timeout" in resp or "timed out" in resp:
        return "timeout"
    if stage == "auth" or "authentication" in resp or code in ("535", "530"):
        return "auth_failed"
    if "dns" in resp or "name or service not known" in resp:
        return "dns_failure"
    if stage in ("connect", "ssh_connect") or "refused" in resp or "unreachable" in resp:
        return "connection_failed"
    if code.startswith("5") or code.startswith("4"):
        return "smtp_rejected"
    return "unknown_error"


def execute_test_run(run_id: int) -> None:
    """Execute a queued/resumed test_run completely: inject -> collect PMTA DSN -> verify mailboxes."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_runs WHERE id = %s", (int(run_id),))
            run = row_to_dict(cur.fetchone())
            if not run:
                return
            if run["status"] in ("cancelled", "completed"):
                return
            cur.execute(
                """
                UPDATE test_runs
                SET status = 'running', started_at = COALESCE(started_at, NOW())
                WHERE id = %s
                """,
                (int(run_id),),
            )
            cur.execute(
                "SELECT * FROM test_items WHERE run_id = %s AND status IN ('queued', 'deferred') ORDER BY id ASC",
                (int(run_id),),
            )
            items = rows_to_list(cur.fetchall())

    cfg = run.get("config") or {}
    concurrency = max(1, min(int(cfg.get("concurrency") or MAX_CONCURRENT_TESTS), 16))
    delay_sec = max(0.0, float(cfg.get("delay_ms") or 200) / 1000.0)
    max_retries = max(0, min(int(cfg.get("max_retries") or 2), 5))
    verify_wait_sec = max(5, min(int(cfg.get("verify_wait_sec") or DEFAULT_VERIFY_WAIT_SEC), 120))
    imap_poll_sec = max(10, min(int(cfg.get("imap_poll_sec") or DEFAULT_IMAP_POLL_SEC), 180))

    # Cache server records with encrypted SSH passwords
    server_map: dict[int, dict[str, Any]] = {}
    for s in list_servers(include_secrets=True):
        server_map[int(s["id"])] = s

    sf_map = run.get("scope_filter") or {}
    run_office_acc_id = int(
        run.get("office_account_id")
        or sf_map.get("office_account_id")
        or cfg.get("office_account_id")
        or 0
    )
    run_office_acc_ids = sorted({
        int(x) for x in (
            ([run_office_acc_id] if run_office_acc_id > 0 else [])
            + list(sf_map.get("office_account_ids") or [])
            + list(cfg.get("office_account_ids") or [])
        )
        if str(x).isdigit() and int(x) > 0
    })
    _cancel_paused_names: list[str] = []
    if run_office_acc_ids:
        from app.discovery import is_office_account_paused
        for _check_aid in run_office_acc_ids:
            _paused_acc, _paused_name = is_office_account_paused(_check_aid)
            if _paused_acc:
                _cancel_paused_names.append(f"{_paused_name} (#{_check_aid})")
    if not _cancel_paused_names and items:
        from app.discovery import find_paused_accounts_for_targets
        for _pa in find_paused_accounts_for_targets(items):
            _cancel_paused_names.append(f"{_pa['name']} (#{_pa['id']})")
    if _cancel_paused_names:
        _pdesc = ", ".join(_cancel_paused_names)
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE test_runs SET status = 'cancelled', finished_at = NOW(), error_summary = %s WHERE id = %s",
                    (f"Office account(s) {_pdesc} PAUSED in Main App", run_id),
                )
                cur.execute(
                    "UPDATE test_items SET status = 'error', error_message = %s WHERE run_id = %s AND status = 'queued'",
                    (f"Office account(s) {_pdesc} PAUSED in Main App", run_id),
                )
        log.warning("Cancelled test run #%s — Office account(s) %s PAUSED", run_id, _pdesc)
        return
    def _is_direct_graph_item(it: dict[str, Any]) -> bool:
        # Graph tests with server_id > 0 route through PowerMTA -> local Graph proxy (port 2536) on that MTA server!
        # Only legacy server_id <= 0 runs send directly from the tester host.
        return int(it.get("server_id") or 0) <= 0 and (
            str(it.get("route_type") or "") == "office365-graph-test"
            or str(it.get("vmta_type") or "").lower() == "oauth2-graph"
        )

    has_graph_items = any(_is_direct_graph_item(it) for it in items)
    has_pmta_items = any(not _is_direct_graph_item(it) for it in items)

    # Phase 1: Controlled SMTP injection into PowerMTA (including Graph-via-PMTA) OR legacy direct Graph API
    def _inject_one(item: dict[str, Any]) -> None:
        st = _get_run_status(run_id)
        if st in ("paused", "cancelled"):
            return

        is_graph_item = _is_direct_graph_item(item)

        server = None
        if not is_graph_item:
            sid = int(item["server_id"])
            server = server_map.get(sid) or get_server(sid, include_secrets=True)
            if not server:
                with get_app_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            UPDATE test_items
                            SET status = 'unknown_error', error_log = 'Server not found in mailflow_jm',
                                completed_at = NOW()
                            WHERE id = %s
                            """,
                            (item["id"],),
                        )
                return

        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE test_items SET status = 'running', started_at = COALESCE(started_at, NOW()) WHERE id = %s",
                    (item["id"],),
                )

        item_cfg = dict(cfg)
        hv_label = str(item.get("header_variant") or "").strip()
        if hv_label:
            hv_ov = (cfg.get("header_variants_map") or {}).get(hv_label)
            if isinstance(hv_ov, dict):
                item_cfg.update(hv_ov)
                # Tag subject gently when A/B testing if not already distinct so user can spot variants in mailbox too
                if hv_ov.get("header_format") is not None:
                    item_cfg["header_format"] = hv_ov["header_format"]

        mail_from, helo, msg_id, raw_msg = build_test_message(item, item_cfg)
        sent_subj = ""
        _hdr_lines = raw_msg.split("\n\n", 1)[0].split("\n")
        for _idx, _ln in enumerate(_hdr_lines):
            if _ln.lower().startswith("subject:"):
                _subj_parts = [_ln.split(":", 1)[1].strip()]
                _j = _idx + 1
                while _j < len(_hdr_lines) and _hdr_lines[_j] and _hdr_lines[_j][0] in (" ", "\t"):
                    _subj_parts.append(_hdr_lines[_j].strip())
                    _j += 1
                sent_subj = " ".join(_subj_parts).strip()[:500]
                break
        attempt = 0
        last_res: dict[str, Any] = {}
        while True:
            if _get_run_status(run_id) in ("paused", "cancelled"):
                with get_app_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute("UPDATE test_items SET status = 'queued' WHERE id = %s", (item["id"],))
                return

            if is_graph_item:
                from app.office_manager import send_office_graph_test_email

                last_res = send_office_graph_test_email(
                    account_id=run_office_acc_id,
                    upn=str(item.get("smtp_user") or ""),
                    rcpt_to=str(item.get("destination_email") or ""),
                    raw_message=raw_msg,
                )
            else:
                last_res = inject_test_email(
                    server,
                    mail_from=mail_from,
                    rcpt_to=item["destination_email"],
                    helo=helo,
                    raw_message=raw_msg,
                )
            if last_res.get("ok"):
                break
            fail_status = _classify_inject_failure(last_res)
            code_str = str(last_res.get("code") or "")
            retryable = fail_status in RETRYABLE_STATUSES or (is_graph_item and code_str in ("429", "500", "502", "503", "504"))
            if retryable and attempt < max_retries:
                attempt += 1
                time.sleep(min(5.0, 1.5 * attempt))
                continue
            break

        if last_res.get("ok"):
            if is_graph_item:
                # Microsoft Graph accepted the message for outbound delivery (202 Accepted)
                resp_text = str(last_res.get("response") or "202 Accepted via Microsoft Graph API")[:1000]
                with get_app_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            UPDATE test_items
                            SET message_id = %s,
                                sent_subject = %s,
                                status = 'smtp_accepted',
                                smtp_stage_status = 'graph_accepted',
                                pmta_record_type = 'd',
                                smtp_code = %s,
                                smtp_response = %s,
                                remote_server_response = %s,
                                dsn_raw = %s,
                                smtp_transaction_log = %s,
                                retry_count = %s
                            WHERE id = %s
                            """,
                            (
                                msg_id,
                                sent_subj,
                                str(last_res.get("code") or "202")[:20],
                                resp_text,
                                resp_text,
                                resp_text,
                                str(last_res.get("trace") or "")[:6000],
                                attempt,
                                item["id"],
                            ),
                        )
            else:
                # Local PMTA 250 only confirms local queue injection (RCV=1), NOT remote MX delivery!
                # Remote delivery (DLV=1 / smtp_accepted) is only set once PMTA accounting logs type='d'.
                with get_app_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            UPDATE test_items
                            SET message_id = %s,
                                sent_subject = %s,
                                status = 'running',
                                smtp_stage_status = 'injected_to_pmta',
                                smtp_code = '',
                                smtp_response = %s,
                                smtp_transaction_log = %s,
                                retry_count = %s
                            WHERE id = %s
                            """,
                            (
                                msg_id,
                                sent_subj,
                                str(last_res.get("response") or "")[:1000],
                                str(last_res.get("trace") or "")[:6000],
                                attempt,
                                item["id"],
                            ),
                        )
        else:
            fail_status = _classify_inject_failure(last_res)
            err_resp = str(last_res.get("response") or "Injection failed")
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE test_items
                        SET message_id = %s,
                            status = %s,
                            smtp_stage_status = %s,
                            smtp_code = %s,
                            smtp_response = %s,
                            remote_server_response = %s,
                            dsn_raw = %s,
                            smtp_transaction_log = %s,
                            error_log = %s,
                            retry_count = %s,
                            completed_at = NOW()
                        WHERE id = %s
                        """,
                        (
                            msg_id,
                            fail_status,
                            "graph_failed" if is_graph_item else "inject_failed",
                            str(last_res.get("code") or "")[:20],
                            err_resp[:1000],
                            err_resp[:2000],
                            err_resp[:2000],
                            str(last_res.get("trace") or "")[:6000],
                            err_resp[:2000],
                            attempt,
                            item["id"],
                        ),
                    )

        if delay_sec > 0:
            time.sleep(delay_sec)

    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        futs = [pool.submit(_inject_one, item) for item in items]
        done_cnt = 0
        for fut in as_completed(futs):
            try:
                fut.result()
            except Exception as exc:
                log.exception("Inject worker error in run %s: %s", run_id, exc)
            done_cnt += 1
            if done_cnt % 5 == 0 or done_cnt == len(futs):
                refresh_run_counters(run_id)

    cur_status = _get_run_status(run_id)
    if cur_status == "paused":
        refresh_run_counters(run_id)
        return
    if cur_status == "cancelled":
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE test_items SET status = 'cancelled', completed_at = NOW() WHERE run_id = %s AND status IN ('queued','running')",
                    (int(run_id),),
                )
        refresh_run_counters(run_id)
        return

    # Phase 2: Poll PowerMTA accounting CSVs (d.csv / b.csv / t.csv + archived/) for exact remote DSN outcomes
    if has_pmta_items:
        poll_accounting_for_run(run_id, server_map, wait_sec=verify_wait_sec)
        refresh_run_counters(run_id)
    elif has_graph_items:
        # Brief initial settle window for Exchange Online outbound delivery to IMAP seeds
        time.sleep(min(8, max(3, verify_wait_sec // 2)))
        refresh_run_counters(run_id)

    # Phase 3: Verify mailbox-side placement (Inbox / Spam / Placement Unknown) for SMTP/Graph-accepted tests
    if _get_run_status(run_id) not in ("paused", "cancelled"):
        verify_mailboxes_for_run(run_id, poll_sec=imap_poll_sec)
        # Re-check PMTA bounces once more in case of delayed async bounce
        if has_pmta_items:
            poll_accounting_for_run(run_id, server_map, wait_sec=2)

    final_st = _get_run_status(run_id)
    if final_st not in ("paused", "cancelled"):
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE test_items
                    SET completed_at = COALESCE(completed_at, NOW())
                    WHERE run_id = %s AND status NOT IN ('queued', 'running')
                    """,
                    (int(run_id),),
                )
                cur.execute(
                    "UPDATE test_runs SET status = 'completed', finished_at = NOW() WHERE id = %s",
                    (int(run_id),),
                )
    refresh_run_counters(run_id)


def poll_accounting_for_run(
    run_id: int,
    server_map: dict[int, dict[str, Any]] | None = None,
    *,
    wait_sec: int = 18,
) -> int:
    """Collect PowerMTA accounting DSN records across all servers in a run."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, server_id, vmta_name, destination_email, pmta_job_id, pmta_env_id,
                       status, pmta_record_type, mailbox_verified
                FROM test_items
                WHERE run_id = %s AND smtp_stage_status = 'injected_to_pmta'
                """,
                (int(run_id),),
            )
            injected = rows_to_list(cur.fetchall())

    if not injected:
        return 0

    if server_map is None:
        server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}

    by_server: dict[int, list[dict[str, Any]]] = {}
    for row in injected:
        by_server.setdefault(int(row["server_id"]), []).append(row)

    deadline = time.time() + max(2, int(wait_sec))
    updated_env_ids: set[str] = set()
    all_env_ids = {r["pmta_env_id"] for r in injected}

    # Initial brief wait for PMTA to connect to remote MX and write accounting CSV
    if wait_sec >= 6:
        time.sleep(min(6, wait_sec // 2))

    while True:
        if _get_run_status(run_id) in ("paused", "cancelled"):
            break

        for sid, rows in by_server.items():
            srv = server_map.get(sid)
            if not srv:
                continue
            jids = list({r["pmta_job_id"] for r in rows if r.get("pmta_job_id")})
            events = fetch_pmta_accounting_events(srv, job_ids=jids, lookback_minutes=60)
            if not events:
                continue
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    for r in rows:
                        ev = events.get(r["pmta_env_id"])
                        if not ev:
                            continue
                        parsed = parse_dsn_diagnostics(
                            ev.get("type", ""),
                            ev.get("bounceCat", ""),
                            ev.get("dsnDiag", ""),
                            ev.get("dsnStatus", ""),
                        )
                        new_status = parsed["status"]
                        # Never downgrade an already mailbox-verified delivery
                        if r.get("mailbox_verified") and new_status == "smtp_accepted":
                            continue
                        is_final = ev.get("type") in ("d", "b")
                        if is_final:
                            updated_env_ids.add(r["pmta_env_id"])
                        cur.execute(
                            """
                            UPDATE test_items
                            SET status = CASE WHEN mailbox_verified AND %s = 'smtp_accepted' THEN status ELSE %s END,
                                smtp_code = COALESCE(NULLIF(%s, ''), smtp_code),
                                enhanced_status_code = COALESCE(NULLIF(%s, ''), enhanced_status_code),
                                pmta_record_type = %s,
                                bounce_category = %s,
                                bounce_type = %s,
                                bounce_reason = %s,
                                remote_server_response = %s,
                                dsn_raw = %s,
                                completed_at = CASE WHEN %s = 'b' THEN COALESCE(completed_at, NOW()) ELSE completed_at END
                            WHERE id = %s
                            """,
                            (
                                new_status,
                                new_status,
                                parsed["smtp_code"][:20],
                                parsed["enhanced_status_code"][:30],
                                str(ev.get("type") or "")[:20],
                                parsed["bounce_category"][:100],
                                parsed["bounce_type"][:60],
                                parsed["bounce_reason"][:1000],
                                parsed["remote_server_response"][:2000],
                                str(ev.get("dsnDiag") or "")[:2000],
                                str(ev.get("type") or ""),
                                r["id"],
                            ),
                        )

        refresh_run_counters(run_id)
        if updated_env_ids >= all_env_ids or time.time() >= deadline:
            break
        time.sleep(5)

    # For any injected items STILL without a remote d/b accounting record, check live `pmta show queues`
    # so timeouts (ETIMEDOUT), connection failures, and deferrals are accurately reported (never shown as DLV=1!).
    unresolved = [r for r in injected if r["pmta_env_id"] not in updated_env_ids and r.get("pmta_record_type") not in ("d", "b")]
    if unresolved:
        unres_by_srv: dict[int, list[dict[str, Any]]] = {}
        for r in unresolved:
            unres_by_srv.setdefault(int(r["server_id"]), []).append(r)
        for sid, rows in unres_by_srv.items():
            srv = server_map.get(sid)
            if not srv:
                continue
            qmap = fetch_pmta_queue_errors(srv)
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    for r in rows:
                        dest_dom = str(r.get("destination_email") or "").split("@")[-1].lower()
                        vmta_l = str(r.get("vmta_name") or "").lower()
                        qinfo = qmap.get((dest_dom, vmta_l))
                        if qinfo and qinfo.get("last_error"):
                            qerr = qinfo["last_error"]
                            parsed = parse_dsn_diagnostics("t", "transient", qerr)
                            q_status = parsed["status"]  # timeout / connection_failed / dns_failure / deferred
                            cur.execute(
                                """
                                UPDATE test_items
                                SET status = %s,
                                    pmta_record_type = 't',
                                    bounce_category = %s,
                                    bounce_type = 'soft',
                                    bounce_reason = %s,
                                    remote_server_response = %s,
                                    dsn_raw = %s,
                                    completed_at = COALESCE(completed_at, NOW())
                                WHERE id = %s AND pmta_record_type NOT IN ('d', 'b')
                                """,
                                (
                                    q_status,
                                    parsed["bounce_category"] or "queue-deferred",
                                    qerr[:1000],
                                    qerr[:2000],
                                    qerr[:2000],
                                    r["id"],
                                ),
                            )
                        elif qinfo:
                            msg = f"Queued in PowerMTA ({qinfo.get('rcpts', 1)} rcpt), awaiting remote MX connection"
                            cur.execute(
                                """
                                UPDATE test_items
                                SET status = 'deferred',
                                    pmta_record_type = 't',
                                    bounce_category = 'queued',
                                    bounce_reason = %s,
                                    dsn_raw = %s,
                                    completed_at = COALESCE(completed_at, NOW())
                                WHERE id = %s AND pmta_record_type NOT IN ('d', 'b')
                                """,
                                (msg, msg, r["id"]),
                            )
                        else:
                            msg = "Injected to PowerMTA; no remote delivery/bounce accounting record received within wait window"
                            cur.execute(
                                """
                                UPDATE test_items
                                SET status = 'deferred',
                                    bounce_category = 'awaiting-pmta',
                                    bounce_reason = %s,
                                    dsn_raw = COALESCE(NULLIF(dsn_raw, ''), %s),
                                    completed_at = COALESCE(completed_at, NOW())
                                WHERE id = %s AND pmta_record_type NOT IN ('d', 'b') AND status IN ('running', 'queued')
                                """,
                                (msg, msg, r["id"]),
                            )
        refresh_run_counters(run_id)

    return len(updated_env_ids)


def verify_mailboxes_for_run(run_id: int, *, poll_sec: int = 45) -> int:
    """Poll configured IMAP test mailboxes for SMTP-accepted items in `run_id`."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT ti.id, ti.test_uid, ti.message_id, ti.destination_mailbox_id,
                       ti.sent_subject, ti.smtp_user, ti.sending_domain, ti.sending_ip,
                       ti.started_at, ti.created_at
                FROM test_items ti
                WHERE ti.run_id = %s
                  AND ti.smtp_stage_status IN ('injected_to_pmta', 'graph_accepted')
                  AND ti.status IN ('smtp_accepted', 'deferred', 'running')
                  AND ti.mailbox_verified = FALSE
                  AND ti.destination_mailbox_id IS NOT NULL
                """,
                (int(run_id),),
            )
            pending = rows_to_list(cur.fetchall())

    if not pending:
        return 0

    mb_ids = sorted({int(p["destination_mailbox_id"]) for p in pending})
    exclude_by_mb: dict[int, set[str]] = {mid: set() for mid in mb_ids}
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM test_mailboxes WHERE id = ANY(%s) AND active = TRUE AND protocol <> 'none'",
                (mb_ids,),
            )
            mailboxes = {int(m["id"]): row_to_dict(m) for m in cur.fetchall() or []}
            # Collect already-claimed Message-IDs on these mailboxes so reused sender UPNs/subjects
            # from earlier runs can NEVER be re-matched to a newer test run!
            cur.execute(
                """
                SELECT destination_mailbox_id,
                       NULLIF(TRIM(message_id), '') AS msg_id,
                       NULLIF(TRIM(COALESCE(mailbox_evidence->>'message_id', '')), '') AS ev_msg_id
                FROM test_items
                WHERE destination_mailbox_id = ANY(%s)
                  AND mailbox_verified = TRUE
                  AND created_at >= NOW() - INTERVAL '14 days'
                """,
                (mb_ids,),
            )
            for row in cur.fetchall() or []:
                dmid = int(row["destination_mailbox_id"])
                s = exclude_by_mb.setdefault(dmid, set())
                if row.get("msg_id"):
                    s.add(str(row["msg_id"]).strip().lower())
                if row.get("ev_msg_id"):
                    s.add(str(row["ev_msg_id"]).strip().lower())

    if not mailboxes:
        return 0

    by_mb: dict[int, list[dict[str, Any]]] = {}
    for p in pending:
        mid = int(p["destination_mailbox_id"])
        if mid in mailboxes:
            by_mb.setdefault(mid, []).append(p)

    deadline = time.time() + max(8, int(poll_sec))
    verified_uids: set[str] = set()
    total_targets = sum(len(v) for v in by_mb.values())

    while True:
        if _get_run_status(run_id) in ("paused", "cancelled"):
            break

        for mid, items in by_mb.items():
            rem = [x for x in items if x["test_uid"] not in verified_uids]
            if not rem:
                continue
            hits = verify_mailbox_deliveries(
                mailboxes[mid],
                rem,
                exclude_message_ids=exclude_by_mb.get(mid),
            )
            if not hits:
                continue
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    for uid, info in hits.items():
                        verified_uids.add(uid)
                        ev_mid = str((info.get("evidence") or {}).get("message_id") or "").strip()
                        if ev_mid:
                            exclude_by_mb.setdefault(mid, set()).add(ev_mid.lower())
                        cur.execute(
                            """
                            UPDATE test_items
                            SET status = %s,
                                message_id = COALESCE(NULLIF(message_id, ''), %s),
                                mailbox_verified = TRUE,
                                mailbox_folder = %s,
                                mailbox_verified_at = NOW(),
                                mailbox_evidence = %s,
                                completed_at = NOW()
                            WHERE test_uid = %s
                            """,
                            (
                                info["status"],
                                ev_mid[:255],
                                str(info.get("folder") or "")[:120],
                                psycopg2.extras.Json(info.get("evidence") or {}),
                                uid,
                            ),
                        )

        refresh_run_counters(run_id)
        if len(verified_uids) >= total_targets or time.time() >= deadline:
            break
        time.sleep(8)

    return len(verified_uids)
