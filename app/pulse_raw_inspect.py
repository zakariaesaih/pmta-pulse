"""
PMTA Pulse Test — Exact Original Raw Email Source Inspection Service.

Exposes on `api_bp`:
  - GET /api/tests/items/<int:item_id>/inspect-raw
  - GET /api/tests/items/<int:item_id>/raw-eml
  - GET /api/tests/items/<int:item_id>/attachment/<int:part_idx>

Resolves seed mailbox credentials from PMTA Pulse's `test_mailboxes` (with fallback
to the shared main DB via `get_source_conn()`), AND honors residential proxy routing
assigned in the main app (`test_mailboxes.connection_mode` + `imap_proxies`).

NEVER reconstructs raw email source from decoded fields; retrieves the exact original
RFC822 MIME bytes via IMAP `BODY.PEEK[]` without marking unread messages read.
"""

from __future__ import annotations

import base64
import email
import email.header
import imaplib
import logging
import re
import ssl
import threading
import time
from collections import OrderedDict
from typing import Any

import psycopg2.extras
from flask import Response, jsonify

from app.db import get_app_conn, get_source_conn
from app.imap_proxy import (
    ProxyAuthError,
    ProxyConnectionError,
    ProxyError,
    open_imap_with_optional_proxy,
)
from app.security import decrypt_app_secret, decrypt_source_secret, login_required

log = logging.getLogger("pulse_raw_inspect")

_ITEM_RAW_CACHE: OrderedDict[int, tuple[float, bytes, str, str]] = OrderedDict()
_CACHE_LOCK = threading.Lock()
_CACHE_TTL = 120.0
_CACHE_MAX = 30


def _cache_get(item_id: int) -> tuple[bytes, str, str] | None:
    now = time.monotonic()
    with _CACHE_LOCK:
        hit = _ITEM_RAW_CACHE.get(int(item_id))
        if not hit:
            return None
        ts, raw_b, folder, routing_lbl = hit
        if now - ts > _CACHE_TTL:
            _ITEM_RAW_CACHE.pop(int(item_id), None)
            return None
        _ITEM_RAW_CACHE.move_to_end(int(item_id))
        return raw_b, folder, routing_lbl


def _cache_put(item_id: int, raw_b: bytes, folder: str, routing_lbl: str) -> None:
    if not raw_b or len(raw_b) > 15 * 1024 * 1024:
        return
    with _CACHE_LOCK:
        _ITEM_RAW_CACHE[int(item_id)] = (time.monotonic(), raw_b, folder, routing_lbl)
        _ITEM_RAW_CACHE.move_to_end(int(item_id))
        while len(_ITEM_RAW_CACHE) > _CACHE_MAX:
            _ITEM_RAW_CACHE.popitem(last=False)


def _decode_hdr(val: Any) -> str:
    if val is None:
        return ""
    try:
        out = []
        for chunk, enc in email.header.decode_header(str(val)):
            if isinstance(chunk, bytes):
                out.append(chunk.decode(enc or "utf-8", errors="replace"))
            else:
                out.append(str(chunk))
        return "".join(out).strip()
    except Exception:
        return str(val).strip()


def _decode_part(payload: bytes, charset: str | None) -> str:
    if not payload:
        return ""
    cands = ([charset.strip().strip('"')] if charset else []) + ["utf-8", "windows-1252", "iso-8859-1", "latin-1"]
    for enc in cands:
        try:
            return payload.decode(enc)
        except Exception:
            continue
    return payload.decode("utf-8", errors="replace")


def _parse_raw_email(raw_bytes: bytes) -> dict[str, Any]:
    sep = raw_bytes.find(b"\r\n\r\n")
    if sep != -1:
        raw_headers = raw_bytes[:sep].decode("utf-8", errors="replace")
    else:
        lf = raw_bytes.find(b"\n\n")
        raw_headers = (raw_bytes[:lf] if lf != -1 else raw_bytes).decode("utf-8", errors="replace")

    raw_source = raw_bytes[: 2 * 1024 * 1024].decode("utf-8", errors="replace")
    msg = email.message_from_bytes(raw_bytes)

    html_parts: list[str] = []
    text_parts: list[str] = []
    attachments: list[dict[str, Any]] = []
    cid_map: dict[str, str] = {}

    if msg.is_multipart():
        for idx, part in enumerate(msg.walk()):
            if part.is_multipart():
                continue
            ctype = (part.get_content_type() or "application/octet-stream").lower()
            disp = (part.get_content_disposition() or "").lower()
            fname = _decode_hdr(part.get_filename()) if part.get_filename() else ""
            cid = str(part.get("Content-ID") or "").strip().strip("<>")
            payload = part.get_payload(decode=True) or b""
            charset = part.get_content_charset()

            is_att = (disp == "attachment") or bool(fname and ctype not in ("text/plain", "text/html"))
            if cid and payload and ctype.startswith("image/") and len(payload) <= 2 * 1024 * 1024:
                cid_map[cid] = f"data:{ctype};base64,{base64.b64encode(payload).decode('ascii')}"

            if is_att:
                attachments.append({
                    "part_index": idx,
                    "filename": fname or f"attachment-{idx}.{ctype.split('/')[-1][:12]}",
                    "content_type": ctype,
                    "size": len(payload),
                })
            elif ctype == "text/html":
                html_parts.append(_decode_part(payload, charset))
            elif ctype == "text/plain":
                text_parts.append(_decode_part(payload, charset))
            elif payload and (fname or disp == "inline"):
                attachments.append({
                    "part_index": idx,
                    "filename": fname or f"part-{idx}",
                    "content_type": ctype,
                    "size": len(payload),
                })
    else:
        ctype = (msg.get_content_type() or "text/plain").lower()
        payload = msg.get_payload(decode=True) or b""
        charset = msg.get_content_charset()
        if ctype == "text/html":
            html_parts.append(_decode_part(payload, charset))
        elif ctype.startswith("text/"):
            text_parts.append(_decode_part(payload, charset))
        else:
            attachments.append({
                "part_index": 0,
                "filename": _decode_hdr(msg.get_filename()) or "attachment",
                "content_type": ctype,
                "size": len(payload),
            })

    html_body = "\n".join(html_parts).strip()
    text_body = "\n".join(text_parts).strip()
    if html_body and cid_map:
        for cid, uri in cid_map.items():
            html_body = re.sub(rf"cid:{re.escape(cid)}", uri, html_body, flags=re.I)

    auth_all = " ; ".join(str(x) for x in (msg.get_all("Authentication-Results") or [])).lower()
    spf_all = " ; ".join(str(x) for x in (msg.get_all("Received-SPF") or [])).lower()

    def _pick(k: str) -> str:
        m = re.search(rf"\b{k}\s*=\s*(pass|fail|softfail|neutral|none|temperror|permerror|bestguesspass)\b", auth_all)
        return m.group(1) if m else ""

    spf_v = _pick("spf")
    if not spf_v:
        m_s = re.match(r"^\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b", spf_all)
        spf_v = m_s.group(1) if m_s else ""

    return {
        "raw_headers": raw_headers,
        "raw_source": raw_source,
        "html_body": html_body,
        "text_body": text_body,
        "attachments": attachments,
        "meta": {
            "from": _decode_hdr(msg.get("From")),
            "to": _decode_hdr(msg.get("To")),
            "cc": _decode_hdr(msg.get("Cc")),
            "reply_to": _decode_hdr(msg.get("Reply-To")),
            "return_path": str(msg.get("Return-Path") or "").strip(),
            "subject": _decode_hdr(msg.get("Subject")),
            "date": str(msg.get("Date") or "").strip(),
            "message_id": str(msg.get("Message-ID") or "").strip(),
            "size": len(raw_bytes),
        },
        "signals": {
            "spf": spf_v or "none",
            "dkim": _pick("dkim") or "none",
            "dmarc": _pick("dmarc") or "none",
        },
    }


def _resolve_mailbox_and_proxy(item: dict[str, Any]) -> tuple[dict[str, Any] | None, str, dict[str, Any] | None, str]:
    """Return (mailbox_dict, decrypted_imap_pw, proxy_cfg_or_None, routing_label)."""
    mb_id = item.get("destination_mailbox_id")
    dest_email = str(item.get("destination_email") or "").strip().lower()
    mb: dict[str, Any] | None = None
    imap_pw = ""

    # 1. Look up credentials in PMTA Pulse's test_mailboxes
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if mb_id:
                cur.execute("SELECT * FROM test_mailboxes WHERE id = %s", (int(mb_id),))
                row = cur.fetchone()
                if row:
                    mb = dict(row)
            if not mb and dest_email:
                cur.execute("SELECT * FROM test_mailboxes WHERE LOWER(email) = %s ORDER BY active DESC, id ASC LIMIT 1", (dest_email,))
                row = cur.fetchone()
                if row:
                    mb = dict(row)
    if mb:
        imap_pw = decrypt_app_secret(str(mb.get("imap_password_enc") or ""))

    # 2. Check shared Main App PostgreSQL for proxy routing (and fallback IMAP credentials if not in Pulse DB)
    proxy_cfg: dict[str, Any] | None = None
    routing_lbl = "Direct Server IP"
    try:
        with get_source_conn() as sconn:
            with sconn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as scur:
                scur.execute(
                    """
                    SELECT tm.*, p.label AS p_label, p.protocol AS p_proto, p.host AS p_host,
                           p.port AS p_port, p.username AS p_user, p.password_enc AS p_pass_enc
                    FROM test_mailboxes tm
                    LEFT JOIN imap_proxies p ON p.id = tm.proxy_id
                    WHERE LOWER(tm.email) = %s
                    ORDER BY tm.active DESC, tm.id ASC
                    LIMIT 1
                    """,
                    (dest_email or str((mb or {}).get("email") or "").lower(),),
                )
                srow = scur.fetchone()
                if srow:
                    sd = dict(srow)
                    if not mb:
                        mb = sd
                        imap_pw = decrypt_source_secret(str(sd.get("imap_password_enc") or ""))
                    if str(sd.get("connection_mode") or "direct").lower() == "proxy" and sd.get("p_host") and sd.get("p_port"):
                        p_pw_enc = str(sd.get("p_pass_enc") or "")
                        proxy_cfg = {
                            "protocol": sd.get("p_proto") or "socks5",
                            "host": sd.get("p_host"),
                            "port": int(sd.get("p_port")),
                            "username": str(sd.get("p_user") or ""),
                            "password": decrypt_source_secret(p_pw_enc) if p_pw_enc else "",
                            "label": str(sd.get("p_label") or ""),
                        }
                        routing_lbl = f"Proxy: {proxy_cfg['label'] or proxy_cfg['host']}"
    except Exception:
        pass

    return mb, imap_pw, proxy_cfg, routing_lbl


def _quote_folder(f: str) -> str:
    s = str(f or "INBOX").strip()
    if s.startswith('"') and s.endswith('"'):
        return s
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _select_folder(conn: imaplib.IMAP4, folder: str) -> tuple[bool, int]:
    for c in (_quote_folder(folder), folder):
        try:
            st, data = conn.select(c, readonly=True)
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


def _fetch_item_raw_bytes(item: dict[str, Any]) -> tuple[bytes, str, str, str]:
    """Return (raw_bytes, folder_found, routing_label, error_msg)."""
    item_id = int(item["id"])
    cached = _cache_get(item_id)
    if cached:
        return cached[0], cached[1], cached[2], ""

    mb, imap_pw, proxy_cfg, routing_lbl = _resolve_mailbox_and_proxy(item)
    if not mb:
        return b"", "", routing_lbl, f"No saved IMAP seed mailbox found for {item.get('destination_email')}"
    if str(mb.get("protocol") or "imap").lower() != "imap":
        return b"", "", routing_lbl, "Full raw IMAP inspection requires an IMAP mailbox (this seed is POP3)."

    ev = item.get("mailbox_evidence") or {}
    pref_folder = str(ev.get("raw_folder") or item.get("mailbox_folder") or "INBOX").strip() or "INBOX"
    if " (" in pref_folder and pref_folder.endswith(")"):
        pref_folder = pref_folder.split(" (", 1)[0].strip() or "INBOX"

    test_uid = str(item.get("test_uid") or "").strip()
    mid_raw = str(ev.get("message_id") or item.get("message_id") or "").strip()
    subj_q = str(ev.get("subject") or item.get("sent_subject") or "").strip()
    ev_uid = str(ev.get("imap_uid") or "").strip()

    conn: imaplib.IMAP4 | None = None
    try:
        conn = open_imap_with_optional_proxy(
            host=str(mb.get("imap_host") or "").strip(),
            port=int(mb.get("imap_port") or 993),
            use_ssl=bool(mb.get("imap_ssl", True)),
            username=str(mb.get("imap_username") or mb.get("email") or "").strip(),
            password=imap_pw,
            proxy_cfg=proxy_cfg,
            timeout=22.0,
        )

        # Build candidate folders (expected folder first, then Inbox, Spam, Archive, Trash)
        cand_folders: list[str] = []
        for f in (pref_folder, mb.get("inbox_folder") or "INBOX", mb.get("spam_folder") or ""):
            fs = str(f or "").strip()
            if fs and fs.lower() not in {x.lower() for x in cand_folders}:
                cand_folders.append(fs)
        try:
            st_l, r_list = conn.list()
            if st_l == "OK" and r_list:
                for raw_l in r_list[:40]:
                    line = raw_l.decode("utf-8", errors="ignore") if isinstance(raw_l, bytes) else str(raw_l)
                    m_f = re.search(r'\)\s+"[^"]*"\s+(?:"([^"]+)"|([^\s]+))\s*$', line)
                    if not m_f:
                        continue
                    fn = (m_f.group(1) or m_f.group(2) or "").strip()
                    low = fn.lower()
                    if any(k in low for k in ("spam", "junk", "bulk", "verdacht", "trash", "archive", "all mail")):
                        if fn.lower() not in {x.lower() for x in cand_folders}:
                            cand_folders.append(fn)
        except Exception:
            pass

        def _fetch_uid(u_str: str) -> bytes:
            st_f, fd = conn.uid("FETCH", u_str, "(BODY.PEEK[])")
            if st_f != "OK" or not fd:
                return b""
            for part in fd:
                if isinstance(part, tuple) and len(part) >= 2 and isinstance(part[1], (bytes, bytearray)):
                    return bytes(part[1])
            return b""

        for cf in cand_folders[:6]:
            ok_sel, total = _select_folder(conn, cf)
            if not ok_sel or total <= 0:
                continue

            # Tier 1: Direct saved IMAP UID
            if cf.lower() == pref_folder.lower() and ev_uid.isdigit():
                raw_b = _fetch_uid(ev_uid)
                if raw_b:
                    _cache_put(item_id, raw_b, cf, routing_lbl)
                    return raw_b, cf, routing_lbl, ""

            # Tier 2: Unique X-PMTA-Test-ID header (guarantees exact item even in multi-seed concurrent runs!)
            if test_uid:
                try:
                    q_t = test_uid.replace('"', "")
                    st_s, sd = conn.uid("SEARCH", None, "HEADER", "X-PMTA-Test-ID", f'"{q_t}"')
                    if st_s == "OK" and sd and sd[0]:
                        u_ids = sd[0].split()
                        if u_ids:
                            raw_b = _fetch_uid(u_ids[-1].decode("ascii", "ignore"))
                            if raw_b:
                                _cache_put(item_id, raw_b, cf, routing_lbl)
                                return raw_b, cf, routing_lbl, ""
                except Exception:
                    pass

            # Tier 3: Exact Message-ID header
            if mid_raw:
                for mc in (mid_raw, mid_raw.strip("<>")):
                    if not mc:
                        continue
                    try:
                        q_m = mc.replace('"', "")
                        st_s, sd = conn.uid("SEARCH", None, "HEADER", "Message-ID", f'"{q_m}"')
                        if st_s == "OK" and sd and sd[0]:
                            u_ids = sd[0].split()
                            if u_ids:
                                raw_b = _fetch_uid(u_ids[-1].decode("ascii", "ignore"))
                                if raw_b:
                                    _cache_put(item_id, raw_b, cf, routing_lbl)
                                    return raw_b, cf, routing_lbl, ""
                    except Exception:
                        continue

            # Tier 4: Subject match fallback
            if subj_q:
                try:
                    q_s = subj_q[:80].replace('"', "").replace("\\", "")
                    st_s, sd = conn.uid("SEARCH", None, "SUBJECT", f'"{q_s}"')
                    if st_s == "OK" and sd and sd[0]:
                        u_ids = sd[0].split()
                        if u_ids:
                            raw_b = _fetch_uid(u_ids[-1].decode("ascii", "ignore"))
                            if raw_b:
                                _cache_put(item_id, raw_b, cf, routing_lbl)
                                return raw_b, cf, routing_lbl, ""
                except Exception:
                    pass

        return b"", pref_folder, routing_lbl, "Message was not found on the IMAP server (it may have been deleted or purged)."
    except ProxyAuthError as exc:
        return b"", pref_folder, routing_lbl, f"Proxy authentication failed: {exc}"
    except (ProxyConnectionError, ProxyError) as exc:
        return b"", pref_folder, routing_lbl, f"Proxy connection error: {exc}"
    except ssl.SSLError as exc:
        return b"", pref_folder, routing_lbl, f"TLS/SSL error connecting to IMAP: {str(exc)[:180]}"
    except Exception as exc:
        return b"", pref_folder, routing_lbl, f"IMAP fetch error: {str(exc)[:220]}"
    finally:
        if conn:
            try:
                conn.logout()
            except Exception:
                try:
                    conn.shutdown()
                except Exception:
                    pass


def _load_test_item(item_id: int) -> dict[str, Any] | None:
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_items WHERE id = %s", (int(item_id),))
            row = cur.fetchone()
    return dict(row) if row else None


def register_pulse_inspect_routes(api_bp) -> None:
    @api_bp.get("/tests/items/<int:item_id>/inspect-raw")
    @login_required
    def api_inspect_test_item_raw(item_id: int):
        item = _load_test_item(item_id)
        if not item:
            return jsonify({"ok": False, "error": "Test item not found"}), 404
        ev = item.get("mailbox_evidence") or {}
        raw_b, folder, routing_lbl, err = _fetch_item_raw_bytes(item)
        if raw_b:
            parsed = _parse_raw_email(raw_b)
            return jsonify({
                "ok": True,
                "source_available": True,
                "item_id": item_id,
                "test_uid": item.get("test_uid"),
                "destination_email": item.get("destination_email"),
                "folder": folder,
                "routing_label": routing_lbl,
                "warning": "",
                **parsed,
            })

        # Fallback to stored raw_headers WITHOUT reconstructing fake raw source
        fb_hdrs = str(ev.get("raw_headers") or "").strip()
        if fb_hdrs:
            return jsonify({
                "ok": True,
                "source_available": False,
                "item_id": item_id,
                "test_uid": item.get("test_uid"),
                "destination_email": item.get("destination_email"),
                "folder": folder or item.get("mailbox_folder") or "",
                "routing_label": routing_lbl,
                "warning": err or "Original message no longer on IMAP server; displaying stored raw headers only.",
                "raw_headers": fb_hdrs,
                "raw_source": "",
                "html_body": "",
                "text_body": "",
                "attachments": [],
                "meta": {
                    "from": ev.get("from") or "",
                    "to": item.get("destination_email") or "",
                    "subject": ev.get("subject") or item.get("sent_subject") or "",
                    "date": ev.get("date") or "",
                    "message_id": ev.get("message_id") or item.get("message_id") or "",
                },
                "signals": {
                    "spf": ev.get("spf") or "none",
                    "dkim": ev.get("dkim") or "none",
                    "dmarc": ev.get("dmarc") or "none",
                },
            })
        return jsonify({"ok": False, "error": err or "No received email or headers available for this test item yet."}), 404

    @api_bp.get("/tests/items/<int:item_id>/raw-eml")
    @login_required
    def api_download_test_item_raw_eml(item_id: int):
        item = _load_test_item(item_id)
        if not item:
            return jsonify({"ok": False, "error": "Test item not found"}), 404
        raw_b, _, _, err = _fetch_item_raw_bytes(item)
        if not raw_b:
            return jsonify({"ok": False, "error": err or "Raw email source unavailable"}), 404
        resp = Response(raw_b, mimetype="message/rfc822")
        resp.headers["Content-Disposition"] = f'attachment; filename="pulse-item-{item_id}.eml"'
        resp.headers["X-Content-Type-Options"] = "nosniff"
        return resp

    @api_bp.get("/tests/items/<int:item_id>/attachment/<int:part_idx>")
    @login_required
    def api_download_test_item_attachment(item_id: int, part_idx: int):
        item = _load_test_item(item_id)
        if not item:
            return jsonify({"ok": False, "error": "Test item not found"}), 404
        raw_b, _, _, err = _fetch_item_raw_bytes(item)
        if not raw_b:
            return jsonify({"ok": False, "error": err or "Raw email source unavailable"}), 404
        msg = email.message_from_bytes(raw_b)
        data = b""
        fname = f"attachment-{part_idx}"
        ctype = "application/octet-stream"
        found = False
        if msg.is_multipart():
            for idx, part in enumerate(msg.walk()):
                if idx == part_idx and not part.is_multipart():
                    ctype = (part.get_content_type() or "application/octet-stream").lower()
                    fname = _decode_hdr(part.get_filename()) or fname
                    data = part.get_payload(decode=True) or b""
                    found = True
                    break
        elif part_idx == 0:
            ctype = (msg.get_content_type() or "application/octet-stream").lower()
            fname = _decode_hdr(msg.get_filename()) or fname
            data = msg.get_payload(decode=True) or b""
            found = True
        if not found:
            return jsonify({"ok": False, "error": "Attachment not found"}), 404
        safe_fn = re.sub(r'[^A-Za-z0-9._ -]+', "_", fname).strip() or f"attachment-{part_idx}"
        resp = Response(data, mimetype=ctype)
        resp.headers["Content-Disposition"] = f'attachment; filename="{safe_fn}"'
        resp.headers["X-Content-Type-Options"] = "nosniff"
        return resp
